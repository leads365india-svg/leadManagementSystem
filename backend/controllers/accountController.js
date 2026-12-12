  const crypto = require("crypto")
const dns = require("dns")
const dnsPromises = dns.promises
const fs = require("fs")
const path = require("path")
const mongoose = require("mongoose")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const SubscriptionPlan = require("../models/SubscriptionPlan")
const { ensureTenantRoles } = Role
const DomainMapping = require("../models/DomainMapping")
const audit = require("../services/auditService")
const { invalidateCustomDomainCache } = require("../utils/customDomainCache")
const {
  evaluateAccountEntitlements,
  normalizeNullableSeatLimit,
  resolveSubscriptionPlanForAccount,
  getTenantSeatUsage,
  isAdminRole,
} = require("../services/trialEntitlementService")

// Helper to escape regex special characters and prevent ReDoS
const escapeRegex = (str) => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// Helper to sanitize domain strings (strips protocol, port, paths)
const sanitizeDomain = (domain) => {
  if (!domain || typeof domain !== "string") return ""
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .trim()
}

// Automatic & On-Demand DNS Verification Helper
const verifyCustomDomainDns = async (customDomain) => {
  const cleanDomain = sanitizeDomain(customDomain)
  if (!cleanDomain) {
    return "unconfigured"
  }

  // Known target patterns for Vercel custom domains
  const vercelTargets = ["vercel-dns", "cname.vercel-dns.com", "vercel.app"]

  // Setup resolver with reliable public nameservers to avoid local stub resolver issues on Windows/Docker
  const resolver = new dnsPromises.Resolver()
  try {
    resolver.setServers(["8.8.8.8", "1.1.1.1", "8.8.4.4"])
  } catch (_) {
    // Fallback if setServers is restricted
  }

  // 1. Check CNAME resolution
  try {
    const cnames = await resolver.resolveCname(cleanDomain).catch(() => dnsPromises.resolveCname(cleanDomain))
    if (Array.isArray(cnames) && cnames.length > 0) {
      const isVercelCname = cnames.some((target) => {
        const lowerTarget = (target || "").toLowerCase()
        return vercelTargets.some((vt) => lowerTarget.includes(vt))
      })
      if (isVercelCname) {
        return "verified"
      }
    }
  } catch (_) {
    // CNAME may not exist directly if domain is at apex or using ALIAS/ANAME/A records
  }

  // 2. Check A Record (IPv4) resolution
  try {
    const addresses = await resolver.resolve4(cleanDomain).catch(() => dnsPromises.resolve4(cleanDomain))
    if (Array.isArray(addresses) && addresses.length > 0) {
      // Known Vercel Anycast IP addresses
      const vercelIps = ["76.76.21.21", "216.198.79.1", "216.198.79.65", "64.29.17.1", "64.29.17.65"]
      const isVercelIp = addresses.some((ip) => vercelIps.includes(ip))
      if (isVercelIp) {
        return "verified"
      }
    }
  } catch (_) {
    // A record query may fail, continue to reachability check
  }

  // 3. Check HTTPS / HTTP reachability (confirm live routing)
  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 4000)
    const response = await fetch(`https://${cleanDomain}`, {
      method: "HEAD",
      signal: controller.signal,
      headers: {
        "User-Agent": "Leads365-DomainVerifier/1.0",
      },
    })
    clearTimeout(timeoutId)
    if (response && response.status >= 200 && response.status < 500) {
      return "verified"
    }
  } catch (_) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 3000)
      const httpRes = await fetch(`http://${cleanDomain}`, {
        method: "HEAD",
        signal: controller.signal,
        headers: {
          "User-Agent": "Leads365-DomainVerifier/1.0",
        },
      })
      clearTimeout(timeoutId)
      if (httpRes && httpRes.status >= 200 && httpRes.status < 500) {
        return "verified"
      }
    } catch (_) {}
  }

  return "pending"
}

// Helper to validate domain name format (e.g. crm.domain.com or client-portal.io)
const isValidDomain = (domain) => {
  if (!domain || typeof domain !== "string") return false
  const clean = sanitizeDomain(domain)
  if (!clean || clean.includes("://") || clean.includes("/") || clean.includes(":") || clean.includes("?")) {
    return false
  }
  const domainRegex = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/
  return domainRegex.test(clean)
}

// Helper to sanitize and normalize Indian mobile numbers
const normalizeIndianMobile = (number) => {
  if (!number || typeof number !== "string") return ""
  let clean = number.replace(/[\s\-+()]/g, "")
  if (clean.startsWith("91") && clean.length === 12) {
    clean = clean.slice(2)
  } else if (clean.startsWith("0")) {
    clean = clean.replace(/^0+/, "")
  }
  return clean
}

// Helper to validate Indian mobile numbers (10 digits starting with 6, 7, 8, or 9)
const isValidIndianMobile = (number) => {
  if (!number || typeof number !== "string") return false
  const clean = normalizeIndianMobile(number)
  return /^[6-9]\d{9}$/.test(clean)
}

// Helper to generate unique, URL-safe slug from company name
const generateSafeSlug = async (name) => {
  if (!name || typeof name !== "string") return ""
  let base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!base) base = "tenant"
  let candidate = base
  let counter = 1
  while (await Account.findOne({ slug: candidate })) {
    counter++
    candidate = `${base}-${counter}`
  }
  return candidate
}

// Generate clean, secure unique tenant/account ID with collision protection
const generateUniqueAccountId = async () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const randomHex = crypto.randomBytes(4).toString("hex").toUpperCase()
    const candidateId = `ACC-${randomHex}`
    const existing = await Account.findOne({ accountId: candidateId })
    if (!existing) {
      return candidateId
    }
  }
  return `ACC-${crypto.randomBytes(8).toString("hex").toUpperCase()}`
}

