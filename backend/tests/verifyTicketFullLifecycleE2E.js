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
const RolePermission = require("../models/RolePermission")
const Lead = require("../models/Lead")
const Call = require("../models/Call")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")
const SupportTicket = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const TicketCounter = require("../models/TicketCounter")
const { Activity } = require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const { scanAndNotifyBreachedTickets } = require("../services/ticketSlaMonitor.service")
const pushNotificationService = require("../services/pushNotificationService")
const {
  getJwtSecret,
  invalidatePermissionCache,
  invalidateTenantRoleCache,
} = require("../middleware/authMiddleware")

const TS = Date.now()
const TEST_TAG = `tkt_e2e_${TS}`
const TENANT_A = `TEST_TKT_E2E_A_${TS}`
const TENANT_B = `TEST_TKT_E2E_B_${TS}`
const SLUG_A = `e2e-support-${TS}`

let passed = 0
let failed = 0

async function stepCheck(name, fn) {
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
      _id: userDoc._id.toString(),
      userId: userDoc._id.toString(),
      tenantId: userDoc.tenantId,
      role: userDoc.role,
      roleId: userDoc.roleId ? userDoc.roleId.toString() : null,
      email: userDoc.email,
      tokenVersion: userDoc.tokenVersion || 1,
    },
    getJwtSecret(),
    { expiresIn: "1h" },
  )
}

async function cleanupSyntheticTestData() {
  const tenantFilter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  pushNotificationService.clearDispatchedHistory()
  await Promise.all([
    SupportTicket.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketMessage.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Call.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    WhatsAppMessage.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Lead.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Activity.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    User.deleteMany({
      $or: [tenantFilter, { email: { $regex: TEST_TAG } }],
    }),
    Account.deleteMany({ accountId: { $in: [TENANT_A, TENANT_B] } }),
  ])
}

