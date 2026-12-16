const crypto = require("crypto")
const jwt = require("jsonwebtoken")
const User = require("../models/User")
const Account = require("../models/Account")
const Workspace = require("../models/Workspace")
const WorkspaceMembership = require("../models/WorkspaceMembership")
const { ensureTenantRoles, Role } = require("../models/Role")
const { getJwtSecret } = require("../middleware/authMiddleware")
const { getAccountByCustomDomainCached, isPlatformDomain, sanitizeHostname } = require("../utils/customDomainCache")
const audit = require("../services/auditService")
const {
  TRIAL_DURATION_DAYS,
  evaluateAccountEntitlements,
  resolveSubscriptionPlanForAccount,
  getTenantSeatUsage,
} = require("../services/trialEntitlementService")

const JWT_EXPIRES_IN = "24h"
const TRIAL_HANDOFF_TTL_MS = 60 * 1000
const trialHandoffStore = new Map()
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/

function pruneExpiredTrialHandoffs(now = Date.now()) {
  for (const [code, entry] of trialHandoffStore.entries()) {
    if (!entry || entry.expiresAt <= now) {
      trialHandoffStore.delete(code)
    }
  }
}

function issueTrialHandoffCode({ userId, tenantId }) {
  const now = Date.now()
  pruneExpiredTrialHandoffs(now)
  const code = crypto.randomBytes(32).toString("hex")
  trialHandoffStore.set(code, {
    userId: String(userId),
    tenantId: String(tenantId),
    expiresAt: now + TRIAL_HANDOFF_TTL_MS,
  })
  return code
}

async function createAuthSessionPayload({ res, user, account, targetWorkspace = null }) {
  const [planDoc, seatUsage] = account
    ? await Promise.all([
        resolveSubscriptionPlanForAccount(account),
        account.accountId ? getTenantSeatUsage(account.accountId) : Promise.resolve(null),
      ])
    : [null, null]
  const accountEntitlements = evaluateAccountEntitlements(account, planDoc, new Date(), seatUsage)
  const accountData = formatAccountData(account, accountEntitlements)

  const token = jwt.sign(
    {
      id: user._id.toString(),
      email: user.email,
      role: user.role,
      tenantId: user.tenantId,
      tokenVersion: user.tokenVersion || 1,
    },
    getJwtSecret(),
    { expiresIn: JWT_EXPIRES_IN },
  )

  setSessionAuthCookies(res, token, user.role)

  const { resolveUserPermissions } = require("../middleware/authMiddleware")
  const { permissions: userPermissions, roleName: resolvedRoleName } =
    await resolveUserPermissions(user)

  const authUser = {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    roleTitle: resolvedRoleName,
    tenantId: user.tenantId,
    status: user.status,
    isActive: user.isActive !== false && user.status !== "suspended",
    phone: user.phone || user.contactNumber || "",
    teamId: user.teamId || null,
    managerId: user.managerId || null,
    maxOpenLeads: user.maxOpenLeads ?? 50,
    lastLoginAt: user.lastLoginAt,
    permissions: userPermissions,
    account: accountData,
    targetWorkspace,
  }

  return { token, authUser, accountEntitlements, resolvedRoleName }
}

function normalizeTrialPhone(rawPhone) {
  if (!rawPhone || typeof rawPhone !== "string") {
    return { rawClean: "", digits: "", canonicalDigits: "" }
  }
  const rawClean = rawPhone.trim()
  const digits = rawClean.replace(/\D/g, "")
  let canonicalDigits = digits
  if (canonicalDigits.startsWith("91") && canonicalDigits.length === 12) {
    canonicalDigits = canonicalDigits.slice(2)
  } else if (canonicalDigits.startsWith("0") && canonicalDigits.length > 10) {
    canonicalDigits = canonicalDigits.replace(/^0+/, "")
  }
  return { rawClean, digits, canonicalDigits }
}

function escapeRegexLiteral(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

async function generateUniqueTrialAccountId() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const randomHex = crypto.randomBytes(4).toString("hex").toUpperCase()
    const candidateId = `ACC-${randomHex}`
    const existing = await Account.findOne({ accountId: candidateId }).lean()
    if (!existing) return candidateId
  }
  return `ACC-${crypto.randomBytes(8).toString("hex").toUpperCase()}`
}

async function generateUniqueTrialSlug(companyName) {
  let base = String(companyName || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!base) base = "trial-org"
  let candidate = base
  let counter = 1
  while (await Account.findOne({ slug: candidate }).lean()) {
    counter++
    candidate = `${base}-${counter}`
  }
  return candidate
}

function formatAccountData(account, accountEntitlements) {
  if (!account) return null
  return {
    id: account._id.toString(),
    accountId: account.accountId,
    companyName: account.companyName,
    displayName: account.displayName,
    status: account.status,
    customDomain: account.customDomain || "",
    logoUrl: account.logoUrl || "",
    primaryColor: account.primaryColor || "#4f46e5",
    pageTitle: account.pageTitle || account.displayName || account.companyName,
    planId: accountEntitlements?.planId || account.planId || null,
    planSlug: accountEntitlements?.planSlug || account.planSlug || null,
    planType: accountEntitlements?.planType || account.planType || "active",
    subscriptionStatus: accountEntitlements?.subscriptionStatus || account.subscriptionStatus || "active",
    trialEndsAt: accountEntitlements?.trialEndsAt || account.trialEndsAt || null,
    entitlements: accountEntitlements || null,
  }
}

function setSessionAuthCookies(res, token, role) {
  const isProduction = process.env.NODE_ENV === "production"
  const cookieOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    maxAge: 24 * 60 * 60 * 1000,
    path: "/",
  }
  const clearOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: "/",
  }

  if (role === "super_admin") {
    res.cookie("superadmin_token", token, cookieOptions)
    res.clearCookie("client_token", clearOptions)
  } else {
    res.cookie("client_token", token, cookieOptions)
    res.clearCookie("superadmin_token", clearOptions)
  }

  res.clearCookie("active_tenant_id", {
    path: "/",
    sameSite: isProduction ? "none" : "lax",
    secure: isProduction,
  })
}

const getSuperAdminConfig = () => {
  const rawEmail = process.env.SUPER_ADMIN_EMAIL || process.env.SUPERADMIN_EMAIL || ""
  const rawPassword = process.env.SUPER_ADMIN_PASSWORD || process.env.SUPERADMIN_PASSWORD || ""
  const rawName = process.env.SUPER_ADMIN_NAME || process.env.SUPERADMIN_NAME || ""

  return {
    configuredEmail: typeof rawEmail === "string" ? rawEmail.toLowerCase().trim() : "",
    configuredPassword: typeof rawPassword === "string" ? rawPassword.trim() : "",
    configuredName: typeof rawName === "string" ? rawName.trim() : "",
  }
}

