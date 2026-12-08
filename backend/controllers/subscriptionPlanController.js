const mongoose = require("mongoose")
const SubscriptionPlan = require("../models/SubscriptionPlan")
const Account = require("../models/Account")
const User = require("../models/User")
const audit = require("../services/auditService")
const { invalidateCustomDomainCache } = require("../utils/customDomainCache")
const { ensureDefaultSubscriptionPlansAndMigrateTenants } = require("../services/subscriptionPlanSeedService")
const {
  FEATURE_KEYS,
  evaluateAccountEntitlements,
  normalizeNullableSeatLimit,
  resolveSubscriptionPlanForAccount,
  getTenantSeatUsage,
} = require("../services/trialEntitlementService")

function parseMaxAdminsInput(raw, { defaultValue = undefined, allowNull = false } = {}) {
  if (raw === undefined || raw === "") {
    return defaultValue !== undefined ? { omitted: true, value: defaultValue } : { omitted: true }
  }
  if (raw === null) {
    return allowNull
      ? { omitted: false, value: null }
      : { error: "maxAdmins must be an integer >= 1." }
  }
  if (typeof raw === "boolean") {
    return { error: "maxAdmins must be an integer >= 1." }
  }
  const num = Number(raw)
  if (!Number.isInteger(num) || num < 1) {
    return { error: "maxAdmins must be an integer >= 1." }
  }
  return { omitted: false, value: num }
}

function parseMaxStaffInput(raw, { defaultValue = undefined } = {}) {
  if (raw === undefined || raw === "") {
    return defaultValue !== undefined ? { omitted: true, value: defaultValue } : { omitted: true }
  }
  if (raw === null) {
    return { omitted: false, value: null }
  }
  if (typeof raw === "boolean") {
    return { error: "maxStaff must be an integer >= 0 or null for unlimited." }
  }
  const num = Number(raw)
  if (!Number.isInteger(num) || num < 0) {
    return { error: "maxStaff must be an integer >= 0 or null for unlimited." }
  }
  return { omitted: false, value: num }
}

function parseFeatureOverridesInput(rawOverrides) {
  if (rawOverrides === undefined || rawOverrides === null) {
    return { provided: false, overrides: {} }
  }
  if (typeof rawOverrides !== "object" || Array.isArray(rawOverrides)) {
    return { error: "featureOverrides must be a key-value object of boolean feature flags." }
  }
  const overrides = {}
  for (const key of FEATURE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawOverrides, key)) {
      if (typeof rawOverrides[key] !== "boolean") {
        return { error: `featureOverrides.${key} must be a boolean.` }
      }
      overrides[key] = rawOverrides[key]
    }
  }
  return { provided: true, overrides }
}

async function findAccountByTenantParam(rawTenantParam) {
  const clean = String(rawTenantParam || "").trim()
  if (!clean) return null
  const query = mongoose.Types.ObjectId.isValid(clean)
    ? { $or: [{ accountId: clean }, { _id: clean }] }
    : { accountId: clean }
  return Account.findOne(query)
}

function formatEnrichedAccountResponse(accountDoc, planDoc, seatUsage, entitlements) {
  const plain = accountDoc && typeof accountDoc.toObject === "function" ? accountDoc.toObject() : accountDoc
  return {
    id: plain._id.toString(),
    accountId: plain.accountId,
    companyName: plain.companyName,
    displayName: plain.displayName,
    status: plain.status,
    planId: entitlements.planId || plain.planId || null,
    planSlug: entitlements.planSlug || plain.planSlug || null,
    planName: entitlements.planName || planDoc?.name || null,
    planType: entitlements.planType,
    subscriptionStatus: entitlements.subscriptionStatus,
    trialStartsAt: plain.trialStartsAt || null,
    trialEndsAt: plain.trialEndsAt || null,
    planLimits: {
      maxUsers: entitlements.maxUsers,
      maxAdmins: entitlements.limits.maxAdmins,
      maxStaff: entitlements.limits.maxStaff,
    },
    planFeatures: entitlements.features,
    seatUsage: {
      activeAdmins: seatUsage.activeAdmins,
      activeStaff: seatUsage.activeStaff,
    },
    activatedAt: plain.activatedAt || null,
    activatedBy: plain.activatedBy || null,
    trialNotes: plain.trialNotes || "",
  }
}

