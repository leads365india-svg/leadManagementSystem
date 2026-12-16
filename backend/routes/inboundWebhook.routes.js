const express = require("express")
const rateLimit = require("express-rate-limit")
const InboundWebhookConfig = require("../models/InboundWebhookConfig")
const leadService = require("../services/leadService")
const { toStructuredCustomFields } = require("../services/metaLeadIngestion.service")
const { buildNonWebsiteLeadAttribution } = require("../utils/leadAttribution")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { runWithTenantContext } = require("../middleware/tenantContext")
const Account = require("../models/Account")
const Workspace = require("../models/Workspace")

/**
 * Method 3 — Tenant Inbound Webhook Endpoint (Zapier / Pabbly / Make / Website)
 *
 * Route: POST /api/webhooks/inbound/:tenantWebhookKey
 * - Per-key rate limiter.
 * - Returns 404 for unknown or disabled keys.
 * - Creates a Lead strictly under the matched config's `tenantId` via the tenant's lead pipeline.
 */

const router = express.Router()

const perKeyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  skip: () => process.env.NODE_ENV === "test",
  keyGenerator: (req) => String(req.params?.tenantWebhookKey || req.ip || "unknown"),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: "Too many webhook requests for this key. Please retry shortly.",
  },
})

const RESERVED_KEYS = new Set([
  "name",
  "full_name",
  "fullname",
  "first_name",
  "firstname",
  "last_name",
  "lastname",
  "email",
  "email_address",
  "phone",
  "phone_number",
  "mobile",
  "mobile_number",
  "city",
  "town",
  "company",
  "company_name",
  "message",
  "notes",
  "source",
  "campaign",
  "campaign_name",
  "campaign_id",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "form_id",
  "platform",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "utm_id",
  "utmSource",
  "utmMedium",
  "utmCampaign",
  "utmContent",
  "utmTerm",
  "utmId",
  "gclid",
  "fbclid",
  "tenantId",
  "tenant_id",
  "workspaceId",
  "workspace_id",
])

