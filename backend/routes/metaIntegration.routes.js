const express = require("express")
const MetaConnection = require("../models/MetaConnection")
const { authenticate, requireAccountAdmin } = require("../middleware/authMiddleware")
const { decrypt } = require("../utils/metaVault")
const {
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
} = require("../services/metaConnect.service")
const { pollConnection } = require("../services/metaPoller.service")

/**
 * Multi-Tenant Meta Lead Ads Management Routes (`/api/integrations/meta/*`)
 *
 * Security Guardrails:
 * 1. Tenant ID is derived EXCLUSIVELY from authenticated `req.user` (never from body/params/query).
 * 2. All endpoints require Tenant Admin / Owner (`authenticate` + `requireAccountAdmin`).
 *    Normal sales agents strictly receive `403 Forbidden`.
 * 3. Encrypted Page tokens (`pageTokenEnc`) are NEVER returned to clients.
 */

const router = express.Router()

function getAuthenticatedTenantId(req) {
  // Strictly derive from authenticated user/session context — NEVER from req.body/req.params/req.query
  const tenantId = req.user?.tenantId ? String(req.user.tenantId).trim() : ""
  return tenantId || null
}

function getAuthenticatedUserId(req) {
  const id = req.user?.id || req.user?._id
  return id ? String(id) : null
}

function getPublicBaseUrl(req) {
  const envUrl = (process.env.BACKEND_URL || "").trim().replace(/\/+$/, "")
  if (envUrl) return envUrl
  const protocol = req.headers?.["x-forwarded-proto"] || req.protocol || "https"
  const host =
    req.headers?.["x-forwarded-host"] ||
    (typeof req.get === "function" ? req.get("host") : null) ||
    "localhost:5000"
  return `${protocol}://${host}`
}

function sanitizeConnection(conn) {
  if (!conn) return null
  const obj = typeof conn.toObject === "function" ? conn.toObject() : { ...conn }
  return {
    id: obj._id ? String(obj._id) : obj.id,
    pageId: obj.pageId,
    pageName: obj.pageName || "",
    method: obj.method,
    forms: Array.isArray(obj.forms)
      ? obj.forms.map((f) => ({
          id: String(f.id),
          name: f.name || "",
          status: f.status || "ACTIVE",
          enabled: f.enabled !== false,
        }))
      : [],
    allowedAdIds: Array.isArray(obj.allowedAdIds) ? obj.allowedAdIds : [],
    status: obj.status || "active",
    subscribedAt: obj.subscribedAt || null,
    lastWebhookAt: obj.lastWebhookAt || null,
    lastPollAt: obj.lastPollAt || null,
    lastError: obj.lastError || null,
    createdAt: obj.createdAt || null,
    updatedAt: obj.updatedAt || null,
  }
}

/**
 * PUBLIC GET /api/integrations/meta/oauth/callback
 * Mounted BEFORE authenticate/requireAccountAdmin because Meta redirects the user's browser
 * here directly without an Authorization header.
 *
 * Verifies signed `state` (HMAC + TTL + dynamic env/tenant returnOrigin check) and
 * issues a 302 redirect back to the originating tenant's `/integrations/meta/callback`.
 */
router.get("/oauth/callback", async (req, res) => {
  try {
    const rawState = typeof req.query?.state === "string" ? req.query.state : ""
    const verified = await verifyOAuthStateForCallback(rawState)

    const targetUrl = new URL("/integrations/meta/callback", verified.returnOrigin)
    const forwardParams = ["code", "state", "error", "error_reason", "error_description"]
    for (const key of forwardParams) {
      const val = req.query?.[key]
      if (typeof val === "string" && val.length > 0) {
        targetUrl.searchParams.set(key, val)
      }
    }

    return res.redirect(302, targetUrl.toString())
  } catch (err) {
    return res.status(400).json({
      success: false,
      error: err.message || "Invalid, expired, or disallowed Meta OAuth callback state.",
    })
  }
})

// Enforce authentication + Tenant Admin/Owner RBAC on every management route below
router.use(authenticate, requireAccountAdmin)

/**
 * GET /api/integrations/meta/status
 * Returns tenant's MetaConnections (tokens strictly stripped) + InboundWebhookConfig status.
 */
