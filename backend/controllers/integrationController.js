const crypto = require("crypto")
const Lead = require("../models/Lead")
const LeadFeedConfig = require("../models/LeadFeedConfig")
const User = require("../models/User")
const Account = require("../models/Account")
const { Integration, ALLOWED_INTEGRATION_TYPES } = require("../models/Integration")
const { LeadSource, seedDefaultSources, normalizeSource } = require("../models/LeadSource")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { runWithTenantContext } = require("../middleware/tenantContext")
const leadService = require("../services/leadService")
const integrationService = require("../services/integrationService")
const audit = require("../services/auditService")
const { generateApiKey, hashApiKey, maskSecret } = require("../utils/cryptoUtils")
const { normalizeOrigin, validateOrigin } = require("../utils/originValidator")
const { generateUniversalFormSdkScript } = require("../utils/universalFormSdk")

// Helper: Generate secure API credential
const generateIntegrationKey = () => {
  const rawKey = `lf_live_${crypto.randomBytes(24).toString("hex")}`
  const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex")
  const maskedKey = `lf_live_••••••••••••••••${rawKey.slice(-4)}`
  return { rawKey, keyHash, maskedKey }
}

// Helper: Generate public website site key (Phase 22)
const generateSiteKey = () => `lf_site_${crypto.randomBytes(16).toString("hex")}`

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

// Helper: Normalize phone number for deduplication
const normalizePhone = (phone) => {
  if (!phone || typeof phone !== "string") return ""
  return phone.replace(/[^\d+]/g, "").trim()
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
                const maskedEmail = cleanEmail.replace(/(.{2})(.*)(@.*)/, "$1***$3")
                console.warn(`Replay protection triggered: Token for ${maskedEmail} was already redeemed.`)
                return false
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
            const maskedEmail = cleanEmail.replace(/(.{2})(.*)(@.*)/, "$1***$3")
            console.warn(`Replay protection triggered: Direct token for ${maskedEmail} was already redeemed.`)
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
 * GET /api/integrations/settings/website
 * Authenticated: Retrieve current tenant's website lead feed settings & eligible staff
 */
const getWebsiteConfig = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: "Tenant context not found on user session",
      })
    }

    let config = await LeadFeedConfig.findOne({ tenantId })

    let rawApiKey = null
    // If tenant does not have a config yet, create one automatically
    if (!config) {
      const { rawKey, keyHash, maskedKey } = generateIntegrationKey()
      rawApiKey = rawKey
      const initialSiteKey = generateSiteKey()

      config = new LeadFeedConfig({
        tenantId,
        websiteSource: {
          enabled: true,
          apiKeyHash: keyHash,
          apiKeyMasked: maskedKey,
          apiKeyLastRotatedAt: new Date(),
          siteKey: initialSiteKey,
          allowedOrigins: [],
          assignedStaffId: "unassigned",
          assignedStaffName: "Unassigned",
          acceptedForms: [],
          emailVerification: {
            requireVerifiedEmail: false,
            holdUntilConfirmed: false,
            strictVerification: false,
            allowPhoneOnly: true,
          },
          blockedDomains: [
            "mailinator.com",
            "tempmail.com",
            "guerrillamail.com",
            "10minutemail.com",
            "throwawaymail.com",
            "yopmail.com",
          ],
          duplicateHandling: "reject",
        },
      })
      await config.save()
    } else if (!config.websiteSource.siteKey) {
      // Ensure siteKey exists for existing configurations
      config.websiteSource.siteKey = generateSiteKey()
      await config.save()
    }

    // Retrieve active staff belonging to this tenant
    const staffMembers = await User.find({
      tenantId,
      status: "active",
    })
      .select("_id name email role")
      .lean()

    // Host-derived webhook URL
    const protocol = req.headers["x-forwarded-proto"] || req.protocol || "http"
    const host = req.get("host") || "localhost:5000"
    const webhookUrl = `${protocol}://${host}/api/integrations/leads/website`
    const snippetUrl = `${protocol}://${host}/api/integrations/snippet.js`

    res.status(200).json({
      success: true,
      data: {
        config: {
          tenantId: config.tenantId,
          websiteSource: {
            enabled: config.websiteSource.enabled,
            apiKeyMasked: config.websiteSource.apiKeyMasked,
            apiKeyLastRotatedAt: config.websiteSource.apiKeyLastRotatedAt,
            siteKey: config.websiteSource.siteKey,
            allowedOrigins: config.websiteSource.allowedOrigins || [],
            assignedStaffId: config.websiteSource.assignedStaffId,
            assignedStaffName: config.websiteSource.assignedStaffName,
            acceptedForms: config.websiteSource.acceptedForms || [],
            emailVerification: config.websiteSource.emailVerification,
            blockedDomains: config.websiteSource.blockedDomains || [],
            duplicateHandling: config.websiteSource.duplicateHandling || "reject",
            stats: config.websiteSource.stats || {},
          },
          additionalSources: [
            { id: "wordpress", name: "WordPress / Elementor", status: "not_configured" },
            { id: "meta", name: "Meta Lead Ads (Facebook & Instagram)", status: "not_configured" },
            { id: "google", name: "Google Lead Forms", status: "not_configured" },
            { id: "zapier", name: "Zapier / Make Webhook", status: "not_configured" },
          ],
        },
        staff: staffMembers.map((s) => ({
          id: s._id.toString(),
          name: s.name,
          email: s.email,
          role: s.role,
        })),
        webhookUrl,
        snippetUrl,
        rawApiKey, // Only provided on initial config creation
      },
    })
  } catch (error) {
    console.error("Error fetching lead feeds config:", error)
    res.status(500).json({
      success: false,
      error: "Failed to load lead feed configuration",
    })
  }
}

/**
 * PUT /api/integrations/settings/website
 * Authenticated: Save configuration settings for current tenant
 */
