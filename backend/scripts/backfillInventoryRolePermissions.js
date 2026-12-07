const path = require("path")
const dotenv = require("dotenv")
dotenv.config({ path: path.join(__dirname, "../.env") })

const mongoose = require("mongoose")
const connectDB = require("../db/connection")
const Account = require("../models/Account")
const Role = require("../models/Role")
const RolePermission = require("../models/RolePermission")
const { SYSTEM_ROLES } = Role
const { DEFAULT_ACCOUNT_ADMIN_PERMISSIONS, getSuperAdminCeiling } = RolePermission
const { isPermissionCoveredByCeiling, INVENTORY_PERMISSIONS } = require("../utils/rbacScope")

const DEFAULT_INVENTORY_CEILING_PERMISSIONS = [...INVENTORY_PERMISSIONS]

/**
 * Derive per-system-role inventory permission templates directly from Role.SYSTEM_ROLES
 * so there is a single source of truth across models and backfill scripts.
 */
function getSystemRoleInventoryTemplates() {
  const templates = new Map()
  for (const sysRole of SYSTEM_ROLES) {
    const invPerms = (Array.isArray(sysRole.permissions) ? sysRole.permissions : []).filter(
      (perm) => typeof perm === "string" && perm.startsWith("inventory."),
    )
    templates.set(sysRole.slug, Array.from(new Set(invPerms)))
  }
  return templates
}

/**
 * Idempotent Inventory Role Permissions Backfill
 *
 * Adds missing `inventory.*` permissions to existing uncustomized system tenant roles
 * WITHOUT overwriting custom roles (`isSystem: false`) or customized roles (`isCustomized: true`),
 * and without modifying or removing any existing permissions.
 *
 * Usage:
 *   node backend/scripts/backfillInventoryRolePermissions.js --dry-run
 *   node backend/scripts/backfillInventoryRolePermissions.js
 */
