const crypto = require("crypto")
const { Integration } = require("../models/Integration")
const { LeadSource, normalizeSource } = require("../models/LeadSource")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const LeadFeedConfig = require("../models/LeadFeedConfig")
const Lead = require("../models/Lead")
const User = require("../models/User")
const Account = require("../models/Account")
const leadService = require("./leadService")
const queueService = require("./queueService")
const audit = require("./auditService")
const { hashApiKey } = require("../utils/cryptoUtils")
const { runWithTenantContext } = require("../middleware/tenantContext")
const { normalizeOrigin, validateOrigin } = require("../utils/originValidator")
const { normalizeCustomFields } = require("../utils/customFieldNormalizer")
const {
  claimIdempotency,
  completeIdempotency,
  failIdempotency,
} = require("./idempotencyService")

/**
 * Leads-365 CRM - Central Integration Service (Phase 11)
 * 
 * Unifies platform intake across all channels:
 * - Constant-time API key / token authentication
 * - Dual-lookup compatibility with legacy LeadFeedConfig
 * - Tenant account & integration health checks
 * - Idempotency enforcement
 * - Append-only IntegrationEvent ledger
 * - Canonical source normalization (LeadSource)
 * - Shared lead ingestion (leadService.createOrMergeLead)
 * - Event replay mechanism
 */

// Helper: Normalize domain (lowercase, strip protocols/paths/www)
const sanitizeDomain = (domain) => {
  if (!domain || typeof domain !== "string") return ""
  let d = domain.trim().toLowerCase()
  d = d.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]
  return d
}

// Helper: Check if an email domain matches blocked domain list (exact or subdomain)
const isDomainBlocked = (email, blockedDomains = []) => {
  if (!email || !email.includes("@")) return false
  const emailDomain = email.split("@")[1].toLowerCase().trim()
  return blockedDomains.some((blocked) => {
    const cleanBlocked = sanitizeDomain(blocked)
    if (!cleanBlocked) return false
    return emailDomain === cleanBlocked || emailDomain.endsWith(`.${cleanBlocked}`)
  })
}

// Helper: Normalize phone number for validation
const normalizePhoneDigits = (phone) => {
  if (!phone || typeof phone !== "string") return ""
  return phone.replace(/[^\d+]/g, "").trim()
}

const WEBSITE_INTEGRATION_TYPES = new Set([
  "website",
  "html",
  "wordpress",
  "php",
  "react",
  "nextjs",
  "wix",
])

/**
 * Resolves the default lead source for an integration when neither payload nor field mapping specifies one.
 */
const resolveDefaultIntegrationSource = (integration) => {
  const customLeadSource =
    typeof integration?.settings?.leadSource === "string"
      ? integration.settings.leadSource.trim()
      : ""
  if (customLeadSource) return customLeadSource
  return WEBSITE_INTEGRATION_TYPES.has(integration?.type)
    ? "Website"
    : integration?.type || "Website"
}

/**
 * Reads a field value from either SDK customFields array ([{ key, value }]) or a plain customFields object.
 */
const getCustomFieldValue = (customFields, fieldName) => {
  if (!customFields || !fieldName) return undefined
  const lookup = String(fieldName).trim()
  if (!lookup) return undefined
  if (Array.isArray(customFields)) {
    const match = customFields.find(
      (item) => item && typeof item.key === "string" && item.key.trim() === lookup,
    )
    return match ? match.value : undefined
  }
  if (typeof customFields === "object") {
    return customFields[lookup]
  }
  return undefined
}

const firstNonEmptyString = (...values) => {
  for (const val of values) {
    if (typeof val === "string" && val.trim()) {
      return val.trim()
    }
  }
  return ""
}

// Helper: Cryptographically verify email verification token or OTP proof using integration key
const verifyEmailToken = async (email, token, rawApiKey, tenantId, strictMode = false) => {
  if (!email || !token || typeof token !== "string" || !rawApiKey) return false
  const cleanEmail = email.toLowerCase().trim()
  const trimmedToken = token.trim()

  try {
    // 1. Timestamped HMAC token: timestamp:HMAC(rawApiKey, cleanEmail + ":" + timestamp)
    if (trimmedToken.includes(":")) {
      const parts = trimmedToken.split(":")
      if (parts.length === 2) {
        const [timestampStr, sig] = parts
        const ts = parseInt(timestampStr, 10)
        const now = Date.now()

        // Enforce strict 1-hour expiration and reject timestamps from the future (> 60s skew allowance)
        if (!isNaN(ts) && ts <= now + 60000 && now - ts < 3600000) {
          const expectedSig = crypto
            .createHmac("sha256", rawApiKey)
            .update(`${cleanEmail}:${timestampStr}`)
            .digest("hex")
          if (sig.length === expectedSig.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
            // Replay protection: check if this token was already used in this tenant
            if (tenantId) {
              const tokenHash = crypto.createHash("sha256").update(trimmedToken).digest("hex")
              const replayed = await Lead.exists({
                tenantId,
                "metadata.verificationTokenHash": tokenHash,
              })
              if (replayed) {
                return false
              }
            }
            return true
          }
        }
      }
      return false
    }

    // 2. Direct HMAC token (Allowed only in non-strict mode)
    if (!strictMode) {
      const expectedDirectHash = crypto.createHmac("sha256", rawApiKey).update(cleanEmail).digest("hex")
      if (
        trimmedToken.length === expectedDirectHash.length &&
        crypto.timingSafeEqual(Buffer.from(trimmedToken), Buffer.from(expectedDirectHash))
      ) {
        if (tenantId) {
          const tokenHash = crypto.createHash("sha256").update(trimmedToken).digest("hex")
          const replayed = await Lead.exists({
            tenantId,
            "metadata.verificationTokenHash": tokenHash,
          })
          if (replayed) {
            return false
          }
        }
        return true
      }
    }
  } catch (err) {
    return false
  }

  return false
}

/**
 * Authenticates an incoming integration credential.
 * Supports dual lookup:
 * 1. Integration collection (new Phase 11 model)
 * 2. LeadFeedConfig collection (legacy website integration)
 * 
 * @param {string} rawApiKey - Plaintext API key
 * @returns {Promise<{ integration: object, tenantId: string, isLegacy: boolean }|null>}
 */