const updateWebsiteConfig = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Tenant context missing" })
    }

    const {
      enabled,
      assignedStaffId,
      acceptedForms,
      emailVerification,
      blockedDomains,
      duplicateHandling,
      allowedOrigins,
    } = req.body

    let config = await LeadFeedConfig.findOne({ tenantId })
    if (!config) {
      return res.status(404).json({ success: false, error: "Configuration not found" })
    }

    // 1. Validate & resolve staff assignment
    let assignedStaffName = "Unassigned"
    let resolvedStaffId = "unassigned"

    if (assignedStaffId && assignedStaffId !== "unassigned") {
      const staffUser = await User.findOne({
        _id: assignedStaffId,
        tenantId,
        status: "active",
      })
      if (!staffUser) {
        return res.status(400).json({
          success: false,
          error: "Selected staff member does not exist or is inactive in your account",
        })
      }
      resolvedStaffId = staffUser._id.toString()
      assignedStaffName = staffUser.name
    }

    // 2. Validate and parse accepted forms
    let parsedAcceptedForms = []
    if (Array.isArray(acceptedForms)) {
      parsedAcceptedForms = acceptedForms
        .map((f) => (typeof f === "string" ? f.trim() : ""))
        .filter(Boolean)
    } else if (typeof acceptedForms === "string") {
      parsedAcceptedForms = acceptedForms
        .split("\n")
        .map((f) => f.trim())
        .filter(Boolean)
    }

    // 3. Validate and parse blocked domains
    let parsedBlockedDomains = []
    if (Array.isArray(blockedDomains)) {
      parsedBlockedDomains = blockedDomains
        .map(sanitizeDomain)
        .filter((d) => d && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d))
    } else if (typeof blockedDomains === "string") {
      parsedBlockedDomains = blockedDomains
        .split("\n")
        .map(sanitizeDomain)
        .filter((d) => d && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d))
    }
    // Deduplicate
    parsedBlockedDomains = [...new Set(parsedBlockedDomains)]

    // 3b. Validate and parse allowed origins (Phase 22)
    let parsedAllowedOrigins = config.websiteSource.allowedOrigins || []
    if (allowedOrigins !== undefined) {
      const rawOrigins = Array.isArray(allowedOrigins)
        ? allowedOrigins
        : typeof allowedOrigins === "string"
        ? allowedOrigins.split("\n")
        : []

      const normalizedList = []
      for (const originItem of rawOrigins) {
        if (!originItem || typeof originItem !== "string") continue
        const trimmed = originItem.trim()
        if (!trimmed) continue
        const normalized = normalizeOrigin(trimmed)
        if (!normalized) {
          return res.status(400).json({
            success: false,
            error: `Invalid allowed origin format: "${trimmed}". Origins must include http:// or https:// and a valid hostname without path.`,
          })
        }
        normalizedList.push(normalized)
      }
      parsedAllowedOrigins = [...new Set(normalizedList)]
    }

    // 4. Validate duplicateHandling enum
    const validDuplicatePolicies = ["reject", "update", "allow"]
    const resolvedDuplicatePolicy = validDuplicatePolicies.includes(duplicateHandling)
      ? duplicateHandling
      : "reject"

    // 5. Validate Email Verification Rules & Precedence
    const resolvedVerification = {
      requireVerifiedEmail: Boolean(emailVerification?.requireVerifiedEmail),
      holdUntilConfirmed: Boolean(emailVerification?.holdUntilConfirmed),
      strictVerification: Boolean(emailVerification?.strictVerification),
      allowPhoneOnly:
        emailVerification?.allowPhoneOnly !== undefined
          ? Boolean(emailVerification.allowPhoneOnly)
          : true,
    }

    // Enforce logical precedence:
    // If strictVerification is enabled, requireVerifiedEmail must also be true
    if (resolvedVerification.strictVerification) {
      resolvedVerification.requireVerifiedEmail = true
    }

    // Apply updates
    if (typeof enabled === "boolean") {
      config.websiteSource.enabled = enabled
    }
    config.websiteSource.assignedStaffId = resolvedStaffId
    config.websiteSource.assignedStaffName = assignedStaffName
    config.websiteSource.acceptedForms = parsedAcceptedForms
    config.websiteSource.blockedDomains = parsedBlockedDomains
    config.websiteSource.allowedOrigins = parsedAllowedOrigins
    config.websiteSource.duplicateHandling = resolvedDuplicatePolicy
    config.websiteSource.emailVerification = resolvedVerification

    await config.save()

    // Sync legacy config with Integration model
    try {
      await integrationService.syncLegacyToIntegration(config)
    } catch (e) {
      console.warn("Failed to sync legacy config to Integration model:", e.message)
    }

    await audit.log({
      tenantId,
      actor: req.user,
      action: audit.AUDIT_ACTIONS.INTEGRATION_CONFIG_UPDATE,
      entity: "integration",
      entityId: config._id,
      summary: "Updated website lead feed integration configuration",
      details: {
        enabled: config.websiteSource.enabled,
        assignedStaffName: config.websiteSource.assignedStaffName,
        duplicateHandling: config.websiteSource.duplicateHandling,
        allowedOriginsCount: parsedAllowedOrigins.length,
      },
      req,
    })

    res.status(200).json({
      success: true,
      message: "Lead feed settings saved successfully",
      data: {
        websiteSource: {
          enabled: config.websiteSource.enabled,
          apiKeyMasked: config.websiteSource.apiKeyMasked,
          apiKeyLastRotatedAt: config.websiteSource.apiKeyLastRotatedAt,
          siteKey: config.websiteSource.siteKey,
          allowedOrigins: config.websiteSource.allowedOrigins || [],
          assignedStaffId: config.websiteSource.assignedStaffId,
          assignedStaffName: config.websiteSource.assignedStaffName,
          acceptedForms: config.websiteSource.acceptedForms,
          emailVerification: config.websiteSource.emailVerification,
          blockedDomains: config.websiteSource.blockedDomains,
          duplicateHandling: config.websiteSource.duplicateHandling,
          stats: config.websiteSource.stats,
        },
      },
    })
  } catch (error) {
    console.error("Error updating lead feeds config:", error)
    res.status(500).json({
      success: false,
      error: error.message || "Failed to update lead feed configuration",
    })
  }
}

/**
 * POST /api/integrations/settings/website/rotate-key
 * Authenticated: Rotate API key and invalidate previous key immediately
 */
const rotateApiKey = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Tenant context missing" })
    }

    let config = await LeadFeedConfig.findOne({ tenantId })
    if (!config) {
      return res.status(404).json({ success: false, error: "Configuration not found" })
    }

    const { rawKey, keyHash, maskedKey } = generateIntegrationKey()

    config.websiteSource.apiKeyHash = keyHash
    config.websiteSource.apiKeyMasked = maskedKey
    config.websiteSource.apiKeyLastRotatedAt = new Date()

    await config.save()

    // Sync rotated key with Integration model
    try {
      const integration = await Integration.findOne({ tenantId, type: "website" })
      if (integration) {
        integration.apiKeyHash = keyHash
        integration.apiKeyMasked = maskedKey
        integration.apiKeyLastRotatedAt = config.websiteSource.apiKeyLastRotatedAt
        await integration.save()
      } else {
        await integrationService.syncLegacyToIntegration(config)
      }
    } catch (e) {
      console.warn("Failed to sync rotated key to Integration model:", e.message)
    }

    await audit.log({
      tenantId,
      actor: req.user,
      action: audit.AUDIT_ACTIONS.INTEGRATION_KEY_ROTATE,
      entity: "integration",
      entityId: config._id,
      summary: `Rotated website lead feed API key (${maskedKey})`,
      details: {
        maskedKey,
        apiKeyLastRotatedAt: config.websiteSource.apiKeyLastRotatedAt,
      },
      req,
    })

    res.status(200).json({
      success: true,
      message: "API key rotated successfully. The previous key has been immediately invalidated.",
      data: {
        rawApiKey: rawKey,
        apiKeyMasked: maskedKey,
        apiKeyLastRotatedAt: config.websiteSource.apiKeyLastRotatedAt,
      },
    })
  } catch (error) {
    console.error("Error rotating API key:", error)
    res.status(500).json({
      success: false,
      error: "Failed to rotate API key",
    })
  }
}

/**
 * POST /api/integrations/settings/website/rotate-site-key
 * Authenticated: Rotate public website site key (Phase 22)
 */