const login = async (req, res) => {
  try {
    const rawIdentifier = (req.body.email || req.body.identifier || req.body.username || "").toString()
    const password = req.body.password !== undefined && req.body.password !== null ? String(req.body.password) : ""
    const isSuperAdminPortal = req.body.portal === "super_admin" || req.body.isSuperAdminLogin === true

    // Input validation
    if (!rawIdentifier || !password) {
      return res.status(400).json({
        success: false,
        error: "Email and password are required",
      })
    }

    const invalidCredentialsResponse = (code = "INVALID_CREDENTIALS", customMsg = null) => {
      res.status(401).json({
        success: false,
        error: customMsg || "Invalid email or password",
        code,
      })
    }

    const normalizedIdentifier = rawIdentifier.toLowerCase().trim()
    const targetTenantId =
      (req.body && (req.body.tenantId || req.body.accountId)) ||
      req.headers["x-tenant-id"] ||
      ""

    let cleanTenantId = typeof targetTenantId === "string" ? targetTenantId.trim() : ""
    if (cleanTenantId && require("mongoose").Types.ObjectId.isValid(cleanTenantId)) {
      const acct = await Account.findById(cleanTenantId).select("accountId").lean()
      if (acct && acct.accountId) {
        cleanTenantId = acct.accountId
      }
    }

    const { configuredEmail, configuredPassword, configuredName } = getSuperAdminConfig()
    const isSuperAdminIdentifier = Boolean(configuredEmail && normalizedIdentifier === configuredEmail)

    let user = null

    // 1. If target tenant is supplied (e.g. from portal URL or custom domain), enforce tenant-scoped user lookup
    if (cleanTenantId) {
      user = await User.findOne({
        email: normalizedIdentifier,
        tenantId: cleanTenantId,
      }).select("+password")

      // Fail closed on explicit tenant mismatch unless authenticating on Super Admin portal
      if (!user && !isSuperAdminIdentifier) {
        const otherTenantUser = await User.findOne({ email: normalizedIdentifier }).select("_id role tenantId").lean()
        if (otherTenantUser && otherTenantUser.role !== "super_admin") {
          return res.status(403).json({
            success: false,
            error: "Access denied: This account does not belong to the specified organization or portal.",
            code: "CROSS_TENANT_LOGIN_MISMATCH",
          })
        }
        if (otherTenantUser && otherTenantUser.role === "super_admin") {
          return res.status(403).json({
            success: false,
            error: "Access denied: Super Admin credentials cannot be used for tenant portal login.",
            code: "SUPER_ADMIN_PORTAL_MISMATCH",
          })
        }
      }
    }

    // 2. Global lookup by email only when no explicit tenant was constrained (or for super admin check)
    if (!user && (!cleanTenantId || isSuperAdminIdentifier)) {
      user = await User.findOne({ email: normalizedIdentifier }).select("+password")
    }

    // If identifier matches configured Super Admin email or user in DB has role super_admin
    const isSuperAdminUser = isSuperAdminIdentifier || (user && user.role === "super_admin")

    if (isSuperAdminPortal || isSuperAdminUser) {
      // Super Admin Authentication Path
      // Missing environment credentials must fail closed
      if (!configuredEmail || !configuredPassword) {
        console.error("❌ Super Admin login failed: SUPER_ADMIN_EMAIL or SUPER_ADMIN_PASSWORD not configured in environment.")
        return res.status(500).json({
          success: false,
          error: "Super Admin authentication is not configured on the server. Please contact system administrator.",
        })
      }

      // When authenticating as the environment-configured Super Admin, enforce environment configuration
      if (isSuperAdminIdentifier || (!user && isSuperAdminPortal)) {
        if (normalizedIdentifier !== configuredEmail) {
          return invalidCredentialsResponse()
        }

        // Constant-time timing-safe password comparison against environment password
        const isPasswordMatch = crypto.timingSafeEqual(
          Buffer.from(crypto.createHash("sha256").update(password).digest("hex")),
          Buffer.from(crypto.createHash("sha256").update(configuredPassword).digest("hex")),
        )
        if (!isPasswordMatch) {
          return invalidCredentialsResponse()
        }

        // Retrieve or sync Super Admin account in MongoDB
        if (!user) {
          user = await User.findOne({ role: "super_admin" }).select("+password")
        }
        if (!user) {
          user = new User({
            name: configuredName || "Super Admin",
            email: configuredEmail,
            password: configuredPassword,
            role: "super_admin",
            status: "active",
            tenantId: null,
          })
          await user.save()
        } else {
          let needsSave = false
          if (user.email !== configuredEmail) {
            user.email = configuredEmail
            needsSave = true
          }
          if (user.role !== "super_admin") {
            user.role = "super_admin"
            needsSave = true
          }
          if (user.status !== "active" || user.isActive === false) {
            user.status = "active"
            user.isActive = true
            needsSave = true
          }
          const hashMatches = await user.comparePassword(configuredPassword)
          if (!hashMatches) {
            user.password = configuredPassword
            needsSave = true
          }
          if (needsSave) {
            await user.save()
          }
        }
      } else if (user && user.role === "super_admin") {
        // Super Admin in database (e.g. from tests or prior migration)
        const isMatch = await user.comparePassword(password)
        if (!isMatch) {
          return invalidCredentialsResponse()
        }
        if (user.status === "suspended" || user.isActive === false) {
          return res.status(403).json({
            success: false,
            error: "Your account is deactivated. Please contact support.",
            code: "ACCOUNT_DEACTIVATED",
          })
        }
      } else {
        // Non-super-admin user attempting to login through Super Admin portal
        return res.status(403).json({
          success: false,
          error: "Access denied: Non-Super Admin accounts cannot log in through the Super Admin portal.",
        })
      }

      // Disallow Super Admin credentials from authenticating into a tenant-specific portal or white-label domain
      if (cleanTenantId && !isSuperAdminPortal) {
        return res.status(403).json({
          success: false,
          error: "Access denied: Super Admin credentials cannot be used for tenant portal login.",
        })
      }

      const rawSuperDomain =
        (req.body && req.body.domain) ||
        req.headers["x-tenant-domain"] ||
        req.headers["x-forwarded-host"] ||
        req.headers.origin ||
        ""
      const cleanSuperDomain = sanitizeHostname(rawSuperDomain)
      if (cleanSuperDomain && !isPlatformDomain(cleanSuperDomain) && cleanSuperDomain !== "crm.leads365.in") {
        const domainAccount = await getAccountByCustomDomainCached(cleanSuperDomain)
        if (domainAccount) {
          console.warn(`[Auth:SuperAdmin] Rejected login on dedicated white-label domain: ${cleanSuperDomain}`)
          return res.status(403).json({
            success: false,
            error: "Access denied: Platform Super Admin accounts must sign in via the Super Admin portal.",
            code: "SUPER_ADMIN_DOMAIN_MISMATCH",
          })
        }
      }
    } else {
      // Tenant / Client User Authentication Path
      if (!user) {
        console.warn(`[Auth:TenantLogin] User not found for identifier: ${normalizedIdentifier}`)
        return res.status(401).json({
          success: false,
          error: "No account found with this email address. Please check your email or contact support.",
          code: "USER_NOT_FOUND",
        })
      }

      // Tenant users must never be super_admin
      if (user.role === "super_admin") {
        return res.status(403).json({
          success: false,
          error: "Access denied: Platform Super Admin accounts must sign in via the Super Admin portal.",
          code: "SUPER_ADMIN_PORTAL_MISMATCH",
        })
      }

      // Ensure tenant admin has synchronized tenantId from Account if previously unset
      if (!user.tenantId && user._id) {
        const userAccount = await Account.findOne({ adminUserId: user._id }).select("accountId").lean()
        if (userAccount && userAccount.accountId) {
          user.tenantId = userAccount.accountId
          await User.findByIdAndUpdate(user._id, { tenantId: userAccount.accountId })
        }
      }

      // Check if user is suspended or deactivated
      if (user.status === "suspended" || user.isActive === false) {
        return res.status(403).json({
          success: false,
          error:
            user.status === "suspended"
              ? "Your account is currently suspended. Please contact support."
              : "Your account is deactivated. Please contact your administrator.",
          code: user.status === "suspended" ? "ACCOUNT_SUSPENDED" : "ACCOUNT_DEACTIVATED",
        })
      }

      // Strict Domain-to-Tenant Lock for White-Label Domains
      const rawDomain =
        (req.body && req.body.domain) ||
        req.headers["x-tenant-domain"] ||
        req.headers["x-forwarded-host"] ||
        req.headers.origin ||
        ""

      const cleanReqDomain = sanitizeHostname(rawDomain)

      if (cleanReqDomain && !isPlatformDomain(cleanReqDomain) && cleanReqDomain !== "crm.leads365.in") {
        const domainAccount = await getAccountByCustomDomainCached(cleanReqDomain)

        if (domainAccount) {
          // Enforce: User MUST belong to this domain's tenant
          // Super admins or users from different tenants are strictly rejected on dedicated white-label domains
          if (user.role === "super_admin") {
            console.warn(`[Auth:TenantLogin] Super Admin attempted login on dedicated white-label domain: ${cleanReqDomain}`)
            return res.status(403).json({
              success: false,
              error: "Access denied: Platform Super Admin accounts must sign in via the Super Admin portal.",
              code: "SUPER_ADMIN_DOMAIN_MISMATCH",
            })
          }

          const userTenant =
            user.tenantId ||
            (user._id && domainAccount.adminUserId && domainAccount.adminUserId.toString() === user._id.toString()
              ? domainAccount.accountId
              : null)

          if (!userTenant || userTenant !== domainAccount.accountId) {
            console.warn(`[Auth:TenantLogin] Domain mismatch for user ${normalizedIdentifier}. Domain: ${cleanReqDomain}, userTenant: ${userTenant}, domainTenant: ${domainAccount.accountId}`)
            return res.status(403).json({
              success: false,
              error: "Access denied: This account belongs to another organization and cannot sign in on this portal domain.",
              code: "DOMAIN_TENANT_MISMATCH",
            })
          }

          // If domain is dedicated to a child workspace, verify user has active membership
          if (domainAccount.boundWorkspace && user.role !== "account_admin") {
            const WorkspaceMembership = require("../models/WorkspaceMembership")
            const isMember = await WorkspaceMembership.findOne({
              tenantId: userTenant,
              workspaceId: domainAccount.boundWorkspace._id,
              userId: user._id,
              status: "active",
            })
              .setOptions({ skipTenantFilter: true })
              .lean()

            if (!isMember) {
              return res.status(403).json({
                success: false,
                error: `Cross-workspace access denied: Your session does not belong to workspace '${domainAccount.boundWorkspace.name}'.`,
                code: "WORKSPACE_MEMBERSHIP_REQUIRED",
              })
            }
          }
        }
      }

      // Verify password strictly against MongoDB hash using bcrypt
      const isMatch = await user.comparePassword(password)
      if (!isMatch) {
        console.warn(`[Auth:TenantLogin] Password comparison failed for user: ${normalizedIdentifier} (tenant: ${user.tenantId || "none"})`)
        return res.status(401).json({
          success: false,
          error: "Incorrect password. Please verify your password and try again.",
          code: "INVALID_PASSWORD",
        })
      }

      // --- Resolution & Verification for Auto-Generated Platform Access URLs ---
      // Requirement A: Resolve organization from registered slug, validate parent tenant,
      // validate active WorkspaceMembership, reject unauthorized workspace access with 403.
      const Workspace = require("../models/Workspace")
      const WorkspaceMembership = require("../models/WorkspaceMembership")

      const rawOrg = (req.body.organization || req.body.org || req.query?.organization || req.query?.org || "").toString().trim()
      const rawWs = (req.body.workspace || req.body.ws || req.query?.workspace || req.query?.ws || "").toString().trim()

      var resolvedTargetWorkspace = null
      var resolvedOrgAccount = null

      if (rawOrg) {
        const cleanOrg = rawOrg.replace(/^https?:\/\//i, "").split("/")[0].split(":")[0].toLowerCase()
        resolvedOrgAccount = await Account.findOne({
          $or: [
            { slug: cleanOrg },
            { accountId: rawOrg },
            { customDomain: cleanOrg },
          ],
        }).lean()

        if (!resolvedOrgAccount) {
          return res.status(404).json({
            success: false,
            error: `Organization '${rawOrg}' not found. Please verify your workspace access URL.`,
            code: "ORGANIZATION_NOT_FOUND",
          })
        }

        const userTenant =
          user.tenantId ||
          (user._id && resolvedOrgAccount.adminUserId && resolvedOrgAccount.adminUserId.toString() === user._id.toString()
            ? resolvedOrgAccount.accountId
            : null)

        if (!userTenant || userTenant !== resolvedOrgAccount.accountId) {
          return res.status(403).json({
            success: false,
            error: "Access denied: This account belongs to another organization and cannot sign in on this workspace.",
            code: "DOMAIN_TENANT_MISMATCH",
          })
        }
      }

      if (rawWs) {
        const cleanWs = rawWs.toLowerCase()
        const targetTenantId = resolvedOrgAccount ? resolvedOrgAccount.accountId : user.tenantId

        const targetWorkspace = await Workspace.findOne({
          tenantId: targetTenantId,
          slug: cleanWs,
          status: { $ne: "archived" },
          isSystemManaged: { $ne: true },
        })
          .setOptions({ skipTenantFilter: true })
          .lean()

        if (!targetWorkspace) {
          return res.status(404).json({
            success: false,
            error: `Workspace '${rawWs}' not found in this organization.`,
            code: "WORKSPACE_NOT_FOUND",
          })
        }

        // Authorization check: Org Admin and Super Admin have full access across all workspaces
        const isOrgAdmin = user.role === "account_admin" || user.role === "super_admin"
        if (!isOrgAdmin) {
          const membership = await WorkspaceMembership.findOne({
            tenantId: targetTenantId,
            workspaceId: targetWorkspace._id,
            userId: user._id,
            status: "active",
          })
            .setOptions({ skipTenantFilter: true })
            .lean()

          if (!membership) {
            return res.status(403).json({
              success: false,
              error: `Access denied: You do not have access to this workspace (${targetWorkspace.name}).`,
              code: "WORKSPACE_ACCESS_FORBIDDEN",
            })
          }
        }

        resolvedTargetWorkspace = {
          id: targetWorkspace._id.toString(),
          name: targetWorkspace.name,
          slug: targetWorkspace.slug,
        }
      } else if (user.role !== "account_admin" && user.role !== "super_admin" && user.tenantId) {
        // Single login identity across organization:
        // When assigned to only one workspace, navigate directly to it
        const activeMemberships = await WorkspaceMembership.find({
          tenantId: user.tenantId,
          userId: user._id,
          status: "active",
        })
          .setOptions({ skipTenantFilter: true })
          .lean()

        if (activeMemberships.length === 1) {
          const singleWs = await Workspace.findOne({
            _id: activeMemberships[0].workspaceId,
            tenantId: user.tenantId,
            status: "active",
            isSystemManaged: { $ne: true },
          })
            .setOptions({ skipTenantFilter: true })
            .select("name slug")
            .lean()

          if (singleWs) {
            resolvedTargetWorkspace = {
              id: singleWs._id.toString(),
              name: singleWs.name,
              slug: singleWs.slug,
            }
          }
        }
      }
    }

    // If tenant user/admin (non-super-admin), retrieve tenant account metadata & entitlements
    let accountData = null
    let accountEntitlements = evaluateAccountEntitlements(null)
    if (user.role !== "super_admin") {
      let account = resolvedOrgAccount || null
      if (!account && user.tenantId) {
        account = await Account.findOne({ accountId: user.tenantId }).lean()
      }
      if (!account && user._id) {
        account = await Account.findOne({ adminUserId: user._id }).lean()
      }

      if (account) {
        if (account.status === "suspended") {
          return res.status(403).json({
            success: false,
            error: `Your Leads Account (${account.companyName}) is currently suspended. Please contact your administrator.`,
          })
        }
        const [planDoc, seatUsage] = await Promise.all([
          resolveSubscriptionPlanForAccount(account),
          account.accountId ? getTenantSeatUsage(account.accountId) : Promise.resolve(null),
        ])
        accountEntitlements = evaluateAccountEntitlements(account, planDoc, new Date(), seatUsage)
        accountData = formatAccountData(account, accountEntitlements)
        // Ensure user tenantId is synchronized if missing
        if (!user.tenantId && account.accountId) {
          user.tenantId = account.accountId
          await User.findByIdAndUpdate(user._id, { tenantId: account.accountId })
        }
      }
    }

    // Record login timestamp
    const loginTimestamp = new Date()
    user.lastLoginAt = loginTimestamp

    // Sign JWT using validated secret including tokenVersion for session invalidation
    const token = jwt.sign(
      {
        id: user._id.toString(),
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        tokenVersion: user.tokenVersion || 1,
      },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN },
    )

    // Set secure HTTP-only cookies with role-appropriate isolation
    setSessionAuthCookies(res, token, user.role)

    const { resolveUserPermissions } = require("../middleware/authMiddleware")
    const { permissions: userPermissions, roleName: resolvedRoleName } =
      await resolveUserPermissions(user)

    const authUser = {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      roleTitle: resolvedRoleName,
      tenantId: user.tenantId,
      status: user.status,
      isActive: user.isActive !== false && user.status !== "suspended",
      phone: user.phone || user.contactNumber || "",
      teamId: user.teamId || null,
      managerId: user.managerId || null,
      maxOpenLeads: user.maxOpenLeads ?? 50,
      lastLoginAt: user.lastLoginAt,
      permissions: userPermissions,
      account: accountData,
      targetWorkspace: resolvedTargetWorkspace || null,
    }

    // Asynchronously record lastLoginAt and audit trail without delaying client response
    Promise.all([
      User.updateOne({ _id: user._id }, { $set: { lastLoginAt: loginTimestamp } }),
      audit.log({
        tenantId: user.tenantId,
        actor: user,
        action: audit.AUDIT_ACTIONS.AUTH_LOGIN,
        entity: "auth",
        entityId: user._id,
        summary: `User ${user.name} (${user.email}) logged in successfully`,
        details: {
          role: user.role,
          roleTitle: resolvedRoleName,
        },
        req,
      }),
    ]).catch((err) => console.error("Post-login background update error:", err))

    res.status(200).json({
      success: true,
      data: {
        user: authUser,
        token,
        accountEntitlements,
      },
      message: "Authentication successful",
    })
  } catch (error) {
    console.error("Login error:", error)
    res.status(500).json({
      success: false,
      error: "Authentication failed. Please try again later.",
    })
  }
}

