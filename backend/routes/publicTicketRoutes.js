const express = require("express")
const ticketController = require("../controllers/ticketController")
const { publicTicketLimiter } = require("../middleware/rateLimiters")

const router = express.Router()

// Public branding/portal resolution (custom domain or slug, no user auth)
router.get("/config", ticketController.getPublicSupportConfig)

// Strict IP-based rate-limited public ticket creation endpoint
router.post("/", publicTicketLimiter, ticketController.createPublicTicket)

module.exports = router
