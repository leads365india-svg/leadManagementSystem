const whatsappService = require("../services/whatsappService")
const { getEffectiveTenant } = require("../middleware/tenantContext")

/**
 * Tenant WhatsApp Messaging & Cloud API Controller
 * 
 * Provides endpoints for CRM users to:
 * - View lead conversation history and send outbound replies via WhatsApp Cloud API
 * - Inspect and manage tenant-scoped WhatsApp Cloud API settings
 * All operations are strictly scoped by effective tenantId.
 */

function buildWebhookUrls(req, tenantId) {
  const protocol = req.headers["x-forwarded-proto"] || req.protocol || "https"
  const host = req.get("host") || "localhost:5000"
  const base = `${protocol}://${host}/api/integrations/webhooks/whatsapp`
  return {
    webhookUrl: base,
    tenantWebhookUrl: `${base}/${encodeURIComponent(tenantId)}`,
  }
}

/**
 * GET /api/integrations/whatsapp-cloud/status
 * Tenant-scoped WhatsApp Cloud API status (never returns raw accessToken or appSecret).
 */
const getTenantWhatsAppCloudStatus = async (req, res) => {
  try {
    const { tenantId } = getEffectiveTenant(req)
    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: "Tenant context is required",
      })
    }

    const [tenantCfg, globalCfg] = await Promise.all([
      whatsappService.getTenantConfig(tenantId),
      whatsappService.getGlobalConfig(),
    ])
    const urls = buildWebhookUrls(req, tenantId)

    return res.status(200).json({
      success: true,
      data: {
        configured: Boolean(tenantCfg?.configured),
        active: Boolean(tenantCfg?.configured && tenantCfg?.status === "active"),
        status: tenantCfg?.status || "inactive",
        displayPhoneNumber: tenantCfg?.displayPhoneNumber || "",
        phoneNumberIdMasked: tenantCfg?.phoneNumberIdMasked || "",
        wabaId: tenantCfg?.wabaId || "",
        hasAccessToken: Boolean(tenantCfg?.hasAccessToken),
        accessTokenMasked: tenantCfg?.accessTokenMasked || "",
        hasAppSecret: Boolean(tenantCfg?.hasAppSecret),
        appSecretMasked: tenantCfg?.appSecretMasked || "",
        hasGlobalAppSecret: Boolean(globalCfg?.hasAppSecret),
        verifyToken: tenantCfg?.verifyToken || globalCfg?.verifyToken || "",
        stats: tenantCfg?.stats || {},
        updatedAt: tenantCfg?.updatedAt || null,
        ...urls,
      },
    })
  } catch (error) {
    console.error("getTenantWhatsAppCloudStatus error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to load WhatsApp Cloud API status",
    })
  }
}

/**
 * POST /api/integrations/whatsapp-cloud/connect
 * Tenant-admin endpoint to save/update their own tenant's WhatsApp Cloud API credentials.
 */
const connectTenantWhatsAppCloud = async (req, res) => {
  try {
    const { tenantId } = getEffectiveTenant(req)
    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: "Tenant context is required",
      })
    }

    const { phoneNumberId, wabaId, displayPhoneNumber, accessToken, appSecret, verifyToken, status } = req.body || {}
    const saved = await whatsappService.saveTenantConfig(tenantId, {
      phoneNumberId,
      wabaId,
      displayPhoneNumber,
      accessToken,
      appSecret,
      verifyToken,
      status,
    })

    const globalCfg = await whatsappService.getGlobalConfig()
    const urls = buildWebhookUrls(req, tenantId)

    return res.status(200).json({
      success: true,
      message: "WhatsApp Cloud API configuration saved successfully",
      data: {
        configured: Boolean(saved?.configured),
        active: Boolean(saved?.configured && saved?.status === "active"),
        status: saved?.status || "inactive",
        displayPhoneNumber: saved?.displayPhoneNumber || "",
        phoneNumberIdMasked: saved?.phoneNumberIdMasked || "",
        wabaId: saved?.wabaId || "",
        hasAccessToken: Boolean(saved?.hasAccessToken),
        accessTokenMasked: saved?.accessTokenMasked || "",
        hasAppSecret: Boolean(saved?.hasAppSecret),
        appSecretMasked: saved?.appSecretMasked || "",
        hasGlobalAppSecret: Boolean(globalCfg?.hasAppSecret),
        verifyToken: saved?.verifyToken || globalCfg?.verifyToken || "",
        stats: saved?.stats || {},
        updatedAt: saved?.updatedAt || null,
        ...urls,
      },
    })
  } catch (error) {
    console.error("connectTenantWhatsAppCloud error:", error)
    return res.status(error.statusCode || 400).json({
      success: false,
      error: error.message || "Failed to save WhatsApp Cloud API configuration",
    })
  }
}

/**
 * POST /api/integrations/whatsapp-cloud/disconnect
 * Unlinks tenant's WhatsApp Cloud API configuration.
 */
const disconnectTenantWhatsAppCloud = async (req, res) => {
  try {
    const { tenantId } = getEffectiveTenant(req)
    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: "Tenant context is required",
      })
    }

    await whatsappService.deleteTenantConfig(tenantId)
    return res.status(200).json({
      success: true,
      message: "WhatsApp Cloud API disconnected successfully",
    })
  } catch (error) {
    console.error("disconnectTenantWhatsAppCloud error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to disconnect WhatsApp Cloud API",
    })
  }
}

/**
 * GET /api/leads/:id/whatsapp-messages
 * Retrieves chronological WhatsApp chat history for a specific lead
 */
const getLeadWhatsAppMessages = async (req, res) => {
  try {
    const tenantId = req.tenantId || req.user?.tenantId
    const leadId = req.params.id

    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: "Tenant context is required",
      })
    }

    const messages = await whatsappService.getLeadMessages({
      tenantId,
      leadId,
    })

    return res.status(200).json({
      success: true,
      data: messages,
    })
  } catch (error) {
    console.error("getLeadWhatsAppMessages error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to load WhatsApp messages",
    })
  }
}

/**
 * POST /api/leads/:id/whatsapp-messages
 * Sends an outbound WhatsApp text message to the lead
 */
const sendLeadWhatsAppMessage = async (req, res) => {
  try {
    const tenantId = req.tenantId || req.user?.tenantId
    const leadId = req.params.id
    const { message, text, body } = req.body || {}
    const messageContent = message || text || body

    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: "Tenant context is required",
      })
    }

    if (!messageContent || typeof messageContent !== "string" || !messageContent.trim()) {
      return res.status(400).json({
        success: false,
        error: "Message text is required",
      })
    }

    const outbound = await whatsappService.sendOutboundMessage({
      tenantId,
      leadId,
      text: messageContent.trim(),
      userId: req.user?._id || req.user?.id,
      userName: req.user?.name || "Staff",
      userEmail: req.user?.email || "",
    })

    return res.status(200).json({
      success: true,
      message: "WhatsApp message sent successfully",
      data: outbound,
    })
  } catch (error) {
    console.error("sendLeadWhatsAppMessage error:", error)
    const statusCode = error.statusCode || 400
    return res.status(statusCode).json({
      success: false,
      error: error.message || "Failed to send WhatsApp message",
      metaError: error.metaError || null,
    })
  }
}

module.exports = {
  getTenantWhatsAppCloudStatus,
  connectTenantWhatsAppCloud,
  disconnectTenantWhatsAppCloud,
  getLeadWhatsAppMessages,
  sendLeadWhatsAppMessage,
}