const logout = async (req, res) => {
  try {
    if (req.user) {
      await audit.log({
        tenantId: req.user.tenantId,
        actor: req.user,
        action: audit.AUDIT_ACTIONS.AUTH_LOGOUT,
        entity: "auth",
        entityId: req.user.id || req.user._id,
        summary: `User ${req.user.name} logged out`,
        req,
      })
    }
    const isProduction = process.env.NODE_ENV === "production"
    const clearOptions = {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      path: "/",
    }
    res.clearCookie("superadmin_token", clearOptions)
    res.clearCookie("client_token", clearOptions)
    res.clearCookie("active_tenant_id", {
      path: "/",
      sameSite: isProduction ? "none" : "lax",
      secure: isProduction,
    })

    res.status(200).json({
      success: true,
      message: "Logged out successfully",
    })
  } catch (error) {
    console.error("Logout error:", error)
    res.status(500).json({
      success: false,
      error: "Internal server error during logout",
    })
  }
}

const getMe = async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: "Not authenticated",
      })
    }

    let accountData = null
    let accountEntitlements = null
    const { getEffectiveTenant } = require("../middleware/tenantContext")
    const { tenantId: effectiveTenantId } = getEffectiveTenant(req)

    if (req.user.role !== "super_admin") {
      let account = req.tenantAccount || null
      if (!account && req.user.tenantId) {
        account = await Account.findOne({ accountId: req.user.tenantId }).lean()
      }
      if (!account && req.user.id) {
        account = await Account.findOne({ adminUserId: req.user.id }).lean()
      }
      if (account) {
        const [planDoc, seatUsage] = await Promise.all([
          resolveSubscriptionPlanForAccount(account),
          account.accountId ? getTenantSeatUsage(account.accountId) : Promise.resolve(null),
        ])
        accountEntitlements = evaluateAccountEntitlements(account, planDoc, new Date(), seatUsage)
        accountData = formatAccountData(account, accountEntitlements)
      } else {
        accountEntitlements = req.accountEntitlements || evaluateAccountEntitlements(null)
      }
    } else if (effectiveTenantId) {
      const account = req.tenantAccount || (await Account.findOne({ accountId: effectiveTenantId }).lean())
      if (account) {
        const [planDoc, seatUsage] = await Promise.all([
          resolveSubscriptionPlanForAccount(account),
          account.accountId ? getTenantSeatUsage(account.accountId) : Promise.resolve(null),
        ])
        accountEntitlements = evaluateAccountEntitlements(account, planDoc, new Date(), seatUsage)
        accountData = formatAccountData(account, accountEntitlements)
      }
    }

    const roleTitle =
      req.user.role === "account_admin"
        ? "Leads Account Admin"
        : req.user.role === "super_admin"
          ? "Super Admin"
          : req.user.roleName || req.user.role

    res.status(200).json({
      success: true,
      data: {
        user: {
          ...req.user,
          tenantId: req.user.role === "super_admin" ? (accountData ? accountData.accountId : null) : (req.user.tenantId || null),
          effectiveTenantId: req.user.role === "super_admin" ? (accountData ? accountData.accountId : null) : (req.user.tenantId || null),
          roleTitle,
          account: accountData,
        },
        accountEntitlements,
      },
    })
  } catch (error) {
    res.status(500).json({
      success: false,
      error: "Failed to fetch user profile",
    })
  }
}

