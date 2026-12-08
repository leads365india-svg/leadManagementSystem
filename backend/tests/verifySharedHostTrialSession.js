const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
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
const AuditLog = require("../models/AuditLog")

const TS = Date.now()
const TRIAL_EMAIL = `shared_trial_${TS}@auditcheck.invalid`
const TRIAL_PHONE = `9${String(TS).slice(-9)}`
const trackedTenants = new Set()

async function cleanup() {
  const tenants = Array.from(trackedTenants).filter(Boolean)
  const tenantFilter = tenants.length > 0 ? { tenantId: { $in: tenants } } : { _id: null }
  const accountFilter = tenants.length > 0 ? { accountId: { $in: tenants } } : { _id: null }

  await Promise.all([
    AuditLog.collection.deleteMany(tenantFilter),
    WorkspaceMembership.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Workspace.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Account.deleteMany({ $or: [accountFilter, { adminEmail: TRIAL_EMAIL }] }),
    User.deleteMany({ $or: [tenantFilter, { email: TRIAL_EMAIL }] }),
  ])
}

async function run() {
  await connectDB()
  let failed = 0
  try {
    // 1. Public branding on crm.leads365.in must NOT lock to single tenant
    const brandShared = await request(app).get("/api/auth/branding?domain=crm.leads365.in")
    assert.strictEqual(brandShared.status, 200)
    assert.strictEqual(brandShared.body.data.isWhiteLabel, false, "crm.leads365.in must not lock /portal/login to single tenant")
    console.log("  PASS: GET /api/auth/branding?domain=crm.leads365.in returns isWhiteLabel=false")

    // 2. Trial signup -> handoff -> /api/auth/me on crm.leads365.in succeeds without CROSS_TENANT_SESSION_MISMATCH
    const signup = await request(app).post("/api/auth/trial-signup").send({
      name: "Shared Host Founder",
      companyName: `Shared Trial ${TS}`,
      phone: TRIAL_PHONE,
      email: TRIAL_EMAIL,
      password: "Password123!",
    })
    assert.strictEqual(signup.status, 201)
    const tenantId = signup.body.data.user.tenantId
    trackedTenants.add(tenantId)

    const handoff = await request(app)
      .post("/api/auth/trial-handoff")
      .set("x-tenant-domain", "crm.leads365.in")
      .send({ code: signup.body.data.handoffCode })
    assert.strictEqual(handoff.status, 200)
    const jwtToken = handoff.body.data.token
    assert(jwtToken, "Missing handoff token")

    const meOnSharedHost = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${jwtToken}`)
      .set("x-tenant-domain", "crm.leads365.in")
    assert.strictEqual(meOnSharedHost.status, 200, `Got ${meOnSharedHost.status}: ${JSON.stringify(meOnSharedHost.body)}`)
    assert.strictEqual(meOnSharedHost.body.data.user.tenantId, tenantId)
    console.log("  PASS: Trial session /api/auth/me succeeds on crm.leads365.in without mismatch")

    const wsOnSharedHost = await request(app)
      .get("/api/workspaces")
      .set("Authorization", `Bearer ${jwtToken}`)
      .set("x-tenant-domain", "crm.leads365.in")
    assert.strictEqual(wsOnSharedHost.status, 200, `Got ${wsOnSharedHost.status}: ${JSON.stringify(wsOnSharedHost.body)}`)
    console.log("  PASS: Trial session /api/workspaces succeeds on crm.leads365.in without mismatch")

    // 3. Logging in on crm.leads365.in/portal/login without ?tenant= succeeds for Trial user
    const loginShared = await request(app)
      .post("/api/auth/login")
      .set("x-tenant-domain", "crm.leads365.in")
      .send({
        email: TRIAL_EMAIL,
        password: "Password123!",
        domain: "crm.leads365.in",
      })
    assert.strictEqual(loginShared.status, 200, `Login on crm.leads365.in failed: ${JSON.stringify(loginShared.body)}`)
    assert.strictEqual(loginShared.body.data.user.tenantId, tenantId)
    console.log("  PASS: Trial login on crm.leads365.in without tenantId succeeds cleanly")

    // 4. Strict isolation still blocks wrong tenant on dedicated custom domain (crm.medical365.in)
    const dedicatedDomainAcc = await Account.findOne({ customDomain: "crm.medical365.in" }).lean()
    if (dedicatedDomainAcc) {
      const loginDedicated = await request(app)
        .post("/api/auth/login")
        .set("x-tenant-domain", "crm.medical365.in")
        .send({
          email: TRIAL_EMAIL,
          password: "Password123!",
          domain: "crm.medical365.in",
        })
      assert.strictEqual(loginDedicated.status, 403)
      assert.strictEqual(loginDedicated.body.code, "DOMAIN_TENANT_MISMATCH")

      const meDedicated = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${jwtToken}`)
        .set("x-tenant-domain", "crm.medical365.in")
      assert.strictEqual(meDedicated.status, 403)
      assert.strictEqual(meDedicated.body.code, "CROSS_TENANT_SESSION_MISMATCH")
      console.log("  PASS: Dedicated custom domain (crm.medical365.in) still enforces strict tenant lock")
    }
  } catch (err) {
    failed = 1
    console.error("FAIL:", err.stack || err.message)
  } finally {
    await cleanup()
    const remAcc = await Account.countDocuments({ adminEmail: TRIAL_EMAIL })
    const remUsr = await User.countDocuments({ email: TRIAL_EMAIL })
    console.log(`Cleanup verified: accounts=${remAcc}, users=${remUsr}`)
    await mongoose.disconnect()
  }
  if (failed) process.exit(1)
}

run()