async function authenticateCredential(rawApiKey) {
  if (!rawApiKey || typeof rawApiKey !== "string") return null

  const keyHash = hashApiKey(rawApiKey)

  // 1. Check Integration collection (Phase 11 model)
  let integration = await Integration.findOne({ apiKeyHash: keyHash }).setOptions({ skipTenantFilter: true })
  if (integration) {
    if (integration.type === "website") {
      const legacyConfig = await LeadFeedConfig.findOne({ tenantId: integration.tenantId }).setOptions({ skipTenantFilter: true })
      if (legacyConfig && legacyConfig.websiteSource) {
        // If legacyConfig has rotated its key, verify incoming keyHash matches the active key!
        if (legacyConfig.websiteSource.apiKeyHash && legacyConfig.websiteSource.apiKeyHash !== keyHash) {
          integration.apiKeyHash = legacyConfig.websiteSource.apiKeyHash
          integration.apiKeyMasked = legacyConfig.websiteSource.apiKeyMasked || integration.apiKeyMasked
          await integration.save()
          return null
        }
        integration = await syncLegacyToIntegration(legacyConfig)
        return {
          integration,
          tenantId: integration.tenantId,
          isLegacy: true,
          legacyConfig,
        }
      }
    }
    return {
      integration,
      tenantId: integration.tenantId,
      isLegacy: false,
    }
  }

  // 2. Dual-lookup fallback: Check LeadFeedConfig collection (legacy website model)
  const legacyConfig = await LeadFeedConfig.findOne({
    "websiteSource.apiKeyHash": keyHash,
  }).setOptions({ skipTenantFilter: true })

  if (legacyConfig) {
    const tenantId = legacyConfig.tenantId
    // Idempotently sync legacy config into Integration model
    integration = await syncLegacyToIntegration(legacyConfig)
    return {
      integration,
      tenantId,
      isLegacy: true,
      legacyConfig,
    }
  }

  return null
}

/**
 * Authenticates incoming request using public website site key (Phase 22).
 * 
 * @param {string} rawSiteKey - Public site key
 * @returns {Promise<object|null>}
 */
async function authenticateSiteKey(rawSiteKey) {
  if (!rawSiteKey || typeof rawSiteKey !== "string") return null
  const cleanKey = rawSiteKey.trim()
  if (!cleanKey) return null

  // 1. Check LeadFeedConfig collection
  const legacyConfig = await LeadFeedConfig.findOne({
    "websiteSource.siteKey": cleanKey,
  }).setOptions({ skipTenantFilter: true })

  if (legacyConfig) {
    const tenantId = legacyConfig.tenantId
    const integration = await syncLegacyToIntegration(legacyConfig)
    return {
      integration,
      tenantId,
      isLegacy: true,
      legacyConfig,
      isSiteKey: true,
      allowedOrigins: legacyConfig.websiteSource?.allowedOrigins || [],
    }
  }

  // 2. Check Integration collection across all website integration types
  const integration = await Integration.findOne({
    siteKey: cleanKey,
    type: { $in: ["website", "wordpress", "html", "php", "react", "nextjs", "webhook", "generic"] },
  }).setOptions({ skipTenantFilter: true })

  if (integration) {
    let origins = [...(integration.settings?.allowedOrigins || [])]
    if (integration.settings?.websiteDomain) {
      const cleanDom = integration.settings.websiteDomain.replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim()
      if (cleanDom) {
        if (!origins.includes(`http://${cleanDom}`)) origins.push(`http://${cleanDom}`)
        if (!origins.includes(`https://${cleanDom}`)) origins.push(`https://${cleanDom}`)
      }
    }
    if (origins.length === 0) {
      origins.push("http://localhost:3000", "http://localhost:5000", "http://127.0.0.1:3000")
    }
    return {
      integration,
      tenantId: integration.tenantId,
      isLegacy: false,
      isSiteKey: true,
      allowedOrigins: origins,
    }
  }

  return null
}

/**
 * Idempotently synchronizes a legacy LeadFeedConfig into the Integration collection.
 * 
 * @param {object} legacyConfig 
 * @returns {Promise<object>} Synchronized Integration document
 */
async function syncLegacyToIntegration(legacyConfig) {
  if (!legacyConfig || !legacyConfig.tenantId) return null
  const tenantId = legacyConfig.tenantId
  const ws = legacyConfig.websiteSource || {}

  let integration = await Integration.findOne({
    tenantId,
    type: "website",
  }).setOptions({ skipTenantFilter: true })

  if (!integration) {
    integration = new Integration({
      tenantId,
      name: "Website Webhook",
      type: "website",
      status: ws.enabled ? "active" : "inactive",
      apiKeyHash: ws.apiKeyHash,
      apiKeyMasked: ws.apiKeyMasked || "",
      apiKeyLastRotatedAt: ws.apiKeyLastRotatedAt || new Date(),
      assignedStaffId: ws.assignedStaffId || "unassigned",
      assignedStaffName: ws.assignedStaffName || "Unassigned",
      settings: {
        acceptedForms: ws.acceptedForms || [],
        blockedDomains: ws.blockedDomains || [
          "mailinator.com",
          "tempmail.com",
          "guerrillamail.com",
          "10minutemail.com",
          "throwawaymail.com",
          "yopmail.com",
        ],
        duplicateHandling: ws.duplicateHandling || "reject",
        emailVerification: ws.emailVerification || {
          requireVerifiedEmail: false,
          holdUntilConfirmed: false,
          strictVerification: false,
          allowPhoneOnly: true,
        },
      },
      stats: ws.stats || {
        totalReceived: 0,
        totalSuccess: 0,
        totalErrors: 0,
        lastReceivedAt: null,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastErrorMessage: "",
      },
    })
    await integration.save()
  } else {
    integration.status = ws.enabled ? "active" : "inactive"
    if (ws.apiKeyHash) {
      integration.apiKeyHash = ws.apiKeyHash
      integration.apiKeyMasked = ws.apiKeyMasked || integration.apiKeyMasked
    }
    if (ws.assignedStaffId) {
      integration.assignedStaffId = ws.assignedStaffId
      integration.assignedStaffName = ws.assignedStaffName || "Unassigned"
    }
    if (Array.isArray(ws.acceptedForms)) {
      integration.settings.acceptedForms = ws.acceptedForms
    }
    if (Array.isArray(ws.blockedDomains)) {
      integration.settings.blockedDomains = ws.blockedDomains
    }
    if (ws.duplicateHandling) {
      integration.settings.duplicateHandling = ws.duplicateHandling
    }
    if (ws.siteKey) {
      integration.siteKey = ws.siteKey
    }
    if (Array.isArray(ws.allowedOrigins)) {
      integration.settings.allowedOrigins = ws.allowedOrigins
    }
    if (integration.isModified()) {
      try {
        await integration.save()
      } catch (saveErr) {
        if (saveErr.name === "VersionError") {
          integration = await Integration.findById(integration._id).setOptions({ skipTenantFilter: true })
        } else {
          throw saveErr
        }
      }
    }
  }

  return integration
}

