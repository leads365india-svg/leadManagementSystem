const crypto = require("crypto")
const mongoose = require("mongoose")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const Workspace = require("../models/Workspace")
const WorkspaceMembership = require("../models/WorkspaceMembership")
const { isAdminRole } = require("./trialEntitlementService")

const WORKSPACE_SCOPED_OPERATIONAL_MODEL_NAMES = [
  "Lead",
  "FollowUp",
  "Call",
  "Activity",
  "AICallAnalysis",
  "AITranscript",
  "WhatsAppMessage",
  "Quotation",
  "Brochure",
  "SupportTicket",
  "TicketMessage",
  "BusinessProduct",
  "Vendor",
  "PurchaseOrder",
  "SalesOrder",
  "Invoice",
  "StockLedger",
  "IntegrationEvent",
]

function loadWorkspaceScopedOperationalModels() {
  return WORKSPACE_SCOPED_OPERATIONAL_MODEL_NAMES.map((name) => {
    const mod = require(`../models/${name}`)
    if (mod && typeof mod.updateMany === "function") return { name, Model: mod }
    if (mod && mod[name] && typeof mod[name].updateMany === "function") return { name, Model: mod[name] }
    const fallback = Object.values(mod || {}).find((v) => v && typeof v.updateMany === "function")
    return { name, Model: fallback || null }
  }).filter((entry) => Boolean(entry.Model))
}

/**
 * Shared Default Workspace & Membership Provisioning Service
 *
 * Centralizes workspace role mapping, explicit workspace validation,
 * default/sole workspace resolution/creation, and idempotent non-admin
 * WorkspaceMembership assignment across staff CRUD, toggleWorkspaceMode,
 * and one-time backfill scripts.
 */

const toWorkspaceMembershipRole = (staffRole, roleDoc = null) => {
  const roleSlug = typeof staffRole === "string" ? staffRole.trim().toLowerCase() : ""
  const perms = Array.isArray(roleDoc?.permissions) ? roleDoc.permissions : []
  const hasAdminGovernancePerms = perms.includes("roles.manage") && perms.includes("settings.manage")

  if (
    roleSlug === "account_admin" ||
    roleSlug === "workspace_admin" ||
    roleSlug === "tenant_admin" ||
    roleSlug === "tenent_admin" ||
    isAdminRole(staffRole, roleDoc) ||
    hasAdminGovernancePerms
  ) {
    return "workspace_admin"
  }
  if (roleSlug === "manager") return "manager"
  if (roleSlug === "viewer") return "viewer"
  return "agent"
}

const normalizeExplicitWorkspaceCandidates = ({ workspaceIds, workspaceId }) => {
  const candidates = []
  let hadExplicitBodyInput = false

  if (Array.isArray(workspaceIds)) {
    if (workspaceIds.length > 0) {
      hadExplicitBodyInput = true
      for (const id of workspaceIds) {
        if (id !== undefined && id !== null && String(id).trim() !== "") {
          candidates.push(String(id).trim())
        }
      }
    }
  } else if (workspaceId !== undefined && workspaceId !== null) {
    const clean = String(workspaceId).trim()
    if (clean && clean !== "all" && clean !== "unassigned") {
      hadExplicitBodyInput = true
      candidates.push(clean)
    }
  }

  return {
    hadExplicitBodyInput,
    candidates: Array.from(new Set(candidates)),
  }
}

