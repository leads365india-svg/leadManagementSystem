const { Router } = require("express")
const {
  getTicketStats,
  listTickets,
  createTicket,
  getTicketById,
  updateTicket,
  addTicketMessage,
  deleteTicket,
} = require("../controllers/ticketController")
const { authenticate, checkPermission } = require("../middleware/authMiddleware")

const router = Router()

// Enforce authentication on all support ticket endpoints
router.use(authenticate)

// Register /stats before /:id so Express never parses "stats" as an ID parameter
router.get("/stats", checkPermission("tickets.view"), getTicketStats)
router.get("/", checkPermission("tickets.view"), listTickets)
router.post("/", checkPermission("tickets.create"), createTicket)
router.get("/:id", checkPermission("tickets.view"), getTicketById)
router.patch("/:id", checkPermission("tickets.edit"), updateTicket)
router.post("/:id/messages", checkPermission("tickets.edit"), addTicketMessage)
router.delete("/:id", checkPermission("tickets.delete"), deleteTicket)

module.exports = router
