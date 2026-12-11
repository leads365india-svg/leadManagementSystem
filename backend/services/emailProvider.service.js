const nodemailer = require("nodemailer")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const { encrypt, decrypt } = require("../utils/cryptoUtils")
const { getTenantContext } = require("../middleware/tenantContext")

/**
 * Email Provider Service - Phase 3: Tenant Email Provider Integration
 *
 * Manages tenant-specific SMTP dispatch with:
 * 1. AES-256-GCM credential decryption.
 * 2. Strict socket/connection/greeting timeouts so blocked ports fail fast (~8s).
 * 3. Actionable diagnostics for blocked SMTP ports or unconfigured/disabled SMTP.
 * 4. Simulation / fallback mode for test environments (`leads365-test`).
 */

const SMTP_TIMEOUTS = {
  connectionTimeout: 8000,
  greetingTimeout: 8000,
  socketTimeout: 10000,
}

function createSmtpTransport({ host, port = 587, secure = false, user = "", pass = "" }) {
  const numericPort = Number(port) || 587
  const resolvedSecure = Boolean(secure)

  return nodemailer.createTransport({
    host: String(host || "").trim(),
    port: numericPort,
    secure: resolvedSecure,
    auth: {
      user: String(user || "").trim(),
      pass: String(pass || ""),
    },
    ...SMTP_TIMEOUTS,
    tls: {
      rejectUnauthorized: process.env.NODE_ENV === "production",
      minVersion: "TLSv1.2",
    },
  })
}

function formatSmtpTransportError(err, { host = "", port = 587 } = {}) {
  const rawMessage = String(err?.message || "Unknown SMTP error")
  const code = String(err?.code || "").toUpperCase()
  const lower = rawMessage.toLowerCase()

  const isAuthFailure =
    code === "EAUTH" ||
    err?.responseCode === 535 ||
    err?.responseCode === 534 ||
    lower.includes("invalid login") ||
    lower.includes("username and password not accepted") ||
    lower.includes("authentication failed")

  if (isAuthFailure) {
    const authErr = new Error(
      `SMTP authentication failed for ${host || "server"}:${port}. Please verify your SMTP username and password / app password.`
    )
    authErr.statusCode = 400
    authErr.code = "SMTP_AUTH_FAILED"
    authErr.originalError = err
    return authErr
  }

  const isTimeoutOrBlocked =
    code === "ETIMEDOUT" ||
    code === "ESOCKET" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EHOSTUNREACH" ||
    code === "ENETUNREACH" ||
    code === "ECONNRESET" ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("greeting never received") ||
    lower.includes("connection closed") ||
    lower.includes("econnrefused") ||
    lower.includes("enotfound")

  if (isTimeoutOrBlocked) {
    const target = host ? `${host}:${port}` : `port ${port}`
    const netErr = new Error(
      `SMTP port blocked or unreachable from server. Try port 2525 or an HTTP email provider like Brevo/SendGrid. (${target}: ${rawMessage})`
    )
    netErr.statusCode = 502
    netErr.code = "SMTP_UNREACHABLE"
    netErr.originalError = err
    return netErr
  }

  const wrapped = new Error(`Email provider transmission failed: ${rawMessage}`)
  wrapped.statusCode = err?.statusCode || 502
  wrapped.originalError = err
  return wrapped
}

async function findTenantEmailConfigRecord(tenantId, options = {}) {
  const cleanTenantId = String(tenantId).trim()
  const ctx = getTenantContext()
  const explicitWs = options.workspaceId || (ctx?.mode === "single_workspace" ? ctx.workspaceId : null)

  if (explicitWs) {
    const wsConfig = await TenantEmailConfig.findOne({
      tenantId: cleanTenantId,
      workspaceId: explicitWs,
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    if (wsConfig) return wsConfig
  }

  const orgConfig = await TenantEmailConfig.findOne({
    tenantId: cleanTenantId,
    $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }],
  })
    .setOptions({ skipTenantFilter: true })
    .lean()

  if (orgConfig) return orgConfig

  return TenantEmailConfig.findOne({ tenantId: cleanTenantId })
    .setOptions({ skipTenantFilter: true })
    .lean()
}

/**
 * Resolves active email configuration for a tenant.
 */
