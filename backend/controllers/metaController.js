const crypto = require("crypto")
const mongoose = require("mongoose")
const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const Lead = require("../models/Lead")
const User = require("../models/User")
const Account = require("../models/Account")
const queue = require("../services/queueService")
const audit = require("../services/auditService")
const metaService = require("../services/metaService")
const { generateApiKey, hashApiKey, maskSecret } = require("../utils/cryptoUtils")

/**
 * Leads-365 CRM - Meta Lead Ads Controller (Phase 12)
 *
 * Handles:
 * - GET  /api/integrations/webhooks/meta (Handshake verification)
 * - POST /api/integrations/webhooks/meta (Signature verification & fast queueing)
 * - GET  /api/integrations/meta/status (Sanitized status & webhook setup info)
 * - POST /api/integrations/meta/connect (Validate token/permissions, fetch forms, subscribe Page & store encrypted token)
 * - GET  /api/integrations/meta/:id/forms (Fetch & sync live Meta Lead Gen forms)
 * - GET  /api/integrations/meta/auth-url (OAuth Connect flow URL)
 * - POST /api/integrations/meta/:id/backfill (Trigger historical backfill/reconciliation)
 */

const getWebhookBaseUrl = (req) => {
  const envUrl = (process.env.BACKEND_URL || "").trim().replace(/\/+$/, "")
  if (envUrl) return envUrl
  const protocol = req.headers?.["x-forwarded-proto"] || req.protocol || "https"
  const host = req.headers?.["x-forwarded-host"] || (typeof req.get === "function" ? req.get("host") : null) || "localhost:5000"
  return `${protocol}://${host}`
}

/**
 * GET /api/integrations/webhooks/meta
 * Answers Meta's verification handshake challenge
 */
