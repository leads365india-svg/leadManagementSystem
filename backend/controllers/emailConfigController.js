const TenantEmailConfig = require("../models/TenantEmailConfig")
const { encrypt } = require("../utils/cryptoUtils")
const { getEffectiveTenant } = require("../middleware/tenantContext")
const { sendEmail } = require("../services/emailProvider.service")

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function resolveConfigLookupQuery(tenantId, req) {
  const requestedWorkspaceId =
    req?.query?.workspaceId || req?.body?.workspaceId || null
  if (requestedWorkspaceId) {
    return { tenantId, workspaceId: requestedWorkspaceId }
  }
  return {
    tenantId,
    $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }],
  }
}

function buildConfigResponsePayload(configDoc) {
  const serialized =
    typeof configDoc?.toJSON === "function" ? configDoc.toJSON() : { ...(configDoc || {}) }
  return {
    config: serialized,
    ...serialized,
  }
}

/**
 * Get tenant email configuration (password never exposed in plaintext; emits hasPassword boolean).
 */
async function getEmailConfigHandler(req, res) {
  try {
    const { tenantId, isSuperAdmin } = getEffectiveTenant(req)

    if (!tenantId && !isSuperAdmin) {
      return res.status(401).json({ success: false, error: "Authentication required" })
    }

    const query = resolveConfigLookupQuery(tenantId, req)
    let config = await TenantEmailConfig.findOne(query)
      .setOptions({ skipTenantFilter: true })

    if (!config) {
      config = new TenantEmailConfig({
        tenantId,
        workspaceId: query.workspaceId || null,
      })
    }

    return res.status(200).json({
      success: true,
      data: buildConfigResponsePayload(config),
    })
  } catch (err) {
    console.error("Error in getEmailConfigHandler:", err)
    return res.status(500).json({ success: false, error: err.message })
  }
}

/**
 * Validate and persist tenant email configuration immediately with AES-256-GCM encrypted password.
 * Never blocks save on live `transporter.verify()`.
 */
async function updateEmailConfigHandler(req, res) {
  try {
    const { tenantId, isSuperAdmin } = getEffectiveTenant(req)

    if (!tenantId && !isSuperAdmin) {
      return res.status(401).json({ success: false, error: "Authentication required" })
    }

    const body = req.body || {}
    const senderName = body.senderName
    const senderEmail = body.senderEmail
    const replyToEmail = body.replyToEmail !== undefined ? body.replyToEmail : body.replyTo
    const smtpHost = body.smtpHost !== undefined ? body.smtpHost : body.host
    const smtpPort = body.smtpPort !== undefined ? body.smtpPort : body.port
    const smtpSecure = body.smtpSecure !== undefined ? body.smtpSecure : body.secure
    const smtpUser = body.smtpUser !== undefined ? body.smtpUser : body.username
    const smtpPassword = body.smtpPassword !== undefined ? body.smtpPassword : body.password
    const isActive = body.isActive !== undefined ? body.isActive : body.enabled
    const templates = body.templates

    if (senderEmail !== undefined && String(senderEmail).trim() !== "") {
      if (!EMAIL_REGEX.test(String(senderEmail).trim())) {
        return res.status(400).json({
          success: false,
          error: "Please enter a valid sender email address",
        })
      }
    }

    if (replyToEmail !== undefined && String(replyToEmail).trim() !== "") {
      if (!EMAIL_REGEX.test(String(replyToEmail).trim())) {
        return res.status(400).json({
          success: false,
          error: "Please enter a valid reply-to email address",
        })
      }
    }

    const numericPort = smtpPort !== undefined ? Number(smtpPort) : undefined
    if (numericPort !== undefined && (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535)) {
      return res.status(400).json({
        success: false,
        error: "SMTP port must be an integer between 1 and 65535",
      })
    }

    const query = resolveConfigLookupQuery(tenantId, req)
    let config = await TenantEmailConfig.findOne(query)
      .setOptions({ skipTenantFilter: true })

    if (!config) {
      config = new TenantEmailConfig({
        tenantId,
        workspaceId: query.workspaceId || null,
      })
    }

    if (senderName !== undefined) config.senderName = String(senderName).trim()
    if (senderEmail !== undefined) config.senderEmail = String(senderEmail).trim().toLowerCase()
    if (replyToEmail !== undefined) config.replyToEmail = String(replyToEmail).trim().toLowerCase()
    if (smtpHost !== undefined) config.smtpHost = String(smtpHost).trim()
    if (numericPort !== undefined) config.smtpPort = numericPort
    if (smtpSecure !== undefined) config.smtpSecure = Boolean(smtpSecure)
    if (smtpUser !== undefined) config.smtpUser = String(smtpUser).trim()

    // Encrypt password if a new non-blank password is supplied; preserve existing encrypted password otherwise
    if (smtpPassword && typeof smtpPassword === "string" && smtpPassword.trim()) {
      const encrypted = encrypt(smtpPassword.trim())
      config.smtpPasswordEncrypted = encrypted.serialized
    }

    if (isActive !== undefined) config.isActive = Boolean(isActive)

    if (templates && typeof templates === "object") {
      const baseTemplates =
        config.templates && typeof config.templates.toObject === "function"
          ? config.templates.toObject()
          : config.templates || {}
      config.templates = {
        ...baseTemplates,
        ...templates,
      }
    }

    await config.save()

    return res.status(200).json({
      success: true,
      data: buildConfigResponsePayload(config),
      message: "Email configuration saved successfully",
    })
  } catch (err) {
    console.error("Error in updateEmailConfigHandler:", err)
    return res.status(err.statusCode || 500).json({ success: false, error: err.message })
  }
}