/**
 * GET /api/superadmin/plans
 * Returns all active SubscriptionPlans sorted by sortOrder with tenantCount per plan.
 */
const getSuperAdminPlans = async (_req, res) => {
  try {
    const [existingCount, hasUnmigratedLegacy] = await Promise.all([
      SubscriptionPlan.countDocuments(),
      Account.exists({
        planType: { $ne: "trial" },
        isDeleted: { $ne: true },
        $or: [
          { planId: null },
          { planId: { $exists: false } },
          { planSlug: null },
          { planSlug: "" },
          { planSlug: { $exists: false } },
        ],
      }),
    ])
    if (existingCount === 0 || hasUnmigratedLegacy) {
      await ensureDefaultSubscriptionPlansAndMigrateTenants()
    }

    const [plans, allPlansForLookup, nonDeletedAccounts] = await Promise.all([
      SubscriptionPlan.find({ isActive: true }).sort({ sortOrder: 1, priceMonthly: 1 }).lean(),
      SubscriptionPlan.find({}).lean(),
      Account.find({ isDeleted: { $ne: true } })
        .select("_id planId planSlug planType status subscriptionStatus trialEndsAt trialStartsAt activatedAt planLimits planFeatures planFeatureOverrides")
        .lean(),
    ])

    const planById = new Map()
    const planBySlug = new Map()
    for (const p of allPlansForLookup) {
      if (p?._id) planById.set(p._id.toString(), p)
      if (p?.slug) planBySlug.set(String(p.slug).trim().toLowerCase(), p)
    }

    const now = new Date()
    const countBySlug = new Map()
    const countByPlanId = new Map()

    for (const acc of nonDeletedAccounts) {
      const planDoc =
        (acc.planId && planById.get(acc.planId.toString())) ||
        (acc.planSlug && acc.planSlug !== "trial" && planBySlug.get(String(acc.planSlug).trim().toLowerCase())) ||
        null
      const entitlements = evaluateAccountEntitlements(acc, planDoc, now)
      if (entitlements.isTrial || entitlements.planSlug === "trial") {
        continue
      }

      const resolvedSlug = entitlements.planSlug || "custom"
      countBySlug.set(resolvedSlug, (countBySlug.get(resolvedSlug) || 0) + 1)

      const resolvedPlanIdStr = entitlements.planId ? entitlements.planId.toString() : null
      if (resolvedPlanIdStr) {
        countByPlanId.set(resolvedPlanIdStr, (countByPlanId.get(resolvedPlanIdStr) || 0) + 1)
      }
    }

    const enrichedPlans = plans.map((plan) => {
      const planIdStr = plan._id.toString()
      const slugKey = String(plan.slug || "").trim().toLowerCase()
      const tenantCount = Math.max(
        Number(countBySlug.get(slugKey) || 0),
        Number(countByPlanId.get(planIdStr) || 0),
      )

      return {
        id: planIdStr,
        name: plan.name,
        slug: plan.slug,
        priceMonthly: plan.priceMonthly,
        billingNote: plan.billingNote || "",
        features: plan.features || {},
        isActive: plan.isActive !== false,
        sortOrder: plan.sortOrder ?? 0,
        tenantCount,
        createdAt: plan.createdAt,
        updatedAt: plan.updatedAt,
      }
    })

    return res.status(200).json({
      success: true,
      plans: enrichedPlans,
      data: {
        plans: enrichedPlans,
        total: enrichedPlans.length,
      },
    })
  } catch (error) {
    console.error("Error fetching subscription plans:", error)
    return res.status(500).json({
      success: false,
      error: "Failed to load subscription plans",
    })
  }
}