// GET /api/auth/tenant-info?tenantId=ACC-XXXX or ?domain=crm.medical365.in
const getTenantInfo = async (req, res) => {
  try {
    const rawTerm = (
      req.query.tenantId ||
      req.query.organization ||
      req.query.org ||
      req.query.domain ||
      req.query.identifier ||
      ""
    ).toString().trim()
    if (!rawTerm) {
      return res.status(400).json({
        success: false,
        error: "Tenant ID or domain identifier is required",
      })
    }

    // Clean term to match customDomain or slug (strip protocol, path, port)
    const cleanDomain = rawTerm.replace(/^https?:\/\//i, "").split("/")[0].split(":")[0].toLowerCase()
    let account = await Account.findOne({
      $or: [
        { accountId: rawTerm },
        { slug: cleanDomain },
        { customDomain: cleanDomain },
      ],
    }).lean()

    if (!account) {
      account = await getAccountByCustomDomainCached(cleanDomain)
    }

    if (!account) {
      return res.status(404).json({
        success: false,
        error: "No active Leads Account found with this identifier or domain",
      })
    }

    // Support workspace context resolution from query param
    const rawWs = (req.query.workspace || req.query.ws || "").toString().trim()
    if (rawWs && account.accountId) {
      const Workspace = require("../models/Workspace")
      const ws = await Workspace.findOne({
        tenantId: account.accountId,
        slug: rawWs.toLowerCase(),
        status: { $ne: "archived" },
        isSystemManaged: { $ne: true },
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      if (ws) {
        return res.status(200).json({
          success: true,
          data: {
            accountId: account.accountId,
            companyName: ws.branding?.displayName || ws.name || account.companyName,
            displayName: ws.branding?.displayName || ws.name || account.displayName,
            status: ws.status || "active",
            slug: ws.slug || "",
            customDomain: account.customDomain || "",
            logoUrl: ws.branding?.logoUrl || account.logoUrl || "",
            primaryColor: ws.branding?.primaryColor || account.primaryColor || "#4f46e5",
            pageTitle: ws.branding?.displayName || ws.name || account.pageTitle || account.companyName,
            workspaceId: ws._id,
            workspaceSlug: ws.slug,
            isWorkspaceContext: true,
          },
        })
      }
    }

    if (account.boundWorkspace) {
      const ws = account.boundWorkspace
      return res.status(200).json({
        success: true,
        data: {
          accountId: account.accountId,
          companyName: ws.branding?.displayName || ws.name,
          displayName: ws.branding?.displayName || ws.name,
          status: ws.status || "active",
          slug: ws.slug || "",
          customDomain: cleanDomain,
          logoUrl: ws.branding?.logoUrl || account.logoUrl || "",
          primaryColor: ws.branding?.primaryColor || account.primaryColor || "#4f46e5",
          pageTitle: ws.branding?.displayName || ws.name,
          workspaceId: ws._id,
          workspaceSlug: ws.slug,
          isWorkspaceDomain: true,
        },
      })
    }

    return res.status(200).json({
      success: true,
      data: {
        accountId: account.accountId,
        companyName: account.companyName,
        displayName: account.displayName,
        status: account.status,
        slug: account.slug || "",
        customDomain: account.customDomain || "",
        logoUrl: account.logoUrl || "",
        primaryColor: account.primaryColor || "#4f46e5",
        pageTitle: account.pageTitle || account.displayName || account.companyName,
      },
    })
  } catch (error) {
    console.error("Error fetching tenant info:", error)
    return res.status(500).json({
      success: false,
      error: "Failed to retrieve tenant info",
    })
  }
}

/**
 * GET /api/auth/branding?domain=crm.medical365.in
 * Public endpoint to fetch tenant white-label branding by customDomain.
 * Never exposes credentials or sensitive account secrets.
 */
const getBranding = async (req, res) => {
  try {
    // Strictly isolate public branding cache between hostnames and origins
    res.setHeader("Cache-Control", "private, no-cache, no-store, must-revalidate")
    res.setHeader("Pragma", "no-cache")
    res.setHeader("Expires", "0")
    res.setHeader("Vary", "Host, Origin, X-Tenant-Domain")

    const rawDomain =
      req.query.domain ||
      req.headers["x-tenant-domain"] ||
      req.headers["x-forwarded-host"] ||
      req.headers.origin ||
      req.headers.host ||
      ""

    const normalizeDomain = (val) => {
      if (!val || typeof val !== "string") return ""
      return val
        .trim()
        .replace(/^https?:\/\//i, "")
        .split("/")[0]
        .split(":")[0]
        .toLowerCase()
    }

    const host = normalizeDomain(rawDomain)

    if (
      !host ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".localhost") ||
      host.endsWith(".vercel.app") ||
      host.endsWith(".onrender.com") ||
      host === "leads365.in" ||
      host === "crm.leads365.in" ||
      host.endsWith(".leads365.in")
    ) {
      return res.status(200).json({
        success: true,
        data: {
          isWhiteLabel: false,
        },
      })
    }

    const account = await getAccountByCustomDomainCached(host)

    if (!account) {
      return res.status(200).json({
        success: true,
        data: {
          isWhiteLabel: false,
          ...(host === "crm.leads365.in" ? {} : { unconfiguredDomain: true }),
        },
      })
    }

    if (account.boundWorkspace) {
      const ws = account.boundWorkspace
      return res.status(200).json({
        success: true,
        data: {
          isWhiteLabel: true,
          isWorkspaceDomain: true,
          workspaceId: ws._id,
          workspaceSlug: ws.slug,
          workspaceName: ws.name,
          tenantId: account.accountId,
          accountId: account.accountId,
          companyName: ws.branding?.displayName || ws.name,
          displayName: ws.branding?.displayName || ws.name,
          browserPageTitle: ws.branding?.displayName || ws.name,
          logoUrl: ws.branding?.logoUrl || account.logoUrl || "",
          brandPrimaryColor: ws.branding?.primaryColor || account.primaryColor || "#4f46e5",
        },
      })
    }

    return res.status(200).json({
      success: true,
      data: {
        isWhiteLabel: true,
        tenantId: account.accountId,
        accountId: account.accountId,
        companyName: account.companyName,
        displayName: account.displayName || account.companyName,
        browserPageTitle: account.pageTitle || account.displayName || account.companyName,
        logoUrl: account.logoUrl || "",
        brandPrimaryColor: account.primaryColor || "#4f46e5",
      },
    })
  } catch (error) {
    console.error("Error retrieving domain branding:", error)
    return res.status(500).json({
      success: false,
      error: "Failed to retrieve branding metadata",
    })
  }
}

/**
 * POST /api/auth/accept-invite
 * Invited staff member sets their initial password
 */
const acceptInvite = async (req, res) => {
  try {
    const { token, email, password } = req.body || {}
    if (!token || !email || !password) {
      return res.status(400).json({
        success: false,
        error: "Invite token, email, and new password are required.",
      })
    }
    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        error: "Password must be at least 6 characters.",
      })
    }

    const tokenHash = crypto.createHash("sha256").update(token.trim()).digest("hex")
    const user = await User.findOne({
      email: email.toLowerCase().trim(),
      inviteTokenHash: tokenHash,
      inviteTokenExpiresAt: { $gt: new Date() },
    }).select("+password")

    if (!user) {
      return res.status(400).json({
        success: false,
        error: "Invalid or expired invite token. Please request a new invite link.",
      })
    }

    user.password = password
    user.inviteTokenHash = null
    user.inviteTokenExpiresAt = null
    user.tokenVersion = (user.tokenVersion || 1) + 1
    user.isActive = true
    user.status = "active"
    await user.save()

    await audit.log({
      tenantId: user.tenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.AUTH_INVITE_ACCEPTED,
      entity: "user",
      entityId: user._id,
      summary: `Staff member ${user.name} (${user.email}) set their initial password`,
      req,
    })

    res.status(200).json({
      success: true,
      message: "Password set successfully. You can now log in with your credentials.",
    })
  } catch (error) {
    console.error("Error accepting invite:", error)
    res.status(500).json({ success: false, error: "Failed to set password" })
  }
}

