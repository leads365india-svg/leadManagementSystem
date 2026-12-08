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
const Device = require("../models/Device")
const Job = require("../models/Job")
const AuditLog = require("../models/AuditLog")
const { getJwtSecret } = require("../middleware/authMiddleware")
const { ensureDefaultSubscriptionPlansAndMigrateTenants } = require("../services/subscriptionPlanSeedService")
const {
  evaluateAccountEntitlements,
  isTenantFeatureEnabled,
} = require("../services/trialEntitlementService")
const { enqueueCallIntelligenceJob } = require("../services/aiCallProcessingPipeline")
const { processSpeechToText } = require("../services/aiSpeechToText.service")

const TS = Date.now()
const TEST_CUSTOM_PLAN_SLUG = `test_plan_${TS}`
const LEGACY_TENANT_ID = `TEST_LEGACY_ACT_${TS}`

const SUPER_ADMIN_EMAIL = `superadmin_subp1_${TS}@plancheck.invalid`
const LEGACY_ADMIN_EMAIL = `legacy_subp1_${TS}@plancheck.invalid`
const TRIAL_ADMIN_EMAIL = `trial_subp1_${TS}@plancheck.invalid`
const STD_ADMIN_EMAIL = `std_admin_${TS}@plancheck.invalid`
const STD_ADMIN2_EMAIL = `std_admin2_${TS}@plancheck.invalid`
const STD_STAFF1_EMAIL = `std_staff1_${TS}@plancheck.invalid`
const STD_STAFF2_EMAIL = `std_staff2_${TS}@plancheck.invalid`
const STD_STAFF3_EMAIL = `std_staff3_${TS}@plancheck.invalid`
const PRO_ADMIN_EMAIL = `pro_admin_${TS}@plancheck.invalid`

const tail9 = String(TS).slice(-9)
const TRIAL_PHONE = `9${tail9}`
const STD_PHONE = `8${tail9}`
const PRO_PHONE = `7${tail9}`

const trackedTenantIds = new Set([LEGACY_TENANT_ID])
const trackedEmails = new Set([
  SUPER_ADMIN_EMAIL,
  LEGACY_ADMIN_EMAIL,
  TRIAL_ADMIN_EMAIL,
  STD_ADMIN_EMAIL,
  STD_ADMIN2_EMAIL,
  STD_STAFF1_EMAIL,
  STD_STAFF2_EMAIL,
  STD_STAFF3_EMAIL,
  PRO_ADMIN_EMAIL,
])

let syntheticSuperAdminId = null
let syntheticLegacyAdminId = null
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
    Device.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    WorkspaceMembership.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Workspace.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    SubscriptionPlan.deleteMany({ slug: TEST_CUSTOM_PLAN_SLUG }),
    Account.deleteMany({
      $or: [accountFilter, ...(emails.length > 0 ? [{ adminEmail: { $in: emails } }] : [])],
    }),
    User.deleteMany({
      $or: [
        tenantFilter,
        ...(emails.length > 0 ? [{ email: { $in: emails } }] : []),
        ...(syntheticSuperAdminId ? [{ _id: syntheticSuperAdminId }] : []),
        ...(syntheticLegacyAdminId ? [{ _id: syntheticLegacyAdminId }] : []),
      ],
    }),
  ])
}