/**
 * PATCH /api/superadmin/accounts/:tenantId/assign-plan
 * Assigns or upgrades an account onto a canonical SubscriptionPlan with explicit maxAdmins/maxStaff quotas.
 */
const assignAccountPlan = async (req, res) => {
  try {
    const cleanTenantId = String(req.params.tenantId || "").trim()
    if (!cleanTenantId) {
      return res.status(400).json({
        success: false,
        error: "Tenant identifier is required",
      })
    }

    const account = await findAccountByTenantParam(cleanTenantId)
    if (!account) {
      return res.status(404).json({
        success: false,
        error: `Leads Account '${cleanTenantId}' not found`,
      })
    }

    if ((await SubscriptionPlan.countDocuments()) === 0) {
      await ensureDefaultSubscriptionPlansAndMigrateTenants()
    }

    const { planSlug, planId, maxAdmins, maxStaff, featureOverrides, trialNotes } = req.body || {}
    if (!planId && (!planSlug || typeof planSlug !== "string" || !planSlug.trim())) {
      return res.status(400).json({
        success: false,
        error: "Either planId or planSlug is required",
      })
    }

    let targetPlan = null
    if (planId) {
      const cleanPlanId = String(planId).trim()
      if (!mongoose.Types.ObjectId.isValid(cleanPlanId)) {
        return res.status(404).json({
          success: false,
          error: `Subscription plan '${cleanPlanId}' not found`,
        })
      }
      targetPlan = await SubscriptionPlan.findById(cleanPlanId).lean()
    } else {
      targetPlan = await SubscriptionPlan.findOne({ slug: planSlug.trim().toLowerCase() }).lean()
    }

    if (!targetPlan) {
      return res.status(404).json({
        success: false,
        error: `Subscription plan '${planId || planSlug}' not found`,
      })
    }

    const parsedMaxAdmins = parseMaxAdminsInput(maxAdmins, { defaultValue: 1, allowNull: false })
    if (parsedMaxAdmins.error) {
      return res.status(400).json({
        success: false,
        error: parsedMaxAdmins.error,
      })
    }

    const defaultMaxStaff = targetPlan.slug === "custom" ? null : 0
    const parsedMaxStaff = parseMaxStaffInput(maxStaff, { defaultValue: defaultMaxStaff })
    if (parsedMaxStaff.error) {
      return res.status(400).json({
        success: false,
        error: parsedMaxStaff.error,
      })
    }

    const parsedOverrides = parseFeatureOverridesInput(featureOverrides)
    if (parsedOverrides.error) {
      return res.status(400).json({
        success: false,
        error: parsedOverrides.error,
      })
    }

    const seatUsage = await getTenantSeatUsage(account.accountId)
    const validatedMaxAdmins = parsedMaxAdmins.value
    const validatedMaxStaff = parsedMaxStaff.value

    if (
      validatedMaxAdmins < seatUsage.activeAdmins ||
      (validatedMaxStaff !== null && validatedMaxStaff < seatUsage.activeStaff)
    ) {
      const reasons = []
      if (validatedMaxAdmins < seatUsage.activeAdmins) {
        reasons.push(`maxAdmins (${validatedMaxAdmins}) cannot be less than active admins (${seatUsage.activeAdmins})`)
      }
      if (validatedMaxStaff !== null && validatedMaxStaff < seatUsage.activeStaff) {
        reasons.push(`maxStaff (${validatedMaxStaff}) cannot be less than active staff (${seatUsage.activeStaff})`)
      }
      const message = `Quota below current active users: ${reasons.join("; ")}. Deactivate extra users before lowering quotas.`
      return res.status(400).json({
        success: false,
        code: "QUOTA_BELOW_ACTIVE_USERS",
        activeAdmins: seatUsage.activeAdmins,
        activeStaff: seatUsage.activeStaff,
        requestedMaxAdmins: validatedMaxAdmins,
        requestedMaxStaff: validatedMaxStaff,
        error: message,
        message,
      })
    }

    const previousSnapshot = {
      planId: account.planId || null,
      planSlug: account.planSlug || null,
      planType: account.planType,
      planLimits: account.planLimits ? { ...account.planLimits } : null,
      planFeatures: account.planFeatures ? { ...account.planFeatures } : null,
    }

    const now = new Date()
    const basePlanFeatures = {
      callRecording: Boolean(targetPlan.features?.callRecording),
      aiCallSummary: Boolean(targetPlan.features?.aiCallSummary),
      subProjects: Boolean(targetPlan.features?.subProjects),
      inventoryManagement: Boolean(targetPlan.features?.inventoryManagement),
      smtpIntegration: targetPlan.features?.smtpIntegration !== false,
      rolesEditable: targetPlan.features?.rolesEditable !== false,
      supportTickets: targetPlan.features?.supportTickets !== false,
    }
    const nextPlanFeatures = {
      ...basePlanFeatures,
      ...parsedOverrides.overrides,
    }

    account.planId = targetPlan._id
    account.planSlug = targetPlan.slug
    account.planType = "active"
    account.subscriptionStatus = "active"
    account.status = "active"
    account.planLimits = {
      maxAdmins: validatedMaxAdmins,
      maxStaff: validatedMaxStaff,
      maxUsers: validatedMaxStaff === null ? 0 : validatedMaxAdmins + validatedMaxStaff,
    }
    account.planFeatures = nextPlanFeatures
    account.planFeatureOverrides = parsedOverrides.overrides
    account.markModified("planFeatureOverrides")
    if (!account.activatedAt) {
      account.activatedAt = now
    }
    if (req.user?.id && mongoose.Types.ObjectId.isValid(req.user.id)) {
      account.activatedBy = req.user.id
    } else if (req.user?._id && mongoose.Types.ObjectId.isValid(req.user._id)) {
      account.activatedBy = req.user._id
    }
    if (typeof trialNotes === "string") {
      account.trialNotes = trialNotes.trim()
    }

    await account.save()
    invalidateCustomDomainCache()

    if (account.adminUserId) {
      await User.findByIdAndUpdate(account.adminUserId, { status: "active", isActive: true }).catch(() => {})
    }

    const accountEntitlements = evaluateAccountEntitlements(account, targetPlan, now, seatUsage)
    const formattedAccount = formatEnrichedAccountResponse(account, targetPlan, seatUsage, accountEntitlements)

    await audit
      .log({
        tenantId: account.accountId,
        actor: req.user,
        action: audit.AUDIT_ACTIONS.PLAN_ASSIGNED,
        entity: "account",
        entityId: account._id,
        summary: `Super Admin assigned '${targetPlan.name}' plan to ${account.companyName} (${account.accountId}) [admins=${validatedMaxAdmins}, staff=${validatedMaxStaff === null ? "unlimited" : validatedMaxStaff}]`,
        details: {
          previous: previousSnapshot,
          updated: {
            planId: targetPlan._id,
            planSlug: targetPlan.slug,
            planType: account.planType,
            planLimits: account.planLimits,
            planFeatures: account.planFeatures,
            featureOverrides: parsedOverrides.overrides,
            trialNotes: account.trialNotes,
          },
        },
        req,
      })
      .catch(() => {})

    return res.status(200).json({
      success: true,
      message: `Assigned '${targetPlan.name}' plan to '${account.companyName}' successfully.`,
      account: formattedAccount,
      accountEntitlements,
      data: {
        account: formattedAccount,
        accountEntitlements,
      },
    })
  } catch (error) {
    console.error("assignAccountPlan error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to assign subscription plan",
    })
  }
}

