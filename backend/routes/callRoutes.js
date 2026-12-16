const express = require("express")
const rateLimit = require("express-rate-limit")
const {
  createCallLog,
  getCallLogs,
  getCallReportMetrics,
  getCallById,
  updateCallLog,
  listDevices,
  registerDevice,
  updateDeviceStatus,
  uploadCallRecording,
  playCallRecording,
  purgeRecordings,
  associateCallWithLead,
} = require("../controllers/callController")
const {
  uploadMobileRecording,
  streamCallRecording,
} = require("../controllers/mobileController")
const { authenticate, requireAccountAdmin, requireTenantFeature } = require("../middleware/authMiddleware")
const { authenticateRecordingUpload } = require("../middleware/recordingAuthMiddleware")
const {
  recordingUploadLimiter,
  getAuthenticatedRateKey,
  createRateLimitHandler,
} = require("../middleware/rateLimiters")

const router = express.Router()

// Dedicated limiter for call logging (scoped by tenantId:deviceId/userId)
const CALL_LOG_WINDOW_MS = 60 * 1000
const callLogLimiter = rateLimit({
  windowMs: CALL_LOG_WINDOW_MS, // 1 minute
  max: Number(process.env.CALL_LOG_RATE_LIMIT_MAX || 300),
  keyGenerator: (req) => getAuthenticatedRateKey(req, "call_log", { preferDevice: true }),
  standardHeaders: true,
  legacyHeaders: false,
  handler: createRateLimitHandler(
    "Too many call logging requests. Please try again shortly.",
    CALL_LOG_WINDOW_MS,
    "CALL_LOG_RATE_LIMITED"
  ),
})

const {
  ingestAudio,
  ingestCsv,
  getReviewQueue,
  matchCall,
  getStats: getIngestionStats,
} = require("../controllers/callIngestionController")

// Call Log Endpoints
router.post("/", authenticate, requireTenantFeature("callRecording"), callLogLimiter, createCallLog)
router.get("/metrics", authenticate, getCallReportMetrics)

// Phase 21: Call Ingestion (Manual Upload & Review Queue) Endpoints
router.post("/ingestion/audio", authenticate, requireTenantFeature("callRecording"), recordingUploadLimiter, ingestAudio)
router.post("/ingestion/csv", authenticate, requireTenantFeature("callRecording"), ingestCsv)
router.get("/ingestion/review", authenticate, getReviewQueue)
router.post("/ingestion/match", authenticate, requireTenantFeature("callRecording"), matchCall)
router.get("/ingestion/stats", authenticate, getIngestionStats)

router.get("/", authenticate, getCallLogs)
router.get("/:id", authenticate, getCallById)
router.patch("/:id", authenticate, requireTenantFeature("callRecording"), updateCallLog)
router.post("/:id/associate-lead", authenticate, requireTenantFeature("callRecording"), associateCallWithLead)

// Phase 16: Canonical Call Recording Upload & Streaming Playback Endpoints (supports Mongo _id & clientCallId)
router.put("/:callId/recording", recordingUploadLimiter, authenticateRecordingUpload, requireTenantFeature("callRecording"), uploadMobileRecording)
router.get("/:callId/recording", authenticate, requireTenantFeature("callRecording"), streamCallRecording)
router.post("/recordings/purge", authenticate, requireAccountAdmin, requireTenantFeature("callRecording"), purgeRecordings)

// Device Endpoints
router.get("/devices/all", authenticate, listDevices)
router.post("/devices", authenticate, requireTenantFeature("callRecording"), registerDevice)
router.patch("/devices/:id/status", authenticate, requireAccountAdmin, requireTenantFeature("callRecording"), updateDeviceStatus)

module.exports = router