/**
 * Central intake pipeline for incoming webhook payloads across all platforms.
 * 
 * @param {object} params
 * @param {string} [params.rawApiKey]
 * @param {string} [params.rawSiteKey]
 * @param {string} [params.incomingOrigin]
 * @param {object} [params.headers]
 * @param {object} [params.body]
 * @param {object} [params.query]
 * @param {string} [params.ip]
 * @param {boolean} [params.async]
 * @returns {Promise<{ success: boolean, status: number, [key: string]: any }>}
 */
async function intakeWebhookPayload({
  rawApiKey,
  rawSiteKey = null,
  incomingOrigin = null,
  headers = {},
  body = {},
  query = {},
  ip = "unknown",
  async = false,
}) {
  // 0. Abuse protection: Honeypot check
  if (body && (body._hp_trap || body.hp_field || body._lead_hp)) {
    return {
      success: false,
      status: 400,
      error: "Spam submission rejected by honeypot verification",
    }
  }

  // 0b. Timestamp verification for replay attack protection (if supplied)
  const timestampHeader = headers["x-timestamp"] || headers["x-request-timestamp"] || headers["timestamp"]
  if (timestampHeader) {
    const ts = parseInt(timestampHeader, 10)
    const now = Date.now()
    // 5-minute validity window (300,000 ms) with 60s future clock skew tolerance
    if (isNaN(ts) || ts > now + 60000 || now - ts > 300000) {
      return {
        success: false,
        status: 401,
        error: "Unauthorized: Request timestamp is expired or outside allowable window (5 minutes)",
      }
    }
  }

  // 1. Authenticate credential (API key or public site key)
  let authResult = null
  let isSiteKeyAuth = false

  if (rawApiKey) {
    authResult = await authenticateCredential(rawApiKey)
  } else if (rawSiteKey) {
    authResult = await authenticateSiteKey(rawSiteKey)
    isSiteKeyAuth = true
  }

  if (!authResult) {
    return {
      success: false,
      status: 401,
      error: rawSiteKey
        ? "Unauthorized: Invalid or revoked website site key"
        : "Missing credentials: Provide 'x-api-key' for server-to-server or 'x-site-key' for website snippet",
    }
  }

  const { integration, tenantId, isLegacy, legacyConfig, allowedOrigins } = authResult

  // 1b. HMAC Signature verification (if signature header provided for server-to-server requests)
  const signatureHeader =
    headers["x-signature-256"] ||
    headers["x-hub-signature-256"] ||
    headers["x-signature"] ||
    headers["x-hmac-signature"]

  if (signatureHeader && rawApiKey) {
    const rawSig = String(signatureHeader).replace(/^sha256=/, "").trim()
    const payloadToSign = typeof body === "string" ? body : JSON.stringify(body)
    const expectedSig = crypto.createHmac("sha256", rawApiKey).update(payloadToSign).digest("hex")

    if (
      rawSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(Buffer.from(rawSig, "utf8"), Buffer.from(expectedSig, "utf8"))
    ) {
      return {
        success: false,
        status: 401,
        error: "Unauthorized: Invalid HMAC signature",
      }
    }
  }

  // Allowed Origin validation for public site key requests (P0 Security Hardening)
  let permittedOrigin = null
  if (isSiteKeyAuth) {
    const isExplicitlyAllowedTestFallback =
      process.env.NODE_ENV !== "production" &&
      process.env.ALLOW_TEST_ORIGINLESS_SITE_KEY === "true"

    if (!incomingOrigin || typeof incomingOrigin !== "string" || incomingOrigin.trim() === "" || incomingOrigin.trim().toLowerCase() === "null") {
      if (isExplicitlyAllowedTestFallback) {
        permittedOrigin = "http://localhost:3000"
      } else {
        return {
          success: false,
          status: 403,
          error: "Forbidden: Browser Site Key requests require a valid HTTP Origin header matching configured allowed origins",
        }
      }
    } else {
      const originCheck = validateOrigin(incomingOrigin.trim(), allowedOrigins || [])
      if (!originCheck.allowed) {
        return {
          success: false,
          status: 403,
          error: originCheck.reason || "Forbidden: Origin is not permitted for this site key",
        }
      }
      permittedOrigin = originCheck.normalizedOrigin
    }
  }

  // 2. Wrap execution in tenant ambient context
  const executionResult = await runWithTenantContext({ tenantId, isSuperAdmin: false }, async () => {
    // Verify tenant account is active
    const account = await Account.findOne({ accountId: tenantId }).lean()
    if (account && account.status === "suspended") {
      return {
        success: false,
        status: 403,
        error: "Website lead integration is currently disabled: Account is suspended.",
      }
    }

    // 3. Verify integration status
    const isEnabled = integration.status === "active"
    if (!isEnabled) {
      // Update stats
      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastErrorAt = new Date()
      integration.stats.lastErrorMessage = "Integration disabled"
      await integration.save()

      if (legacyConfig) {
        legacyConfig.websiteSource.stats = integration.stats
        await legacyConfig.save()
      }

      // Log failed event
      await IntegrationEvent.create({
        tenantId,
        integrationId: integration._id,
        integrationType: integration.type,
        headers,
        rawPayload: body,
        source: resolveDefaultIntegrationSource(integration),
        status: "failed",
        httpStatus: 403,
        errorMessage: "Website lead integration is currently disabled for this account",
      })

      return {
        success: false,
        status: 403,
        error: "Website lead integration is currently disabled for this account",
      }
    }

    // 4. Idempotency Check & Atomic Claim (Phase 2: Reliable Idempotency)
    const idempotencyKey = (
      headers["x-idempotency-key"] ||
      headers["idempotency-key"] ||
      body.idempotencyKey ||
      body.submissionId ||
      ""
    ).toString().trim()

    let idempotencyReservationId = null

    if (idempotencyKey) {
      // 4a. Atomic MongoDB reservation claim & conflict validation (Phase 2 & Phase 3A)
      const claimResult = await claimIdempotency({
        tenantId,
        integrationId: integration?._id ? integration._id.toString() : null,
        idempotencyKey,
        payload: body,
      })

      if (claimResult.action === "conflict") {
        return {
          success: false,
          status: 409,
          error: claimResult.error,
        }
      }

      if (claimResult.action === "cached") {
        return {
          ...claimResult.response,
          status: 200,
          idempotent: true,
        }
      }

      if (claimResult.action === "in_progress") {
        return {
          success: false,
          status: 409,
          error: claimResult.error,
        }
      }

      if (claimResult.action === "claimed") {
        idempotencyReservationId = claimResult.reservationId
      }

      // 4b. Backwards compatibility fallback for pre-Phase 2 legacy leads
      const existingIdempotentLead = await Lead.findOne({
        tenantId,
        "metadata.idempotencyKey": idempotencyKey,
      }).lean()

      if (existingIdempotentLead) {
        return {
          success: true,
          status: 200,
          message: "Lead already received and processed (idempotent request)",
          idempotent: true,
          data: {
            id: existingIdempotentLead._id.toString(),
            name: existingIdempotentLead.name,
            email: existingIdempotentLead.email,
            phone: existingIdempotentLead.phone,
            status: existingIdempotentLead.status,
            assignedTo: existingIdempotentLead.assignedTo,
            createdAt: existingIdempotentLead.createdAt,
          },
        }
      }
    }

    // 5. Create initial append-only IntegrationEvent ledger record
    const event = new IntegrationEvent({
      tenantId,
      integrationId: integration._id,
      integrationType: integration.type,
      idempotencyKey: idempotencyKey || null,
      headers,
      rawPayload: body,
      source: resolveDefaultIntegrationSource(integration),
      status: "received",
    })
    await event.save()

    // 6. Check for background queue offloading (Async mode)
    const shouldQueue =
      async === true ||
      headers["x-queue-async"] === "true" ||
      query.async === "true"

    if (shouldQueue) {
      try {
        const queuedJob = await queueService.addJob({
          name: "integration.intake",
          tenantId,
          idempotencyKey: idempotencyKey || null,
          payload: {
            eventId: event._id.toString(),
            tenantId,
            integrationId: integration._id.toString(),
            body,
            headers,
            ip,
            rawApiKey,
          },
        })

        event.status = "queued"
        event.httpStatus = 202
        await event.save()

        return {
          success: true,
          status: 202,
          queued: true,
          jobId: queuedJob.job.jobId,
          eventId: event._id.toString(),
          message: "Webhook accepted and queued for background processing",
        }
      } catch (err) {
        console.warn("Queue offload failed; falling back to synchronous intake:", err.message)
      }
    }

    // 7. Synchronous Intake Processing
    return await processIntakePayload({
      event,
      integration,
      legacyConfig,
      tenantId,
      body,
      headers,
      query,
      ip,
      rawApiKey,
      idempotencyKey,
      idempotencyReservationId,
    })
  })

  return {
    ...executionResult,
    permittedOrigin,
  }
}