async function getTenantEmailTransporter(tenantId, options = {}) {
  if (!tenantId) {
    throw new Error("tenantId is required to resolve email configuration")
  }

  const cleanTenantId = String(tenantId).trim()
  const config = await findTenantEmailConfigRecord(cleanTenantId, options)

  // Tenant explicitly has a saved record that is disabled or missing host/sender
  if (config && !config.isActive) {
    return {
      transporter: null,
      senderName: config.senderName || "Leads365 CRM",
      senderEmail: config.senderEmail || "",
      replyToEmail: config.replyToEmail || config.senderEmail || "",
      isConfigured: false,
      disabled: true,
      provider: "disabled",
      templates: config.templates || {},
    }
  }

  // If tenant has an explicitly configured and active SMTP setup
  if (config && config.isActive && config.smtpHost && config.senderEmail) {
    if (!config.smtpHost.includes("leads365-test") && config.provider !== "simulated") {
      let decryptedPassword = ""
      if (config.smtpPasswordEncrypted) {
        try {
          decryptedPassword = decrypt(config.smtpPasswordEncrypted)
        } catch (decErr) {
          console.warn(`[EmailProvider] Could not decrypt SMTP password for tenant ${cleanTenantId}:`, decErr.message)
        }
      }

      const transporter = createSmtpTransport({
        host: config.smtpHost,
        port: config.smtpPort || 587,
        secure: Boolean(config.smtpSecure),
        user: config.smtpUser || config.senderEmail,
        pass: decryptedPassword,
      })

      return {
        transporter,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort || 587,
        senderName: config.senderName || "Leads365 CRM",
        senderEmail: config.senderEmail,
        replyToEmail: config.replyToEmail || config.senderEmail,
        isConfigured: true,
        provider: "smtp",
        templates: config.templates || {},
      }
    } else {
      // Valid active test configuration for tenant
      return {
        transporter: null,
        senderName: config.senderName || "Leads365 CRM",
        senderEmail: config.senderEmail,
        replyToEmail: config.replyToEmail || config.senderEmail,
        isConfigured: true,
        provider: "simulated_smtp",
        templates: config.templates || {},
      }
    }
  }

  // Only consider env system fallback when caller didn't demand tenant live SMTP and tenant hasn't saved a config record
  const envHost = process.env.SMTP_HOST
  const envUser = process.env.SMTP_USER
  const envPass = process.env.SMTP_PASS
  const envFrom = process.env.SMTP_FROM || process.env.EMAIL_FROM

  if (!config && !options.requireLiveSmtp && envHost && envUser && envPass) {
    const port = parseInt(process.env.SMTP_PORT || "587", 10)
    const transporter = createSmtpTransport({
      host: envHost,
      port,
      secure: process.env.SMTP_SECURE === "true",
      user: envUser,
      pass: envPass,
    })

    return {
      transporter,
      smtpHost: envHost,
      smtpPort: port,
      senderName: process.env.SMTP_SENDER_NAME || "Leads365 System",
      senderEmail: envFrom || envUser,
      replyToEmail: envFrom || envUser,
      isConfigured: true,
      provider: "system_smtp",
      templates: {},
    }
  }

  return {
    transporter: null,
    senderName: config?.senderName || "Leads365 CRM",
    senderEmail: config?.senderEmail || "no-reply@leads365.local",
    replyToEmail: config?.replyToEmail || "support@leads365.local",
    isConfigured: false,
    disabled: Boolean(config && !config.isActive),
    provider: "simulated_smtp",
    templates: config?.templates || {},
  }
}

/**
 * Dispatches an email with optional PDF attachments.
 */