const rotateSiteKey = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Tenant context missing" })
    }

    let config = await LeadFeedConfig.findOne({ tenantId })
    if (!config) {
      return res.status(404).json({ success: false, error: "Configuration not found" })
    }

    const newSiteKey = generateSiteKey()
    config.websiteSource.siteKey = newSiteKey
    await config.save()

    // Sync to Integration model
    try {
      const integration = await Integration.findOne({ tenantId, type: "website" })
      if (integration) {
        integration.siteKey = newSiteKey
        await integration.save()
      } else {
        await integrationService.syncLegacyToIntegration(config)
      }
    } catch (e) {
      console.warn("Failed to sync rotated site key to Integration model:", e.message)
    }

    await audit.log({
      tenantId,
      actor: req.user,
      action: "integration.site_key_rotate",
      entity: "integration",
      entityId: config._id,
      summary: `Rotated website lead feed public site key`,
      details: { siteKey: newSiteKey },
      req,
    })

    res.status(200).json({
      success: true,
      message: "Website public site key rotated successfully",
      data: {
        siteKey: newSiteKey,
      },
    })
  } catch (error) {
    console.error("Error rotating site key:", error)
    res.status(500).json({
      success: false,
      error: "Failed to rotate site key",
    })
  }
}

/**
 * GET /api/integrations/snippet.js
 * Public: Serves the lightweight embeddable lead capture snippet (Phase 22)
 */
const serveWebsiteSnippet = (req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8")
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.setHeader("Cache-Control", "public, max-age=3600")

  const snippetCode = generateUniversalFormSdkScript()
  return res.send(snippetCode)
}

/**
 * POST /api/integrations/settings/website/test
 * Authenticated: Send a simulated test lead submission through the tenant's integration pipeline
 */
const sendTestLead = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Tenant context missing" })
    }

    const config = await LeadFeedConfig.findOne({ tenantId })
    if (!config) {
      return res.status(404).json({ success: false, error: "Lead feed configuration not found" })
    }

    if (!config.websiteSource.enabled) {
      return res.status(400).json({
        success: false,
        error: "Website lead integration is currently disabled. Please enable it before testing.",
      })
    }

    const createRealLead = req.body?.createRealLead === true || req.body?.isTest === false
    const isTest = !createRealLead

    // Generate diagnostic test payload
    const testPayload = {
      name: req.body?.name || (createRealLead ? "Real Website Lead" : "Test Lead Submission"),
      email: req.body?.email || `lead-${Date.now()}@example.com`,
      phone: req.body?.phone || "+919876543210",
      message: req.body?.message || (createRealLead ? "Real website lead created via Website Lead Feed" : "This is a diagnostic test submission verifying the webhook pipeline and settings."),
      formId: req.body?.formId || config.websiteSource.acceptedForms[0] || "contact_us_form",
      landingPage: req.body?.landingPage || "https://example.com/contact-test",
      emailVerified: true,
      isTest: isTest,
    }

    let realLeadResult = null
    if (createRealLead) {
      const integration = await integrationService.syncLegacyToIntegration(config)
      const event = await IntegrationEvent.create({
        tenantId,
        integrationId: integration._id,
        integrationType: "website",
        source: "Website",
        headers: req.headers,
        rawPayload: testPayload,
        status: "received",
        ipAddress: req.ip || "127.0.0.1",
      })

      realLeadResult = await integrationService.processIntakePayload({
        event,
        integration,
        legacyConfig: config,
        tenantId,
        body: testPayload,
        headers: req.headers,
        query: { isTest: "false" },
        ip: req.ip || "127.0.0.1",
        rawApiKey: null,
        idempotencyKey: "test_web_" + Date.now(),
      })
    } else {
      // Run pipeline validation check
      const checks = {
        sourceEnabled: config.websiteSource.enabled,
        formAccepted:
          config.websiteSource.acceptedForms.length === 0 ||
          config.websiteSource.acceptedForms.includes(testPayload.formId),
        domainAllowed: !isDomainBlocked(testPayload.email, config.websiteSource.blockedDomains),
        assignedStaff: config.websiteSource.assignedStaffName,
        duplicateHandling: config.websiteSource.duplicateHandling,
        timestamp: new Date().toISOString(),
      }

      // Record test activity in stats safely
      config.websiteSource.stats.lastReceivedAt = new Date()
      config.websiteSource.stats.lastSuccessAt = new Date()
      await config.save()

      realLeadResult = {
        testPayload,
        validationResults: checks,
      }
    }

    res.status(200).json({
      success: true,
      message: createRealLead
        ? "Real lead created successfully in CRM! You can view it in the Leads table."
        : "Test lead processed successfully. Integration pipeline is online and healthy.",
      isTest,
      createdRealLead: createRealLead,
      data: realLeadResult,
    })
  } catch (error) {
    console.error("Error sending test lead:", error)
    res.status(500).json({
      success: false,
      error: "Failed to execute test lead submission",
    })
  }
}

/**
 * POST /api/integrations/leads/website
 * Public Webhook: Ingest lead from website forms/integrations via common pipeline
 */
const receiveWebsiteLead = async (req, res) => {
  const rawApiKey =
    req.headers["x-api-key"] ||
    (req.headers.authorization && req.headers.authorization.startsWith("Bearer ")
      ? req.headers.authorization.slice(7).trim()
      : null)

  const rawSiteKey =
    req.headers["x-site-key"] ||
    req.headers["X-Site-Key"] ||
    req.query.site_key ||
    req.query.siteKey ||
    req.body.siteKey ||
    req.body.site_key ||
    null

  const incomingOrigin = req.headers.origin || null

  const result = await integrationService.intakeWebhookPayload({
    rawApiKey,
    rawSiteKey,
    incomingOrigin,
    headers: req.headers,
    body: req.body,
    query: req.query,
    ip: req.ip || req.headers["x-forwarded-for"] || "unknown",
    async: req.headers["x-queue-async"] === "true" || req.query.async === "true",
  })

  if (result.permittedOrigin) {
    res.setHeader("Access-Control-Allow-Origin", result.permittedOrigin)
    res.setHeader("Vary", "Origin")
  }

  return res.status(result.status || (result.success ? 200 : 400)).json(result)
}

/**
 * GET /api/integrations
 * Authenticated: List all integrations for current tenant
 */
const listIntegrations = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const { type, status } = req.query
    const filter = { tenantId }
    if (type) filter.type = type
    if (status) filter.status = status

    // Auto-sync legacy website integration if none exist yet
    const count = await Integration.countDocuments({ tenantId })
    if (count === 0) {
      await integrationService.migrateLegacyLeadFeedConfig(tenantId)
    }

    const integrations = await Integration.find(filter).sort({ createdAt: -1 })
    return res.status(200).json({
      success: true,
      count: integrations.length,
      data: integrations,
    })
  } catch (error) {
    console.error("Error listing integrations:", error)
    return res.status(500).json({ success: false, error: "Failed to list integrations" })
  }
}

/**
 * POST /api/integrations
 * Authenticated (requireAccountAdmin): Create a new integration connector
 */