// GET /api/super-admin/accounts - Get all accounts with filtering & pagination
const getAccounts = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      search = "",
      status = "all",
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query

    const pageNum = Math.max(1, Number(page) || 1)
    const limitNum = Math.max(1, Math.min(50, Number(limit) || 10))
    const skip = (pageNum - 1) * limitNum

    const query = {}

    if (typeof search === "string" && search.trim()) {
      const sanitizedTerm = escapeRegex(search.trim())
      query.$or = [
        { companyName: { $regex: sanitizedTerm, $options: "i" } },
        { displayName: { $regex: sanitizedTerm, $options: "i" } },
        { accountId: { $regex: sanitizedTerm, $options: "i" } },
        { adminName: { $regex: sanitizedTerm, $options: "i" } },
        { adminEmail: { $regex: sanitizedTerm, $options: "i" } },
        { customDomain: { $regex: sanitizedTerm, $options: "i" } },
      ]
    }

    if (status && status !== "all") {
      query.status = status
    }

    const ALLOWED_ACCOUNT_SORT_FIELDS = [
      "companyName",
      "displayName",
      "accountId",
      "adminName",
      "adminEmail",
      "status",
      "createdAt",
      "updatedAt",
    ]
    const sortField = ALLOWED_ACCOUNT_SORT_FIELDS.includes(sortBy) ? sortBy : "createdAt"
    const sortConfig = {}
    sortConfig[sortField] = sortOrder === "asc" ? 1 : -1

    const [accounts, total] = await Promise.all([
      Account.find(query).sort(sortConfig).skip(skip).limit(limitNum).lean(),
      Account.countDocuments(query),
    ])

    const totalPages = Math.ceil(total / limitNum)
    const now = new Date()

    const tenantIds = accounts.map((acc) => acc.accountId).filter(Boolean)
    const [allPlans, activeUsers, tenantRoles] = await Promise.all([
      SubscriptionPlan.find({}).lean(),
      tenantIds.length > 0
        ? User.find({
            tenantId: { $in: tenantIds },
            role: { $ne: "super_admin" },
            isActive: { $ne: false },
            status: { $ne: "suspended" },
          })
            .select("tenantId role roleId")
            .lean()
        : Promise.resolve([]),
      tenantIds.length > 0
        ? Role.find({ tenantId: { $in: tenantIds } })
            .setOptions({ skipTenantFilter: true })
            .select("tenantId _id slug name")
            .lean()
        : Promise.resolve([]),
    ])

    const planById = new Map()
    const planBySlug = new Map()
    for (const p of allPlans) {
      if (p?._id) planById.set(p._id.toString(), p)
      if (p?.slug) planBySlug.set(p.slug, p)
    }

    const roleByKey = new Map()
    for (const r of tenantRoles) {
      if (r?._id) {
        roleByKey.set(`${r.tenantId}:${r._id.toString()}`, r)
      }
    }

    const seatUsageByTenant = new Map()
    for (const tid of tenantIds) {
      seatUsageByTenant.set(tid, { activeAdmins: 0, activeStaff: 0 })
    }
    for (const u of activeUsers) {
      const bucket = seatUsageByTenant.get(u.tenantId) || { activeAdmins: 0, activeStaff: 0 }
      const roleDoc = u.roleId ? roleByKey.get(`${u.tenantId}:${u.roleId.toString()}`) || null : null
      if (isAdminRole(u.role, roleDoc)) {
        bucket.activeAdmins++
      } else {
        bucket.activeStaff++
      }
      seatUsageByTenant.set(u.tenantId, bucket)
    }

    const transformedAccounts = accounts.map((acc) => {
      const planDoc =
        (acc.planId && planById.get(acc.planId.toString())) ||
        (acc.planSlug && acc.planSlug !== "trial" && planBySlug.get(acc.planSlug)) ||
        null
      const seatUsage = seatUsageByTenant.get(acc.accountId) || { activeAdmins: 0, activeStaff: 0 }
      const accountEntitlements = evaluateAccountEntitlements(acc, planDoc, now, seatUsage)

      return {
        id: acc._id.toString(),
        accountId: acc.accountId,
        companyName: acc.companyName,
        displayName: acc.displayName,
        adminUserId: acc.adminUserId ? acc.adminUserId.toString() : "",
        adminName: acc.adminName,
        adminEmail: acc.adminEmail,
        contactNumber: acc.contactNumber || "",
        status: acc.status,
        slug: acc.slug || "",
        customDomain: acc.customDomain || "",
        domainStatus: acc.domainStatus || "unconfigured",
        logoUrl: acc.logoUrl || "",
        primaryColor: acc.primaryColor || "#4f46e5",
        pageTitle: acc.pageTitle || "",
        portalUrl: `/portal/login?tenant=${acc.accountId}`,
        planId: accountEntitlements.planId,
        planSlug: accountEntitlements.planSlug,
        planName: accountEntitlements.planName,
        planType: accountEntitlements.planType,
        subscriptionStatus: accountEntitlements.subscriptionStatus,
        trialStartsAt: acc.trialStartsAt || null,
        trialEndsAt: acc.trialEndsAt || null,
        planLimits: {
          maxUsers: accountEntitlements.maxUsers,
          maxAdmins: accountEntitlements.limits.maxAdmins,
          maxStaff: accountEntitlements.limits.maxStaff,
        },
        planFeatures: accountEntitlements.features,
        seatUsage: {
          activeAdmins: seatUsage.activeAdmins,
          activeStaff: seatUsage.activeStaff,
        },
        accountEntitlements,
        createdAt: acc.createdAt,
        updatedAt: acc.updatedAt,
      }
    })

    res.status(200).json({
      success: true,
      data: {
        accounts: transformedAccounts,
        total,
        page: pageNum,
        limit: limitNum,
        totalPages,
      },
    })
  } catch (error) {
    console.error("Error fetching accounts:", error)
    res.status(500).json({
      success: false,
      error: "Failed to fetch accounts list",
    })
  }
}

// GET /api/super-admin/stats - Summary metrics for Super Admin Dashboard
const getAccountStats = async (_req, res) => {
  try {
    const [accountStats, totalAdmins] = await Promise.all([
      Account.aggregate([
        {
          $group: {
            _id: null,
            totalAccounts: { $sum: 1 },
            activeAccounts: {
              $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] },
            },
            suspendedAccounts: {
              $sum: { $cond: [{ $eq: ["$status", "suspended"] }, 1, 0] },
            },
          },
        },
      ]),
      User.countDocuments({ role: "account_admin" }),
    ])

    const stats = accountStats[0] || {
      totalAccounts: 0,
      activeAccounts: 0,
      suspendedAccounts: 0,
    }

    res.status(200).json({
      success: true,
      data: {
        totalAccounts: stats.totalAccounts,
        activeAccounts: stats.activeAccounts,
        suspendedAccounts: stats.suspendedAccounts,
        totalAdmins,
      },
    })
  } catch (error) {
    console.error("Error fetching account stats:", error)
    res.status(500).json({
      success: false,
      error: "Failed to fetch dashboard metrics",
    })
  }
}

// GET /api/super-admin/accounts/:id - Get account details (supports Mongo _id or accountId/tenantId)
const getAccountById = async (req, res) => {
  try {
    const cleanId = String(req.params.id || "").trim()

    if (!cleanId) {
      res.status(400).json({
        success: false,
        error: "Invalid account ID format",
      })
      return
    }

    const accountQuery = mongoose.Types.ObjectId.isValid(cleanId)
      ? { $or: [{ _id: cleanId }, { accountId: cleanId }] }
      : { accountId: cleanId }

    const account = await Account.findOne(accountQuery).lean()
    if (!account) {
      res.status(404).json({
        success: false,
        error: "Leads Account not found",
      })
      return
    }

    const [admin, planDoc, seatUsage] = await Promise.all([
      account.adminUserId ? User.findById(account.adminUserId).lean() : Promise.resolve(null),
      resolveSubscriptionPlanForAccount(account),
      getTenantSeatUsage(account.accountId),
    ])

    const accountEntitlements = evaluateAccountEntitlements(account, planDoc, new Date(), seatUsage)

    const enrichedAccount = {
      ...account,
      id: account._id.toString(),
      portalUrl: `/portal/login?tenant=${account.accountId}`,
      planId: accountEntitlements.planId,
      planSlug: accountEntitlements.planSlug,
      planName: accountEntitlements.planName,
      planType: accountEntitlements.planType,
      subscriptionStatus: accountEntitlements.subscriptionStatus,
      planLimits: {
        maxUsers: accountEntitlements.maxUsers,
        maxAdmins: accountEntitlements.limits.maxAdmins,
        maxStaff: accountEntitlements.limits.maxStaff,
      },
      planFeatures: accountEntitlements.features,
      seatUsage: {
        activeAdmins: seatUsage.activeAdmins,
        activeStaff: seatUsage.activeStaff,
      },
      accountEntitlements,
      adminDetails: admin
        ? {
            id: admin._id.toString(),
            name: admin.name,
            email: admin.email,
            role: admin.role,
            status: admin.status,
            contactNumber: admin.contactNumber,
          }
        : null,
    }

    res.status(200).json({
      success: true,
      data: {
        ...enrichedAccount,
        account: enrichedAccount,
      },
    })
  } catch (error) {
    console.error("Error fetching account by ID:", error)
    res.status(500).json({
      success: false,
      error: "Failed to retrieve account details",
    })
  }
}

