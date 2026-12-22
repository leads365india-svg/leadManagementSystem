const path = require("path")
const dotenv = require("dotenv")
dotenv.config({ path: path.join(__dirname, "../.env") })

const mongoose = require("mongoose")
const connectDB = require("../db/connection")
const Account = require("../models/Account")
const {
  toWorkspaceMembershipRole,
  resolveOrCreateDefaultTenantWorkspace,
  ensureTenantDefaultWorkspaceMemberships,
} = require("../services/defaultWorkspaceService")

/**
 * Idempotent One-Time Backfill: Assign Unassigned Non-Admin Staff to Default/Sole Workspace
 *
 * Safely links existing active non-org-admin staff users who currently have zero active
 * WorkspaceMembership records to their organization's default/sole workspace
 * (creating a visible default workspace if the organization has zero workspaces).
 *
 * Never modifies existing memberships or assigns users to extra non-default workspaces.
 *
 * Usage:
 *   node backend/scripts/backfillDefaultWorkspaceMemberships.js                      # Dry-run (workspaceModeEnabled orgs)
 *   node backend/scripts/backfillDefaultWorkspaceMemberships.js --dry-run            # Explicit dry-run
 *   node backend/scripts/backfillDefaultWorkspaceMemberships.js --apply              # Apply updates (workspaceModeEnabled orgs)
 *   node backend/scripts/backfillDefaultWorkspaceMemberships.js --dry-run --include-standalone
 *   node backend/scripts/backfillDefaultWorkspaceMemberships.js --apply --tenantId=ACC-3E87985C
 *   node backend/scripts/backfillDefaultWorkspaceMemberships.js --apply --email=sales.medical365@gmail.com
 */

async function resolveOrCreateDefaultWorkspaceForTenant(account, { dryRun = true } = {}) {
  const res = await resolveOrCreateDefaultTenantWorkspace(account.accountId, {
    dryRun,
    accountDoc: account,
  })
  return { workspace: res.workspace, createdWorkspace: res.createdWorkspace }
}

async function backfillDefaultWorkspaceMemberships({
  dryRun = true,
  tenantIdFilter = null,
  emailFilter = null,
  includeStandalone = false,
  skipConnect = false,
} = {}) {
  if (!skipConnect && mongoose.connection.readyState !== 1) {
    await connectDB()
  }

  const accountQuery = {}
  if (tenantIdFilter) {
    accountQuery.accountId = String(tenantIdFilter).trim()
  } else if (!includeStandalone && !emailFilter) {
    accountQuery.workspaceModeEnabled = true
  }

  const accounts = await Account.find(accountQuery)
    .select("accountId companyName displayName workspaceModeEnabled status")
    .sort({ createdAt: 1 })
    .lean()

  const summary = {
    dryRun,
    accountsScanned: accounts.length,
    workspacesCreated: 0,
    usersAssigned: 0,
    usersAlreadyAssigned: 0,
    changes: [],
  }

  for (const account of accounts) {
    const tenantId = account.accountId
    const res = await ensureTenantDefaultWorkspaceMemberships(tenantId, {
      dryRun,
      emailFilter,
      includeAllWhenZeroStaff: false,
      accountDoc: account,
    })

    summary.usersAlreadyAssigned += res.usersAlreadyAssignedCount || 0
    if (res.createdWorkspace) summary.workspacesCreated++

    for (const assigned of res.usersAssigned) {
      summary.usersAssigned++
      summary.changes.push({
        tenantId,
        companyName: account.companyName || account.displayName || tenantId,
        workspaceModeEnabled: Boolean(account.workspaceModeEnabled),
        userId: assigned.userId,
        email: assigned.email,
        staffRole: assigned.staffRole,
        membershipRole: assigned.membershipRole,
        workspaceId: res.workspaceId ? res.workspaceId.toString() : "(to-be-created)",
        workspaceName: res.workspace?.name || "Default Workspace",
        createdWorkspace: res.createdWorkspace,
      })
    }
  }

  return summary
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const apply = args.includes("--apply")
  const dryRun = !apply || args.includes("--dry-run")
  const includeStandalone = args.includes("--include-standalone")
  const tenantArg = args.find((a) => a.startsWith("--tenantId="))
  const emailArg = args.find((a) => a.startsWith("--email="))
  const tenantIdFilter = tenantArg ? tenantArg.split("=").slice(1).join("=") : null
  const emailFilter = emailArg ? emailArg.split("=").slice(1).join("=") : null

  backfillDefaultWorkspaceMemberships({ dryRun, tenantIdFilter, emailFilter, includeStandalone })
    .then(async (summary) => {
      console.log(
        `\n${summary.dryRun ? "[DRY-RUN]" : "[APPLIED]"} Workspace Membership Backfill Summary:`,
        JSON.stringify(
          {
            dryRun: summary.dryRun,
            accountsScanned: summary.accountsScanned,
            workspacesCreated: summary.workspacesCreated,
            usersAssigned: summary.usersAssigned,
            usersAlreadyAssigned: summary.usersAlreadyAssigned,
            changes: summary.changes,
          },
          null,
          2
        )
      )
      await mongoose.disconnect().catch(() => {})
      process.exit(0)
    })
    .catch(async (err) => {
      console.error("Backfill failed:", err.message)
      await mongoose.disconnect().catch(() => {})
      process.exit(1)
    })
}

module.exports = {
  toWorkspaceMembershipRole,
  backfillDefaultWorkspaceMemberships,
  resolveOrCreateDefaultWorkspaceForTenant,
}
