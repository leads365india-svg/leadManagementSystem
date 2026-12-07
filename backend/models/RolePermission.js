const mongoose = require("mongoose")

const PERMISSION_MODULES = [
  {
    module: "Dashboard",
    label: "Dashboard Overview",
    permissions: [
      {
        key: "dashboard.view",
        label: "View Dashboard Overview",
        module: "Dashboard",
        description: "Access stats, pipeline analytics, and performance metrics",
      },
    ],
  },
  {
    module: "Leads",
    label: "Leads Management",
    permissions: [
      {
        key: "leads.view.all",
        label: "View All Leads",
        module: "Leads",
        description: "View all leads across the entire tenant account",
        scope: "all",
      },
      {
        key: "leads.view.team",
        label: "View Team Leads",
        module: "Leads",
        description: "View leads assigned to members of the user's team",
        scope: "team",
      },
      {
        key: "leads.view.own",
        label: "View Own Leads",
        module: "Leads",
        description: "View only leads directly assigned to the user",
        scope: "own",
      },
      {
        key: "leads.create",
        label: "Create Leads",
        module: "Leads",
        description: "Add new leads manually or via imports",
      },
      {
        key: "leads.edit.all",
        label: "Edit All Leads",
        module: "Leads",
        description: "Update any lead in the account",
        scope: "all",
      },
      {
        key: "leads.edit.team",
        label: "Edit Team Leads",
        module: "Leads",
        description: "Update leads belonging to the user's team",
        scope: "team",
      },
      {
        key: "leads.edit.own",
        label: "Edit Own Leads",
        module: "Leads",
        description: "Update only leads assigned to the user",
        scope: "own",
      },
      {
        key: "leads.delete.all",
        label: "Delete All Leads",
        module: "Leads",
        description: "Delete any lead in the account",
        scope: "all",
      },
      {
        key: "leads.delete.team",
        label: "Delete Team Leads",
        module: "Leads",
        description: "Delete leads belonging to the user's team",
        scope: "team",
      },
      {
        key: "leads.delete.own",
        label: "Delete Own Leads",
        module: "Leads",
        description: "Delete only leads assigned to the user",
        scope: "own",
      },
      {
        key: "leads.delete",
        label: "Delete Leads",
        module: "Leads",
        description: "Delete leads across tenant account",
      },
      {
        key: "leads.assign",
        label: "Assign Lead Ownership",
        module: "Leads",
        description: "Reassign lead ownership or team routing",
      },
      {
        key: "leads.export",
        label: "Export Leads Data",
        module: "Leads",
        description: "Download leads in CSV or Excel format",
      },
      {
        key: "leads.bulkUpdate",
        label: "Bulk Update Leads",
        module: "Leads",
        description: "Perform batch status or field updates on leads",
      },
    ],
  },
  {
    module: "Follow-ups",
    label: "Follow-ups Management",
    permissions: [
      {
        key: "followups.view.all",
        label: "View All Follow-ups",
        module: "Follow-ups",
        description: "See all follow-ups across the tenant account",
        scope: "all",
      },
      {
        key: "followups.view.team",
        label: "View Team Follow-ups",
        module: "Follow-ups",
        description: "See follow-ups scheduled by or assigned to team members",
        scope: "team",
      },
      {
        key: "followups.view.own",
        label: "View Own Follow-ups",
        module: "Follow-ups",
        description: "See only follow-ups assigned to the current user",
        scope: "own",
      },
      {
        key: "followups.manage.all",
        label: "Manage All Follow-ups",
        module: "Follow-ups",
        description: "Create, reschedule, and complete any follow-up in the account",
        scope: "all",
      },
      {
        key: "followups.manage.team",
        label: "Manage Team Follow-ups",
        module: "Follow-ups",
        description: "Manage follow-ups belonging to the user's team",
        scope: "team",
      },
      {
        key: "followups.manage.own",
        label: "Manage Own Follow-ups",
        module: "Follow-ups",
        description: "Manage only follow-ups assigned to the current user",
        scope: "own",
      },
    ],
  },
  {
    module: "Support Tickets",
    label: "Support Tickets Management",
    permissions: [
      {
        key: "tickets.view.all",
        label: "View All Tickets",
        module: "Support Tickets",
        description: "View all support tickets across the entire tenant account",
        scope: "all",
      },
      {
        key: "tickets.view.team",
        label: "View Team Tickets",
        module: "Support Tickets",
        description: "View support tickets assigned to or created by members of the user's team",
        scope: "team",
      },
      {
        key: "tickets.view.own",
        label: "View Own Tickets",
        module: "Support Tickets",
        description: "View only support tickets assigned to or created by the user",
        scope: "own",
      },
      {
        key: "tickets.create",
        label: "Create Tickets",
        module: "Support Tickets",
        description: "Create new support tickets manually or from leads and calls",
      },
      {
        key: "tickets.edit.all",
        label: "Edit All Tickets",
        module: "Support Tickets",
        description: "Update and reply to any support ticket in the account",
        scope: "all",
      },
      {
        key: "tickets.edit.team",
        label: "Edit Team Tickets",
        module: "Support Tickets",
        description: "Update and reply to support tickets belonging to the user's team",
        scope: "team",
      },
      {
        key: "tickets.edit.own",
        label: "Edit Own Tickets",
        module: "Support Tickets",
        description: "Update and reply to support tickets assigned to or created by the user",
        scope: "own",
      },
      {
        key: "tickets.assign",
        label: "Assign Support Tickets",
        module: "Support Tickets",
        description: "Reassign support ticket ownership or team routing",
      },
      {
        key: "tickets.delete.all",
        label: "Delete All Tickets",
        module: "Support Tickets",
        description: "Delete any support ticket in the account",
        scope: "all",
      },
      {
        key: "tickets.delete.team",
        label: "Delete Team Tickets",
        module: "Support Tickets",
        description: "Delete support tickets belonging to the user's team",
        scope: "team",
      },
      {
        key: "tickets.delete.own",
        label: "Delete Own Tickets",
        module: "Support Tickets",
        description: "Delete only support tickets assigned to or created by the user",
        scope: "own",
      },
      {
        key: "tickets.delete",
        label: "Delete Tickets",
        module: "Support Tickets",
        description: "Delete support tickets across tenant account",
      },
    ],
  },
  {
    module: "Inventory",
    label: "Inventory & Orders",
    permissions: [
      {
        key: "inventory.view",
        label: "View Inventory",
        module: "Inventory",
        description: "View product stock, vendors, purchase orders, sales orders, and invoices",
      },
      {
        key: "inventory.products.manage",
        label: "Manage Inventory Products",
        module: "Inventory",
        description: "Create and update product SKUs, pricing, GST rates, and reorder thresholds",
      },
      {
        key: "inventory.vendors.manage",
        label: "Manage Vendors",
        module: "Inventory",
        description: "Create and maintain vendor directory and supplier terms",
      },
      {
        key: "inventory.purchase_orders.manage",
        label: "Manage Purchase Orders",
        module: "Inventory",
        description: "Create, approve, and receive vendor purchase orders into stock",
      },
      {
        key: "inventory.sales_orders.manage",
        label: "Manage Sales Orders",
        module: "Inventory",
        description: "Create, fulfill, and cancel customer sales orders",
      },
      {
        key: "inventory.invoices.manage",
        label: "Manage Invoices",
        module: "Inventory",
        description: "Generate, issue, and record payments on tax invoices",
      },
      {
        key: "inventory.stock.adjust",
        label: "Adjust Stock Levels",
        module: "Inventory",
        description: "Perform manual stock adjustments, write-offs, and opening balances",
      },
      {
        key: "inventory.delete",
        label: "Delete Inventory Records",
        module: "Inventory",
        description: "Delete products, vendors, orders, or invoices in inventory",
      },
    ],
  },
  {
    module: "Calls",
    label: "Calls & Telephony",
    permissions: [
      {
        key: "calls.view.all",
        label: "View All Call Records",
        module: "Calls",
        description: "Review call logs across the entire tenant",
        scope: "all",
      },
      {
        key: "calls.view.team",
        label: "View Team Call Records",
        module: "Calls",
        description: "Review call logs for team members",
        scope: "team",
      },
      {
        key: "calls.view.own",
        label: "View Own Call Records",
        module: "Calls",
        description: "Review call logs initiated by the user",
        scope: "own",
      },
      {
        key: "calls.log",
        label: "Log Calls & Dispositions",
        module: "Calls",
        description: "Log outbound and inbound calls, notes, and call outcomes",
      },
    ],
  },
  {
    module: "Recordings",
    label: "Call Recordings",
    permissions: [
      {
        key: "recordings.listen",
        label: "Listen to Call Recordings",
        module: "Recordings",
        description: "Stream and playback recorded customer phone conversations",
      },
      {
        key: "recordings.download",
        label: "Download Call Recordings",
        module: "Recordings",
        description: "Export audio recording files locally",
      },
      {
        key: "recordings.manage",
        label: "Manage Recordings",
        module: "Recordings",
        description: "Delete or override recording retention flags",
      },
    ],
  },
  {
    module: "Staff & Teams",
    label: "Staff & Team Management",
    permissions: [
      {
        key: "staff.view",
        label: "View Staff & Agents",
        module: "Staff & Teams",
        description: "View staff list, profiles, and team assignments",
      },
      {
        key: "staff.manage",
        label: "Manage Staff Accounts",
        module: "Staff & Teams",
        description: "Invite, update roles, reset passwords, and deactivate staff",
      },
      {
        key: "teams.manage",
        label: "Manage Teams & Squads",
        module: "Staff & Teams",
        description: "Create, rename, and assign members to sales teams",
      },
    ],
  },
  {
    module: "Integrations & Devices",
    label: "Integrations & Mobile Devices",
    permissions: [
      {
        key: "integrations.manage",
        label: "Manage Integrations",
        module: "Integrations & Devices",
        description: "Configure website feeds, webhooks, and ad channels",
      },
      {
        key: "devices.manage",
        label: "Manage Mobile Devices",
        module: "Integrations & Devices",
        description: "Approve, register, and revoke agent Android recording phones",
      },
      {
        key: "donotrecord.manage",
        label: "Manage Do-Not-Record List",
        module: "Integrations & Devices",
        description: "Configure phone numbers excluded from call recording",
      },
    ],
  },
  {
    module: "Security & Auditing",
    label: "Audit & Roles",
    permissions: [
      {
        key: "audit.view",
        label: "View Audit Log",
        module: "Security & Auditing",
        description: "Inspect chronological trail of security and CRM operations",
      },
      {
        key: "roles.manage",
        label: "Manage Roles & Permissions",
        module: "Security & Auditing",
        description: "Configure tenant roles, permission assignments, and scopes",
      },
    ],
  },
  {
    module: "Reports",
    label: "Reports & Analytics",
    permissions: [
      {
        key: "reports.view",
        label: "View Reports & Analytics",
        module: "Reports",
        description: "Access conversion reports, agent performance, and pipeline analytics",
      },
    ],
  },
  {
    module: "Lead Feed",
    label: "Lead Feed Management",
    permissions: [
      {
        key: "leadfeed.manage",
        label: "Manage Lead Feed & Webhooks",
        module: "Lead Feed",
        description: "Control incoming lead feeds, webhook ingestions, and lead rules",
      },
    ],
  },
  {
    module: "Account Settings",
    label: "Account Configuration",
    permissions: [
      {
        key: "conversion.manage",
        label: "Manage Lead Conversion",
        module: "Account Settings",
        description: "Convert qualified leads to customers or accounts",
      },
      {
        key: "settings.view",
        label: "View Account Configuration",
        module: "Account Settings",
        description: "Inspect company details and account preferences",
      },
      {
        key: "settings.manage",
        label: "Modify Account Settings",
        module: "Account Settings",
        description: "Update company profile and system configurations",
      },
    ],
  },
]

