const { Router } = require("express")
const mobileController = require("../controllers/mobileController")
const {
  syncMobileLeads,
  reportMobileCall,
  linkCallToLead,
  getMobileCalls,
  mobileLogin,
  mobileRefreshToken,
  mobileRegisterDevice,
  updateMobilePushToken,
  mobileLogout,
  mobileRevokeDevice,
  uploadMobileRecording,
  updateMobileRecordingStatus,
  streamCallRecording,
  getMobilePolicy,
  setMobileRecordingSyncPause,
  setMobileAutoLeadPolicy,
  mobileHeartbeat,
  mobileDiagnostics,
} = mobileController
const { authenticate, requireAccountAdmin, requireTenantFeature } = require("../middleware/authMiddleware")
const { authenticateRecordingUpload } = require("../middleware/recordingAuthMiddleware")
const {
  authenticateDevice,
  checkAppVersion,
  mobileRateLimiter,
} = require("../middleware/deviceAuthMiddleware")
const {
  mobileLimiter,
  recordingUploadLimiter,
} = require("../middleware/rateLimiters")

const router = Router()

// App version check & domain-specific rate limiting across mobile endpoints (never double-throttled by dashboardLimiter)
router.use(checkAppVersion)
router.use((req, res, next) => {
  if (req.method === "PUT" && /\/calls\/[^/]+\/recording(?:\/|$)/.test(req.path)) {
    return next()
  }
  return mobileLimiter(req, res, (err) => {
    if (err) return next(err)
    return mobileRateLimiter(req, res, next)
  })
})

// Hybrid mobile auth middleware: routes device_access tokens to authenticateDevice (revocation + workspace checks)
// and standard user tokens to authenticate.
const authenticateAnyMobile = (req, res, next) => {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1]?.trim()
    try {
      const jwt = require("jsonwebtoken")
      const { getJwtSecret } = require("../middleware/authMiddleware")
      const decoded = jwt.verify(token, getJwtSecret())
      if (decoded && decoded.tokenType === "device_access") {
        return authenticateDevice(req, res, next)
      }
    } catch (_) {
      // Let standard authenticate handle invalid/expired tokens consistently
    }
    return authenticate(req, res, next)
  }
  return authenticate(req, res, next)
}

// ----------------------------------------------------
// Authentication Endpoints
// ----------------------------------------------------
// Unified login supporting both Android app contract and Phase 15 deviceUuid auth
router.post("/auth/login", (req, res, next) => {
  if (req.body && req.body.deviceUuid && typeof mobileController.login === "function") {
    return mobileController.login(req, res, next)
  }
  return mobileLogin(req, res, next)
})

// Unified refresh supporting both refresh contracts
router.post("/auth/refresh", (req, res, next) => {
  if (req.body && req.body.deviceUuid && typeof mobileController.refresh === "function") {
    return mobileController.refresh(req, res, next)
  }
  return mobileRefreshToken(req, res, next)
})

// Logout
router.post("/auth/logout", authenticateAnyMobile, (req, res, next) => {
  if (req.device && typeof mobileController.logout === "function") {
    return mobileController.logout(req, res, next)
  }
  return mobileLogout(req, res, next)
})

const requireMobileCallRecording = requireTenantFeature("callRecording", {
  message: "Android APK & Call Recording are available on the Professional plan.",
})

// ----------------------------------------------------
// Device Registration & Push Tokens
// ----------------------------------------------------
router.post("/devices/register", authenticate, requireMobileCallRecording, mobileRegisterDevice)
router.post("/devices/:deviceId/revoke", authenticate, requireMobileCallRecording, mobileRevokeDevice)
router.post("/push-token", authenticateAnyMobile, requireMobileCallRecording, (req, res, next) => {
  if (req.device && typeof mobileController.updatePushToken === "function") {
    return mobileController.updatePushToken(req, res, next)
  }
  return updateMobilePushToken(req, res, next)
})

// Phase 15 Device Status
router.get("/status", authenticateAnyMobile, requireMobileCallRecording, (req, res, next) => {
  if (typeof mobileController.getDeviceStatus === "function") {
    return mobileController.getDeviceStatus(req, res, next)
  }
  return res.status(200).json({ success: true, user: req.user, status: "ACTIVE" })
})

// ----------------------------------------------------
// Phase 5: Lead Delta Sync
// ----------------------------------------------------
router.get("/leads/sync", authenticateAnyMobile, requireMobileCallRecording, syncMobileLeads)
router.get("/leads", authenticateAnyMobile, requireMobileCallRecording, (req, res, next) => {
  if (req.device && typeof mobileController.syncLeads === "function") {
    return mobileController.syncLeads(req, res, next)
  }
  return syncMobileLeads(req, res, next)
})

// ----------------------------------------------------
// Phase 6: Call Reporting & History
// ----------------------------------------------------
router.post("/calls", authenticateAnyMobile, requireMobileCallRecording, (req, res, next) => {
  if (req.device && typeof mobileController.reportCall === "function") {
    return mobileController.reportCall(req, res, next)
  }
  return reportMobileCall(req, res, next)
})
router.patch("/calls/:callId/link-lead", authenticateAnyMobile, requireMobileCallRecording, linkCallToLead)
router.get("/calls", authenticateAnyMobile, requireMobileCallRecording, getMobileCalls)

// Phase 15: Recording Ticket
router.post("/calls/:id/recording-ticket", authenticateAnyMobile, requireMobileCallRecording, (req, res, next) => {
  if (typeof mobileController.getRecordingTicket === "function") {
    return mobileController.getRecordingTicket(req, res, next)
  }
  return res.status(200).json({ success: true, uploadTicket: "ticket_mock" })
})

// ----------------------------------------------------
// Phase 8: Call Recording Streaming Upload & Playback
// ----------------------------------------------------
router.post(
  "/calls/:callId/recording-status",
  authenticateAnyMobile,
  requireMobileCallRecording,
  updateMobileRecordingStatus,
)
router.put(
  "/calls/:callId/recording",
  recordingUploadLimiter,
  authenticateRecordingUpload,
  requireMobileCallRecording,
  uploadMobileRecording,
)
router.get("/calls/:callId/recording", authenticateAnyMobile, requireMobileCallRecording, streamCallRecording)

// ----------------------------------------------------
// Phase 9: Agency Privacy, Consent & DNR Policy
// ----------------------------------------------------
router.get("/policy", authenticateAnyMobile, requireMobileCallRecording, getMobilePolicy)
router.post("/policy/pause", authenticateAnyMobile, requireAccountAdmin, requireMobileCallRecording, setMobileRecordingSyncPause)
router.post("/policy/auto-lead", authenticateAnyMobile, requireAccountAdmin, requireMobileCallRecording, setMobileAutoLeadPolicy)

// ----------------------------------------------------
// Phase 11: Diagnostics & Health Heartbeat
// ----------------------------------------------------
router.post("/heartbeat", authenticate, requireMobileCallRecording, mobileHeartbeat)
router.post("/diagnostics", authenticate, requireMobileCallRecording, mobileDiagnostics)

module.exports = router