async function sendEmail({
  tenantId,
  workspaceId = null,
  to,
  subject,
  body,
  attachments = [],
  requireLiveSmtp = false,
  smtpOverrides = null,
}) {
  if (!to || !String(to).includes("@")) {
    const err = new Error(`Invalid recipient email address: '${to}'`)
    err.statusCode = 400
    throw err
  }

  if (!subject) {
    const err = new Error("Email subject is required")
    err.statusCode = 400
    throw err
  }

  let resolved
  if (smtpOverrides && typeof smtpOverrides === "object" && (smtpOverrides.smtpHost || smtpOverrides.host)) {
    const overrideActive = smtpOverrides.isActive !== undefined
      ? Boolean(smtpOverrides.isActive)
      : smtpOverrides.enabled !== undefined
      ? Boolean(smtpOverrides.enabled)
      : true

    if (!overrideActive) {
      const err = new Error("SMTP is not configured or disabled for this organization.")
      err.statusCode = 400
      err.code = "EMAIL_NOT_CONFIGURED"
      throw err
    }

    const host = String(smtpOverrides.smtpHost || smtpOverrides.host || "").trim()
    const port = Number(smtpOverrides.smtpPort || smtpOverrides.port) || 587
    const secure = Boolean(smtpOverrides.smtpSecure ?? smtpOverrides.secure)
    const user = String(smtpOverrides.smtpUser || smtpOverrides.username || "").trim()
    const senderEmail = String(smtpOverrides.senderEmail || user || "").trim().toLowerCase()
    const senderName = String(smtpOverrides.senderName || "Leads365 CRM").trim()

    if (!host || !senderEmail) {
      const err = new Error("SMTP is not configured or disabled for this organization.")
      err.statusCode = 400
      err.code = "EMAIL_NOT_CONFIGURED"
      throw err
    }

    let password = typeof smtpOverrides.smtpPassword === "string"
      ? smtpOverrides.smtpPassword.trim()
      : typeof smtpOverrides.password === "string"
      ? smtpOverrides.password.trim()
      : ""

    if (!password && tenantId) {
      const storedConfig = await findTenantEmailConfigRecord(tenantId, { workspaceId })
      if (storedConfig?.smtpPasswordEncrypted) {
        try {
          password = decrypt(storedConfig.smtpPasswordEncrypted)
        } catch (decErr) {
          console.warn(`[EmailProvider] Could not decrypt stored SMTP password for test:`, decErr.message)
        }
      }
    }

    const isSimulatedHost = host.includes("leads365-test")
    resolved = {
      transporter: isSimulatedHost
        ? null
        : createSmtpTransport({
            host,
            port,
            secure,
            user: user || senderEmail,
            pass: password,
          }),
      smtpHost: host,
      smtpPort: port,
      senderName,
      senderEmail,
      replyToEmail: smtpOverrides.replyToEmail || smtpOverrides.replyTo || senderEmail,
      isConfigured: true,
      provider: isSimulatedHost ? "simulated_smtp" : "smtp",
    }
  } else {
    resolved = await getTenantEmailTransporter(tenantId, { workspaceId, requireLiveSmtp })
  }

  const { transporter, smtpHost, smtpPort, senderName, senderEmail, replyToEmail, isConfigured, provider } = resolved

  if (requireLiveSmtp && !isConfigured) {
    const err = new Error(
      "SMTP is not configured or disabled for this organization. Email integration is not configured. Please configure SMTP in Settings before sending."
    )
    err.statusCode = 400
    err.code = "EMAIL_NOT_CONFIGURED"
    throw err
  }

  const fromAddress = senderName ? `"${senderName}" <${senderEmail}>` : senderEmail

  const mailOptions = {
    from: fromAddress,
    to: to.trim().toLowerCase(),
    replyTo: replyToEmail || senderEmail,
    subject,
    text: body,
    html: body.replace(/\n/g, "<br>"),
    attachments: attachments.map((att) => ({
      filename: att.filename,
      content: att.content,
      contentType: att.contentType || "application/pdf",
    })),
  }

  if (transporter && isConfigured) {
    try {
      const info = await transporter.sendMail(mailOptions)
      return {
        success: true,
        messageId: info.messageId || `<smtp_${Date.now()}@leads365.com>`,
        provider,
      }
    } catch (sendErr) {
      throw formatSmtpTransportError(sendErr, { host: smtpHost, port: smtpPort })
    } finally {
      try {
        transporter.close()
      } catch (_) {}
    }
  }

  // Simulated provider for test/unconfigured setups
  const mockMessageId = `<sim_${Date.now()}_${Math.random().toString(36).substring(2, 9)}@leads365.local>`
  return {
    success: true,
    messageId: mockMessageId,
    provider: "simulated_smtp",
    simulated: true,
  }
}

function encryptPassword(text) {
  if (!text) return ""
  const enc = encrypt(text)
  return enc.serialized || enc
}

function decryptPassword(ciphertext) {
  if (!ciphertext) return ""
  return decrypt(ciphertext)
}

module.exports = {
  SMTP_TIMEOUTS,
  createSmtpTransport,
  formatSmtpTransportError,
  getTenantEmailTransporter,
  sendEmail,
  encryptPassword,
  decryptPassword,
}