/**
 * POST /api/auth/reset-password
 * Complete password reset with one-time token
 */
const resetPasswordWithToken = async (req, res) => {
  try {
    const { token, email, password } = req.body || {}
    if (!token || !email || !password) {
      return res.status(400).json({
        success: false,
        error: "Reset token, email, and new password are required.",
      })
    }
    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        error: "Password must be at least 6 characters.",
      })
    }

    const tokenHash = crypto.createHash("sha256").update(token.trim()).digest("hex")
    const user = await User.findOne({
      email: email.toLowerCase().trim(),
      resetPasswordTokenHash: tokenHash,
      resetPasswordTokenExpiresAt: { $gt: new Date() },
    }).select("+password")

    if (!user) {
      return res.status(400).json({
        success: false,
        error: "Invalid or expired password reset token.",
      })
    }

    user.password = password
    user.resetPasswordTokenHash = null
    user.resetPasswordTokenExpiresAt = null
    user.tokenVersion = (user.tokenVersion || 1) + 1
    await user.save()

    await audit.log({
      tenantId: user.tenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.AUTH_PASSWORD_RESET,
      entity: "user",
      entityId: user._id,
      summary: `User ${user.name} (${user.email}) completed password reset via token`,
      req,
    })

    res.status(200).json({
      success: true,
      message: "Password reset successfully. Please log in with your new password.",
    })
  } catch (error) {
    console.error("Error completing password reset:", error)
    res.status(500).json({ success: false, error: "Failed to reset password" })
  }
}

