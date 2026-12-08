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
const SubscriptionPlan = require("../models/SubscriptionPlan")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const Workspace = require("../models/Workspace")
const WorkspaceMembership = require("../models/WorkspaceMembership")
const Call = require("../models/Call")
const Lead = require("../models/Lead")
const Job = require("../models/Job")
const AuditLog = require("../models/AuditLog")
const { getJwtSecret } = require("../middleware/authMiddleware")
const { ensureDefaultSubscriptionPlansAndMigrateTenants } = require("../services/subscriptionPlanSeedService")

const TS = Date.now()
const SUPER_ADMIN_EMAIL = `audit_sa_${TS}@auditcheck.invalid`
const TRIAL_ADMIN_EMAIL = `audit_trial_${TS}@auditcheck.invalid`
const ADMIN2_EMAIL = `audit_admin2_${TS}@auditcheck.invalid`
const EXTRA_ADMIN_EMAIL = `audit_extra_admin_${TS}@auditcheck.invalid`
const CUSTOM_ACC_EMAIL = `audit_custom_${TS}@auditcheck.invalid`
const STAFF_EMAILS = [1, 2, 3, 4, 5].map((n) => `audit_staff${n}_${TS}@auditcheck.invalid`)
const TRIAL_PHONE = `9${String(TS).slice(-9)}`
const CUSTOM_PHONE = `8${String(TS).slice(-9)}`

