const crypto = require("crypto")
const MetaConnection = require("../models/MetaConnection")
const InboundWebhookConfig = require("../models/InboundWebhookConfig")
const { encrypt, decrypt } = require("../utils/metaVault")
const { graph, getGraphVersion } = require("../utils/metaGraph")
const { isOriginAllowedByEnv } = require("../utils/corsHelper")
const { isTenantOriginAuthorized } = require("../utils/customDomainCache")
const { pollConnection } = require("./metaPoller.service")

/**
 * Meta Connect, Disconnect & Signed OAuth Service
 *
 * Implements:
 * - HMAC-SHA256 signed OAuth `state` (10-minute TTL, tenantId + userId bound)
 * - Dynamic multi-tenant OAuth returnOrigin validation (env base domains + MongoDB active tenant domains)
 * - Platform-wide unique `pageId` lock (409 Conflict across tenants)
 * - Page token exchange, Lead Forms fetch (preserving enabled flags), Page leadgen subscription
 * - AES-256-GCM encryption at rest via metaVault
 * - Non-blocking 7-day backfill poll upon connect
 * - Tenant-scoped disconnect & InboundWebhookConfig management
 */

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000 // 10 minutes
const consumedOAuthNonces = new Map() // nonce -> expiresAtMs (replay protection)

function pruneConsumedOAuthNonces(now = Date.now()) {
  if (consumedOAuthNonces.size < 256) return
  for (const [nonce, exp] of consumedOAuthNonces.entries()) {
    if (!exp || exp <= now) {
      consumedOAuthNonces.delete(nonce)
    }
  }
}

/**
 * Dynamically validates that a frontend returnOrigin is authorized for multi-tenant Meta OAuth:
 * 1. Matches any base domain configured in FRONTEND_URL, CORS_ORIGIN, or ALLOWED_ORIGINS
 *    (automatically allowing HTTPS apex and any valid HTTPS subdomain `*.<baseDomain>`),
 *    or http(s)://localhost / 127.0.0.1 in non-production environments.
 * 2. Otherwise, matches an HTTPS custom domain / verified DomainMapping / tenant slug
 *    belonging to the active authenticated tenant in MongoDB (preventing open redirects).
 */
async function validateReturnOrigin(rawOrigin, { tenantId = null, env = process.env, deps = {} } = {}) {
  if (!rawOrigin || typeof rawOrigin !== "string" || !rawOrigin.trim()) {
    const err = new Error("A valid returnOrigin is required to initiate Meta OAuth.")
    err.status = 400
    throw err
  }

  let parsed
  try {
    parsed = new URL(rawOrigin.trim())
  } catch (_) {
    const err = new Error("Malformed returnOrigin URL.")
    err.status = 400
    throw err
  }

  if (parsed.username || parsed.password) {
    const err = new Error("Malformed returnOrigin URL.")
    err.status = 400
    throw err
  }

  const protocol = parsed.protocol.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()

  // 1. Dynamic env-configured origins (FRONTEND_URL / CORS_ORIGIN / ALLOWED_ORIGINS) & dev localhost
  if (isOriginAllowedByEnv(parsed.origin, { env })) {
    return parsed.origin
  }

  // 2. Dynamic MongoDB tenant / workspace domain check (strictly scoped to the initiating tenant)
  if (protocol === "https:" && !parsed.port && tenantId) {
    const checkTenantOrigin = deps.isTenantOriginAuthorized || isTenantOriginAuthorized
    const authorizedForTenant = await checkTenantOrigin(hostname, tenantId, { env })
    if (authorizedForTenant) {
      return `https://${hostname}`
    }
  }

  const err = new Error(`Disallowed OAuth returnOrigin: '${parsed.origin}'.`)
  err.status = 400
  throw err
}

function getMetaAppSecret() {
  const secret = (process.env.META_APP_SECRET || "").trim()
  if (!secret) {
    const err = new Error("META_APP_SECRET is not configured on the server.")
    err.status = 500
    throw err
  }
  return secret
}

/**
 * Signs an OAuth state token containing { tenantId, userId, returnOrigin, nonce, exp } with HMAC-SHA256.
 */
