const crypto = require("crypto")
const mongoose = require("mongoose")
const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const Lead = require("../models/Lead")
const User = require("../models/User")
const Account = require("../models/Account")
const leadService = require("./leadService")
const assignmentService = require("./assignmentService")
const audit = require("./auditService")
const { normalizeSource } = require("../models/LeadSource")
const { runWithTenantContext } = require("../middleware/tenantContext")
const {
  isUtmOrTrackingKey,
  buildNonWebsiteLeadAttribution,
} = require("../utils/leadAttribution")

/**
 * Leads-365 CRM - Meta (Facebook + Instagram) Lead Ads Service (Phase 12)
 *
 * Provides:
 * - Webhook handshake verification (hub.verify_token & hub.challenge)
 * - Timing-safe X-Hub-Signature-256 HMAC verification
 * - Page Access Token & permission validation before subscription
 * - Meta Graph API client (forms discovery, leadgen details, ad attribution, form subscription, lead reconciliation)
 * - Standard & custom field mapping (full_name, email, phone, city, formId, pageId, campaign/ad metadata)
 * - Source attribution: Facebook vs Instagram normalized via Phase 11 LeadSource
 * - Idempotent lead creation and assignment via shared leadService
 * - Reconnect-needed detection on expired/invalid tokens or revoked permissions
 * - Reconciliation and historical backfill engine using actual Meta Form IDs
 */

const DEFAULT_GRAPH_VERSION = "v21.0"
const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com"
const DEFAULT_VERIFY_TOKEN = "leadflow_meta_verify_token_2026"

const REQUIRED_META_SCOPES = ["leads_retrieval", "pages_manage_metadata"]
const PLACEHOLDER_FORM_IDS = new Set([
  "default_form",
  "default",
  "placeholder",
  "your_form_id",
  "form_id",
  "sample_form",
  "test_form_placeholder",
  "none",
  "null",
  "undefined",
  "na",
  "n/a",
])

/**
 * Redacts access tokens, app secrets, and bearer credentials from log/error strings.
 */
function redactMetaSecrets(input) {
  if (!input || typeof input !== "string") return input ? String(input) : ""
  return input
    .replace(/(access_token|appsecret_proof|client_secret)=([^&\s]+)/gi, "$1=[REDACTED]")
    .replace(/\bEAA[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_META_TOKEN]")
}

/**
 * Emits structured operational logs for Meta Lead Ads without tokens, secrets, or lead PII.
 */
function logMetaEvent(level, event, details = {}) {
  const safePayload = {
    service: "meta_lead_ads",
    event,
    timestamp: new Date().toISOString(),
  }
  const allowedKeys = [
    "tenantId",
    "integrationId",
    "pageId",
    "formId",
    "leadgenId",
    "eventId",
    "action",
    "status",
    "metaCode",
    "metaSubcode",
    "httpStatus",
    "formsCount",
    "scanned",
    "imported",
    "skipped",
    "failedForms",
    "queuedCount",
    "subscribed",
    "reconnectNeeded",
    "missingPermissions",
    "reason",
  ]
  for (const key of allowedKeys) {
    if (details[key] !== undefined && details[key] !== null && details[key] !== "") {
      safePayload[key] = details[key]
    }
  }
  if (details.error) {
    safePayload.error = redactMetaSecrets(String(details.error)).slice(0, 300)
  }

  const logger = level === "error" ? console.error : level === "warn" ? console.warn : console.info
  logger(`[MetaLeadAds] ${JSON.stringify(safePayload)}`)
}

/**
 * Returns true if a Meta Form ID is empty, a placeholder (e.g. 'default_form'), or malformed.
 */
function isPlaceholderOrInvalidFormId(formId) {
  if (formId === null || formId === undefined) return true
  const clean = String(formId).trim()
  if (!clean) return true
  if (PLACEHOLDER_FORM_IDS.has(clean.toLowerCase())) return true
  if (!/^[a-zA-Z0-9_-]+$/.test(clean)) return true
  return false
}

/**
 * Validates a Meta Form ID and throws a structured 400 error if it is a placeholder or malformed.
 */
function validateMetaFormId(formId) {
  const clean = typeof formId === "string" || typeof formId === "number" ? String(formId).trim() : ""
  if (isPlaceholderOrInvalidFormId(clean)) {
    const err = new Error(
      `Invalid or placeholder Meta form ID '${clean || "(empty)"}' is not allowed. Actual Meta Lead Form IDs must be fetched from the Page.`
    )
    err.code = "INVALID_META_FORM_ID"
    err.statusCode = 400
    throw err
  }
  return clean
}

/**
 * Normalizes an array/value of form IDs or form objects, stripping invalid/placeholder entries.
 */
function sanitizeMetaFormIds(rawForms) {
  const list = Array.isArray(rawForms) ? rawForms : rawForms ? [rawForms] : []
  const validIds = []
  const seen = new Set()

  for (const entry of list) {
    const rawId = entry && typeof entry === "object" ? entry.id || entry.formId : entry
    if (!isPlaceholderOrInvalidFormId(rawId)) {
      const cleanId = String(rawId).trim()
      if (!seen.has(cleanId)) {
        seen.add(cleanId)
        validIds.push(cleanId)
      }
    }
  }
  return validIds
}

function buildGraphError(message, { status = 502, code = "META_GRAPH_ERROR", metaCode = null, metaSubcode = null, metaType = null, missingPermissions = null } = {}) {
  const safeMsg = redactMetaSecrets(message || `Meta Graph API error (${status})`)
  const err = new Error(safeMsg)
  err.status = status
  err.statusCode = status
  err.code = code
  err.metaCode = metaCode
  err.metaSubcode = metaSubcode
  err.metaType = metaType
  if (missingPermissions) {
    err.missingPermissions = missingPermissions
  }
  return err
}

function mapMetaHttpStatus(metaCode, fallbackStatus = 400) {
  if (metaCode === 190) return 401
  if (metaCode === 10 || metaCode === 200 || metaCode === 210) return 403
  if (fallbackStatus >= 500) return 502
  if (fallbackStatus >= 400 && fallbackStatus < 500) return fallbackStatus
  return 400
}

function isTokenOrPermissionError(err) {
  if (!err) return false
  if ([190, 210, 200, 10].includes(err.metaCode)) return true
  if (err.code === "INVALID_PAGE_ACCESS_TOKEN" || err.code === "MISSING_META_PERMISSIONS") return true
  if (typeof err.message === "string" && (err.message.includes("OAuthException") || err.message.includes("(#210)"))) {
    return true
  }
  return false
}

/**
 * Verifies Meta webhook GET verification handshake.
 * 
 * @param {object} query - Express req.query
 * @param {string} [configuredVerifyToken] - Verify token from tenant integration or env
 * @returns {{ isValid: boolean, challenge: string|null }}
 */
function verifyWebhookHandshake(query = {}, configuredVerifyToken) {
  const mode = query["hub.mode"]
  const token = query["hub.verify_token"]
  const challenge = query["hub.challenge"]

  const expectedToken =
    configuredVerifyToken ||
    process.env.META_VERIFY_TOKEN ||
    DEFAULT_VERIFY_TOKEN

  if (mode === "subscribe" && token && expectedToken && token.trim() === expectedToken.trim()) {
    return {
      isValid: true,
      challenge: challenge || "",
    }
  }

  return {
    isValid: false,
    challenge: null,
  }
}

/**
 * Timing-safe verification of X-Hub-Signature-256 HMAC signature.
 * 
 * @param {string|Buffer} rawBody - Raw unparsed webhook request payload
 * @param {string} signatureHeader - 'X-Hub-Signature-256' header (format: 'sha256=<hex>')
 * @param {string} appSecret - Meta App Secret
 * @returns {boolean} True if signature is cryptographically authentic
 */
function verifyWebhookSignature(rawBody, signatureHeader, appSecret) {
  if (!rawBody || !signatureHeader || !appSecret) return false

  const cleanHeader = signatureHeader.trim()
  if (!cleanHeader.startsWith("sha256=")) return false

  const incomingHash = cleanHeader.slice(7).trim()
  if (incomingHash.length !== 64) return false

  try {
    const rawBuffer = Buffer.isBuffer(rawBody)
      ? rawBody
      : Buffer.from(typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody), "utf8")

    const expectedHash = crypto
      .createHmac("sha256", appSecret.trim())
      .update(rawBuffer)
      .digest("hex")

    const incomingBuffer = Buffer.from(incomingHash, "hex")
    const expectedBuffer = Buffer.from(expectedHash, "hex")

    if (incomingBuffer.length !== expectedBuffer.length) return false

    return crypto.timingSafeEqual(incomingBuffer, expectedBuffer)
  } catch (err) {
    return false
  }
}

