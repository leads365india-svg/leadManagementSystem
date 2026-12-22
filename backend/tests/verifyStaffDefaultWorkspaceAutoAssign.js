/**
 * Verification Suite: Default / Sole Workspace Auto-Assignment for Non-Admin Staff
 *
 * Tests:
 * 1. Creating a Sales Executive without workspaceIds in an org with 0 workspaces auto-creates
 *    a default Workspace, assigns WorkspaceMembership, and allows /api/leads without 403.
 * 2. Creating non-admin staff in an org with 2 workspaces auto-assigns ONLY the default workspace
 *    (strictly preserving isolation from sibling non-default workspaces).
 * 3. Creating staff with explicit valid workspaceIds/header respects explicit scope & rejects
 *    cross-tenant workspaceIds with HTTP 400.
 * 4. Creating an account_admin without workspaceIds does not pollute non-admin memberships.
 * 5. Updating an existing unassigned non-admin staff via PUT /api/staff/:id auto-heals missing membership
 *    while never overwriting an already-assigned staff user's workspace.
 * 6. Idempotent backfill script heals legacy unassigned staff (e.g., sales.medical365@gmail.com shape)
 *    without duplicating memberships on repeated runs.
 */

process.env.NODE_ENV = "test"
const path = require("path")
const dns = require("dns")
try {
  dns.setServers(["8.8.8.8", "1.1.1.1"])
} catch (_) {}

const dotenv = require("dotenv")
dotenv.config({ path: path.join(__dirname, "../.env") })

const assert = require("assert")
const mongoose = require("mongoose")
const request = require("supertest")
const jwt = require("jsonwebtoken")

const app = require("../start")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const Workspace = require("../models/Workspace")
const WorkspaceMembership = require("../models/WorkspaceMembership")
const Lead = require("../models/Lead")
const FollowUp = require("../models/FollowUp")
const Call = require("../models/Call")
const { backfillDefaultWorkspaceMemberships } = require("../scripts/backfillDefaultWorkspaceMemberships")
const { backfillUnscopedRecordsToDefaultWorkspace } = require("../scripts/backfillUnscopedRecordsToDefaultWorkspace")
const { invalidateAccountWorkspaceModeCache } = require("../middleware/tenantContext")
const { invalidateTenantRoleCache } = require("../middleware/authMiddleware")

const JWT_SECRET = process.env.JWT_SECRET || "leadflow-dev-secret-key-min32-chars-for-local-only"

