const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const dotenv = require("dotenv")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const SupportTicket = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const TicketCounter = require("../models/TicketCounter")
const { getNextTicketNumber } = TicketCounter
const Role = require("../models/Role")
const { SYSTEM_ROLES } = Role
const RolePermission = require("../models/RolePermission")
const {
  PERMISSION_MODULES,
  ALLOWED_PERMISSIONS,
  DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
} = RolePermission
const {
  isPermissionCoveredByCeiling,
  getUserScope,
  hasPermission,
  scopeFilter,
  checkDirectObjectAccess,
} = require("../utils/rbacScope")
const { runWithTenantContext } = require("../middleware/tenantContext")
const { backfillTicketRolePermissions } = require("../scripts/backfillTicketRolePermissions")

const TS = Date.now()
const TENANT_A = `TEST_TKT_P1_A_${TS}`
const TENANT_B = `TEST_TKT_P1_B_${TS}`

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    console.log(`  ✅ PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  ❌ FAIL: ${name} -> ${err.message}`)
    failed++
  }
}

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
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
  ])
}

async function runTests() {
  console.log("\n=====================================================================")
  console.log("🚀 VERIFYING SUPPORT TICKET PHASE 1: MODELS, COUNTER, ISOLATION & RBAC")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  try {
    await connectDB()
    await Promise.all([SupportTicket.init(), TicketMessage.init(), TicketCounter.init()])

    // =========================================================================
    // SUITE 1: SupportTicket & TicketMessage Models, Defaults, Enums & Indexes
    // =========================================================================
    console.log("📋 Suite 1: SupportTicket & TicketMessage Schemas, Defaults, Validation & Indexes")

    let ticketA1 = null
    const sampleMediaId = new mongoose.Types.ObjectId()
    const sampleLeadId = new mongoose.Types.ObjectId()
    const sampleUserId = new mongoose.Types.ObjectId()
    const workspace1Id = new mongoose.Types.ObjectId()
    const workspace2Id = new mongoose.Types.ObjectId()

    await checkAsync("SupportTicket creation applies defaults, trimming, and soft-delete fields", async () => {
      ticketA1 = await SupportTicket.create({
        tenantId: TENANT_A,
        workspaceId: workspace1Id,
        ticketNumber: "tkt-1001",
        subject: "   Unable to export leads CSV   ",
        leadId: sampleLeadId,
        assignedTo: sampleUserId,
        createdBy: sampleUserId,
      })

      assert.strictEqual(ticketA1.ticketNumber, "TKT-1001")
      assert.strictEqual(ticketA1.subject, "Unable to export leads CSV")
      assert.strictEqual(ticketA1.description, "")
      assert.strictEqual(ticketA1.category, "general")
      assert.strictEqual(ticketA1.priority, "medium")
      assert.strictEqual(ticketA1.status, "open")
      assert.strictEqual(ticketA1.source, "manual")
      assert.strictEqual(ticketA1.slaBreachedNotified, false)
      assert.strictEqual(ticketA1.isDeleted, false)
      assert.strictEqual(ticketA1.deletedAt, null)
      assert.strictEqual(ticketA1.deletedBy, null)
      assert.deepStrictEqual(ticketA1.tags, [])
      assert(ticketA1.createdAt instanceof Date, "createdAt timestamp must be set")
      assert(ticketA1.updatedAt instanceof Date, "updatedAt timestamp must be set")
    })

    await checkAsync("SupportTicket validates enums, required fields, and subject maxlength", async () => {
      await assert.rejects(
        () =>
          SupportTicket.create({
            tenantId: TENANT_A,
            ticketNumber: "TKT-9001",
            subject: "Bad priority",
            priority: "critical",
          }),
        /Invalid priority|enum/i,
      )
      await assert.rejects(
        () =>
          SupportTicket.create({
            tenantId: TENANT_A,
            ticketNumber: "TKT-9002",
            subject: "Bad status",
            status: "archived",
          }),
        /Invalid status|enum/i,
      )
      await assert.rejects(
        () =>
          SupportTicket.create({
            tenantId: TENANT_A,
            ticketNumber: "TKT-9003",
            subject: "Bad source",
            source: "telegram",
          }),
        /Invalid source|enum/i,
      )
      await assert.rejects(
        () =>
          SupportTicket.create({
            tenantId: TENANT_A,
            ticketNumber: "TKT-9004",
            subject: "x".repeat(201),
          }),
        /200 characters|maxlength/i,
      )
    })

    await checkAsync("SupportTicket enforces unique { tenantId, ticketNumber } per tenant only", async () => {
      await assert.rejects(
        () =>
          SupportTicket.create({
            tenantId: TENANT_A,
            ticketNumber: "TKT-1001",
            subject: "Duplicate ticket number in Tenant A",
          }),
        (err) => err && err.code === 11000,
      )

      const ticketB1 = await SupportTicket.create({
        tenantId: TENANT_B,
        ticketNumber: "TKT-1001",
        subject: "Same ticket number allowed in Tenant B",
      })
      assert.strictEqual(ticketB1.ticketNumber, "TKT-1001")
    })

    await checkAsync("SupportTicket has all required compound indexes", async () => {
      const indexes = await SupportTicket.collection.indexes()
      const hasKey = (expectedKeys, opts = {}) =>
        indexes.some((idx) => {
          const keysMatch = JSON.stringify(idx.key) === JSON.stringify(expectedKeys)
          if (!keysMatch) return false
          if (opts.unique && !idx.unique) return false
          return true
        })

      assert(hasKey({ tenantId: 1, ticketNumber: 1 }, { unique: true }), "Unique { tenantId, ticketNumber } index missing")
      assert(hasKey({ tenantId: 1, workspaceId: 1, status: 1, updatedAt: -1 }), "Workspace/status/updatedAt index missing")
      assert(hasKey({ tenantId: 1, assignedTo: 1, status: 1 }), "AssignedTo/status index missing")
      assert(hasKey({ tenantId: 1, leadId: 1 }), "LeadId index missing")
      assert(hasKey({ tenantId: 1, status: 1, slaDueAt: 1, slaBreachedNotified: 1 }), "SLA index missing")
    })

    await checkAsync("TicketMessage creation, defaults, enum validation, attachments & index", async () => {
      const msg = await TicketMessage.create({
        tenantId: TENANT_A,
        workspaceId: workspace1Id,
        ticketId: ticketA1._id,
        senderType: "agent",
        senderId: sampleUserId,
        senderName: "Agent Alice",
        body: "   Investigating CSV export issue now.   ",
        attachments: [
          {
            mediaFileId: sampleMediaId,
            url: "https://cdn.example.com/log.txt",
            filename: "log.txt",
            mimeType: "text/plain",
            size: 1024,
          },
        ],
      })

      assert.strictEqual(msg.body, "Investigating CSV export issue now.")
      assert.strictEqual(msg.isInternalNote, false)
      assert.strictEqual(msg.channel, "crm")
      assert.strictEqual(msg.attachments.length, 1)
      assert.strictEqual(msg.attachments[0].mediaFileId.toString(), sampleMediaId.toString())
      assert.strictEqual(msg.attachments[0].filename, "log.txt")
      assert(msg.createdAt instanceof Date)

      await assert.rejects(
        () =>
          TicketMessage.create({
            tenantId: TENANT_A,
            ticketId: ticketA1._id,
            senderType: "bot",
            body: "Invalid sender",
          }),
        /Invalid sender type|enum/i,
      )
      await assert.rejects(
        () =>
          TicketMessage.create({
            tenantId: TENANT_A,
            ticketId: ticketA1._id,
            senderType: "system",
            channel: "sms",
            body: "Invalid channel",
          }),
        /Invalid channel|enum/i,
      )

      const msgIndexes = await TicketMessage.collection.indexes()
      assert(
        msgIndexes.some((idx) => JSON.stringify(idx.key) === JSON.stringify({ tenantId: 1, ticketId: 1, createdAt: 1 })),
        "TicketMessage { tenantId, ticketId, createdAt } compound index missing",
      )
    })

    // =========================================================================
    // SUITE 2: Atomic Per-Tenant Ticket Counter Under Concurrency
    // =========================================================================
    console.log("\n📋 Suite 2: Atomic Per-Tenant Ticket Counter (Parallel Concurrency)")

    await checkAsync("Parallel Promise.all getNextTicketNumber generates TKT-1001..TKT-1005 with zero duplicates", async () => {
      const counterIndexes = await TicketCounter.collection.indexes()
      assert(
        counterIndexes.some((idx) => JSON.stringify(idx.key) === JSON.stringify({ tenantId: 1 }) && idx.unique === true),
        "TicketCounter unique { tenantId: 1 } index missing",
      )

      const resultsA = await Promise.all([
        getNextTicketNumber(TENANT_A),
        getNextTicketNumber(TENANT_A),
        getNextTicketNumber(TENANT_A),
        getNextTicketNumber(TENANT_A),
        getNextTicketNumber(TENANT_A),
      ])

      assert.strictEqual(resultsA.length, 5)
      assert.strictEqual(new Set(resultsA).size, 5, `Duplicate ticket numbers produced: ${resultsA.join(", ")}`)
      const sortedA = [...resultsA].sort()
      assert.deepStrictEqual(sortedA, ["TKT-1001", "TKT-1002", "TKT-1003", "TKT-1004", "TKT-1005"])

      const firstB = await getNextTicketNumber(TENANT_B)
      assert.strictEqual(firstB, "TKT-1001", "Tenant B must start independently at TKT-1001")
    })

    // =========================================================================
    // SUITE 3: Multi-Tenant & Workspace Isolation via tenantIsolationPlugin
    // =========================================================================
    console.log("\n📋 Suite 3: tenantIsolationPlugin Cross-Tenant & Workspace Isolation")

    await checkAsync("tenantIsolationPlugin blocks cross-tenant reads, aggregations, and writes", async () => {
      const ticketB2 = await runWithTenantContext({ tenantId: TENANT_B, workspaceId: workspace2Id, mode: "single_workspace" }, () =>
        SupportTicket.create({
          ticketNumber: "TKT-1002",
          subject: "Tenant B confidential ticket",
        }),
      )
      const msgB2 = await runWithTenantContext({ tenantId: TENANT_B, workspaceId: workspace2Id, mode: "single_workspace" }, () =>
        TicketMessage.create({
          ticketId: ticketB2._id,
          senderType: "customer",
          body: "Tenant B private reply",
        }),
      )

      await runWithTenantContext({ tenantId: TENANT_A, mode: "standalone" }, async () => {
        const ticketsA = await SupportTicket.find({}).lean()
        assert(ticketsA.length >= 1)
        assert(ticketsA.every((t) => t.tenantId === TENANT_A), "Tenant A query leaked another tenant's tickets")
        assert.strictEqual(await SupportTicket.findOne({ _id: ticketB2._id }).lean(), null)

        const msgsA = await TicketMessage.find({}).lean()
        assert(msgsA.length >= 1)
        assert(msgsA.every((m) => m.tenantId === TENANT_A), "Tenant A query leaked another tenant's messages")
        assert.strictEqual(await TicketMessage.findOne({ _id: msgB2._id }).lean(), null)

        const aggTickets = await SupportTicket.aggregate([{ $match: {} }])
        assert(aggTickets.every((t) => t.tenantId === TENANT_A), "Aggregate leaked cross-tenant tickets")

        await assert.rejects(() => SupportTicket.findOne({ tenantId: TENANT_B }), /Cross-tenant query violation/)
        await assert.rejects(() => TicketMessage.findOne({ tenantId: TENANT_B }), /Cross-tenant query violation/)
        await assert.rejects(() => getNextTicketNumber(TENANT_B), /Cross-tenant query violation/)
        await assert.rejects(
          () =>
            SupportTicket.create({
              tenantId: TENANT_B,
              ticketNumber: "TKT-9999",
              subject: "Cross tenant write attempt",
            }),
          /Cross-tenant mutation denied/,
        )
      })

      // Single-workspace scoping blocks reading workspace1 ticket from workspace2 context
      await runWithTenantContext({ tenantId: TENANT_A, workspaceId: workspace2Id, mode: "single_workspace" }, async () => {
        const foundInWs2 = await SupportTicket.findOne({ _id: ticketA1._id }).lean()
        assert.strictEqual(foundInWs2, null, "Workspace 2 context must not see Workspace 1 ticket")
      })
    })

    // =========================================================================
    // SUITE 4: RBAC Permission Registry, Default Templates, Scope Helpers & Backfill
    // =========================================================================
    console.log("\n📋 Suite 4: RBAC Permission Registry, Scope Helpers & Idempotent Backfill")

    check("RolePermission registry contains Support Tickets module and all 5 permission actions", () => {
      const ticketMod = PERMISSION_MODULES.find((m) => m.module === "Support Tickets")
      assert(ticketMod, "Support Tickets module missing from PERMISSION_MODULES")

      const expectedKeys = [
        "tickets.view.all",
        "tickets.view.team",
        "tickets.view.own",
        "tickets.view",
        "tickets.create",
        "tickets.edit.all",
        "tickets.edit.team",
        "tickets.edit.own",
        "tickets.edit",
        "tickets.assign",
        "tickets.delete.all",
        "tickets.delete.team",
        "tickets.delete.own",
        "tickets.delete",
      ]
      for (const key of expectedKeys) {
        assert(ALLOWED_PERMISSIONS.includes(key), `ALLOWED_PERMISSIONS missing '${key}'`)
      }

      for (const actionPerm of ["tickets.view", "tickets.create", "tickets.edit", "tickets.assign", "tickets.delete"]) {
        assert(
          DEFAULT_ACCOUNT_ADMIN_PERMISSIONS.includes(actionPerm),
          `DEFAULT_ACCOUNT_ADMIN_PERMISSIONS missing '${actionPerm}'`,
        )
      }

      for (const modPerm of ticketMod.permissions) {
        assert(
          isPermissionCoveredByCeiling(modPerm.key, DEFAULT_ACCOUNT_ADMIN_PERMISSIONS),
          `Ceiling must cover module permission '${modPerm.key}'`,
        )
      }
    })

    check("SYSTEM_ROLES grant Admin all 5 ticket perms and Staff scoped view/create/edit without delete", () => {
      const bySlug = new Map(SYSTEM_ROLES.map((r) => [r.slug, r.permissions]))

      for (const perm of ["tickets.view", "tickets.create", "tickets.edit", "tickets.assign", "tickets.delete"]) {
        assert(bySlug.get("account_admin").includes(perm), `account_admin missing '${perm}'`)
      }

      for (const staffSlug of ["agent", "sales_executive", "telecaller"]) {
        const perms = bySlug.get(staffSlug)
        assert(perms.includes("tickets.view.own"), `${staffSlug} missing tickets.view.own`)
        assert(perms.includes("tickets.create"), `${staffSlug} missing tickets.create`)
        assert(perms.includes("tickets.edit.own"), `${staffSlug} missing tickets.edit.own`)
        assert(!perms.some((p) => p.startsWith("tickets.delete")), `${staffSlug} must NOT have delete`)
        assert(!perms.includes("tickets.assign"), `${staffSlug} must NOT have assign`)
      }

      assert(bySlug.get("viewer").includes("tickets.view.team"))
      assert(!bySlug.get("viewer").some((p) => p.startsWith("tickets.edit") || p.startsWith("tickets.delete") || p === "tickets.create"))
    })

    await checkAsync("rbacScope resolves Admin vs Agent vs Viewer scopes accurately on SupportTicket docs", async () => {
      const adminUserId = new mongoose.Types.ObjectId()
      const agentAId = new mongoose.Types.ObjectId()
      const agentBId = new mongoose.Types.ObjectId()

      const adminUser = {
        id: adminUserId.toString(),
        tenantId: TENANT_A,
        role: "account_admin",
        permissions: [...DEFAULT_ACCOUNT_ADMIN_PERMISSIONS],
      }
      const agentUser = {
        id: agentAId.toString(),
        tenantId: TENANT_A,
        role: "agent",
        permissions: SYSTEM_ROLES.find((r) => r.slug === "agent").permissions,
      }
      const viewerUser = {
        id: new mongoose.Types.ObjectId().toString(),
        tenantId: TENANT_A,
        role: "viewer",
        permissions: SYSTEM_ROLES.find((r) => r.slug === "viewer").permissions,
      }

      assert.strictEqual(hasPermission(adminUser, "tickets.view.all"), true)
      assert.strictEqual(hasPermission(adminUser, "tickets.create"), true)
      assert.strictEqual(hasPermission(adminUser, "tickets.edit.all"), true)
      assert.strictEqual(hasPermission(adminUser, "tickets.assign"), true)
      assert.strictEqual(hasPermission(adminUser, "tickets.delete.all"), true)
      assert.strictEqual(getUserScope(adminUser.permissions, "tickets", "view"), "all")

      assert.strictEqual(hasPermission(agentUser, "tickets.view.own"), true)
      assert.strictEqual(hasPermission(agentUser, "tickets.view.all"), false)
      assert.strictEqual(hasPermission(agentUser, "tickets.create"), true)
      assert.strictEqual(hasPermission(agentUser, "tickets.edit.own"), true)
      assert.strictEqual(hasPermission(agentUser, "tickets.assign"), false)
      assert.strictEqual(hasPermission(agentUser, "tickets.delete"), false)
      assert.strictEqual(hasPermission(agentUser, "tickets.delete.own"), false)
      assert.strictEqual(getUserScope(agentUser.permissions, "tickets", "view"), "own")

      const adminFilter = await scopeFilter(adminUser, "tickets", "view")
      assert.deepStrictEqual(adminFilter, {})

      const agentViewFilter = await scopeFilter(agentUser, "tickets", "view")
      assert(Array.isArray(agentViewFilter.$or) && agentViewFilter.$or.length === 2)

      const agentDeleteFilter = await scopeFilter(agentUser, "tickets", "delete")
      assert.deepStrictEqual(agentDeleteFilter, { _id: null })

      const ownTicket = { tenantId: TENANT_A, assignedTo: agentAId, createdBy: agentBId }
      const otherTicket = { tenantId: TENANT_A, assignedTo: agentBId, createdBy: agentBId }
      const crossTenantTicket = { tenantId: TENANT_B, assignedTo: agentAId, createdBy: agentAId }

      assert.strictEqual((await checkDirectObjectAccess(adminUser, otherTicket, "tickets", "delete")).allowed, true)
      assert.strictEqual((await checkDirectObjectAccess(adminUser, otherTicket, "tickets", "assign")).allowed, true)
      assert.strictEqual((await checkDirectObjectAccess(agentUser, ownTicket, "tickets", "view")).allowed, true)
      assert.strictEqual((await checkDirectObjectAccess(agentUser, ownTicket, "tickets", "edit")).allowed, true)
      assert.strictEqual((await checkDirectObjectAccess(agentUser, ownTicket, "tickets", "delete")).allowed, false)
      assert.strictEqual((await checkDirectObjectAccess(agentUser, ownTicket, "tickets", "assign")).allowed, false)
      assert.strictEqual((await checkDirectObjectAccess(agentUser, otherTicket, "tickets", "view")).allowed, false)
      assert.strictEqual((await checkDirectObjectAccess(agentUser, crossTenantTicket, "tickets", "view")).allowed, false)
      assert.strictEqual((await checkDirectObjectAccess(viewerUser, ownTicket, "tickets", "edit")).allowed, false)
    })

    await checkAsync("backfillTicketRolePermissions is dry-run safe, idempotent, and preserves custom/customized roles", async () => {
      await Role.insertMany([
        {
          tenantId: TENANT_A,
          name: "Account Admin",
          slug: "account_admin",
          isSystem: true,
          isCustomized: false,
          permissions: ["dashboard.view", "leads.view"],
        },
        {
          tenantId: TENANT_A,
          name: "Agent",
          slug: "agent",
          isSystem: true,
          isCustomized: false,
          permissions: ["dashboard.view", "leads.view.own"],
        },
        {
          tenantId: TENANT_A,
          name: "Manager",
          slug: "manager",
          isSystem: true,
          isCustomized: true,
          permissions: ["dashboard.view", "leads.view.all"],
        },
        {
          tenantId: TENANT_A,
          name: "Custom Support",
          slug: "custom_support",
          isSystem: false,
          isCustomized: true,
          permissions: ["dashboard.view"],
        },
      ])

      const drySummary = await backfillTicketRolePermissions({
        dryRun: true,
        tenantIds: [TENANT_A],
        includeCeiling: false,
        ceilingOverride: DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
      })
      assert.strictEqual(drySummary.rolesUpdated, 2)
      assert.strictEqual(drySummary.rolesSkippedCustom, 1)
      assert.strictEqual(drySummary.rolesSkippedCustomized, 1)

      const agentAfterDry = await Role.findOne({ tenantId: TENANT_A, slug: "agent" }).setOptions({ skipTenantFilter: true }).lean()
      assert(!agentAfterDry.permissions.includes("tickets.view.own"), "Dry run must not mutate DB")

      const liveSummary1 = await backfillTicketRolePermissions({
        dryRun: false,
        tenantIds: [TENANT_A],
        includeCeiling: false,
        ceilingOverride: DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
      })
      assert.strictEqual(liveSummary1.rolesUpdated, 2)

      const rolesAfter = await Role.find({ tenantId: TENANT_A }).setOptions({ skipTenantFilter: true }).lean()
      const bySlug = new Map(rolesAfter.map((r) => [r.slug, r]))

      assert(bySlug.get("account_admin").permissions.includes("leads.view"), "Existing permissions preserved")
      assert(bySlug.get("account_admin").permissions.includes("tickets.delete"), "Admin ticket permissions added")
      assert(bySlug.get("agent").permissions.includes("leads.view.own"), "Agent existing permissions preserved")
      assert(bySlug.get("agent").permissions.includes("tickets.view.own"), "Agent ticket permissions added")
      assert(!bySlug.get("agent").permissions.some((p) => p.startsWith("tickets.delete")), "Agent must not get delete")
      assert.deepStrictEqual(bySlug.get("manager").permissions, ["dashboard.view", "leads.view.all"], "Customized system role untouched")
      assert.deepStrictEqual(bySlug.get("custom_support").permissions, ["dashboard.view"], "Custom role untouched")

      const liveSummary2 = await backfillTicketRolePermissions({
        dryRun: false,
        tenantIds: [TENANT_A],
        includeCeiling: false,
        ceilingOverride: DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
      })
      assert.strictEqual(liveSummary2.rolesUpdated, 0, "Second run must be 100% idempotent")
    })
  } catch (err) {
    console.error("\n❌ Unexpected error during verification:", err)
    failed++
  } finally {
    await cleanupSyntheticTestData()
    const [leftTickets, leftMessages, leftCounters, leftRoles] = await Promise.all([
      SupportTicket.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
    ])
    console.log(
      `\n🧹 Synthetic cleanup verified: SupportTicket=${leftTickets}, TicketMessage=${leftMessages}, TicketCounter=${leftCounters}, Role=${leftRoles}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }
    console.log("\n=====================================================================")
    console.log(`PHASE 1 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