/**
 * Executes an HTTP request against Meta Graph API or mock handler.
 */
async function graphApiRequest(endpoint, options = {}, customFetch = null) {
  const baseUrl = process.env.META_GRAPH_BASE_URL || DEFAULT_GRAPH_BASE_URL
  const version = process.env.META_GRAPH_VERSION || DEFAULT_GRAPH_VERSION
  const url = `${baseUrl}/${version}/${endpoint.replace(/^\//, "")}`

  const fetcher = customFetch || global.fetch
  if (!fetcher) {
    throw buildGraphError("HTTP fetch is not available in environment", {
      status: 500,
      code: "FETCH_UNAVAILABLE",
    })
  }

  let res
  try {
    res = await fetcher(url, options)
  } catch (networkErr) {
    throw buildGraphError(`Meta Graph API network error: ${networkErr?.message || "Request failed"}`, {
      status: 502,
      code: "META_NETWORK_ERROR",
    })
  }

  let data = {}
  if (typeof res.json === "function") {
    try {
      data = await res.json()
    } catch (_) {
      data = {}
    }
  } else if (typeof res.text === "function") {
    try {
      const rawText = await res.text()
      data = rawText ? JSON.parse(rawText) : {}
    } catch (_) {
      data = {}
    }
  }

  if (!res.ok || data?.error) {
    const metaCode = data?.error?.code || null
    const metaSubcode = data?.error?.error_subcode || null
    const metaType = data?.error?.type || null
    throw buildGraphError(data?.error?.message || `Meta Graph API error (${res.status})`, {
      status: mapMetaHttpStatus(metaCode, res.status),
      code: metaCode ? `META_GRAPH_${metaCode}` : "META_GRAPH_ERROR",
      metaCode,
      metaSubcode,
      metaType,
    })
  }

  return data || {}
}

/**
 * Validates that the supplied token is an active Page Access Token for the specified Page ID
 * and verifies required permissions when App credentials allow /debug_token inspection.
 */