const parseOptionalSeatQuotaInput = (rawValue, fieldLabel) => {
  if (rawValue === undefined) {
    return { provided: false, value: undefined }
  }
  if (rawValue === null || rawValue === "") {
    return { provided: true, value: null }
  }
  const num = Number(rawValue)
  if (!Number.isInteger(num) || num < 0) {
    return {
      error: `${fieldLabel} must be a non-negative integer (or null for unlimited)`,
    }
  }
  return { provided: true, value: num }
}

// POST /api/super-admin/accounts - Add Leads Account with associated Account Admin
const createAccount = async (req, res) => {
  const {
    companyName,
    displayName,
    adminName,
    adminEmail,
    contactNumber = "",
    password,
    status = "active",
    customDomain = "",
    logoUrl = "",
    primaryColor = "#4f46e5",
    pageTitle = "",
    countryCode = "",
    planId = undefined,
    planSlug = undefined,
    maxAdmins = undefined,
    maxStaff = undefined,
  } = req.body

  const parsedMaxAdmins = parseOptionalSeatQuotaInput(maxAdmins, "maxAdmins")
  if (parsedMaxAdmins.error) {
    res.status(400).json({ success: false, error: parsedMaxAdmins.error })
    return
  }
  const parsedMaxStaff = parseOptionalSeatQuotaInput(maxStaff, "maxStaff")
  if (parsedMaxStaff.error) {
    res.status(400).json({ success: false, error: parsedMaxStaff.error })
    return
  }

  // Validation
  if (!companyName || typeof companyName !== "string" || !companyName.trim()) {
    res.status(400).json({ success: false, error: "Company name is required" })
    return
  }
  if (companyName.trim().length < 2) {
    res.status(400).json({ success: false, error: "Company name must be at least 2 characters long" })
    return
  }
  if (!displayName || typeof displayName !== "string" || !displayName.trim()) {
    res.status(400).json({ success: false, error: "Display name is required" })
    return
  }
  if (displayName.trim().length < 2) {
    res.status(400).json({ success: false, error: "Display name must be at least 2 characters long" })
    return
  }
  if (!adminName || typeof adminName !== "string" || !adminName.trim()) {
    res.status(400).json({ success: false, error: "Account admin full name is required" })
    return
  }
  if (adminName.trim().length < 2) {
    res.status(400).json({ success: false, error: "Account admin full name must be at least 2 characters long" })
    return
  }
  if (!adminEmail || typeof adminEmail !== "string" || !adminEmail.trim()) {
    res.status(400).json({ success: false, error: "Account admin email is required" })
    return
  }

  // Modern RFC-compliant email validation (supports all valid TLDs and aliases)
  const emailRegex = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
  if (!emailRegex.test(adminEmail.trim())) {
    res.status(400).json({ success: false, error: "Please enter a valid admin email address" })
    return
  }

  // Mobile number validation (Indian 10-digit rule when countryCode is IN, general phone rule otherwise)
  const trimmedContact = typeof contactNumber === "string" ? contactNumber.trim() : ""
  let savedContact = trimmedContact
  if (trimmedContact) {
    if (countryCode === "IN") {
      if (!isValidIndianMobile(trimmedContact)) {
        res.status(400).json({
          success: false,
          error: "Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9)",
        })
        return
      }
      savedContact = normalizeIndianMobile(trimmedContact)
    } else {
      const digitsOnly = trimmedContact.replace(/[\s\-+()]/g, "")
      if (!/^\d{7,15}$/.test(digitsOnly)) {
        res.status(400).json({
          success: false,
          error: "Please enter a valid phone number (7 to 15 digits)",
        })
        return
      }
    }
  }

  // Custom domain validation & sanitization
  let cleanDomain = ""
  if (customDomain && typeof customDomain === "string" && customDomain.trim()) {
    cleanDomain = sanitizeDomain(customDomain)
    if (!isValidDomain(cleanDomain)) {
      res.status(400).json({
        success: false,
        error: "Invalid custom domain format. Example: crm.yourcompany.com",
      })
      return
    }
    const duplicateDomain = await Account.findOne({ customDomain: cleanDomain })
    if (duplicateDomain) {
      res.status(400).json({
        success: false,
        error: "This custom domain is already registered to another account",
        code: "DOMAIN_ALREADY_MAPPED",
      })
      return
    }
    const duplicateWorkspaceDomain = await DomainMapping.findOne({ domain: cleanDomain }).setOptions({ skipTenantFilter: true })
    if (duplicateWorkspaceDomain) {
      res.status(400).json({
        success: false,
        error: "This custom domain is already registered to a workspace",
        code: "DOMAIN_ALREADY_MAPPED",
      })
      return
    }
  }

  // Password validation
  if (!password || typeof password !== "string" || !password.trim()) {
    res.status(400).json({ success: false, error: "Password is required" })
    return
  }
  if (password.length < 8) {
    res.status(400).json({ success: false, error: "Password must be at least 8 characters long" })
    return
  }

  // Pre-check for duplicate user email in User and Account models
  const normalizedAdminEmail = adminEmail.toLowerCase().trim()
  const existingUser = await User.findOne({ email: normalizedAdminEmail })
  const existingAccount = await Account.findOne({ adminEmail: normalizedAdminEmail })
  if (existingUser || existingAccount) {
    res.status(400).json({
      success: false,
      error: "An account or user with this email address already exists",
    })
    return
  }

  const normalizedStatus = status === "suspended" ? "suspended" : "active"

  // Resolve optional SubscriptionPlan (defaults to Custom when seeded and omitted)
  let selectedPlanDoc = null
  const hasExplicitPlanId = planId !== undefined && planId !== null && String(planId).trim() !== ""
  const hasExplicitPlanSlug = typeof planSlug === "string" && planSlug.trim() !== ""

  if (hasExplicitPlanId) {
    const cleanPlanId = String(planId).trim()
    if (!mongoose.Types.ObjectId.isValid(cleanPlanId)) {
      res.status(400).json({ success: false, error: "Invalid subscription planId format" })
      return
    }
    selectedPlanDoc = await SubscriptionPlan.findById(cleanPlanId).lean()
    if (!selectedPlanDoc) {
      res.status(400).json({ success: false, error: `Subscription plan '${cleanPlanId}' not found` })
      return
    }
  } else if (hasExplicitPlanSlug) {
    const cleanPlanSlug = planSlug.trim().toLowerCase()
    selectedPlanDoc = await SubscriptionPlan.findOne({ slug: cleanPlanSlug }).lean()
    if (!selectedPlanDoc) {
      res.status(400).json({ success: false, error: `Subscription plan '${cleanPlanSlug}' not found` })
      return
    }
  } else {
    selectedPlanDoc = await SubscriptionPlan.findOne({ slug: "custom" }).lean().catch(() => null)
  }

  const isQuotaManagedAccount = Boolean(
    hasExplicitPlanId || hasExplicitPlanSlug || parsedMaxAdmins.provided || parsedMaxStaff.provided,
  )
  const resolvedMaxAdmins = parsedMaxAdmins.provided
    ? parsedMaxAdmins.value
    : isQuotaManagedAccount
      ? 1
      : null
  const resolvedMaxStaff = parsedMaxStaff.provided ? parsedMaxStaff.value : null

  const resolvedPlanFeatures = selectedPlanDoc?.features
    ? {
        callRecording: Boolean(selectedPlanDoc.features.callRecording),
        aiCallSummary: Boolean(selectedPlanDoc.features.aiCallSummary),
        subProjects: Boolean(selectedPlanDoc.features.subProjects),
        inventoryManagement: Boolean(selectedPlanDoc.features.inventoryManagement),
        smtpIntegration: selectedPlanDoc.features.smtpIntegration !== false,
        rolesEditable: selectedPlanDoc.features.rolesEditable !== false,
        supportTickets: selectedPlanDoc.features.supportTickets !== false,
      }
    : {
        callRecording: true,
        aiCallSummary: true,
        subProjects: true,
        inventoryManagement: true,
        smtpIntegration: true,
        rolesEditable: true,
        supportTickets: true,
      }

  const accountId = await generateUniqueAccountId()
  const slug = await generateSafeSlug(companyName || displayName)

  // Safe compensation/rollback transaction strategy
  let createdUser = null
  let createdAccount = null

  try {
    // 1. Create the Leads Account Admin User with Super Admin chosen password
    createdUser = new User({
      name: adminName.trim(),
      email: normalizedAdminEmail,
      password: password, // Hashed automatically by userSchema.pre('save')
      role: "account_admin",
      tenantId: accountId,
      status: normalizedStatus,
      contactNumber: savedContact,
    })
    await createdUser.save()

    // 2. Verify custom domain DNS if specified
    let initialDomainStatus = "unconfigured"
    if (cleanDomain) {
      initialDomainStatus = await verifyCustomDomainDns(cleanDomain)
    }

    // 3. Create the Associated Leads Account
    createdAccount = new Account({
      accountId,
      companyName: companyName.trim(),
      displayName: displayName.trim(),
      slug,
      adminUserId: createdUser._id,
      adminName: createdUser.name,
      adminEmail: createdUser.email,
      contactNumber: savedContact,
      status: normalizedStatus,
      customDomain: cleanDomain,
      domainStatus: initialDomainStatus,
      logoUrl: typeof logoUrl === "string" ? logoUrl.trim() : "",
      primaryColor: typeof primaryColor === "string" && primaryColor.trim() ? primaryColor.trim() : "#4f46e5",
      pageTitle: typeof pageTitle === "string" ? pageTitle.trim() : "",
      planId: selectedPlanDoc?._id || null,
      planSlug: selectedPlanDoc?.slug || null,
      planType: "active",
      subscriptionStatus: normalizedStatus === "suspended" ? "suspended" : "active",
      planLimits: {
        maxUsers: 0,
        maxAdmins: resolvedMaxAdmins,
        maxStaff: resolvedMaxStaff,
      },
      planFeatures: resolvedPlanFeatures,
    })
    await createdAccount.save()
    await ensureTenantRoles(createdAccount.accountId)
    invalidateCustomDomainCache()

    res.status(201).json({
      success: true,
      message: "Leads Account and Admin created successfully",
      data: {
        account: {
          id: createdAccount._id.toString(),
          accountId: createdAccount.accountId,
          companyName: createdAccount.companyName,
          displayName: createdAccount.displayName,
          adminName: createdAccount.adminName,
          adminEmail: createdAccount.adminEmail,
          contactNumber: createdAccount.contactNumber,
          status: createdAccount.status,
          customDomain: createdAccount.customDomain,
          domainStatus: createdAccount.domainStatus,
          logoUrl: createdAccount.logoUrl,
          primaryColor: createdAccount.primaryColor,
          pageTitle: createdAccount.pageTitle,
          portalUrl: `/portal/login?tenant=${createdAccount.accountId}`,
          planId: createdAccount.planId,
          planSlug: createdAccount.planSlug,
          planType: createdAccount.planType,
          subscriptionStatus: createdAccount.subscriptionStatus,
          planLimits: createdAccount.planLimits,
          planFeatures: createdAccount.planFeatures,
          createdAt: createdAccount.createdAt,
        },
      },
    })
  } catch (error) {
    console.error("Error creating account:", error)

    // Full compensation rollback: clean up created user, account, and provisioned roles
    try {
      if (createdUser && createdUser._id) {
        await User.findByIdAndDelete(createdUser._id)
      }
      if (createdAccount && createdAccount._id) {
        await Account.findByIdAndDelete(createdAccount._id)
      }
      if (accountId) {
        await Role.deleteMany({ tenantId: accountId }).setOptions({ skipTenantFilter: true })
      }
    } catch (cleanupError) {
      console.error("Rollback cleanup error:", cleanupError)
    }

    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message)
      res.status(400).json({
        success: false,
        error: messages.join(", "),
      })
      return
    }

    if (error.code === 11000) {
      res.status(400).json({
        success: false,
        error: "An account with this ID or email already exists",
      })
      return
    }

    res.status(500).json({
      success: false,
      error: "Failed to create Leads Account. Changes were safely rolled back.",
    })
  }
}