const handleMetaWebhookHandshake = async (req, res) => {
  let result = metaService.verifyWebhookHandshake(req.query)

  if (!result.isValid && req.query?.["hub.verify_token"]) {
    try {
      const metaIntegrations = await Integration.find({
        type: "meta",
        status: { $in: ["active", "error"] },
      }).setOptions({ skipTenantFilter: true })

      for (const integ of metaIntegrations) {
        try {
          const creds = integ.getDecryptedCredentials()
          if (creds?.verifyToken) {
            const candidate = metaService.verifyWebhookHandshake(req.query, creds.verifyToken)
            if (candidate.isValid) {
              result = candidate
              break
            }
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  if (result.isValid) {
    return res.status(200).type("text/plain").send(String(result.challenge))
  }
  return res.status(403).json({
    success: false,
    error: "Forbidden: Invalid verify token or handshake mode",
  })
}

/**
 * POST /api/integrations/webhooks/meta
 * Ingests incoming leadgen notifications from Meta
 */
const handleMetaWebhookNotification = async (req, res) => {
  const body = req.body || {}
  const signature = req.headers["x-hub-signature-256"]

  // Validate top-level object
  if (body.object !== "page" || !Array.isArray(body.entry) || body.entry.length === 0) {
    return res.status(400).json({
      success: false,
      error: "Invalid Meta webhook payload format. Expected object: 'page' with entries",
    })
  }

  // 1. Locate relevant pageId from first entry
  const firstEntry = body.entry[0]
  const pageId = firstEntry?.id !== undefined && firstEntry?.id !== null ? String(firstEntry.id).trim() : ""

  // 2. Identify tenant & integration from Page ID
  // Query Integration collection for active/error Meta connector with this pageId
  const allMetaIntegrations = await Integration.find({
    type: "meta",
    status: { $in: ["active", "error"] },
  }).setOptions({ skipTenantFilter: true })

  let targetIntegration = null
  let decryptedCreds = null

  for (const integration of allMetaIntegrations) {
    try {
      const creds = integration.getDecryptedCredentials()
      const candidatePageId = String(creds?.pageId || integration.settings?.pageId || "").trim()
      if (candidatePageId && candidatePageId === pageId) {
        targetIntegration = integration
        decryptedCreds = creds
        break
      }
    } catch (_) {}
  }

  // Fallback to app-level secret if per-integration secret not matched
  const appSecret =
    decryptedCreds?.appSecret ||
    process.env.META_APP_SECRET ||
    ""

  // 3. Fail closed unless Meta App Secret is configured AND X-Hub-Signature-256 validates cryptographically
  if (!appSecret) {
    return res.status(403).json({
      success: false,
      error: "Forbidden: Meta App Secret is not configured in CRM; webhook signature cannot be verified",
    })
  }

  const rawBody = req.rawBody || JSON.stringify(body)
  const isAuthentic = metaService.verifyWebhookSignature(rawBody, signature, appSecret)
  if (!isAuthentic) {
    return res.status(403).json({
      success: false,
      error: "Forbidden: Invalid or missing X-Hub-Signature-256",
    })
  }

  if (!targetIntegration) {
    // Page is not connected to any active tenant CRM account
    return res.status(404).json({
      success: false,
      error: `No active CRM integration found for Facebook Page ID: ${pageId}`,
    })
  }

  const tenantId = targetIntegration.tenantId

  // Verify tenant account is active
  const account = await Account.findOne({ accountId: tenantId }).lean()
  if (account && account.status === "suspended") {
    return res.status(403).json({
      success: false,
      error: "Integration disabled: Account is suspended",
    })
  }

  // 4. Process entries and queue lead intake
  let queuedCount = 0

  for (const entry of body.entry) {
    const entryPageId = entry?.id !== undefined && entry?.id !== null ? String(entry.id).trim() : pageId
    if (entryPageId !== pageId) {
      metaService.logMetaEvent("warn", "webhook_mismatched_entry_skipped", {
        tenantId,
        pageId: entryPageId,
        reason: "Entry page ID differs from verified primary entry page ID",
      })
      continue
    }

    const changes = Array.isArray(entry.changes) ? entry.changes : []
    for (const change of changes) {
      if (change?.field === "leadgen") {
        const val = change.value || {}
        const leadgenId = val.leadgen_id !== undefined && val.leadgen_id !== null ? String(val.leadgen_id).trim() : ""
        const formId = val.form_id !== undefined && val.form_id !== null ? String(val.form_id).trim() : ""
        const adId = val.ad_id !== undefined && val.ad_id !== null ? String(val.ad_id).trim() : ""
        const createdTime = val.created_time

        if (!leadgenId) continue

        const idempotencyKey = `meta_lead_${leadgenId}`

        // Check idempotency on Meta lead ID (existing Lead or active/processed IntegrationEvent)
        const existingLead = await Lead.findOne({
          tenantId,
          deletedAt: null,
          $or: [
            { "metadata.metaLeadId": leadgenId },
            { "metadata.metaLeadIds": leadgenId },
          ],
        })
          .setOptions({ skipTenantFilter: true })
          .lean()

        if (existingLead) {
          continue
        }

        const existingEvent = await IntegrationEvent.findOne({
          tenantId,
          idempotencyKey,
          status: { $in: ["queued", "processing", "processed", "succeeded"] },
        })
          .setOptions({ skipTenantFilter: true })
          .lean()

        if (existingEvent) {
          continue
        }

        // Record append-only IntegrationEvent in 'queued' state
        const event = await IntegrationEvent.create({
          tenantId,
          integrationId: targetIntegration._id,
          workspaceId: targetIntegration.workspaceId || null,
          integrationType: "meta",
          idempotencyKey,
          headers: req.headers,
          rawPayload: change,
          source: "Facebook",
          status: "queued",
          httpStatus: 202,
        })

        // Enqueue background processing job
        const jobResult = await queue.addJob({
          name: "meta.lead_process",
          tenantId,
          workspaceId: targetIntegration.workspaceId || null,
          idempotencyKey,
          payload: {
            eventId: event._id.toString(),
            tenantId,
            integrationId: targetIntegration._id.toString(),
            workspaceId: targetIntegration.workspaceId ? targetIntegration.workspaceId.toString() : null,
            leadgenId,
            formId,
            pageId: entryPageId,
            adId,
            createdTime,
          },
        })

        if (!jobResult?.duplicate) {
          queuedCount++
          metaService.logMetaEvent("info", "webhook_lead_queued", {
            tenantId,
            integrationId: targetIntegration._id.toString(),
            pageId: entryPageId,
            formId,
            leadgenId,
            eventId: event._id.toString(),
          })
        }
      }
    }
  }

  if (queuedCount > 0 && process.env.NODE_ENV !== "test" && process.env.DISABLE_EMBEDDED_WORKER !== "true") {
    try {
      const worker = require("../worker")
      if (typeof worker.wakeWorker === "function") {
        worker.wakeWorker()
      }
    } catch (_) {}
  }

  // Fast 200 OK return required by Meta within seconds
  return res.status(200).json({
    success: true,
    message: "Meta webhook notifications accepted and queued",
    queuedCount,
  })
}

/**
 * GET /api/integrations/meta/status
 * Authenticated: Returns sanitized non-secret Meta Lead Ads configuration & webhook details
 */
const getMetaStatus = async (req, res) => {
  try {
    const tenantId = req.tenantId || req.user?.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Tenant context missing" })
    }

    const webhookUrl = `${getWebhookBaseUrl(req)}/api/integrations/webhooks/meta`
    const defaultVerifyToken = process.env.META_VERIFY_TOKEN || metaService.DEFAULT_VERIFY_TOKEN

    const integration = await Integration.findOne({
      tenantId,
      type: "meta",
    }).setOptions({ skipTenantFilter: true })

    if (!integration) {
      return res.status(200).json({
        success: true,
        configured: false,
        status: "disconnected",
        subscribed: false,
        reconnectNeeded: false,
        reconnectReason: "",
        webhookUrl,
        verifyToken: defaultVerifyToken,
        hasPageAccessToken: false,
        pageAccessTokenMasked: "",
        hasAppSecret: Boolean(process.env.META_APP_SECRET),
        integration: null,
      })
    }

    let creds = null
    try {
      creds = integration.getDecryptedCredentials()
    } catch (_) {
      creds = null
    }

    const settingsObj = integration.settings?.toObject?.() || integration.settings || {}
    const pageId = String(settingsObj.pageId || creds?.pageId || "").trim()
    const pageName = settingsObj.pageName || creds?.pageName || integration.name || (pageId ? `Page ${pageId}` : "Meta Facebook Page")
    const subscribed = Boolean(settingsObj.subscribed ?? creds?.subscribed ?? false)
    const reconnectNeeded = Boolean(settingsObj.reconnectNeeded ?? creds?.reconnectNeeded ?? (integration.status === "error"))
    const reconnectReason = settingsObj.reconnectReason || creds?.reconnectReason || settingsObj.lastSubscriptionError || ""
    const forms = metaService.sanitizeMetaFormIds(settingsObj.forms || [])
    const formDetails = Array.isArray(settingsObj.formDetails)
      ? settingsObj.formDetails.filter((f) => f && !metaService.isPlaceholderOrInvalidFormId(f.id))
      : []

    const safeIntegration = integration.toJSON ? integration.toJSON() : { ...integration }
    safeIntegration.settings = {
      ...settingsObj,
      pageId,
      pageName,
      forms,
      formDetails,
      subscribed,
      reconnectNeeded,
      reconnectReason,
    }

    return res.status(200).json({
      success: true,
      configured: true,
      status: integration.status,
      subscribed,
      reconnectNeeded,
      reconnectReason,
      webhookUrl,
      verifyToken: creds?.verifyToken || defaultVerifyToken,
      hasPageAccessToken: Boolean(creds?.pageAccessToken),
      pageAccessTokenMasked: creds?.pageAccessToken ? maskSecret(creds.pageAccessToken) : "",
      hasAppSecret: Boolean(creds?.appSecret || process.env.META_APP_SECRET),
      integration: safeIntegration,
    })
  } catch (err) {
    metaService.logMetaEvent("error", "status_fetch_failed", {
      tenantId: req.tenantId || req.user?.tenantId,
      error: err.message,
    })
    return res.status(500).json({
      success: false,
      error: "Failed to retrieve Meta Lead Ads status",
    })
  }
}

/**
 * POST /api/integrations/meta/connect
 * Authenticated (requireAccountAdmin): Validate Page token/permissions, fetch actual forms,
 * subscribe Page to leadgen, and store encrypted credentials.
 */
const connectMetaIntegration = async (req, res) => {
  const tenantId = req.tenantId || req.user?.tenantId
  try {
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Tenant context missing" })
    }

    const {
      name = "Meta Lead Ads",
      pageId,
      pageName,
      pageAccessToken,
      appSecret,
      verifyToken,
      forms = [],
      duplicateHandling = "update",
      assignedStaffId = "unassigned",
      customFetch = null,
    } = req.body || {}

    const cleanPageId = pageId !== undefined && pageId !== null ? String(pageId).trim() : ""
    const cleanPageToken = typeof pageAccessToken === "string" ? pageAccessToken.trim() : ""
    const cleanPageName = typeof pageName === "string" ? pageName.trim() : ""
    const cleanAppSecret = typeof appSecret === "string" ? appSecret.trim() : ""
    const cleanVerifyToken = typeof verifyToken === "string" ? verifyToken.trim() : ""

    if (!cleanPageId || !cleanPageToken) {
      return res.status(400).json({
        success: false,
        subscribed: false,
        error: "Missing required fields: pageId and pageAccessToken are required to connect Meta Lead Ads",
      })
    }

    // Reject explicit placeholder form IDs if supplied by caller
    const explicitSuppliedForms = Array.isArray(forms) ? forms : []
    if (explicitSuppliedForms.length > 0) {
      for (const rawForm of explicitSuppliedForms) {
        const rawId = rawForm && typeof rawForm === "object" ? rawForm.id || rawForm.formId : rawForm
        metaService.validateMetaFormId(rawId)
      }
    }

    // Load any existing Meta integration for this tenant to preserve existing secrets when omitted
    let integration = await Integration.findOne({
      tenantId,
      type: "meta",
    }).setOptions({ skipTenantFilter: true })

    let existingCreds = null
    if (integration) {
      try {
        existingCreds = integration.getDecryptedCredentials()
      } catch (_) {
        existingCreds = null
      }
    }

    const effectiveAppSecret = cleanAppSecret || existingCreds?.appSecret || process.env.META_APP_SECRET || ""
    const effectiveVerifyToken =
      cleanVerifyToken || existingCreds?.verifyToken || process.env.META_VERIFY_TOKEN || metaService.DEFAULT_VERIFY_TOKEN

    const runtimeFetch = process.env.NODE_ENV === "test" ? customFetch : null

    // 1. Validate Page Access Token & permissions before attempting subscription
    let tokenValidation = null
    let formsResult = { forms: [], formIds: [], hasDataArray: false }
    try {
      tokenValidation = await metaService.validatePageAccessToken(
        cleanPageId,
        cleanPageToken,
        { appSecret: effectiveAppSecret },
        runtimeFetch
      )

      // 2. Fetch actual Lead Gen forms using Page ID & Page Access Token
      formsResult = await metaService.fetchPageLeadForms(cleanPageId, cleanPageToken, {}, runtimeFetch)

      // 3. Subscribe Page to leadgen webhook events via Graph API
      await metaService.subscribePageToLeadgen(cleanPageId, cleanPageToken, runtimeFetch)
    } catch (graphErr) {
      const safeErrMsg = metaService.redactMetaSecrets(graphErr.message || "Meta Graph API connection failed")

      metaService.logMetaEvent("error", "connect_failed", {
        tenantId,
        integrationId: integration?._id?.toString(),
        pageId: cleanPageId,
        metaCode: graphErr.metaCode,
        httpStatus: graphErr.statusCode || graphErr.status,
        missingPermissions: graphErr.missingPermissions,
        error: safeErrMsg,
      })

      // Mark existing integration accurately as error/unsubscribed without wiping valid secrets
      if (integration) {
        const prevSettings = integration.settings?.toObject?.() || integration.settings || {}
        integration.status = "error"
        integration.settings = {
          ...prevSettings,
          pageId: cleanPageId,
          subscribed: false,
          lastSubscriptionError: safeErrMsg,
          reconnectNeeded: true,
          reconnectReason: safeErrMsg,
        }
        if (existingCreds) {
          existingCreds.subscribed = false
          existingCreds.reconnectNeeded = true
          existingCreds.reconnectReason = safeErrMsg
          integration.setCredentials(existingCreds)
        }
        await integration.save()
      }

      const statusCode = graphErr.statusCode || graphErr.status || 400
      return res.status(statusCode).json({
        success: false,
        subscribed: false,
        error: safeErrMsg,
        code: graphErr.code || "META_CONNECTION_FAILED",
        metaCode: graphErr.metaCode || null,
        missingPermissions: graphErr.missingPermissions || [],
      })
    }

    // Resolve staff assignment display name
    let resolvedStaffId = assignedStaffId || "unassigned"
    let resolvedStaffName = "Unassigned"
    if (resolvedStaffId !== "unassigned") {
      const staffUser = mongoose.Types.ObjectId.isValid(resolvedStaffId)
        ? await User.findOne({ _id: resolvedStaffId, tenantId, status: "active" }).lean()
        : null
      if (staffUser) {
        resolvedStaffName = staffUser.name
      } else {
        resolvedStaffId = "unassigned"
        resolvedStaffName = "Unassigned"
      }
    }

    const resolvedPageName = cleanPageName || tokenValidation?.pageName || `Page ${cleanPageId}`
    const sanitizedSuppliedForms = metaService.sanitizeMetaFormIds(explicitSuppliedForms)
    const resolvedFormIds = formsResult.hasDataArray
      ? Array.from(new Set([...formsResult.formIds, ...sanitizedSuppliedForms]))
      : sanitizedSuppliedForms

    const rawApiKey = generateApiKey()
    const apiKeyHash = hashApiKey(rawApiKey)
    const apiKeyMasked = maskSecret(rawApiKey)

    const nextSettings = {
      ...(integration?.settings?.toObject?.() || integration?.settings || {}),
      duplicateHandling,
      pageId: cleanPageId,
      pageName: resolvedPageName,
      forms: resolvedFormIds,
      formDetails: formsResult.forms,
      subscribed: true,
      subscribedAt: new Date(),
      lastSubscriptionError: "",
      reconnectNeeded: false,
      reconnectReason: "",
    }

    if (!integration) {
      integration = new Integration({
        tenantId,
        name: String(name || "Meta Lead Ads").trim(),
        type: "meta",
        status: "active",
        apiKeyHash,
        apiKeyMasked,
        assignedStaffId: resolvedStaffId,
        assignedStaffName: resolvedStaffName,
        settings: nextSettings,
      })
    } else {
      integration.name = String(name || integration.name || "Meta Lead Ads").trim()
      integration.status = "active"
      integration.assignedStaffId = resolvedStaffId
      integration.assignedStaffName = resolvedStaffName
      integration.settings = nextSettings
    }

    // Encrypt Page Access Token and Secrets
    integration.setCredentials({
      pageId: cleanPageId,
      pageName: resolvedPageName,
      pageAccessToken: cleanPageToken,
      appSecret: effectiveAppSecret,
      verifyToken: effectiveVerifyToken,
      subscribed: true,
      reconnectNeeded: false,
      reconnectReason: "",
      connectedAt: existingCreds?.connectedAt || new Date(),
    })

    await integration.save()

    await audit.log({
      tenantId,
      actor: req.user,
      action: "integration.meta_connected",
      entity: "integration",
      entityId: integration._id,
      summary: `Connected Facebook Page ${resolvedPageName} (${cleanPageId}) for Meta Lead Ads`,
      details: { pageId: cleanPageId, pageName: resolvedPageName, subscribed: true, formsCount: resolvedFormIds.length },
      req,
    })

    metaService.logMetaEvent("info", "connect_succeeded", {
      tenantId,
      integrationId: integration._id.toString(),
      pageId: cleanPageId,
      subscribed: true,
      formsCount: resolvedFormIds.length,
    })

    return res.status(200).json({
      success: true,
      message: "Meta Lead Ads connected and subscribed successfully",
      subscribed: true,
      formsCount: resolvedFormIds.length,
      forms: formsResult.forms,
      data: integration,
    })
  } catch (err) {
    const safeErrMsg = metaService.redactMetaSecrets(err.message || "Failed to connect Meta integration")
    metaService.logMetaEvent("error", "connect_unexpected_error", {
      tenantId,
      error: safeErrMsg,
    })
    return res.status(err.statusCode || 500).json({
      success: false,
      subscribed: false,
      error: safeErrMsg,
    })
  }
}

/**
 * GET /api/integrations/meta/:id/forms
 * Authenticated: Fetches actual Lead Gen forms from Meta Graph API and updates integration settings
 */
const getMetaForms = async (req, res) => {
  const tenantId = req.tenantId || req.user?.tenantId
  try {
    const integrationId = req.params.id
    const integration = await Integration.findOne({ _id: integrationId, tenantId, type: "meta" })
    if (!integration) {
      return res.status(404).json({ success: false, error: "Meta integration not found" })
    }

    const creds = integration.getDecryptedCredentials()
    const pageId = String(creds?.pageId || integration.settings?.pageId || "").trim()
    if (!pageId || !creds?.pageAccessToken) {
      return res.status(400).json({
        success: false,
        reconnectNeeded: true,
        error: "Meta integration is missing Page ID or Page Access Token",
      })
    }

    const runtimeFetch = process.env.NODE_ENV === "test" ? req.customFetch || null : null
    const formsResult = await metaService.fetchPageLeadForms(pageId, creds.pageAccessToken, {}, runtimeFetch)

    const currentSettings = integration.settings?.toObject?.() || integration.settings || {}
    integration.settings = {
      ...currentSettings,
      pageId,
      forms: formsResult.formIds,
      formDetails: formsResult.forms,
    }
    await integration.save()

    return res.status(200).json({
      success: true,
      count: formsResult.formIds.length,
      formIds: formsResult.formIds,
      forms: formsResult.forms,
    })
  } catch (err) {
    const safeErrMsg = metaService.redactMetaSecrets(err.message || "Failed to fetch Meta lead forms")
    const reconnectNeeded = [190, 210, 200, 10].includes(err.metaCode)
    return res.status(err.statusCode || err.status || 502).json({
      success: false,
      reconnectNeeded,
      metaCode: err.metaCode || null,
      error: safeErrMsg,
    })
  }
}

/**
 * GET /api/integrations/meta/auth-url
 * Returns Facebook Login authorization URL for starting OAuth flow
 */
const getMetaAuthUrl = async (req, res) => {
  const appId = process.env.META_APP_ID
  const redirectUri = process.env.META_REDIRECT_URI || `${req.protocol}://${req.get("host")}/api/integrations/meta/callback`
  const tenantId = req.tenantId || req.user?.tenantId

  if (!appId) {
    return res.status(200).json({
      success: false,
      configured: false,
      message: "Meta App ID (META_APP_ID) is not configured in environment.",
      setupInstructions: {
        step1: "Create a Meta App in Meta for Developers (https://developers.facebook.com).",
        step2: "Add 'Facebook Login' and 'Webhooks' products.",
        step3: "Request permissions: leads_retrieval, pages_manage_ads, pages_manage_metadata, pages_show_list, pages_read_engagement, ads_management.",
        step4: "Set META_APP_ID and META_APP_SECRET in backend .env.",
      },
    })
  }

  // Create CSRF state token tied to tenant
  const state = crypto.randomBytes(16).toString("hex") + `:${tenantId}`
  const scope = "leads_retrieval,pages_manage_ads,pages_manage_metadata,pages_show_list,pages_read_engagement,ads_management"
  const authUrl = `https://www.facebook.com/v21.0/dialog/oauth?client_id=${appId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&scope=${scope}`

  return res.status(200).json({
    success: true,
    configured: true,
    authUrl,
  })
}

/**
 * POST /api/integrations/meta/:id/backfill
 * Authenticated: Trigger reconciliation or historical backfill of form leads
 */
const triggerMetaBackfill = async (req, res) => {
  const tenantId = req.tenantId || req.user?.tenantId
  try {
    const integrationId = req.params.id
    const { days = 7, formIds, customFetch = null } = req.body || {}

    const integration = await Integration.findOne({ _id: integrationId, tenantId })
    if (!integration || integration.type !== "meta") {
      return res.status(404).json({ success: false, error: "Meta integration not found" })
    }

    const parsedDays = Math.min(90, Math.max(1, Number(days) || 7))
    const since = new Date(Date.now() - parsedDays * 24 * 60 * 60 * 1000)
    const runtimeFetch = process.env.NODE_ENV === "test" ? customFetch : null

    const result = await metaService.reconcileMetaLeads(
      integrationId,
      { since, formIds },
      runtimeFetch
    )

    await audit.log({
      tenantId,
      actor: req.user,
      action: "integration.meta_backfill",
      entity: "integration",
      entityId: integration._id,
      summary: `Triggered Meta Lead backfill (last ${parsedDays} days): ${result.imported} imported, ${result.skipped} skipped, ${result.failedForms || 0} failed form(s)`,
      details: result,
      req,
    })

    if (Array.isArray(result.errors) && result.errors.length > 0) {
      return res.status(502).json({
        success: false,
        partial: result.formsScanned > 0,
        error: result.errors[0]?.message || "One or more Meta forms failed during backfill",
        data: result,
      })
    }

    return res.status(200).json({
      success: true,
      message: `Backfill completed: ${result.imported} leads imported, ${result.skipped} duplicates skipped`,
      data: result,
    })
  } catch (err) {
    const safeErrMsg = metaService.redactMetaSecrets(err.message || "Failed to execute Meta backfill")
    const reconnectNeeded = [190, 210, 200, 10].includes(err.metaCode)
    return res.status(err.statusCode || err.status || 500).json({
      success: false,
      reconnectNeeded,
      code: err.code || "META_BACKFILL_FAILED",
      metaCode: err.metaCode || null,
      error: safeErrMsg,
    })
  }
}

module.exports = {
  handleMetaWebhookHandshake,
  handleMetaWebhookNotification,
  getMetaStatus,
  connectMetaIntegration,
  getMetaForms,
  getMetaAuthUrl,
  triggerMetaBackfill,
}
