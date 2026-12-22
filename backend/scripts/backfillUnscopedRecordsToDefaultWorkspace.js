const path = require("path")
const dotenv = require("dotenv")
dotenv.config({ path: path.join(__dirname, "../.env") })

const mongoose = require("mongoose")
const connectDB = require("../db/connection")
const Account = require("../models/Account")
const {
  resolveOrCreateDefaultTenantWorkspace,
  findExistingActiveDefaultTenantWorkspace,
  migrateUnscopedRecordsToWorkspace,
} = require("../services/defaultWorkspaceService")

/**
 * Idempotent Record Backfill: Scope Unscoped & Archived-System-Managed Records to Default Workspace
 *
 * Safely scopes operational CRM records whose `workspaceId` is null/missing OR points to
 * an archived `isSystemManaged: true` workspace onto each targeted tenant's active visible
 * default/sole workspace.
 *
 * Strictly NEVER modifies:
 * - Records belonging to any visible active workspace
 * - Records belonging to any intentionally archived user-created workspace (`isSystemManaged: false`)
 * - Organization-wide configuration models (`TenantEmailConfig`, `Integration`, `MetaConnection`,
 *   `InboundWebhookConfig`, `WhatsAppQrSession`, `Device`, `WorkspaceMembership`)
 *
 * Usage:
 *   node backend/scripts/backfillUnscopedRecordsToDefaultWorkspace.js                    # Dry-run (workspaceModeEnabled: true)
 *   node backend/scripts/backfillUnscopedRecordsToDefaultWorkspace.js --dry-run          # Explicit dry-run
 *   node backend/scripts/backfillUnscopedRecordsToDefaultWorkspace.js --apply            # Apply updates
 *   node backend/scripts/backfillUnscopedRecordsToDefaultWorkspace.js --apply --tenantId=ACC-3E87985C
 */

async function backfillUnscopedRecordsToDefaultWorkspace({
  dryRun = true,
  tenantIdFilter = null,
  includeStandalone = false,
  skipConnect = false,
} = {}) {
  if (!skipConnect && mongoose.connection.readyState !== 1) {
    await connectDB()
  }

  const accountQuery = {}
  if (tenantIdFilter) {
    accountQuery.accountId = String(tenantIdFilter).trim()
  } else if (!includeStandalone) {
    accountQuery.workspaceModeEnabled = true
  }

  const accounts = await Account.find(accountQuery)
    .select("accountId companyName displayName workspaceModeEnabled status")
    .sort({ createdAt: 1 })
    .lean()

  const summary = {
    dryRun,
    accountsScanned: accounts.length,
    tenantsWithPlannedOrAppliedChanges: 0,
    totalRecordsMatched: 0,
    totalRecordsModified: 0,
    tenants: [],
  }

  for (const account of accounts) {
    const tenantId = account.accountId
    const existingWs = await findExistingActiveDefaultTenantWorkspace(tenantId)

    let targetWsId = existingWs ? existingWs._id : null
    let targetWsName = existingWs ? existingWs.name : null
    let awaitingDefaultWorkspaceCreation = false

    if (!targetWsId) {
      awaitingDefaultWorkspaceCreation = true
      if (dryRun) {
        const planned = await resolveOrCreateDefaultTenantWorkspace(tenantId, {
          dryRun: true,
          accountDoc: account,
        })
        targetWsName = planned?.workspace?.name || account.displayName || account.companyName || "Default Workspace"
      } else {
        // Require explicit default workspace creation (via backfillDefaultWorkspaceMemberships.js --apply)
        // before migrating records during --apply so workspace creation and record backfill stay cleanly ordered.
        summary.tenants.push({
          tenantId,
          companyName: account.companyName || account.displayName || tenantId,
          workspaceModeEnabled: Boolean(account.workspaceModeEnabled),
          status: "skipped_no_active_default_workspace",
          message: "No active visible workspace exists yet; run backfillDefaultWorkspaceMemberships.js --apply first.",
          targetWorkspaceId: null,
          targetWorkspaceName: null,
          totalMatched: 0,
          totalModified: 0,
          byCollection: {},
        })
        continue
      }
    }

    const migration = await migrateUnscopedRecordsToWorkspace({
      tenantId,
      targetWorkspaceId: dryRun ? null : targetWsId,
      dryRun,
      includeArchivedSystemManaged: true,
    })

    summary.totalRecordsMatched += migration.totalMatched
    summary.totalRecordsModified += migration.totalModified
    if (migration.totalMatched > 0 || migration.totalModified > 0) {
      summary.tenantsWithPlannedOrAppliedChanges++
    }

    summary.tenants.push({
      tenantId,
      companyName: account.companyName || account.displayName || tenantId,
      workspaceModeEnabled: Boolean(account.workspaceModeEnabled),
      status: dryRun
        ? awaitingDefaultWorkspaceCreation
          ? "planned_after_default_workspace_creation"
          : "planned"
        : "applied",
      targetWorkspaceId: targetWsId ? targetWsId.toString() : "(pending-default-workspace-creation)",
      targetWorkspaceName: targetWsName,
      archivedSystemManagedWorkspaceIds: migration.archivedSystemManagedWorkspaceIds,
      archivedManualWorkspaceIdsUntouched: migration.archivedManualWorkspaceIds,
      totalMatched: migration.totalMatched,
      totalModified: migration.totalModified,
      byCollection: migration.byCollection,
      ...(Object.keys(migration.untouchedArchivedManualByCollection || {}).length > 0
        ? { untouchedArchivedManualByCollection: migration.untouchedArchivedManualByCollection }
        : {}),
    })
  }

  return summary
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const apply = args.includes("--apply")
  const dryRun = !apply || args.includes("--dry-run")
  const includeStandalone = args.includes("--include-standalone")
  const tenantArg = args.find((a) => a.startsWith("--tenantId="))
  const tenantIdFilter = tenantArg ? tenantArg.split("=").slice(1).join("=") : null

  backfillUnscopedRecordsToDefaultWorkspace({ dryRun, tenantIdFilter, includeStandalone })
    .then(async (summary) => {
      console.log(
        `\n${summary.dryRun ? "[DRY-RUN]" : "[APPLIED]"} Unscoped Records Backfill Summary:`,
        JSON.stringify(summary, null, 2)
      )
      await mongoose.disconnect().catch(() => {})
      process.exit(0)
    })
    .catch(async (err) => {
      console.error("Unscoped records backfill failed:", err.message)
      await mongoose.disconnect().catch(() => {})
      process.exit(1)
    })
}

module.exports = {
  backfillUnscopedRecordsToDefaultWorkspace,
}