// PUT /api/super-admin/accounts/:id - Edit account details & white-label settings
const updateAccount = async (req, res) => {
  try {
    const { id } = req.params
    const {
      companyName,
      displayName,
      adminName,
      contactNumber,
      customDomain,
      logoUrl,
      primaryColor,
      pageTitle,
      countryCode = "",
      adminPassword,
    } = req.body

    let account = null
    if (mongoose.Types.ObjectId.isValid(id)) {
      account = await Account.findById(id)
    }
    if (!account) {
      account = await Account.findOne({ accountId: id })
    }

    if (!account) {
      res.status(404).json({
        success: false,
        error: "Leads Account not found",
      })
      return
    }

    // Validations
    if (companyName !== undefined) {
      if (!companyName || typeof companyName !== "string" || !companyName.trim()) {
        res.status(400).json({ success: false, error: "Company name is required" })
        return
      }
      account.companyName = companyName.trim()
    }

    if (displayName !== undefined) {
      if (!displayName || typeof displayName !== "string" || !displayName.trim()) {
        res.status(400).json({ success: false, error: "Display name is required" })
        return
      }
      account.displayName = displayName.trim()
    }

    if (adminName !== undefined) {
      if (!adminName || typeof adminName !== "string" || !adminName.trim()) {
        res.status(400).json({ success: false, error: "Admin full name is required" })
        return
      }
      account.adminName = adminName.trim()
    }

    if (contactNumber !== undefined) {
      const trimmedContact = typeof contactNumber === "string" ? contactNumber.trim() : ""
      let savedContact = trimmedContact
      if (trimmedContact) {
        if (countryCode === "IN") {
          if (!isValidIndianMobile(trimmedContact)) {
            res.status(400).json({
              success: false,
              error: "Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9)",
            })
            return
          }
          savedContact = normalizeIndianMobile(trimmedContact)
        } else {
          const digitsOnly = trimmedContact.replace(/[\s\-+()]/g, "")
          if (!/^\d{7,15}$/.test(digitsOnly)) {
            res.status(400).json({
              success: false,
              error: "Please enter a valid phone number (7 to 15 digits)",
            })
            return
          }
        }
      }
      account.contactNumber = savedContact
    }

    if (customDomain !== undefined) {
      const cleanDomain = typeof customDomain === "string" ? sanitizeDomain(customDomain) : ""
      if (cleanDomain) {
        if (!isValidDomain(cleanDomain)) {
          res.status(400).json({
            success: false,
            error: "Invalid custom domain format. Example: crm.yourcompany.com",
          })
          return
        }
        const duplicateDomain = await Account.findOne({
          customDomain: cleanDomain,
          _id: { $ne: account._id },
        })
        if (duplicateDomain) {
          res.status(400).json({
            success: false,
            error: "This custom domain is already registered to another account",
            code: "DOMAIN_ALREADY_MAPPED",
          })
          return
        }
        const duplicateWorkspaceDomain = await DomainMapping.findOne({ domain: cleanDomain }).setOptions({ skipTenantFilter: true })
        if (duplicateWorkspaceDomain) {
          res.status(400).json({
            success: false,
            error: "This custom domain is already registered to a workspace",
            code: "DOMAIN_ALREADY_MAPPED",
          })
          return
        }
        if (account.customDomain !== cleanDomain || account.domainStatus !== "verified") {
          account.customDomain = cleanDomain
          account.domainStatus = await verifyCustomDomainDns(cleanDomain)
        }
      } else {
        account.customDomain = ""
        account.domainStatus = "unconfigured"
      }
    }

    if (logoUrl !== undefined) {
      account.logoUrl = typeof logoUrl === "string" ? logoUrl.trim() : ""
    }
    if (primaryColor !== undefined) {
      account.primaryColor =
        typeof primaryColor === "string" && primaryColor.trim() ? primaryColor.trim() : "#4f46e5"
    }
    if (pageTitle !== undefined) {
      account.pageTitle = typeof pageTitle === "string" ? pageTitle.trim() : ""
    }

    // Optional Admin Password Reset
    if (adminPassword !== undefined && adminPassword !== null && String(adminPassword).trim()) {
      const cleanPassword = String(adminPassword).trim()
      if (cleanPassword.length < 8) {
        res.status(400).json({
          success: false,
          error: "Admin password must be at least 8 characters long",
        })
        return
      }

      let adminUser = null
      if (account.adminUserId) {
        adminUser = await User.findById(account.adminUserId).select("+password")
      }
      if (!adminUser && account.adminEmail) {
        adminUser = await User.findOne({
          email: account.adminEmail.toLowerCase().trim(),
          tenantId: account.accountId,
        }).select("+password")
      }
      if (!adminUser && account.adminEmail) {
        adminUser = await User.findOne({
          email: account.adminEmail.toLowerCase().trim(),
        }).select("+password")
      }

      if (adminUser) {
        // Set raw password - userSchema.pre("save") will hash it once with bcrypt (no double-hashing)
        adminUser.password = cleanPassword
        adminUser.tokenVersion = (adminUser.tokenVersion || 1) + 1
        if (!adminUser.tenantId) {
          adminUser.tenantId = account.accountId
        }
        await adminUser.save()

        if (!account.adminUserId || account.adminUserId.toString() !== adminUser._id.toString()) {
          account.adminUserId = adminUser._id
        }

        await audit.log({
          tenantId: account.accountId,
          actor: req.user,
          action: audit.AUDIT_ACTIONS.ACCOUNT_UPDATED,
          entity: "account",
          entityId: account._id,
          summary: `Super Admin reset password for admin user ${adminUser.email} (${account.companyName})`,
          req,
        })
      } else {
        res.status(404).json({
          success: false,
          error: `Admin user (${account.adminEmail}) not found for this account`,
        })
        return
      }
    }

    await account.save()
    invalidateCustomDomainCache()

    // Sync Admin user details (name, contactNumber)
    if (account.adminUserId) {
      const userUpdates = {}
      if (adminName !== undefined) userUpdates.name = account.adminName
      if (contactNumber !== undefined) userUpdates.contactNumber = account.contactNumber
      if (Object.keys(userUpdates).length > 0) {
        await User.findByIdAndUpdate(account.adminUserId, userUpdates)
      }
    }

    res.status(200).json({
      success: true,
      message: "Account and white-label settings updated successfully",
      data: {
        id: account._id.toString(),
        accountId: account.accountId,
        companyName: account.companyName,
        displayName: account.displayName,
        adminName: account.adminName,
        adminEmail: account.adminEmail,
        contactNumber: account.contactNumber,
        status: account.status,
        customDomain: account.customDomain,
        domainStatus: account.domainStatus,
        logoUrl: account.logoUrl,
        primaryColor: account.primaryColor,
        pageTitle: account.pageTitle,
        portalUrl: `/portal/login?tenant=${account.accountId}`,
        updatedAt: account.updatedAt,
      },
    })
  } catch (error) {
    console.error("Error updating account:", error)

    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message)
      res.status(400).json({
        success: false,
        error: messages.join(", "),
      })
      return
    }

    if (error.code === 11000) {
      res.status(400).json({
        success: false,
        error: "An account with this ID or domain already exists",
      })
      return
    }

    res.status(500).json({
      success: false,
      error: "Failed to update account details",
    })
  }
}

