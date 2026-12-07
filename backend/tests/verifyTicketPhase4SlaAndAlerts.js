const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const dotenv = require("dotenv")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const SupportTicket = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const TicketCounter = require("../models/TicketCounter")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const AuditLog = require("../models/AuditLog")
const ticketService = require("../services/ticketService")
const { scanAndNotifyBreachedTickets } = require("../services/ticketSlaMonitor.service")
const schedulerService = require("../services/schedulerService")
const pushNotificationService = require("../services/pushNotificationService")

const TS = Date.now()
const TEST_TAG = `tkt_p4_${TS}`
const TENANT_A = `TEST_TKT_P4_A_${TS}`
const TENANT_B = `TEST_TKT_P4_B_${TS}`

const FULL_TICKET_PERMISSIONS = [
  "tickets.view.all",
  "tickets.create",
  "tickets.edit.all",
  "tickets.assign",
  "tickets.delete.all",
]

let passed = 0
let failed = 0

async function checkAsync(name, fn) {
  try {
    await fn()
    console.log(`  ✅ PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  ❌ FAIL: ${name} -> ${err.stack || err.message}`)
    failed++
  }
}

async function cleanupSyntheticTestData() {
  const tenantFilter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  await Promise.all([
    SupportTicket.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketMessage.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TenantEmailConfig.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    User.deleteMany({
      $or: [tenantFilter, { email: { $regex: TEST_TAG } }],
    }),
    Account.deleteMany({ accountId: { $in: [TENANT_A, TENANT_B] } }),
  ])
  pushNotificationService.clearDispatchedHistory()
}

