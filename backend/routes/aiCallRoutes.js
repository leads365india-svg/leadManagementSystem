const express = require("express")
const {
  triggerCallAnalysis,
  getCallStatus,
  getCallTranscript,
  getCallAnalysis,
  reprocessCall,
  listAnalyzedCalls,
  getDashboardMetrics,
  getUsageMetrics,
  getLinkedFollowUps,
  deleteCallAnalysis,
} = require("../controllers/aiCallController")
const { authenticate, requireAccountAdmin, requireTenantFeature } = require("../middleware/authMiddleware")

const router = express.Router()

// Dashboard & Usage Analytics
router.get("/dashboard", authenticate, getDashboardMetrics)
router.get("/usage", authenticate, getUsageMetrics)

// Analyzed Calls Listing with Pagination & Filters
router.get("/", authenticate, listAnalyzedCalls)

// Call-Specific Intelligence Operations
router.post("/:callId/analyze", authenticate, requireTenantFeature("aiCallSummary"), triggerCallAnalysis)
router.get("/:callId/status", authenticate, getCallStatus)
router.get("/:callId/transcript", authenticate, getCallTranscript)
router.get("/:callId/analysis", authenticate, getCallAnalysis)
router.get("/:callId/analysis/linked-followups", authenticate, getLinkedFollowUps)
router.delete("/:callId/analysis", authenticate, deleteCallAnalysis)
router.delete("/reports/:reportId", authenticate, deleteCallAnalysis)
router.delete("/analysis/:analysisId", authenticate, deleteCallAnalysis)
router.delete("/:callId", authenticate, deleteCallAnalysis)
router.post("/:callId/reprocess", authenticate, requireAccountAdmin, requireTenantFeature("aiCallSummary"), reprocessCall)

module.exports = router
