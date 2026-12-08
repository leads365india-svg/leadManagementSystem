const mongoose = require("mongoose")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const SubscriptionPlan = require("../models/SubscriptionPlan")

const TRIAL_DURATION_DAYS = 15
const DAY_MS = 24 * 60 * 60 * 1000

const FEATURE_KEYS = [
  "callRecording",
  "aiCallSummary",
  "subProjects",
  "inventoryManagement",
  "smtpIntegration",
  "rolesEditable",
  "supportTickets",
]

const TRIAL_FEATURES = {
  callRecording: false,
  aiCallSummary: false,
  subProjects: false,
  inventoryManagement: false,
  smtpIntegration: false,
  rolesEditable: false,
  supportTickets: true,
}

const STANDARD_DEFAULT_FEATURES = {
  callRecording: false,
  aiCallSummary: false,
  subProjects: false,
  inventoryManagement: false,
  smtpIntegration: true,
  rolesEditable: true,
  supportTickets: true,
}

const PROFESSIONAL_DEFAULT_FEATURES = {
  callRecording: true,
  aiCallSummary: true,
  subProjects: true,
  inventoryManagement: true,
  smtpIntegration: true,
  rolesEditable: true,
  supportTickets: true,
}

const LEGACY_ACTIVE_DEFAULT_FEATURES = {
  callRecording: true,
  aiCallSummary: true,
  subProjects: true,
  inventoryManagement: true,
  smtpIntegration: true,
  rolesEditable: true,
  supportTickets: true,
}

const PLAN_DEFAULT_FEATURES_BY_SLUG = {
  trial: TRIAL_FEATURES,
  standard: STANDARD_DEFAULT_FEATURES,
  professional: PROFESSIONAL_DEFAULT_FEATURES,
  custom: LEGACY_ACTIVE_DEFAULT_FEATURES,
}

const DEFAULT_PLAN_NAMES = {
  trial: "15-Day Free Trial",
  standard: "Standard",
  professional: "Professional",
  custom: "Custom",
}

function normalizeNullableSeatLimit(value) {
  if (value === null || value === undefined || value === "") {
    return null
  }
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) {
    return null
  }
  return Math.floor(num)
}

function isAdminRole(roleValue, roleDoc = null) {
  const checkToken = (val) => {
    const clean = typeof val === "string" ? val.trim().toLowerCase() : ""
    return clean === "account_admin" || clean === "admin" || clean === "account admin"
  }

  if (typeof roleValue === "string") {
    if (checkToken(roleValue)) return true
  } else if (roleValue && typeof roleValue === "object") {
    if (checkToken(roleValue.slug) || checkToken(roleValue.name)) return true
  }

  if (roleDoc && typeof roleDoc === "object") {
    if (checkToken(roleDoc.slug) || checkToken(roleDoc.name)) return true
  }

  return false
}

async function resolveSubscriptionPlanForAccount(account) {
  if (!account || account.planType === "trial") return null
  if (mongoose.connection.readyState !== 1) return null

  if (account.planId && mongoose.Types.ObjectId.isValid(account.planId)) {
    const byId = await SubscriptionPlan.findById(account.planId).lean()
    if (byId) return byId
  }

  const slug = typeof account.planSlug === "string" ? account.planSlug.trim().toLowerCase() : ""
  if (slug && slug !== "trial") {
    const bySlug = await SubscriptionPlan.findOne({ slug }).lean()
    if (bySlug) return bySlug
  }

  return null
}

async function getTenantSeatUsage(tenantId, excludeUserId = null) {
  const cleanTenantId = tenantId ? String(tenantId).trim() : ""
  if (!cleanTenantId || mongoose.connection.readyState !== 1) {
    return { activeAdmins: 0, activeStaff: 0, totalActiveUsers: 0 }
  }

  const userFilter = {
    tenantId: cleanTenantId,
    role: { $ne: "super_admin" },
    isActive: { $ne: false },
    status: { $ne: "suspended" },
  }

  if (excludeUserId && mongoose.Types.ObjectId.isValid(excludeUserId)) {
    userFilter._id = { $ne: new mongoose.Types.ObjectId(String(excludeUserId)) }
  }

  const [activeUsers, tenantRoles] = await Promise.all([
    User.find(userFilter).select("role roleId").lean(),
    Role.find({ tenantId: cleanTenantId })
      .setOptions({ skipTenantFilter: true })
      .select("_id slug name")
      .lean(),
  ])

  const roleMap = new Map()
  for (const r of tenantRoles) {
    if (r && r._id) {
      roleMap.set(r._id.toString(), r)
    }
  }

  let activeAdmins = 0
  let activeStaff = 0

  for (const u of activeUsers) {
    const roleDoc = u.roleId ? roleMap.get(u.roleId.toString()) || null : null
    if (isAdminRole(u.role, roleDoc)) {
      activeAdmins++
    } else {
      activeStaff++
    }
  }

  return {
    activeAdmins,
    activeStaff,
    totalActiveUsers: activeAdmins + activeStaff,
  }
}