// PATCH /api/super-admin/accounts/:id/status - Toggle activate/suspend status
const updateAccountStatus = async (req, res) => {
  try {
    const { id } = req.params
    const { status } = req.body

    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        error: "Invalid account ID format",
      })
      return
    }

    if (status !== "active" && status !== "suspended") {
      res.status(400).json({
        success: false,
        error: "Invalid status. Allowed values are 'active' or 'suspended'.",
      })
      return
    }

    const account = await Account.findById(id)
    if (!account) {
      res.status(404).json({
        success: false,
        error: "Leads Account not found",
      })
      return
    }

    account.status = status
    await account.save()
    invalidateCustomDomainCache()

    // Sync status with associated Admin user
    if (account.adminUserId) {
      await User.findByIdAndUpdate(account.adminUserId, { status })
    }

    res.status(200).json({
      success: true,
      message: `Account status updated to ${status} successfully`,
      data: {
        id: account._id.toString(),
        accountId: account.accountId,
        companyName: account.companyName,
        status: account.status,
      },
    })
  } catch (error) {
    console.error("Error updating account status:", error)
    res.status(500).json({
      success: false,
      error: "Failed to update account status",
    })
  }
}

const switchTenantContext = async (req, res) => {
  try {
    const { tenantId } = req.body
    const isProduction = process.env.NODE_ENV === "production"
    if (!tenantId) {
      res.clearCookie("active_tenant_id", {
        path: "/",
        sameSite: isProduction ? "none" : "lax",
        secure: isProduction,
      })
      return res.status(200).json({
        success: true,
        data: null,
        message: "Active tenant context cleared.",
      })
    }

    const cleanId = String(tenantId).trim()
    const account = await Account.findOne({ accountId: cleanId }).lean()
    if (!account) {
      return res.status(404).json({
        success: false,
        error: `Tenant account '${cleanId}' does not exist or is invalid.`,
      })
    }

    if (account.status === "suspended") {
      return res.status(403).json({
        success: false,
        error: `Account '${account.companyName}' (${account.accountId}) is suspended.`,
      })
    }

    res.cookie("active_tenant_id", account.accountId, {
      httpOnly: false,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge: 24 * 60 * 60 * 1000,
      path: "/",
    })

    return res.status(200).json({
      success: true,
      data: {
        tenantId: account.accountId,
        account: {
          id: account._id.toString(),
          accountId: account.accountId,
          companyName: account.companyName,
          displayName: account.displayName,
          status: account.status,
        },
      },
      message: `Switched active tenant context to ${account.companyName} (${account.accountId})`,
    })
  } catch (error) {
    console.error("switchTenantContext error:", error)
    return res.status(500).json({
      success: false,
      error: "Failed to switch tenant context",
    })
  }
}