router.post("/:tenantWebhookKey", perKeyLimiter, async (req, res) => {
  try {
    const key = String(req.params.tenantWebhookKey || "").trim()
    if (!key) {
      return res.status(404).json({ success: false, error: "Webhook endpoint not found." })
    }

    const config = await InboundWebhookConfig.findOne({ webhookKey: key }).setOptions({ skipTenantFilter: true })
    if (!config || config.enabled === false) {
      return res.status(404).json({ success: false, error: "Webhook endpoint not found or disabled." })
    }

    const body = req.body && typeof req.body === "object" ? req.body : {}
    const query = req.query && typeof req.query === "object" ? req.query : {}

    const firstName = String(body.first_name || body.firstname || "").trim()
    const lastName = String(body.last_name || body.lastname || "").trim()
    const rawName = String(
      body.full_name || body.fullname || body.name || [firstName, lastName].filter(Boolean).join(" ") || ""
    ).trim()
    const email = String(body.email || body.email_address || "").trim().toLowerCase()
    const phone = String(body.phone || body.phone_number || body.mobile || body.mobile_number || "").trim()
    const city = String(body.city || body.town || "").trim()
    const company = String(body.company || body.company_name || "").trim()
    const sourceLabel = String(body.source || "Inbound Webhook").trim() || "Inbound Webhook"

    if (!rawName && !email && !phone) {
      return res.status(400).json({
        success: false,
        error: "At least one of name, email, or phone is required.",
      })
    }

    const extraCustomMap = {}
    for (const [k, v] of Object.entries(body)) {
      if (RESERVED_KEYS.has(k) || RESERVED_KEYS.has(k.toLowerCase())) continue
      if (v === undefined || v === null || v === "") continue
      extraCustomMap[k] = typeof v === "object" ? JSON.stringify(v) : v
    }

    const attribution = buildNonWebsiteLeadAttribution(
      { query, body },
      {
        source: body.utm_source || body.utmSource || sourceLabel.toLowerCase().replace(/\s+/g, "_"),
        medium: body.utm_medium || body.utmMedium || "inbound_webhook",
        campaign: body.utm_campaign || body.utmCampaign || body.campaign || body.campaign_name || "",
        content: body.utm_content || body.utmContent || body.ad_name || body.ad_id || "",
        term: body.utm_term || body.utmTerm || body.adset_name || "",
        adId: body.ad_id || "",
        adSetId: body.adset_id || "",
        campaignId: body.campaign_id || "",
        formId: body.form_id || "",
      }
    )

    const safeName = rawName.length >= 2 ? rawName : (phone ? `Webhook Lead (${phone})` : (email || "Webhook Lead"))
    const messageParts = []
    if (body.message || body.notes) {
      messageParts.push(String(body.message || body.notes).trim())
    }
    const extraSummary = Object.entries(extraCustomMap)
      .map(([k, v]) => `${k}: ${v}`)
      .join(" | ")
    if (extraSummary) messageParts.push(extraSummary)

    let targetWorkspaceId = config.workspaceId || null
    if (!targetWorkspaceId) {
      try {
        const account = await Account.findOne({ accountId: config.tenantId })
          .select("workspaceModeEnabled")
          .lean()
        if (account?.workspaceModeEnabled) {
          const defaultWs = await Workspace.findOne({
            tenantId: config.tenantId,
            status: "active",
            isSystemManaged: { $ne: true },
          })
            .setOptions({ skipTenantFilter: true })
            .sort({ isDefault: -1, createdAt: 1 })
            .select("_id")
            .lean()
          if (defaultWs?._id) {
            targetWorkspaceId = defaultWs._id
          }
        }
      } catch (_) {}
    }

    const result = await runWithTenantContext(
      {
        tenantId: config.tenantId,
        workspaceId: targetWorkspaceId || null,
        mode: targetWorkspaceId ? "single_workspace" : "standalone",
        isBackgroundJob: true,
      },
      () =>
        leadService.createOrMergeLead({
          tenantId: config.tenantId,
          source: sourceLabel,
          payload: {
            name: safeName,
            email,
            phone,
            city,
            company,
            status: "New",
            workspaceId: targetWorkspaceId || null,
            formId: body.form_id ? String(body.form_id).trim() : "",
            campaignId: body.campaign_id ? String(body.campaign_id).trim() : "",
            campaignName: String(body.campaign_name || body.campaign || "").trim(),
            adsetId: body.adset_id ? String(body.adset_id).trim() : "",
            adsetName: body.adset_name ? String(body.adset_name).trim() : "",
            adId: body.ad_id ? String(body.ad_id).trim() : "",
            adName: body.ad_name ? String(body.ad_name).trim() : "",
            platform: body.platform === "fb" || body.platform === "ig" ? body.platform : "",
            customFields: toStructuredCustomFields(extraCustomMap),
            raw: body,
            message: messageParts.join("\n").slice(0, 1900),
            ...(attribution.payloadFields || {}),
            metadata: {
              ...(attribution.metadataFields || {}),
              inboundWebhookKeyId: config._id.toString(),
              customFieldsMap: extraCustomMap,
            },
          },
          options: {
            duplicateHandling: "merge",
            defaultCountry: "+91",
          },
          actor: {
            role: "system",
            name: "Inbound Webhook",
          },
        })
    )

    await InboundWebhookConfig.updateOne(
      { _id: config._id },
      { $set: { lastReceivedAt: new Date() } }
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})

    IntegrationEvent.create({
      tenantId: config.tenantId,
      integrationType: "generic",
      source: sourceLabel,
      idempotencyKey: `inbound_${config._id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      status: "processed",
      leadId: result.lead?._id || null,
      rawPayload: body,
      normalizedPayload: {
        name: safeName,
        email,
        phone,
        city,
        source: sourceLabel,
      },
      processedAt: new Date(),
    }).catch(() => {})

    return res.status(result.action === "created" ? 201 : 200).json({
      success: true,
      action: result.action,
      leadId: result.lead ? String(result.lead._id || result.lead.id) : null,
    })
  } catch (err) {
    return res.status(err.status || 500).json({
      success: false,
      error: err.message || "Failed to process inbound webhook lead.",
    })
  }
})

module.exports = router