// Server-defined allowlist of valid permission keys including backward-compatibility aliases
const LEGACY_ALIASES = [
  "leads.view",
  "leads.edit",
  "leads.delete",
  "followups.view",
  "followups.manage",
  "calls.view",
  "calls.manage",
  "users.view",
  "users.manage",
  "tickets.view",
  "tickets.edit",
  "tickets.delete",
]

// Default permissions granted to Leads Account Admins (Super Admin ceiling baseline)
const DEFAULT_ACCOUNT_ADMIN_PERMISSIONS = [
  "dashboard.view",
  "leads.view",
  "leads.create",
  "leads.edit",
  "leads.delete",
  "leads.assign",
  "leads.export",
  "leads.bulkUpdate",
  "followups.view",
  "followups.manage",
  "tickets.view",
  "tickets.create",
  "tickets.edit",
  "tickets.assign",
  "tickets.delete",
  "inventory.view",
  "inventory.products.manage",
  "inventory.vendors.manage",
  "inventory.purchase_orders.manage",
  "inventory.sales_orders.manage",
  "inventory.invoices.manage",
  "inventory.stock.adjust",
  "inventory.delete",
  "calls.view",
  "calls.log",
  "recordings.listen",
  "conversion.manage",
  "staff.view",
  "staff.manage",
  "teams.manage",
  "roles.manage",
  "audit.view",
  "devices.manage",
  "donotrecord.manage",
  "reports.view",
  "leadfeed.manage",
  "settings.view",
  "settings.manage",
]