// DELETE /api/super-admin/accounts/:id - Permanently delete tenant account and all associated data
const deleteAccount = async (req, res) => {
  try {
    const { id } = req.params
    if (!id || typeof id !== "string") {
      return res.status(400).json({
        success: false,
        error: "Account ID is required",
      })
    }

    const cleanId = id.trim()
    let account = null
    if (mongoose.Types.ObjectId.isValid(cleanId)) {
      account = await Account.findById(cleanId)
    }
    if (!account) {
      account = await Account.findOne({ accountId: cleanId })
    }

    if (!account) {
      return res.status(404).json({
        success: false,
        error: "Leads Account not found or already deleted",
      })
    }

    // Never allow deleting system reserved or protected account
    if (account.accountId === "__system__" || account.accountId === "system") {
      return res.status(403).json({
        success: false,
        error: "Cannot delete protected system account",
      })
    }

    // Optional confirmation Account ID check if sent in request body
    const { confirmAccountId } = req.body || {}
    if (confirmAccountId && confirmAccountId.trim() !== account.accountId) {
      return res.status(400).json({
        success: false,
        error: `Confirmation mismatch. You typed '${confirmAccountId}', but '${account.accountId}' was expected.`,
      })
    }

    const tenantId = account.accountId

    // Query any MediaFile records before transactional deletion to permit ImageKit cleanup
    const MediaFile = require("../models/MediaFile")
    let mediaFiles = []
    try {
      mediaFiles = await MediaFile.find({ tenantId }).setOptions({ skipTenantFilter: true }).lean()
    } catch (_e) {}

    // Models to cascade delete (supporting both default and named exports)
    const Lead = require("../models/Lead")
    const Activity = require("../models/Activity").Activity || require("../models/Activity")
    const Call = require("../models/Call")
    const FollowUp = require("../models/FollowUp")
    const Team = require("../models/Team")
    const Role = require("../models/Role")
    const AssignmentRule = require("../models/AssignmentRule")
    const DnrRule = require("../models/DnrRule")
    const CustomField = require("../models/CustomField").CustomField || require("../models/CustomField")
    const Device = require("../models/Device")
    const MobileSyncTombstone = require("../models/MobileSyncTombstone")
    const Integration = require("../models/Integration").Integration || require("../models/Integration")
    const IntegrationEvent = require("../models/IntegrationEvent").IntegrationEvent || require("../models/IntegrationEvent")
    const LeadSource = require("../models/LeadSource").LeadSource || require("../models/LeadSource")
    const LeadFeedConfig = require("../models/LeadFeedConfig")
    const IdempotencyReservation = require("../models/IdempotencyReservation").IdempotencyReservation || require("../models/IdempotencyReservation")
    const LeadConcurrencyLock = require("../models/LeadConcurrencyLock").LeadConcurrencyLock || require("../models/LeadConcurrencyLock")
    const Job = require("../models/Job")
    const DeadLetterJob = require("../models/DeadLetterJob")
    const AuditLog = require("../models/AuditLog")
    const BusinessProduct = require("../models/BusinessProduct")
    const TenantBusinessProfile = require("../models/TenantBusinessProfile").TenantBusinessProfile || require("../models/TenantBusinessProfile")
    const AIAgentScorecard = require("../models/AIAgentScorecard")
    const AICallAnalysis = require("../models/AICallAnalysis")
    const AICoachingReview = require("../models/AICoachingReview")
    const AIKeywordTopic = require("../models/AIKeywordTopic")
    const AIKnowledgeSource = require("../models/AIKnowledgeSource").AIKnowledgeSource || require("../models/AIKnowledgeSource")
    const AILeadPriority = require("../models/AILeadPriority")
    const AIManagerRecommendation = require("../models/AIManagerRecommendation")
    const AITranscript = require("../models/AITranscript")
    const AIUsageLedger = require("../models/AIUsageLedger").AIUsageLedger || require("../models/AIUsageLedger")

    const session = await mongoose.startSession()
    let deletionSummary = {}

    try {
      session.startTransaction()

      // Cascade delete across all tenant-isolated collections sequentially on session
      const modelsToDelete = [
        { name: "leads", model: Lead, filter: { tenantId } },
        { name: "activities", model: Activity, filter: { tenantId } },
        { name: "calls", model: Call, filter: { tenantId } },
        { name: "followUps", model: FollowUp, filter: { tenantId } },
        { name: "teams", model: Team, filter: { tenantId } },
        { name: "roles", model: Role, filter: { tenantId } },
        { name: "assignmentRules", model: AssignmentRule, filter: { tenantId } },
        { name: "dnrRules", model: DnrRule, filter: { tenantId } },
        { name: "customFields", model: CustomField, filter: { tenantId } },
        { name: "devices", model: Device, filter: { tenantId } },
        { name: "tombstones", model: MobileSyncTombstone, filter: { tenantId } },
        { name: "integrations", model: Integration, filter: { tenantId } },
        { name: "integrationEvents", model: IntegrationEvent, filter: { tenantId } },
        { name: "leadSources", model: LeadSource, filter: { tenantId } },
        { name: "leadFeedConfigs", model: LeadFeedConfig, filter: { $or: [{ tenantId }, { accountId: tenantId }] } },
        { name: "idempotency", model: IdempotencyReservation, filter: { tenantId } },
        { name: "locks", model: LeadConcurrencyLock, filter: { tenantId } },
        { name: "jobs", model: Job, filter: { tenantId } },
        { name: "deadJobs", model: DeadLetterJob, filter: { tenantId } },
        { name: "auditLogs", model: AuditLog, filter: { tenantId }, options: { allowTenantPurge: true } },
        { name: "products", model: BusinessProduct, filter: { tenantId } },
        { name: "profiles", model: TenantBusinessProfile, filter: { tenantId } },
        { name: "aiScorecards", model: AIAgentScorecard, filter: { tenantId } },
        { name: "aiAnalyses", model: AICallAnalysis, filter: { tenantId } },
        { name: "aiCoaching", model: AICoachingReview, filter: { tenantId } },
        { name: "aiTopics", model: AIKeywordTopic, filter: { tenantId } },
        { name: "aiKnowledge", model: AIKnowledgeSource, filter: { tenantId } },
        { name: "aiPriorities", model: AILeadPriority, filter: { tenantId } },
        { name: "aiRecs", model: AIManagerRecommendation, filter: { tenantId } },
        { name: "aiTranscripts", model: AITranscript, filter: { tenantId } },
        { name: "aiUsage", model: AIUsageLedger, filter: { tenantId } },
        { name: "mediaFiles", model: MediaFile, filter: { tenantId } },
      ]

      for (const item of modelsToDelete) {
        const delRes = await item.model.deleteMany(item.filter)
          .setOptions({ skipTenantFilter: true, ...(item.options || {}) })
          .session(session)
        deletionSummary[item.name] = delRes.deletedCount || 0
      }

      // Delete tenant users & tenant admin, strictly excluding any super_admin user
      const usersDel = await User.deleteMany({
        $or: [{ tenantId }, { _id: account.adminUserId }],
        role: { $ne: "super_admin" },
      }).setOptions({ skipTenantFilter: true }).session(session)
      deletionSummary.users = usersDel.deletedCount || 0

      // Finally delete the Account document
      const accountDel = await Account.deleteOne({ _id: account._id }).session(session)
      deletionSummary.accountDeleted = accountDel.deletedCount === 1

      await session.commitTransaction()
    } catch (txError) {
      await session.abortTransaction()
      console.error(`[DeleteAccount Transaction Error for ${tenantId}]:`, txError)
      return res.status(500).json({
        success: false,
        error: `Failed to delete tenant account transactionally: ${txError.message}`,
      })
    } finally {
      session.endSession()
    }

    // Post-transaction external file cleanup (safe best-effort after atomic DB deletion)
    // 1. GridFS recordings
    try {
      if (mongoose.connection && mongoose.connection.db) {
        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "recordings" })
        const gridFiles = await bucket.find({ "metadata.tenantId": tenantId }).toArray()
        for (const gf of gridFiles) {
          await bucket.delete(gf._id).catch(() => {})
        }
      }
    } catch (gErr) {
      console.warn(`[GridFS cleanup warning for ${tenantId}]:`, gErr.message)
    }

    // 2. Local uploads folder
    try {
      const safeTenantId = tenantId.replace(/[^a-zA-Z0-9_-]/g, "")
      const tenantDir = path.join(__dirname, "..", "uploads", "recordings", safeTenantId)
      if (fs.existsSync(tenantDir)) {
        fs.rmSync(tenantDir, { recursive: true, force: true })
      }
    } catch (fErr) {
      console.warn(`[Disk cleanup warning for ${tenantId}]:`, fErr.message)
    }

    // 3. ImageKit cloud files
    if (mediaFiles && mediaFiles.length > 0) {
      try {
        const { deleteFile } = require("../services/mediaStorage.service")
        for (const mf of mediaFiles) {
          if (mf.provider === "imagekit" && mf.fileId) {
            await deleteFile(mf.fileId, tenantId).catch(() => {})
          }
        }
      } catch (mErr) {
        console.warn(`[ImageKit cleanup warning for ${tenantId}]:`, mErr.message)
      }
    }

    // 4. Clear active tenant cookie if it was set to this deleted tenant
    const isProduction = process.env.NODE_ENV === "production"
    if (req.cookies && req.cookies.active_tenant_id === tenantId) {
      res.clearCookie("active_tenant_id", {
        path: "/",
        sameSite: isProduction ? "none" : "lax",
        secure: isProduction,
      })
    }

    return res.status(200).json({
      success: true,
      message: `Account '${account.companyName}' (${account.accountId}) and all associated records have been permanently deleted.`,
      data: {
        accountId: account.accountId,
        companyName: account.companyName,
        summary: deletionSummary,
      },
    })
  } catch (error) {
    console.error("Error deleting account:", error)
    return res.status(500).json({
      success: false,
      error: "Failed to delete account",
    })
  }
}

