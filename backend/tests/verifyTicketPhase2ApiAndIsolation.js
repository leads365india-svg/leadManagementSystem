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
const AssignmentRule = require("../models/AssignmentRule")
const SupportTicket = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const TicketCounter = require("../models/TicketCounter")
const { Activity } = require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const {
  getJwtSecret,
  invalidatePermissionCache,
  invalidateTenantRoleCache,
} = require("../middleware/authMiddleware")

const TS = Date.now()
const TEST_TAG = `tkt_p2_${TS}`
const TENANT_A = `TEST_TKT_P2_A_${TS}`
const TENANT_B = `TEST_TKT_P2_B_${TS}`

let passed = 0
let failed = 0

async function checkAsync(name, fn) {
  try {
    await fn()
    console.log(`  ✅ PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  ❌ FAIL: ${name} -> ${err.message}`)
    failed++
  }
}

async function cleanupSyntheticTestData() {
  const tenantFilter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  await Promise.all([
    SupportTicket.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketMessage.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Activity.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    AssignmentRule.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Lead.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    User.deleteMany({
      $or: [tenantFilter, { email: { $regex: TEST_TAG } }],
    }),
    Account.deleteMany({ accountId: { $in: [TENANT_A, TENANT_B] } }),
  ])
}

async function runTests() {
  console.log("\n=====================================================================")
  console.log("🚀 VERIFYING SUPPORT TICKET PHASE 2: SERVICE, CONTROLLER, ROUTES & RBAC")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  const origRolePermFindOne = RolePermission.findOne
  let ceilingPatched = false

  try {
    await connectDB()
    await Promise.all([SupportTicket.init(), TicketMessage.init(), TicketCounter.init()])

    // Read-only in-memory ceiling augmentation so shared Atlas RolePermission doc is never mutated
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

    // Setup synthetic Accounts, Users, Leads & Round-Robin AssignmentRule
    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    await Account.create([
      {
        accountId: TENANT_A,
        companyName: `Tenant A Tickets ${TEST_TAG}`,
        displayName: "Tenant A Tickets",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: `Tenant B Tickets ${TEST_TAG}`,
        displayName: "Tenant B Tickets",
        adminName: "Admin B",
        adminEmail: `admin_b_${TEST_TAG}@test.local`,
        adminUserId: adminBId,
        status: "active",
      },
    ])

    const [adminA, agentA1, agentA2, viewerA, adminB] = await User.create([
      {
        _id: adminAId,
        name: "Admin Alpha",
        email: `admin_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        tenantId: TENANT_A,
        status: "active",
        isActive: true,
      },
      {
        name: "Agent One",
        email: `agent1_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "agent",
        tenantId: TENANT_A,
        status: "active",
        isActive: true,
      },
      {
        name: "Agent Two",
        email: `agent2_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "agent",
        tenantId: TENANT_A,
        status: "active",
        isActive: true,
      },
      {
        name: "Viewer Victor",
        email: `viewer_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "viewer",
        tenantId: TENANT_A,
        status: "active",
        isActive: true,
      },
      {
        _id: adminBId,
        name: "Admin Beta",
        email: `admin_b_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        tenantId: TENANT_B,
        status: "active",
        isActive: true,
      },
    ])

    const [leadA, leadB] = await Lead.create([
      {
        tenantId: TENANT_A,
        name: "Priya Sharma",
        email: `priya_${TEST_TAG}@customer.local`,
        phone: "+919811112222",
        status: "Engaged",
        source: "Website",
        ownerId: agentA1._id,
        assignedStaffId: agentA1._id.toString(),
        assignedTo: agentA1.name,
      },
      {
        tenantId: TENANT_B,
        name: "Cross Tenant Lead",
        email: `cross_${TEST_TAG}@customer.local`,
        phone: "+919833334444",
        status: "New",
        source: "Website",
      },
    ])

    await AssignmentRule.create({
      tenantId: TENANT_A,
      name: "Support Round Robin",
      priority: 1,
      isActive: true,
      routingType: "round_robin",
      targetUserIds: [agentA1._id, agentA2._id],
    })

    const secret = getJwtSecret()
    const sign = (u) =>
      jwt.sign(
        {
          id: u._id.toString(),
          email: u.email,
          role: u.role,
          tenantId: u.tenantId,
          tokenVersion: u.tokenVersion || 1,
        },
        secret,
        { expiresIn: "1h" },
      )

    const tokenAdminA = sign(adminA)
    const tokenAgentA1 = sign(agentA1)
    const tokenAgentA2 = sign(agentA2)
    const tokenViewerA = sign(viewerA)
    const tokenAdminB = sign(adminB)

    let ticket1Id = null
    let ticket2Id = null
    let agent2TicketId = null

    // =========================================================================
    // SUITE 1: Ticket Creation, Auto-Populate Lead, SLA, Activity & Audit
    // =========================================================================
    console.log("📋 Suite 1: Ticket Creation, Lead Auto-Population, SLA, Activity & Audit")

    await checkAsync("POST /api/tickets creates TKT-1001 linked to Lead, sets SLA, message, Activity & AuditLog", async () => {
      const beforeCreate = Date.now()
      const res = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          subject: "Billing invoice mismatch",
          description: "Customer reports GST discrepancy on invoice #409.",
          priority: "high",
          category: "billing",
          source: "lead_drawer",
          leadId: leadA._id.toString(),
          assignedTo: agentA1._id.toString(),
          tags: ["billing", "gst"],
        })

      assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`)
      assert.strictEqual(res.body.success, true)
      const ticket = res.body.data
      ticket1Id = ticket.id

      assert.strictEqual(ticket.ticketNumber, "TKT-1001")
      assert.strictEqual(ticket.customerName, "Priya Sharma")
      assert.strictEqual(ticket.customerPhone, "+919811112222")
      assert.strictEqual(ticket.customerEmail, `priya_${TEST_TAG}@customer.local`)
      assert.strictEqual(ticket.status, "open")
      assert.strictEqual(ticket.priority, "high")
      assert.strictEqual(ticket.assignedTo.id, agentA1._id.toString())

      const slaDiffHours = (new Date(ticket.slaDueAt).getTime() - beforeCreate) / (1000 * 60 * 60)
      assert(slaDiffHours >= 5.9 && slaDiffHours <= 6.1, `Expected ~6h SLA for high priority, got ${slaDiffHours}h`)

      // Initial TicketMessage created from description
      const msgs = await TicketMessage.find({ tenantId: TENANT_A, ticketId: ticket._id }).lean()
      assert.strictEqual(msgs.length, 1)
      assert.strictEqual(msgs[0].senderType, "agent")
      assert.strictEqual(msgs[0].body, "Customer reports GST discrepancy on invoice #409.")

      // Lead timeline Activity created
      const leadActivity = await Activity.findOne({
        tenantId: TENANT_A,
        leadId: leadA._id,
        type: "ticket.created",
      }).lean()
      assert(leadActivity, "Expected ticket.created Activity on linked Lead")
      assert.strictEqual(leadActivity.payload.ticketNumber, "TKT-1001")

      // AuditLog created
      const auditEntry = await AuditLog.findOne({
        tenantId: TENANT_A,
        action: "ticket.create",
        entity: "ticket",
        entityId: ticket._id.toString(),
      }).lean()
      assert(auditEntry, "Expected ticket.create AuditLog entry")
    })

    await checkAsync("POST /api/tickets with autoAssign=true assigns via round-robin & creates TKT-1002", async () => {
      const res = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          subject: "API webhook timeout",
          priority: "urgent",
          source: "manual",
          autoAssign: true,
        })

      assert.strictEqual(res.status, 201)
      const ticket = res.body.data
      ticket2Id = ticket.id
      assert.strictEqual(ticket.ticketNumber, "TKT-1002")
      assert(ticket.assignedTo && ticket.assignedTo.id, "autoAssign should assign an eligible agent")

      const slaDiffHours = (new Date(ticket.slaDueAt).getTime() - Date.now()) / (1000 * 60 * 60)
      assert(slaDiffHours >= 1.9 && slaDiffHours <= 2.1, `Expected ~2h SLA for urgent priority, got ${slaDiffHours}h`)
    })

    // =========================================================================
    // SUITE 2: Listing, Filtering, Pagination & Real-Time Stats
    // =========================================================================
    console.log("\n📋 Suite 2: Listing, Filtering, Pagination & Stats")

    await checkAsync("GET /api/tickets & GET /api/tickets/stats support filters, overdueOnly, search & pagination", async () => {
      // Backdate TKT-1002 slaDueAt to simulate an overdue ticket
      await SupportTicket.updateOne(
        { _id: ticket2Id, tenantId: TENANT_A },
        { $set: { slaDueAt: new Date(Date.now() - 60 * 60 * 1000) } },
      ).setOptions({ skipTenantFilter: true })

      const listRes = await request(app)
        .get("/api/tickets?page=1&limit=10")
        .set("Authorization", `Bearer ${tokenAdminA}`)

      assert.strictEqual(listRes.status, 200)
      assert.strictEqual(listRes.body.success, true)
      assert.strictEqual(listRes.body.data.tickets.length, 2)
      assert.deepStrictEqual(listRes.body.data.pagination, {
        page: 1,
        limit: 10,
        total: 2,
        totalPages: 1,
      })

      const overdueRes = await request(app)
        .get("/api/tickets?overdueOnly=true")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(overdueRes.status, 200)
      assert.strictEqual(overdueRes.body.data.tickets.length, 1)
      assert.strictEqual(overdueRes.body.data.tickets[0].ticketNumber, "TKT-1002")

      const searchRes = await request(app)
        .get("/api/tickets?search=Priya&priority=high&status=open,in_progress")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(searchRes.status, 200)
      assert.strictEqual(searchRes.body.data.tickets.length, 1)
      assert.strictEqual(searchRes.body.data.tickets[0].ticketNumber, "TKT-1001")

      const statsRes = await request(app)
        .get("/api/tickets/stats")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(statsRes.status, 200)
      assert.deepStrictEqual(statsRes.body.data, {
        total: 2,
        open: 2,
        in_progress: 0,
        waiting_customer: 0,
        resolved: 0,
        closed: 0,
        overdue: 1,
        resolvedToday: 0,
      })
    })

    // =========================================================================
    // SUITE 3: Messages (Public Reply vs Internal Note) & Lifecycle Updates
    // =========================================================================
    console.log("\n📋 Suite 3: Conversation Messages, firstResponseAt & Lifecycle Updates")

    await checkAsync("POST /api/tickets/:id/messages sets firstResponseAt on public reply and preserves it on internal note", async () => {
      const publicRes = await request(app)
        .post(`/api/tickets/${ticket1Id}/messages`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
        .send({
          body: "We have verified the invoice and issued a credit note.",
          isInternalNote: false,
          channel: "crm",
          attachments: [
            {
              url: "https://cdn.example.com/credit-note.pdf",
              filename: "credit-note.pdf",
              mimeType: "application/pdf",
              size: 4096,
            },
          ],
        })

      assert.strictEqual(publicRes.status, 201, `Expected 201, got ${publicRes.status}: ${JSON.stringify(publicRes.body)}`)
      const firstResponseAt = publicRes.body.data.ticket.firstResponseAt
      assert(firstResponseAt, "Public reply must set firstResponseAt")
      assert.strictEqual(publicRes.body.data.message.isInternalNote, false)
      assert.strictEqual(publicRes.body.data.message.attachments.length, 1)

      await new Promise((r) => setTimeout(r, 20))

      const internalRes = await request(app)
        .post(`/api/tickets/${ticket1Id}/messages`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
        .send({
          body: "Internal note: Escalated tax adjustment to finance team.",
          isInternalNote: true,
        })

      assert.strictEqual(internalRes.status, 201)
      assert.strictEqual(internalRes.body.data.message.isInternalNote, true)
      assert.strictEqual(
        new Date(internalRes.body.data.ticket.firstResponseAt).toISOString(),
        new Date(firstResponseAt).toISOString(),
        "Internal note must NOT overwrite firstResponseAt",
      )

      const emptyRes = await request(app)
        .post(`/api/tickets/${ticket1Id}/messages`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
        .send({ body: "   ", attachments: [] })
      assert.strictEqual(emptyRes.status, 400)
    })

    await checkAsync("PATCH /api/tickets/:id resolves ticket (resolvedAt, system message, Activity) and enforces tickets.assign", async () => {
      // Agent without tickets.assign cannot reassign ticket
      const agentAssignDeny = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
        .send({ assignedTo: agentA2._id.toString() })
      assert.strictEqual(agentAssignDeny.status, 403)
      assert(agentAssignDeny.body.error.includes("tickets.assign"))

      // Agent CAN resolve their own ticket
      const resolveRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
        .send({ status: "resolved" })
      assert.strictEqual(resolveRes.status, 200)
      assert.strictEqual(resolveRes.body.data.status, "resolved")
      assert(resolveRes.body.data.resolvedAt, "resolvedAt must be set when status becomes resolved")

      // Verify system message & Lead ticket.resolved Activity & stats.resolvedToday
      const detailRes = await request(app)
        .get(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(detailRes.status, 200)
      const systemMsgs = detailRes.body.data.messages.filter((m) => m.senderType === "system")
      assert(systemMsgs.some((m) => m.body.includes("resolved")), "System message must log status change")

      const resolvedActivity = await Activity.findOne({
        tenantId: TENANT_A,
        leadId: leadA._id,
        type: "ticket.resolved",
      }).lean()
      assert(resolvedActivity, "Expected ticket.resolved Activity on linked Lead")

      const statsAfterResolve = await request(app)
        .get("/api/tickets/stats")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(statsAfterResolve.body.data.resolved, 1)
      assert.strictEqual(statsAfterResolve.body.data.resolvedToday, 1)

      // Admin WITH tickets.assign can reassign ticket
      const adminAssignRes = await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ assignedTo: agentA2._id.toString() })
      assert.strictEqual(adminAssignRes.status, 200)
      assert.strictEqual(adminAssignRes.body.data.assignedTo.id, agentA2._id.toString())
    })

    // =========================================================================
    // SUITE 4: RBAC Scoped Visibility, Soft Delete & Cross-Tenant Isolation
    // =========================================================================
    console.log("\n📋 Suite 4: RBAC Scoped Visibility, Soft Delete & Cross-Tenant Isolation")

    await checkAsync("Agent with tickets.view.own sees only own tickets and gets 403 on out-of-scope or delete", async () => {
      // Agent Two creates their own ticket (TKT-1003)
      const createAgent2 = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenAgentA2}`)
        .send({
          subject: "Agent Two own ticket",
          description: "Created by Agent Two",
        })
      assert.strictEqual(createAgent2.status, 201)
      agent2TicketId = createAgent2.body.data.id

      // Ensure ticket2 is assigned to agentA2 so Agent One neither owns nor created ticket2 or agent2TicketId
      await request(app)
        .patch(`/api/tickets/${ticket2Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ assignedTo: agentA2._id.toString() })

      // Reassign ticket1 back to agentA1 so agentA1 owns ticket1 ONLY
      await request(app)
        .patch(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ assignedTo: agentA1._id.toString() })

      const agent1List = await request(app)
        .get("/api/tickets")
        .set("Authorization", `Bearer ${tokenAgentA1}`)
      assert.strictEqual(agent1List.status, 200)
      const agent1Ids = agent1List.body.data.tickets.map((t) => t.id)
      assert(agent1Ids.includes(ticket1Id), "Agent One should see own assigned ticket")
      assert(!agent1Ids.includes(agent2TicketId), "Agent One must NOT see Agent Two's ticket")

      // Agent One accessing Agent Two's ticket -> 403
      const viewOther = await request(app)
        .get(`/api/tickets/${agent2TicketId}`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
      assert.strictEqual(viewOther.status, 403)

      const editOther = await request(app)
        .patch(`/api/tickets/${agent2TicketId}`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
        .send({ priority: "low" })
      assert.strictEqual(editOther.status, 403)

      // Agent One trying to delete own ticket -> 403 (missing tickets.delete)
      const deleteAttempt = await request(app)
        .delete(`/api/tickets/${ticket1Id}`)
        .set("Authorization", `Bearer ${tokenAgentA1}`)
      assert.strictEqual(deleteAttempt.status, 403)

      // Viewer cannot create, update, message, or delete
      const viewerCreate = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenViewerA}`)
        .send({ subject: "Viewer blocked" })
      assert.strictEqual(viewerCreate.status, 403)
    })

    await checkAsync("Cross-tenant isolation blocks Tenant B from Tenant A tickets & leads, and unauth returns 401", async () => {
      assert.strictEqual((await request(app).get("/api/tickets")).status, 401)

      // Tenant B Admin cannot read, update, message, or delete Tenant A ticket
      assert.strictEqual(
        (await request(app).get(`/api/tickets/${ticket1Id}`).set("Authorization", `Bearer ${tokenAdminB}`)).status,
        404,
      )
      assert.strictEqual(
        (
          await request(app)
            .patch(`/api/tickets/${ticket1Id}`)
            .set("Authorization", `Bearer ${tokenAdminB}`)
            .send({ status: "closed" })
        ).status,
        404,
      )
      assert.strictEqual(
        (
          await request(app)
            .post(`/api/tickets/${ticket1Id}/messages`)
            .set("Authorization", `Bearer ${tokenAdminB}`)
            .send({ body: "Cross tenant reply" })
        ).status,
        404,
      )
      assert.strictEqual(
        (await request(app).delete(`/api/tickets/${ticket1Id}`).set("Authorization", `Bearer ${tokenAdminB}`)).status,
        404,
      )

      // Query/body tenantId tampering blocked with 403
      assert.strictEqual(
        (await request(app).get(`/api/tickets?tenantId=${TENANT_A}`).set("Authorization", `Bearer ${tokenAdminB}`)).status,
        403,
      )

      // Linking cross-tenant leadId rejected with 404
      const crossLeadCreate = await request(app)
        .post("/api/tickets")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ subject: "Cross lead link", leadId: leadB._id.toString() })
      assert.strictEqual(crossLeadCreate.status, 404)
    })

    await checkAsync("DELETE /api/tickets/:id soft-deletes ticket for Account Admin and hides it from queries", async () => {
      const delRes = await request(app)
        .delete(`/api/tickets/${agent2TicketId}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(delRes.status, 200)
      assert.strictEqual(delRes.body.data.isDeleted, true)

      const dbDoc = await SupportTicket.findById(agent2TicketId).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(dbDoc.isDeleted, true)
      assert(dbDoc.deletedAt instanceof Date)
      assert.strictEqual(dbDoc.deletedBy.toString(), adminA._id.toString())

      const afterGet = await request(app)
        .get(`/api/tickets/${agent2TicketId}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(afterGet.status, 404)
    })
  } catch (err) {
    console.error("\n❌ Unexpected error during Phase 2 verification:", err)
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
      leftLeads,
      leftActivities,
      leftAudits,
      leftRules,
      leftRoles,
      leftUsers,
      leftAccounts,
    ] = await Promise.all([
      SupportTicket.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Lead.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Activity.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      AuditLog.collection.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      AssignmentRule.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: SupportTicket=${leftTickets}, TicketMessage=${leftMessages}, TicketCounter=${leftCounters}, ` +
        `Lead=${leftLeads}, Activity=${leftActivities}, AuditLog=${leftAudits}, AssignmentRule=${leftRules}, ` +
        `Role=${leftRoles}, User=${leftUsers}, Account=${leftAccounts}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`PHASE 2 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