const createIntegration = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const { name, type, fieldMapping, assignedRuleId, assignedStaffId, settings, credentials } = req.body

    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ success: false, error: "Integration name is required" })
    }
    if (!type || !ALLOWED_INTEGRATION_TYPES.includes(type)) {
      return res.status(400).json({
        success: false,
        error: `Invalid integration type. Allowed: ${ALLOWED_INTEGRATION_TYPES.join(", ")}`,
      })
    }

    if (type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed and assigned centrally by the Super Administrator.",
      })
    }

    // Generate secure API key and public site key for the integration
    const rawApiKey = generateApiKey()
    const apiKeyHash = hashApiKey(rawApiKey)
    const apiKeyMasked = maskSecret(rawApiKey)
    const siteKey = generateSiteKey()

    let assignedStaffName = "Unassigned"
    if (assignedStaffId && assignedStaffId !== "unassigned") {
      const staff = await User.findOne({ _id: assignedStaffId, tenantId, status: "active" })
      if (staff) assignedStaffName = staff.name
    }

    const integration = new Integration({
      tenantId,
      name: name.trim(),
      type,
      status: "active",
      apiKeyHash,
      apiKeyMasked,
      siteKey,
      apiKeyLastRotatedAt: new Date(),
      fieldMapping: Array.isArray(fieldMapping) ? fieldMapping : [],
      assignedRuleId: assignedRuleId || null,
      assignedStaffId: assignedStaffId || "unassigned",
      assignedStaffName,
      settings: settings || {},
    })

    if (credentials && typeof credentials === "object") {
      integration.setCredentials(credentials)
    }

    await integration.save()

    await audit.log({
      tenantId,
      actor: req.user,
      action: "integration.create",
      entity: "integration",
      entityId: integration._id,
      summary: `Created ${type} integration: ${name}`,
      details: { type, name, apiKeyMasked },
      req,
    })

    return res.status(201).json({
      success: true,
      message: "Integration created successfully",
      rawApiKey, // Displayed only ONCE upon creation
      siteKey,
      data: integration,
    })
  } catch (error) {
    console.error("Error creating integration:", error)
    return res.status(500).json({ success: false, error: error.message || "Failed to create integration" })
  }
}

/**
 * GET /api/integrations/:id
 * Authenticated: Retrieve single integration details
 */
const getIntegrationById = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const integration = await Integration.findOne({ _id: req.params.id, tenantId })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Integration not found" })
    }

    if (integration.type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed centrally by the Super Administrator.",
      })
    }
    return res.status(200).json({ success: true, data: integration })
  } catch (error) {
    return res.status(500).json({ success: false, error: "Failed to get integration" })
  }
}

/**
 * PUT /api/integrations/:id
 * Authenticated (requireAccountAdmin): Update integration settings
 */
const updateIntegration = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const integration = await Integration.findOne({ _id: req.params.id, tenantId })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Integration not found" })
    }

    if (integration.type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed centrally by the Super Administrator.",
      })
    }

    const { name, status, fieldMapping, assignedRuleId, assignedStaffId, settings, credentials } = req.body
    if (name) integration.name = name.trim()
    if (status && ["active", "inactive", "error"].includes(status)) integration.status = status
    if (Array.isArray(fieldMapping)) integration.fieldMapping = fieldMapping
    if (assignedRuleId !== undefined) integration.assignedRuleId = assignedRuleId || null
    if (assignedStaffId !== undefined) {
      integration.assignedStaffId = assignedStaffId
      if (assignedStaffId && assignedStaffId !== "unassigned") {
        const staff = await User.findOne({ _id: assignedStaffId, tenantId, status: "active" })
        integration.assignedStaffName = staff ? staff.name : "Unassigned"
      } else {
        integration.assignedStaffName = "Unassigned"
      }
    }
    if (settings && typeof settings === "object") {
      integration.settings = { ...integration.settings, ...settings }
    }
    if (credentials && typeof credentials === "object") {
      integration.setCredentials(credentials)
    }

    await integration.save()

    await audit.log({
      tenantId,
      actor: req.user,
      action: "integration.update",
      entity: "integration",
      entityId: integration._id,
      summary: `Updated integration: ${integration.name}`,
      details: { name: integration.name, status: integration.status },
      req,
    })

    return res.status(200).json({
      success: true,
      message: "Integration updated successfully",
      data: integration,
    })
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message || "Failed to update integration" })
  }
}

/**
 * POST /api/integrations/:id/rotate-key
 * Authenticated (requireAccountAdmin): Rotate API key for integration
 */
const rotateIntegrationKey = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const integration = await Integration.findOne({ _id: req.params.id, tenantId })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Integration not found" })
    }

    if (integration.type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed centrally by the Super Administrator.",
      })
    }

    const rawApiKey = generateApiKey()
    const apiKeyHash = hashApiKey(rawApiKey)
    const apiKeyMasked = maskSecret(rawApiKey)

    integration.apiKeyHash = apiKeyHash
    integration.apiKeyMasked = apiKeyMasked
    integration.apiKeyLastRotatedAt = new Date()
    await integration.save()

    // Sync legacy LeadFeedConfig if this is the website integration
    if (integration.type === "website") {
      const legacy = await LeadFeedConfig.findOne({ tenantId })
      if (legacy) {
        legacy.websiteSource.apiKeyHash = apiKeyHash
        legacy.websiteSource.apiKeyMasked = apiKeyMasked
        legacy.websiteSource.apiKeyLastRotatedAt = integration.apiKeyLastRotatedAt
        await legacy.save()
      }
    }

    await audit.log({
      tenantId,
      actor: req.user,
      action: audit.AUDIT_ACTIONS.INTEGRATION_KEY_ROTATE,
      entity: "integration",
      entityId: integration._id,
      summary: `Rotated API key for integration ${integration.name} (${apiKeyMasked})`,
      details: { apiKeyMasked },
      req,
    })

    return res.status(200).json({
      success: true,
      message: "API key rotated successfully. Previous key has been immediately invalidated.",
      data: {
        rawApiKey,
        apiKeyMasked,
        apiKeyLastRotatedAt: integration.apiKeyLastRotatedAt,
      },
    })
  } catch (error) {
    return res.status(500).json({ success: false, error: "Failed to rotate integration API key" })
  }
}

/**
 * DELETE /api/integrations/:id
 * Authenticated (requireAccountAdmin): Deactivate integration
 */
const deleteIntegration = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const integration = await Integration.findOne({ _id: req.params.id, tenantId })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Integration not found" })
    }

    if (integration.type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed centrally by the Super Administrator.",
      })
    }

    integration.status = "inactive"
    integration.apiKeyHash = null
    await integration.save()

    await audit.log({
      tenantId,
      actor: req.user,
      action: "integration.deactivate",
      entity: "integration",
      entityId: integration._id,
      summary: `Deactivated integration: ${integration.name}`,
      req,
    })

    return res.status(200).json({ success: true, message: "Integration deactivated successfully" })
  } catch (error) {
    return res.status(500).json({ success: false, error: "Failed to delete integration" })
  }
}

/**
 * GET /api/integrations/sources
 * Authenticated: List canonical sources and aliases for current tenant
 */
const listSources = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    let sources = await LeadSource.find({ tenantId }).sort({ isSystem: -1, name: 1 })
    if (sources.length === 0) {
      sources = await seedDefaultSources(tenantId)
    }
    return res.status(200).json({ success: true, count: sources.length, data: sources })
  } catch (error) {
    return res.status(500).json({ success: false, error: "Failed to list lead sources" })
  }
}