function signOAuthState({ tenantId, userId, returnOrigin = null, ttlMs = OAUTH_STATE_TTL_MS }) {
  if (!tenantId || !userId) {
    throw new Error("tenantId and userId are required to sign OAuth state.")
  }
  const secret = getMetaAppSecret()
  let normalizedOrigin = null
  if (returnOrigin) {
    try {
      const parsed = new URL(String(returnOrigin).trim())
      normalizedOrigin = parsed.origin
    } catch (_) {
      const err = new Error("Malformed returnOrigin URL.")
      err.status = 400
      throw err
    }
  }
  const payload = {
    tenantId: String(tenantId),
    userId: String(userId),
    ...(normalizedOrigin ? { returnOrigin: normalizedOrigin } : {}),
    nonce: crypto.randomBytes(16).toString("hex"),
    exp: Date.now() + ttlMs,
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url")
  return `${encoded}.${sig}`
}

/**
 * Verifies signed OAuth state HMAC & expiry for the public callback relay,
 * and dynamically re-validates `returnOrigin` against env base domains and the
 * tenant's active MongoDB domain records to prevent open redirects.
 */
async function verifyOAuthStateForCallback(stateToken, { env = process.env, deps = {} } = {}) {
  if (!stateToken || typeof stateToken !== "string" || !stateToken.includes(".")) {
    const err = new Error("Invalid or missing OAuth state parameter.")
    err.status = 400
    throw err
  }

  const secret = getMetaAppSecret()
  const parts = stateToken.split(".")
  if (parts.length !== 2) {
    const err = new Error("Malformed OAuth state parameter.")
    err.status = 400
    throw err
  }

  const [encoded, receivedSig] = parts
  const expectedSig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url")
  const a = Buffer.from(receivedSig, "utf8")
  const b = Buffer.from(expectedSig, "utf8")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    const err = new Error("OAuth state signature verification failed.")
    err.status = 400
    throw err
  }

  let payload
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
  } catch (_) {
    const err = new Error("OAuth state payload could not be decoded.")
    err.status = 400
    throw err
  }

  if (!payload || typeof payload.exp !== "number" || Date.now() > payload.exp) {
    const err = new Error("OAuth state has expired. Please restart the Facebook connection flow.")
    err.status = 400
    throw err
  }

  const safeOrigin = await validateReturnOrigin(payload.returnOrigin, {
    tenantId: payload.tenantId || null,
    env,
    deps,
  })
  return {
    ...payload,
    returnOrigin: safeOrigin,
  }
}

/**
 * Verifies signed OAuth state HMAC, expiry, AND strict equality with authenticatedTenantId.
 * When `options.consume === true`, marks the state's nonce as consumed to block replay attacks.
 */
function verifyOAuthState(stateToken, authenticatedTenantId, options = {}) {
  if (!stateToken || typeof stateToken !== "string" || !stateToken.includes(".")) {
    const err = new Error("Invalid or missing OAuth state parameter.")
    err.status = 400
    throw err
  }

  const secret = getMetaAppSecret()
  const parts = stateToken.split(".")
  if (parts.length !== 2) {
    const err = new Error("Malformed OAuth state parameter.")
    err.status = 400
    throw err
  }

  const [encoded, receivedSig] = parts
  const expectedSig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url")
  const a = Buffer.from(receivedSig, "utf8")
  const b = Buffer.from(expectedSig, "utf8")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    const err = new Error("OAuth state signature verification failed.")
    err.status = 403
    throw err
  }

  let payload
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
  } catch (_) {
    const err = new Error("OAuth state payload could not be decoded.")
    err.status = 400
    throw err
  }

  const now = Date.now()
  if (!payload || typeof payload.exp !== "number" || now > payload.exp) {
    const err = new Error("OAuth state has expired. Please restart the Facebook connection flow.")
    err.status = 400
    throw err
  }

  if (!authenticatedTenantId || String(payload.tenantId) !== String(authenticatedTenantId)) {
    const err = new Error("OAuth state tenant mismatch. Cross-tenant connection attempt blocked.")
    err.status = 403
    throw err
  }

  if (payload.nonce) {
    const usedUntil = consumedOAuthNonces.get(payload.nonce)
    if (usedUntil && usedUntil > now) {
      const err = new Error("OAuth state has already been used. Please restart the Facebook connection flow.")
      err.status = 400
      throw err
    }
    if (options.consume === true) {
      pruneConsumedOAuthNonces(now)
      consumedOAuthNonces.set(payload.nonce, payload.exp)
    }
  }

  return payload
}