/**
 * Compute authoritative trial & subscription entitlements for an Account document.
 * Accepts both:
 *   evaluateAccountEntitlements(account, planDoc = null, now = new Date(), seatUsage = null)
 * and the legacy signature:
 *   evaluateAccountEntitlements(account, nowDate)
 */
function evaluateAccountEntitlements(account, planDoc = null, now = new Date(), seatUsage = null) {
  let resolvedPlanDoc = planDoc
  let resolvedNow = now
  let resolvedSeatUsage = seatUsage

  if (
    resolvedPlanDoc instanceof Date ||
    typeof resolvedPlanDoc === "number" ||
    typeof resolvedPlanDoc === "string"
  ) {
    if (resolvedNow && typeof resolvedNow === "object" && !(resolvedNow instanceof Date)) {
      resolvedSeatUsage = resolvedNow
    }
    resolvedNow = resolvedPlanDoc
    resolvedPlanDoc = null
  }

  const nowDate =
    resolvedNow instanceof Date && !Number.isNaN(resolvedNow.getTime())
      ? resolvedNow
      : new Date(resolvedNow || Date.now())

  const planType = account?.planType === "trial" ? "trial" : "active"
  const rawSubStatus = account?.subscriptionStatus || (planType === "trial" ? "trialing" : "active")
  const isSuspended = Boolean(account?.status === "suspended" || rawSubStatus === "suspended")

  const parsedStart = account?.trialStartsAt ? new Date(account.trialStartsAt) : null
  const trialStartsAt = parsedStart && !Number.isNaN(parsedStart.getTime()) ? parsedStart : null

  const parsedEnd = account?.trialEndsAt ? new Date(account.trialEndsAt) : null
  const trialEndsAt = parsedEnd && !Number.isNaN(parsedEnd.getTime()) ? parsedEnd : null

  const isTrial = planType === "trial"
  const hasExpiredByTime = Boolean(isTrial && trialEndsAt && trialEndsAt.getTime() <= nowDate.getTime())
  const isTrialExpired = Boolean(
    (isTrial && (rawSubStatus === "expired" || hasExpiredByTime)) ||
      (!isTrial && rawSubStatus === "expired"),
  )

  const subscriptionStatus = isSuspended ? "suspended" : isTrialExpired ? "expired" : rawSubStatus
  const isTrialing = Boolean(isTrial && subscriptionStatus === "trialing" && !isTrialExpired && !isSuspended)
  const isActivePaid = Boolean(planType === "active" && subscriptionStatus === "active" && !isSuspended)

  let daysRemaining = null
  if (isTrial && trialEndsAt) {
    daysRemaining = isTrialExpired
      ? 0
      : Math.max(0, Math.ceil((trialEndsAt.getTime() - nowDate.getTime()) / DAY_MS))
  }

  const planSlug = isTrial
    ? "trial"
    : (typeof resolvedPlanDoc?.slug === "string" && resolvedPlanDoc.slug.trim())
      ? resolvedPlanDoc.slug.trim().toLowerCase()
      : (typeof account?.planSlug === "string" && account.planSlug.trim())
        ? account.planSlug.trim().toLowerCase()
        : null

  const planName = isTrial
    ? DEFAULT_PLAN_NAMES.trial
    : resolvedPlanDoc?.name || (planSlug ? DEFAULT_PLAN_NAMES[planSlug] || planSlug : null)

  let maxUsers = 0
  let maxAdmins = null
  let maxStaff = null

  if (isTrial) {
    maxAdmins = 1
    maxStaff = 0
    maxUsers = 1
  } else {
    maxAdmins = normalizeNullableSeatLimit(account?.planLimits?.maxAdmins)
    maxStaff = normalizeNullableSeatLimit(account?.planLimits?.maxStaff)
    if (account?.planLimits?.maxUsers !== undefined && account?.planLimits?.maxUsers !== null) {
      maxUsers = Math.max(0, Number(account.planLimits.maxUsers) || 0)
    } else if (account?.maxUsers !== undefined && account?.maxUsers !== null) {
      maxUsers = Math.max(0, Number(account.maxUsers) || 0)
    }
  }

  const features = {}
  if (isTrial) {
    for (const key of FEATURE_KEYS) {
      features[key] = TRIAL_FEATURES[key]
    }
  } else {
    const slugFallbackFeatures = planSlug ? PLAN_DEFAULT_FEATURES_BY_SLUG[planSlug] : null
    const explicitOverrides =
      account?.planFeatureOverrides && typeof account.planFeatureOverrides === "object"
        ? account.planFeatureOverrides
        : null
    for (const key of FEATURE_KEYS) {
      if (explicitOverrides && typeof explicitOverrides[key] === "boolean") {
        features[key] = explicitOverrides[key]
      } else if (resolvedPlanDoc?.features && typeof resolvedPlanDoc.features[key] === "boolean") {
        features[key] = resolvedPlanDoc.features[key]
      } else if (slugFallbackFeatures && typeof slugFallbackFeatures[key] === "boolean") {
        features[key] = slugFallbackFeatures[key]
      } else if (account?.planFeatures && typeof account.planFeatures[key] === "boolean") {
        features[key] = account.planFeatures[key]
      } else {
        features[key] = LEGACY_ACTIVE_DEFAULT_FEATURES[key]
      }
    }
  }

  const parsedActivatedAt = account?.activatedAt ? new Date(account.activatedAt) : null
  const activatedAt = parsedActivatedAt && !Number.isNaN(parsedActivatedAt.getTime()) ? parsedActivatedAt : null

  const result = {
    planId: resolvedPlanDoc?._id || account?.planId || null,
    planSlug,
    planName,
    planType,
    subscriptionStatus,
    isTrial,
    isTrialing,
    isTrialExpired,
    isSuspended,
    isActivePaid,
    trialStartsAt,
    trialEndsAt,
    daysRemaining,
    maxUsers,
    limits: {
      maxAdmins,
      maxStaff,
    },
    features,
    activatedAt,
  }

  if (resolvedSeatUsage && typeof resolvedSeatUsage === "object") {
    result.usage = {
      activeAdmins: Math.max(0, Number(resolvedSeatUsage.activeAdmins) || 0),
      activeStaff: Math.max(0, Number(resolvedSeatUsage.activeStaff) || 0),
    }
  }

  return result
}

