const express = require("express")
const multer = require("multer")
const { authenticate, requireAccountAdmin, requireTenantFeature } = require("../middleware/authMiddleware")
const { checkDbConnection } = require("../db/connection")
const {
  // Business Profile
  getBusinessProfile,
  updateBusinessProfile,
  // Products & Services
  listProducts,
  createProduct,
  getProductById,
  updateProduct,
  toggleProductStatus,
  archiveOrDeleteProduct,
  // AI Knowledge Sources
  listKnowledgeSources,
  getKnowledgeSourceById,
  getKnowledgeSourcePreview,
  uploadDocumentSource,
  addWebsiteSource,
  addManualSource,
  retryKnowledgeSource,
  deleteKnowledgeSource,
} = require("../controllers/aiKnowledgeController")

const router = express.Router()

// Multer memory storage configuration for document upload (25MB max)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB ceiling
  },
})

// All endpoints require active DB connection, valid authenticated tenant session, and Account Admin role
router.use(checkDbConnection)
router.use(authenticate)
router.use(requireAccountAdmin)

// 1. Business Profile routes
router.get("/profile", getBusinessProfile)
router.put("/profile", requireAccountAdmin, requireTenantFeature("aiCallSummary"), updateBusinessProfile)

// 2. Product and Service Library routes
router.get("/products", listProducts)
router.post("/products", requireAccountAdmin, requireTenantFeature("aiCallSummary"), createProduct)
router.get("/products/:id", getProductById)
router.put("/products/:id", requireAccountAdmin, requireTenantFeature("aiCallSummary"), updateProduct)
router.patch("/products/:id/status", requireAccountAdmin, requireTenantFeature("aiCallSummary"), toggleProductStatus)
router.delete("/products/:id", requireAccountAdmin, requireTenantFeature("aiCallSummary"), archiveOrDeleteProduct)

// 3. AI Knowledge Source routes
router.get("/sources", listKnowledgeSources)
router.get("/sources/:id", getKnowledgeSourceById)
router.get("/sources/:id/preview", getKnowledgeSourcePreview)
router.post("/sources/upload", requireAccountAdmin, requireTenantFeature("aiCallSummary"), upload.single("document"), uploadDocumentSource)
router.post("/sources/website", requireAccountAdmin, requireTenantFeature("aiCallSummary"), addWebsiteSource)
router.post("/sources/manual", requireAccountAdmin, requireTenantFeature("aiCallSummary"), addManualSource)
router.post("/sources/:id/retry", requireAccountAdmin, requireTenantFeature("aiCallSummary"), retryKnowledgeSource)
router.delete("/sources/:id", requireAccountAdmin, requireTenantFeature("aiCallSummary"), deleteKnowledgeSource)

module.exports = router