async function runTests() {
  console.log("\n=====================================================================")
  console.log("🚀 VERIFYING SUPPORT TICKET PHASE 4: SLA LIFECYCLE, SCANNER & ALERTS")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  try {
    await connectDB()
    await Promise.all([SupportTicket.init(), TicketMessage.init(), TicketCounter.init()])

    // Seed synthetic accounts, roles, and users for Tenant A and Tenant B
    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    await Account.create([
      {
        accountId: TENANT_A,
        companyName: `Tenant A P4 ${TEST_TAG}`,
        displayName: "Tenant A P4",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: `Tenant B P4 ${TEST_TAG}`,
        displayName: "Tenant B P4",
        adminName: "Admin B",
        adminEmail: `admin_b_${TEST_TAG}@test.local`,
        adminUserId: adminBId,
        status: "active",
      },
    ])

    const [roleA, roleB] = await Role.create([
      {
        tenantId: TENANT_A,
        name: `SupportRoleA_${TEST_TAG}`,
        slug: `support_role_a_${TEST_TAG}`,
        permissions: FULL_TICKET_PERMISSIONS,
      },
      {
        tenantId: TENANT_B,
        name: `SupportRoleB_${TEST_TAG}`,
        slug: `support_role_b_${TEST_TAG}`,
        permissions: FULL_TICKET_PERMISSIONS,
      },
    ])

    const [adminA, agentA, adminB] = await User.create([
      {
        _id: adminAId,
        name: "Admin A",
        email: `admin_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: roleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        name: "Agent A",
        email: `agent_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "agent",
        roleId: roleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        _id: adminBId,
        name: "Admin B",
        email: `admin_b_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: roleB._id,
        tenantId: TENANT_B,
        status: "active",
      },
    ])

    const actorA = {
      _id: adminA._id,
      id: adminA._id.toString(),
      name: adminA.name,
      email: adminA.email,
      role: "account_admin",
      tenantId: TENANT_A,
      permissions: FULL_TICKET_PERMISSIONS,
      effectivePermissions: FULL_TICKET_PERMISSIONS,
    }

    const actorB = {
      _id: adminB._id,
      id: adminB._id.toString(),
      name: adminB.name,
      email: adminB.email,
      role: "account_admin",
      tenantId: TENANT_B,
      permissions: FULL_TICKET_PERMISSIONS,
      effectivePermissions: FULL_TICKET_PERMISSIONS,
    }

    await checkAsync("Scheduler registers 15-minute ticket SLA breach scan schedule", async () => {
      const schedules = schedulerService.getSchedules()
      const slaSchedule = schedules.find((s) => s.id === "ticket-sla-breach-scan")
      assert(slaSchedule, "Expected 'ticket-sla-breach-scan' schedule to be registered")
      assert.strictEqual(slaSchedule.name, "tickets.sla_breach_scan")
      assert.strictEqual(slaSchedule.intervalMs, 15 * 60 * 1000)
    })

    await checkAsync("SLA pause on waiting_customer & extend/resume on in_progress + clear on resolved", async () => {
      const created = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Customer awaiting invoice confirmation",
          priority: "medium",
          assignedTo: agentA._id.toString(),
        },
      })
      assert(created.slaDueAt, "Expected initial slaDueAt to be populated")
      const originalDueMs = new Date(created.slaDueAt).getTime()

      // Pause SLA when moving to waiting_customer
      const paused = await ticketService.updateTicket({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: created.id,
        updates: { status: "waiting_customer" },
      })
      assert(paused.slaPausedAt, "Expected slaPausedAt to be set on waiting_customer")

      // Simulate 30 minutes elapsed while paused without sleeping in test
      const simulatedPausedAt = new Date(Date.now() - 30 * 60 * 1000)
      await SupportTicket.updateOne(
        { _id: created.id, tenantId: TENANT_A },
        { $set: { slaPausedAt: simulatedPausedAt } },
      ).setOptions({ skipTenantFilter: true })

      // Resume SLA to in_progress
      const resumed = await ticketService.updateTicket({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: created.id,
        updates: { status: "in_progress" },
      })
      assert.strictEqual(resumed.slaPausedAt, null, "Expected slaPausedAt to be cleared on resume")
      const resumedDueMs = new Date(resumed.slaDueAt).getTime()
      const deltaMs = resumedDueMs - originalDueMs
      assert(
        deltaMs >= 29 * 60 * 1000 && deltaMs <= 31 * 60 * 1000,
        `Expected slaDueAt extended by ~30 minutes, actual deltaMs=${deltaMs}`,
      )

      // Pause again then transition directly to resolved -> slaPausedAt must clear
      await ticketService.updateTicket({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: created.id,
        updates: { status: "waiting_customer" },
      })
      const resolved = await ticketService.updateTicket({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: created.id,
        updates: { status: "resolved" },
      })
      assert.strictEqual(resolved.slaPausedAt, null, "Expected slaPausedAt cleared on resolved")
      assert(resolved.resolvedAt, "Expected resolvedAt timestamp set")
    })

    await checkAsync("Priority update (low -> urgent) recalculates slaDueAt and resets breach flags", async () => {
      const created = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Priority escalation recalculation test",
          priority: "low",
        },
      })

      // Mark synthetic breach state so priority recalculation verifies reset when new slaDueAt is in future
      await SupportTicket.updateOne(
        { _id: created.id, tenantId: TENANT_A },
        { $set: { slaBreachedNotified: true, slaBreachedAt: new Date() } },
      ).setOptions({ skipTenantFilter: true })

      const updated = await ticketService.updateTicket({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: created.id,
        updates: { priority: "urgent" },
      })

      const createdAtMs = new Date(updated.createdAt).getTime()
      const urgentDueMs = new Date(updated.slaDueAt).getTime()
      const expectedUrgentDueMs = createdAtMs + 2 * 60 * 60 * 1000

      assert(
        Math.abs(urgentDueMs - expectedUrgentDueMs) <= 2000,
        `Expected urgent SLA = createdAt + 2h, diff=${Math.abs(urgentDueMs - expectedUrgentDueMs)}ms`,
      )
      assert.strictEqual(updated.slaBreachedNotified, false, "Expected slaBreachedNotified reset")
      assert.strictEqual(updated.slaBreachedAt, null, "Expected slaBreachedAt reset")
    })

    await checkAsync("scanAndNotifyBreachedTickets detects cross-tenant overdue tickets, logs system msg, notifies & is 100% idempotent", async () => {
      pushNotificationService.clearDispatchedHistory()

      const now = new Date()
      const overdueAssignedA = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Overdue assigned ticket A",
          priority: "high",
          assignedTo: agentA._id.toString(),
        },
      })
      const overdueUnassignedB = await ticketService.createTicket({
        tenantId: TENANT_B,
        user: actorB,
        payload: {
          subject: "Overdue unassigned ticket B",
          priority: "urgent",
        },
      })
      const pausedOverdueA = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Paused customer wait ticket A",
          priority: "high",
        },
      })
      const resolvedOverdueA = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Resolved overdue ticket A",
          priority: "high",
        },
      })
      const futureOpenA = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Future non-overdue ticket A",
          priority: "low",
        },
      })

      const pastDue = new Date(now.getTime() - 15 * 60 * 1000)

      await SupportTicket.updateOne(
        { _id: overdueAssignedA.id },
        { $set: { slaDueAt: pastDue, status: "open", slaPausedAt: null, slaBreachedNotified: false } },
      ).setOptions({ skipTenantFilter: true })

      await SupportTicket.updateOne(
        { _id: overdueUnassignedB.id },
        { $set: { slaDueAt: pastDue, status: "in_progress", slaPausedAt: null, slaBreachedNotified: false } },
      ).setOptions({ skipTenantFilter: true })

      await SupportTicket.updateOne(
        { _id: pausedOverdueA.id },
        { $set: { slaDueAt: pastDue, status: "waiting_customer", slaPausedAt: pastDue, slaBreachedNotified: false } },
      ).setOptions({ skipTenantFilter: true })

      await SupportTicket.updateOne(
        { _id: resolvedOverdueA.id },
        { $set: { slaDueAt: pastDue, status: "resolved", resolvedAt: now, slaPausedAt: null, slaBreachedNotified: false } },
      ).setOptions({ skipTenantFilter: true })

      pushNotificationService.clearDispatchedHistory()

      const scan1 = await scanAndNotifyBreachedTickets({ now, batchSize: 100 })
      assert(scan1.ticketIds.includes(overdueAssignedA.id), "Expected overdue assigned ticket A in breached ticketIds")
      assert(scan1.ticketIds.includes(overdueUnassignedB.id), "Expected overdue unassigned ticket B in breached ticketIds")
      assert(!scan1.ticketIds.includes(pausedOverdueA.id), "Paused ticket must NOT breach")
      assert(!scan1.ticketIds.includes(resolvedOverdueA.id), "Resolved ticket must NOT breach")
      assert(!scan1.ticketIds.includes(futureOpenA.id), "Future SLA ticket must NOT breach")

      // Verify DB flags and system message
      const [dbA, dbB, dbPaused] = await Promise.all([
        SupportTicket.findById(overdueAssignedA.id).setOptions({ skipTenantFilter: true }).lean(),
        SupportTicket.findById(overdueUnassignedB.id).setOptions({ skipTenantFilter: true }).lean(),
        SupportTicket.findById(pausedOverdueA.id).setOptions({ skipTenantFilter: true }).lean(),
      ])

      assert.strictEqual(dbA.slaBreachedNotified, true)
      assert(dbA.slaBreachedAt, "Expected slaBreachedAt populated on ticket A")
      assert.strictEqual(dbB.slaBreachedNotified, true)
      assert(dbB.slaBreachedAt, "Expected slaBreachedAt populated on ticket B")
      assert.strictEqual(dbPaused.slaBreachedNotified, false, "Expected paused ticket untouched")

      const [sysMsgA, sysMsgB] = await Promise.all([
        TicketMessage.findOne({
          ticketId: overdueAssignedA.id,
          senderType: "system",
          body: /SLA breached/i,
        })
          .setOptions({ skipTenantFilter: true })
          .lean(),
        TicketMessage.findOne({
          ticketId: overdueUnassignedB.id,
          senderType: "system",
          body: /SLA breached/i,
        })
          .setOptions({ skipTenantFilter: true })
          .lean(),
      ])

      assert(sysMsgA, "Expected system SLA breach message on ticket A")
      assert(sysMsgB, "Expected system SLA breach message on ticket B")

      // Verify push notification dispatches (assignee on A, Account Admin fallback on unassigned B)
      const history = pushNotificationService.getDispatchedHistory()
      const breachNotifA = history.find(
        (h) => h.type === "TICKET_SLA_BREACHED" && h.ticketId === overdueAssignedA.id && h.agentId === agentA._id.toString(),
      )
      const breachNotifB = history.find(
        (h) => h.type === "TICKET_SLA_BREACHED" && h.ticketId === overdueUnassignedB.id && h.agentId === adminB._id.toString(),
      )
      assert(breachNotifA, "Expected SLA breach alert pushed to assigned Agent A")
      assert(breachNotifB, "Expected SLA breach alert pushed to fallback Account Admin B for unassigned ticket")

      // Immediate second run must return breachedCount: 0 (100% idempotent)
      pushNotificationService.clearDispatchedHistory()
      const scan2 = await scanAndNotifyBreachedTickets({ now, batchSize: 100 })
      assert.strictEqual(scan2.breachedCount, 0, "Second immediate scan must report breachedCount: 0")
      assert.strictEqual(scan2.ticketIds.length, 0, "Second immediate scan must report empty ticketIds")
      assert.strictEqual(
        pushNotificationService.getDispatchedHistory().length,
        0,
        "Zero duplicate notifications on second scan",
      )
    })

    await checkAsync("Assignment notification hook & non-fatal customer email helpers handle missing & active SMTP cleanly", async () => {
      pushNotificationService.clearDispatchedHistory()

      // Without SMTP configured, customer email must safely no-op and ticket creation succeeds
      const assignedOnCreate = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Assign notify & unconfigured SMTP resilience",
          priority: "medium",
          source: "public_form",
          customerName: "Customer Test",
          customerEmail: "customer@example.com",
          assignedTo: agentA._id.toString(),
        },
      })

      let history = pushNotificationService.getDispatchedHistory()
      const createAssignNotif = history.find(
        (h) => h.type === "TICKET_ASSIGNED" && h.ticketId === assignedOnCreate.id && h.agentId === agentA._id.toString(),
      )
      assert(createAssignNotif, "Expected TICKET_ASSIGNED notification on createTicket")
      assert(
        createAssignNotif.payload.notification.title.includes(`Ticket #${assignedOnCreate.ticketNumber} assigned to you`),
        "Expected exact ticket assignment message format",
      )

      // Reassign to Admin A -> should fire assignment notification for Admin A
      pushNotificationService.clearDispatchedHistory()
      await ticketService.updateTicket({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: assignedOnCreate.id,
        updates: { assignedTo: adminA._id.toString() },
      })

      history = pushNotificationService.getDispatchedHistory()
      const reassignNotif = history.find(
        (h) => h.type === "TICKET_ASSIGNED" && h.ticketId === assignedOnCreate.id && h.agentId === adminA._id.toString(),
      )
      assert(reassignNotif, "Expected TICKET_ASSIGNED notification on updateTicket assignee change")

      // Verify unconfigured Tenant B skips email cleanly
      const unconfiguredRes = await ticketService.sendTenantSmtpEmailIfConfigured({
        tenantId: TENANT_B,
        to: "customer@example.com",
        subject: "Test skipped",
        body: "Should skip cleanly",
      })
      assert.strictEqual(unconfiguredRes.sent, false)
      assert.strictEqual(unconfiguredRes.reason, "smtp_not_configured")

      // Enable active simulated SMTP config for Tenant A & test creation + public reply customer emails
      await TenantEmailConfig.create({
        tenantId: TENANT_A,
        senderName: "Tenant A Support",
        senderEmail: `support_${TEST_TAG}@tenant-a.test`,
        replyToEmail: `support_${TEST_TAG}@tenant-a.test`,
        smtpHost: "leads365-test.local",
        smtpPort: 587,
        isActive: true,
      })

      const publicTicket = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Customer confirmation email test",
          source: "public_form",
          customerName: "Riya",
          customerEmail: "riya@example.com",
        },
      })
      assert(publicTicket.ticketNumber, "Expected public_form ticket with active SMTP to succeed")

      const replyResult = await ticketService.addTicketMessage({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: publicTicket.id,
        payload: {
          body: "We have resolved your billing discrepancy.",
          isInternalNote: false,
          notifyCustomer: true,
        },
      })
      assert(replyResult.message, "Expected public reply with notifyCustomer: true to succeed cleanly")

      const configuredEmailRes = await ticketService.sendTenantSmtpEmailIfConfigured({
        tenantId: TENANT_A,
        to: "riya@example.com",
        subject: `[Ticket #${publicTicket.ticketNumber}] Update`,
        body: "Status update",
      })
      assert.strictEqual(configuredEmailRes.sent, true)
    })
  } catch (fatalErr) {
    console.error("FATAL TEST ERROR:", fatalErr)
    failed++
  } finally {
    await cleanupSyntheticTestData()

    const [leftTickets, leftMessages, leftCounters, leftEmails, leftAudits, leftRoles, leftUsers, leftAccounts] =
      await Promise.all([
        SupportTicket.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
        TicketMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
        TicketCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
        TenantEmailConfig.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
        AuditLog.collection.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
        Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
        User.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
        Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
      ])

    console.log(
      `\n🧹 Synthetic cleanup verified: SupportTicket=${leftTickets}, TicketMessage=${leftMessages}, TicketCounter=${leftCounters}, ` +
        `TenantEmailConfig=${leftEmails}, AuditLog=${leftAudits}, Role=${leftRoles}, User=${leftUsers}, Account=${leftAccounts}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`PHASE 4 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