async function run() {
  console.log("Connecting to MongoDB Atlas for Subscription Plans Phase 1 Verification...")
  await connectDB()
  if (mongoose.connection.readyState !== 1) {
    throw new Error("Database connection failed")
  }

  let trialTenantId = null
  let trialToken = null
  let stdTenantId = null
  let stdAdminToken = null
  let stdAdminId = null
  let stdStaff1Id = null
  let stdStaff2Id = null
  let proTenantId = null
  let proAdminToken = null
  let proAdminId = null

  try {
    // -------------------------------------------------------------------------
    // Setup synthetic Super Admin & legacy active tenant prior to migration check
    // -------------------------------------------------------------------------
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

    const legacyAdminUser = await new User({
      name: "Legacy Admin",
      email: LEGACY_ADMIN_EMAIL,
      password: "Password123!",
      role: "account_admin",
      tenantId: LEGACY_TENANT_ID,
      status: "active",
      isActive: true,
      tokenVersion: 1,
    }).save()
    syntheticLegacyAdminId = legacyAdminUser._id

    await new Account({
      accountId: LEGACY_TENANT_ID,
      companyName: `Legacy Tenant ${TS}`,
      displayName: `Legacy Tenant ${TS}`,
      adminUserId: legacyAdminUser._id,
      adminName: legacyAdminUser.name,
      adminEmail: LEGACY_ADMIN_EMAIL,
      status: "active",
      planId: null,
      planType: "active",
      subscriptionStatus: "active",
      planLimits: { maxUsers: 0 },
    }).save()

    console.log("\n[1] Default SubscriptionPlan Seeding & Legacy Active Tenant Migration")
    await check("SubscriptionPlan model persists synthetic test plan cleanly", async () => {
      const createdPlan = await SubscriptionPlan.create({
        name: "Test Custom",
        slug: TEST_CUSTOM_PLAN_SLUG,
        priceMonthly: 750,
        billingNote: "Test only",
        features: {
          callRecording: true,
          aiCallSummary: false,
          subProjects: false,
          inventoryManagement: false,
          supportTickets: true,
        },
        sortOrder: 99,
      })
      assert.strictEqual(createdPlan.slug, TEST_CUSTOM_PLAN_SLUG)
    })

    await check("ensureDefaultSubscriptionPlansAndMigrateTenants seeds 3 canonical plans and migrates legacy active tenants to Custom", async () => {
      const seedRes = await ensureDefaultSubscriptionPlansAndMigrateTenants()
      assert.strictEqual(seedRes.skipped, false)

      const [stdPlan, proPlan, cusPlan] = await Promise.all([
        SubscriptionPlan.findOne({ slug: "standard" }).lean(),
        SubscriptionPlan.findOne({ slug: "professional" }).lean(),
        SubscriptionPlan.findOne({ slug: "custom" }).lean(),
      ])

      assert(stdPlan && stdPlan.priceMonthly === 500, "Standard plan missing or wrong price")
      assert.strictEqual(stdPlan.features.callRecording, false)
      assert.strictEqual(stdPlan.features.aiCallSummary, false)
      assert.strictEqual(stdPlan.features.subProjects, false)
      assert.strictEqual(stdPlan.features.inventoryManagement, false)
      assert.strictEqual(stdPlan.features.supportTickets, true)

      assert(proPlan && proPlan.priceMonthly === 1000, "Professional plan missing or wrong price")
      assert.strictEqual(proPlan.features.callRecording, true)
      assert.strictEqual(proPlan.features.aiCallSummary, true)
      assert.strictEqual(proPlan.features.subProjects, true)
      assert.strictEqual(proPlan.features.inventoryManagement, true)
      assert.strictEqual(proPlan.features.supportTickets, true)

      assert(cusPlan && cusPlan.priceMonthly === 0, "Custom plan missing or wrong price")
      assert.strictEqual(cusPlan.features.callRecording, true)
      assert.strictEqual(cusPlan.features.aiCallSummary, true)
      assert.strictEqual(cusPlan.features.subProjects, true)
      assert.strictEqual(cusPlan.features.inventoryManagement, true)
      assert.strictEqual(cusPlan.features.supportTickets, true)

      const migratedLegacy = await Account.findOne({ accountId: LEGACY_TENANT_ID }).lean()
      assert.strictEqual(migratedLegacy.planSlug, "custom")
      assert.strictEqual(String(migratedLegacy.planId), String(cusPlan._id))
      assert.strictEqual(migratedLegacy.planLimits.maxAdmins, null)
      assert.strictEqual(migratedLegacy.planLimits.maxStaff, null)
      assert.strictEqual(migratedLegacy.planFeatures.callRecording, true)
      assert.strictEqual(migratedLegacy.planFeatures.aiCallSummary, true)
      assert.strictEqual(migratedLegacy.planFeatures.subProjects, true)
      assert.strictEqual(migratedLegacy.planFeatures.inventoryManagement, true)
      assert.strictEqual(migratedLegacy.planFeatures.supportTickets, true)

      const legacyEnt = evaluateAccountEntitlements(migratedLegacy, cusPlan)
      assert.strictEqual(legacyEnt.planSlug, "custom")
      assert.deepStrictEqual(legacyEnt.limits, { maxAdmins: null, maxStaff: null })
      assert.strictEqual(legacyEnt.features.inventoryManagement, true)
    })

    console.log("\n[2] 15-Day Free Trial Seat Quotas (maxAdmins: 1, maxStaff: 0) & Handoff Compatibility")
    await check("POST /api/auth/trial-signup & /trial-handoff provision trial with maxAdmins: 1, maxStaff: 0", async () => {
      const signupRes = await request(app).post("/api/auth/trial-signup").send({
        name: "Trial Founder",
        companyName: `Trial Corp ${TS}`,
        phone: TRIAL_PHONE,
        email: TRIAL_ADMIN_EMAIL,
        password: "Password123!",
      })
      assert.strictEqual(signupRes.status, 201, `Unexpected signup status: ${JSON.stringify(signupRes.body)}`)
      assert(signupRes.body.data.handoffCode, "Missing handoffCode")

      trialTenantId = signupRes.body.data.user.tenantId
      trackedTenantIds.add(trialTenantId)

      const trialAcc = await Account.findOne({ accountId: trialTenantId }).lean()
      assert.strictEqual(trialAcc.planSlug, "trial")
      assert.strictEqual(trialAcc.planLimits.maxAdmins, 1)
      assert.strictEqual(trialAcc.planLimits.maxStaff, 0)
      assert.strictEqual(trialAcc.planFeatures.callRecording, false)
      assert.strictEqual(trialAcc.planFeatures.aiCallSummary, false)
      assert.strictEqual(trialAcc.planFeatures.subProjects, false)
      assert.strictEqual(trialAcc.planFeatures.inventoryManagement, false)
      assert.strictEqual(trialAcc.planFeatures.smtpIntegration, false)
      assert.strictEqual(trialAcc.planFeatures.rolesEditable, false)

      const handoffRes = await request(app)
        .post("/api/auth/trial-handoff")
        .send({ code: signupRes.body.data.handoffCode })
      assert.strictEqual(handoffRes.status, 200)
      trialToken = handoffRes.body.data.token
      assert.deepStrictEqual(handoffRes.body.data.accountEntitlements.limits, {
        maxAdmins: 1,
        maxStaff: 0,
      })

      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${trialToken}`)
      assert.strictEqual(meRes.status, 200)
      assert.deepStrictEqual(meRes.body.data.accountEntitlements.limits, {
        maxAdmins: 1,
        maxStaff: 0,
      })
      assert.deepStrictEqual(meRes.body.data.accountEntitlements.usage, {
        activeAdmins: 1,
        activeStaff: 0,
      })
    })

    await check("Trial blocks creating even 1 staff member with 403 STAFF_SEAT_LIMIT_REACHED", async () => {
      const res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${trialToken}`)
        .send({
          name: "Blocked Trial Staff",
          email: `trial_staff_${TS}@plancheck.invalid`,
          role: "agent",
          password: "Password123!",
        })
      assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`)
      assert.strictEqual(res.body.code, "STAFF_SEAT_LIMIT_REACHED")
    })

    console.log("\n[3] Standard Tenant Creation with maxAdmins: 1, maxStaff: 2 & Strict Quota Enforcement")
    await check("Super Admin creates Standard account with maxAdmins: 1, maxStaff: 2", async () => {
      const createRes = await request(app)
        .post("/api/super-admin/accounts")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          companyName: `Standard Sales Co ${TS}`,
          displayName: `Standard Sales Co ${TS}`,
          adminName: "Standard Admin",
          adminEmail: STD_ADMIN_EMAIL,
          contactNumber: STD_PHONE,
          countryCode: "IN",
          password: "Password123!",
          planSlug: "standard",
          maxAdmins: 1,
          maxStaff: 2,
        })
      assert.strictEqual(createRes.status, 201, `Unexpected createAccount status: ${JSON.stringify(createRes.body)}`)
      stdTenantId = createRes.body.data.account.accountId
      trackedTenantIds.add(stdTenantId)
      assert.strictEqual(createRes.body.data.account.planSlug, "standard")
      assert.strictEqual(createRes.body.data.account.planLimits.maxAdmins, 1)
      assert.strictEqual(createRes.body.data.account.planLimits.maxStaff, 2)

      const loginRes = await request(app).post("/api/auth/login").send({
        email: STD_ADMIN_EMAIL,
        password: "Password123!",
        tenantId: stdTenantId,
      })
      assert.strictEqual(loginRes.status, 200)
      stdAdminToken = loginRes.body.data.token
      stdAdminId = loginRes.body.data.user.id
      assert.strictEqual(loginRes.body.data.accountEntitlements.planSlug, "standard")
      assert.deepStrictEqual(loginRes.body.data.accountEntitlements.limits, {
        maxAdmins: 1,
        maxStaff: 2,
      })
    })

    await check("Tenant Admin creates 2 staff users (201), 3rd staff is blocked (403 STAFF_SEAT_LIMIT_REACHED), 2nd admin is blocked (403 ADMIN_SEAT_LIMIT_REACHED)", async () => {
      const s1Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({
          name: "Staff One",
          email: STD_STAFF1_EMAIL,
          role: "agent",
          password: "Password123!",
        })
      assert.strictEqual(s1Res.status, 201, `Staff 1 failed: ${JSON.stringify(s1Res.body)}`)
      stdStaff1Id = s1Res.body.data.staff.id

      const s2Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({
          name: "Staff Two",
          email: STD_STAFF2_EMAIL,
          role: "manager",
          password: "Password123!",
        })
      assert.strictEqual(s2Res.status, 201, `Staff 2 failed: ${JSON.stringify(s2Res.body)}`)
      stdStaff2Id = s2Res.body.data.staff.id

      const s3Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({
          name: "Staff Three",
          email: STD_STAFF3_EMAIL,
          role: "telecaller",
          password: "Password123!",
        })
      assert.strictEqual(s3Res.status, 403, `Staff 3 expected 403, got ${s3Res.status}`)
      assert.strictEqual(s3Res.body.code, "STAFF_SEAT_LIMIT_REACHED")

      const admin2Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({
          name: "Second Admin",
          email: STD_ADMIN2_EMAIL,
          role: "account_admin",
          password: "Password123!",
        })
      assert.strictEqual(admin2Res.status, 403, `Admin 2 expected 403, got ${admin2Res.status}`)
      assert.strictEqual(admin2Res.body.code, "ADMIN_SEAT_LIMIT_REACHED")

      // Role transition Staff -> Admin must also enforce maxAdmins
      const promoteRes = await request(app)
        .put(`/api/staff/${stdStaff1Id}`)
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({ role: "account_admin" })
      assert.strictEqual(promoteRes.status, 403)
      assert.strictEqual(promoteRes.body.code, "ADMIN_SEAT_LIMIT_REACHED")

      // Deactivating Staff 2 frees a slot, then reactivating Staff 2 works
      const deactRes = await request(app)
        .patch(`/api/staff/${stdStaff2Id}/deactivate`)
        .set("Authorization", `Bearer ${stdAdminToken}`)
      assert.strictEqual(deactRes.status, 200)

      const reactRes = await request(app)
        .patch(`/api/staff/${stdStaff2Id}/deactivate`)
        .set("Authorization", `Bearer ${stdAdminToken}`)
      assert.strictEqual(reactRes.status, 200)
    })

    console.log("\n[4] Standard Plan Feature Locks (403 FEATURE_LOCKED_PLAN)")
    await check("Standard tenant is blocked from creating sub-projects/workspaces (403 FEATURE_LOCKED_PLAN)", async () => {
      const wsRes = await request(app)
        .post("/api/workspaces")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({ name: `Branch Two ${TS}` })
      assert.strictEqual(wsRes.status, 403, `Expected 403, got ${wsRes.status}: ${JSON.stringify(wsRes.body)}`)
      assert.strictEqual(wsRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(wsRes.body.feature, "subProjects")

      const toggleRes = await request(app)
        .post("/api/workspaces/mode/toggle")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({ enabled: true })
      assert.strictEqual(toggleRes.status, 403)
      assert.strictEqual(toggleRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(toggleRes.body.feature, "subProjects")
    })

    await check("Standard tenant is blocked from APK heartbeat, call sync & recording upload (403 FEATURE_LOCKED_PLAN)", async () => {
      const hbRes = await request(app)
        .post("/api/mobile/v1/heartbeat")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({ battery: 90 })
      assert.strictEqual(hbRes.status, 403, `Expected 403 heartbeat on Standard, got ${hbRes.status}`)
      assert.strictEqual(hbRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(hbRes.body.feature, "callRecording")

      const callSyncRes = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send({
          client_call_id: `std_call_${TS}`,
          phone_number: "+919876543210",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 25000,
          duration_seconds: 25,
          call_outcome: "connected",
        })
      assert.strictEqual(callSyncRes.status, 403)
      assert.strictEqual(callSyncRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(callSyncRes.body.feature, "callRecording")

      const recUploadRes = await request(app)
        .put(`/api/calls/fake-call-${TS}/recording`)
        .set("Authorization", `Bearer ${stdAdminToken}`)
        .send()
      assert.strictEqual(recUploadRes.status, 403)
      assert.strictEqual(recUploadRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(recUploadRes.body.feature, "callRecording")
    })

    await check("Standard tenant is blocked from AI Call Summary routes & services (403 FEATURE_LOCKED_PLAN)", async () => {
      const stdCall = await new Call({
        tenantId: stdTenantId,
        agentId: stdAdminId,
        phoneNumber: "+919876543211",
        direction: "outbound",
        duration: 45,
        hasRecording: true,
        recording: { status: "stored", provider: "gridfs" },
      }).save()

      const analyzeRes = await request(app)
        .post(`/api/ai-calls/${stdCall._id}/analyze`)
        .set("Authorization", `Bearer ${stdAdminToken}`)
      assert.strictEqual(analyzeRes.status, 403)
      assert.strictEqual(analyzeRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(analyzeRes.body.feature, "aiCallSummary")

      const reprocessRes = await request(app)
        .post(`/api/ai-calls/${stdCall._id}/reprocess`)
        .set("Authorization", `Bearer ${stdAdminToken}`)
      assert.strictEqual(reprocessRes.status, 403)
      assert.strictEqual(reprocessRes.body.code, "FEATURE_LOCKED_PLAN")

      const enqRes = await enqueueCallIntelligenceJob({ callId: stdCall._id, tenantId: stdTenantId })
      assert.strictEqual(enqRes.code, "FEATURE_LOCKED_PLAN")

      await assert.rejects(
        () => processSpeechToText({ call: stdCall }),
        (err) => err.code === "FEATURE_LOCKED_PLAN" && err.status === 403,
      )
    })

    await check("Standard tenant is blocked from Inventory Management endpoints (403 FEATURE_LOCKED_PLAN)", async () => {
      const invRes = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${stdAdminToken}`)
      assert.strictEqual(invRes.status, 403)
      assert.strictEqual(invRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(invRes.body.feature, "inventoryManagement")

      const prodRes = await request(app)
        .get("/api/inventory/products")
        .set("Authorization", `Bearer ${stdAdminToken}`)
      assert.strictEqual(prodRes.status, 403)
      assert.strictEqual(prodRes.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(prodRes.body.feature, "inventoryManagement")
    })

    console.log("\n[5] Professional Plan Unlocks Workspaces, Call Recording Sync, AI Call Summary & Inventory")
    await check("Professional tenant is created and permitted across all locked modules (200/201)", async () => {
      const createProRes = await request(app)
        .post("/api/super-admin/accounts")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          companyName: `Pro Enterprise Co ${TS}`,
          displayName: `Pro Enterprise Co ${TS}`,
          adminName: "Pro Admin",
          adminEmail: PRO_ADMIN_EMAIL,
          contactNumber: PRO_PHONE,
          countryCode: "IN",
          password: "Password123!",
          planSlug: "professional",
          maxAdmins: 1,
          maxStaff: 3,
        })
      assert.strictEqual(createProRes.status, 201, `Pro creation failed: ${JSON.stringify(createProRes.body)}`)
      proTenantId = createProRes.body.data.account.accountId
      trackedTenantIds.add(proTenantId)

      const loginProRes = await request(app).post("/api/auth/login").send({
        email: PRO_ADMIN_EMAIL,
        password: "Password123!",
        tenantId: proTenantId,
      })
      assert.strictEqual(loginProRes.status, 200)
      proAdminToken = loginProRes.body.data.token
      proAdminId = loginProRes.body.data.user.id
      assert.deepStrictEqual(loginProRes.body.data.accountEntitlements.features, {
        callRecording: true,
        aiCallSummary: true,
        subProjects: true,
        inventoryManagement: true,
        smtpIntegration: true,
        rolesEditable: true,
        supportTickets: true,
      })

      // 1. Sub-projects / Workspaces allowed
      const wsRes = await request(app)
        .post("/api/workspaces")
        .set("Authorization", `Bearer ${proAdminToken}`)
        .send({ name: `Pro Subproject ${TS}` })
      assert.strictEqual(wsRes.status, 201, `Workspace create failed: ${JSON.stringify(wsRes.body)}`)

      // 2. Android APK Call Sync allowed
      const callSyncRes = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${proAdminToken}`)
        .send({
          client_call_id: `pro_call_${TS}`,
          phone_number: "+919876543219",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 32000,
          duration_seconds: 32,
          call_outcome: "connected",
        })
      assert(
        callSyncRes.status === 200 || callSyncRes.status === 201,
        `Mobile call sync failed on Pro: ${callSyncRes.status} ${JSON.stringify(callSyncRes.body)}`,
      )

      // 3. AI Call Summary enabled & analyze endpoint accepts request (enqueues Job cleanly)
      assert.strictEqual(await isTenantFeatureEnabled(proTenantId, "aiCallSummary"), true)
      const proCall = await new Call({
        tenantId: proTenantId,
        agentId: proAdminId,
        phoneNumber: "+919876543222",
        direction: "outbound",
        duration: 60,
        hasRecording: true,
        recording: { status: "stored", provider: "gridfs" },
      }).save()
      const analyzeRes = await request(app)
        .post(`/api/ai-calls/${proCall._id}/analyze`)
        .set("Authorization", `Bearer ${proAdminToken}`)
      assert(
        analyzeRes.status === 200 || analyzeRes.status === 201 || analyzeRes.status === 202,
        `Pro AI analyze blocked unexpectedly: ${analyzeRes.status} ${JSON.stringify(analyzeRes.body)}`,
      )

      // 4. Inventory Management allowed
      const invRes = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${proAdminToken}`)
      assert.strictEqual(invRes.status, 200, `Pro inventory failed: ${JSON.stringify(invRes.body)}`)
    })
  } finally {
    console.log("\nCleaning up all synthetic verification documents...")
    await cleanupTestData()

    const [leftoverAccounts, leftoverUsers, leftoverPlans] = await Promise.all([
      Account.countDocuments({ accountId: { $in: Array.from(trackedTenantIds) } }),
      User.countDocuments({ email: { $in: Array.from(trackedEmails) } }),
      SubscriptionPlan.countDocuments({ slug: TEST_CUSTOM_PLAN_SLUG }),
    ])
    console.log(
      `Cleanup verified: accounts=${leftoverAccounts}, users=${leftoverUsers}, syntheticPlans=${leftoverPlans}`,
    )

    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect()
    }
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    process.exit(1)
  }
  process.exit(0)
}

run().catch((err) => {
  console.error("Verification runner error:", err)
  process.exit(1)
})
