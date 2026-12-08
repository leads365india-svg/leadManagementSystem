const express = require("express")
const { authenticate, requireTenantFeature } = require("../middleware/authMiddleware")
const {
  getEmailConfigHandler,
  updateEmailConfigHandler,
  testEmailConnectionHandler,
} = require("../controllers/emailConfigController")

const router = express.Router()

router.use(authenticate)

router.get("/", getEmailConfigHandler)
router.put("/", requireTenantFeature("smtpIntegration"), updateEmailConfigHandler)
router.post("/test", requireTenantFeature("smtpIntegration"), testEmailConnectionHandler)

module.exports = router