/**
 * Load an account by tenantId (accountId), its SubscriptionPlan (if assigned),
 * optional live seat usage, and evaluate authoritative entitlements.
 */
async function getAccountEntitlementsByTenantId(
  tenantId,
  now = new Date(),
  { includeUsage = false } = {},
) {
  if (!tenantId || typeof tenantId !== "string" || mongoose.connection.readyState !== 1) {
    return { account: null, planDoc: null, entitlements: evaluateAccountEntitlements(null, null, now) }
  }

  const cleanTenantId = tenantId.trim()
  if (!cleanTenantId || cleanTenantId === "__system__") {
    return { account: null, planDoc: null, entitlements: evaluateAccountEntitlements(null, null, now) }
  }

  const account = await Account.findOne({ accountId: cleanTenantId }).lean()
  if (!account) {
    return { account: null, planDoc: null, entitlements: evaluateAccountEntitlements(null, null, now) }
  }

  const [planDoc, seatUsage] = await Promise.all([
    resolveSubscriptionPlanForAccount(account),
    includeUsage ? getTenantSeatUsage(cleanTenantId) : Promise.resolve(null),
  ])

  return {
    account,
    planDoc,
    entitlements: evaluateAccountEntitlements(account, planDoc, now, seatUsage),
  }
}

/**
 * Strictly enforce separate maxAdmins and maxStaff quotas for tenant user creation,
 * reactivation, and role transitions (Staff <-> Admin).
 */