/**
 * POST /api/integrations/sources
 * Authenticated (requireAccountAdmin): Create or customize canonical source & aliases
 */
const upsertSource = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const { name, code, aliases, color, description, isActive } = req.body

    if (!name || !code) {
      return res.status(400).json({ success: false, error: "Name and code are required for lead source" })
    }

    const cleanCode = code.trim().toLowerCase().replace(/[\s\-]+/g, "_")
    let source = await LeadSource.findOne({ tenantId, code: cleanCode })

    if (source) {
      source.name = name.trim()
      if (Array.isArray(aliases)) source.aliases = aliases
      if (color) source.color = color
      if (description !== undefined) source.description = description
      if (typeof isActive === "boolean") source.isActive = isActive
      await source.save()
    } else {
      source = await LeadSource.create({
        tenantId,
        name: name.trim(),
        code: cleanCode,
        aliases: Array.isArray(aliases) ? aliases : [],
        color: color || "#3b82f6",
        description: description || "",
        isActive: isActive !== false,
        isSystem: false,
      })
    }

    return res.status(200).json({ success: true, message: "Lead source saved successfully", data: source })
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message || "Failed to save lead source" })
  }
}

/**
 * GET /api/integrations/events
 * Authenticated: List append-only integration events
 */
const listEvents = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const { status, integrationId, source, page = 1, limit = 20 } = req.query

    const filter = { tenantId }
    if (status) filter.status = status
    if (integrationId) filter.integrationId = integrationId
    if (source) {
      const SOURCE_PROVIDER_MAP = {
        Justdial: "justdial",
        "99acres": "99acres",
        "Housing.com": "housing",
        "Yellow Pages": "yellowpages",
        Generic: "generic",
      }
      if (SOURCE_PROVIDER_MAP[source]) {
        filter.$or = [{ source }, { integrationType: SOURCE_PROVIDER_MAP[source] }]
      } else {
        filter.source = source
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1)
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20))
    const skip = (pageNum - 1) * limitNum

    const [events, total] = await Promise.all([
      IntegrationEvent.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum).lean(),
      IntegrationEvent.countDocuments(filter),
    ])

    return res.status(200).json({
      success: true,
      count: events.length,
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1,
      data: events,
    })
  } catch (error) {
    return res.status(500).json({ success: false, error: "Failed to list integration events" })
  }
}

/**
 * POST /api/integrations/events/:id/replay
 * Authenticated (requireAccountAdmin): Replay a past or failed integration event
 */
const replayIntegrationEvent = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const eventId = req.params.id

    const replayResult = await integrationService.replayEvent(eventId, {
      tenantId,
      actor: req.user,
    })

    return res.status(200).json({
      success: true,
      message: "Event replayed successfully",
      data: replayResult,
    })
  } catch (error) {
    return res.status(error.message.includes("not found") ? 404 : 500).json({
      success: false,
      error: error.message || "Failed to replay event",
    })
  }
}

/**
 * POST /api/integrations/sync-legacy
 * Authenticated (requireAccountAdmin): Trigger legacy migration sync
 */
const syncLegacyIntegrations = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const result = await integrationService.migrateLegacyLeadFeedConfig(tenantId)
    return res.status(200).json({ success: true, message: "Legacy configurations synced", data: result })
  } catch (error) {
    return res.status(500).json({ success: false, error: "Failed to sync legacy configurations" })
  }
}


/**
 * Helper to construct the dynamic base URL from request
 */
const getBaseUrl = (req) => {
  const protocol = req.headers["x-forwarded-proto"] || req.protocol || "http"
  const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:5000"
  return `${protocol}://${host}`
}

/**
 * Constructs production-ready integration snippets for all 6 platforms
 */