/**
 * PATCH /api/superadmin/accounts/:tenantId/quotas
 * Adjusts maxAdmins, maxStaff, featureOverrides, or trialNotes on an active account without changing its plan.
 */
const updateAccountQuotas = async (req, res) => {
  try {
    const cleanTenantId = String(req.params.tenantId || "").trim()
    if (!cleanTenantId) {
      return res.status(400).json({
        success: false,
        error: "Tenant identifier is required",
      })
    }

    const account = await findAccountByTenantParam(cleanTenantId)
    if (!account) {
      return res.status(404).json({
        success: false,
        error: `Leads Account '${cleanTenantId}' not found`,
      })
    }

    const { maxAdmins, maxStaff, featureOverrides, trialNotes } = req.body || {}
    const parsedMaxAdmins = parseMaxAdminsInput(maxAdmins, { allowNull: true })
    if (parsedMaxAdmins.error) {
      return res.status(400).json({
        success: false,
        error: parsedMaxAdmins.error,
      })
    }

    const parsedMaxStaff = parseMaxStaffInput(maxStaff)
    if (parsedMaxStaff.error) {
      return res.status(400).json({
        success: false,
        error: parsedMaxStaff.error,
      })
    }

    const parsedOverrides = parseFeatureOverridesInput(featureOverrides)
    if (parsedOverrides.error) {
      return res.status(400).json({
        success: false,
        error: parsedOverrides.error,
      })
    }

    const hasQuotaOrFeatureMutation = Boolean(
      !parsedMaxAdmins.omitted || !parsedMaxStaff.omitted || parsedOverrides.provided,
    )

    if (account.planType === "trial" && hasQuotaOrFeatureMutation) {
      return res.status(400).json({
        success: false,
        code: "TRIAL_PLAN_FIXED_QUOTA",
        error: "Cannot adjust quotas directly on a trial account. Assign a subscription plan via assign-plan first.",
      })
    }

    const existingMaxAdmins = normalizeNullableSeatLimit(account.planLimits?.maxAdmins)
    const existingMaxStaff = normalizeNullableSeatLimit(account.planLimits?.maxStaff)

    const nextMaxAdmins = parsedMaxAdmins.omitted ? existingMaxAdmins : parsedMaxAdmins.value
    const nextMaxStaff = parsedMaxStaff.omitted ? existingMaxStaff : parsedMaxStaff.value

    const seatUsage = await getTenantSeatUsage(account.accountId)

    if (
      (nextMaxAdmins !== null && nextMaxAdmins < seatUsage.activeAdmins) ||
      (nextMaxStaff !== null && nextMaxStaff < seatUsage.activeStaff)
    ) {
      const reasons = []
      if (nextMaxAdmins !== null && nextMaxAdmins < seatUsage.activeAdmins) {
        reasons.push(`maxAdmins (${nextMaxAdmins}) cannot be less than active admins (${seatUsage.activeAdmins})`)
      }
      if (nextMaxStaff !== null && nextMaxStaff < seatUsage.activeStaff) {
        reasons.push(`maxStaff (${nextMaxStaff}) cannot be less than active staff (${seatUsage.activeStaff})`)
      }
      const message = `Quota below current active users: ${reasons.join("; ")}. Deactivate extra users before lowering quotas.`
      return res.status(400).json({
        success: false,
        code: "QUOTA_BELOW_ACTIVE_USERS",
        activeAdmins: seatUsage.activeAdmins,
        activeStaff: seatUsage.activeStaff,
        requestedMaxAdmins: nextMaxAdmins,
        requestedMaxStaff: nextMaxStaff,
        error: message,
        message,
      })
    }

    const previousSnapshot = {
      planLimits: account.planLimits ? { ...account.planLimits } : null,
      planFeatures: account.planFeatures ? { ...account.planFeatures } : null,
      planFeatureOverrides: account.planFeatureOverrides ? { ...account.planFeatureOverrides } : {},
      trialNotes: account.trialNotes || "",
    }

    const nextMaxUsers =
      nextMaxAdmins === null || nextMaxStaff === null ? 0 : nextMaxAdmins + nextMaxStaff

    account.planLimits = {
      maxUsers: nextMaxUsers,
      maxAdmins: nextMaxAdmins,
      maxStaff: nextMaxStaff,
    }

    if (parsedOverrides.provided) {
      account.planFeatures = {
        callRecording:
          parsedOverrides.overrides.callRecording !== undefined
            ? parsedOverrides.overrides.callRecording
            : account.planFeatures?.callRecording !== false,
        aiCallSummary:
          parsedOverrides.overrides.aiCallSummary !== undefined
            ? parsedOverrides.overrides.aiCallSummary
            : account.planFeatures?.aiCallSummary !== false,
        subProjects:
          parsedOverrides.overrides.subProjects !== undefined
            ? parsedOverrides.overrides.subProjects
            : account.planFeatures?.subProjects !== false,
        inventoryManagement:
          parsedOverrides.overrides.inventoryManagement !== undefined
            ? parsedOverrides.overrides.inventoryManagement
            : account.planFeatures?.inventoryManagement !== false,
        smtpIntegration:
          parsedOverrides.overrides.smtpIntegration !== undefined
            ? parsedOverrides.overrides.smtpIntegration
            : account.planFeatures?.smtpIntegration !== false,
        rolesEditable:
          parsedOverrides.overrides.rolesEditable !== undefined
            ? parsedOverrides.overrides.rolesEditable
            : account.planFeatures?.rolesEditable !== false,
        supportTickets:
          parsedOverrides.overrides.supportTickets !== undefined
            ? parsedOverrides.overrides.supportTickets
            : account.planFeatures?.supportTickets !== false,
      }
      account.planFeatureOverrides = {
        ...(account.planFeatureOverrides && typeof account.planFeatureOverrides === "object"
          ? account.planFeatureOverrides
          : {}),
        ...parsedOverrides.overrides,
      }
      account.markModified("planFeatureOverrides")
    }

    if (typeof trialNotes === "string") {
      account.trialNotes = trialNotes.trim()
    }

    await account.save()
    invalidateCustomDomainCache()

    const planDoc = await resolveSubscriptionPlanForAccount(account)
    const accountEntitlements = evaluateAccountEntitlements(account, planDoc, new Date(), seatUsage)
    const formattedAccount = formatEnrichedAccountResponse(account, planDoc, seatUsage, accountEntitlements)

    await audit
      .log({
        tenantId: account.accountId,
        actor: req.user,
        action: audit.AUDIT_ACTIONS.ACCOUNT_QUOTAS_UPDATED,
        entity: "account",
        entityId: account._id,
        summary: `Super Admin updated seat quotas/overrides for ${account.companyName} (${account.accountId}) [admins=${nextMaxAdmins === null ? "unlimited" : nextMaxAdmins}, staff=${nextMaxStaff === null ? "unlimited" : nextMaxStaff}]`,
        details: {
          previous: previousSnapshot,
          updated: {
            planLimits: account.planLimits,
            planFeatures: account.planFeatures,
            planFeatureOverrides: account.planFeatureOverrides,
            trialNotes: account.trialNotes,
          },
        },
        req,
      })
      .catch(() => {})

    return res.status(200).json({
      success: true,
      message: `Updated quotas for '${account.companyName}' successfully.`,
      account: formattedAccount,
      accountEntitlements,
      data: {
        account: formattedAccount,
        accountEntitlements,
      },
    })
  } catch (error) {
    console.error("updateAccountQuotas error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to update account quotas",
    })
  }
}

module.exports = {
  getSuperAdminPlans,
  assignAccountPlan,
  updateAccountQuotas,
}