async function assertTenantSeatQuota({
  tenantId,
  account = null,
  planDoc = null,
  targetRole = "agent",
  targetRoleId = null,
  excludeUserId = null,
} = {}) {
  const cleanTenantId = tenantId ? String(tenantId).trim() : account?.accountId ? String(account.accountId).trim() : ""
  if (!cleanTenantId) {
    return {
      allowed: true,
      targetIsAdmin: isAdminRole(targetRole),
      activeAdmins: 0,
      activeStaff: 0,
      limits: { maxAdmins: null, maxStaff: null },
      entitlements: evaluateAccountEntitlements(null),
    }
  }

  let resolvedAccount = account
  if (!resolvedAccount && mongoose.connection.readyState === 1) {
    resolvedAccount = await Account.findOne({ accountId: cleanTenantId }).lean()
  }

  const resolvedPlanDoc = planDoc || (resolvedAccount ? await resolveSubscriptionPlanForAccount(resolvedAccount) : null)
  const entitlements = evaluateAccountEntitlements(resolvedAccount, resolvedPlanDoc)

  let matchedRoleDoc = null
  if (mongoose.connection.readyState === 1) {
    if (targetRoleId && mongoose.Types.ObjectId.isValid(targetRoleId)) {
      matchedRoleDoc = await Role.findOne({ _id: targetRoleId, tenantId: cleanTenantId })
        .setOptions({ skipTenantFilter: true })
        .select("_id slug name")
        .lean()
    } else if (typeof targetRole === "string" && targetRole.trim()) {
      matchedRoleDoc = await Role.findOne({
        tenantId: cleanTenantId,
        slug: targetRole.trim().toLowerCase(),
      })
        .setOptions({ skipTenantFilter: true })
        .select("_id slug name")
        .lean()
    }
  }

  const targetIsAdmin = isAdminRole(targetRole, matchedRoleDoc)
  const usage = await getTenantSeatUsage(cleanTenantId, excludeUserId)
  const { activeAdmins, activeStaff } = usage
  const { maxAdmins, maxStaff } = entitlements.limits

  if (targetIsAdmin && maxAdmins !== null && activeAdmins >= maxAdmins) {
    const err = new Error("Admin account limit reached. Contact Super Admin to increase admin seats.")
    err.status = 403
    err.statusCode = 403
    err.code = "ADMIN_SEAT_LIMIT_REACHED"
    err.details = { maxAdmins, activeAdmins }
    err.maxAdmins = maxAdmins
    err.activeAdmins = activeAdmins
    throw err
  }

  if (!targetIsAdmin && maxStaff !== null && activeStaff >= maxStaff) {
    const err = new Error("Staff user limit reached. Contact Super Admin to increase staff seats.")
    err.status = 403
    err.statusCode = 403
    err.code = "STAFF_SEAT_LIMIT_REACHED"
    err.details = { maxStaff, activeStaff }
    err.maxStaff = maxStaff
    err.activeStaff = activeStaff
    throw err
  }

  // Legacy overall maxUsers fallback when explicit maxAdmins / maxStaff caps are both null
  if (maxAdmins === null && maxStaff === null && entitlements.maxUsers > 0) {
    if (activeAdmins + activeStaff >= entitlements.maxUsers) {
      const err = new Error("Staff user limit reached. Contact Super Admin to increase staff seats.")
      err.status = 403
      err.statusCode = 403
      err.code = "STAFF_SEAT_LIMIT_REACHED"
      err.details = { maxStaff: entitlements.maxUsers, activeStaff: activeAdmins + activeStaff }
      throw err
    }
  }

  return {
    allowed: true,
    targetIsAdmin,
    activeAdmins,
    activeStaff,
    limits: entitlements.limits,
    entitlements,
  }
}

/**
 * Backward-compatible wrapper delegating to assertTenantSeatQuota.
 */
async function assertCanCreateTenantUser({
  tenantId,
  targetRole = "agent",
  targetRoleId = null,
  excludeUserId = null,
} = {}) {
  const result = await assertTenantSeatQuota({
    tenantId,
    targetRole,
    targetRoleId,
    excludeUserId,
  })
  return {
    allowed: true,
    maxUsers: result.entitlements.maxUsers,
    currentUsers: result.activeAdmins + result.activeStaff,
    ...result,
  }
}

/**
 * Check if a feature key (e.g. "aiCallSummary", "callRecording", "subProjects", "inventoryManagement")
 * is enabled for a tenant.
 * Fails open to active defaults when running disconnected unit tests or synthetic tenants without an Account record.
 */
async function isTenantFeatureEnabled(tenantId, featureKey) {
  if (!featureKey) return true
  const cleanTenantId = tenantId ? String(tenantId).trim() : ""
  if (!cleanTenantId || cleanTenantId === "__system__") return true
  if (mongoose.connection.readyState !== 1) return true

  const { account, entitlements } = await getAccountEntitlementsByTenantId(cleanTenantId)
  if (!account) return true

  if (entitlements.isTrialExpired || entitlements.isSuspended) {
    return false
  }

  if (Object.prototype.hasOwnProperty.call(entitlements.features, featureKey)) {
    return Boolean(entitlements.features[featureKey])
  }

  return true
}

module.exports = {
  TRIAL_DURATION_DAYS,
  FEATURE_KEYS,
  TRIAL_FEATURES,
  STANDARD_DEFAULT_FEATURES,
  PROFESSIONAL_DEFAULT_FEATURES,
  LEGACY_ACTIVE_DEFAULT_FEATURES,
  normalizeNullableSeatLimit,
  isAdminRole,
  resolveSubscriptionPlanForAccount,
  getTenantSeatUsage,
  evaluateAccountEntitlements,
  getAccountEntitlementsByTenantId,
  assertTenantSeatQuota,
  assertCanCreateTenantUser,
  isTenantFeatureEnabled,
}
