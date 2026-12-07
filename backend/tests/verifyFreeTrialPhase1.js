const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const dotenv = require("dotenv")
const request = require("supertest")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const app = require("../start")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const Workspace = require("../models/Workspace")
const WorkspaceMembership = require("../models/WorkspaceMembership")
const Call = require("../models/Call")
const Job = require("../models/Job")
const AuditLog = require("../models/AuditLog")
const { getJwtSecret } = require("../middleware/authMiddleware")
const {
  TRIAL_DURATION_DAYS,
  evaluateAccountEntitlements,
  assertCanCreateTenantUser,
  isTenantFeatureEnabled,
} = require("../services/trialEntitlementService")
const {
  enqueueCallIntelligenceJob,
  processCallIntelligenceJob,
} = require("../services/aiCallProcessingPipeline")
const { processSpeechToText } = require("../services/aiSpeechToText.service")

const TS = Date.now()
const TEST_PREFIX = `trial_p1_${TS}`
const SUPER_ADMIN_EMAIL = `test_superadmin_${TS}@trialcheck.invalid`
const SIGNUP_EMAIL = `founder_${TS}@trialcheck.invalid`
const SIGNUP_EMAIL_2 = `founder2_${TS}@trialcheck.invalid`
const STAFF_EMAIL = `agent_${TS}@trialcheck.invalid`
const LEGACY_TENANT_ID = `TEST_LEGACY_ACT_${TS}`
const LEGACY_ADMIN_EMAIL = `legacy_${TS}@trialcheck.invalid`

// Deterministic unique 10-digit Indian-format test numbers using last 9 digits of timestamp
const tail9 = String(TS).slice(-9)
const SIGNUP_PHONE = `9${tail9}`
const LEGACY_PHONE = `8${tail9}`

const trackedTenantIds = new Set([LEGACY_TENANT_ID])
const trackedEmails = new Set([
  SUPER_ADMIN_EMAIL,
  SIGNUP_EMAIL,
  SIGNUP_EMAIL_2,
  STAFF_EMAIL,
  LEGACY_ADMIN_EMAIL,
])
let syntheticSuperAdminId = null

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    console.log(`  ✅ PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  ❌ FAIL: ${name} -> ${err.stack || err.message}`)
    failed++
  }
}

function signToken(userDoc) {
  return jwt.sign(
    {
      id: userDoc._id.toString(),
      email: userDoc.email,
      role: userDoc.role,
      tenantId: userDoc.tenantId || null,
      tokenVersion: userDoc.tokenVersion || 1,
    },
    getJwtSecret(),
    { expiresIn: "1h" },
  )
}

async function cleanupTestData() {
  const tenantIds = Array.from(trackedTenantIds).filter(Boolean)
  const emails = Array.from(trackedEmails).filter(Boolean)

  const tenantFilter = tenantIds.length > 0 ? { tenantId: { $in: tenantIds } } : { _id: null }
  const accountFilter = tenantIds.length > 0 ? { accountId: { $in: tenantIds } } : { _id: null }

  await Promise.all([
    Job.collection.deleteMany(tenantFilter),
    Call.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    WorkspaceMembership.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Workspace.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Account.deleteMany({
      $or: [accountFilter, ...(emails.length > 0 ? [{ adminEmail: { $in: emails } }] : [])],
    }),
    User.deleteMany({
      $or: [
        tenantFilter,
        ...(emails.length > 0 ? [{ email: { $in: emails } }] : []),
        ...(syntheticSuperAdminId ? [{ _id: syntheticSuperAdminId }] : []),
      ],
    }),
  ])
}