const trackedTenantIds = new Set()
const trackedEmails = new Set([
  SUPER_ADMIN_EMAIL,
  TRIAL_ADMIN_EMAIL,
  ADMIN2_EMAIL,
  EXTRA_ADMIN_EMAIL,
  CUSTOM_ACC_EMAIL,
  ...STAFF_EMAILS,
])
let syntheticSuperAdminId = null

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    console.log(`  PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  FAIL: ${name} -> ${err.stack || err.message}`)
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
    Lead.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    WorkspaceMembership.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Workspace.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    mongoose.connection.collection("devices").deleteMany(tenantFilter),
    mongoose.connection.collection("donotrecordrules").deleteMany(tenantFilter),
    mongoose.connection.collection("emailconfigs").deleteMany(tenantFilter),
    mongoose.connection.collection("aibusinessprofiles").deleteMany(tenantFilter),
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
  console.log("Connecting to MongoDB Atlas for Full E2E Subscription Pipeline Audit...")
  await connectDB()
  if (mongoose.connection.readyState !== 1) {
    throw new Error("Database connection failed")
  }

  let tenantId = null
  let customTenantId = null
  let tenantAdminId = null
  let tenantAdminToken = null
  let handoffCode = null
  let trialCallId = null
  let baselineCustomCount = 0
  let baselineStandardCount = 0

  try {
    console.log("\n[Step A] Plans & Legacy Migration")
    await check("Seed plans, migrate legacy tenants, and verify GET /api/superadmin/plans counts", async () => {
      await ensureDefaultSubscriptionPlansAndMigrateTenants()

      baselineCustomCount = await Account.countDocuments({
        isDeleted: { $ne: true },
        planType: { $ne: "trial" },
        $or: [{ planSlug: "custom" }, { planSlug: null }, { planSlug: "" }],
      })
      baselineStandardCount = await Account.countDocuments({
        isDeleted: { $ne: true },
        planType: { $ne: "trial" },
        planSlug: "standard",
      })

      const superAdminUser = await new User({
        name: "E2E Audit Super Admin",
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

      const plansRes = await request(app)
        .get("/api/superadmin/plans")
        .set("Authorization", `Bearer ${superAdminToken}`)

      assert.strictEqual(plansRes.status, 200, `Expected 200 on /plans, got ${plansRes.status}`)
      const planMap = Object.fromEntries((plansRes.body.plans || []).map((p) => [p.slug, p]))
      assert(planMap.standard && planMap.standard.priceMonthly === 500, "Standard plan ₹500 missing")
      assert(planMap.professional && planMap.professional.priceMonthly === 1000, "Professional plan ₹1000 missing")
      assert(planMap.custom && planMap.custom.priceMonthly === 0, "Custom plan ₹0 missing")
      assert.strictEqual(
        planMap.custom.tenantCount,
        baselineCustomCount,
        `Custom tenantCount mismatch: got ${planMap.custom.tenantCount}, expected ${baselineCustomCount}`,
      )
      console.log(`    INFO: Custom active tenants verified = ${planMap.custom.tenantCount}`)
    })

    const superAdminToken = signToken(await User.findById(syntheticSuperAdminId).lean())

    console.log("\n[Step B] Website Free Trial Signup -> Handoff -> Auth/Me")
    await check("POST /api/auth/trial-signup -> /trial-handoff -> single-use lock -> GET /api/auth/me", async () => {
      const signupRes = await request(app).post("/api/auth/trial-signup").send({
        name: "Audit Trial Founder",
        companyName: `Audit Trial Corp ${TS}`,
        phone: TRIAL_PHONE,
        email: TRIAL_ADMIN_EMAIL,
        password: "Password123!",
      })
      assert.strictEqual(signupRes.status, 201, `Signup failed: ${JSON.stringify(signupRes.body)}`)
      handoffCode = signupRes.body.data.handoffCode
      tenantId = signupRes.body.data.user.tenantId
      tenantAdminId = signupRes.body.data.user.id
      trackedTenantIds.add(tenantId)
      assert(handoffCode, "Missing handoffCode")

      const acc = await Account.findOne({ accountId: tenantId }).lean()
      assert.strictEqual(acc.planSlug, "trial")
      assert.strictEqual(acc.planLimits.maxAdmins, 1)
      assert.strictEqual(acc.planLimits.maxStaff, 0)

      const handoffRes = await request(app)
        .post("/api/auth/trial-handoff")
        .send({ code: handoffCode })
      assert.strictEqual(handoffRes.status, 200)
      trialTokenCheck: {
        tenantAdminToken = handoffRes.body.data.token
        assert(tenantAdminToken, "Missing JWT from trial-handoff")
        assert.strictEqual(handoffRes.body.data.accountEntitlements.planSlug, "trial")
        break trialTokenCheck
      }

      const replayRes = await request(app)
        .post("/api/auth/trial-handoff")
        .send({ code: handoffCode })
      assert(
        replayRes.status === 400 || replayRes.status === 401,
        `Expected 400/401 on replayed handoffCode, got ${replayRes.status}`,
      )

      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(meRes.status, 200)
      assert.deepStrictEqual(meRes.body.data.accountEntitlements.limits, {
        maxAdmins: 1,
        maxStaff: 0,
      })
      assert.deepStrictEqual(meRes.body.data.accountEntitlements.features, {
        callRecording: false,
        aiCallSummary: false,
        subProjects: false,
        inventoryManagement: false,
        smtpIntegration: false,
        rolesEditable: false,
        supportTickets: true,
      })
    })

    console.log("\n[Step C] 15-Day Trial Gates & Viewable-But-Locked Enforcement")
    await check("Trial blocks staff (403), 2nd admin (403), workspace (403), APK (403), AI (403), SMTP (403), Roles (403), DNR/Ingestion writes (403) while keeping GET previews 200", async () => {
      const sBlocked = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "S1", email: STAFF_EMAILS[0], role: "agent", password: "Password123!" })
      assert.strictEqual(sBlocked.status, 403)
      assert.strictEqual(sBlocked.body.code, "STAFF_SEAT_LIMIT_REACHED")

      const aBlocked = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "A2", email: ADMIN2_EMAIL, role: "account_admin", password: "Password123!" })
      assert.strictEqual(aBlocked.status, 403)
      assert.strictEqual(aBlocked.body.code, "ADMIN_SEAT_LIMIT_REACHED")

      const wsBlocked = await request(app)
        .post("/api/workspaces")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: `Trial Branch ${TS}` })
      assert.strictEqual(wsBlocked.status, 403)
      assert.strictEqual(wsBlocked.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(wsBlocked.body.feature, "subProjects")

      // Android APK login (both legacy & Phase 15 deviceUuid) blocked with 403 FEATURE_LOCKED_PLAN
      const apkLoginLegacy = await request(app)
        .post("/api/mobile/v1/auth/login")
        .send({ email: TRIAL_ADMIN_EMAIL, password: "Password123!" })
      assert.strictEqual(apkLoginLegacy.status, 403, `Expected 403 APK legacy login, got ${apkLoginLegacy.status}`)
      assert.strictEqual(apkLoginLegacy.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(apkLoginLegacy.body.feature, "callRecording")

      const apkLoginDevice = await request(app)
        .post("/api/mobile/v1/auth/login")
        .send({ email: TRIAL_ADMIN_EMAIL, password: "Password123!", deviceUuid: `audit-dev-${TS}` })
      assert.strictEqual(apkLoginDevice.status, 403, `Expected 403 APK device login, got ${apkLoginDevice.status}`)
      assert.strictEqual(apkLoginDevice.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(apkLoginDevice.body.feature, "callRecording")

      // Android APK endpoints blocked
      const apkLeadSync = await request(app)
        .get("/api/mobile/v1/leads/sync")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(apkLeadSync.status, 403)
      assert.strictEqual(apkLeadSync.body.feature, "callRecording")

      const apkHeartbeat = await request(app)
        .post("/api/mobile/v1/heartbeat")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ app_version: "1.0.0" })
      assert.strictEqual(apkHeartbeat.status, 403)
      assert.strictEqual(apkHeartbeat.body.feature, "callRecording")

      const apkSync = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          client_call_id: `audit_trial_call_${TS}`,
          phone_number: "+919876500001",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 18000,
          duration_seconds: 18,
          call_outcome: "connected",
        })
      assert.strictEqual(apkSync.status, 403, `Expected 403 Trial APK sync, got ${apkSync.status}`)
      assert.strictEqual(apkSync.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(apkSync.body.feature, "callRecording")

      // Preview GET endpoints remain 200 readable
      const previewChecks = await Promise.all([
        request(app).get("/api/calls").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/calls/metrics").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/calls/ingestion/stats").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/privacy/dnr").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/ai-knowledge/profile").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/ai-keywords").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/email-config").set("Authorization", `Bearer ${tenantAdminToken}`),
        request(app).get("/api/roles").set("Authorization", `Bearer ${tenantAdminToken}`),
      ])
      for (const pRes of previewChecks) {
        assert.strictEqual(pRes.status, 200, `Expected 200 preview GET, got ${pRes.status} (${pRes.request?.url})`)
      }

      // Write mutations on locked features return 403 FEATURE_LOCKED_PLAN
      const ingestionBlocked = await request(app)
        .post("/api/calls/ingestion/csv")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ csvText: "phone,duration\n9876543210,30" })
      assert.strictEqual(ingestionBlocked.status, 403)
      assert.strictEqual(ingestionBlocked.body.feature, "callRecording")

      const dnrBlocked = await request(app)
        .post("/api/privacy/dnr")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ type: "number", value: "+919876500099", reason: "Trial test" })
      assert.strictEqual(dnrBlocked.status, 403)
      assert.strictEqual(dnrBlocked.body.feature, "callRecording")

      const aiProfileBlocked = await request(app)
        .put("/api/ai-knowledge/profile")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ businessName: "Blocked Corp" })
      assert.strictEqual(aiProfileBlocked.status, 403)
      assert.strictEqual(aiProfileBlocked.body.feature, "aiCallSummary")

      const aiKeywordsBlocked = await request(app)
        .post("/api/ai-keywords/generate")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ mode: "append" })
      assert.strictEqual(aiKeywordsBlocked.status, 403)
      assert.strictEqual(aiKeywordsBlocked.body.feature, "aiCallSummary")

      const smtpBlocked = await request(app)
        .put("/api/email-config")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ senderEmail: "test@example.com" })
      assert.strictEqual(smtpBlocked.status, 403)
      assert.strictEqual(smtpBlocked.body.feature, "smtpIntegration")

      const rolesBlocked = await request(app)
        .post("/api/roles")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Locked Role", slug: `locked-role-${TS}`, permissions: ["leads.view.own"] })
      assert.strictEqual(rolesBlocked.status, 403)
      assert.strictEqual(rolesBlocked.body.feature, "rolesEditable")

      const callDoc = await new Call({
        tenantId,
        agentId: tenantAdminId,
        phoneNumber: "+919876500002",
        direction: "outbound",
        duration: 30,
        hasRecording: true,
        recording: { status: "stored", provider: "gridfs" },
      }).save()
      trialCallId = callDoc._id.toString()

      const recPlaybackBlocked = await request(app)
        .get(`/api/calls/${trialCallId}/recording`)
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(recPlaybackBlocked.status, 403)
      assert.strictEqual(recPlaybackBlocked.body.feature, "callRecording")

      const aiBlocked = await request(app)
        .post(`/api/ai-calls/${trialCallId}/analyze`)
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(aiBlocked.status, 403)
      assert.strictEqual(aiBlocked.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(aiBlocked.body.feature, "aiCallSummary")

      const invBlocked = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(invBlocked.status, 403)
      assert.strictEqual(invBlocked.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(invBlocked.body.feature, "inventoryManagement")
    })

    await check("Expired trial sets isTrialExpired=true on /api/auth/me and blocks writes with 402 TRIAL_EXPIRED", async () => {
      await Account.updateOne(
        { accountId: tenantId },
        { $set: { trialEndsAt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      )

      const meExpired = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(meExpired.status, 200)
      assert.strictEqual(meExpired.body.data.accountEntitlements.isTrialExpired, true)

      const leadExpired = await request(app)
        .post("/api/leads")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Blocked Lead", phone: "+919811111111", email: `lead_${TS}@auditcheck.invalid` })
      assert.strictEqual(leadExpired.status, 402, `Expected 402 TRIAL_EXPIRED, got ${leadExpired.status}`)
      assert.strictEqual(leadExpired.body.code, "TRIAL_EXPIRED")

      const staffExpired = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Blocked Staff", email: STAFF_EMAILS[0], role: "agent", password: "Password123!" })
      assert.strictEqual(staffExpired.status, 402)
      assert.strictEqual(staffExpired.body.code, "TRIAL_EXPIRED")
    })

    console.log("\n[Step D] Super Admin Upgrade to Standard (1 Admin + 4 Staff)")
    await check("Assign Standard (1+4), enforce 4 staff + block 5th & 2nd admin, lock Pro modules, block quota shrink", async () => {
      const assignRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/assign-plan`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ planSlug: "standard", maxAdmins: 1, maxStaff: 4 })
      assert.strictEqual(assignRes.status, 200, `Assign standard failed: ${JSON.stringify(assignRes.body)}`)
      assert.strictEqual(assignRes.body.account.planSlug, "standard")
      assert.strictEqual(assignRes.body.account.planType, "active")
      assert.strictEqual(assignRes.body.accountEntitlements.isTrialExpired, false)

      for (let i = 0; i < 4; i++) {
        const sRes = await request(app)
          .post("/api/staff")
          .set("Authorization", `Bearer ${tenantAdminToken}`)
          .send({
            name: `Audit Staff ${i + 1}`,
            email: STAFF_EMAILS[i],
            role: i % 2 === 0 ? "agent" : "sales_executive",
            password: "Password123!",
          })
        assert.strictEqual(sRes.status, 201, `Staff #${i + 1} create failed: ${sRes.status}`)
      }

      const s5Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Audit Staff 5", email: STAFF_EMAILS[4], role: "agent", password: "Password123!" })
      assert.strictEqual(s5Res.status, 403)
      assert.strictEqual(s5Res.body.code, "STAFF_SEAT_LIMIT_REACHED")

      const a2Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Audit Admin 2", email: ADMIN2_EMAIL, role: "account_admin", password: "Password123!" })
      assert.strictEqual(a2Res.status, 403)
      assert.strictEqual(a2Res.body.code, "ADMIN_SEAT_LIMIT_REACHED")

      const wsLock = await request(app)
        .post("/api/workspaces")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: `Std Locked ${TS}` })
      assert.strictEqual(wsLock.status, 403)
      assert.strictEqual(wsLock.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(wsLock.body.feature, "subProjects")

      const apkLock = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          client_call_id: `audit_std_call_${TS}`,
          phone_number: "+919876500003",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 15000,
          duration_seconds: 15,
          call_outcome: "connected",
        })
      assert.strictEqual(apkLock.status, 403)
      assert.strictEqual(apkLock.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(apkLock.body.feature, "callRecording")

      const aiLock = await request(app)
        .post(`/api/ai-calls/${trialCallId}/analyze`)
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(aiLock.status, 403)
      assert.strictEqual(aiLock.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(aiLock.body.feature, "aiCallSummary")

      const invLock = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(invLock.status, 403)
      assert.strictEqual(invLock.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(invLock.body.feature, "inventoryManagement")

      const shrinkRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/quotas`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxStaff: 3 })
      assert.strictEqual(shrinkRes.status, 400)
      assert.strictEqual(shrinkRes.body.code, "QUOTA_BELOW_ACTIVE_USERS")
    })

    console.log("\n[Step E] Super Admin Upgrade to Professional (2 Admins + 10 Staff)")
    await check("Assign Professional (2+10) unlocks 2nd admin, workspaces, APK call sync, AI summary, and Inventory", async () => {
      const proRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/assign-plan`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ planSlug: "professional", maxAdmins: 2, maxStaff: 10 })
      assert.strictEqual(proRes.status, 200)

      const a2Create = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Pro Second Admin", email: ADMIN2_EMAIL, role: "account_admin", password: "Password123!" })
      assert.strictEqual(a2Create.status, 201, `2nd admin create failed: ${JSON.stringify(a2Create.body)}`)

      const wsCreate = await request(app)
        .post("/api/workspaces")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: `Pro Branch ${TS}` })
      assert.strictEqual(wsCreate.status, 201, `Workspace create failed: ${JSON.stringify(wsCreate.body)}`)

      const apkLoginPro = await request(app)
        .post("/api/mobile/v1/auth/login")
        .send({ email: TRIAL_ADMIN_EMAIL, password: "Password123!", deviceUuid: `audit-dev-pro-${TS}` })
      assert.strictEqual(apkLoginPro.status, 200, `Pro APK login failed: ${apkLoginPro.status}`)

      const apkPro = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          client_call_id: `audit_pro_call_${TS}`,
          phone_number: "+919876500004",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 25000,
          duration_seconds: 25,
          call_outcome: "connected",
        })
      assert(apkPro.status === 200 || apkPro.status === 201, `Pro APK call sync failed: ${apkPro.status}`)

      const dnrPro = await request(app)
        .post("/api/privacy/dnr")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ type: "number", value: "+919876500099", reason: "Pro unlock test" })
      assert(dnrPro.status === 200 || dnrPro.status === 201, `Pro DNR failed: ${dnrPro.status}`)

      const rolePro = await request(app)
        .post("/api/roles")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: "Pro Custom Role", slug: `pro-role-${TS}`, permissions: ["leads.view.own"] })
      assert(rolePro.status === 200 || rolePro.status === 201, `Pro Role create failed: ${rolePro.status}`)

      const aiPro = await request(app)
        .post(`/api/ai-calls/${trialCallId}/analyze`)
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert(
        aiPro.status === 200 || aiPro.status === 201 || aiPro.status === 202,
        `Pro AI analyze failed: ${aiPro.status} ${JSON.stringify(aiPro.body)}`,
      )

      const invPro = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(invPro.status, 200, `Pro inventory stats failed: ${invPro.status}`)
    })

    console.log("\n[Step F] Super Admin Create Account with Explicit Seat Quotas")
    await check("POST /api/superadmin/accounts creates account with planSlug & quotas and reflects in /accounts + /plans", async () => {
      const createRes = await request(app)
        .post("/api/superadmin/accounts")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          companyName: `Audit Custom Co ${TS}`,
          displayName: `Audit Custom ${TS}`,
          adminName: "Audit Custom Admin",
          adminEmail: CUSTOM_ACC_EMAIL,
          contactNumber: CUSTOM_PHONE,
          countryCode: "IN",
          password: "Password123!",
          planSlug: "standard",
          maxAdmins: 2,
          maxStaff: 5,
        })
      assert.strictEqual(createRes.status, 201, `Create account failed: ${JSON.stringify(createRes.body)}`)
      customTenantId = createRes.body.data.account.accountId
      trackedTenantIds.add(customTenantId)

      const listRes = await request(app)
        .get(`/api/superadmin/accounts?search=${encodeURIComponent(customTenantId)}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
      assert.strictEqual(listRes.status, 200)
      const matched = (listRes.body.data.accounts || []).find((a) => a.accountId === customTenantId)
      assert(matched, "Newly created account missing from /api/superadmin/accounts")
      assert.strictEqual(matched.planSlug, "standard")
      assert.strictEqual(matched.planLimits.maxAdmins, 2)
      assert.strictEqual(matched.planLimits.maxStaff, 5)
      assert.deepStrictEqual(matched.seatUsage, { activeAdmins: 1, activeStaff: 0 })

      const plansAfter = await request(app)
        .get("/api/superadmin/plans")
        .set("Authorization", `Bearer ${superAdminToken}`)
      assert.strictEqual(plansAfter.status, 200)
      const stdPlan = (plansAfter.body.plans || []).find((p) => p.slug === "standard")
      assert.strictEqual(stdPlan.tenantCount, baselineStandardCount + 1)
    })
  } finally {
    console.log("\nCleaning up all synthetic audit documents...")
    await cleanupTestData()
    const remAccounts = await Account.countDocuments({
      accountId: { $in: Array.from(trackedTenantIds) },
    })
    const remUsers = await User.countDocuments({
      email: { $in: Array.from(trackedEmails) },
    })
    console.log(`Cleanup verified: accounts=${remAccounts}, users=${remUsers}`)
    await mongoose.disconnect()
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    process.exit(1)
  }
}

run().catch(async (err) => {
  console.error("Fatal audit error:", err)
  try {
    await cleanupTestData()
  } catch (_) {}
  try {
    await mongoose.disconnect()
  } catch (_) {}
  process.exit(1)
})