const ALLOWED_PERMISSIONS = Array.from(
  new Set([
    ...PERMISSION_MODULES.flatMap((group) => group.permissions.map((p) => p.key)),
    ...LEGACY_ALIASES,
    ...DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
  ]),
)

const rolePermissionSchema = new mongoose.Schema(
  {
    targetRole: {
      type: String,
      required: true,
      unique: true,
      default: "account_admin",
    },
    permissions: {
      type: [String],
      required: true,
      default: DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
    },
    updatedBy: {
      type: String,
      default: "system",
    },
  },
  {
    timestamps: true,
  },
)

const changeListeners = []
rolePermissionSchema.post(["save", "findOneAndUpdate", "updateOne", "updateMany"], function () {
  changeListeners.forEach((fn) => {
    try {
      fn()
    } catch (_) {}
  })
})

const onRolePermissionChange = (callback) => {
  if (typeof callback === "function" && !changeListeners.includes(callback)) {
    changeListeners.push(callback)
  }
}

let ceilingDefaultsSeeded = false
const ensureCeilingDefaultsSeeded = async () => {
  if (ceilingDefaultsSeeded) return
  try {
    const doc = await RolePermission.findOne({ targetRole: "account_admin" })
    if (!doc) {
      await RolePermission.create({
        targetRole: "account_admin",
        permissions: DEFAULT_ACCOUNT_ADMIN_PERMISSIONS,
        updatedBy: "system_bootstrap",
      })
    }
    ceilingDefaultsSeeded = true
  } catch (_) {}
}

const getSuperAdminCeiling = async () => {
  await ensureCeilingDefaultsSeeded()
  const config = await RolePermission.findOne({ targetRole: "account_admin" }).lean()
  if (!config || !Array.isArray(config.permissions)) {
    return ALLOWED_PERMISSIONS
  }
  return config.permissions
}

const RolePermission = mongoose.model("RolePermission", rolePermissionSchema)

module.exports = RolePermission
module.exports.RolePermission = RolePermission
module.exports.PERMISSION_MODULES = PERMISSION_MODULES
module.exports.ALLOWED_PERMISSIONS = ALLOWED_PERMISSIONS
module.exports.DEFAULT_ACCOUNT_ADMIN_PERMISSIONS = DEFAULT_ACCOUNT_ADMIN_PERMISSIONS
module.exports.onRolePermissionChange = onRolePermissionChange
module.exports.getSuperAdminCeiling = getSuperAdminCeiling