async function validatePageAccessToken(pageId, pageAccessToken, options = {}, customFetch = null) {
  const cleanPageId = pageId !== undefined && pageId !== null ? String(pageId).trim() : ""
  const cleanToken = typeof pageAccessToken === "string" ? pageAccessToken.trim() : ""

  if (!cleanPageId || !/^[a-zA-Z0-9_-]+$/.test(cleanPageId)) {
    throw buildGraphError("Valid Facebook Page ID is required", {
      status: 400,
      code: "INVALID_PAGE_ID",
    })
  }

  if (!cleanToken || cleanToken.length < 6) {
    throw buildGraphError("Valid Meta Page Access Token is required", {
      status: 400,
      code: "MISSING_PAGE_ACCESS_TOKEN",
    })
  }

  // 1. Check token identity via /me (a Page Access Token resolves to the Page itself, whereas a User token resolves to a User ID)
  const me = await graphApiRequest(
    `/me?fields=id,name&access_token=${encodeURIComponent(cleanToken)}`,
    { method: "GET" },
    customFetch
  )

  if (me && me.id !== undefined && me.id !== null && String(me.id).trim() !== cleanPageId) {
    throw buildGraphError(
      `Invalid Page Access Token: provided token belongs to Meta ID '${me.id}' instead of Page '${cleanPageId}'. A Page Access Token for Page ${cleanPageId} is required (not a User Access Token or token for another Page).`,
      {
        status: 400,
        code: "INVALID_PAGE_ACCESS_TOKEN",
        metaCode: 210,
      }
    )
  }

  // 2. Inspect token type & permissions via /debug_token when App ID & App Secret are configured
  const appId = (options.appId || process.env.META_APP_ID || "").trim()
  const appSecret = (options.appSecret || process.env.META_APP_SECRET || "").trim()
  let scopes = []

  if (appId && appSecret && options.skipDebugToken !== true) {
    try {
      const appAccessToken = `${appId}|${appSecret}`
      const debugRes = await graphApiRequest(
        `/debug_token?input_token=${encodeURIComponent(cleanToken)}&access_token=${encodeURIComponent(appAccessToken)}`,
        { method: "GET" },
        customFetch
      )

      const debugData = debugRes?.data
      if (debugData && typeof debugData === "object") {
        if (debugData.is_valid === false) {
          throw buildGraphError(
            debugData.error?.message || "Meta Page Access Token is invalid or expired.",
            {
              status: 401,
              code: "INVALID_PAGE_ACCESS_TOKEN",
              metaCode: debugData.error?.code || 190,
            }
          )
        }

        if (debugData.type && String(debugData.type).toUpperCase() !== "PAGE") {
          throw buildGraphError(
            `Invalid token type '${debugData.type}'. A Meta Page Access Token is required for Lead Ads.`,
            {
              status: 400,
              code: "INVALID_PAGE_ACCESS_TOKEN",
              metaCode: 210,
            }
          )
        }

        if (debugData.profile_id && String(debugData.profile_id).trim() !== cleanPageId) {
          throw buildGraphError(
            `Page Access Token profile ID '${debugData.profile_id}' does not match Page ID '${cleanPageId}'.`,
            {
              status: 400,
              code: "INVALID_PAGE_ACCESS_TOKEN",
              metaCode: 210,
            }
          )
        }

        const scopeSet = new Set()
        if (Array.isArray(debugData.scopes)) {
          debugData.scopes.forEach((s) => s && scopeSet.add(String(s).trim()))
        }
        if (Array.isArray(debugData.granular_scopes)) {
          debugData.granular_scopes.forEach((gs) => gs?.scope && scopeSet.add(String(gs.scope).trim()))
        }
        scopes = Array.from(scopeSet)

        if (scopes.length > 0) {
          const missingPermissions = REQUIRED_META_SCOPES.filter((reqScope) => !scopeSet.has(reqScope))
          if (missingPermissions.length > 0) {
            throw buildGraphError(
              `Page Access Token is missing required Meta permissions: ${missingPermissions.join(", ")}.`,
              {
                status: 403,
                code: "MISSING_META_PERMISSIONS",
                metaCode: 200,
                missingPermissions,
              }
            )
          }
        }
      }
    } catch (debugErr) {
      if (
        debugErr.code === "INVALID_PAGE_ACCESS_TOKEN" ||
        debugErr.code === "MISSING_META_PERMISSIONS"
      ) {
        throw debugErr
      }
      logMetaEvent("warn", "debug_token_skipped", {
        pageId: cleanPageId,
        metaCode: debugErr.metaCode,
        error: debugErr.message,
      })
    }
  }

  return {
    valid: true,
    pageId: cleanPageId,
    pageName: me?.name ? String(me.name).trim() : "",
    scopes,
  }
}

/**
 * Fetches actual Lead Gen forms configured on a Facebook Page using Page Access Token.
 */
async function fetchPageLeadForms(pageId, pageAccessToken, options = {}, customFetch = null) {
  const cleanPageId = pageId !== undefined && pageId !== null ? String(pageId).trim() : ""
  const cleanToken = typeof pageAccessToken === "string" ? pageAccessToken.trim() : ""

  if (!cleanPageId || !/^[a-zA-Z0-9_-]+$/.test(cleanPageId)) {
    throw buildGraphError("Valid Facebook Page ID is required to fetch lead forms", {
      status: 400,
      code: "INVALID_PAGE_ID",
    })
  }
  if (!cleanToken) {
    throw buildGraphError("Page Access Token is required to fetch lead forms", {
      status: 400,
      code: "MISSING_PAGE_ACCESS_TOKEN",
    })
  }

  const limit = Math.min(200, Math.max(1, Number(options.limit) || 100))
  const maxPages = Math.min(10, Math.max(1, Number(options.maxPages) || 5))
  const forms = []
  const formIds = []
  const seenIds = new Set()
  const seenCursors = new Set()
  let after = null
  let hasDataArray = false

  for (let page = 0; page < maxPages; page++) {
    let query = `?fields=id,name,status,leads_count,created_time&limit=${limit}&access_token=${encodeURIComponent(cleanToken)}`
    if (after) {
      query += `&after=${encodeURIComponent(after)}`
    }

    const res = await graphApiRequest(`/${encodeURIComponent(cleanPageId)}/leadgen_forms${query}`, { method: "GET" }, customFetch)
    if (Array.isArray(res?.data)) {
      hasDataArray = true
      for (const item of res.data) {
        if (!item || isPlaceholderOrInvalidFormId(item.id)) continue
        const cleanFormId = String(item.id).trim()
        if (seenIds.has(cleanFormId)) continue
        seenIds.add(cleanFormId)
        formIds.push(cleanFormId)
        forms.push({
          id: cleanFormId,
          name: item.name ? String(item.name).trim() : `Form ${cleanFormId}`,
          status: item.status || "ACTIVE",
          leads_count: typeof item.leads_count === "number" ? item.leads_count : null,
          created_time: item.created_time || null,
        })
      }
    }

    const nextCursor = res?.paging?.next && res?.paging?.cursors?.after ? String(res.paging.cursors.after) : null
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break
    }
    seenCursors.add(nextCursor)
    after = nextCursor
  }

  return {
    forms,
    formIds,
    hasDataArray,
  }
}