function consumeOAuthStateNonce(payload) {
  if (!payload || !payload.nonce || typeof payload.exp !== "number") return
  const now = Date.now()
  pruneConsumedOAuthNonces(now)
  consumedOAuthNonces.set(payload.nonce, payload.exp)
}

/**
 * Builds the Facebook Login for Business OAuth URL using signed state
 * containing a dynamically validated tenant `returnOrigin`, while keeping `redirect_uri`
 * pinned strictly to the fixed backend relay `META_OAUTH_REDIRECT_URI`.
 */
async function buildMetaOAuthUrl({ tenantId, userId, returnOrigin, env = process.env, deps = {} }) {
  const appId = (env.META_APP_ID || "").trim()
  const redirectUri = (env.META_OAUTH_REDIRECT_URI || "").trim()
  const configId = (env.META_LOGIN_CONFIG_ID || "").trim()

  if (!appId || !redirectUri) {
    const err = new Error("META_APP_ID and META_OAUTH_REDIRECT_URI must be configured to use Facebook OAuth.")
    err.status = 500
    throw err
  }

  const validatedOrigin = await validateReturnOrigin(returnOrigin, { tenantId, env, deps })
  const state = signOAuthState({ tenantId, userId, returnOrigin: validatedOrigin })
  const version = getGraphVersion()
  const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`)
  url.searchParams.set("client_id", appId)
  url.searchParams.set("redirect_uri", redirectUri)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("state", state)

  if (configId) {
    url.searchParams.set("config_id", configId)
  } else {
    url.searchParams.set(
      "scope",
      "pages_show_list,pages_read_engagement,leads_retrieval,pages_manage_metadata,business_management"
    )
  }

  return { url: url.toString(), state, returnOrigin: validatedOrigin }
}

/**
 * Exchanges an OAuth `code` for a short-lived user token (never persisted),
 * then returns the user's manageable Facebook Pages with temporary Page tokens for selection.
 */
async function exchangeOAuthCode({ code, deps = {} }) {
  if (!code || typeof code !== "string" || !code.trim()) {
    const err = new Error("Authorization code is required.")
    err.status = 400
    throw err
  }

  const appId = (process.env.META_APP_ID || "").trim()
  const appSecret = getMetaAppSecret()
  const redirectUri = (process.env.META_OAUTH_REDIRECT_URI || "").trim()
  const graphFn = deps.graph || graph

  const tokenRes = await graphFn("oauth/access_token", null, {
    method: "GET",
    params: {
      client_id: appId,
      client_secret: appSecret,
      redirect_uri: redirectUri,
      code: code.trim(),
    },
  })

  const userAccessToken = tokenRes?.access_token
  if (!userAccessToken) {
    const err = new Error("Meta OAuth token exchange did not return an access token.")
    err.status = 400
    throw err
  }

  // Exchange for long-lived user token so Page tokens derived from /me/accounts are long-lived
  let effectiveUserToken = userAccessToken
  try {
    const longLived = await graphFn("oauth/access_token", null, {
      method: "GET",
      params: {
        grant_type: "fb_exchange_token",
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: userAccessToken,
      },
    })
    if (longLived?.access_token) {
      effectiveUserToken = longLived.access_token
    }
  } catch (_) {}

  const accountsRes = await graphFn("me/accounts", effectiveUserToken, {
    method: "GET",
    params: {
      fields: "id,name,category,access_token",
      limit: 100,
    },
  })

  const rawPages = Array.isArray(accountsRes?.data) ? accountsRes.data : []
  const pages = rawPages.map((p) => ({
    pageId: String(p.id),
    pageName: p.name || "",
    category: p.category || "",
    accessToken: p.access_token || "",
  }))

  return { pages }
}

/**
 * Fetches all leadgen forms for a Page, preserving existing enabled toggles when reconnecting.
 */
async function fetchAndMergePageForms(pageId, pageToken, existingForms = [], deps = {}) {
  const graphFn = deps.graph || graph
  const formsRes = await graphFn(`${pageId}/leadgen_forms`, pageToken, {
    method: "GET",
    params: {
      fields: "id,name,status",
      limit: 100,
    },
  })

  const existingEnabledMap = new Map()
  for (const ef of Array.isArray(existingForms) ? existingForms : []) {
    if (ef && ef.id) existingEnabledMap.set(String(ef.id), ef.enabled !== false)
  }

  const fetched = Array.isArray(formsRes?.data) ? formsRes.data : []
  return fetched.map((f) => {
    const fid = String(f.id)
    return {
      id: fid,
      name: f.name || `Form ${fid}`,
      status: f.status || "ACTIVE",
      enabled: existingEnabledMap.has(fid) ? existingEnabledMap.get(fid) : true,
    }
  })
}

/**
 * Connects a Facebook Page to `tenantId`.
 * Enforces platform-wide unique `pageId` lock (409 Conflict if owned by another tenant).
 */
async function connectPage({
  tenantId,
  workspaceId = null,
  pageId,
  anyToken,
  method = "oauth",
  deps = {},
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const cleanPageId = String(pageId || "").trim()
  const cleanToken = String(anyToken || "").trim()
  const cleanMethod = ["partner", "oauth", "byo"].includes(method) ? method : "oauth"

  if (!cleanTenantId) {
    const err = new Error("Authenticated tenantId is required.")
    err.status = 401
    throw err
  }
  if (!cleanPageId || !cleanToken) {
    const err = new Error("pageId and accessToken are required.")
    err.status = 400
    throw err
  }

  const MetaConnModel = deps.MetaConnection || MetaConnection
  const graphFn = deps.graph || graph
  const encryptFn = deps.encrypt || encrypt
  const pollFn = deps.pollConnection || pollConnection

  // 1. Platform-wide unique Page lock
  const existing = await MetaConnModel.findOne({ pageId: cleanPageId }).setOptions({ skipTenantFilter: true })
  if (existing && String(existing.tenantId) !== cleanTenantId) {
    const err = new Error("This Facebook Page is already connected to another workspace/tenant.")
    err.status = 409
    err.code = "PAGE_ALREADY_CONNECTED"
    throw err
  }

  // 2. Exchange anyToken for Page Access Token & Page Name
  const pageInfo = await graphFn(cleanPageId, cleanToken, {
    method: "GET",
    params: { fields: "id,name,access_token" },
  })
  const pageToken = pageInfo?.access_token || cleanToken
  const pageName = pageInfo?.name || existing?.pageName || `Page ${cleanPageId}`

  // 3. Fetch leadgen forms (preserving existing enabled toggles on reconnect)
  const forms = await fetchAndMergePageForms(cleanPageId, pageToken, existing?.forms || [], { graph: graphFn })

  // 4. Subscribe Page to app leadgen webhooks (except BYO polling method)
  let subscribedAt = existing?.subscribedAt || null
  if (cleanMethod !== "byo") {
    await graphFn(`${cleanPageId}/subscribed_apps`, pageToken, {
      method: "POST",
      params: { subscribed_fields: "leadgen" },
    })
    subscribedAt = new Date()
  }

  // 5. Encrypt Page Access Token via AES-256-GCM and atomically upsert MetaConnection scoped to tenantId
  const pageTokenEnc = encryptFn(pageToken)

  let conn
  try {
    conn = await MetaConnModel.findOneAndUpdate(
      { pageId: cleanPageId, tenantId: cleanTenantId },
      {
        $set: {
          tenantId: cleanTenantId,
          workspaceId: workspaceId || existing?.workspaceId || null,
          pageId: cleanPageId,
          pageName,
          method: cleanMethod,
          pageTokenEnc,
          forms,
          status: "active",
          subscribedAt,
          lastError: null,
        },
        $setOnInsert: {
          allowedAdIds: [],
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).setOptions({ skipTenantFilter: true })
  } catch (dbErr) {
    if (dbErr && dbErr.code === 11000) {
      const err = new Error("This Facebook Page is already connected to another workspace/tenant.")
      err.status = 409
      err.code = "PAGE_ALREADY_CONNECTED"
      throw err
    }
    throw dbErr
  }

  // 6. Trigger non-blocking 7-day backfill poll
  if (deps.skipBackfill !== true) {
    const sevenDaysAgoUnix = Math.floor((Date.now() - 7 * 24 * 60 * 60 * 1000) / 1000)
    setImmediate(() => {
      Promise.resolve(pollFn(conn, sevenDaysAgoUnix)).catch((err) => {
        console.warn(`[MetaConnect] Non-blocking 7-day backfill warning for page ${cleanPageId}:`, err?.message || err)
      })
    })
  }

  return conn
}

/**
 * Disconnects a Page strictly owned by `tenantId`, best-effort unsubscribes, and removes token.
 */
async function disconnectPage({ tenantId, pageId, deps = {} }) {
  const cleanTenantId = String(tenantId || "").trim()
  const cleanPageId = String(pageId || "").trim()

  const MetaConnModel = deps.MetaConnection || MetaConnection
  const decryptFn = deps.decrypt || decrypt
  const graphFn = deps.graph || graph

  const conn = await MetaConnModel.findOne({
    tenantId: cleanTenantId,
    pageId: cleanPageId,
  }).setOptions({ skipTenantFilter: true })

  if (!conn) {
    const err = new Error("Meta Page connection not found for this organization.")
    err.status = 404
    throw err
  }

  if (conn.method !== "byo") {
    try {
      const pageToken = decryptFn(conn.pageTokenEnc)
      await graphFn(`${cleanPageId}/subscribed_apps`, pageToken, { method: "DELETE" })
    } catch (_) {
      // Best-effort unsubscribe — never block tenant offboarding/disconnect
    }
  }

  await MetaConnModel.deleteOne({ _id: conn._id, tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  return { disconnected: true, pageId: cleanPageId }
}

/**
 * Ensures the tenant has an InboundWebhookConfig and returns it.
 */
async function getOrCreateInboundWebhookConfig(tenantId, workspaceId = null) {
  const cleanTenantId = String(tenantId || "").trim()
  let config = await InboundWebhookConfig.findOne({ tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  if (!config) {
    config = await InboundWebhookConfig.create({
      tenantId: cleanTenantId,
      workspaceId: workspaceId || null,
      webhookKey: InboundWebhookConfig.generateWebhookKey(),
      enabled: true,
    })
  } else if (workspaceId && !config.workspaceId) {
    config.workspaceId = workspaceId
    await config.save().catch(() => {})
  }
  return config
}

/**
 * Rotates the inbound webhook key strictly for `tenantId`.
 */
async function regenerateInboundWebhookKey(tenantId, workspaceId = null) {
  const cleanTenantId = String(tenantId || "").trim()
  const newKey = InboundWebhookConfig.generateWebhookKey()
  const setFields = { webhookKey: newKey, enabled: true }
  if (workspaceId) {
    setFields.workspaceId = workspaceId
  }
  const config = await InboundWebhookConfig.findOneAndUpdate(
    { tenantId: cleanTenantId },
    { $set: setFields },
    { upsert: true, new: true }
  ).setOptions({ skipTenantFilter: true })
  return config
}

/**
 * Tenant offboarding cleanup helper: deletes all Meta connections and inbound webhook config for `tenantId`.
 */
async function purgeTenantMetaIntegrations(tenantId) {
  const cleanTenantId = String(tenantId || "").trim()
  if (!cleanTenantId) return { connectionsDeleted: 0, webhooksDeleted: 0 }

  const conns = await MetaConnection.find({ tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  for (const c of conns) {
    await disconnectPage({ tenantId: cleanTenantId, pageId: c.pageId }).catch(() => {})
  }
  const delConns = await MetaConnection.deleteMany({ tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  const delHooks = await InboundWebhookConfig.deleteMany({ tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  return {
    connectionsDeleted: conns.length + (delConns.deletedCount || 0),
    webhooksDeleted: delHooks.deletedCount || 0,
  }
}

module.exports = {
  OAUTH_STATE_TTL_MS,
  validateReturnOrigin,
  signOAuthState,
  verifyOAuthState,
  consumeOAuthStateNonce,
  verifyOAuthStateForCallback,
  buildMetaOAuthUrl,
  exchangeOAuthCode,
  fetchAndMergePageForms,
  connectPage,
  disconnectPage,
  getOrCreateInboundWebhookConfig,
  regenerateInboundWebhookKey,
  purgeTenantMetaIntegrations,
}