const generatePlatformSnippets = ({ integration, baseUrl, rawApiKey = null }) => {
  const webhookUrl = `${baseUrl}/api/integrations/leads/website`
  const siteKey = integration.siteKey || "lf_site_YOUR_PUBLIC_KEY"
  const apiKey = rawApiKey || "lf_live_YOUR_PRIVATE_API_KEY"
  const integrationName = integration.name || "Leads-365 Website Integration"

  // 0. Universal Dynamic Form SDK (Recommended)
  const universal = {
    title: "Universal Dynamic Website Form SDK (Recommended)",
    description: "Load a single lightweight script on your website. Automatically captures any form with standard or custom fields without hardcoding.",
    siteKey,
    webhookUrl,
    scriptTag: `<script \n  src="${baseUrl}/api/integrations/snippet.js" \n  data-site-key="${siteKey}" \n  async defer>\n</script>`,
    instructions: `1. Place the snippet before the closing </body> tag of your website.\n2. Mark your lead forms with data-leads365-form or class="leads365-form" (or pass data-form-selector on script tag).\n3. Leads365 automatically discovers all form fields, extracts human-readable labels, and supports text, email, phone, select, radio, and multi-checkboxes dynamically!`,
    medicalExample: `<!-- Medical365 Multi-Field Form Example -->\n<form data-leads365-form id="consultation-form">\n  <input type="text" name="first_name" placeholder="First Name" required />\n  <input type="text" name="last_name" placeholder="Last Name" required />\n  <input type="email" name="work_email" placeholder="Work Email" required />\n  <input type="tel" name="phone" placeholder="Phone Number" required />\n  <input type="text" name="organization_name" placeholder="Organization Name" />\n  \n  <label for="facility_type">Facility Type</label>\n  <select id="facility_type" name="facility_type">\n    <option value="Multi-Specialty Hospital">Multi-Specialty Hospital</option>\n    <option value="Diagnostic Center">Diagnostic Center</option>\n  </select>\n\n  <label for="bed_count">No. of Beds / Doctors</label>\n  <select id="bed_count" name="bed_count">\n    <option value="1-50 Beds">1-50 Beds</option>\n    <option value="51-200 Beds">51-200 Beds</option>\n  </select>\n\n  <label>Key Challenges</label>\n  <input type="checkbox" name="challenges" value="Staff Shortage" /> Staff Shortage\n  <input type="checkbox" name="challenges" value="High Wait Times" /> High Wait Times\n\n  <button type="submit">Submit Request</button>\n</form>`,
    simpleExample: `<!-- Simple Contact Form Example -->\n<form class="leads365-form">\n  <input type="text" name="name" placeholder="Your Name" required />\n  <input type="tel" name="phone" placeholder="Phone Number" required />\n  <textarea name="message" placeholder="How can we help you?"></textarea>\n  <button type="submit">Submit</button>\n</form>`,
  }

  // 1. WordPress
  const wordpress = {
    title: "WordPress Integration",
    description: "Connect standard WordPress forms, Elementor, Contact Form 7, WPForms, or custom PHP themes.",
    webhookUrl,
    siteKey,
    cf7WebhookInstructions: `1. In WordPress, install 'CF7 to Webhook' or 'Redirection for Contact Form 7'.\n2. Set Webhook URL to: ${webhookUrl}\n3. Set Request Header: X-API-Key = ${apiKey} (or X-Site-Key = ${siteKey})\n4. Map CF7 form tag names: your-name -> name, your-email -> email, your-phone -> phone, your-message -> message.`,
    elementorInstructions: `1. In Elementor Form settings, go to Actions After Submit -> Add 'Webhook'.\n2. Under Webhook settings, set Webhook URL: ${webhookUrl}\n3. In Advanced Settings, add Header: X-API-Key: ${apiKey} (or pass siteKey in form field).\n4. Map Field IDs to: name, email, phone, message.`,
    wpformsInstructions: `1. In WPForms Settings -> Webhooks -> Add New Webhook.\n2. Request URL: ${webhookUrl}\n3. Request Method: POST, Request Format: JSON.\n4. Headers: X-API-Key: ${apiKey}\n5. Map Form Fields to: name, email, phone, message.`,
    customPhpHook: `// Add to your WordPress child theme's functions.php
add_action('wpcf7_mail_sent', 'leads365_forward_cf7_lead');
function leads365_forward_cf7_lead($contact_form) {
    $submission = WPCF7_Submission::get_instance();
    if (!$submission) return;
    $posted_data = $submission->get_posted_data();

    $payload = array(
        'name'    => sanitize_text_field($posted_data['your-name'] ?? ''),
        'email'   => sanitize_email($posted_data['your-email'] ?? ''),
        'phone'   => sanitize_text_field($posted_data['your-phone'] ?? ''),
        'message' => sanitize_textarea_field($posted_data['your-message'] ?? ''),
        'source'  => 'WordPress'
    );

    wp_remote_post('${webhookUrl}', array(
        'method'      => 'POST',
        'timeout'     => 15,
        'headers'     => array(
            'Content-Type' => 'application/json',
            'X-API-Key'    => '${apiKey}'
        ),
        'body'        => wp_json_encode($payload)
    ));
}`,
    embedScript: `<script 
  src="${baseUrl}/api/integrations/snippet.js" 
  data-site-key="${siteKey}" 
  async defer>
</script>`
  }

  // 2. HTML / JavaScript
  const html = {
    title: "HTML / JavaScript Website Integration",
    description: "Embed directly on any static HTML or client-side website with built-in anti-spam honeypot and client-side protection.",
    webhookUrl,
    siteKey,
    htmlForm: `<!-- Leads-365 HTML Lead Capture Form -->
<form id="leads365-form">
  <!-- Anti-bot honeypot field (hidden from human visitors) -->
  <input type="text" name="_hp_trap" style="display:none !important;" tabindex="-1" autocomplete="off" />

  <div>
    <label for="name">Full Name *</label>
    <input type="text" id="name" name="name" placeholder="John Doe" required />
  </div>

  <div>
    <label for="email">Email Address</label>
    <input type="email" id="email" name="email" placeholder="john@example.com" />
  </div>

  <div>
    <label for="phone">Phone Number *</label>
    <input type="tel" id="phone" name="phone" placeholder="+1234567890" required />
  </div>

  <div>
    <label for="message">Message</label>
    <textarea id="message" name="message" placeholder="How can we help you?"></textarea>
  </div>

  <button type="submit" id="leads365-submit-btn">Submit Enquiry</button>
  <div id="leads365-status" style="margin-top: 10px; display: none;"></div>
</form>

<script>
document.getElementById('leads365-form').addEventListener('submit', async function(e) {
  e.preventDefault();
  const form = e.target;
  const btn = document.getElementById('leads365-submit-btn');
  const statusDiv = document.getElementById('leads365-status');

  btn.disabled = true;
  btn.textContent = 'Sending...';
  statusDiv.style.display = 'none';

  const formData = new FormData(form);
  const payload = {
    name: formData.get('name'),
    email: formData.get('email'),
    phone: formData.get('phone'),
    message: formData.get('message'),
    _hp_trap: formData.get('_hp_trap'),
    landingPage: window.location.href,
    source: 'Website'
  };

  try {
    const res = await fetch('${webhookUrl}', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Site-Key': '${siteKey}'
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (res.ok && data.success) {
      statusDiv.textContent = 'Thank you! Your enquiry has been received.';
      statusDiv.style.color = 'green';
      statusDiv.style.display = 'block';
      form.reset();
    } else {
      throw new Error(data.error || 'Failed to submit form');
    }
  } catch (err) {
    statusDiv.textContent = 'Error: ' + err.message;
    statusDiv.style.color = 'red';
    statusDiv.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Submit Enquiry';
  }
});
</script>`
  }

  // 3. PHP
  const php = {
    title: "PHP Website Integration",
    description: "Production-ready server-to-server PHP script with HMAC-SHA256 signature, timestamp expiration, and idempotency protection.",
    webhookUrl,
    apiKey,
    serverScript: `<?php
/**
 * Leads-365 CRM - PHP Server-Side Lead Ingestion
 */
$apiUrl    = '${webhookUrl}';
$apiKey    = '${apiKey}'; // Keep secure in environment / config file
$siteKey   = '${siteKey}';

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    // 1. Anti-bot honeypot check
    if (!empty($_POST['_hp_trap'])) {
        http_response_code(400);
        die(json_encode(['error' => 'Spam detected']));
    }

    // 2. Sanitize form inputs
    $payload = [
        'name'        => trim(filter_input(INPUT_POST, 'name', FILTER_SANITIZE_FULL_SPECIAL_CHARS)),
        'email'       => trim(filter_input(INPUT_POST, 'email', FILTER_SANITIZE_EMAIL)),
        'phone'       => trim(filter_input(INPUT_POST, 'phone', FILTER_SANITIZE_FULL_SPECIAL_CHARS)),
        'message'     => trim(filter_input(INPUT_POST, 'message', FILTER_SANITIZE_FULL_SPECIAL_CHARS)),
        'source'      => 'PHP Website',
        'landingPage' => $_SERVER['HTTP_REFERER'] ?? ''
    ];

    $jsonPayload    = json_encode($payload);
    $timestamp      = time() * 1000;
    $idempotencyKey = bin2hex(random_bytes(16));
    
    // HMAC-SHA256 Signature calculation
    $hmacSignature  = hash_hmac('sha256', $jsonPayload, $apiKey);

    $ch = curl_init($apiUrl);
    curl_setopt_array($ch, [
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => $jsonPayload,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 15,
        CURLOPT_HTTPHEADER     => [
            'Content-Type: application/json',
            'X-API-Key: ' . $apiKey,
            'X-Signature-256: ' . $hmacSignature,
            'X-Timestamp: ' . $timestamp,
            'X-Idempotency-Key: ' . $idempotencyKey
        ]
    ]);

    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlErr  = curl_error($ch);
    curl_close($ch);

    if ($curlErr) {
        error_log("Leads-365 CRM Connection Error: " . $curlErr);
        echo json_encode(['success' => false, 'error' => 'Network error connecting to CRM']);
    } else {
        http_response_code($httpCode);
        echo $response;
    }
    exit;
}`
  }

  // 4. React
  // 4. React
  const react = {
    title: "React / Vite Component Integration",
    description: "Reusable React component using public Site Key authentication, automated UTM capture, custom fields mapping, and anti-spam honeypot.",
    siteKey,
    webhookUrl,
    allowedOriginsGuidance: "Make sure your website origin (e.g. https://yourdomain.com) is added to Allowed Origins in this integration's settings. Browser requests from unauthorized origins will be rejected.",
    component: `import React, { useState, useEffect } from 'react';

export default function LeadCaptureForm() {
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    company: '',
    message: '',
    budget: '',
    product_interest: '',
    _hp_trap: ''
  });
  const [attribution, setAttribution] = useState({});
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState(null);

  // Capture UTM parameters and click IDs on mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tracking = {};
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'].forEach(k => {
      const v = params.get(k);
      if (v) tracking[k] = v.trim();
    });
    tracking.landingPage = window.location.href;
    if (document.referrer) tracking.referrer = document.referrer;
    setAttribution(tracking);
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccess(false);

    try {
      // Generate client idempotency key for safe retries
      const idempotencyKey = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : 'react_' + Date.now();

      const res = await fetch('${webhookUrl}', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Site-Key': '${siteKey}',
          'X-Idempotency-Key': idempotencyKey
        },
        body: JSON.stringify({
          ...formData,
          ...attribution,
          source: 'React Website',
          customFields: {
            budget: formData.budget,
            product_interest: formData.product_interest
          }
        })
      });

      const result = await res.json();
      if (!res.ok || !result.success) {
        throw new Error(result.error || 'Failed to submit enquiry');
      }

      setSuccess(true);
      setFormData({ name: '', email: '', phone: '', company: '', message: '', budget: '', product_interest: '', _hp_trap: '' });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-md mx-auto p-6 bg-white shadow rounded-xl border border-gray-100">
      {/* Honeypot field */}
      <input
        type="text"
        name="_hp_trap"
        value={formData._hp_trap}
        onChange={(e) => setFormData({ ...formData, _hp_trap: e.target.value })}
        style={{ display: 'none' }}
        tabIndex={-1}
      />

      <div>
        <label className="block text-xs font-semibold text-gray-700">Full Name *</label>
        <input
          type="text"
          required
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          className="mt-1 block w-full border border-gray-300 rounded-lg p-2 text-sm"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-xs font-semibold text-gray-700">Phone *</label>
          <input
            type="tel"
            required
            value={formData.phone}
            onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
            className="mt-1 block w-full border border-gray-300 rounded-lg p-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-700">Email</label>
          <input
            type="email"
            value={formData.email}
            onChange={(e) => setFormData({ ...formData, email: e.target.value })}
            className="mt-1 block w-full border border-gray-300 rounded-lg p-2 text-sm"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-semibold text-gray-700">Product / Service</label>
        <input
          type="text"
          placeholder="e.g. Enterprise CRM"
          value={formData.product_interest}
          onChange={(e) => setFormData({ ...formData, product_interest: e.target.value })}
          className="mt-1 block w-full border border-gray-300 rounded-lg p-2 text-sm"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-gray-700">Estimated Budget</label>
        <input
          type="number"
          placeholder="e.g. 50000"
          value={formData.budget}
          onChange={(e) => setFormData({ ...formData, budget: e.target.value })}
          className="mt-1 block w-full border border-gray-300 rounded-lg p-2 text-sm"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-gray-700">Message</label>
        <textarea
          rows={3}
          value={formData.message}
          onChange={(e) => setFormData({ ...formData, message: e.target.value })}
          className="mt-1 block w-full border border-gray-300 rounded-lg p-2 text-sm"
        />
      </div>

      {error && <div className="p-3 text-xs text-red-700 bg-red-50 rounded-lg border border-red-200">{error}</div>}
      {success && <div className="p-3 text-xs text-green-800 bg-green-50 rounded-lg border border-green-200">Enquiry sent successfully!</div>}

      <button
        type="submit"
        disabled={loading}
        className="w-full bg-indigo-600 text-white font-semibold py-2.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 text-sm transition"
      >
        {loading ? 'Submitting...' : 'Submit Enquiry'}
      </button>
    </form>
  );
}`
  }

  // 5. Next.js
  const nextjs = {
    title: "Next.js App Router Integration",
    description: "Next.js Route Handler storing private API keys securely in backend environment variables, with server-side HMAC-SHA256 signature verification and client form.",
    webhookUrl,
    apiKey,
    envExample: `# .env.local (Never prefix private keys with NEXT_PUBLIC_)
LEADS365_WEBHOOK_URL="${webhookUrl}"
LEADS365_API_KEY="${apiKey}"`,
    routeHandler: `// app/api/contact/route.js (Next.js App Router Server Handler)
import { NextResponse } from 'next/server';
import crypto from 'crypto';

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));

    // 1. Anti-bot honeypot check
    if (body._hp_trap) {
      return NextResponse.json({ error: 'Spam detected' }, { status: 400 });
    }

    // 2. Validate mandatory attributes
    if (!body.name || !body.phone) {
      return NextResponse.json({ error: 'Name and phone are required' }, { status: 400 });
    }

    const webhookUrl = process.env.LEADS365_WEBHOOK_URL;
    const apiKey = process.env.LEADS365_API_KEY;

    if (!webhookUrl || !apiKey) {
      return NextResponse.json({ error: 'Server misconfiguration' }, { status: 503 });
    }

    const payload = {
      name: body.name,
      email: body.email || undefined,
      phone: body.phone,
      company: body.company || undefined,
      message: body.message || undefined,
      source: 'Next.js Website',
      customFields: body.customFields || {},
      ...body.customFields,
      utm_source: body.utm_source,
      utm_medium: body.utm_medium,
      utm_campaign: body.utm_campaign,
      landingPage: body.landingPage,
      referrer: body.referrer
    };

    const jsonPayload = JSON.stringify(payload);
    const timestamp = Date.now().toString();
    const idempotencyKey = 'nextjs_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');

    // 3. Cryptographic HMAC-SHA256 signature calculation
    const signature = crypto
      .createHmac('sha256', apiKey)
      .update(jsonPayload)
      .digest('hex');

    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        'X-Signature-256': signature,
        'X-Timestamp': timestamp,
        'X-Idempotency-Key': idempotencyKey
      },
      body: jsonPayload
    });

    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (error) {
    return NextResponse.json({ error: 'Server communication error' }, { status: 500 });
  }
}`,
    clientComponent: `// app/components/ContactForm.jsx (Client Form)
'use client';

import { useState, useEffect } from 'react';

export default function ContactForm() {
  const [formData, setFormData] = useState({ name: '', email: '', phone: '', company: '', message: '', budget: '', product_interest: '', _hp_trap: '' });
  const [attribution, setAttribution] = useState({});
  const [status, setStatus] = useState({ loading: false, msg: '', error: false });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tracking = {};
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach(k => {
      const v = params.get(k);
      if (v) tracking[k] = v;
    });
    tracking.landingPage = window.location.href;
    setAttribution(tracking);
  }, []);

  const onSubmit = async (e) => {
    e.preventDefault();
    setStatus({ loading: true, msg: '', error: false });

    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          ...attribution,
          customFields: {
            budget: formData.budget,
            product_interest: formData.product_interest
          }
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to submit enquiry');
      setStatus({ loading: false, msg: 'Thank you! We will get in touch shortly.', error: false });
      setFormData({ name: '', email: '', phone: '', company: '', message: '', budget: '', product_interest: '', _hp_trap: '' });
    } catch (err) {
      setStatus({ loading: false, msg: err.message, error: true });
    }
  };

  return (
    <form onSubmit={onSubmit} className="space-y-3 max-w-md mx-auto p-6 bg-white rounded-xl shadow border">
      <input
        type="text"
        name="_hp_trap"
        value={formData._hp_trap}
        onChange={(e) => setFormData({ ...formData, _hp_trap: e.target.value })}
        style={{ display: 'none' }}
        tabIndex={-1}
      />
      <div>
        <label className="block text-xs font-semibold">Name *</label>
        <input required value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} className="w-full border p-2 rounded text-sm mt-1" />
      </div>
      <div>
        <label className="block text-xs font-semibold">Phone *</label>
        <input required type="tel" value={formData.phone} onChange={(e) => setFormData({ ...formData, phone: e.target.value })} className="w-full border p-2 rounded text-sm mt-1" />
      </div>
      <div>
        <label className="block text-xs font-semibold">Email</label>
        <input type="email" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} className="w-full border p-2 rounded text-sm mt-1" />
      </div>
      <div>
        <label className="block text-xs font-semibold">Product</label>
        <input value={formData.product_interest} onChange={(e) => setFormData({ ...formData, product_interest: e.target.value })} className="w-full border p-2 rounded text-sm mt-1" />
      </div>
      <div>
        <label className="block text-xs font-semibold">Budget</label>
        <input type="number" value={formData.budget} onChange={(e) => setFormData({ ...formData, budget: e.target.value })} className="w-full border p-2 rounded text-sm mt-1" />
      </div>
      <div>
        <label className="block text-xs font-semibold">Message</label>
        <textarea rows={3} value={formData.message} onChange={(e) => setFormData({ ...formData, message: e.target.value })} className="w-full border p-2 rounded text-sm mt-1" />
      </div>
      {status.msg && <div className={\`p-3 text-xs rounded \${status.error ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}\`}>{status.msg}</div>}
      <button type="submit" disabled={status.loading} className="w-full bg-indigo-600 text-white font-semibold py-2 rounded text-sm hover:bg-indigo-700 disabled:opacity-50">
        {status.loading ? 'Submitting...' : 'Send Enquiry'}
      </button>
    </form>
  );
}`
  }

  // 6. Custom Webhook
  const webhook = {
    title: "Custom Third-Party Webhook",
    description: "Connect external platforms, custom backend scripts, or automation tools using standard HTTP POST.",
    webhookUrl,
    apiKey,
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
      "X-Signature-256": "Optional HMAC-SHA256 of raw body using your API key",
      "X-Timestamp": "Optional Epoch milliseconds timestamp",
      "X-Idempotency-Key": "Optional unique submission ID for retry safety"
    },
    curlExample: `curl -X POST "${webhookUrl}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${apiKey}" \\
  -d '{
    "name": "Alex Mercer",
    "email": "alex@example.com",
    "phone": "+1-555-0199",
    "message": "Interested in enterprise plan",
    "source": "Custom Webhook",
    "formId": "enterprise_contact"
  }'`
  }

  return {
    universal,
    wordpress,
    html,
    php,
    react,
    nextjs,
    webhook,
  }
}