/**
 * Fetches full lead payload from Meta Graph API using decrypted page access token.
 */
async function fetchLeadgenDetails(leadgenId, pageAccessToken, customFetch = null) {
  const cleanLeadgenId = leadgenId !== undefined && leadgenId !== null ? String(leadgenId).trim() : ""
  const cleanToken = typeof pageAccessToken === "string" ? pageAccessToken.trim() : ""

  if (!cleanLeadgenId || !cleanToken || !/^[a-zA-Z0-9_-]+$/.test(cleanLeadgenId)) {
    throw buildGraphError("Missing or invalid leadgenId or pageAccessToken", {
      status: 400,
      code: "INVALID_LEADGEN_REQUEST",
    })
  }

  return await graphApiRequest(
    `/${encodeURIComponent(cleanLeadgenId)}?fields=id,created_time,field_data,form_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform,is_organic&access_token=${encodeURIComponent(cleanToken)}`,
    { method: "GET" },
    customFetch
  )
}

/**
 * Fetches Ad attribution metadata (campaign, adset, ad name).
 */
async function fetchAdDetails(adId, pageAccessToken, customFetch = null) {
  const cleanAdId = adId !== undefined && adId !== null ? String(adId).trim() : ""
  if (!cleanAdId || cleanAdId === "0" || !pageAccessToken) return null

  try {
    return await graphApiRequest(
      `/${encodeURIComponent(cleanAdId)}?fields=name,campaign{id,name},adset{id,name}&access_token=${encodeURIComponent(String(pageAccessToken).trim())}`,
      { method: "GET" },
      customFetch
    )
  } catch (err) {
    // Non-fatal if ad details cannot be fetched
    return null
  }
}

/**
 * Subscribes a Facebook Page to the leadgen webhook field using a validated Page Access Token.
 */
async function subscribePageToLeadgen(pageId, pageAccessToken, customFetch = null) {
  const cleanPageId = pageId !== undefined && pageId !== null ? String(pageId).trim() : ""
  const cleanToken = typeof pageAccessToken === "string" ? pageAccessToken.trim() : ""

  if (!cleanPageId || !cleanToken) {
    throw buildGraphError("Missing required pageId or pageAccessToken to subscribe page", {
      status: 400,
      code: "MISSING_PAGE_ACCESS_TOKEN",
    })
  }

  const res = await graphApiRequest(
    `/${encodeURIComponent(cleanPageId)}/subscribed_apps?subscribed_fields=leadgen&access_token=${encodeURIComponent(cleanToken)}`,
    { method: "POST" },
    customFetch
  )

  if (!res || res.success !== true) {
    throw buildGraphError(
      `Meta Graph API did not confirm leadgen subscription for Page ${cleanPageId}.`,
      {
        status: 502,
        code: "META_SUBSCRIPTION_FAILED",
      }
    )
  }

  return res
}

/**
 * Fetches form leads for reconciliation or historical backfill.
 * Never permits placeholder form IDs such as 'default_form'.
 */
async function fetchFormLeads(formId, pageAccessToken, options = {}, customFetch = null) {
  const cleanFormId = validateMetaFormId(formId)
  const cleanToken = typeof pageAccessToken === "string" ? pageAccessToken.trim() : ""

  if (!cleanToken) {
    throw buildGraphError("Missing required pageAccessToken", {
      status: 400,
      code: "MISSING_PAGE_ACCESS_TOKEN",
    })
  }

  const { since, limit = 50, after } = options
  let query = `?fields=id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform,form_id&limit=${limit}&access_token=${encodeURIComponent(cleanToken)}`
  if (since) {
    const unixTimestamp = since instanceof Date ? Math.floor(since.getTime() / 1000) : since
    query += `&since=${unixTimestamp}`
  }
  if (after) {
    query += `&after=${encodeURIComponent(after)}`
  }

  return await graphApiRequest(`/${encodeURIComponent(cleanFormId)}/leads${query}`, { method: "GET" }, customFetch)
}

/**
 * Maps Meta field_data array into normalized CRM Lead payload.
 *
 * @param {object} metaLead - Raw Meta lead object
 * @param {object} integration - Tenant integration document
 * @param {object} [adDetails] - Optional ad attribution metadata
 * @returns {object} Normalized CRM lead payload
 */