// POST /api/super-admin/accounts/:id/verify-domain
// On-demand DNS re-verification endpoint
const verifyAccountDomain = async (req, res) => {
  try {
    const { id } = req.params
    if (!id || typeof id !== "string") {
      return res.status(400).json({
        success: false,
        error: "Valid account ID is required",
      })
    }

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { _id: id }
      : { accountId: id }

    const account = await Account.findOne(query)
    if (!account) {
      return res.status(404).json({
        success: false,
        error: "Account not found",
      })
    }

    if (!account.customDomain) {
      account.domainStatus = "unconfigured"
      await account.save()
      return res.status(400).json({
        success: false,
        error: "Account does not have a custom domain configured",
        data: {
          accountId: account.accountId,
          customDomain: "",
          domainStatus: "unconfigured",
        },
      })
    }

    const verifiedStatus = await verifyCustomDomainDns(account.customDomain)
    account.domainStatus = verifiedStatus
    await account.save()
    invalidateCustomDomainCache()

    return res.status(200).json({
      success: true,
      message:
        verifiedStatus === "verified"
          ? "Domain DNS verified successfully"
          : "Domain DNS verification pending (CNAME/A record not detected yet)",
      data: {
        id: account._id.toString(),
        accountId: account.accountId,
        customDomain: account.customDomain,
        domainStatus: account.domainStatus,
      },
    })
  } catch (error) {
    console.error("verifyAccountDomain error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to verify domain DNS",
    })
  }
}

/**
 * PATCH /api/super-admin/accounts/:tenantId/trial-status
 * Super Admin controls to activate a trial account or extend its trial period.
 */