async function backfillInventoryRolePermissions({
  dryRun = false,
  tenantIds = null,
  includeCeiling = !Array.isArray(tenantIds),
  ceilingOverride = null,
} = {}) {
  if (mongoose.connection.readyState !== 1) {
    await connectDB()
  }

  const templates = getSystemRoleInventoryTemplates()
  let ceilingUpdated = false
  let ceilingAdded = []
  let effectiveCeiling = Array.isArray(ceilingOverride) ? [...ceilingOverride] : null

  if (!effectiveCeiling && includeCeiling) {
    const ceilingDoc = await RolePermission.findOne({ targetRole: "account_admin" }).lean()
    if (ceilingDoc && Array.isArray(ceilingDoc.permissions)) {
      const existingSet = new Set(ceilingDoc.permissions)
      const missingCeilingPerms = DEFAULT_INVENTORY_CEILING_PERMISSIONS.filter(
        (p) => !existingSet.has(p),
      )
      if (missingCeilingPerms.length > 0) {
        ceilingAdded = missingCeilingPerms
        if (!dryRun) {
          await RolePermission.updateOne(
            { targetRole: "account_admin" },
            { $addToSet: { permissions: { $each: ceilingAdded } } },
          )
        }
        ceilingUpdated = true
        effectiveCeiling = Array.from(new Set([...ceilingDoc.permissions, ...ceilingAdded]))
      } else {
        effectiveCeiling = ceilingDoc.permissions
      }
    } else {
      effectiveCeiling = await getSuperAdminCeiling()
    }
  } else if (!effectiveCeiling) {
    effectiveCeiling = DEFAULT_ACCOUNT_ADMIN_PERMISSIONS
  }

  let targetTenantIds = Array.isArray(tenantIds) ? tenantIds.filter(Boolean) : null
  if (!targetTenantIds) {
    const [accountRows, roleTenantIds] = await Promise.all([
      Account.find({}).select("accountId companyName displayName").sort({ createdAt: 1 }).lean(),
      Role.distinct("tenantId").setOptions({ skipTenantFilter: true }),
    ])
    const seen = new Set()
    targetTenantIds = []
    for (const acc of accountRows) {
      if (acc.accountId && !seen.has(acc.accountId)) {
        seen.add(acc.accountId)
        targetTenantIds.push(acc.accountId)
      }
    }
    for (const tid of roleTenantIds) {
      if (typeof tid === "string" && tid.trim() && !seen.has(tid.trim())) {
        seen.add(tid.trim())
        targetTenantIds.push(tid.trim())
      }
    }
  }

  const summary = {
    dryRun,
    ceilingUpdated,
    ceilingAdded,
    tenantsScanned: targetTenantIds.length,
    rolesScanned: 0,
    rolesUpdated: 0,
    rolesAlreadyUpToDate: 0,
    rolesSkippedCustom: 0,
    rolesSkippedCustomized: 0,
    details: [],
  }

  console.log(
    `\n${dryRun ? "[DRY-RUN] " : ""}Backfilling Inventory role permissions across ${targetTenantIds.length} tenant(s)...`,
  )
  if (includeCeiling) {
    console.log(
      ceilingUpdated
        ? `• Super Admin ceiling (account_admin): ${dryRun ? "would add" : "added"} [${ceilingAdded.join(", ")}]`
        : "• Super Admin ceiling (account_admin): already contains Inventory permissions (preserved)",
    )
  }

  for (const tenantId of targetTenantIds) {
    const roles = await Role.find({ tenantId })
      .setOptions({ skipTenantFilter: true })
      .select("_id tenantId slug name isSystem isCustomized permissions")
      .lean()

    const tenantChanges = []

    for (const roleDoc of roles) {
      summary.rolesScanned++

      if (!roleDoc.isSystem) {
        summary.rolesSkippedCustom++
        continue
      }

      if (roleDoc.isCustomized === true) {
        summary.rolesSkippedCustomized++
        continue
      }

      const templateInvPerms = templates.get(roleDoc.slug) || []
      if (templateInvPerms.length === 0) {
        summary.rolesAlreadyUpToDate++
        continue
      }

      const existingSet = new Set(Array.isArray(roleDoc.permissions) ? roleDoc.permissions : [])
      const missingInvPerms = templateInvPerms.filter(
        (perm) => !existingSet.has(perm) && isPermissionCoveredByCeiling(perm, effectiveCeiling),
      )

      if (missingInvPerms.length === 0) {
        summary.rolesAlreadyUpToDate++
        continue
      }

      if (!dryRun) {
        await Role.updateOne(
          {
            _id: roleDoc._id,
            tenantId: roleDoc.tenantId,
            isSystem: true,
            isCustomized: { $ne: true },
          },
          {
            $addToSet: { permissions: { $each: missingInvPerms } },
          },
        ).setOptions({ skipTenantFilter: true })
      }

      summary.rolesUpdated++
      tenantChanges.push({
        slug: roleDoc.slug,
        added: missingInvPerms,
      })
    }

    summary.details.push({
      tenantId,
      roleCount: roles.length,
      updatedRoles: tenantChanges,
    })

    if (tenantChanges.length > 0) {
      const desc = tenantChanges.map((c) => `${c.slug} (+${c.added.join(", ")})`).join("; ")
      console.log(`• ${tenantId}: ${dryRun ? "would update" : "updated"} ${tenantChanges.length} role(s) -> ${desc}`)
    } else {
      console.log(`• ${tenantId}: no updates needed (${roles.length} role(s) checked)`)
    }
  }

  return summary
}

if (require.main === module) {
  const dryRun = process.argv.includes("--dry-run")
  backfillInventoryRolePermissions({ dryRun })
    .then(async (summary) => {
      console.log(
        `\n✅ Inventory role permission backfill complete (${dryRun ? "DRY-RUN" : "APPLIED"}): ` +
          `${summary.rolesUpdated} updated, ${summary.rolesAlreadyUpToDate} up-to-date, ` +
          `${summary.rolesSkippedCustom} custom skipped, ${summary.rolesSkippedCustomized} customized skipped.\n`,
      )
      if (mongoose.connection && mongoose.connection.readyState !== 0) {
        await mongoose.connection.close()
      }
      process.exit(0)
    })
    .catch(async (err) => {
      console.error("\n❌ Inventory role permission backfill failed:", err)
      if (mongoose.connection && mongoose.connection.readyState !== 0) {
        await mongoose.connection.close()
      }
      process.exit(1)
    })
}

module.exports = {
  backfillInventoryRolePermissions,
  getSystemRoleInventoryTemplates,
  DEFAULT_INVENTORY_CEILING_PERMISSIONS,
}
