const { Router } = require("express")
const {
  login,
  trialSignup,
  trialHandoff,
  logout,
  getMe,
  getTenantInfo,
  getBranding,
  acceptInvite,
  resetPasswordWithToken,
  logoutAll,
} = require("../controllers/authController")
const { authenticate, optionalAuthenticate } = require("../middleware/authMiddleware")
const { authLimiter } = require("../middleware/rateLimiters")

const router = Router()

// GET /api/auth/branding?domain=crm.medical365.in (Public white-label branding)
router.get("/branding", getBranding)

// POST /api/auth/trial-signup (Public 15-day free trial registration)
router.post("/trial-signup", authLimiter, trialSignup)

// POST /api/auth/trial-handoff (Single-use 60s code exchange for cross-domain trial onboarding)
router.post("/trial-handoff", authLimiter, trialHandoff)

// POST /api/auth/login
router.post("/login", authLimiter, login)

// POST /api/auth/logout
router.post("/logout", optionalAuthenticate, logout)

// POST /api/auth/logout-all (Revoke all sessions)
router.post("/logout-all", authenticate, logoutAll)

// POST /api/auth/accept-invite (Invited staff set password)
router.post("/accept-invite", authLimiter, acceptInvite)

// POST /api/auth/reset-password (Reset password with one-time token)
router.post("/reset-password", authLimiter, resetPasswordWithToken)

// GET /api/auth/me
router.get("/me", authenticate, getMe)

// GET /api/auth/tenant-info?tenantId=ACC-XXXX
router.get("/tenant-info", getTenantInfo)

module.exports = router