router.get("/status", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const workspaceId = req.tenantContext?.workspaceId || null
    const [connections, inboundConfig] = await Promise.all([
      MetaConnection.find({ tenantId })
        .sort({ createdAt: -1 })
        .setOptions({ skipTenantFilter: true }),
      getOrCreateInboundWebhookConfig(tenantId, workspaceId),
    ])

    const baseUrl = getPublicBaseUrl(req)
    const sanitizedConnections = connections.map(sanitizeConnection)
    const primary = sanitizedConnections[0] || null

    return res.status(200).json({
      success: true,
      connected: sanitizedConnections.some((c) => c.status === "active"),
      connections: sanitizedConnections,
      // Backward-compatible summary fields for Lead Feeds overview badge
      webhookUrl: `${baseUrl}/api/webhooks/meta`,
      verifyToken: (process.env.META_VERIFY_TOKEN || "").trim() || null,
      oauthConfigured: Boolean((process.env.META_APP_ID || "").trim() && (process.env.META_OAUTH_REDIRECT_URI || "").trim()),
      inboundWebhook: {
        enabled: inboundConfig.enabled !== false,
        webhookKey: inboundConfig.webhookKey,
        url: `${baseUrl}/api/webhooks/inbound/${inboundConfig.webhookKey}`,
        lastReceivedAt: inboundConfig.lastReceivedAt || null,
      },
      integration: primary
        ? {
            id: primary.id,
            status: primary.status,
            pageId: primary.pageId,
            pageName: primary.pageName,
            lastEventAt: primary.lastWebhookAt || primary.lastPollAt || null,
          }
        : null,
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to load Meta Lead Ads status.",
    })
  }
})

/**
 * POST /api/integrations/meta/connect/manual
 * Connects a Page via `partner` or `byo` using `pageId` and `accessToken`.
 */
router.post("/connect/manual", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const { pageId, accessToken, method = "partner" } = req.body || {}
    if (!["partner", "byo"].includes(method)) {
      return res.status(400).json({
        success: false,
        error: "method must be either 'partner' or 'byo'.",
      })
    }

    const workspaceId = req.tenantContext?.workspaceId || null
    const conn = await connectPage({
      tenantId,
      workspaceId,
      pageId,
      anyToken: accessToken,
      method,
    })

    return res.status(200).json({
      success: true,
      message: `Connected Facebook Page "${conn.pageName}" (${conn.pageId}).`,
      connection: sanitizeConnection(conn),
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      code: err.code || undefined,
      error: err.message || "Failed to connect Meta Page.",
    })
  }
})

/**
 * GET /api/integrations/meta/oauth/url
 * Generates Facebook Login for Business OAuth URL with HMAC-signed state bound to
 * tenantId, userId, and dynamically validated frontend returnOrigin (env base domains or active tenant domain).
 */
router.get("/oauth/url", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    const userId = getAuthenticatedUserId(req)
    if (!tenantId || !userId) {
      return res.status(403).json({ success: false, error: "Authenticated tenant admin session required." })
    }

    const rawOrigin = req.get("origin") || (typeof req.query?.returnOrigin === "string" ? req.query.returnOrigin : "")
    const { url, state, returnOrigin } = await buildMetaOAuthUrl({
      tenantId,
      userId,
      returnOrigin: rawOrigin,
    })
    return res.status(200).json({
      success: true,
      url,
      state,
      returnOrigin,
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to generate Meta OAuth URL.",
    })
  }
})

/**
 * POST /api/integrations/meta/oauth/exchange
 * Verifies signed state + tenant match, exchanges OAuth code, calls /me/accounts,
 * and returns selectable Pages without persisting raw user token.
 */
router.post("/oauth/exchange", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const { code, state } = req.body || {}
    verifyOAuthState(state, tenantId)

    const { pages } = await exchangeOAuthCode({ code })
    return res.status(200).json({
      success: true,
      pages,
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Meta OAuth exchange failed.",
    })
  }
})

/**
 * POST /api/integrations/meta/oauth/select-page
 * Verifies signed state + tenant match and connects the chosen Page with method='oauth'.
 */
router.post("/oauth/select-page", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const { state, pageId, accessToken } = req.body || {}
    const statePayload = verifyOAuthState(state, tenantId, { consume: false })

    const workspaceId = req.tenantContext?.workspaceId || null
    const conn = await connectPage({
      tenantId,
      workspaceId,
      pageId,
      anyToken: accessToken,
      method: "oauth",
    })

    consumeOAuthStateNonce(statePayload)

    return res.status(200).json({
      success: true,
      message: `Connected Facebook Page "${conn.pageName}" via OAuth.`,
      connection: sanitizeConnection(conn),
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      code: err.code || undefined,
      error: err.message || "Failed to connect selected Meta Page.",
    })
  }
})