/**
 * POST /api/auth/logout-all
 * Revoke all active sessions by incrementing user's tokenVersion
 */
const logoutAll = async (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ success: false, error: "Authentication required" })
    }

    await User.findByIdAndUpdate(req.user.id, {
      $inc: { tokenVersion: 1 },
    })

    const isProduction = process.env.NODE_ENV === "production"
    const clearOptions = {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? "none" : "lax",
      path: "/",
    }
    res.clearCookie("superadmin_token", clearOptions)
    res.clearCookie("client_token", clearOptions)
    res.clearCookie("active_tenant_id", {
      path: "/",
      sameSite: isProduction ? "none" : "lax",
      secure: isProduction,
    })

    res.status(200).json({
      success: true,
      message: "All active sessions have been terminated. Please log in again.",
    })
  } catch (error) {
    console.error("Error logging out all sessions:", error)
    res.status(500).json({ success: false, error: "Failed to revoke sessions" })
  }
}

/**
 * POST /api/auth/trial-signup
 * Public self-serve 15-day free trial tenant provisioning endpoint.
 * Provisions Account (trial, 1 user, no AI call summary), default Workspace,
 * seeded tenant Roles, and a single active account_admin User.
 */
const trialSignup = async (req, res) => {
  const { name, companyName, email, phone, password, website, fax } = req.body || {}

  // Silent anti-bot honeypot rejection (reject if hidden fields website/fax are populated)
  const hasHoneypotValue = (val) =>
    val !== undefined && val !== null && String(val).trim() !== ""
  if (hasHoneypotValue(website) || hasHoneypotValue(fax)) {
    return res.status(400).json({
      success: false,
      error: "Unable to process signup request.",
    })
  }

  const cleanName = typeof name === "string" ? name.trim() : ""
  const cleanCompanyName = typeof companyName === "string" ? companyName.trim() : ""
  const cleanEmail = typeof email === "string" ? email.toLowerCase().trim() : ""
  const { rawClean: rawPhone, digits: phoneDigits, canonicalDigits } = normalizeTrialPhone(phone)
  const rawPassword = password !== undefined && password !== null ? String(password) : ""

  if (!cleanName || cleanName.length < 2 || cleanName.length > 100) {
    return res.status(400).json({
      success: false,
      code: "INVALID_NAME",
      error: "Full name is required (2 to 100 characters).",
    })
  }
  if (!cleanCompanyName || cleanCompanyName.length < 2 || cleanCompanyName.length > 120) {
    return res.status(400).json({
      success: false,
      code: "INVALID_COMPANY_NAME",
      error: "Company name is required (2 to 120 characters).",
    })
  }
  if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_EMAIL",
      error: "Please enter a valid work email address.",
    })
  }
  if (!rawPhone || phoneDigits.length < 7 || phoneDigits.length > 15 || canonicalDigits.length < 7) {
    return res.status(400).json({
      success: false,
      code: "INVALID_PHONE",
      error: "Please enter a valid phone number (7 to 15 digits).",
    })
  }
  if (!rawPassword || rawPassword.length < 8) {
    return res.status(400).json({
      success: false,
      code: "WEAK_PASSWORD",
      error: "Password must be at least 8 characters long.",
    })
  }

  let accountId = null
  let createdUser = null
  let createdAccount = null
  let createdWorkspace = null
  let createdMembership = null

  try {
    // Uniqueness checks across existing User and Account collections
    const [existingUserByEmail, existingAccountByEmail] = await Promise.all([
      User.findOne({ email: cleanEmail }).select("_id").lean(),
      Account.findOne({ adminEmail: cleanEmail }).select("_id").lean(),
    ])
    if (existingUserByEmail || existingAccountByEmail) {
      return res.status(409).json({
        success: false,
        code: "EMAIL_EXISTS",
        error: "An account or user with this email address already exists.",
      })
    }

    const tailDigits = canonicalDigits.slice(-7)
    const phoneSuffixPattern = tailDigits.split("").map((d) => escapeRegexLiteral(d)).join("[\\s\\-()+]*")
    const phoneRegex = new RegExp(`${phoneSuffixPattern}$`)

    const [candidateUsers, candidateAccounts] = await Promise.all([
      User.find({ $or: [{ phone: phoneRegex }, { contactNumber: phoneRegex }] })
        .select("_id phone contactNumber")
        .lean(),
      Account.find({ contactNumber: phoneRegex }).select("_id contactNumber").lean(),
    ])

    const duplicatePhoneUser = candidateUsers.some(
      (u) =>
        normalizeTrialPhone(u.phone).canonicalDigits === canonicalDigits ||
        normalizeTrialPhone(u.contactNumber).canonicalDigits === canonicalDigits,
    )
    const duplicatePhoneAccount = candidateAccounts.some(
      (a) => normalizeTrialPhone(a.contactNumber).canonicalDigits === canonicalDigits,
    )
    if (duplicatePhoneUser || duplicatePhoneAccount) {
      return res.status(409).json({
        success: false,
        code: "PHONE_EXISTS",
        error: "An account or user with this phone number already exists.",
      })
    }

    const storedPhone = canonicalDigits.length === 10 ? canonicalDigits : rawPhone
    accountId = await generateUniqueTrialAccountId()
    const slug = await generateUniqueTrialSlug(cleanCompanyName)

    const trialStartsAt = new Date()
    const trialEndsAt = new Date(trialStartsAt.getTime() + TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000)

    // 1. Provision Account Admin User
    createdUser = new User({
      name: cleanName,
      email: cleanEmail,
      phone: storedPhone,
      contactNumber: storedPhone,
      password: rawPassword,
      role: "account_admin",
      tenantId: accountId,
      status: "active",
      isActive: true,
      tokenVersion: 1,
      lastLoginAt: trialStartsAt,
    })
    await createdUser.save()

    // 2. Provision 15-day Trial Account
    createdAccount = new Account({
      accountId,
      companyName: cleanCompanyName,
      displayName: cleanCompanyName,
      slug,
      adminUserId: createdUser._id,
      adminName: createdUser.name,
      adminEmail: createdUser.email,
      contactNumber: storedPhone,
      status: "active",
      workspaceModeEnabled: false,
      planId: null,
      planSlug: "trial",
      planType: "trial",
      subscriptionStatus: "trialing",
      trialStartsAt,
      trialEndsAt,
      planLimits: {
        maxUsers: 1,
        maxAdmins: 1,
        maxStaff: 0,
      },
      planFeatures: {
        callRecording: false,
        aiCallSummary: false,
        subProjects: false,
        inventoryManagement: false,
        smtpIntegration: false,
        rolesEditable: false,
        supportTickets: true,
      },
    })
    await createdAccount.save()

    // 3. Seed tenant system roles and bind Account Admin Role ID
    const tenantRoles = await ensureTenantRoles(accountId)
    const adminRole = Array.isArray(tenantRoles)
      ? tenantRoles.find((r) => r.slug === "account_admin")
      : null
    if (adminRole && adminRole._id) {
      createdUser.roleId = adminRole._id
      await User.updateOne({ _id: createdUser._id }, { $set: { roleId: adminRole._id } })
    }

    // 4. Provision Default Workspace and Membership
    createdWorkspace = new Workspace({
      tenantId: accountId,
      name: cleanCompanyName,
      slug: "default",
      description: "Default workspace",
      isDefault: true,
      isSystemManaged: false,
      status: "active",
    })
    await createdWorkspace.save()

    createdMembership = await WorkspaceMembership.create({
      tenantId: accountId,
      workspaceId: createdWorkspace._id,
      userId: createdUser._id,
      role: "workspace_admin",
      permissions: ["*"],
      status: "active",
    })

    // 5. Issue session JWT, cookies, and 60s single-use cross-domain handoff code
    const targetWorkspacePayload = {
      id: createdWorkspace._id.toString(),
      name: createdWorkspace.name,
      slug: createdWorkspace.slug,
    }
    const { token, authUser, accountEntitlements } = await createAuthSessionPayload({
      res,
      user: createdUser,
      account: createdAccount,
      targetWorkspace: targetWorkspacePayload,
    })
    const handoffCode = issueTrialHandoffCode({
      userId: createdUser._id,
      tenantId: accountId,
    })

    await audit
      .log({
        tenantId: accountId,
        actor: createdUser,
        action: audit.AUDIT_ACTIONS.TRIAL_SIGNUP,
        entity: "account",
        entityId: createdAccount._id,
        summary: `New ${TRIAL_DURATION_DAYS}-day trial signup for ${cleanCompanyName} (${cleanEmail})`,
        details: {
          accountId,
          companyName: cleanCompanyName,
          planType: "trial",
          trialStartsAt,
          trialEndsAt,
        },
        req,
      })
      .catch(() => {})

    return res.status(201).json({
      success: true,
      message: `${TRIAL_DURATION_DAYS}-day free trial account created successfully.`,
      data: {
        user: authUser,
        token,
        handoffCode,
        accountEntitlements,
      },
    })
  } catch (error) {
    console.error("Trial signup error:", error)

    // Roll back any partially created records on failure
    try {
      if (createdMembership && createdMembership._id) {
        await WorkspaceMembership.deleteOne({ _id: createdMembership._id }).setOptions({ skipTenantFilter: true })
      }
      if (createdWorkspace && createdWorkspace._id) {
        await Workspace.deleteOne({ _id: createdWorkspace._id }).setOptions({ skipTenantFilter: true })
      }
      if (accountId) {
        await Role.deleteMany({ tenantId: accountId }).setOptions({ skipTenantFilter: true })
      }
      if (createdAccount && createdAccount._id) {
        await Account.findByIdAndDelete(createdAccount._id)
      }
      if (createdUser && createdUser._id) {
        await User.findByIdAndDelete(createdUser._id)
      }
    } catch (rollbackError) {
      console.error("Trial signup rollback failed:", rollbackError)
    }

    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message)
      return res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        error: messages.join(", "),
      })
    }

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        code: "EMAIL_EXISTS",
        error: "An account or user with these credentials already exists.",
      })
    }

    return res.status(500).json({
      success: false,
      error: "Failed to create free trial account. Changes were safely rolled back.",
    })
  }
}

