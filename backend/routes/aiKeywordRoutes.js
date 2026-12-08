const express = require("express")
const { authenticate, requireAccountAdmin, requireTenantFeature } = require("../middleware/authMiddleware")
const { checkDbConnection } = require("../db/connection")
const {
  generateKeywords,
  listKeywords,
  getKeywordById,
  updateKeyword,
  approveKeyword,
  rejectKeyword,
  bulkApproveKeywords,
  archiveKeyword,
  deleteKeyword,
} = require("../controllers/aiKeywordController")

const router = express.Router()

// All AI Keyword routes require active DB connection, valid JWT session, and Account Admin role
router.use(checkDbConnection)
router.use(authenticate)
router.use(requireAccountAdmin)

// Topic Generation & Bulk Operations
router.post("/generate", requireTenantFeature("aiCallSummary"), generateKeywords)
router.post("/bulk-approve", requireTenantFeature("aiCallSummary"), bulkApproveKeywords)

// Topic Listing & Individual Operations
router.get("/", listKeywords)
router.get("/:id", getKeywordById)
router.put("/:id", requireTenantFeature("aiCallSummary"), updateKeyword)
router.patch("/:id/approve", requireTenantFeature("aiCallSummary"), approveKeyword)
router.patch("/:id/reject", requireTenantFeature("aiCallSummary"), rejectKeyword)
router.patch("/:id/archive", requireTenantFeature("aiCallSummary"), archiveKeyword)
router.delete("/:id", requireTenantFeature("aiCallSummary"), deleteKeyword)

module.exports = router