async function runE2E() {
  console.log("\n=====================================================================")
  console.log("🚀 CONNECTED FULL-LIFECYCLE E2E TEST (PHASES 1 -> 5 TOGETHER)")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  const origRolePermFindOne = RolePermission.findOne
  let ceilingPatched = false

  try {
    await connectDB()
    await Promise.all([
      SupportTicket.init(),
      TicketMessage.init(),
      TicketCounter.init(),
    ])

    // Read-only in-memory ceiling augmentation for account_admin in test run
    const ticketCeilingKeys = [
      "tickets.view",
      "tickets.create",
      "tickets.edit",
      "tickets.assign",
      "tickets.delete",
    ]
    RolePermission.findOne = function (query, ...rest) {
      const realQuery = origRolePermFindOne.call(this, query, ...rest)
      if (!query || query.targetRole !== "account_admin") {
        return realQuery
      }
      const augment = (doc) => {
        if (!doc) return doc
        const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
        plain.permissions = Array.from(new Set([...(plain.permissions || []), ...ticketCeilingKeys]))
        return plain
      }
      return {
        lean: async () => augment(await realQuery.lean()),
        then: (resolve, reject) => realQuery.then((doc) => augment(doc)).then(resolve, reject),
      }
    }
    ceilingPatched = true
    invalidatePermissionCache()
    invalidateTenantRoleCache()

    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    await Account.create([
      {
        accountId: TENANT_A,
        companyName: `E2E Acme ${TEST_TAG}`,
        displayName: "E2E Acme Support",
        adminName: "E2E Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        slug: SLUG_A,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: `E2E Beta ${TEST_TAG}`,
        displayName: "E2E Beta Support",
        adminName: "E2E Admin B",
        adminEmail: `admin_b_${TEST_TAG}@test.local`,
        adminUserId: adminBId,
        status: "active",
      },
    ])

    const [adminRoleA, ownStaffRoleA, adminRoleB] = await Role.create([
      {
        tenantId: TENANT_A,
        name: `AccountAdmin_${TEST_TAG}`,
        slug: "account_admin",
        isSystemRole: true,
        permissions: [
          "leads.view",
          "leads.edit",
          "tickets.view",
          "tickets.create",
          "tickets.edit",
          "tickets.assign",
          "tickets.delete",
        ],
      },
      {
        tenantId: TENANT_A,
        name: `SupportOwn_${TEST_TAG}`,
        slug: `support_own_${TEST_TAG}`,
        permissions: [
          "leads.view.own",
          "tickets.view.own",
          "tickets.create",
          "tickets.edit.own",
        ],
      },
      {
        tenantId: TENANT_B,
        name: `AccountAdminB_${TEST_TAG}`,
        slug: "account_admin",
        isSystemRole: true,
        permissions: [
          "tickets.view",
          "tickets.create",
          "tickets.edit",
          "tickets.assign",
          "tickets.delete",
        ],
      },
    ])

    const [adminA, agentAssigned, agentOutOfScope, adminB] = await User.create([
      {
        _id: adminAId,
        name: "E2E Admin A",
        email: `admin_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: adminRoleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        name: "Assigned Agent",
        email: `agent_assigned_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "agent",
        roleId: ownStaffRoleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        name: "Out Of Scope Staff",
        email: `agent_other_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "agent",
        roleId: ownStaffRoleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        _id: adminBId,
        name: "E2E Admin B",
        email: `admin_b_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: adminRoleB._id,
        tenantId: TENANT_B,
        status: "active",
      },
    ])

    const tokenAdminA = signToken(adminA)
    const tokenAssigned = signToken(agentAssigned)
    const tokenOutOfScope = signToken(agentOutOfScope)
    const tokenAdminB = signToken(adminB)

    const leadA = await new Lead({
      tenantId: TENANT_A,
      name: "Priya Sharma",
      phone: "+919822233344",
      phoneNormalized: "+919822233344",
      email: "priya.e2e@example.com",
      status: "Engaged",
    }).save({ skipTenantFilter: true })

    let ticket1Id = null

    // 1. Public Portal Intake
    await stepCheck("Step 1: Public portal intake creates #TKT-1001, auto-links Lead, sets SLA & logs Activity", async () => {
      const res = await request(app)
        .post("/api/public/tickets")
        .send({
          tenantSlug: SLUG_A,
          customerName: "Priya Sharma",
          customerPhone: "9822233344",
          customerEmail: "priya.e2e@example.com",
          category: "technical",
          subject: "Need help setting up SSO",
          description: "Getting callback error during SAML handshake.",
        })

      assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`)
      assert.strictEqual(res.body.ticketNumber, "TKT-1001")
      assert(!res.body.leadId && !res.body.tenantId, "Must not leak internal IDs")

      const t1Db = await SupportTicket.findOne({
        tenantId: TENANT_A,
        ticketNumber: "TKT-1001",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(t1Db, "Expected TKT-1001 in DB")
      assert.strictEqual(t1Db.leadId?.toString(), leadA._id.toString())
      assert(t1Db.slaDueAt, "Expected slaDueAt populated")
      ticket1Id = t1Db._id.toString()

      const leadAct = await Activity.findOne({
        tenantId: TENANT_A,
        leadId: leadA._id,
        type: "ticket.created",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(leadAct, "Expected ticket.created Activity on Lead timeline")
    })

    // 2. RBAC & Queue Visibility
    await stepCheck("Step 2: Admin sees #TKT-1001 & open:1, out-of-scope staff blocked 403, Tenant B isolated 404", async () => {
      const adminListRes = await request(app)
        .get("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(adminListRes.status, 200)
      assert(adminListRes.body.tickets.some((t) => t.ticketNumber === "TKT-1001"))

      const statsRes = await request(app)
        .get("/api/tickets/stats")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(statsRes.status, 200)
      assert.strictEqual(statsRes.body.data.open, 1)

      const otherListRes = await request(app)
        .get("/api/tickets")
        .set("Authorization", `Bearer ${tokenOutOfScope}`)
      assert.strictEqual(otherListRes.status, 200)
      assert.strictEqual(otherListRes.body.tickets.length, 0, "Unassigned ticket must not appear for own-scope staff")

      const otherPatchRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenOutOfScope}`)
        .send({ status: "in_progress" })
      assert.strictEqual(otherPatchRes.status, 403)

      const otherDelRes = await request(app)
        .delete(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenOutOfScope}`)
      assert.strictEqual(otherDelRes.status, 403)

      const tenantBGet = await request(app)
        .get(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminB}`)
      assert(
        tenantBGet.status === 404 || tenantBGet.status === 403,
        `Tenant B must not access Tenant A ticket, got ${tenantBGet.status}`,
      )
    })

    // 3. Agent Triage, Internal Note & Outbound Reply
    await stepCheck("Step 3: Assign -> in_progress -> internal note preserves firstResponseAt -> public email reply sets firstResponseAt & delivery", async () => {
      pushNotificationService.clearDispatchedHistory()

      const assignRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ assignedTo: agentAssigned._id.toString() })
      assert.strictEqual(assignRes.status, 200)
      assert.strictEqual(assignRes.body.data.assignedTo.id, agentAssigned._id.toString())

      const progressRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAssigned}`)
        .send({ status: "in_progress" })
      assert.strictEqual(progressRes.status, 200)
      assert.strictEqual(progressRes.body.data.status, "in_progress")

      const internalRes = await request(app)
        .post(`/api/tickets/${ticket1Id}/messages`)
        .set("Authorization", `Bearer ${tokenAssigned}`)
        .send({
          body: "Inspecting tenant SAML assertion logs internally.",
          isInternalNote: true,
        })
      assert.strictEqual(internalRes.status, 201)
      assert.strictEqual(internalRes.body.data.ticket.firstResponseAt, null, "Internal note must not set firstResponseAt")

      const replyRes = await request(app)
        .post(`/api/tickets/${ticket1Id}/messages`)
        .set("Authorization", `Bearer ${tokenAssigned}`)
        .send({
          body: "Hi Priya, please re-upload your IdP metadata XML and retry.",
          isInternalNote: false,
          dispatchChannel: "email",
        })
      assert.strictEqual(replyRes.status, 201)
      assert(replyRes.body.data.ticket.firstResponseAt, "Public reply must set firstResponseAt")
      assert.strictEqual(replyRes.body.data.message.metadata?.delivery?.channel, "email")
      assert(
        ["sent", "skipped_unconfigured"].includes(replyRes.body.data.message.metadata?.delivery?.status),
        `Unexpected delivery status: ${replyRes.body.data.message.metadata?.delivery?.status}`,
      )
    })

    // 4. SLA Pause, Resume & Breach Detection
    await stepCheck("Step 4: SLA pause/resume extends slaDueAt, overdue scan marks breached idempotently", async () => {
      const pauseRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAssigned}`)
        .send({ status: "waiting_customer" })
      assert.strictEqual(pauseRes.status, 200)
      assert(pauseRes.body.data.slaPausedAt, "Expected slaPausedAt when waiting_customer")

      const dueBeforeResume = new Date(pauseRes.body.data.slaDueAt).getTime()
      await SupportTicket.updateOne(
        { _id: ticket1Id },
        { $set: { slaPausedAt: new Date(Date.now() - 25 * 60 * 1000) } },
      ).setOptions({ skipTenantFilter: true })

      const resumeRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAssigned}`)
        .send({ status: "in_progress" })
      assert.strictEqual(resumeRes.status, 200)
      assert.strictEqual(resumeRes.body.data.slaPausedAt, null)
      const dueAfterResume = new Date(resumeRes.body.data.slaDueAt).getTime()
      assert(
        dueAfterResume - dueBeforeResume >= 24 * 60 * 1000,
        `Expected slaDueAt extended by ~25m, delta=${dueAfterResume - dueBeforeResume}ms`,
      )

      // Force overdue slaDueAt and run breach scanner twice
      await SupportTicket.updateOne(
        { _id: ticket1Id },
        { $set: { slaDueAt: new Date(Date.now() - 10 * 60 * 1000) } },
      ).setOptions({ skipTenantFilter: true })

      pushNotificationService.clearDispatchedHistory()
      const scan1 = await scanAndNotifyBreachedTickets({ batchSize: 100 })
      assert(scan1.ticketIds.includes(ticket1Id), "Expected TKT-1001 claimed in breach scan")

      const dbBreached = await SupportTicket.findById(ticket1Id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(dbBreached.slaBreachedNotified, true)

      const breachMsg = await TicketMessage.findOne({
        ticketId: ticket1Id,
        senderType: "system",
        body: /SLA breached/i,
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(breachMsg, "Expected system SLA breach message appended")

      const scan2 = await scanAndNotifyBreachedTickets({ batchSize: 100 })
      assert.strictEqual(scan2.breachedCount, 0, "Immediate second scan must be idempotent (0 breached)")
    })

    // 5. Omnichannel Conversion, Resolution & Soft Delete
    await stepCheck("Step 5: Convert Call & WhatsApp to tickets, resolve #TKT-1001 (Activity & resolvedToday), then soft-delete", async () => {
      const [callDoc, waDoc] = await Promise.all([
        new Call({
          tenantId: TENANT_A,
          leadId: leadA._id,
          agentId: agentAssigned._id,
          direction: "inbound",
          callDirection: "INCOMING",
          number: "+919822233344",
          phoneNumber: "+919822233344",
          phoneNormalized: "+919822233344",
          duration: 60,
          durationSeconds: 60,
          notes: "Follow-up call on SSO test",
        }).save({ skipTenantFilter: true }),
        new WhatsAppMessage({
          tenantId: TENANT_A,
          leadId: leadA._id,
          phoneNumberId: `pn_${TEST_TAG}`,
          externalMessageId: `wamid_${TEST_TAG}_e2e`,
          direction: "inbound",
          senderPhone: "+919822233344",
          normalizedPhone: "+919822233344",
          body: "Attached screenshot of SSO settings page.",
          status: "received",
        }).save({ skipTenantFilter: true }),
      ])

      const callTktRes = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ callId: callDoc._id.toString() })
      assert.strictEqual(callTktRes.status, 201)
      assert.strictEqual(callTktRes.body.data.source, "call")
      assert.strictEqual(callTktRes.body.data.leadId?.id, leadA._id.toString())

      const waTktRes = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ whatsappMessageId: waDoc._id.toString() })
      assert.strictEqual(waTktRes.status, 201)
      assert.strictEqual(waTktRes.body.data.source, "whatsapp")
      assert.strictEqual(waTktRes.body.data.leadId?.id, leadA._id.toString())

      // Resolve #TKT-1001
      const resolveRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAssigned}`)
        .send({ status: "resolved" })
      assert.strictEqual(resolveRes.status, 200)
      assert(resolveRes.body.data.resolvedAt, "Expected resolvedAt populated")

      const resolvedAct = await Activity.findOne({
        tenantId: TENANT_A,
        leadId: leadA._id,
        type: "ticket.resolved",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(resolvedAct, "Expected ticket.resolved Activity on Lead timeline")

      const statsAfterResolve = await request(app)
        .get("/api/tickets/stats")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(statsAfterResolve.status, 200)
      assert(statsAfterResolve.body.data.resolvedToday >= 1, "Expected resolvedToday >= 1")

      // Soft-delete #TKT-1001 as Admin
      const delRes = await request(app)
        .delete(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(delRes.status, 200)

      const listAfterDel = await request(app)
        .get("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(listAfterDel.status, 200)
      assert(!listAfterDel.body.tickets.some((t) => t.id === ticket1Id), "Deleted ticket must be hidden from list")

      const getAfterDel = await request(app)
        .get(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(getAfterDel.status, 404, "Deleted ticket must return 404 on detail endpoint")
    })
  } catch (fatalErr) {
    console.error("FATAL E2E ERROR:", fatalErr)
    failed++
  } finally {
    if (ceilingPatched) {
      RolePermission.findOne = origRolePermFindOne
      invalidatePermissionCache()
      invalidateTenantRoleCache(TENANT_A)
      invalidateTenantRoleCache(TENANT_B)
    }

    await cleanupSyntheticTestData()

    const [
      leftTickets,
      leftMessages,
      leftCounters,
      leftCalls,
      leftWa,
      leftLeads,
      leftActivities,
      leftAudits,
      leftRoles,
      leftUsers,
      leftAccounts,
    ] = await Promise.all([
      SupportTicket.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Call.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      WhatsAppMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Lead.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Activity.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      AuditLog.collection.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: SupportTicket=${leftTickets}, TicketMessage=${leftMessages}, TicketCounter=${leftCounters}, ` +
        `Call=${leftCalls}, WhatsAppMessage=${leftWa}, Lead=${leftLeads}, Activity=${leftActivities}, ` +
        `AuditLog=${leftAudits}, Role=${leftRoles}, User=${leftUsers}, Account=${leftAccounts}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`CONNECTED E2E PIPELINE SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runE2E()