/**
 * POST /api/auth/trial-handoff
 * Exchanges a 60-second single-use handoffCode returned by /api/auth/trial-signup
 * into a standard authenticated CRM session (JWT + cookies + accountEntitlements).
 */
const trialHandoff = async (req, res) => {
  try {
    const rawCode = typeof req.body?.code === "string" ? req.body.code.trim() : ""
    const now = Date.now()

    const entry = rawCode ? trialHandoffStore.get(rawCode) : null
    if (rawCode) {
      // Atomic single-use deletion before any async boundary
      trialHandoffStore.delete(rawCode)
    }
    pruneExpiredTrialHandoffs(now)

    if (!entry || entry.expiresAt <= now) {
      return res.status(400).json({
        success: false,
        code: "INVALID_OR_EXPIRED_HANDOFF",
        error: "Trial sign-in link is invalid or has expired. Please log in with your email and password.",
      })
    }

    const user = await User.findById(entry.userId)
    if (!user || user.status === "suspended" || user.isActive === false) {
      return res.status(400).json({
        success: false,
        code: "INVALID_OR_EXPIRED_HANDOFF",
        error: "Account is unavailable or suspended. Please contact support.",
      })
    }

    if (String(user.tenantId || "") !== String(entry.tenantId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_OR_EXPIRED_HANDOFF",
        error: "Trial handoff tenant mismatch.",
      })
    }

    const account = await Account.findOne({ accountId: entry.tenantId }).lean()
    if (!account) {
      return res.status(400).json({
        success: false,
        code: "INVALID_OR_EXPIRED_HANDOFF",
        error: "Trial account not found.",
      })
    }
    if (account.status === "suspended") {
      return res.status(403).json({
        success: false,
        code: "ACCOUNT_SUSPENDED",
        error: `Your Leads Account (${account.companyName}) is currently suspended. Please contact your administrator.`,
      })
    }

    const defaultWs = await Workspace.findOne({
      tenantId: account.accountId,
      isDefault: true,
      status: "active",
    })
      .setOptions({ skipTenantFilter: true })
      .lean()

    const targetWorkspace = defaultWs
      ? { id: defaultWs._id.toString(), name: defaultWs.name, slug: defaultWs.slug }
      : null

    const loginTimestamp = new Date()
    user.lastLoginAt = loginTimestamp

    const { token, authUser, accountEntitlements, resolvedRoleName } =
      await createAuthSessionPayload({
        res,
        user,
        account,
        targetWorkspace,
      })

    Promise.all([
      User.updateOne({ _id: user._id }, { $set: { lastLoginAt: loginTimestamp } }),
      audit.log({
        tenantId: account.accountId,
        actor: user,
        action: audit.AUDIT_ACTIONS.AUTH_LOGIN,
        entity: "auth",
        entityId: user._id,
        summary: `Trial onboarding handoff completed for ${user.name} (${user.email})`,
        details: {
          role: user.role,
          roleTitle: resolvedRoleName,
          handoffExchange: true,
        },
        req,
      }),
    ]).catch((err) => console.error("Post-handoff update error:", err))

    return res.status(200).json({
      success: true,
      message: "Trial session established successfully.",
      data: {
        user: authUser,
        token,
        accountEntitlements,
      },
    })
  } catch (error) {
    console.error("Trial handoff error:", error)
    return res.status(500).json({
      success: false,
      error: "Failed to complete trial sign-in handoff.",
    })
  }
}

module.exports = {
  login,
  trialSignup,
  trialHandoff,
  logout,
  getMe,
  getTenantInfo,
  getBranding,
  acceptInvite,
  resetPasswordWithToken,
  logoutAll,
}