const validateExplicitTenantWorkspaces = async ({ tenantId, candidates }) => {
  if (!candidates || candidates.length === 0) return []
  for (const idStr of candidates) {
    if (!mongoose.Types.ObjectId.isValid(idStr)) {
      const err = new Error(`Invalid workspace ID '${idStr}'`)
      err.status = 400
      throw err
    }
  }

  const matched = await Workspace.find({
    _id: { $in: candidates },
    tenantId,
    status: "active",
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id")
    .lean()

  if (matched.length !== candidates.length) {
    const err = new Error("One or more specified workspaces do not exist or do not belong to this organization.")
    err.status = 400
    throw err
  }

  return matched.map((w) => w._id)
}

const resolveOrCreateDefaultTenantWorkspace = async (tenantId, { dryRun = false, accountDoc = null } = {}) => {
  if (!tenantId) {
    return { workspaceId: null, workspace: null, createdWorkspace: false }
  }

  const activeWorkspaces = await Workspace.find({
    tenantId,
    status: "active",
    isSystemManaged: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .sort({ isDefault: -1, createdAt: 1 })
    .select("_id name slug isDefault isSystemManaged status")
    .lean()

  if (activeWorkspaces.length === 1) {
    return {
      workspaceId: activeWorkspaces[0]._id,
      workspace: activeWorkspaces[0],
      createdWorkspace: false,
    }
  }
  if (activeWorkspaces.length > 1) {
    const explicitDefault = activeWorkspaces.find((w) => w.isDefault)
    const chosen = explicitDefault || activeWorkspaces[0]
    return {
      workspaceId: chosen._id,
      workspace: chosen,
      createdWorkspace: false,
    }
  }

  // Zero active visible workspaces exist -> resolve org name & create safe visible default
  const account =
    accountDoc ||
    (await Account.findOne({ accountId: tenantId })
      .select("companyName displayName")
      .lean())

  let baseName = String(account?.displayName || account?.companyName || "Default Workspace").trim()
  if (baseName.length < 2) baseName = "Default Workspace"
  if (baseName.length > 100) baseName = baseName.slice(0, 100).trim()

  if (dryRun) {
    return {
      workspaceId: null,
      workspace: {
        _id: null,
        name: baseName,
        slug: "default",
        isDefault: true,
        isSystemManaged: false,
        status: "active",
        planned: true,
      },
      createdWorkspace: true,
    }
  }

  const slugExists = await Workspace.findOne({ tenantId, slug: "default" })
    .setOptions({ skipTenantFilter: true })
    .select("_id status isSystemManaged")
    .lean()

  const slugCandidates = slugExists
    ? [`default-${crypto.randomBytes(3).toString("hex")}`, `default-${Date.now().toString(36)}`]
    : ["default", `default-${crypto.randomBytes(3).toString("hex")}`]

  for (const slug of slugCandidates) {
    try {
      const ws = new Workspace({
        tenantId,
        name: baseName,
        slug,
        description: "Default workspace",
        isDefault: true,
        isSystemManaged: false,
        status: "active",
      })
      await ws.save()
      const plainWs = ws.toObject ? ws.toObject() : ws
      return {
        workspaceId: plainWs._id,
        workspace: plainWs,
        createdWorkspace: true,
      }
    } catch (saveErr) {
      if (saveErr?.code === 11000) {
        const concurrent = await Workspace.findOne({
          tenantId,
          status: "active",
          isSystemManaged: { $ne: true },
        })
          .setOptions({ skipTenantFilter: true })
          .sort({ isDefault: -1, createdAt: 1 })
          .select("_id name slug isDefault isSystemManaged status")
          .lean()
        if (concurrent?._id) {
          return {
            workspaceId: concurrent._id,
            workspace: concurrent,
            createdWorkspace: false,
          }
        }
        continue
      }
      throw saveErr
    }
  }

  return { workspaceId: null, workspace: null, createdWorkspace: false }
}

const resolveOrCreateDefaultTenantWorkspaceId = async (tenantId, options = {}) => {
  const result = await resolveOrCreateDefaultTenantWorkspace(tenantId, options)
  return result?.workspaceId || null
}

const findExistingActiveDefaultTenantWorkspace = async (tenantId) => {
  if (!tenantId) return null
  const activeWorkspaces = await Workspace.find({
    tenantId,
    status: "active",
    isSystemManaged: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .sort({ isDefault: -1, createdAt: 1 })
    .select("_id name slug isDefault isSystemManaged status")
    .lean()

  if (activeWorkspaces.length === 0) return null
  if (activeWorkspaces.length === 1) return activeWorkspaces[0]
  return activeWorkspaces.find((w) => w.isDefault) || activeWorkspaces[0]
}

const migrateUnscopedRecordsToWorkspace = async ({
  tenantId,
  targetWorkspaceId,
  dryRun = true,
  includeArchivedSystemManaged = false,
} = {}) => {
  if (!tenantId) {
    return {
      tenantId: null,
      targetWorkspaceId: null,
      dryRun,
      totalMatched: 0,
      totalModified: 0,
      archivedSystemManagedWorkspaceIds: [],
      archivedManualWorkspaceIds: [],
      byCollection: {},
      untouchedArchivedManualByCollection: {},
    }
  }

  let archivedSystemManagedWorkspaceIds = []
  let archivedManualWorkspaceIds = []

  const archivedWorkspaces = await Workspace.find({
    tenantId,
    status: "archived",
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id name isSystemManaged status")
    .lean()

  archivedSystemManagedWorkspaceIds = archivedWorkspaces
    .filter((w) => w.isSystemManaged === true)
    .map((w) => w._id)
  archivedManualWorkspaceIds = archivedWorkspaces
    .filter((w) => w.isSystemManaged !== true)
    .map((w) => w._id)

  const unscopedConditions = [{ workspaceId: null }, { workspaceId: { $exists: false } }]
  if (includeArchivedSystemManaged && archivedSystemManagedWorkspaceIds.length > 0) {
    unscopedConditions.push({ workspaceId: { $in: archivedSystemManagedWorkspaceIds } })
  }

  const models = loadWorkspaceScopedOperationalModels()
  const byCollection = {}
  const untouchedArchivedManualByCollection = {}
  let totalMatched = 0
  let totalModified = 0

  for (const { name, Model } of models) {
    const nullQuery = { tenantId, $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }] }
    const sysArchQuery =
      includeArchivedSystemManaged && archivedSystemManagedWorkspaceIds.length > 0
        ? { tenantId, workspaceId: { $in: archivedSystemManagedWorkspaceIds } }
        : null

    if (dryRun) {
      const [nullCount, sysArchCount, manualArchCount] = await Promise.all([
        Model.countDocuments(nullQuery).setOptions({ skipTenantFilter: true }),
        sysArchQuery
          ? Model.countDocuments(sysArchQuery).setOptions({ skipTenantFilter: true })
          : Promise.resolve(0),
        archivedManualWorkspaceIds.length > 0
          ? Model.countDocuments({
              tenantId,
              workspaceId: { $in: archivedManualWorkspaceIds },
            }).setOptions({ skipTenantFilter: true })
          : Promise.resolve(0),
      ])

      const matched = nullCount + sysArchCount
      if (matched > 0) {
        totalMatched += matched
        byCollection[name] = {
          matched,
          nullOrMissing: nullCount,
          archivedSystemManaged: sysArchCount,
          modified: 0,
        }
      }
      if (manualArchCount > 0) {
        untouchedArchivedManualByCollection[name] = manualArchCount
      }
      continue
    }

    if (!targetWorkspaceId) continue

    const updateFilter = { tenantId, $or: unscopedConditions }
    const updateRes = await Model.updateMany(updateFilter, {
      $set: { workspaceId: targetWorkspaceId },
    }).setOptions({ skipTenantFilter: true })

    const modified = Number(updateRes?.modifiedCount || 0)
    const matched = Number(updateRes?.matchedCount ?? modified)
    if (matched > 0 || modified > 0) {
      totalMatched += matched
      totalModified += modified
      byCollection[name] = {
        matched,
        modified,
      }
    }
  }

  return {
    tenantId,
    targetWorkspaceId: targetWorkspaceId ? targetWorkspaceId.toString() : null,
    dryRun,
    archivedSystemManagedWorkspaceIds: archivedSystemManagedWorkspaceIds.map((id) => id.toString()),
    archivedManualWorkspaceIds: archivedManualWorkspaceIds.map((id) => id.toString()),
    totalMatched,
    totalModified,
    byCollection,
    untouchedArchivedManualByCollection,
  }
}

const upsertStaffWorkspaceMemberships = async ({ tenantId, user, workspaceIds = [], roleDoc = null }) => {
  if (!tenantId || !user?._id || !Array.isArray(workspaceIds) || workspaceIds.length === 0) return
  const wsRole = toWorkspaceMembershipRole(user.role, roleDoc)
  for (const wsId of workspaceIds) {
    await WorkspaceMembership.findOneAndUpdate(
      { tenantId, workspaceId: wsId, userId: user._id },
      {
        $setOnInsert: {
          tenantId,
          workspaceId: wsId,
          userId: user._id,
          status: "active",
          role: wsRole,
        },
      },
      { upsert: true, new: true }
    ).setOptions({ skipTenantFilter: true })
  }
}

const ensureTenantDefaultWorkspaceMemberships = async (
  tenantId,
  { dryRun = false, emailFilter = null, includeAllWhenZeroStaff = false, accountDoc = null } = {}
) => {
  if (!tenantId) {
    return {
      tenantId: null,
      workspaceId: null,
      workspace: null,
      createdWorkspace: false,
      usersAssigned: [],
      usersAlreadyAssignedCount: 0,
    }
  }

  const normalizedEmail = emailFilter ? String(emailFilter).toLowerCase().trim() : null

  const [tenantRoles, candidateUsers, activeMemberships] = await Promise.all([
    Role.find({ tenantId }).setOptions({ skipTenantFilter: true }).select("_id slug name permissions").lean(),
    User.find({
      tenantId,
      role: { $nin: ["super_admin", "account_admin"] },
      isActive: { $ne: false },
      status: { $ne: "suspended" },
      ...(normalizedEmail ? { email: normalizedEmail } : {}),
    })
      .select("_id name email role roleId tenantId")
      .lean(),
    WorkspaceMembership.find({
      tenantId,
      status: "active",
    })
      .setOptions({ skipTenantFilter: true })
      .select("userId workspaceId")
      .lean(),
  ])

  const rolesById = new Map(tenantRoles.map((r) => [r._id.toString(), r]))
  const rolesBySlug = new Map(tenantRoles.map((r) => [String(r.slug || "").toLowerCase(), r]))
  const assignedUserIds = new Set(activeMemberships.map((m) => String(m.userId)))

  const unassignedUsers = []
  let usersAlreadyAssignedCount = 0

  for (const u of candidateUsers) {
    if (assignedUserIds.has(String(u._id))) {
      usersAlreadyAssignedCount++
      continue
    }
    const roleDoc =
      (u.roleId && rolesById.get(u.roleId.toString())) ||
      rolesBySlug.get(String(u.role || "").toLowerCase()) ||
      null
    unassignedUsers.push({ user: u, roleDoc })
  }

  if (unassignedUsers.length === 0 && !includeAllWhenZeroStaff) {
    return {
      tenantId,
      workspaceId: null,
      workspace: null,
      createdWorkspace: false,
      usersAssigned: [],
      usersAlreadyAssignedCount,
    }
  }

  const { workspaceId: targetWsId, workspace: targetWs, createdWorkspace } =
    await resolveOrCreateDefaultTenantWorkspace(tenantId, { dryRun, accountDoc })

  const usersAssigned = []
  for (const { user: staffUser, roleDoc } of unassignedUsers) {
    const wsRole = toWorkspaceMembershipRole(staffUser.role, roleDoc)
    if (!dryRun && targetWsId) {
      await upsertStaffWorkspaceMemberships({
        tenantId,
        user: staffUser,
        workspaceIds: [targetWsId],
        roleDoc,
      })
    }
    usersAssigned.push({
      userId: staffUser._id.toString(),
      email: staffUser.email,
      staffRole: staffUser.role,
      membershipRole: wsRole,
    })
  }

  return {
    tenantId,
    workspaceId: targetWsId,
    workspace: targetWs,
    createdWorkspace,
    usersAssigned,
    usersAlreadyAssignedCount,
  }
}

module.exports = {
  toWorkspaceMembershipRole,
  normalizeExplicitWorkspaceCandidates,
  validateExplicitTenantWorkspaces,
  resolveOrCreateDefaultTenantWorkspace,
  resolveOrCreateDefaultTenantWorkspaceId,
  findExistingActiveDefaultTenantWorkspace,
  upsertStaffWorkspaceMemberships,
  ensureTenantDefaultWorkspaceMemberships,
  WORKSPACE_SCOPED_OPERATIONAL_MODEL_NAMES,
  migrateUnscopedRecordsToWorkspace,
}