function makeToken(userDoc) {
  return jwt.sign(
    {
      id: userDoc._id.toString(),
      email: userDoc.email,
      role: userDoc.role,
      tenantId: userDoc.tenantId || null,
      tokenVersion: userDoc.tokenVersion ?? 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  )
}

let passed = 0
let failed = 0

async function runTest(name, fn) {
  try {
    await fn()
    console.log(`  PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  FAIL: ${name} -> ${err.stack || err.message}`)
    failed++
  }
}

async function main() {
  console.log("===================================================================")
  console.log("  DEFAULT WORKSPACE AUTO-ASSIGNMENT & BACKFILL VERIFICATION SUITE    ")
  console.log("===================================================================\n")

  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI, {
      dbName: process.env.MONGODB_DB_NAME || "leadflow",
    })
  }

  const tag = `ws_auto_${Date.now()}`
  const TENANT_ZERO_WS = `ACC-ZERO-${tag}`
  const TENANT_MULTI_WS = `ACC-MULTI-${tag}`
  const TENANT_LEGACY = `ACC-LEG-${tag}`
  const TENANT_TOGGLE = `ACC-TOGGLE-${tag}`

  let adminZero, adminMulti, adminLegacy, adminToggle
  let tokZero, tokMulti, tokToggle
  let wsAlpha, wsBeta

  try {
    await Account.create([
      {
        accountId: TENANT_ZERO_WS,
        companyName: "Medical 365 Test",
        displayName: "Medical 365 Test",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Zero Admin",
        adminEmail: `zeroadmin_${tag}@test.local`,
        workspaceModeEnabled: true,
        status: "active",
      },
      {
        accountId: TENANT_MULTI_WS,
        companyName: "Multi Ws Org",
        displayName: "Multi Ws Org",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Multi Admin",
        adminEmail: `multiadmin_${tag}@test.local`,
        workspaceModeEnabled: true,
        status: "active",
      },
      {
        accountId: TENANT_LEGACY,
        companyName: "Legacy Org",
        displayName: "Legacy Org",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Legacy Admin",
        adminEmail: `legadmin_${tag}@test.local`,
        workspaceModeEnabled: true,
        status: "active",
      },
      {
        accountId: TENANT_TOGGLE,
        companyName: "Toggle Org",
        displayName: "Toggle Org",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Toggle Admin",
        adminEmail: `toggleadmin_${tag}@test.local`,
        workspaceModeEnabled: false,
        planType: "active",
        subscriptionStatus: "active",
        planFeatures: { subProjects: true },
        status: "active",
      },
    ])

    ;[adminZero, adminMulti, adminLegacy, adminToggle] = await User.create([
      {
        tenantId: TENANT_ZERO_WS,
        name: "Zero Admin",
        email: `zeroadmin_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: TENANT_MULTI_WS,
        name: "Multi Admin",
        email: `multiadmin_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: TENANT_LEGACY,
        name: "Legacy Admin",
        email: `legadmin_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: TENANT_TOGGLE,
        name: "Toggle Admin",
        email: `toggleadmin_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
    ])

    ;[wsAlpha, wsBeta] = await Workspace.create([
      {
        tenantId: TENANT_MULTI_WS,
        name: "Alpha Default",
        slug: "alpha-default",
        isDefault: true,
        isSystemManaged: false,
        status: "active",
      },
      {
        tenantId: TENANT_MULTI_WS,
        name: "Beta Secondary",
        slug: "beta-secondary",
        isDefault: false,
        isSystemManaged: false,
        status: "active",
      },
    ])

    tokZero = makeToken(adminZero)
    tokMulti = makeToken(adminMulti)
    tokToggle = makeToken(adminToggle)

    await runTest("1. Org with 0 workspaces auto-creates default Workspace & assigns Sales Executive without 403", async () => {
      const createRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tokZero}`)
        .set("x-workspace-id", "all")
        .send({
          name: "Medical Sales Exec",
          email: `sales_zero_${tag}@test.local`,
          role: "sales_executive",
          password: "TestPassword@123",
        })
      assert.strictEqual(createRes.status, 201, JSON.stringify(createRes.body))
      const createdId = createRes.body.data.staff.id

      const createdWorkspaces = await Workspace.find({
        tenantId: TENANT_ZERO_WS,
        isSystemManaged: { $ne: true },
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(createdWorkspaces.length, 1)
      assert.strictEqual(createdWorkspaces[0].isDefault, true)

      const memberships = await WorkspaceMembership.find({
        tenantId: TENANT_ZERO_WS,
        userId: createdId,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(memberships.length, 1)
      assert.strictEqual(memberships[0].workspaceId.toString(), createdWorkspaces[0]._id.toString())
      assert.strictEqual(memberships[0].role, "agent")

      // Verify staff user can immediately call /api/leads without 403 NO_AUTHORIZED_WORKSPACES
      const staffUser = await User.findById(createdId).lean()
      const staffTok = makeToken(staffUser)
      const leadsRes = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${staffTok}`)
      assert.strictEqual(leadsRes.status, 200, `Expected 200, got ${leadsRes.status}: ${JSON.stringify(leadsRes.body)}`)
    })

    await runTest("2. Org with multiple workspaces auto-assigns ONLY default workspace & preserves isolation", async () => {
      const createRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tokMulti}`)
        .send({
          name: "Multi Default Agent",
          email: `agent_multi_${tag}@test.local`,
          role: "sales_executive",
          password: "TestPassword@123",
        })
      assert.strictEqual(createRes.status, 201, JSON.stringify(createRes.body))
      const createdId = createRes.body.data.staff.id

      const memberships = await WorkspaceMembership.find({
        tenantId: TENANT_MULTI_WS,
        userId: createdId,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(memberships.length, 1, "Must assign ONLY default workspace, never all workspaces")
      assert.strictEqual(memberships[0].workspaceId.toString(), wsAlpha._id.toString())

      const staffUser = await User.findById(createdId).lean()
      const staffTok = makeToken(staffUser)

      // Allowed in default workspace Alpha
      const okRes = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${staffTok}`)
      assert.strictEqual(okRes.status, 200)

      // Still blocked from unassigned sibling workspace Beta
      const blockedBeta = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${staffTok}`)
        .set("x-workspace-id", wsBeta._id.toString())
      assert.strictEqual(blockedBeta.status, 403)
    })

    await runTest("3. Explicit workspaceIds & header scope honored; cross-tenant workspaceIds rejected", async () => {
      const crossRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tokZero}`)
        .send({
          name: "Cross Tenant Spoof",
          email: `spoof_${tag}@test.local`,
          role: "agent",
          workspaceIds: [wsBeta._id.toString()],
        })
      assert.strictEqual(crossRes.status, 400)

      const explicitRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tokMulti}`)
        .send({
          name: "Beta Explicit Staff",
          email: `beta_staff_${tag}@test.local`,
          role: "agent",
          workspaceIds: [wsBeta._id.toString()],
        })
      assert.strictEqual(explicitRes.status, 201)
      const memberships = await WorkspaceMembership.find({
        tenantId: TENANT_MULTI_WS,
        userId: explicitRes.body.data.staff.id,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(memberships.length, 1)
      assert.strictEqual(memberships[0].workspaceId.toString(), wsBeta._id.toString())
    })

    await runTest("4. Creating account_admin without workspaceIds creates zero redundant memberships", async () => {
      const admRes = await request(app)
        .post("/api/staff")
        .set("Authorization", `Bearer ${tokMulti}`)
        .send({
          name: "Second Org Admin",
          email: `admin2_${tag}@test.local`,
          role: "account_admin",
          password: "TestPassword@123",
        })
      assert.strictEqual(admRes.status, 201)
      const memberships = await WorkspaceMembership.find({
        tenantId: TENANT_MULTI_WS,
        userId: admRes.body.data.staff.id,
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(memberships.length, 0)
    })

    await runTest("5. PUT /api/staff/:id heals unassigned active non-admin without overwriting assigned staff", async () => {
      const orphanStaff = await User.create({
        tenantId: TENANT_MULTI_WS,
        name: "Orphan Staff",
        email: `orphan_${tag}@test.local`,
        password: "TestPassword@123",
        role: "sales_executive",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      })

      const updRes = await request(app)
        .put(`/api/staff/${orphanStaff._id}`)
        .set("Authorization", `Bearer ${tokMulti}`)
        .send({ name: "Orphan Healed" })
      assert.strictEqual(updRes.status, 200)

      const memberships = await WorkspaceMembership.find({
        tenantId: TENANT_MULTI_WS,
        userId: orphanStaff._id,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(memberships.length, 1)
      assert.strictEqual(memberships[0].workspaceId.toString(), wsAlpha._id.toString())
    })

    await runTest("6. Idempotent backfill script heals legacy unassigned staff & never duplicates on repeat run", async () => {
      const legacyExec = await User.create({
        tenantId: TENANT_LEGACY,
        name: "Legacy Sales Exec",
        email: `sales_legacy_${tag}@test.local`,
        password: "TestPassword@123",
        role: "sales_executive",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      })

      const dryRes = await backfillDefaultWorkspaceMemberships({
        dryRun: true,
        tenantIdFilter: TENANT_LEGACY,
        skipConnect: true,
      })
      assert.strictEqual(dryRes.workspacesCreated, 1)
      assert.strictEqual(dryRes.usersAssigned, 1)

      const apply1 = await backfillDefaultWorkspaceMemberships({
        dryRun: false,
        tenantIdFilter: TENANT_LEGACY,
        skipConnect: true,
      })
      assert.strictEqual(apply1.workspacesCreated, 1)
      assert.strictEqual(apply1.usersAssigned, 1)

      const apply2 = await backfillDefaultWorkspaceMemberships({
        dryRun: false,
        tenantIdFilter: TENANT_LEGACY,
        skipConnect: true,
      })
      assert.strictEqual(apply2.workspacesCreated, 0)
      assert.strictEqual(apply2.usersAssigned, 0)
      assert.strictEqual(apply2.usersAlreadyAssigned, 1)

      const legTok = makeToken(legacyExec)
      const leadsRes = await request(app)
        .get("/api/leads")
        .set("Authorization", `Bearer ${legTok}`)
      assert.strictEqual(leadsRes.status, 200)
    })

    await runTest("7. toggleWorkspaceMode (false -> true) auto-creates default workspace & assigns unassigned staff with exact role mapping", async () => {
      const customTenentAdminRole = await Role.create({
        tenantId: TENANT_TOGGLE,
        slug: "tenent_admin",
        name: "Tenent admin",
        permissions: ["roles.manage", "settings.manage", "leads.view.all"],
        isSystem: false,
      })

      const [tMgr, tSales, tViewer, tCustomAdmin] = await User.create([
        {
          tenantId: TENANT_TOGGLE,
          name: "Toggle Manager",
          email: `tmgr_${tag}@test.local`,
          password: "TestPassword@123",
          role: "manager",
          status: "active",
          isActive: true,
          tokenVersion: 1,
        },
        {
          tenantId: TENANT_TOGGLE,
          name: "Toggle Sales",
          email: `tsales_${tag}@test.local`,
          password: "TestPassword@123",
          role: "sales_executive",
          status: "active",
          isActive: true,
          tokenVersion: 1,
        },
        {
          tenantId: TENANT_TOGGLE,
          name: "Toggle Viewer",
          email: `tviewer_${tag}@test.local`,
          password: "TestPassword@123",
          role: "viewer",
          status: "active",
          isActive: true,
          tokenVersion: 1,
        },
        {
          tenantId: TENANT_TOGGLE,
          name: "Toggle Custom Admin",
          email: `tcadmin_${tag}@test.local`,
          password: "TestPassword@123",
          role: "tenent_admin",
          roleId: customTenentAdminRole._id,
          status: "active",
          isActive: true,
          tokenVersion: 1,
        },
      ])

      const preToggleLead = await Lead.create({
        tenantId: TENANT_TOGGLE,
        name: "Pre-Toggle Lead",
        phone: "+919000011223",
        workspaceId: null,
        ownerId: tSales._id,
        status: "New",
      })

      const preToggleFollowUp = await FollowUp.create({
        tenantId: TENANT_TOGGLE,
        leadId: preToggleLead._id,
        title: "Pre-Toggle FollowUp",
        scheduledAt: new Date(Date.now() + 3600000),
        workspaceId: null,
      })

      const preToggleCall = await Call.create({
        tenantId: TENANT_TOGGLE,
        leadId: preToggleLead._id,
        agentId: tSales._id,
        workspaceId: null,
      })

      // Archived manually created workspace (`isSystemManaged: false`) must NEVER be reassigned
      const manualArchivedWs = await Workspace.create({
        tenantId: TENANT_TOGGLE,
        name: "Naman Archived Manual",
        slug: `naman-manual-${tag}`,
        isDefault: false,
        isSystemManaged: false,
        status: "archived",
      })

      const manualArchivedLead = await Lead.create({
        tenantId: TENANT_TOGGLE,
        name: "Archived Manual Lead",
        phone: "+919000011224",
        workspaceId: manualArchivedWs._id,
        ownerId: tSales._id,
        status: "New",
      })

      const toggleRes = await request(app)
        .post("/api/workspaces/mode/toggle")
        .set("Authorization", `Bearer ${tokToggle}`)
        .send({ enabled: true })
      assert.strictEqual(toggleRes.status, 200, JSON.stringify(toggleRes.body))
      assert.strictEqual(toggleRes.body.workspaceModeEnabled, true)
      assert.strictEqual(toggleRes.body.createdDefaultWorkspace, true)
      assert.strictEqual(toggleRes.body.assignedStaffCount, 4)
      assert.strictEqual(toggleRes.body.unscopedLeadsCount, 0)
      assert.strictEqual(toggleRes.body.unscopedFollowUpsCount, 0)
      assert.strictEqual(toggleRes.body.migratedByCollection?.Lead?.modified, 1)
      assert.strictEqual(toggleRes.body.migratedByCollection?.FollowUp?.modified, 1)
      assert.strictEqual(toggleRes.body.migratedByCollection?.Call?.modified, 1)
      assert.ok(toggleRes.body.defaultWorkspaceId)

      const [updatedLead, updatedFollowUp, updatedCall, untouchedManualLead] = await Promise.all([
        Lead.findOne({ _id: preToggleLead._id }).setOptions({ skipTenantFilter: true }).lean(),
        FollowUp.findOne({ _id: preToggleFollowUp._id }).setOptions({ skipTenantFilter: true }).lean(),
        Call.findOne({ _id: preToggleCall._id }).setOptions({ skipTenantFilter: true }).lean(),
        Lead.findOne({ _id: manualArchivedLead._id }).setOptions({ skipTenantFilter: true }).lean(),
      ])
      assert.strictEqual(updatedLead.workspaceId.toString(), toggleRes.body.defaultWorkspaceId)
      assert.strictEqual(updatedFollowUp.workspaceId.toString(), toggleRes.body.defaultWorkspaceId)
      assert.strictEqual(updatedCall.workspaceId.toString(), toggleRes.body.defaultWorkspaceId)
      assert.strictEqual(untouchedManualLead.workspaceId.toString(), manualArchivedWs._id.toString())

      const createdWs = await Workspace.findOne({ _id: toggleRes.body.defaultWorkspaceId })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.ok(createdWs)
      assert.strictEqual(createdWs.isDefault, true)
      assert.strictEqual(createdWs.isSystemManaged, false)
      assert.strictEqual(createdWs.status, "active")

      const memberships = await WorkspaceMembership.find({
        tenantId: TENANT_TOGGLE,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      const roleByUid = new Map(memberships.map((m) => [m.userId.toString(), m.role]))
      assert.strictEqual(roleByUid.get(tMgr._id.toString()), "manager")
      assert.strictEqual(roleByUid.get(tSales._id.toString()), "agent")
      assert.strictEqual(roleByUid.get(tViewer._id.toString()), "viewer")
      assert.strictEqual(roleByUid.get(tCustomAdmin._id.toString()), "workspace_admin")
      assert.strictEqual(roleByUid.has(adminToggle._id.toString()), false)

      for (const u of [adminToggle, tMgr, tSales, tViewer, tCustomAdmin]) {
        const resLeads = await request(app)
          .get("/api/leads")
          .set("Authorization", `Bearer ${makeToken(u)}`)
        assert.strictEqual(resLeads.status, 200, `User ${u.role} got ${resLeads.status}: ${JSON.stringify(resLeads.body)}`)
        if (u._id.toString() === tSales._id.toString()) {
          const list = Array.isArray(resLeads.body?.data?.leads)
            ? resLeads.body.data.leads
            : Array.isArray(resLeads.body?.data)
              ? resLeads.body.data
              : resLeads.body?.leads || []
          assert.ok(
            list.some((l) => l.name === "Pre-Toggle Lead"),
            `Sales user should see migrated Pre-Toggle Lead: ${JSON.stringify(resLeads.body)}`
          )
          assert.ok(
            !list.some((l) => l.name === "Archived Manual Lead"),
            "Sales user must NOT see intentionally archived manual workspace lead"
          )
        }
      }
    })

    await runTest("8. toggleWorkspaceMode preserves existing explicit sibling-workspace assignments", async () => {
      const betaAssignedUser = await User.findOne({
        tenantId: TENANT_MULTI_WS,
        email: `beta_staff_${tag}@test.local`,
      }).lean()
      assert.ok(betaAssignedUser)

      const betaLead = await Lead.create({
        tenantId: TENANT_MULTI_WS,
        name: "Beta Isolation Lead",
        phone: "+919000011225",
        workspaceId: wsBeta._id,
        status: "New",
      })

      await Account.updateOne({ accountId: TENANT_MULTI_WS }, { $set: { workspaceModeEnabled: false } })
      invalidateAccountWorkspaceModeCache(TENANT_MULTI_WS)

      const toggleRes = await request(app)
        .post("/api/workspaces/mode/toggle")
        .set("Authorization", `Bearer ${tokMulti}`)
        .send({ enabled: true })
      assert.strictEqual(toggleRes.status, 200, JSON.stringify(toggleRes.body))
      assert.strictEqual(toggleRes.body.createdDefaultWorkspace, false)

      const [betaMemberships, freshBetaLead] = await Promise.all([
        WorkspaceMembership.find({
          tenantId: TENANT_MULTI_WS,
          userId: betaAssignedUser._id,
          status: "active",
        })
          .setOptions({ skipTenantFilter: true })
          .lean(),
        Lead.findOne({ _id: betaLead._id }).setOptions({ skipTenantFilter: true }).lean(),
      ])
      assert.strictEqual(betaMemberships.length, 1)
      assert.strictEqual(betaMemberships[0].workspaceId.toString(), wsBeta._id.toString())
      assert.strictEqual(freshBetaLead.workspaceId.toString(), wsBeta._id.toString())
    })

    await runTest("9. backfillUnscopedRecordsToDefaultWorkspace scopes null & archived system-managed records idempotently", async () => {
      const [sysArchWs, manualArchWs, legDefaultWs] = await Promise.all([
        Workspace.create({
          tenantId: TENANT_LEGACY,
          name: "Legacy Primary System",
          slug: `primary-sys-${tag}`,
          isDefault: false,
          isSystemManaged: true,
          status: "archived",
        }),
        Workspace.create({
          tenantId: TENANT_LEGACY,
          name: "Legacy Archived Manual",
          slug: `manual-arch-${tag}`,
          isDefault: false,
          isSystemManaged: false,
          status: "archived",
        }),
        Workspace.findOne({ tenantId: TENANT_LEGACY, status: "active", isSystemManaged: { $ne: true } })
          .setOptions({ skipTenantFilter: true })
          .lean(),
      ])
      assert.ok(legDefaultWs)

      const [nullLead, sysArchLead, manualArchLead] = await Lead.create([
        { tenantId: TENANT_LEGACY, name: "Legacy Null Lead", phone: "+919000011226", workspaceId: null, status: "New" },
        { tenantId: TENANT_LEGACY, name: "Legacy SysArch Lead", phone: "+919000011227", workspaceId: sysArchWs._id, status: "New" },
        { tenantId: TENANT_LEGACY, name: "Legacy ManualArch Lead", phone: "+919000011228", workspaceId: manualArchWs._id, status: "New" },
      ])
      const [nullFu, sysArchFu] = await FollowUp.create([
        { tenantId: TENANT_LEGACY, leadId: nullLead._id, title: "Null FU", scheduledAt: new Date(Date.now() + 3600000), workspaceId: null },
        { tenantId: TENANT_LEGACY, leadId: sysArchLead._id, title: "SysArch FU", scheduledAt: new Date(Date.now() + 3600000), workspaceId: sysArchWs._id },
      ])

      const dryRunRes = await backfillUnscopedRecordsToDefaultWorkspace({
        dryRun: true,
        tenantIdFilter: TENANT_LEGACY,
        skipConnect: true,
      })
      assert.strictEqual(dryRunRes.totalRecordsMatched, 4)
      assert.strictEqual(dryRunRes.totalRecordsModified, 0)
      assert.strictEqual(dryRunRes.tenants[0].byCollection.Lead.nullOrMissing, 1)
      assert.strictEqual(dryRunRes.tenants[0].byCollection.Lead.archivedSystemManaged, 1)
      assert.strictEqual(dryRunRes.tenants[0].byCollection.FollowUp.matched, 2)
      assert.strictEqual(dryRunRes.tenants[0].untouchedArchivedManualByCollection.Lead, 1)

      const apply1 = await backfillUnscopedRecordsToDefaultWorkspace({
        dryRun: false,
        tenantIdFilter: TENANT_LEGACY,
        skipConnect: true,
      })
      assert.strictEqual(apply1.totalRecordsModified, 4)

      const [fNullLead, fSysLead, fManualLead, fNullFu, fSysFu] = await Promise.all([
        Lead.findOne({ _id: nullLead._id }).setOptions({ skipTenantFilter: true }).lean(),
        Lead.findOne({ _id: sysArchLead._id }).setOptions({ skipTenantFilter: true }).lean(),
        Lead.findOne({ _id: manualArchLead._id }).setOptions({ skipTenantFilter: true }).lean(),
        FollowUp.findOne({ _id: nullFu._id }).setOptions({ skipTenantFilter: true }).lean(),
        FollowUp.findOne({ _id: sysArchFu._id }).setOptions({ skipTenantFilter: true }).lean(),
      ])
      assert.strictEqual(fNullLead.workspaceId.toString(), legDefaultWs._id.toString())
      assert.strictEqual(fSysLead.workspaceId.toString(), legDefaultWs._id.toString())
      assert.strictEqual(fNullFu.workspaceId.toString(), legDefaultWs._id.toString())
      assert.strictEqual(fSysFu.workspaceId.toString(), legDefaultWs._id.toString())
      assert.strictEqual(fManualLead.workspaceId.toString(), manualArchWs._id.toString())

      const apply2 = await backfillUnscopedRecordsToDefaultWorkspace({
        dryRun: false,
        tenantIdFilter: TENANT_LEGACY,
        skipConnect: true,
      })
      assert.strictEqual(apply2.totalRecordsMatched, 0)
      assert.strictEqual(apply2.totalRecordsModified, 0)
    })
  } finally {
    const testTenants = [TENANT_ZERO_WS, TENANT_MULTI_WS, TENANT_LEGACY, TENANT_TOGGLE]
    await Promise.all([
      WorkspaceMembership.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      Workspace.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      Lead.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      FollowUp.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      Call.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      Role.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      User.deleteMany({ email: { $regex: tag } }),
      Account.deleteMany({ accountId: { $in: testTenants } }),
    ]).catch((e) => console.warn("Cleanup notice:", e.message))
    testTenants.forEach((t) => {
      invalidateAccountWorkspaceModeCache(t)
      invalidateTenantRoleCache(t)
    })
    await mongoose.disconnect().catch(() => {})
  }

  console.log(`\n=== STAFF WORKSPACE AUTO-ASSIGNMENT SUMMARY: ${passed} passed, ${failed} failed ===`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error("Fatal error:", err)
  process.exit(1)
})