/**
 * Executes field normalization, validation, assignment, and lead creation for an event.
 */
async function processIntakePayload({
  event,
  integration,
  legacyConfig,
  tenantId,
  body = {},
  headers = {},
  query = {},
  ip = "unknown",
  rawApiKey,
  idempotencyKey,
  idempotencyReservationId = null,
  options = {},
}) {
  try {
    if (event && event.status === "received") {
      event.status = "processing"
      await event.save().catch(() => {})
    }
    // 1. Source Normalization
    const settings = integration.settings || {}
    const defaultSource = resolveDefaultIntegrationSource(integration)
    const customFieldSource = firstNonEmptyString(
      getCustomFieldValue(body.customFields, "source"),
      getCustomFieldValue(body.customFields, "utm_source"),
      getCustomFieldValue(body.customFields, "lead_source"),
      getCustomFieldValue(body.customFields, "leadsource"),
    )
    let rawSource =
      firstNonEmptyString(body.source, body.utm_source, body.lead_source) ||
      customFieldSource ||
      defaultSource

    // 2. Extract and sanitize fields (with field mapping support)
    let name = (
      body.name ||
      body.fullName ||
      body.full_name ||
      body.contactName ||
      body.contact_name ||
      (body.firstName && body.lastName ? `${body.firstName} ${body.lastName}` : "") ||
      (body.first_name && body.last_name ? `${body.first_name} ${body.last_name}` : "") ||
      body.firstName ||
      body.first_name ||
      "Website Lead"
    ).slice(0, 100).trim()
    let rawEmail = (body.email || body.emailAddress || body.email_address || body.workEmail || body.work_email || "").toLowerCase().trim()
    let rawPhone = (body.phone || body.phoneNumber || body.phone_number || body.tel || body.mobile || "").trim()
    let message = (body.message || body.notes || body.comment || body.inquiry || body.enquiry || "").slice(0, 2000).trim()
    let formId = (body.formId || body.form_id || body.formName || body.form_name || "").slice(0, 100).trim()
    let company = (
      body.company ||
      body.organization ||
      body.company_name ||
      body.organization_name ||
      body.org_name ||
      body.hospital_name ||
      body.clinic_name ||
      body.business_name ||
      ""
    ).slice(0, 150).trim()
    let landingPage = (
      body.landingPage ||
      body.landing_page ||
      body.pageUrl ||
      body.page_url ||
      headers.referer ||
      ""
    ).slice(0, 500).trim()
    const isTest = Boolean(body.isTest || body.is_test || query?.isTest === "true")
    const verificationToken = (body.verificationToken || body.token || body.verification_token || "").trim()
    const mappedCustomFields = {
      ...(body.customFields && typeof body.customFields === "object" && !Array.isArray(body.customFields) ? body.customFields : {}),
    }

    // Apply custom field mappings if configured
    if (Array.isArray(integration.fieldMapping) && integration.fieldMapping.length > 0) {
      for (const map of integration.fieldMapping) {
        if (!map.sourceField || !map.targetField) continue
        let val = body[map.sourceField]
        if (val === undefined || val === null || val === "") {
          const cfKey = map.sourceField.startsWith("customFields.")
            ? map.sourceField.slice(13)
            : map.sourceField
          const cfVal = getCustomFieldValue(body.customFields, cfKey)
          if (cfVal !== undefined && cfVal !== null && cfVal !== "") {
            val = cfVal
          }
        }
        if ((val === undefined || val === null || val === "") && map.defaultValue) {
          val = map.defaultValue
        }

        // Validate required mapped field
        if (map.required && (val === undefined || val === null || String(val).trim() === "")) {
          if (event) {
            event.status = "failed"
            event.httpStatus = 400
            event.errorMessage = `Missing required field: ${map.sourceField}`
            await event.save()
          }
          return {
            success: false,
            status: 400,
            error: `Missing required field: ${map.sourceField}`,
          }
        }

        if (val !== undefined && val !== null && val !== "") {
          let processedVal = String(val)
          if (map.transform === "lowercase") processedVal = processedVal.toLowerCase()
          if (map.transform === "uppercase") processedVal = processedVal.toUpperCase()
          if (map.transform === "trim") processedVal = processedVal.trim()
          if (map.transform === "phone_e164") processedVal = normalizePhoneDigits(processedVal)

          if (map.targetField === "name") name = processedVal
          else if (map.targetField === "email") rawEmail = processedVal.toLowerCase()
          else if (map.targetField === "phone") rawPhone = processedVal
          else if (map.targetField === "message") message = processedVal
          else if (map.targetField === "formId") formId = processedVal
          else if (map.targetField === "company") company = processedVal
          else if (map.targetField === "landingPage") landingPage = processedVal
          else if (map.targetField === "source") {
            if (processedVal.trim()) rawSource = processedVal.trim()
          }
          else {
            const cleanKey = map.targetField.startsWith("customFields.")
              ? map.targetField.slice(13)
              : map.targetField
            mappedCustomFields[cleanKey] = processedVal
          }
        }
      }
    }

    // Universal custom fields normalization and sanitization
    const { customFields: finalCustomFields } = normalizeCustomFields({
      body: { ...body, company: company || body.company },
      rawCustomFields: Array.isArray(body.customFields)
        ? body.customFields
        : (Object.keys(mappedCustomFields).length > 0 ? mappedCustomFields : body.customFields),
    })

    const normalizedSource = await normalizeSource(tenantId, rawSource)
    if (event) event.source = normalizedSource

    // 2b. Workspace & Service routing resolution
    const BusinessProduct = require("../models/BusinessProduct")
    const ServiceCatalog = require("../models/ServiceCatalog")

    const rawServiceParam =
      body.service_code ||
      body.serviceCode ||
      body.selected_service ||
      body.selectedService ||
      body.service ||
      query.service_code ||
      query.serviceCode ||
      query.service ||
      null

    let serviceCodeStr = null
    if (typeof rawServiceParam === "string" && rawServiceParam.trim()) {
      serviceCodeStr = rawServiceParam.trim()
    } else if (typeof rawServiceParam === "object" && rawServiceParam !== null) {
      serviceCodeStr = rawServiceParam.code || rawServiceParam.routingCode || rawServiceParam.name || null
    }

    let targetWorkspaceId = integration.workspaceId || null
    let capturedService = null
    let resolvedRoutingCode = null

    if (serviceCodeStr) {
      const escapedCode = serviceCodeStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const codeRegex = new RegExp(`^${escapedCode}$`, "i")

      // 1. Query canonical BusinessProduct
      const product = await BusinessProduct.findOne({
        tenantId,
        isArchived: false,
        status: "active",
        isPublicService: true,
        $or: [
          { routingCode: codeRegex },
          { code: codeRegex },
          { name: codeRegex },
        ],
      }).lean()

      if (product) {
        targetWorkspaceId = product.targetWorkspaceId || product.workspaceId || integration.workspaceId || null
        capturedService = product.name
        resolvedRoutingCode = product.routingCode || product.code || serviceCodeStr
      } else {
        // Fallback: check legacy ServiceCatalog
        const legacyCat = await ServiceCatalog.findOne({
          tenantId,
          isActive: true,
          $or: [
            { code: codeRegex },
            { name: codeRegex },
          ],
        }).lean()

        if (legacyCat) {
          targetWorkspaceId = legacyCat.targetWorkspaceId || legacyCat.workspaceId || integration.workspaceId || null
          capturedService = legacyCat.name
          resolvedRoutingCode = legacyCat.code || serviceCodeStr
        } else {
          // Explicit service code was provided but no active public service matched in tenant partition
          if (event) {
            event.status = "failed"
            event.httpStatus = 400
            event.errorMessage = `Invalid service selection: '${serviceCodeStr}'`
            await event.save().catch(() => {})
          }
          return {
            success: false,
            status: 400,
            code: "INVALID_SERVICE_SELECTION",
            error: `Selected service '${serviceCodeStr}' is invalid or inactive for this organization.`,
          }
        }
      }
    }

    if (event && targetWorkspaceId) {
      event.workspaceId = targetWorkspaceId
    }

    // 3. Field validation
    if (rawEmail && rawEmail.length > 255) {
      if (event) {
        event.status = "failed"
        event.httpStatus = 400
        event.errorMessage = "Email address exceeds maximum length of 255 characters"
        await event.save()
      }
      return {
        success: false,
        status: 400,
        error: "Email address exceeds maximum length of 255 characters",
      }
    }

    const normalizedPhone = normalizePhoneDigits(rawPhone)
    if (rawPhone && (normalizedPhone.replace(/[^\d]/g, "").length < 5 || normalizedPhone.length > 20)) {
      if (event) {
        event.status = "failed"
        event.httpStatus = 400
        event.errorMessage = "Invalid phone number format. Must contain between 5 and 20 digits."
        await event.save()
      }
      return {
        success: false,
        status: 400,
        error: "Invalid phone number format. Must contain between 5 and 20 digits.",
      }
    }

    // 4. Accepted Forms Filtering
    const acceptedForms = settings.acceptedForms || []
    if (acceptedForms.length > 0) {
      const isFormAllowed = acceptedForms.some((allowed) => allowed.toLowerCase() === formId.toLowerCase())
      if (!isFormAllowed) {
        integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
        integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
        integration.stats.lastReceivedAt = new Date()
        integration.stats.lastErrorAt = new Date()
        integration.stats.lastErrorMessage = `Form '${formId || "unknown"}' rejected by form rules`
        await integration.save()

        if (event) {
          event.status = "failed"
          event.httpStatus = 422
          event.errorMessage = `Form '${formId || "unspecified"}' is not allowed for this integration`
          await event.save()
        }

        return {
          success: false,
          status: 422,
          error: `Form '${formId || "unspecified"}' is not allowed for this integration`,
        }
      }
    }

    // 5. Blocked Domains Filtering
    const blockedDomains = settings.blockedDomains || []
    if (rawEmail && isDomainBlocked(rawEmail, blockedDomains)) {
      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastErrorAt = new Date()
      integration.stats.lastErrorMessage = "Submission rejected: Blocked email domain"
      await integration.save()

      if (event) {
        event.status = "failed"
        event.httpStatus = 422
        event.errorMessage = "Submissions from this email domain are blocked by the account policy"
        await event.save()
      }

      return {
        success: false,
        status: 422,
        error: "Submissions from this email domain are blocked by the account policy",
      }
    }

    // 6. Email & Phone Requirement / Verification Rules
    const verConfig = settings.emailVerification || {}
    if (!rawEmail) {
      if (!verConfig.allowPhoneOnly) {
        return {
          success: false,
          status: 400,
          error: "An email address is required. Phone-only leads are not allowed by account settings.",
        }
      }
      if (!rawPhone) {
        return {
          success: false,
          status: 400,
          error: "Either a valid email address or phone number must be provided.",
        }
      }
    }

    let isVerified = false
    let verificationStatus = "unverified"

    if (rawEmail) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
      if (!emailRegex.test(rawEmail)) {
        return {
          success: false,
          status: 400,
          error: "Invalid email format",
        }
      }

      const isStrict = Boolean(verConfig.strictVerification)
      const tokenValid = await verifyEmailToken(rawEmail, verificationToken, rawApiKey, tenantId, isStrict)

      if (verConfig.strictVerification) {
        if (!tokenValid) {
          integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
          integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
          integration.stats.lastReceivedAt = new Date()
          integration.stats.lastErrorAt = new Date()
          integration.stats.lastErrorMessage = "Strict verification failed: Invalid or missing cryptographic token"
          await integration.save()

          if (event) {
            event.status = "failed"
            event.httpStatus = 422
            event.errorMessage = "Strict verification failed: Trusted verification token or HMAC proof is missing or invalid."
            await event.save()
          }

          return {
            success: false,
            status: 422,
            error: "Strict verification failed: Trusted verification token or HMAC proof is missing or invalid.",
          }
        }
        isVerified = true
        verificationStatus = "trusted"
      } else if (verConfig.requireVerifiedEmail) {
        if (!tokenValid) {
          integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
          integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
          integration.stats.lastReceivedAt = new Date()
          integration.stats.lastErrorAt = new Date()
          integration.stats.lastErrorMessage = "Email verification required: Untrusted submission rejected"
          await integration.save()

          if (event) {
            event.status = "failed"
            event.httpStatus = 422
            event.errorMessage = "Submission rejected: Only verified emails with a trusted verification token are accepted."
            await event.save()
          }

          return {
            success: false,
            status: 422,
            error: "Submission rejected: Only verified emails with a trusted verification token are accepted.",
          }
        }
        isVerified = true
        verificationStatus = "verified"
      } else {
        if (tokenValid) {
          isVerified = true
          verificationStatus = "verified"
        }
      }
    }

    let leadStatus = settings.defaultStatus || "New"
    if (verConfig.holdUntilConfirmed && !isVerified) {
      leadStatus = "Engaged"
      verificationStatus = "pending_confirmation"
    }

    // 7. Staff Assignment Resolution
    let assignedStaffId = "unassigned"
    let assignedTo = "Unassigned"

    if (integration.assignedStaffId && integration.assignedStaffId !== "unassigned") {
      const staffUser = await User.findOne({
        _id: integration.assignedStaffId,
        tenantId,
        status: "active",
      })

      if (staffUser) {
        assignedStaffId = staffUser._id.toString()
        assignedTo = staffUser.name
      } else {
        assignedStaffId = "unassigned"
        assignedTo = "Unassigned"
      }
    }

    // 8. Test Lead Handling
    if (isTest) {
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastSuccessAt = new Date()
      await integration.save()

      if (legacyConfig) {
        legacyConfig.websiteSource.stats = integration.stats
        await legacyConfig.save()
      }

      if (event) {
        event.status = "processed"
        event.httpStatus = 200
        event.result = { action: "test_verified", message: "Test lead processed successfully" }
        await event.save()
      }

      return {
        success: true,
        status: 200,
        message: "Test lead processed successfully. Integration pipeline verified.",
        isTest: true,
        leadPreview: {
          name,
          email: rawEmail,
          phone: normalizedPhone,
          company,
          status: leadStatus,
          assignedTo,
          tenantId,
          workspaceId: targetWorkspaceId || undefined,
          service: capturedService || undefined,
          customFields: finalCustomFields,
        },
      }
    }

    // 9. Prepare Lead Metadata & Lead Creation
    const leadMetadata = {
      receivedVia: `${integration.type}_webhook`,
      submittedAt: new Date(),
      ipAddress: ip,
      idempotencyKey: idempotencyKey || null,
      verificationTokenHash: verificationToken
        ? crypto.createHash("sha256").update(verificationToken.trim()).digest("hex")
        : null,
      integrationId: integration._id,
      websiteDomain: settings.websiteDomain || null,
      customFields: finalCustomFields.length > 0 ? finalCustomFields : undefined,
      capturedService: capturedService || undefined,
      serviceCode: resolvedRoutingCode || undefined,
      workspaceId: targetWorkspaceId || undefined,
    }

    const duplicateHandling = settings.duplicateHandling || "reject"

    const serviceResult = await leadService.createOrMergeLead({
      tenantId,
      source: normalizedSource,
      payload: {
        workspaceId: targetWorkspaceId || undefined,
        name,
        email: rawEmail,
        phone: rawPhone,
        company: company || undefined,
        status: leadStatus,
        assignedTo,
        assignedStaffId,
        ownerId: assignedStaffId && assignedStaffId !== "unassigned" ? assignedStaffId : null,
        message,
        formId,
        landingPage,
        customFields: finalCustomFields,
        isEmailVerified: isVerified,
        verificationStatus,
        isTest: false,
        metadata: leadMetadata,
        utm_source: body.utm_source,
        utm_medium: body.utm_medium,
        utm_campaign: body.utm_campaign,
        utm_term: body.utm_term,
        utm_content: body.utm_content,
        gclid: body.gclid,
        fbclid: body.fbclid,
        referrer: body.referrer || headers.referer,
      },
      options: {
        duplicateHandling,
        isReplay: Boolean(options?.isReplay),
      },
      actor: {
        role: "system",
        name: `Integration (${integration.name})`,
      },
    })

    // 10. Process Result
    if (serviceResult.action === "duplicate_rejected") {
      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastErrorAt = new Date()
      integration.stats.lastErrorMessage = "Duplicate lead rejected"
      await integration.save()

      if (legacyConfig) {
        legacyConfig.websiteSource.stats = integration.stats
        await legacyConfig.save()
      }

      if (event) {
        event.status = "rejected"
        event.httpStatus = 409
        event.errorMessage = "Duplicate lead detected"
        event.result = { action: "duplicate_rejected" }
        await event.save()
      }

      const duplicateRejectedResponse = {
        success: false,
        status: 409,
        duplicate: true,
        error: "Duplicate lead detected: A lead with this email or phone number already exists in this account.",
      }

      if (idempotencyReservationId) {
        await completeIdempotency({
          reservationId: idempotencyReservationId,
          response: duplicateRejectedResponse,
          leadId: serviceResult.lead?._id,
        })
      }

      return duplicateRejectedResponse
    }

    // Success: Either merged or created
    integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
    integration.stats.totalSuccess = (integration.stats.totalSuccess || 0) + 1
    integration.stats.lastReceivedAt = new Date()
    integration.stats.lastSuccessAt = new Date()
    await integration.save()

    if (legacyConfig) {
      legacyConfig.websiteSource.stats = integration.stats
      await legacyConfig.save()
    }

    if (event) {
      event.status = "processed"
      event.httpStatus = serviceResult.action === "merged" ? 200 : 201
      event.result = {
        leadId: serviceResult.lead ? serviceResult.lead._id : null,
        action: serviceResult.action,
        message:
          serviceResult.action === "merged"
            ? "Existing lead record updated successfully"
            : "Lead received and created successfully",
      }
      await event.save()
    }

    if (serviceResult.action === "merged") {
      const mergedResponse = {
        success: true,
        status: 200,
        message: "Existing lead record updated successfully",
        leadId: serviceResult.lead._id.toString(),
        workspaceId: serviceResult.lead.workspaceId || targetWorkspaceId || null,
        updated: true,
      }

      if (idempotencyReservationId) {
        await completeIdempotency({
          reservationId: idempotencyReservationId,
          response: mergedResponse,
          leadId: serviceResult.lead._id,
        })
      }

      return mergedResponse
    }

    const createdResponse = {
      success: true,
      status: 201,
      message: "Lead received and created successfully",
      data: {
        id: serviceResult.lead._id.toString(),
        name: serviceResult.lead.name,
        email: serviceResult.lead.email,
        phone: serviceResult.lead.phone,
        status: serviceResult.lead.status,
        assignedTo: serviceResult.lead.assignedTo,
        workspaceId: serviceResult.lead.workspaceId || targetWorkspaceId || null,
        createdAt: serviceResult.lead.createdAt,
      },
    }

    if (idempotencyReservationId) {
      await completeIdempotency({
        reservationId: idempotencyReservationId,
        response: createdResponse,
        leadId: serviceResult.lead._id,
      })
    }

    return createdResponse
  } catch (error) {
    if (idempotencyReservationId) {
      await failIdempotency({
        reservationId: idempotencyReservationId,
        error,
      })
    }
    if (error.code === 11000 && idempotencyKey) {
      const recheckLead = await Lead.findOne({
        tenantId,
        "metadata.idempotencyKey": idempotencyKey,
      }).lean()
      if (recheckLead) {
        if (event) {
          event.status = "processed"
          event.httpStatus = 200
          event.result = { leadId: recheckLead._id, action: "idempotent" }
          await event.save()
        }
        return {
          success: true,
          status: 200,
          message: "Lead already received and processed (idempotent request)",
          idempotent: true,
          data: {
            id: recheckLead._id.toString(),
            name: recheckLead.name,
            email: recheckLead.email,
            phone: recheckLead.phone,
            status: recheckLead.status,
            assignedTo: recheckLead.assignedTo,
            createdAt: recheckLead.createdAt,
          },
        }
      }
    }

    console.error("Error processing integration lead intake:", error)
    if (event) {
      event.status = "failed"
      event.httpStatus = 500
      event.errorMessage = error.message
      event.errorStack = error.stack
      await event.save()
    }

    return {
      success: false,
      status: 500,
      error: "Internal server error while processing lead ingestion",
    }
  }
}