/**
 * Test SMTP connection with strict Nodemailer timeouts and dispatch verification email.
 */
async function testEmailConnectionHandler(req, res) {
  try {
    const { tenantId, isSuperAdmin } = getEffectiveTenant(req)
    const body = req.body || {}

    if (!tenantId && !isSuperAdmin) {
      return res.status(401).json({ success: false, error: "Authentication required" })
    }

    const recipient = String(
      body.recipientEmail || body.testRecipient || body.to || req.user?.email || ""
    ).trim()
    if (!recipient || !EMAIL_REGEX.test(recipient)) {
      return res.status(400).json({ success: false, error: "Valid test recipient email is required" })
    }

    const hasOverrideHost = Boolean(
      (typeof body.smtpHost === "string" && body.smtpHost.trim()) ||
        (typeof body.host === "string" && body.host.trim())
    )

    const result = await sendEmail({
      tenantId,
      workspaceId: body.workspaceId || null,
      to: recipient,
      subject: `[Leads365] SMTP Configuration Test for Tenant ${tenantId}`,
      body: `Hello,\n\nThis is a verification test email dispatched from your Leads365 CRM email configuration.\n\nTimestamp: ${new Date().toISOString()}\nTenant: ${tenantId}\n\nYour email integration is functioning properly!`,
      requireLiveSmtp: true,
      smtpOverrides: hasOverrideHost ? body : null,
    })

    return res.status(200).json({
      success: true,
      data: result,
      message: `Test email sent successfully to ${recipient}`,
    })
  } catch (err) {
    const status = err.statusCode || 500
    if (status >= 500 && status !== 502 && status !== 504) {
      console.error("Error in testEmailConnectionHandler:", err)
    } else {
      console.warn(`[EmailConfig] Test dispatch rejected (${status}): ${err.message}`)
    }
    return res.status(status).json({
      success: false,
      error: err.message || "Failed to send test email",
      code: err.code || undefined,
    })
  }
}

module.exports = {
  getEmailConfigHandler,
  updateEmailConfigHandler,
  testEmailConnectionHandler,
}