const updateAccountTrialStatus = async (req, res) => {
  try {
    const cleanTenantId = String(req.params.tenantId || "").trim()
    if (!cleanTenantId) {
      return res.status(400).json({
        success: false,
        error: "Tenant identifier is required",
      })
    }

    const query = mongoose.Types.ObjectId.isValid(cleanTenantId)
      ? { $or: [{ accountId: cleanTenantId }, { _id: cleanTenantId }] }
      : { accountId: cleanTenantId }

    const account = await Account.findOne(query)
    if (!account) {
      return res.status(404).json({
        success: false,
        error: `Leads Account '${cleanTenantId}' not found`,
      })
    }

    const { action, extendDays = 15, notes } = req.body || {}
    if (!["activate", "extend_trial"].includes(action)) {
      return res.status(400).json({
        success: false,
        error: "Invalid action. Expected 'activate' or 'extend_trial'.",
      })
    }

    const now = new Date()
    const DAY_MS = 24 * 60 * 60 * 1000
    let appliedExtendDays = null

    if (action === "activate") {
      const wasActiveBefore = account.planType === "active"
      const customPlan = await SubscriptionPlan.findOne({ slug: "custom" }).lean().catch(() => null)
      account.planType = "active"
      account.subscriptionStatus = "active"
      account.status = "active"
      if (account.planSlug === "trial" || !account.planSlug) {
        account.planSlug = customPlan?.slug || "custom"
      }
      if (!account.planId && customPlan?._id) {
        account.planId = customPlan._id
      }
      account.planLimits = {
        maxUsers: req.body.maxUsers !== undefined ? Math.max(0, Number(req.body.maxUsers) || 0) : 0,
        maxAdmins:
          req.body.maxAdmins !== undefined
            ? normalizeNullableSeatLimit(req.body.maxAdmins)
            : wasActiveBefore && account.planLimits?.maxAdmins !== undefined && account.planSlug !== "custom"
              ? normalizeNullableSeatLimit(account.planLimits.maxAdmins)
              : null,
        maxStaff:
          req.body.maxStaff !== undefined
            ? normalizeNullableSeatLimit(req.body.maxStaff)
            : wasActiveBefore && account.planLimits?.maxStaff !== undefined && account.planSlug !== "custom"
              ? normalizeNullableSeatLimit(account.planLimits.maxStaff)
              : null,
      }
      account.planFeatures = {
        callRecording: req.body.callRecording !== undefined ? Boolean(req.body.callRecording) : true,
        aiCallSummary: req.body.aiCallSummary !== undefined ? Boolean(req.body.aiCallSummary) : true,
        subProjects: req.body.subProjects !== undefined ? Boolean(req.body.subProjects) : true,
        inventoryManagement:
          req.body.inventoryManagement !== undefined ? Boolean(req.body.inventoryManagement) : true,
        smtpIntegration:
          req.body.smtpIntegration !== undefined ? Boolean(req.body.smtpIntegration) : true,
        rolesEditable: req.body.rolesEditable !== undefined ? Boolean(req.body.rolesEditable) : true,
        supportTickets: req.body.supportTickets !== undefined ? Boolean(req.body.supportTickets) : true,
      }
      account.planFeatureOverrides = {}
      account.markModified("planFeatureOverrides")
      account.activatedAt = now
      if (req.user?.id && mongoose.Types.ObjectId.isValid(req.user.id)) {
        account.activatedBy = req.user.id
      }
    } else {
      const parsedDays = Number(extendDays)
      if (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 365) {
        return res.status(400).json({
          success: false,
          error: "extendDays must be a valid number between 1 and 365.",
        })
      }
      appliedExtendDays = Math.round(parsedDays)
      const currentEndsAt = account.trialEndsAt ? new Date(account.trialEndsAt) : null
      const baseDate =
        currentEndsAt && !Number.isNaN(currentEndsAt.getTime()) && currentEndsAt.getTime() > now.getTime()
          ? currentEndsAt
          : now

      account.planId = null
      account.planSlug = "trial"
      account.planType = "trial"
      account.subscriptionStatus = "trialing"
      account.status = "active"
      if (!account.trialStartsAt) {
        account.trialStartsAt = now
      }
      account.trialEndsAt = new Date(baseDate.getTime() + appliedExtendDays * DAY_MS)
      account.planLimits = {
        maxUsers: 1,
        maxAdmins: 1,
        maxStaff: 0,
      }
      account.planFeatures = {
        callRecording: false,
        aiCallSummary: false,
        subProjects: false,
        inventoryManagement: false,
        smtpIntegration: false,
        rolesEditable: false,
        supportTickets: true,
      }
      account.planFeatureOverrides = {}
      account.markModified("planFeatureOverrides")
    }

    if (typeof notes === "string") {
      account.trialNotes = notes.trim()
    }

    await account.save()
    invalidateCustomDomainCache()

    if (action === "activate" && account.adminUserId) {
      await User.findByIdAndUpdate(account.adminUserId, { status: "active", isActive: true }).catch(() => {})
    }

    const [planDoc, seatUsage] = await Promise.all([
      resolveSubscriptionPlanForAccount(account),
      getTenantSeatUsage(account.accountId),
    ])
    const accountEntitlements = evaluateAccountEntitlements(account, planDoc, now, seatUsage)

    await audit
      .log({
        tenantId: account.accountId,
        actor: req.user,
        action: action === "activate" ? audit.AUDIT_ACTIONS.TRIAL_ACTIVATE : audit.AUDIT_ACTIONS.TRIAL_EXTEND,
        entity: "account",
        entityId: account._id,
        summary:
          action === "activate"
            ? `Super Admin activated subscription for ${account.companyName} (${account.accountId})`
            : `Super Admin extended trial by ${appliedExtendDays} days for ${account.companyName} (${account.accountId})`,
        details: {
          action,
          extendDays: appliedExtendDays,
          planType: account.planType,
          subscriptionStatus: account.subscriptionStatus,
          trialEndsAt: account.trialEndsAt,
          planLimits: account.planLimits,
          planFeatures: account.planFeatures,
          notes: account.trialNotes,
        },
        req,
      })
      .catch(() => {})

    return res.status(200).json({
      success: true,
      message:
        action === "activate"
          ? `Account '${account.companyName}' activated successfully`
          : `Trial extended by ${appliedExtendDays} days for '${account.companyName}'`,
      data: {
        account: {
          id: account._id.toString(),
          accountId: account.accountId,
          companyName: account.companyName,
          displayName: account.displayName,
          status: account.status,
          planId: account.planId,
          planSlug: account.planSlug,
          planType: account.planType,
          subscriptionStatus: account.subscriptionStatus,
          trialStartsAt: account.trialStartsAt,
          trialEndsAt: account.trialEndsAt,
          planLimits: account.planLimits,
          planFeatures: account.planFeatures,
          activatedAt: account.activatedAt,
          activatedBy: account.activatedBy,
          trialNotes: account.trialNotes,
        },
        accountEntitlements,
      },
    })
  } catch (error) {
    console.error("updateAccountTrialStatus error:", error)
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to update account trial status",
    })
  }
}

module.exports = {
  getAccounts,
  getAccountStats,
  getAccountById,
  createAccount,
  updateAccount,
  updateAccountStatus,
  updateAccountTrialStatus,
  switchTenantContext,
  deleteAccount,
  verifyAccountDomain,
  verifyCustomDomainDns,
}