async function run() {
  console.log("🚀 Connecting to MongoDB Atlas for Free Trial Phase 1 Verification...")
  await connectDB()
  if (mongoose.connection.readyState !== 1) {
    throw new Error("Database connection failed")
  }

  let trialTenantId = null
  let trialToken = null
  let trialAdminUser = null
  let trialCall = null

  try {
    // Prepare isolated synthetic Super Admin for admin endpoint tests
    const superAdminUser = await new User({
      name: "Test Super Admin",
      email: SUPER_ADMIN_EMAIL,
      password: "Password123!",
      role: "super_admin",
      tenantId: null,
      status: "active",
      isActive: true,
      tokenVersion: 1,
    }).save()
    syntheticSuperAdminId = superAdminUser._id
    const superAdminToken = signToken(superAdminUser)

    console.log("\n[1] Entitlement Evaluator & Legacy Account Safety Rule")
    await check("Legacy Account without trial fields defaults to unrestricted active entitlements", () => {
      const legacyDoc = {
        accountId: LEGACY_TENANT_ID,
        companyName: "Existing Live Tenant",
        status: "active",
      }
      const ent = evaluateAccountEntitlements(legacyDoc)
      assert.strictEqual(ent.planType, "active")
      assert.strictEqual(ent.subscriptionStatus, "active")
      assert.strictEqual(ent.isTrial, false)
      assert.strictEqual(ent.isTrialing, false)
      assert.strictEqual(ent.isTrialExpired, false)
      assert.strictEqual(ent.isActivePaid, true)
      assert.strictEqual(ent.maxUsers, 0)
      assert.strictEqual(ent.features.aiCallSummary, true)
    })

    await check("Trial Account evaluates 15-day window and detects expiry accurately", () => {
      const start = new Date("2026-01-01T00:00:00.000Z")
      const end = new Date(start.getTime() + TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000)
      const trialDoc = {
        planType: "trial",
        subscriptionStatus: "trialing",
        trialStartsAt: start,
        trialEndsAt: end,
        planLimits: { maxUsers: 1 },
        planFeatures: { aiCallSummary: false },
        status: "active",
      }

      const activeEnt = evaluateAccountEntitlements(trialDoc, new Date("2026-01-05T00:00:00.000Z"))
      assert.strictEqual(activeEnt.isTrial, true)
      assert.strictEqual(activeEnt.isTrialing, true)
      assert.strictEqual(activeEnt.isTrialExpired, false)
      assert.strictEqual(activeEnt.daysRemaining, 11)
      assert.strictEqual(activeEnt.maxUsers, 1)
      assert.strictEqual(activeEnt.features.aiCallSummary, false)

      const expiredEnt = evaluateAccountEntitlements(trialDoc, new Date(end.getTime() + 1000))
      assert.strictEqual(expiredEnt.isTrialing, false)
      assert.strictEqual(expiredEnt.isTrialExpired, true)
      assert.strictEqual(expiredEnt.subscriptionStatus, "expired")
      assert.strictEqual(expiredEnt.daysRemaining, 0)
    })

    console.log("\n[2] Public Trial Signup, CORS, Honeypot & Handoff (POST /api/auth/trial-signup)")
    let trialHandoffCode = null

    await check("Cross-origin OPTIONS & honeypot rejection on /api/auth/trial-signup", async () => {
      const externalOrigin = "https://marketing-site.example.com"
      const preflight = await request(app)
        .options("/api/auth/trial-signup")
        .set("Origin", externalOrigin)
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "Content-Type")

      assert.strictEqual(preflight.status, 204)
      assert.ok(
        preflight.headers["access-control-allow-origin"],
        `Missing Access-Control-Allow-Origin on OPTIONS: ${JSON.stringify(preflight.headers)}`,
      )

      const botWebsite = await request(app)
        .post("/api/auth/trial-signup")
        .set("Origin", externalOrigin)
        .send({
          name: "Bot User",
          companyName: "Bot Corp",
          email: `bot_${TS}@trialcheck.invalid`,
          phone: `6${tail9}`,
          password: "Password123!",
          website: "https://spam.example.com",
        })
      assert.strictEqual(botWebsite.status, 400)

      const botFax = await request(app)
        .post("/api/auth/trial-signup")
        .set("Origin", externalOrigin)
        .send({
          name: "Bot Fax",
          companyName: "Bot Corp",
          email: `botfax_${TS}@trialcheck.invalid`,
          phone: `6${tail9}`,
          password: "Password123!",
          fax: "12345",
        })
      assert.strictEqual(botFax.status, 400)

      const botUserCount = await User.countDocuments({
        email: { $in: [`bot_${TS}@trialcheck.invalid`, `botfax_${TS}@trialcheck.invalid`] },
      })
      assert.strictEqual(botUserCount, 0)
    })

    await check("Rejects invalid trial signup payloads (weak password / bad phone)", async () => {
      const badPw = await request(app)
        .post("/api/auth/trial-signup")
        .send({
          name: "Test User",
          companyName: "Test Corp",
          email: SIGNUP_EMAIL,
          phone: SIGNUP_PHONE,
          password: "short",
        })
      assert.strictEqual(badPw.status, 400)

      const badPhone = await request(app)
        .post("/api/auth/trial-signup")
        .send({
          name: "Test User",
          companyName: "Test Corp",
          email: SIGNUP_EMAIL,
          phone: "123",
          password: "Password123!",
        })
      assert.strictEqual(badPhone.status, 400)
    })

    await check("Provisions trial Account, default Workspace, Roles, User, handoffCode & AuditLog cleanly", async () => {
      const externalOrigin = "https://marketing-site.example.com"
      const res = await request(app)
        .post("/api/auth/trial-signup")
        .set("Origin", externalOrigin)
        .send({
          name: "Trial Founder",
          companyName: `TrialCo ${TEST_PREFIX}`,
          email: SIGNUP_EMAIL,
          phone: SIGNUP_PHONE,
          password: "Password123!",
        })

      assert.strictEqual(res.status, 201, `Unexpected status ${res.status}: ${JSON.stringify(res.body)}`)
      assert.strictEqual(res.body.success, true)
      assert.ok(res.headers["access-control-allow-origin"], "Expected CORS header on POST /api/auth/trial-signup")
      assert.ok(res.body.data.token, "JWT token missing")
      assert.ok(res.body.data.handoffCode, "60s handoffCode missing")
      assert.ok(res.body.data.user, "User payload missing")
      assert.ok(res.body.data.accountEntitlements, "accountEntitlements missing")

      trialToken = res.body.data.token
      trialHandoffCode = res.body.data.handoffCode
      trialTenantId = res.body.data.user.tenantId
      trackedTenantIds.add(trialTenantId)

      assert.ok(trialTenantId && trialTenantId.startsWith("ACC-"), `Invalid accountId: ${trialTenantId}`)
      assert.strictEqual(res.body.data.user.role, "account_admin")
      assert.strictEqual(res.body.data.accountEntitlements.planType, "trial")
      assert.strictEqual(res.body.data.accountEntitlements.subscriptionStatus, "trialing")
      assert.strictEqual(res.body.data.accountEntitlements.isTrial, true)
      assert.strictEqual(res.body.data.accountEntitlements.isTrialing, true)
      assert.strictEqual(res.body.data.accountEntitlements.isTrialExpired, false)
      assert.strictEqual(res.body.data.accountEntitlements.maxUsers, 1)
      assert.strictEqual(res.body.data.accountEntitlements.features.aiCallSummary, false)
      assert.ok(
        res.body.data.accountEntitlements.daysRemaining >= 14 &&
          res.body.data.accountEntitlements.daysRemaining <= 15,
      )

      const [accountDoc, userDoc, workspaceDoc, rolesCount, membershipDoc, auditDoc] = await Promise.all([
        Account.findOne({ accountId: trialTenantId }).lean(),
        User.findOne({ tenantId: trialTenantId, email: SIGNUP_EMAIL }).lean(),
        Workspace.findOne({ tenantId: trialTenantId, isDefault: true }).setOptions({ skipTenantFilter: true }).lean(),
        Role.countDocuments({ tenantId: trialTenantId }).setOptions({ skipTenantFilter: true }),
        WorkspaceMembership.findOne({ tenantId: trialTenantId }).setOptions({ skipTenantFilter: true }).lean(),
        AuditLog.collection.findOne({ tenantId: trialTenantId, action: "trial.signup" }),
      ])

      trialAdminUser = userDoc
      assert.ok(accountDoc && accountDoc.planType === "trial")
      assert.ok(userDoc && userDoc.role === "account_admin" && userDoc.roleId)
      assert.ok(workspaceDoc && workspaceDoc.isDefault === true)
      assert.ok(rolesCount >= 4, `Expected seeded system roles, got ${rolesCount}`)
      assert.ok(membershipDoc && membershipDoc.role === "workspace_admin")
      assert.ok(auditDoc, "Expected trial.signup audit log entry")
    })

    await check("POST /api/auth/trial-handoff exchanges single-use code (200) and rejects replay (400)", async () => {
      const missingRes = await request(app).post("/api/auth/trial-handoff").send({})
      assert.strictEqual(missingRes.status, 400)
      assert.strictEqual(missingRes.body.code, "INVALID_OR_EXPIRED_HANDOFF")

      const handoffRes = await request(app)
        .post("/api/auth/trial-handoff")
        .send({ code: trialHandoffCode })
      assert.strictEqual(handoffRes.status, 200, `Unexpected status ${handoffRes.status}: ${JSON.stringify(handoffRes.body)}`)
      assert.strictEqual(handoffRes.body.success, true)
      assert.ok(handoffRes.body.data.token)
      assert.ok(handoffRes.body.data.user && handoffRes.body.data.user.tenantId === trialTenantId)
      assert.ok(handoffRes.body.data.accountEntitlements && handoffRes.body.data.accountEntitlements.isTrialing === true)
      const setCookies = handoffRes.headers["set-cookie"] || []
      assert.ok(setCookies.some((c) => c.startsWith("client_token=")), "Expected client_token cookie from trial-handoff")

      const replayRes = await request(app)
        .post("/api/auth/trial-handoff")
        .send({ code: trialHandoffCode })
      assert.strictEqual(replayRes.status, 400)
      assert.strictEqual(replayRes.body.code, "INVALID_OR_EXPIRED_HANDOFF")
    })

    await check("Duplicate email returns 409 EMAIL_EXISTS and duplicate phone returns 409 PHONE_EXISTS", async () => {
      const dupEmail = await request(app)
        .post("/api/auth/trial-signup")
        .send({
          name: "Duplicate Email",
          companyName: `DupEmail ${TEST_PREFIX}`,
          email: SIGNUP_EMAIL,
          phone: `7${tail9}`,
          password: "Password123!",
        })
      assert.strictEqual(dupEmail.status, 409)
      assert.strictEqual(dupEmail.body.code, "EMAIL_EXISTS")

      const dupPhone = await request(app)
        .post("/api/auth/trial-signup")
        .send({
          name: "Duplicate Phone",
          companyName: `DupPhone ${TEST_PREFIX}`,
          email: SIGNUP_EMAIL_2,
          phone: `+91-${SIGNUP_PHONE}`,
          password: "Password123!",
        })
      assert.strictEqual(dupPhone.status, 409)
      assert.strictEqual(dupPhone.body.code, "PHONE_EXISTS")
    })

    await check("POST /api/auth/login and GET /api/auth/me include accountEntitlements", async () => {
      const loginRes = await request(app)
        .post("/api/auth/login")
        .send({ email: SIGNUP_EMAIL, password: "Password123!" })
      assert.strictEqual(loginRes.status, 200)
      assert.ok(loginRes.body.data.accountEntitlements)
      assert.strictEqual(loginRes.body.data.accountEntitlements.planType, "trial")
      assert.strictEqual(loginRes.body.data.accountEntitlements.maxUsers, 1)

      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${trialToken}`)
      assert.strictEqual(meRes.status, 200)
      assert.ok(meRes.body.data.accountEntitlements)
      assert.strictEqual(meRes.body.data.accountEntitlements.isTrialing, true)
    })

    console.log("\n[3] Single-User Seat Cap & Inactive User Reactivation Guard")
    await check("POST /api/staff is blocked with 403 TRIAL_USER_LIMIT_REACHED on trial account", async () => {
      const res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${trialToken}`)
        .send({
          name: "Second User",
          email: STAFF_EMAIL,
          role: "agent",
          password: "Password123!",
        })

      assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`)
      assert.strictEqual(res.body.code, "TRIAL_USER_LIMIT_REACHED")
      assert.strictEqual(res.body.details.maxUsers, 1)
      assert.strictEqual(res.body.details.currentUsers, 1)
    })

    let inactiveStaffId = null
    await check("Reactivating an inactive staff user is also blocked with 403 TRIAL_USER_LIMIT_REACHED", async () => {
      const inactiveUser = await new User({
        name: "Suspended Staff",
        email: STAFF_EMAIL,
        password: "Password123!",
        role: "agent",
        tenantId: trialTenantId,
        status: "suspended",
        isActive: false,
      }).save()
      inactiveStaffId = inactiveUser._id.toString()

      const patchRes = await request(app)
        .patch(`/api/staff/${inactiveStaffId}/deactivate`)
        .set("Authorization", `Bearer ${trialToken}`)
        .send({})
      assert.strictEqual(patchRes.status, 403)
      assert.strictEqual(patchRes.body.code, "TRIAL_USER_LIMIT_REACHED")

      const putRes = await request(app)
        .put(`/api/staff/${inactiveStaffId}`)
        .set("Authorization", `Bearer ${trialToken}`)
        .send({ isActive: true, status: "active" })
      assert.strictEqual(putRes.status, 403)
      assert.strictEqual(putRes.body.code, "TRIAL_USER_LIMIT_REACHED")
    })

    console.log("\n[4] AI Call Summary Feature Gate During Trial")
    await check("Manual AI analyze/reprocess, pipeline, and STT all block/skip for trial accounts without calling Gemini", async () => {
      trialCall = await new Call({
        tenantId: trialTenantId,
        agentId: trialAdminUser._id,
        phoneNumber: "9876543210",
        normalizedPhone: "9876543210",
        callType: "OUTBOUND",
        durationSeconds: 45,
        hasRecording: true,
        recording: {
          status: "stored",
          provider: "imagekit",
          duration: 45,
          sizeBytes: 12000,
          imagekitUrl: "https://ik.imagekit.io/demo/trial-test.mp3",
        },
        startedAt: new Date(),
      }).save()

      const analyzeRes = await request(app)
        .post(`/api/ai-calls/${trialCall._id}/analyze`)
        .set("Authorization", `Bearer ${trialToken}`)
        .send({})
      assert.strictEqual(analyzeRes.status, 403)
      assert.strictEqual(analyzeRes.body.code, "FEATURE_LOCKED_TRIAL")

      const reprocessRes = await request(app)
        .post(`/api/ai-calls/${trialCall._id}/reprocess`)
        .set("Authorization", `Bearer ${trialToken}`)
        .send({})
      assert.strictEqual(reprocessRes.status, 403)
      assert.strictEqual(reprocessRes.body.code, "FEATURE_LOCKED_TRIAL")

      let geminiCalled = false
      const failIfCalledClient = async () => {
        geminiCalled = true
        throw new Error("Gemini API must never be called for trial tenant!")
      }

      const enqueueRes = await enqueueCallIntelligenceJob({
        callId: trialCall._id,
        tenantId: trialTenantId,
      })
      assert.strictEqual(enqueueRes.enqueued, false)
      assert.strictEqual(enqueueRes.skipped, true)
      assert.strictEqual(enqueueRes.reason, "skipped_trial_limit")

      const jobRes = await processCallIntelligenceJob({
        payload: {
          callId: trialCall._id.toString(),
          tenantId: trialTenantId,
          httpClient: failIfCalledClient,
        },
      })
      assert.strictEqual(jobRes.completed, true)
      assert.strictEqual(jobRes.skipped, true)
      assert.strictEqual(jobRes.reason, "skipped_trial_limit")
      assert.strictEqual(geminiCalled, false)

      const updatedCall = await Call.findById(trialCall._id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(updatedCall.metadata?.aiAnalysisStatus, "skipped_trial_limit")

      await assert.rejects(
        () =>
          processSpeechToText({
            call: trialCall,
            audioBuffer: Buffer.from("fake-mp3"),
            apiKey: "dummy-key",
            httpClient: failIfCalledClient,
          }),
        (err) => err.code === "FEATURE_LOCKED_TRIAL" && err.status === 403,
      )
      assert.strictEqual(geminiCalled, false)

      const enqueuedJobs = await Job.countDocuments({
        tenantId: trialTenantId,
        "payload.callId": trialCall._id.toString(),
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(enqueuedJobs, 0)
    })

    console.log("\n[5] 15-Day Expiry Lock (402 TRIAL_EXPIRED + /auth/me & /auth/logout exemption)")
    await check("Expired trial blocks CRM routes with 402 TRIAL_EXPIRED while allowing /auth/me & /auth/logout", async () => {
      await Account.updateOne(
        { accountId: trialTenantId },
        { $set: { trialEndsAt: new Date(Date.now() - 60 * 1000) } },
      )

      const leadsRes = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${trialToken}`)
      assert.strictEqual(leadsRes.status, 402, `Expected 402, got ${leadsRes.status}: ${JSON.stringify(leadsRes.body)}`)
      assert.strictEqual(leadsRes.body.code, "TRIAL_EXPIRED")

      const staffRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${trialToken}`)
        .send({ name: "Blocked", email: STAFF_EMAIL, role: "agent" })
      assert.strictEqual(staffRes.status, 402)
      assert.strictEqual(staffRes.body.code, "TRIAL_EXPIRED")

      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${trialToken}`)
      assert.strictEqual(meRes.status, 200)
      assert.strictEqual(meRes.body.data.accountEntitlements.isTrialExpired, true)
      assert.strictEqual(meRes.body.data.accountEntitlements.subscriptionStatus, "expired")

      const logoutRes = await request(app)
        .post("/api/auth/logout")
        .set("Authorization", `Bearer ${trialToken}`)
      assert.strictEqual(logoutRes.status, 200)
    })

    console.log("\n[6] Super Admin Extend & Activate Trial + Post-Activation Unlock")
    await check("Non-super-admin cannot call Super Admin trial-status endpoint", async () => {
      // Create fresh active trial check? Expired returns 402 before requireSuperAdmin, or use legacy active user for 403 check below.
      const unauthRes = await request(app)
        .patch(`/api/super-admin/accounts/${trialTenantId}/trial-status`)
        .send({ action: "activate" })
      assert.strictEqual(unauthRes.status, 401)
    })

    await check("Super Admin extends expired trial -> unlocks CRM routes while keeping maxUsers=1", async () => {
      const extRes = await request(app)
        .patch(`/api/super-admin/accounts/${trialTenantId}/trial-status`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ action: "extend_trial", extendDays: 10, notes: "Extended 10 days for demo" })

      assert.strictEqual(extRes.status, 200, `Unexpected status ${extRes.status}: ${JSON.stringify(extRes.body)}`)
      assert.strictEqual(extRes.body.data.account.planType, "trial")
      assert.strictEqual(extRes.body.data.account.subscriptionStatus, "trialing")
      assert.strictEqual(extRes.body.data.accountEntitlements.isTrialExpired, false)
      assert.ok(extRes.body.data.accountEntitlements.daysRemaining >= 9)

      const leadsAfterExtend = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${trialToken}`)
      assert.strictEqual(leadsAfterExtend.status, 200)

      // Trial user limit still enforced
      const stillLimited = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${trialToken}`)
        .send({ name: "Still Limited", email: `still_${STAFF_EMAIL}`, role: "agent" })
      assert.strictEqual(stillLimited.status, 403)
      assert.strictEqual(stillLimited.body.code, "TRIAL_USER_LIMIT_REACHED")
    })

    await check("Super Admin activates account via /api/superadmin alias -> unlocks multi-user & AI Call Summary", async () => {
      const actRes = await request(app)
        .patch(`/api/superadmin/accounts/${trialTenantId}/trial-status`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ action: "activate", notes: "Paid annual activation" })

      assert.strictEqual(actRes.status, 200, `Unexpected status ${actRes.status}: ${JSON.stringify(actRes.body)}`)
      assert.strictEqual(actRes.body.data.account.planType, "active")
      assert.strictEqual(actRes.body.data.account.subscriptionStatus, "active")
      assert.strictEqual(actRes.body.data.account.trialNotes, "Paid annual activation")
      assert.ok(actRes.body.data.account.activatedAt)
      assert.strictEqual(actRes.body.data.accountEntitlements.isActivePaid, true)
      assert.strictEqual(actRes.body.data.accountEntitlements.maxUsers, 0)
      assert.strictEqual(actRes.body.data.accountEntitlements.features.aiCallSummary, true)

      // 1. Reactivating inactive staff member now succeeds!
      const reactivateRes = await request(app)
        .patch(`/api/staff/${inactiveStaffId}/deactivate`)
        .set("Authorization", `Bearer ${trialToken}`)
        .send({})
      assert.strictEqual(reactivateRes.status, 200, `Expected 200, got ${reactivateRes.status}: ${JSON.stringify(reactivateRes.body)}`)

      // 2. Creating additional staff member now succeeds!
      const extraStaffEmail = `extra_${STAFF_EMAIL}`
      trackedEmails.add(extraStaffEmail)
      const createStaffRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${trialToken}`)
        .send({
          name: "New Unlocked Agent",
          email: extraStaffEmail,
          role: "agent",
          password: "Password123!",
        })
      assert.strictEqual(createStaffRes.status, 201, `Expected 201, got ${createStaffRes.status}: ${JSON.stringify(createStaffRes.body)}`)

      // 3. AI Call Summary feature is now unlocked!
      assert.strictEqual(await isTenantFeatureEnabled(trialTenantId, "aiCallSummary"), true)
      const analyzeUnlockedRes = await request(app)
        .post(`/api/ai-calls/${trialCall._id}/analyze`)
        .set("Authorization", `Bearer ${trialToken}`)
        .send({ force: true })
      assert.strictEqual(analyzeUnlockedRes.status, 202, `Expected 202, got ${analyzeUnlockedRes.status}: ${JSON.stringify(analyzeUnlockedRes.body)}`)

      // 4. Verify AuditLogs exist for trial.extend and trial.activate
      const [extendLog, activateLog] = await Promise.all([
        AuditLog.collection.findOne({ tenantId: trialTenantId, action: "trial.extend" }),
        AuditLog.collection.findOne({ tenantId: trialTenantId, action: "trial.activate" }),
      ])
      assert.ok(extendLog, "Expected trial.extend audit log")
      assert.ok(activateLog, "Expected trial.activate audit log")
    })

    console.log("\n[7] Existing Legacy Atlas Account Zero-Impact Verification")
    await check("Legacy Account inserted without trial fields in DB retains unrestricted CRM + multi-user + AI access", async () => {
      const legacyAdmin = await new User({
        name: "Legacy Admin",
        email: LEGACY_ADMIN_EMAIL,
        password: "Password123!",
        role: "account_admin",
        tenantId: LEGACY_TENANT_ID,
        status: "active",
        isActive: true,
        tokenVersion: 1,
      }).save()

      // Insert raw Account document omitting all new Phase 1 fields to simulate pre-existing Atlas records
      await Account.collection.insertOne({
        accountId: LEGACY_TENANT_ID,
        companyName: `LegacyCo ${TEST_PREFIX}`,
        displayName: `LegacyCo ${TEST_PREFIX}`,
        slug: `legacyco-${TS}`,
        adminUserId: legacyAdmin._id,
        adminName: legacyAdmin.name,
        adminEmail: LEGACY_ADMIN_EMAIL,
        contactNumber: LEGACY_PHONE,
        status: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      })

      await Role.ensureTenantRoles(LEGACY_TENANT_ID)
      const legacyToken = signToken(legacyAdmin)

      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${legacyToken}`)
      assert.strictEqual(meRes.status, 200)
      assert.strictEqual(meRes.body.data.accountEntitlements.planType, "active")
      assert.strictEqual(meRes.body.data.accountEntitlements.isActivePaid, true)
      assert.strictEqual(meRes.body.data.accountEntitlements.maxUsers, 0)
      assert.strictEqual(meRes.body.data.accountEntitlements.features.aiCallSummary, true)

      const leadsRes = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${legacyToken}`)
      assert.strictEqual(leadsRes.status, 200)

      const seatCheck = await assertCanCreateTenantUser({ tenantId: LEGACY_TENANT_ID, additionalUsers: 5 })
      assert.strictEqual(seatCheck.allowed, true)
      assert.strictEqual(seatCheck.maxUsers, 0)

      assert.strictEqual(await isTenantFeatureEnabled(LEGACY_TENANT_ID, "aiCallSummary"), true)

      // Non-super-admin active user gets 403 on Super Admin endpoint
      const forbiddenRes = await request(app)
        .patch(`/api/super-admin/accounts/${LEGACY_TENANT_ID}/trial-status`)
        .set("Authorization", `Bearer ${legacyToken}`)
        .send({ action: "activate" })
      assert.strictEqual(forbiddenRes.status, 403)
    })
  } finally {
    console.log("\n🧹 Cleaning up synthetic test records from Atlas...")
    await cleanupTestData()

    // Verify 0 leftover synthetic records
    const tenantIds = Array.from(trackedTenantIds)
    const remainingAccounts = await Account.countDocuments({ accountId: { $in: tenantIds } })
    const remainingUsers = await User.countDocuments({ email: { $in: Array.from(trackedEmails) } })
    console.log(`🔍 Post-cleanup verification: accounts=${remainingAccounts}, users=${remainingUsers}`)

    await mongoose.disconnect()
  }

  console.log(`\n📊 Summary: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    process.exit(1)
  }
  process.exit(0)
}

run().catch((err) => {
  console.error("❌ Fatal error in verifyFreeTrialPhase1:", err)
  process.exit(1)
})
