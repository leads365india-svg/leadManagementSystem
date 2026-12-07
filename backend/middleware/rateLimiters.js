const rateLimit = require("express-rate-limit")
const crypto = require("crypto")

/**
 * LeadFlow CRM - Configurable Domain Rate Limiters
 * Complies with Roadmap Phase 1: Security leftovers and repo hygiene.
 *
 * Separates traffic concerns so sales offices sharing a single IP or background mobile/integration
 * devices never bottleneck against the standard dashboard web limiter.
 */

const normalizeRequestPath = (req) => {
  const rawUrl = req.originalUrl || req.baseUrl || req.url || ""
  return rawUrl.split("?")[0]
}

const shouldSkipDashboardRateLimit = (req) => {
  if (req.method === "OPTIONS") return true
  const urlPath = normalizeRequestPath(req)
  return (
    urlPath.startsWith("/api/integrations") ||
    urlPath.startsWith("/api/public/tickets") ||
    urlPath.startsWith("/api/auth") ||
    urlPath.startsWith("/api/health") ||
    urlPath === "/health" ||
    urlPath.startsWith("/api/mobile") ||
    urlPath.startsWith("/mobile/") ||
    urlPath.startsWith("/api/calls/ingestion/audio") ||
    /^\/api\/calls\/[^/]+\/recording(?:\/|$)/.test(urlPath)
  )
}

const extractCookieCandidates = (req) => {
  const candidates = []
  if (req.cookies) {
    for (const key of ["superadmin_token", "client_token", "token", "leadflow_token"]) {
      if (req.cookies[key]) candidates.push(req.cookies[key])
    }
  }
  if (req.headers?.cookie && typeof req.headers.cookie === "string") {
    for (const pair of req.headers.cookie.split(";")) {
      const eqIdx = pair.indexOf("=")
      if (eqIdx === -1) continue
      const name = pair.slice(0, eqIdx).trim()
      if (name === "superadmin_token" || name === "client_token" || name === "token" || name === "leadflow_token") {
        const rawVal = pair.slice(eqIdx + 1).trim()
        if (rawVal) {
          try {
            candidates.push(decodeURIComponent(rawVal))
          } catch (_) {
            candidates.push(rawVal)
          }
        }
      }
    }
  }
  return candidates
}

const extractVerifiedTokenPayload = (req) => {
  const tokens = []
  const authHeader = req.headers?.authorization || req.headers?.Authorization
  if (authHeader && typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim()
    if (bearer && bearer !== "null" && bearer !== "undefined") {
      tokens.push(bearer)
    }
  }
  tokens.push(...extractCookieCandidates(req))

  if (tokens.length === 0) return null

  try {
    const jwt = require("jsonwebtoken")
    const { getJwtSecret } = require("./authMiddleware")
    const secret = getJwtSecret()
    for (const tok of tokens) {
      try {
        const decoded = jwt.verify(tok, secret)
        if (decoded && typeof decoded === "object") {
          return decoded
        }
      } catch (_) {}
    }
  } catch (_) {}
  return null
}

const getAuthenticatedRateKey = (req, scope = "dash", { preferDevice = false } = {}) => {
  const verified = extractVerifiedTokenPayload(req)
  const tenantId =
    req.user?.tenantId ||
    req.device?.tenantId ||
    req.tenantId ||
    verified?.tenantId ||
    "default"
  const deviceId =
    req.device?._id?.toString() ||
    verified?.deviceId ||
    ((req.user || verified) ? (req.headers?.["x-device-id"] || req.headers?.["device-id"]) : null)
  const userId =
    req.user?.id ||
    req.user?._id?.toString() ||
    verified?.id ||
    verified?._id ||
    verified?.userId ||
    verified?.agentId

  if (preferDevice && deviceId) {
    return `${scope}_${tenantId}:dev_${deviceId}`
  }
  if (userId) {
    return `${scope}_${tenantId}:usr_${userId}`
  }
  if (deviceId) {
    return `${scope}_${tenantId}:dev_${deviceId}`
  }
  return `${scope}_ip_${req.ip || "unknown_ip"}`
}

const createRateLimitHandler = (errorMessage, fallbackWindowMs, code = "RATE_LIMITED") => {
  return (req, res, _next, options) => {
    const resetTime = req.rateLimit?.resetTime
    const retryAfterSeconds =
      resetTime instanceof Date
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.max(1, Math.ceil((options?.windowMs || fallbackWindowMs) / 1000))

    res.setHeader("Retry-After", String(retryAfterSeconds))
    return res.status(options?.statusCode || 429).json({
      success: false,
      code,
      retryAfterSeconds,
      error: errorMessage,
    })
  }
}

const generateIntegrationKey = (req) => {
  const apiKey = req.headers?.["x-api-key"] || req.headers?.["x-site-key"] || req.query?.apiKey
  if (apiKey) {
    const keyHash = crypto.createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 16)
    return `integration_${keyHash}`
  }
  return `integration_ip_${req.ip || "unknown_ip"}`
}