/**
 * GET /api/integrations/:id/snippets
 * Authenticated: Retrieve tailored code snippets for all platforms
 */
const getIntegrationSnippets = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const integration = await Integration.findOne({ _id: req.params.id, tenantId })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Integration not found" })
    }

    if (integration.type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed centrally by the Super Administrator.",
      })
    }

    const baseUrl = getBaseUrl(req)
    const snippets = generatePlatformSnippets({
      integration,
      baseUrl,
      rawApiKey: null,
    })

    return res.status(200).json({
      success: true,
      data: {
        integration: {
          id: integration._id,
          name: integration.name,
          type: integration.type,
          siteKey: integration.siteKey,
          apiKeyMasked: integration.apiKeyMasked,
          status: integration.status,
          settings: integration.settings,
        },
        snippets,
      },
    })
  } catch (error) {
    console.error("Error generating snippets:", error)
    return res.status(500).json({ success: false, error: "Failed to generate integration snippets" })
  }
}

/**
 * POST /api/integrations/:id/test
 * Authenticated (requireAccountAdmin): Send test lead for a specific integration
 */
const testIntegrationById = async (req, res) => {
  try {
    const tenantId = req.user.tenantId
    const integration = await Integration.findOne({ _id: req.params.id, tenantId })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Integration not found" })
    }

    if (integration.type === "whatsapp" && !req.user?.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "WhatsApp Cloud API integration must be managed centrally by the Super Administrator.",
      })
    }

    const createRealLead = req.body?.createRealLead === true || req.body?.isTest === false
    const isTest = !createRealLead

    const incoming = req.body?.payload || {}
    const testPayload = {
      name: incoming.name || (createRealLead ? `Lead via ${integration.name}` : `Test Lead (${integration.name})`),
      email: incoming.email || `lead-${Date.now()}@example.com`,
      phone: incoming.phone || "+919876543210",
      message: incoming.message || (createRealLead ? `Real lead submitted via ${integration.name}` : `Testing website lead ingestion pipeline for ${integration.name}`),
      source:
        incoming.source ||
        integration.settings?.leadSource ||
        (["website", "html", "wordpress", "php", "react", "nextjs", "wix"].includes(integration.type)
          ? "Website"
          : integration.name),
      ...incoming,
    }
    testPayload.isTest = isTest

    let event = null
    if (createRealLead) {
      event = await IntegrationEvent.create({
        tenantId,
        integrationId: integration._id,
        integrationType: integration.type,
        source: testPayload.source,
        headers: req.headers,
        rawPayload: testPayload,
        status: "received",
        ipAddress: req.ip || "127.0.0.1",
      })
    }

    const result = await integrationService.processIntakePayload({
      event,
      integration,
      legacyConfig: null,
      tenantId,
      body: testPayload,
      headers: req.headers,
      query: { isTest: isTest ? "true" : "false" },
      ip: req.ip || "127.0.0.1",
      rawApiKey: null,
      idempotencyKey: "test_" + Date.now(),
    })

    return res.status(200).json({
      success: true,
      message: createRealLead
        ? "Real lead created successfully in CRM! You can view it in the Leads table."
        : "Test lead verified successfully",
      isTest,
      createdRealLead: createRealLead,
      data: result,
    })
  } catch (error) {
    console.error("Error testing integration:", error)
    return res.status(500).json({ success: false, error: error.message || "Failed to test integration" })
  }
}


module.exports = {
  getWebsiteConfig,
  updateWebsiteConfig,
  rotateApiKey,
  rotateSiteKey,
  serveWebsiteSnippet,
  sendTestLead,
  receiveWebsiteLead,
  listIntegrations,
  createIntegration,
  getIntegrationById,
  updateIntegration,
  rotateIntegrationKey,
  deleteIntegration,
  listSources,
  upsertSource,
  listEvents,
  replayIntegrationEvent,
  syncLegacyIntegrations,
  generatePlatformSnippets,
  getIntegrationSnippets,
  testIntegrationById,
}

