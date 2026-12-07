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
const { isPermissionCoveredByCeiling } = require("../utils/rbacScope")

const DEFAULT_TICKET_CEILING_PERMISSIONS = [
  "tickets.view",
  "tickets.create",
  "tickets.edit",
  "tickets.assign",
  "tickets.delete",
]

/**
 * Derive per-system-role ticket permission templates directly from Role.SYSTEM_ROLES
 * so there is a single source of truth across models and backfill scripts.
 */
function getSystemRoleTicketTemplates() {
  const templates = new Map()
  for (const sysRole of SYSTEM_ROLES) {
    const ticketPerms = (Array.isArray(sysRole.permissions) ? sysRole.permissions : []).filter(
      (perm) => typeof perm === "string" && perm.startsWith("tickets."),
    )
    templates.set(sysRole.slug, Array.from(new Set(ticketPerms)))
  }
  return templates
}

/**
 * Idempotent Support Ticket Role Permissions Backfill
 *
 * Adds missing `tickets.*` permissions to existing uncustomized system tenant roles
 * WITHOUT overwriting custom roles (`isSystem: false`) or customized roles (`isCustomized: true`),
 * and without modifying or removing any existing permissions.
 *
 * Usage:
 *   node backend/scripts/backfillTicketRolePermissions.js --dry-run
 *   node backend/scripts/backfillTicketRolePermissions.js
 */
async function backfillTicketRolePermissions({
  dryRun = false,
  tenantIds = null,
  includeCeiling = !Array.isArray(tenantIds),
  ceilingOverride = null,
} = {}) {
  if (mongoose.connection.readyState !== 1) {
    await connectDB()
  }

  const templates = getSystemRoleTicketTemplates()
  let ceilingUpdated = false
  let ceilingAdded = []
  let effectiveCeiling = Array.isArray(ceilingOverride) ? [...ceilingOverride] : null

  if (!effectiveCeiling && includeCeiling) {
    const ceilingDoc = await RolePermission.findOne({ targetRole: "account_admin" }).lean()
    if (ceilingDoc && Array.isArray(ceilingDoc.permissions)) {
      const hasAnyTicketPerm = ceilingDoc.permissions.some(
        (p) => typeof p === "string" && p.startsWith("tickets."),
      )
      if (!hasAnyTicketPerm) {
        ceilingAdded = [...DEFAULT_TICKET_CEILING_PERMISSIONS]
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
    `\n${dryRun ? "[DRY-RUN] " : ""}Backfilling Support Ticket role permissions across ${targetTenantIds.length} tenant(s)...`,
  )
  if (includeCeiling) {
    console.log(
      ceilingUpdated
        ? `• Super Admin ceiling (account_admin): ${dryRun ? "would add" : "added"} [${ceilingAdded.join(", ")}]`
        : "• Super Admin ceiling (account_admin): already contains Support Ticket permissions (preserved)",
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

      const templateTicketPerms = templates.get(roleDoc.slug) || []
      if (templateTicketPerms.length === 0) {
        summary.rolesAlreadyUpToDate++
        continue
      }

      const existingSet = new Set(Array.isArray(roleDoc.permissions) ? roleDoc.permissions : [])
      const missingTicketPerms = templateTicketPerms.filter(
        (perm) => !existingSet.has(perm) && isPermissionCoveredByCeiling(perm, effectiveCeiling),
      )

      if (missingTicketPerms.length === 0) {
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
            $addToSet: { permissions: { $each: missingTicketPerms } },
          },
        ).setOptions({ skipTenantFilter: true })
      }

      summary.rolesUpdated++
      tenantChanges.push({
        slug: roleDoc.slug,
        added: missingTicketPerms,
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
  backfillTicketRolePermissions({ dryRun })
    .then(async (summary) => {
      console.log(
        `\n✅ Support Ticket role permission backfill complete (${dryRun ? "DRY-RUN" : "APPLIED"}): ` +
          `${summary.rolesUpdated} updated, ${summary.rolesAlreadyUpToDate} up-to-date, ` +
          `${summary.rolesSkippedCustom} custom skipped, ${summary.rolesSkippedCustomized} customized skipped.\n`,
      )
      if (mongoose.connection && mongoose.connection.readyState !== 0) {
        await mongoose.connection.close()
      }
      process.exit(0)
    })
    .catch(async (err) => {
      console.error("\n❌ Support Ticket role permission backfill failed:", err)
      if (mongoose.connection && mongoose.connection.readyState !== 0) {
        await mongoose.connection.close()
      }
      process.exit(1)
    })
}

module.exports = {
  backfillTicketRolePermissions,
  getSystemRoleTicketTemplates,
  DEFAULT_TICKET_CEILING_PERMISSIONS,
}