/**
 * Replays a past or failed integration event.
 * Preserves the original submission timestamp and tracks replay metadata.
 * 
 * @param {string} eventId 
 * @param {object} context 
 * @param {string} context.tenantId 
 * @param {object} context.actor 
 * @returns {Promise<object>} Replay result
 */
async function replayEvent(eventId, { tenantId, actor }) {
  if (!eventId || !tenantId) {
    throw new Error("Missing required eventId or tenantId for event replay")
  }

  const event = await IntegrationEvent.findOne({
    _id: eventId,
    tenantId,
  }).setOptions({ skipTenantFilter: true })

  if (!event) {
    throw new Error("Integration event not found")
  }

  // Retrieve associated integration (or fallback)
  let integration = null
  if (event.integrationId) {
    integration = await Integration.findOne({
      _id: event.integrationId,
      tenantId,
    }).setOptions({ skipTenantFilter: true })
  }
  if (!integration) {
    integration = await Integration.findOne({
      tenantId,
      type: event.integrationType || "website",
    }).setOptions({ skipTenantFilter: true })
  }

  if (!integration) {
    throw new Error("Associated integration configuration not found for replay")
  }

  // Execute intake with rawPayload (pass options.isReplay to suppress duplicate notifications)
  const directoryService = require("./directoryLeadFeedService")
  const resolvedProviderType = String(event.integrationType || integration.type || "").toLowerCase()
  let result

  if (directoryService.isDirectoryProvider(resolvedProviderType)) {
    result = await directoryService.processDirectoryLead({
      provider: resolvedProviderType,
      payload: event.rawPayload || {},
      integration,
      tenantId,
      headers: event.headers || {},
      isReplay: true,
      existingEvent: event,
    })
  } else if (resolvedProviderType === "meta") {
    const metaService = require("./metaService")
    const raw = event.rawPayload || {}
    const changeVal = raw?.entry?.[0]?.changes?.[0]?.value || {}
    const leadgenId =
      raw.leadgen_id ||
      changeVal.leadgen_id ||
      raw.id ||
      ""
    const prefetchedMetaLead = Array.isArray(raw.field_data) ? raw : null
    result = await metaService.processMetaLeadIntake({
      tenantId,
      eventId: event._id,
      integrationId: integration._id,
      leadgenId,
      formId: raw.form_id || changeVal.form_id || "",
      pageId: raw.page_id || changeVal.page_id || "",
      adId: raw.ad_id || changeVal.ad_id || "",
      createdTime: raw.created_time || changeVal.created_time || null,
      prefetchedMetaLead,
      isReplay: true,
    })
  } else if (resolvedProviderType === "google_ads") {
    const googleAdsService = require("./googleAdsService")
    result = await googleAdsService.processGoogleLead({
      payload: event.rawPayload || {},
      integration,
      tenantId,
      headers: event.headers || {},
      isReplay: true,
      existingEvent: event,
    })
  } else if (resolvedProviderType === "generic") {
    const genericConnectorService = require("./genericConnectorService")
    result = await genericConnectorService.processGenericLead({
      payload: event.rawPayload || {},
      integration,
      tenantId,
      headers: event.headers || {},
      isReplay: true,
      existingEvent: event,
    })
  } else if (resolvedProviderType === "indiamart") {
    const indiamartService = require("./indiamartService")
    const imResult = await indiamartService.processIndiaMartInquiry({
      inquiry: event.rawPayload || {},
      integration,
      tenantId,
      isReplay: true,
      existingEvent: event,
    })
    result = {
      success: Boolean(imResult && imResult.leadId),
      ...imResult,
    }
  } else if (resolvedProviderType === "shopify") {
    const shopifyService = require("./shopifyService")
    const raw = event.rawPayload || {}
    result = await shopifyService.processShopifyWebhook({
      rawBody: JSON.stringify(raw),
      headers: event.headers || {},
      body: raw,
      isReplay: true,
      existingEvent: event,
      skipSignatureVerify: true,
      integrationOverride: integration,
    })
  } else {
    result = await processIntakePayload({
      event,
      integration,
      tenantId,
      body: event.rawPayload || {},
      headers: event.headers || {},
      idempotencyKey: event.idempotencyKey,
      options: { isReplay: true },
    })
  }

  // Update replay tracking fields (never modify original createdAt)
  event.replayCount = (event.replayCount || 0) + 1
  event.lastReplayedAt = new Date()
  event.status = result.success ? "replayed" : "failed"
  if (actor) {
    event.replayedBy = {
      id: actor.id || actor._id,
      name: actor.name || "Admin",
      role: actor.role || "account_admin",
    }
  }
  await event.save()

  // Log in Audit Trail
  await audit.log({
    tenantId,
    actor: actor || { role: "account_admin", name: "Admin" },
    action: "integration.event_replay",
    entity: "integration_event",
    entityId: event._id.toString(),
    summary: `Replayed integration event #${event._id} (${event.source})`,
    details: {
      eventId: event._id.toString(),
      status: event.status,
      replayCount: event.replayCount,
      success: result.success,
    },
  })

  return {
    success: result.success,
    eventId: event._id.toString(),
    status: event.status,
    replayCount: event.replayCount,
    result,
  }
}

/**
 * Migration helper to backfill legacy LeadFeedConfig records into Integration collection.
 * 
 * @param {string} [tenantId] - Optional tenantId to scope migration
 * @returns {Promise<{ processed: number, synced: number, skipped: number }>}
 */
async function migrateLegacyLeadFeedConfig(tenantId) {
  const query = tenantId ? { tenantId } : {}
  const legacyConfigs = await LeadFeedConfig.find(query).setOptions({ skipTenantFilter: true })

  let processed = 0
  let synced = 0
  let skipped = 0

  for (const cfg of legacyConfigs) {
    processed++
    const ws = cfg.websiteSource
    if (!ws || !ws.apiKeyHash) {
      skipped++
      continue
    }

    const existing = await Integration.findOne({
      tenantId: cfg.tenantId,
      type: "website",
    }).setOptions({ skipTenantFilter: true })

    if (!existing) {
      await syncLegacyToIntegration(cfg)
      synced++
    } else {
      skipped++
    }
  }

  return { processed, synced, skipped }
}

module.exports = {
  authenticateCredential,
  intakeWebhookPayload,
  processIntakePayload,
  replayEvent,
  migrateLegacyLeadFeedConfig,
  syncLegacyToIntegration,
  resolveDefaultIntegrationSource,
}
