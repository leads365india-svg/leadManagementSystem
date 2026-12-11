process.env.NODE_ENV = "test"
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") })

const http = require("http")
const net = require("net")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const app = require("../start")
const { getJwtSecret } = require("../middleware/authMiddleware")
const Account = require("../models/Account")
const User = require("../models/User")
const AuditLog = require("../models/AuditLog")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const emailProvider = require("../services/emailProvider.service")
const { decrypt } = require("../utils/cryptoUtils")

let passed = 0
let failed = 0

function assert(condition, message) {
  if (condition) {
    console.log(`  [PASS] ${message}`)
    passed++
  } else {
    console.error(`  [FAIL] ${message}`)
    failed++
  }
}

function makeJwt(user) {
  return jwt.sign(
    {
      id: user._id.toString(),
      email: user.email,
      role: user.role,
      tenantId: user.tenantId,
      tokenVersion: user.tokenVersion || 1,
    },
    getJwtSecret(),
    { expiresIn: "1h" }
  )
}

async function httpJson(baseUrl, method, path, { body = null, token = null } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== null && method !== "GET" ? { body: JSON.stringify(body) } : {}),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

async function run() {
  console.log("==========================================================================")
  console.log("  EMAIL & SMTP PERSISTENCE, HYDRATION & TIMEOUT VERIFICATION")
  console.log("==========================================================================\n")

  // 1. Verify strict Nodemailer timeout constants
  assert(emailProvider.SMTP_TIMEOUTS.connectionTimeout === 8000, "SMTP connectionTimeout is 8000ms")
  assert(emailProvider.SMTP_TIMEOUTS.greetingTimeout === 8000, "SMTP greetingTimeout is 8000ms")
  assert(emailProvider.SMTP_TIMEOUTS.socketTimeout === 10000, "SMTP socketTimeout is 10000ms")

  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/leads365_test"
  await mongoose.connect(mongoUri)

  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  // Silent TCP blackhole server (accepts TCP connection and never sends SMTP greeting -> triggers greetingTimeout 8000ms)
  const blackholeServer = net.createServer((sock) => {
    sock.on("error", () => {})
  })
  await new Promise((resolve) => blackholeServer.listen(0, "127.0.0.1", resolve))
  const blackholePort = blackholeServer.address().port

  const stamp = Date.now()
  const tenantId = `VERIFY-SMTP-${stamp}`

  try {
    const admin = await User.create({
      tenantId,
      name: "SMTP Test Admin",
      email: `smtp.admin.${stamp}@verify.test`,
      password: "Password123!",
      role: "account_admin",
      status: "active",
    })

    await Account.create({
      accountId: tenantId,
      companyName: "SMTP Verify Corp",
      displayName: "SMTP Verify Corp",
      adminUserId: admin._id,
      adminName: admin.name,
      adminEmail: admin.email,
      status: "active",
      planSlug: "custom",
      subscriptionStatus: "active",
      customPlanLimits: {
        smtpIntegration: true,
      },
    })

    const token = makeJwt(admin)

    // 2. Unconfigured tenant -> POST /api/email-config/test must return HTTP 400 immediately
    const t0 = Date.now()
    const unconfTest = await httpJson(baseUrl, "POST", "/api/email-config/test", {
      token,
      body: { recipientEmail: "qa@verify.test" },
    })
    const unconfElapsed = Date.now() - t0
    assert(
      unconfTest.status === 400 &&
        String(unconfTest.data.error || "").includes("SMTP is not configured or disabled for this organization.") &&
        unconfElapsed < 5000,
      `Unconfigured tenant POST /api/email-config/test fails fast with HTTP 400 (status=${unconfTest.status}, elapsed=${unconfElapsed}ms)`
    )

    // 3. PUT /api/email-config with unreachable SMTP host saves immediately without blocking on verify()
    const tSave = Date.now()
    const putRes = await httpJson(baseUrl, "PUT", "/api/email-config", {
      token,
      body: {
        smtpHost: "127.0.0.1",
        smtpPort: blackholePort,
        smtpSecure: false,
        smtpUser: "team@medical365.in",
        smtpPassword: "SuperSecretAppPassword123",
        senderName: "Medical365 CRM",
        senderEmail: "sales@medical365.in",
        replyToEmail: "support@medical365.in",
        isActive: true,
      },
    })
    const saveDurationMs = Date.now() - tSave
    assert(putRes.status === 200 && putRes.data.success, "PUT /api/email-config saves cleanly")
    assert(saveDurationMs < 3000, `PUT /api/email-config does not block on live verify (${saveDurationMs}ms)`)

    const savedCfg = putRes.data.data?.config
    assert(
      savedCfg &&
        savedCfg.smtpHost === "127.0.0.1" &&
        savedCfg.host === "127.0.0.1" &&
        savedCfg.smtpPort === blackholePort &&
        savedCfg.port === blackholePort &&
        savedCfg.smtpSecure === false &&
        savedCfg.secure === false &&
        savedCfg.smtpUser === "team@medical365.in" &&
        savedCfg.username === "team@medical365.in" &&
        savedCfg.senderName === "Medical365 CRM" &&
        savedCfg.senderEmail === "sales@medical365.in" &&
        savedCfg.replyToEmail === "support@medical365.in" &&
        savedCfg.replyTo === "support@medical365.in" &&
        savedCfg.isActive === true &&
        savedCfg.enabled === true &&
        savedCfg.hasPassword === true &&
        savedCfg.hasPasswordConfigured === true &&
        !JSON.stringify(putRes.data).includes("SuperSecretAppPassword123") &&
        !savedCfg.smtpPasswordEncrypted,
      "PUT response exposes full non-secret config + aliases + hasPassword=true without leaking secret"
    )

    // 4. GET /api/email-config hydrates all saved fields identically on reload
    const getRes = await httpJson(baseUrl, "GET", "/api/email-config", { token })
    assert(getRes.status === 200 && getRes.data.success, "GET /api/email-config returns 200")
    const fetchedCfg = getRes.data.data?.config
    assert(
      fetchedCfg &&
        fetchedCfg.smtpHost === "127.0.0.1" &&
        fetchedCfg.smtpPort === blackholePort &&
        fetchedCfg.smtpUser === "team@medical365.in" &&
        fetchedCfg.senderName === "Medical365 CRM" &&
        fetchedCfg.senderEmail === "sales@medical365.in" &&
        fetchedCfg.replyToEmail === "support@medical365.in" &&
        fetchedCfg.isActive === true &&
        fetchedCfg.hasPassword === true &&
        getRes.data.data.smtpHost === "127.0.0.1" &&
        getRes.data.data.hasPassword === true,
      "GET /api/email-config hydrates both data.config and top-level data fields after save"
    )

    // Verify AES-256-GCM DB encryption + blank password preservation on subsequent PUT
    const putUpdateNoPwd = await httpJson(baseUrl, "PUT", "/api/email-config", {
      token,
      body: {
        senderName: "Medical365 Updated Name",
        senderEmail: "sales@medical365.in",
      },
    })
    assert(
      putUpdateNoPwd.status === 200 && putUpdateNoPwd.data.data.hasPassword === true,
      "PUT without password preserves existing encrypted password"
    )
    const dbDoc = await TenantEmailConfig.findOne({ tenantId }).setOptions({ skipTenantFilter: true }).lean()
    assert(
      dbDoc && decrypt(dbDoc.smtpPasswordEncrypted) === "SuperSecretAppPassword123",
      "Encrypted password in MongoDB decrypts accurately after subsequent PUT"
    )

    // 5. Blocked/blackholed SMTP port fails fast (~8s) with actionable message (well under 20s client timeout)
    const tBlackhole = Date.now()
    const blackholeRes = await httpJson(baseUrl, "POST", "/api/email-config/test", {
      token,
      body: { recipientEmail: "qa@verify.test" },
    })
    const blackholeElapsed = Date.now() - tBlackhole
    assert(
      blackholeRes.status >= 400 &&
        String(blackholeRes.data.error || "").includes(
          "SMTP port blocked or unreachable from server. Try port 2525 or an HTTP email provider like Brevo/SendGrid."
        ) &&
        blackholeElapsed >= 7500 &&
        blackholeElapsed < 13000,
      `Blocked SMTP greeting fails fast (~8s, observed ${blackholeElapsed}ms) with actionable port 2525 / Brevo / SendGrid hint`
    )

    // 6. Disabled SMTP (isActive: false) returns HTTP 400 immediately
    await httpJson(baseUrl, "PUT", "/api/email-config", {
      token,
      body: { isActive: false },
    })
    const disabledTestRes = await httpJson(baseUrl, "POST", "/api/email-config/test", {
      token,
      body: { recipientEmail: "qa@verify.test" },
    })
    assert(
      disabledTestRes.status === 400 &&
        String(disabledTestRes.data.error || "").includes("SMTP is not configured or disabled for this organization."),
      "Disabled SMTP (isActive=false) returns HTTP 400 immediately without fallback"
    )
  } finally {
    await Promise.all([
      TenantEmailConfig.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      AuditLog.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true, allowTenantPurge: true }),
      User.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      Account.deleteMany({ accountId: tenantId }).setOptions({ skipTenantFilter: true }),
    ])

    const [remCfg, remUsers, remAcc] = await Promise.all([
      TenantEmailConfig.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true }),
      Account.countDocuments({ accountId: tenantId }).setOptions({ skipTenantFilter: true }),
    ])

    assert(
      remCfg === 0 && remUsers === 0 && remAcc === 0,
      `Cleanup verified: 0 synthetic records remain (cfg=${remCfg}, users=${remUsers}, accounts=${remAcc})`
    )

    await new Promise((resolve) => blackholeServer.close(resolve))
    await new Promise((resolve) => server.close(resolve))
    await mongoose.disconnect()
  }

  console.log("\n==========================================================================")
  console.log(`  SUMMARY: ${passed} PASSED, ${failed} FAILED`)
  console.log("==========================================================================")
  if (failed > 0) process.exit(1)
}

run().catch((err) => {
  console.error("Verification fatal error:", err)
  process.exit(1)
})