function mapMetaLeadToCrmPayload(metaLead = {}, integration = {}, adDetails = null) {
  const fieldData = Array.isArray(metaLead.field_data) ? metaLead.field_data : []
  const answers = {}

  for (const item of fieldData) {
    const name = (item?.name || "").toLowerCase().trim()
    if (!name) continue
    const val = Array.isArray(item.values) && item.values.length > 0 ? item.values[0] : ""
    answers[name] = val !== undefined && val !== null ? String(val) : ""
  }

  // Extract contact fields
  let fullName = answers.full_name || answers.name || answers.customer_name || answers.your_name || ""
  if (!fullName) {
    const fName = answers.first_name || ""
    const lName = answers.last_name || ""
    fullName = `${fName} ${lName}`.trim() || "Meta Lead"
  }

  let email = (answers.email || answers.email_address || answers.work_email || "").toLowerCase().trim()
  let phone = (
    answers.phone_number ||
    answers.phone ||
    answers.mobile_number ||
    answers.mobile ||
    answers.contact_number ||
    answers.whatsapp_number ||
    ""
  ).trim()
  let city = (answers.city || answers.location || answers.town || "").trim()
  let company = (answers.company_name || answers.company || answers.organization || "").trim()

  // Aggregate custom questions into notes
  const standardKeys = new Set([
    "full_name",
    "name",
    "customer_name",
    "your_name",
    "first_name",
    "last_name",
    "email",
    "email_address",
    "work_email",
    "phone_number",
    "phone",
    "mobile_number",
    "mobile",
    "contact_number",
    "whatsapp_number",
    "city",
    "location",
    "town",
    "company_name",
    "company",
    "organization",
  ])
  const customResponses = []
  for (const [key, val] of Object.entries(answers)) {
    if (!standardKeys.has(key) && !isUtmOrTrackingKey(key) && val) {
      customResponses.push(`${key}: ${val}`)
    }
  }
  let message = customResponses.join(" | ")

  // Apply custom fieldMapping if defined in integration
  if (Array.isArray(integration.fieldMapping)) {
    for (const mapping of integration.fieldMapping) {
      const customVal = answers[mapping.sourceField?.toLowerCase()]
      if (customVal !== undefined && customVal !== "") {
        if (mapping.targetField === "name") fullName = String(customVal).trim()
        else if (mapping.targetField === "email") email = String(customVal).toLowerCase().trim()
        else if (mapping.targetField === "phone") phone = String(customVal).trim()
        else if (mapping.targetField === "city") city = String(customVal).trim()
        else if (mapping.targetField === "company") company = String(customVal).trim()
        else if (mapping.targetField === "message") message = message ? `${message} | ${customVal}` : String(customVal)
      }
    }
  }

  // Determine platform: Facebook vs Instagram
  const rawPlatform = (metaLead.platform || "").toLowerCase()
  const isInstagram = rawPlatform.includes("ig") || rawPlatform.includes("instagram")
  const platformSource = isInstagram ? "Instagram" : "Facebook"

  const campaignName = adDetails?.campaign?.name || metaLead.campaign_name || ""
  const adsetName = adDetails?.adset?.name || metaLead.adset_name || ""
  const adName = adDetails?.name || metaLead.ad_name || ""
  const campaignId = adDetails?.campaign?.id || metaLead.campaign_id || ""
  const adSetId = adDetails?.adset?.id || metaLead.adset_id || ""
  const rawAdId = metaLead.ad_id && String(metaLead.ad_id).trim() !== "0" ? String(metaLead.ad_id).trim() : ""
  const resolvedFormId = metaLead.form_id ? String(metaLead.form_id).trim() : ""
  const resolvedPageId = metaLead.page_id ? String(metaLead.page_id).trim() : ""
  const landingPage = `https://facebook.com/leadgen/${resolvedFormId}`

  const attr = buildNonWebsiteLeadAttribution(
    {
      fieldData: metaLead.field_data,
      trackingParameters: metaLead.tracking_parameters,
      body: metaLead,
    },
    {
      source: platformSource.toLowerCase(),
      medium: "paid_social",
      campaign: campaignName,
      content: adName || rawAdId,
      term: adsetName,
      adId: rawAdId,
      adName,
      adSetId: adSetId ? String(adSetId) : "",
      adsetName,
      campaignId: campaignId ? String(campaignId) : "",
      campaignName,
      formId: resolvedFormId,
      fbclid: rawAdId || metaLead.id || "",
      landingPage,
      referrer: platformSource === "Instagram" ? "https://www.instagram.com" : "https://www.facebook.com",
    }
  )

  return {
    name: (fullName || "Meta Lead").slice(0, 100),
    email,
    phone,
    company,
    city,
    message: message.slice(0, 2000),
    formId: resolvedFormId,
    landingPage,
    referrer: platformSource === "Instagram" ? "https://www.instagram.com" : "https://www.facebook.com",
    ...attr.payloadFields,
    platform: platformSource,
    metadata: {
      metaLeadId: metaLead.id,
      metaLeadIds: metaLead.id ? [metaLead.id] : [],
      idempotencyKey: metaLead.id ? `meta_lead_${metaLead.id}` : undefined,
      formId: resolvedFormId,
      pageId: resolvedPageId,
      adId: rawAdId || metaLead.ad_id || "",
      adName,
      adsetId: adSetId || undefined,
      adsetName,
      campaignId: campaignId || undefined,
      campaignName,
      ...attr.metadataFields,
      isOrganic: typeof metaLead.is_organic === "boolean" ? metaLead.is_organic : undefined,
      createdTime: metaLead.created_time,
      receivedVia: "meta_lead_ads",
    },
  }
}

function markIntegrationReconnectState(integration, creds, reason) {
  if (!integration) return
  integration.status = "error"
  if (creds && typeof creds === "object") {
    creds.reconnectNeeded = true
    creds.reconnectReason = reason
    integration.setCredentials(creds)
  }
  const currentSettings = integration.settings?.toObject?.() || integration.settings || {}
  integration.settings = {
    ...currentSettings,
    reconnectNeeded: true,
    reconnectReason: reason,
    lastSubscriptionError: reason,
  }
}

/**
 * Central worker function to ingest a single Meta lead by leadgenId.
 */
