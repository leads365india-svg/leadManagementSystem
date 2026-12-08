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
const SUPER_ADMIN_EMAIL = `superadmin_subp2_${TS}@plancheck.invalid`
const TRIAL_ADMIN_EMAIL = `trial_p2_${TS}@plancheck.invalid`
const ADMIN2_EMAIL = `admin2_p2_${TS}@plancheck.invalid`
const STAFF_EMAILS = [1, 2, 3, 4, 5].map((n) => `staff${n}_p2_${TS}@plancheck.invalid`)
const TRIAL_PHONE = `9${String(TS).slice(-9)}`

const trackedTenantIds = new Set()
const trackedEmails = new Set([SUPER_ADMIN_EMAIL, TRIAL_ADMIN_EMAIL, ADMIN2_EMAIL, ...STAFF_EMAILS])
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
  console.log("Connecting to MongoDB Atlas for Subscription Plans Phase 2 Verification...")
  await connectDB()
  if (mongoose.connection.readyState !== 1) {
    throw new Error("Database connection failed")
  }

  let tenantId = null
  let tenantAdminToken = null
  let tenantAdminId = null
  let initialProTenantCount = 0

  try {
    await ensureDefaultSubscriptionPlansAndMigrateTenants()

    const superAdminUser = await new User({
      name: "Phase2 Super Admin",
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

    console.log("\n[1] GET /api/superadmin/plans & Auth Guard")
    await check("GET /api/superadmin/plans returns Standard, Professional, and Custom with tenantCount", async () => {
      const res = await request(app)
        .get("/api/superadmin/plans")
        .set("Authorization", `Bearer ${superAdminToken}`)

      assert.strictEqual(res.status, 200, `Unexpected status: ${res.status} ${JSON.stringify(res.body)}`)
      const plans = res.body.plans || res.body.data?.plans || []
      assert(plans.length >= 3, "Expected at least 3 subscription plans")

      const slugs = plans.map((p) => p.slug)
      assert(slugs.includes("standard"), "Missing standard plan")
      assert(slugs.includes("professional"), "Missing professional plan")
      assert(slugs.includes("custom"), "Missing custom plan")

      const stdPlan = plans.find((p) => p.slug === "standard")
      const proPlan = plans.find((p) => p.slug === "professional")
      assert.strictEqual(stdPlan.priceMonthly, 500)
      assert.strictEqual(proPlan.priceMonthly, 1000)
      assert.strictEqual(typeof stdPlan.tenantCount, "number")
      assert.strictEqual(typeof proPlan.tenantCount, "number")
      initialProTenantCount = proPlan.tenantCount
    })

    console.log("\n[2] Provision Trial Tenant & Verify Enriched List/Detail Responses")
    await check("Trial signup + enriched GET /api/superadmin/accounts & /:tenantId return plan + seatUsage + accountEntitlements", async () => {
      const signupRes = await request(app).post("/api/auth/trial-signup").send({
        name: "Phase2 Trial Admin",
        companyName: `Phase2 Trial Co ${TS}`,
        phone: TRIAL_PHONE,
        email: TRIAL_ADMIN_EMAIL,
        password: "Password123!",
      })
      assert.strictEqual(signupRes.status, 201, `Signup failed: ${JSON.stringify(signupRes.body)}`)

      tenantId = signupRes.body.data.user.tenantId
      tenantAdminId = signupRes.body.data.user.id
      tenantAdminToken = signupRes.body.data.token
      trackedTenantIds.add(tenantId)

      // Tenant Admin must receive 403 on Super Admin plan endpoints
      const forbiddenPlans = await request(app)
        .get("/api/superadmin/plans")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(forbiddenPlans.status, 403)

      const listRes = await request(app)
        .get(`/api/superadmin/accounts?search=${encodeURIComponent(tenantId)}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
      assert.strictEqual(listRes.status, 200)
      const listRow = listRes.body.data.accounts.find((a) => a.accountId === tenantId)
      assert(listRow, "Trial tenant missing from accounts list")
      assert.strictEqual(listRow.planSlug, "trial")
      assert.strictEqual(listRow.planName, "15-Day Free Trial")
      assert.strictEqual(listRow.planLimits.maxAdmins, 1)
      assert.strictEqual(listRow.planLimits.maxStaff, 0)
      assert.deepStrictEqual(listRow.seatUsage, { activeAdmins: 1, activeStaff: 0 })
      assert(listRow.accountEntitlements && listRow.accountEntitlements.isTrial === true)

      const detailRes = await request(app)
        .get(`/api/superadmin/accounts/${tenantId}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
      assert.strictEqual(detailRes.status, 200)
      assert.strictEqual(detailRes.body.data.planSlug, "trial")
      assert.strictEqual(detailRes.body.data.planName, "15-Day Free Trial")
      assert.deepStrictEqual(detailRes.body.data.seatUsage, { activeAdmins: 1, activeStaff: 0 })
      assert.strictEqual(detailRes.body.data.planLimits.maxAdmins, 1)
      assert.strictEqual(detailRes.body.data.planLimits.maxStaff, 0)
      assert(detailRes.body.data.accountEntitlements && detailRes.body.data.accountEntitlements.isTrial === true)
    })

    console.log("\n[3] Upgrade Trial -> Standard (maxAdmins: 1, maxStaff: 4) & Enforce Seat/Feature Boundaries")
    await check("PATCH /api/superadmin/accounts/:tenantId/assign-plan upgrades trial to Standard (1+4)", async () => {
      const assignRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/assign-plan`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          planSlug: "standard",
          maxAdmins: 1,
          maxStaff: 4,
          trialNotes: "Converted to Standard 1+4 seats",
        })
      assert.strictEqual(assignRes.status, 200, `Assign plan failed: ${JSON.stringify(assignRes.body)}`)

      const acc = assignRes.body.account
      const ent = assignRes.body.accountEntitlements
      assert(acc && ent, "Missing account or accountEntitlements in response")
      assert.strictEqual(acc.planSlug, "standard")
      assert.strictEqual(acc.planName, "Standard")
      assert.strictEqual(acc.planType, "active")
      assert.strictEqual(acc.subscriptionStatus, "active")
      assert.strictEqual(acc.planLimits.maxAdmins, 1)
      assert.strictEqual(acc.planLimits.maxStaff, 4)
      assert.strictEqual(acc.planLimits.maxUsers, 5)
      assert.strictEqual(ent.features.callRecording, false)
      assert.strictEqual(ent.features.aiCallSummary, false)
      assert.strictEqual(ent.features.subProjects, false)
      assert.strictEqual(ent.features.inventoryManagement, false)
      assert.strictEqual(ent.features.supportTickets, true)

      const auditEntry = await AuditLog.findOne({
        tenantId,
        action: "plan.assigned",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(auditEntry, "Expected PLAN_ASSIGNED audit log entry")
    })

    await check("Standard tenant allows 4 staff creations (201) and blocks 5th staff (403 STAFF_SEAT_LIMIT_REACHED)", async () => {
      for (let i = 0; i < 4; i++) {
        const res = await request(app)
          .post("/api/staff")
          .set("Authorization", `Bearer ${tenantAdminToken}`)
          .send({
            name: `Standard Staff ${i + 1}`,
            email: STAFF_EMAILS[i],
            role: "agent",
            password: "Password123!",
          })
        assert.strictEqual(res.status, 201, `Staff ${i + 1} failed: ${JSON.stringify(res.body)}`)
      }

      const fifthRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          name: "Standard Staff 5",
          email: STAFF_EMAILS[4],
          role: "agent",
          password: "Password123!",
        })
      assert.strictEqual(fifthRes.status, 403)
      assert.strictEqual(fifthRes.body.code, "STAFF_SEAT_LIMIT_REACHED")

      // callRecording and aiCallSummary stay locked on Standard
      const callSyncLocked = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          client_call_id: `p2_std_call_${TS}`,
          phone_number: "+919876543210",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 20000,
          duration_seconds: 20,
        })
      assert.strictEqual(callSyncLocked.status, 403)
      assert.strictEqual(callSyncLocked.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(callSyncLocked.body.feature, "callRecording")

      const stdCall = await new Call({
        tenantId,
        agentId: tenantAdminId,
        phoneNumber: "+919876543210",
        direction: "outbound",
        duration: 20,
        hasRecording: true,
        recording: { status: "stored", provider: "gridfs" },
      }).save()

      const aiLocked = await request(app)
        .post(`/api/ai-calls/${stdCall._id}/analyze`)
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(aiLocked.status, 403)
      assert.strictEqual(aiLocked.body.code, "FEATURE_LOCKED_PLAN")
      assert.strictEqual(aiLocked.body.feature, "aiCallSummary")
    })

    console.log("\n[4] PATCH /api/superadmin/accounts/:tenantId/quotas Guards & Overrides")
    await check("Lowering maxStaff below activeStaff (4) is rejected with 400 QUOTA_BELOW_ACTIVE_USERS", async () => {
      const lowerRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/quotas`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxStaff: 2 })

      assert.strictEqual(lowerRes.status, 400)
      assert.strictEqual(lowerRes.body.code, "QUOTA_BELOW_ACTIVE_USERS")
      assert.strictEqual(lowerRes.body.activeAdmins, 1)
      assert.strictEqual(lowerRes.body.activeStaff, 4)
    })

    await check("PATCH /quotas updates featureOverrides & trialNotes safely and logs ACCOUNT_QUOTAS_UPDATED", async () => {
      const overrideRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/quotas`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          maxAdmins: 1,
          maxStaff: 4,
          featureOverrides: { callRecording: true },
          trialNotes: "Enabled callRecording add-on on Standard",
        })

      assert.strictEqual(overrideRes.status, 200, `Quotas update failed: ${JSON.stringify(overrideRes.body)}`)
      assert.strictEqual(overrideRes.body.accountEntitlements.features.callRecording, true)
      assert.strictEqual(overrideRes.body.accountEntitlements.features.aiCallSummary, false)
      assert.strictEqual(overrideRes.body.account.trialNotes, "Enabled callRecording add-on on Standard")

      const auditEntry = await AuditLog.findOne({
        tenantId,
        action: "account.quotas_updated",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(auditEntry, "Expected ACCOUNT_QUOTAS_UPDATED audit log entry")
    })

    console.log("\n[5] Upgrade Standard -> Professional (maxAdmins: 2, maxStaff: 10)")
    await check("Upgrading to Professional unlocks all modules and permits creating a 2nd admin", async () => {
      const proRes = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/assign-plan`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          planSlug: "professional",
          maxAdmins: 2,
          maxStaff: 10,
          trialNotes: "Upgraded to Professional",
        })

      assert.strictEqual(proRes.status, 200, `Pro upgrade failed: ${JSON.stringify(proRes.body)}`)
      assert.strictEqual(proRes.body.account.planSlug, "professional")
      assert.deepStrictEqual(proRes.body.accountEntitlements.limits, { maxAdmins: 2, maxStaff: 10 })
      assert.deepStrictEqual(proRes.body.accountEntitlements.features, {
        callRecording: true,
        aiCallSummary: true,
        subProjects: true,
        inventoryManagement: true,
        smtpIntegration: true,
        rolesEditable: true,
        supportTickets: true,
      })

      // 2nd Admin is now allowed (maxAdmins: 2)
      const admin2Res = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          name: "Second Admin",
          email: ADMIN2_EMAIL,
          role: "account_admin",
          password: "Password123!",
        })
      assert.strictEqual(admin2Res.status, 201, `2nd Admin creation failed: ${JSON.stringify(admin2Res.body)}`)

      // Now activeAdmins is 2; attempting to reduce maxAdmins to 1 via assign-plan fails 400 QUOTA_BELOW_ACTIVE_USERS
      const failDownscale = await request(app)
        .patch(`/api/superadmin/accounts/${tenantId}/assign-plan`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ planSlug: "professional", maxAdmins: 1, maxStaff: 10 })
      assert.strictEqual(failDownscale.status, 400)
      assert.strictEqual(failDownscale.body.code, "QUOTA_BELOW_ACTIVE_USERS")
      assert.strictEqual(failDownscale.body.activeAdmins, 2)

      // Workspaces, APK call sync, AI Call Summary, and Inventory are all unlocked
      const wsRes = await request(app)
        .post("/api/workspaces")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({ name: `Pro Subproject ${TS}` })
      assert.strictEqual(wsRes.status, 201)

      const callRes = await request(app)
        .post("/api/mobile/v1/calls")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
        .send({
          client_call_id: `p2_pro_call_${TS}`,
          phone_number: "+919876543288",
          call_direction: "OUTGOING",
          start_time_ms: Date.now() - 15000,
          duration_seconds: 15,
          call_outcome: "connected",
        })
      assert(callRes.status === 200 || callRes.status === 201)

      const proCall = await Call.findOne({ tenantId, clientCallId: `p2_pro_call_${TS}` })
        .setOptions({ skipTenantFilter: true })
      proCall.hasRecording = true
      proCall.recording = { status: "stored", provider: "gridfs" }
      await proCall.save()

      const aiRes = await request(app)
        .post(`/api/ai-calls/${proCall._id}/analyze`)
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert(aiRes.status === 200 || aiRes.status === 201 || aiRes.status === 202)

      const invRes = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tenantAdminToken}`)
      assert.strictEqual(invRes.status, 200)

      // Detail endpoint shows updated seatUsage (2 admins, 4 staff) and plans endpoint shows tenantCount +1
      const detailRes = await request(app)
        .get(`/api/superadmin/accounts/${tenantId}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
      assert.strictEqual(detailRes.status, 200)
      assert.deepStrictEqual(detailRes.body.data.seatUsage, { activeAdmins: 2, activeStaff: 4 })

      const plansAfterRes = await request(app)
        .get("/api/superadmin/plans")
        .set("Authorization", `Bearer ${superAdminToken}`)
      assert.strictEqual(plansAfterRes.status, 200)
      const proAfter = plansAfterRes.body.plans.find((p) => p.slug === "professional")
      assert.strictEqual(proAfter.tenantCount, initialProTenantCount + 1)
    })
  } finally {
    console.log("\nCleaning up all synthetic Phase 2 verification documents...")
    await cleanupTestData()

    const [leftoverAccounts, leftoverUsers] = await Promise.all([
      Account.countDocuments({ accountId: { $in: Array.from(trackedTenantIds) } }),
      User.countDocuments({ email: { $in: Array.from(trackedEmails) } }),
    ])
    console.log(`Cleanup verified: accounts=${leftoverAccounts}, users=${leftoverUsers}`)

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
  console.error("Phase 2 verification runner error:", err)
  process.exit(1)
})