// 1. Dashboard Limiter: Standard web portal and admin interface (scoped by tenantId:userId)
const DASHBOARD_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const dashboardKeyGenerator = (req) => getAuthenticatedRateKey(req, "dash")
const dashboardLimiter = rateLimit({
  windowMs: DASHBOARD_WINDOW_MS,
  max: Number(process.env.DASHBOARD_RATE_LIMIT_MAX || 900),
  keyGenerator: dashboardKeyGenerator,
  skip: shouldSkipDashboardRateLimit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: createRateLimitHandler(
    "Too many dashboard requests. Please slow down and try again shortly.",
    DASHBOARD_WINDOW_MS,
    "DASHBOARD_RATE_LIMITED"
  ),
})
dashboardLimiter.skip = shouldSkipDashboardRateLimit
dashboardLimiter.keyGenerator = dashboardKeyGenerator

// 2. Auth Limiter: Login and password endpoints (strict IP + email throttle)
const AUTH_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const authLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  max: 30, // 30 login attempts per window
  keyGenerator: (req) => {
    // Configurable: Combines IP + normalized email to prevent targeted brute-force and IP collision
    const email = req.body?.email && typeof req.body.email === "string" ? req.body.email.toLowerCase().trim() : ""
    return email ? `auth_${req.ip}_${email}` : `auth_${req.ip || "unknown_ip"}`
  },
  standardHeaders: true,
  legacyHeaders: false,
  handler: createRateLimitHandler(
    "Too many authentication attempts. Please wait 15 minutes before retrying.",
    AUTH_WINDOW_MS,
    "AUTH_RATE_LIMITED"
  ),
})

// 3. Integration Limiter: Webhooks, platform feeds (Meta, Google, IndiaMART, Website)
const integrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600, // High throughput allowance for high-volume lead capture
  keyGenerator: generateIntegrationKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: "Integration rate limit exceeded. Please regulate webhook delivery rate.",
  },
})
integrationLimiter.keyGenerator = generateIntegrationKey

// 4. Mobile Sync Limiter: Device-bound call logs, heartbeats, and lead sync
const MOBILE_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const mobileKeyGenerator = (req) => getAuthenticatedRateKey(req, "mobile", { preferDevice: true })
const mobileLimiter = rateLimit({
  windowMs: MOBILE_WINDOW_MS,
  max: Number(process.env.MOBILE_RATE_LIMIT_MAX || 1200),
  keyGenerator: mobileKeyGenerator,
  skip: (req) => req.method === "OPTIONS",
  standardHeaders: true,
  legacyHeaders: false,
  handler: createRateLimitHandler(
    "Mobile synchronization limit reached. Please retry in a few moments.",
    MOBILE_WINDOW_MS,
    "MOBILE_RATE_LIMITED"
  ),
})
mobileLimiter.keyGenerator = mobileKeyGenerator

// 5. Recording Upload Limiter: Dedicated quota for mobile & bulk audio recording uploads
const RECORDING_UPLOAD_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const recordingUploadKeyGenerator = (req) => getAuthenticatedRateKey(req, "rec_upload", { preferDevice: true })
const recordingUploadLimiter = rateLimit({
  windowMs: RECORDING_UPLOAD_WINDOW_MS,
  max: Number(process.env.RECORDING_UPLOAD_RATE_LIMIT_MAX || 300),
  keyGenerator: recordingUploadKeyGenerator,
  skip: (req) => req.method === "OPTIONS",
  standardHeaders: true,
  legacyHeaders: false,
  handler: createRateLimitHandler(
    "Too many recording upload attempts. Please try again shortly.",
    RECORDING_UPLOAD_WINDOW_MS,
    "RECORDING_UPLOAD_RATE_LIMITED"
  ),
})
recordingUploadLimiter.keyGenerator = recordingUploadKeyGenerator

// 6. Public Support Ticket Limiter: Strict IP-based throttle for unauthenticated submissions
const PUBLIC_TICKET_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const publicTicketKeyGenerator = (req) => `public_tkt_ip_${req.ip || "unknown_ip"}`
const publicTicketLimiter = rateLimit({
  windowMs: PUBLIC_TICKET_WINDOW_MS,
  max: 10,
  keyGenerator: publicTicketKeyGenerator,
  skip: (req) => req.method === "OPTIONS",
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, _next, options) => {
    const resetTime = req.rateLimit?.resetTime
    const retryAfterSeconds =
      resetTime instanceof Date
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.max(1, Math.ceil((options?.windowMs || PUBLIC_TICKET_WINDOW_MS) / 1000))

    res.setHeader("Retry-After", String(retryAfterSeconds))
    return res.status(options?.statusCode || 429).json({
      success: false,
      message: "Too many support requests. Please try again later.",
      code: "PUBLIC_TICKET_RATE_LIMITED",
      retryAfterSeconds,
    })
  },
})
publicTicketLimiter.keyGenerator = publicTicketKeyGenerator

module.exports = {
  dashboardLimiter,
  authLimiter,
  integrationLimiter,
  mobileLimiter,
  recordingUploadLimiter,
  publicTicketLimiter,
  getAuthenticatedRateKey,
  createRateLimitHandler,
}