async function processMetaLeadIntake({
  eventId,
  tenantId,
  integrationId,
  leadgenId,
  formId,
  pageId,
  adId,
  createdTime,
  customFetch = null,
  prefetchedMetaLead = null,
  isReplay = false,
}) {
  if (!tenantId || !leadgenId) {
    throw new Error("Missing required tenantId or leadgenId for Meta lead intake")
  }

  const cleanTenantId = String(tenantId).trim()
  const cleanLeadgenId = String(leadgenId).trim()

  // 1. Load Integration document (plus IntegrationEvent so failures never leave events stuck in 'queued')
  let integration = null
  if (integrationId) {
    integration = await Integration.findOne({ _id: integrationId, tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  }
  if (!integration) {
    integration = await Integration.findOne({
      tenantId: cleanTenantId,
      type: "meta",
      status: { $in: ["active", "error"] },
    }).setOptions({ skipTenantFilter: true })
  }

  if (!integration) {
    throw new Error(`Active Meta integration not found for tenant: ${cleanTenantId}`)
  }

  let event = null
  if (eventId) {
    event = await IntegrationEvent.findOne({ _id: eventId, tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })
  }

  let creds = null
  try {
    creds = integration.getDecryptedCredentials()
  } catch (decryptErr) {
    const reason = "Unable to decrypt Meta credentials. Reconnection required."
    markIntegrationReconnectState(integration, null, reason)
    integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
    integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
    integration.stats.lastReceivedAt = new Date()
    integration.stats.lastErrorAt = new Date()
    integration.stats.lastErrorMessage = reason
    await integration.save()

    if (event) {
      event.status = "failed"
      event.httpStatus = 500
      event.errorMessage = reason
      await event.save()
    }
    throw new Error(reason)
  }

  if (!creds || (!creds.pageAccessToken && !prefetchedMetaLead)) {
    const reason = "Meta integration missing decrypted pageAccessToken. Reconnection required."
    markIntegrationReconnectState(integration, creds, reason)
    integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
    integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
    integration.stats.lastReceivedAt = new Date()
    integration.stats.lastErrorAt = new Date()
    integration.stats.lastErrorMessage = reason
    await integration.save()

    if (event) {
      event.status = "failed"
      event.httpStatus = 401
      event.errorMessage = reason
      await event.save()
    }
    throw new Error(reason)
  }

  const executionContext = {
    tenantId: cleanTenantId,
    workspaceId: integration.workspaceId || null,
    mode: integration.workspaceId ? "single_workspace" : "standalone",
    isSuperAdmin: false,
    isBackgroundJob: true,
  }

  return await runWithTenantContext(executionContext, async () => {
    try {
      // 1b. Fast idempotency check before calling Meta Graph API
      const alreadyImportedLead = await Lead.findOne({
        tenantId: cleanTenantId,
        deletedAt: null,
        $or: [
          { "metadata.metaLeadId": cleanLeadgenId },
          { "metadata.metaLeadIds": cleanLeadgenId },
        ],
      })
        .setOptions({ skipTenantFilter: true })

      if (alreadyImportedLead) {
        if (event) {
          event.status = "processed"
          event.httpStatus = 200
          event.result = {
            leadId: alreadyImportedLead._id,
            action: "duplicate_skipped",
            message: "Duplicate Meta leadgen_id skipped",
          }
          await event.save()
        }
        logMetaEvent("info", "lead_duplicate_skipped", {
          tenantId: cleanTenantId,
          integrationId: integration._id.toString(),
          leadgenId: cleanLeadgenId,
          action: "duplicate_skipped",
        })
        return {
          success: true,
          action: "duplicate_skipped",
          leadId: alreadyImportedLead._id.toString(),
        }
      }

      // 2. Fetch full lead payload from Meta Graph API (or use prefetched payload on replay)
      let metaLead = prefetchedMetaLead ? { ...prefetchedMetaLead } : null
      if (!metaLead) {
        try {
          metaLead = await fetchLeadgenDetails(cleanLeadgenId, creds.pageAccessToken, customFetch)
        } catch (apiErr) {
          // Check for token expiry / OAuthException (Code 190) or token/permission failure (210/200/10)
          if (isTokenOrPermissionError(apiErr)) {
            const isExpired = apiErr.metaCode === 190 || (apiErr.message && apiErr.message.includes("OAuthException"))
            const reconnectMsg = isExpired
              ? "Page access token expired or permissions revoked. Reconnection required."
              : redactMetaSecrets(apiErr.message || "Invalid Meta Page token or missing permissions. Reconnection required.")

            markIntegrationReconnectState(integration, creds, reconnectMsg)
            integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
            integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
            integration.stats.lastReceivedAt = new Date()
            integration.stats.lastErrorAt = new Date()
            integration.stats.lastErrorMessage = reconnectMsg
            await integration.save()

            if (event) {
              event.status = "failed"
              event.httpStatus = apiErr.status || (isExpired ? 401 : 403)
              event.errorMessage = isExpired ? "Meta Page access token expired. Reconnect needed." : reconnectMsg
              await event.save()
            }

            logMetaEvent("error", "lead_fetch_auth_failed", {
              tenantId: cleanTenantId,
              integrationId: integration._id.toString(),
              leadgenId: cleanLeadgenId,
              pageId: pageId || creds.pageId,
              metaCode: apiErr.metaCode,
              reconnectNeeded: true,
              error: reconnectMsg,
            })

            return {
              success: false,
              reconnectNeeded: true,
              metaCode: apiErr.metaCode || null,
              error: isExpired ? "Meta token expired" : reconnectMsg,
            }
          }
          throw apiErr
        }
      }

      // Attach form_id, page_id, ad_id, created_time if missing in raw lead
      metaLead.id = metaLead.id || cleanLeadgenId
      metaLead.form_id = metaLead.form_id || formId || ""
      metaLead.page_id = metaLead.page_id || pageId || creds.pageId || ""
      metaLead.ad_id = metaLead.ad_id || adId || ""
      metaLead.created_time = metaLead.created_time || createdTime || null

      // 3. Fetch optional ad attribution (skip dummy "0" ad IDs used by Meta Testing Tool)
      let adDetails = null
      if (!prefetchedMetaLead && creds.pageAccessToken && metaLead.ad_id && String(metaLead.ad_id).trim() !== "0") {
        adDetails = await fetchAdDetails(metaLead.ad_id, creds.pageAccessToken, customFetch)
      }

      // 4. Map to CRM Schema
      const crmPayload = mapMetaLeadToCrmPayload(metaLead, integration, adDetails)
      const normalizedSource = await normalizeSource(cleanTenantId, crmPayload.platform || "Facebook")

      // 5. Determine Assignment
      let assignedStaffId = integration.assignedStaffId || "unassigned"
      let assignedTo = integration.assignedStaffName || "Unassigned"

      if (assignedStaffId && assignedStaffId !== "unassigned") {
        const staffUser = mongoose.Types.ObjectId.isValid(assignedStaffId)
          ? await User.findOne({ _id: assignedStaffId, tenantId: cleanTenantId, status: "active" })
          : null
        if (!staffUser) {
          assignedStaffId = "unassigned"
          assignedTo = "Unassigned"
        } else {
          assignedTo = staffUser.name
        }
      }

      // 6. Ingest via shared leadService with idempotency key & tenant/workspace scope
      const duplicateHandling = integration.settings?.duplicateHandling || "update"

      const serviceResult = await leadService.createOrMergeLead({
        tenantId: cleanTenantId,
        source: normalizedSource,
        payload: {
          ...crmPayload,
          workspaceId: integration.workspaceId || null,
          assignedTo,
          assignedStaffId,
          ownerId: assignedStaffId !== "unassigned" ? assignedStaffId : null,
        },
        options: {
          duplicateHandling,
          isReplay: Boolean(isReplay),
        },
        actor: {
          role: "system",
          name: `Meta Lead Ads (${integration.name})`,
        },
      })

      // Ensure merged leads also record metaLeadId/metaLeadIds so retries/backfills deduplicate reliably
      if (serviceResult.action === "merged" && serviceResult.lead?._id) {
        const currentMeta = serviceResult.lead.metadata || {}
        const nextLeadIds = Array.isArray(currentMeta.metaLeadIds) ? [...currentMeta.metaLeadIds] : []
        if (!nextLeadIds.includes(cleanLeadgenId)) {
          nextLeadIds.push(cleanLeadgenId)
        }
        await Lead.updateOne(
          { _id: serviceResult.lead._id, tenantId: cleanTenantId },
          {
            $set: {
              "metadata.metaLeadId": currentMeta.metaLeadId || cleanLeadgenId,
              "metadata.metaLeadIds": nextLeadIds,
            },
          }
        ).setOptions({ skipTenantFilter: true })
      }

      // 7. Update Event & Stats (and recover status if previously flagged error)
      if (integration.status === "error") {
        integration.status = "active"
      }
      if (creds.reconnectNeeded) {
        creds.reconnectNeeded = false
        creds.reconnectReason = ""
        integration.setCredentials(creds)
      }
      const currentSettings = integration.settings?.toObject?.() || integration.settings || {}
      if (currentSettings.reconnectNeeded || currentSettings.lastSubscriptionError) {
        integration.settings = {
          ...currentSettings,
          reconnectNeeded: false,
          reconnectReason: "",
          lastSubscriptionError: "",
        }
      }

      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      integration.stats.totalSuccess = (integration.stats.totalSuccess || 0) + 1
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastSuccessAt = new Date()
      await integration.save()

      if (event) {
        event.status = "processed"
        event.httpStatus = 200
        event.source = normalizedSource
        event.normalizedPayload = crmPayload
        event.result = {
          leadId: serviceResult.lead ? serviceResult.lead._id : null,
          action: serviceResult.action,
          message:
            serviceResult.action === "duplicate_rejected"
              ? "Duplicate Meta lead matched existing CRM record"
              : "Meta lead ingested successfully",
        }
        await event.save()
      }

      logMetaEvent("info", "lead_intake_succeeded", {
        tenantId: cleanTenantId,
        integrationId: integration._id.toString(),
        pageId: metaLead.page_id,
        formId: metaLead.form_id,
        leadgenId: cleanLeadgenId,
        action: serviceResult.action,
      })

      return {
        success: true,
        action: serviceResult.action,
        leadId: serviceResult.lead ? serviceResult.lead._id.toString() : null,
      }
    } catch (err) {
      const safeErrMsg = redactMetaSecrets(err.message || "Meta lead intake failed")
      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastErrorAt = new Date()
      integration.stats.lastErrorMessage = safeErrMsg
      await integration.save()

      if (event) {
        event.status = "failed"
        event.httpStatus = err.statusCode || err.status || 500
        event.errorMessage = safeErrMsg
        await event.save()
      }

      logMetaEvent("error", "lead_intake_failed", {
        tenantId: cleanTenantId,
        integrationId: integration._id.toString(),
        leadgenId: cleanLeadgenId,
        metaCode: err.metaCode,
        httpStatus: err.statusCode || err.status,
        error: safeErrMsg,
      })

      throw err
    }
  })
}

/**
 * Reconciles leads for all connected forms of a Meta integration.
 * Discovers actual Page forms via Graph API and never substitutes placeholder IDs like 'default_form'.
 *
 * @param {string} integrationId
 * @param {object} options
 * @param {Date} [options.since] - Lookback window
 * @param {string[]} [options.formIds] - Optional explicit form IDs to scan
 * @param {Function} [customFetch] - Optional mock fetcher for tests
 * @returns {Promise<{ scanned: number, imported: number, skipped: number, formsScanned: number, failedForms: number, formIds: string[], errors: Array }>}
 */
async function reconcileMetaLeads(integrationId, options = {}, customFetch = null) {
  const integration = await Integration.findById(integrationId).setOptions({ skipTenantFilter: true })
  if (!integration || integration.type !== "meta") {
    throw buildGraphError("Invalid or missing Meta integration document", {
      status: 404,
      code: "META_INTEGRATION_NOT_FOUND",
    })
  }

  const tenantId = integration.tenantId
  const creds = integration.getDecryptedCredentials()
  if (!creds || (!creds.pageAccessToken && !prefetchedMetaLead)) {
    const msg = "Meta integration has no page access token"
    markIntegrationReconnectState(integration, creds, msg)
    await integration.save()
    throw buildGraphError(msg, {
      status: 401,
      code: "MISSING_PAGE_ACCESS_TOKEN",
    })
  }

  const executionContext = {
    tenantId,
    workspaceId: integration.workspaceId || null,
    mode: integration.workspaceId ? "single_workspace" : "standalone",
    isSuperAdmin: false,
    isBackgroundJob: true,
  }

  return await runWithTenantContext(executionContext, async () => {
    const pageId = (creds.pageId || integration.settings?.pageId || "").trim()
    let formIds = []

    if (Array.isArray(options.formIds) && options.formIds.length > 0) {
      // Explicit form IDs must all pass validation (rejects placeholders like 'default_form')
      formIds = options.formIds.map((id) => validateMetaFormId(id))
    } else {
      const storedRaw = [
        ...(Array.isArray(integration.settings?.forms) ? integration.settings.forms : []),
        ...(Array.isArray(integration.settings?.acceptedForms) ? integration.settings.acceptedForms : []),
        ...(integration.settings?.formId ? [integration.settings.formId] : []),
      ]
      const validStoredForms = sanitizeMetaFormIds(storedRaw)

      if (pageId) {
        try {
          const discovered = await fetchPageLeadForms(pageId, creds.pageAccessToken, {}, customFetch)
          if (discovered.hasDataArray) {
            formIds = discovered.formIds
            const currentSettings = integration.settings?.toObject?.() || integration.settings || {}
            integration.settings = {
              ...currentSettings,
              pageId,
              forms: discovered.formIds,
              formDetails: discovered.forms,
            }
            await integration.save()
          } else {
            formIds = validStoredForms
          }
        } catch (formErr) {
          if (isTokenOrPermissionError(formErr)) {
            markIntegrationReconnectState(integration, creds, formErr.message)
            integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
            integration.stats.lastErrorAt = new Date()
            integration.stats.lastErrorMessage = formErr.message
            await integration.save()
          }
          logMetaEvent("error", "reconcile_forms_discovery_failed", {
            tenantId,
            integrationId: integration._id.toString(),
            pageId,
            metaCode: formErr.metaCode,
            error: formErr.message,
          })
          throw formErr
        }
      } else {
        formIds = validStoredForms
      }
    }

    if (formIds.length === 0) {
      logMetaEvent("info", "reconcile_no_forms", {
        tenantId,
        integrationId: integration._id.toString(),
        pageId,
        formsCount: 0,
      })
      return {
        scanned: 0,
        imported: 0,
        skipped: 0,
        formsScanned: 0,
        failedForms: 0,
        formIds: [],
        errors: [],
      }
    }

    const since = options.since || new Date(Date.now() - 30 * 60 * 1000) // Default 30 min window
    const maxPagesPerForm = Math.min(20, Math.max(1, Number(options.maxPages) || 10))

    let scanned = 0
    let imported = 0
    let skipped = 0
    let successfulForms = 0
    const errors = []

    for (const formId of formIds) {
      try {
        validateMetaFormId(formId)
        let after = null
        const seenCursors = new Set()

        for (let page = 0; page < maxPagesPerForm; page++) {
          const response = await fetchFormLeads(formId, creds.pageAccessToken, { since, after }, customFetch)
          const leads = Array.isArray(response?.data) ? response.data : []
          scanned += leads.length

          for (const rawLead of leads) {
            if (!rawLead?.id) continue

            // Deduplicate against existing lead in CRM
            const existing = await Lead.findOne({
              tenantId,
              deletedAt: null,
              $or: [
                { "metadata.metaLeadId": rawLead.id },
                { "metadata.metaLeadIds": rawLead.id },
              ],
            })
              .setOptions({ skipTenantFilter: true })
              .lean()

            if (existing) {
              skipped++
              continue
            }

            // Process missing lead
            const intakeRes = await processMetaLeadIntake({
              tenantId,
              integrationId: integration._id,
              leadgenId: rawLead.id,
              formId: rawLead.form_id || formId,
              pageId,
              adId: rawLead.ad_id,
              createdTime: rawLead.created_time,
              customFetch,
            })

            if (intakeRes?.action === "duplicate_skipped" || intakeRes?.action === "duplicate_rejected") {
              skipped++
            } else {
              imported++
            }
          }

          const nextCursor =
            response?.paging?.next && response?.paging?.cursors?.after
              ? String(response.paging.cursors.after)
              : null
          if (!nextCursor || seenCursors.has(nextCursor)) {
            break
          }
          seenCursors.add(nextCursor)
          after = nextCursor
        }

        successfulForms++
      } catch (err) {
        const safeErrMsg = redactMetaSecrets(err.message || "Form reconciliation error")
        errors.push({
          formId,
          code: err.code || "META_GRAPH_ERROR",
          metaCode: err.metaCode || null,
          message: safeErrMsg,
        })

        logMetaEvent("error", "reconcile_form_failed", {
          tenantId,
          integrationId: integration._id.toString(),
          pageId,
          formId,
          metaCode: err.metaCode,
          error: safeErrMsg,
        })

        if (isTokenOrPermissionError(err)) {
          markIntegrationReconnectState(integration, creds, safeErrMsg)
          integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
          integration.stats.lastErrorAt = new Date()
          integration.stats.lastErrorMessage = safeErrMsg
          await integration.save()
          throw err
        }
      }
    }

    if (errors.length > 0 && successfulForms === 0) {
      const firstErr = errors[0]
      integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
      integration.stats.lastErrorAt = new Date()
      integration.stats.lastErrorMessage = firstErr.message
      await integration.save()

      throw buildGraphError(
        `Meta lead reconciliation failed for all ${errors.length} form(s): ${firstErr.message}`,
        {
          status: 502,
          code: firstErr.code || "META_RECONCILE_FAILED",
          metaCode: firstErr.metaCode || null,
        }
      )
    }

    logMetaEvent("info", "reconcile_completed", {
      tenantId,
      integrationId: integration._id.toString(),
      pageId,
      formsCount: formIds.length,
      scanned,
      imported,
      skipped,
      failedForms: errors.length,
    })

    return {
      scanned,
      imported,
      skipped,
      formsScanned: successfulForms,
      failedForms: errors.length,
      formIds,
      errors,
    }
  })
}

module.exports = {
  DEFAULT_GRAPH_VERSION,
  DEFAULT_GRAPH_BASE_URL,
  DEFAULT_VERIFY_TOKEN,
  REQUIRED_META_SCOPES,
  PLACEHOLDER_FORM_IDS,
  redactMetaSecrets,
  logMetaEvent,
  isPlaceholderOrInvalidFormId,
  validateMetaFormId,
  sanitizeMetaFormIds,
  verifyWebhookHandshake,
  verifyWebhookSignature,
  graphApiRequest,
  validatePageAccessToken,
  fetchPageLeadForms,
  fetchLeadgenDetails,
  fetchAdDetails,
  subscribePageToLeadgen,
  fetchFormLeads,
  mapMetaLeadToCrmPayload,
  processMetaLeadIntake,
  reconcileMetaLeads,
}