/**
 * PATCH /api/integrations/meta/connections/:pageId/filters
 * Updates per-form enabled flags, allowedAdIds, or status ('active' | 'paused') strictly scoped to tenantId.
 */
router.patch("/connections/:pageId/filters", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const pageId = String(req.params.pageId || "").trim()
    const conn = await MetaConnection.findOne({ tenantId, pageId }).setOptions({ skipTenantFilter: true })
    if (!conn) {
      return res.status(404).json({ success: false, error: "Meta Page connection not found for this organization." })
    }

    const { forms, allowedAdIds, status } = req.body || {}

    if (Array.isArray(forms)) {
      const enabledById = new Map()
      for (const f of forms) {
        if (f && f.id !== undefined) {
          enabledById.set(String(f.id), Boolean(f.enabled))
        }
      }
      conn.forms = (conn.forms || []).map((existingForm) => {
        const fid = String(existingForm.id)
        return {
          id: fid,
          name: existingForm.name,
          status: existingForm.status,
          enabled: enabledById.has(fid) ? enabledById.get(fid) : existingForm.enabled !== false,
        }
      })
    }

    if (Array.isArray(allowedAdIds)) {
      conn.allowedAdIds = Array.from(
        new Set(allowedAdIds.map((id) => String(id || "").trim()).filter(Boolean))
      )
    }

    if (status !== undefined) {
      if (!["active", "paused"].includes(status)) {
        return res.status(400).json({ success: false, error: "status must be 'active' or 'paused'." })
      }
      conn.status = status
    }

    await conn.save()

    return res.status(200).json({
      success: true,
      message: "Meta Lead Ads filters updated.",
      connection: sanitizeConnection(conn),
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to update Meta connection filters.",
    })
  }
})

/**
 * POST /api/integrations/meta/connections/:pageId/sync-now
 * Refreshes leadgen forms list and triggers an immediate poll for this tenant's Page.
 */
router.post("/connections/:pageId/sync-now", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const pageId = String(req.params.pageId || "").trim()
    const conn = await MetaConnection.findOne({ tenantId, pageId }).setOptions({ skipTenantFilter: true })
    if (!conn) {
      return res.status(404).json({ success: false, error: "Meta Page connection not found for this organization." })
    }

    const pageToken = decrypt(conn.pageTokenEnc)
    const refreshedForms = await fetchAndMergePageForms(pageId, pageToken, conn.forms || [])
    conn.forms = refreshedForms
    await conn.save()

    const days = Math.min(30, Math.max(1, Number(req.body?.days) || 7))
    const sinceUnix = Math.floor((Date.now() - days * 24 * 60 * 60 * 1000) / 1000)
    const pollResult = await pollConnection(conn, sinceUnix)

    const updatedConn = await MetaConnection.findOne({ _id: conn._id, tenantId }).setOptions({ skipTenantFilter: true })

    return res.status(200).json({
      success: true,
      message: `Synced ${refreshedForms.length} form(s) and polled recent leads.`,
      pollResult,
      connection: sanitizeConnection(updatedConn || conn),
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to sync Meta Page.",
    })
  }
})

/**
 * DELETE /api/integrations/meta/connections/:pageId
 * Disconnects the Page and removes encrypted token strictly scoped to tenantId.
 */
router.delete("/connections/:pageId", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const pageId = String(req.params.pageId || "").trim()
    await disconnectPage({ tenantId, pageId })

    return res.status(200).json({
      success: true,
      message: "Facebook Page disconnected and encrypted token removed.",
      pageId,
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to disconnect Meta Page.",
    })
  }
})

/**
 * POST /api/integrations/meta/inbound-webhook/regenerate
 * Rotates the tenant's unique 48-char hex inbound webhookKey.
 */
router.post("/inbound-webhook/regenerate", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context missing from authenticated session." })
    }

    const workspaceId = req.tenantContext?.workspaceId || null
    const config = await regenerateInboundWebhookKey(tenantId, workspaceId)
    const baseUrl = getPublicBaseUrl(req)

    return res.status(200).json({
      success: true,
      message: "Inbound webhook URL regenerated. Update Zapier / Pabbly / Make with the new URL.",
      inboundWebhook: {
        enabled: config.enabled !== false,
        webhookKey: config.webhookKey,
        url: `${baseUrl}/api/webhooks/inbound/${config.webhookKey}`,
        lastReceivedAt: config.lastReceivedAt || null,
      },
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to regenerate inbound webhook key.",
    })
  }
})

module.exports = router
