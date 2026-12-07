"use client"

import React, { useEffect, useState, useCallback, useRef } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useAuth } from "@/lib/auth-context"
import { apiClient } from "@/lib/api"
import { buildCustomDomainUrl } from "@/lib/domain"
import PlanQuotaModal, { FALLBACK_PLANS, FEATURE_META } from "@/components/super-admin/plan-quota-modal"
import { toast } from "react-hot-toast"
import {
  Building2,
  Users,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Search,
  Filter,
  RefreshCw,
  Copy,
  Check,
  Eye,
  EyeOff,
  Lock,
  X,
  Info,
  ExternalLink,
  Edit2,
  Globe,
  Palette,
  ChevronLeft,
  ChevronRight,
  Phone,
  Trash2,
  Sparkles,
  Shield,
  Layers,
} from "lucide-react"

function matchesPlanFilter(account, filterValue) {
  if (!filterValue || filterValue === "all") return true
  if (filterValue === "trial") return account?.planType === "trial"
  if (account?.planType === "trial") return false
  if (filterValue === "custom") return account?.planSlug === "custom" || !account?.planSlug
  return account?.planSlug === filterValue
}

export default function SuperAdminDashboardPage() {
  const router = useRouter()
  const { setActiveTenant, checkAuth, user, status } = useAuth()
  const [stats, setStats] = useState({
    totalAccounts: 0,
    activeAccounts: 0,
    suspendedAccounts: 0,
    totalAdmins: 0,
  })
  const [accounts, setAccounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [isSearching, setIsSearching] = useState(false)
  const [searchInput, setSearchInput] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("all")
  const [planFilter, setPlanFilter] = useState("all")
  const [plans, setPlans] = useState([])
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalAccountsCount, setTotalAccountsCount] = useState(0)
  const [accountsLoadError, setAccountsLoadError] = useState(null)

  const activeReqIdRef = useRef(0)
  const trialDetailsCacheRef = useRef({})

  // Modals state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [isDetailsModalOpen, setIsDetailsModalOpen] = useState(false)
  const [selectedAccount, setSelectedAccount] = useState(null)
  const [isConfirmSuspendOpen, setIsConfirmSuspendOpen] = useState(false)
  const [accountToToggle, setAccountToToggle] = useState(null)
  const [isConfirmDeleteOpen, setIsConfirmDeleteOpen] = useState(false)
  const [accountToDelete, setAccountToDelete] = useState(null)
  const [deleteConfirmationInput, setDeleteConfirmationInput] = useState("")
  const [isDeleting, setIsDeleting] = useState(false)
  const [isTrialModalOpen, setIsTrialModalOpen] = useState(false)
  const [trialTargetAccount, setTrialTargetAccount] = useState(null)
  const [trialAction, setTrialAction] = useState("plan")

  // Success Notification Banner State
  const [successMessage, setSuccessMessage] = useState(null)
  const [origin, setOrigin] = useState("")

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin)
    }
  }, [])

  // DNS Verification In-Flight State
  const [verifyingDomainId, setVerifyingDomainId] = useState(null)

  const handleVerifyDomain = async (accountId, updateModal = false) => {
    if (!accountId || verifyingDomainId) return
    setVerifyingDomainId(accountId)
    const toastId = toast.loading("Verifying custom domain DNS...")
    try {
      const res = await apiClient.verifySuperAdminAccountDomain(accountId)
      toast.dismiss(toastId)
      const newStatus = res.data?.domainStatus || (res.success ? "verified" : "pending")
      if (res.success && (newStatus === "verified" || newStatus === "active")) {
        toast.success(res.message || "Domain DNS verified successfully!")
      } else {
        toast(res.message || "Domain DNS verification pending. Check CNAME record.", {
          icon: "⏳",
        })
      }

      setAccounts((prev) =>
        prev.map((acc) => {
          if (acc.id === accountId || acc.accountId === accountId) {
            return {
              ...acc,
              domainStatus: newStatus,
            }
          }
          return acc
        })
      )

      if (updateModal) {
        setSelectedAccount((prev) => (prev ? { ...prev, domainStatus: newStatus } : null))
      }
    } catch (err) {
      toast.dismiss(toastId)
      console.error("DNS verification failed:", err)
      toast.error(err.message || "Failed to verify domain DNS")
    } finally {
      setVerifyingDomainId(null)
    }
  }

  // Add Account Form Data
  const handleAccessTenant = async (account) => {
    if (!account || !account.accountId) {
      toast.error("Invalid account selected.")
      return
    }

    if (account.status === "suspended") {
      toast.error(`Cannot access CRM: Account '${account.companyName}' (${account.accountId}) is suspended.`)
      return
    }

    const toastId = toast.loading(`Switching to ${account.companyName}...`)
    try {
      const switchRes = await apiClient.switchTenant(account.accountId)
      if (!switchRes || !switchRes.success) {
        throw new Error(switchRes?.error || "Failed to switch tenant context")
      }

      if (typeof window !== "undefined") {
        localStorage.setItem("leadflow_active_tenant", account.accountId)
      }
      if (typeof setActiveTenant === "function") {
        setActiveTenant(account.accountId)
      }
      if (typeof checkAuth === "function") {
        await checkAuth()
      }

      toast.dismiss(toastId)
      toast.success(`Accessing CRM for ${account.companyName} (${account.accountId})`)
      router.push(`/portal?tenant=${encodeURIComponent(account.accountId)}`)
    } catch (err) {
      toast.dismiss(toastId)
      console.error("Failed to access tenant CRM:", err)
      if (typeof window !== "undefined") {
        localStorage.removeItem("leadflow_active_tenant")
      }
      toast.error(err.message || "Failed to access tenant CRM. Please try again.")
    }
  }

  const [formData, setFormData] = useState({
    companyName: "",
    displayName: "",
    adminName: "",
    adminEmail: "",
    countryCode: "IN",
    contactNumber: "",
    password: "",
    confirmPassword: "",
    status: "active",
    customDomain: "",
    logoUrl: "",
    primaryColor: "#4f46e5",
    pageTitle: "",
    planSlug: "standard",
    maxAdmins: 1,
    maxStaff: 4,
    unlimitedStaff: false,
  })

  // Edit Account Form Data
  const [editFormData, setEditFormData] = useState({
    id: "",
    companyName: "",
    displayName: "",
    adminName: "",
    adminEmail: "",
    adminPassword: "",
    countryCode: "IN",
    contactNumber: "",
    customDomain: "",
    logoUrl: "",
    primaryColor: "#4f46e5",
    pageTitle: "",
  })

  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [showEditPassword, setShowEditPassword] = useState(false)
  const [formErrors, setFormErrors] = useState({})
  const [editFormErrors, setEditFormErrors] = useState({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isUpdating, setIsUpdating] = useState(false)
  const [actionError, setActionError] = useState(null)
  const [copiedKey, setCopiedKey] = useState(null)
  const [rateLimitWarning, setRateLimitWarning] = useState(null)

  // In-flight deduplication and throttle refs
  const isStatsLoadingRef = useRef(false)
  const lastStatsLoadedAtRef = useRef(0)
  const isAccountsLoadingRef = useRef(false)
  const lastAccountsQueryRef = useRef("")

  // Debounce search input by 200ms so typing feels instantaneous and avoids unnecessary backend load
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim())
      setPage(1)
    }, 200)
    return () => clearTimeout(timer)
  }, [searchInput])

  // Fetch Global Summary Stats (only on mount, manual refresh, or mutate actions)
  const loadStats = useCallback(async (force = false) => {
    // Safety: Never request dashboard statistics on login pages
    if (typeof window !== "undefined" && window.location.pathname.includes("/login")) {
      return
    }

    // In-flight deduplication: skip if already in progress
    if (isStatsLoadingRef.current) return

    // Throttle: avoid requesting stats more than once every 5 seconds unless explicitly forced
    const now = Date.now()
    if (!force && now - lastStatsLoadedAtRef.current < 5000) return

    isStatsLoadingRef.current = true
    try {
      const statsRes = await apiClient.getSuperAdminStats()
      if (statsRes && statsRes.success && statsRes.data) {
        setStats(statsRes.data)
        lastStatsLoadedAtRef.current = Date.now()
        setRateLimitWarning(null)
      } else if (statsRes?.status === 429 || statsRes?.isRateLimit) {
        setRateLimitWarning("Dashboard request limit reached. Displaying latest loaded metrics. Please wait a moment before refreshing.")
      }
    } catch (error) {
      if (error?.status === 429 || error?.isRateLimit || error?.message?.includes("Too many")) {
        setRateLimitWarning("Dashboard request limit reached. Displaying latest loaded metrics. Please wait a moment before refreshing.")
      } else {
        console.error("Failed to load dashboard stats:", error?.message || error)
      }
    } finally {
      isStatsLoadingRef.current = false
    }
  }, [])

  // Fetch Subscription Plans overview with tenant counts
  const loadPlans = useCallback(async () => {
    if (typeof window !== "undefined" && window.location.pathname.includes("/login")) {
      return
    }
    try {
      const plansRes = await apiClient.getSuperAdminPlans()
      const list = plansRes?.plans || plansRes?.data?.plans || []
      if (Array.isArray(list)) {
        setPlans(list)
      }
    } catch (error) {
      console.error("Failed to load subscription plans:", error?.message || error)
    }
  }, [])

  // Fetch Accounts List with fast cancellation/ignoring of stale network queries
  const loadAccounts = useCallback(async (queryTerm, statusVal, pageVal, force = false, activePlanFilter = "all") => {
    // Safety: Never request dashboard accounts on login pages
    if (typeof window !== "undefined" && window.location.pathname.includes("/login")) {
      return
    }

    const effectivePlanFilter = activePlanFilter || "all"
    const isFilteringByPlan = effectivePlanFilter !== "all"
    const requestPage = isFilteringByPlan ? 1 : pageVal
    const requestLimit = isFilteringByPlan ? 50 : 10
    const cacheKey = `${(queryTerm || "").trim()}:${statusVal}:${requestPage}:${requestLimit}`
    if (!force && isAccountsLoadingRef.current && lastAccountsQueryRef.current === cacheKey) {
      return
    }

    lastAccountsQueryRef.current = cacheKey
    isAccountsLoadingRef.current = true
    const reqId = ++activeReqIdRef.current
    setIsSearching(true)
    setAccountsLoadError(null)

    try {
      const accountsRes = await apiClient.getSuperAdminAccounts({
        page: requestPage,
        limit: requestLimit,
        search: (queryTerm || "").trim(),
        status: statusVal !== "all" ? statusVal : undefined,
      })

      if (reqId === activeReqIdRef.current) {
        if (accountsRes && accountsRes.success && accountsRes.data) {
          const rawAccounts = accountsRes.data.accounts || []
          if (force) {
            rawAccounts.forEach((acc) => {
              if (acc?.id) {
                delete trialDetailsCacheRef.current[acc.id]
              }
            })
          }

          const mergedInitial = rawAccounts.map((acc) => ({
            ...acc,
            ...(trialDetailsCacheRef.current[acc.id] || {}),
          }))

          setAccounts(mergedInitial)
          setTotalPages(accountsRes.data.totalPages || 1)
          setTotalAccountsCount(accountsRes.data.total || 0)
          setAccountsLoadError(null)
          setRateLimitWarning(null)

          const missingIds = rawAccounts
            .filter(
              (acc) =>
                acc?.id &&
                !acc.planType &&
                !trialDetailsCacheRef.current[acc.id]
            )
            .map((acc) => acc.id)

          if (missingIds.length > 0) {
            Promise.all(
              missingIds.map((id) =>
                apiClient
                  .getSuperAdminAccountById(id)
                  .then((res) => ({ id, res }))
                  .catch(() => null)
              )
            ).then((detailResults) => {
              if (reqId !== activeReqIdRef.current) return
              let updatedAny = false
              detailResults.forEach((item) => {
                const detail = item?.res?.data?.account
                if (item?.res?.success && detail) {
                  trialDetailsCacheRef.current[item.id] = {
                    planId: detail.planId || null,
                    planSlug: detail.planSlug || null,
                    planName: detail.planName || null,
                    planType: detail.planType || "active",
                    subscriptionStatus: detail.subscriptionStatus || "active",
                    trialStartsAt: detail.trialStartsAt || null,
                    trialEndsAt: detail.trialEndsAt || null,
                    planLimits: detail.planLimits || null,
                    planFeatures: detail.planFeatures || null,
                    seatUsage: detail.seatUsage || null,
                    activatedAt: detail.activatedAt || null,
                    activatedBy: detail.activatedBy || null,
                    trialNotes: detail.trialNotes || "",
                  }
                  updatedAny = true
                }
              })
              if (updatedAny) {
                setAccounts((prev) =>
                  prev.map((acc) => ({
                    ...acc,
                    ...(trialDetailsCacheRef.current[acc.id] || {}),
                  }))
                )
              }
            })
          }
        } else if (accountsRes?.status === 429 || accountsRes?.isRateLimit) {
          setRateLimitWarning("Rate limit reached. Please wait a moment before retrying.")
        }
      }
    } catch (error) {
      if (reqId === activeReqIdRef.current) {
        if (error?.status === 429 || error?.isRateLimit || error?.message?.includes("Too many")) {
          setRateLimitWarning("Rate limit reached. Please wait a moment before retrying.")
        } else {
          console.error("Failed to load accounts:", error)
          setAccountsLoadError(error.message || "Failed to load accounts list")
          toast.error("Failed to load accounts list")
        }
      }
    } finally {
      if (reqId === activeReqIdRef.current) {
        setLoading(false)
        setIsSearching(false)
        setRefreshing(false)
        isAccountsLoadingRef.current = false
      }
    }
  }, [])

  // Initial load of global metrics & subscription plans
  useEffect(() => {
    if (status === "authenticated" && user?.role === "super_admin") {
      loadStats()
      loadPlans()
    }
  }, [status, user?.role, loadStats, loadPlans])

  // Instant or debounced trigger for accounts list
  useEffect(() => {
    if (status === "authenticated" && user?.role === "super_admin") {
      loadAccounts(debouncedSearch, statusFilter, page, false, planFilter)
    }
  }, [status, user?.role, debouncedSearch, statusFilter, page, planFilter, loadAccounts])

  // Complete data refresh (stats, plans, and accounts)
  const refreshAllData = useCallback(async () => {
    setRefreshing(true)
    await Promise.all([
      loadStats(true),
      loadPlans(),
      loadAccounts(debouncedSearch, statusFilter, page, true, planFilter),
    ])
    setRefreshing(false)
  }, [debouncedSearch, statusFilter, page, planFilter, loadStats, loadPlans, loadAccounts])

  const getAccountTrialInfo = useCallback((account) => {
    if (!account) {
      return {
        label: "Custom",
        isTrial: false,
        isExpired: false,
        daysLeft: null,
        badgeClass: "bg-slate-100 text-slate-700 border border-slate-200",
        dotClass: "bg-slate-500",
      }
    }

    if (account.planType !== "trial") {
      const slug = account.planSlug || "custom"
      if (slug === "standard") {
        return {
          label: account.planName || "Standard",
          isTrial: false,
          isExpired: false,
          daysLeft: null,
          badgeClass: "bg-sky-50 text-sky-700 border border-sky-200",
          dotClass: "bg-sky-500",
        }
      }
      if (slug === "professional") {
        return {
          label: account.planName || "Professional",
          isTrial: false,
          isExpired: false,
          daysLeft: null,
          badgeClass: "bg-violet-50 text-violet-700 border border-violet-200",
          dotClass: "bg-violet-500",
        }
      }
      return {
        label: account.planName || "Custom",
        isTrial: false,
        isExpired: false,
        daysLeft: null,
        badgeClass: "bg-emerald-50 text-emerald-700 border border-emerald-200",
        dotClass: "bg-emerald-500",
      }
    }

    const endMs = account.trialEndsAt
      ? new Date(account.trialEndsAt).getTime()
      : 0
    const isExpired =
      account.subscriptionStatus === "expired" ||
      (endMs > 0 && endMs <= Date.now())
    const daysLeft =
      endMs > 0
        ? Math.max(0, Math.ceil((endMs - Date.now()) / (24 * 60 * 60 * 1000)))
        : 0

    if (isExpired) {
      return {
        label: "Trial Expired",
        isTrial: true,
        isExpired: true,
        daysLeft: 0,
        badgeClass: "bg-rose-50 text-rose-700 border border-rose-200",
        dotClass: "bg-rose-500",
      }
    }

    return {
      label: `15d Trial • ${daysLeft}d left`,
      isTrial: true,
      isExpired: false,
      daysLeft,
      badgeClass: "bg-indigo-50 text-indigo-700 border border-indigo-200",
      dotClass: "bg-indigo-500",
    }
  }, [])

  const openTrialModal = useCallback(async (account, defaultAction = "plan") => {
    if (!account) return
    setTrialTargetAccount(account)
    setTrialAction(defaultAction)
    setIsTrialModalOpen(true)

    if ((!account.planType || !account.seatUsage) && account.id) {
      try {
        const res = await apiClient.getSuperAdminAccountById(account.id)
        const detail = res?.data?.account
        if (res?.success && detail) {
          const patch = {
            planId: detail.planId || null,
            planSlug: detail.planSlug || null,
            planName: detail.planName || null,
            planType: detail.planType || "active",
            subscriptionStatus: detail.subscriptionStatus || "active",
            trialStartsAt: detail.trialStartsAt || null,
            trialEndsAt: detail.trialEndsAt || null,
            planLimits: detail.planLimits || null,
            planFeatures: detail.planFeatures || null,
            seatUsage: detail.seatUsage || null,
            activatedAt: detail.activatedAt || null,
            activatedBy: detail.activatedBy || null,
            trialNotes: detail.trialNotes || "",
          }
          trialDetailsCacheRef.current[account.id] = patch
          setTrialTargetAccount((prev) =>
            prev?.id === account.id ? { ...prev, ...patch } : prev
          )
          setAccounts((prev) =>
            prev.map((acc) => (acc.id === account.id ? { ...acc, ...patch } : acc))
          )
        }
      } catch {
        // Non-fatal: modal works with available fields
      }
    }
  }, [])

  const handlePlanModalSuccess = async (updatedAccount) => {
    if (updatedAccount) {
      const targetId = updatedAccount.id || trialTargetAccount?.id
      const patch = {
        status: updatedAccount.status || trialTargetAccount?.status,
        planId: updatedAccount.planId || null,
        planSlug: updatedAccount.planSlug || null,
        planName: updatedAccount.planName || null,
        planType: updatedAccount.planType,
        subscriptionStatus: updatedAccount.subscriptionStatus,
        trialStartsAt: updatedAccount.trialStartsAt || null,
        trialEndsAt: updatedAccount.trialEndsAt || null,
        planLimits: updatedAccount.planLimits || null,
        planFeatures: updatedAccount.planFeatures || null,
        seatUsage: updatedAccount.seatUsage || trialTargetAccount?.seatUsage || null,
        activatedAt: updatedAccount.activatedAt || null,
        activatedBy: updatedAccount.activatedBy || null,
        trialNotes: updatedAccount.trialNotes || "",
      }
      if (targetId) {
        trialDetailsCacheRef.current[targetId] = patch
      }
      setAccounts((prev) =>
        prev.map((acc) =>
          acc.accountId === updatedAccount.accountId || acc.id === targetId
            ? { ...acc, ...patch }
            : acc
        )
      )
      setSelectedAccount((prev) =>
        prev && (prev.accountId === updatedAccount.accountId || prev.id === targetId)
          ? { ...prev, ...patch }
          : prev
      )
    }
    setIsTrialModalOpen(false)
    setTrialTargetAccount(null)
    await Promise.all([
      loadPlans(),
      loadAccounts(debouncedSearch, statusFilter, page, true, planFilter),
    ])
  }

  // Copy helper
  const handleCopy = (text, key) => {
    if (!text) return
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  // Copy full client package
  const copyClientPackage = (pkg) => {
    const text = `🌟 LeadFlow CRM - Client Portal Credentials
🏢 Organization: ${pkg.companyName}
🆔 Tenant ID: ${pkg.accountId}
🌐 Portal URL: ${pkg.portalUrl}
📧 Admin Email: ${pkg.adminEmail}
🔑 Password: ${pkg.password}

Please sign in at the URL above to access your dedicated CRM pipeline.`
    navigator.clipboard.writeText(text)
    setCopiedKey("pkg")
    toast.success("Credentials copied to clipboard!")
    setTimeout(() => setCopiedKey(null), 3000)
  }

  // Validation helper for Indian mobile numbers (10 digits starting with 6-9, handles +91, 0 prefix, spaces)
  const validateMobile = (number, countryCode) => {
    if (!number || !number.trim()) return true // Optional
    let clean = number.trim().replace(/[\s\-+()]/g, "")
    if (countryCode === "IN") {
      if (clean.startsWith("91") && clean.length === 12) {
        clean = clean.slice(2)
      } else if (clean.startsWith("0")) {
        clean = clean.replace(/^0+/, "")
      }
      return /^[6-9]\d{9}$/.test(clean)
    }
    // Generic phone check for other countries: 7 to 15 digits
    return /^\d{7,15}$/.test(clean)
  }

  // Domain sanitization helper (strips protocol, paths, and ports)
  const sanitizeDomain = (domain) => {
    if (!domain || !domain.trim()) return ""
    return domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//i, "")
      .replace(/\/.*$/, "")
      .replace(/:\d+$/, "")
      .trim()
  }

  // Domain format validation helper
  const validateDomain = (domain) => {
    if (!domain || !domain.trim()) return true // Optional
    const clean = sanitizeDomain(domain)
    if (!clean || clean.includes("://") || clean.includes("/") || clean.includes(":") || clean.includes("?")) {
      return false
    }
    return /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(clean)
  }

  // Validate Add Account form fields
  const validateForm = () => {
    const errors = {}
    if (!formData.companyName.trim()) {
      errors.companyName = "Company / Leads Account name is required"
    } else if (formData.companyName.trim().length < 2) {
      errors.companyName = "Company name must be at least 2 characters long"
    }

    if (!formData.displayName.trim()) {
      errors.displayName = "Display name is required"
    } else if (formData.displayName.trim().length < 2) {
      errors.displayName = "Display name must be at least 2 characters long"
    }

    if (!formData.adminName.trim()) {
      errors.adminName = "Account Admin full name is required"
    } else if (formData.adminName.trim().length < 2) {
      errors.adminName = "Account Admin full name must be at least 2 characters long"
    }

    if (!formData.adminEmail.trim()) {
      errors.adminEmail = "Admin email address is required"
    } else {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
      if (!emailRegex.test(formData.adminEmail.trim())) {
        errors.adminEmail = "Please enter a valid email address"
      }
    }

    if (formData.contactNumber.trim()) {
      if (!validateMobile(formData.contactNumber, formData.countryCode)) {
        errors.contactNumber =
          formData.countryCode === "IN"
            ? "Enter a valid 10-digit Indian mobile number (e.g. 9876543210)"
            : "Enter a valid phone number (digits only)"
      }
    }

    if (formData.customDomain.trim()) {
      if (!validateDomain(formData.customDomain)) {
        errors.customDomain = "Invalid domain format. Example: crm.yourcompany.com"
      }
    }

    if (!formData.password) {
      errors.password = "Password is required"
    } else if (formData.password.length < 8) {
      errors.password = "Password must be at least 8 characters long"
    }
    if (!formData.confirmPassword) {
      errors.confirmPassword = "Confirm password is required"
    } else if (formData.password !== formData.confirmPassword) {
      errors.confirmPassword = "Password and Confirm Password do not match"
    }

    const parsedAdmins = Number(formData.maxAdmins)
    if (!Number.isInteger(parsedAdmins) || parsedAdmins < 1) {
      errors.maxAdmins = "Admin Accounts quota must be an integer >= 1"
    }

    const useUnlimitedStaff = formData.planSlug === "custom" && formData.unlimitedStaff
    if (!useUnlimitedStaff) {
      const parsedStaff = Number(formData.maxStaff)
      if (formData.maxStaff === "" || !Number.isInteger(parsedStaff) || parsedStaff < 0) {
        errors.maxStaff = "Staff Accounts quota must be an integer >= 0"
      }
    }

    setFormErrors(errors)
    return Object.keys(errors).length === 0
  }

  // Validate Edit Account form fields
  const validateEditForm = () => {
    const errors = {}
    if (!editFormData.companyName.trim()) {
      errors.companyName = "Company name is required"
    } else if (editFormData.companyName.trim().length < 2) {
      errors.companyName = "Company name must be at least 2 characters long"
    }

    if (!editFormData.displayName.trim()) {
      errors.displayName = "Display name is required"
    } else if (editFormData.displayName.trim().length < 2) {
      errors.displayName = "Display name must be at least 2 characters long"
    }

    if (!editFormData.adminName.trim()) {
      errors.adminName = "Admin full name is required"
    } else if (editFormData.adminName.trim().length < 2) {
      errors.adminName = "Admin full name must be at least 2 characters long"
    }

    if (editFormData.contactNumber.trim()) {
      if (!validateMobile(editFormData.contactNumber, editFormData.countryCode)) {
        errors.contactNumber =
          editFormData.countryCode === "IN"
            ? "Enter a valid 10-digit Indian mobile number (e.g. 9876543210)"
            : "Enter a valid phone number (digits only)"
      }
    }
    if (editFormData.customDomain.trim()) {
      if (!validateDomain(editFormData.customDomain)) {
        errors.customDomain = "Invalid domain format. Example: crm.yourcompany.com"
      }
    }
    if (editFormData.adminPassword && editFormData.adminPassword.trim()) {
      if (editFormData.adminPassword.trim().length < 8) {
        errors.adminPassword = "Password must be at least 8 characters long"
      }
    }
    setEditFormErrors(errors)
    return Object.keys(errors).length === 0
  }

  // Handle Add Account Form Submission
  const handleCreateAccount = async (e) => {
    e.preventDefault()
    setActionError(null)

    if (!validateForm()) {
      toast.error("Please resolve the validation errors")
      return
    }

    let toastId = null
    try {
      setIsSubmitting(true)
      toastId = toast.loading("Creating Leads Account & Admin user...")
      const { confirmPassword, unlimitedStaff, ...payload } = formData
      const isCustomUnlimited = payload.planSlug === "custom" && Boolean(unlimitedStaff)
      payload.maxAdmins = Number(payload.maxAdmins) || 1
      payload.maxStaff = isCustomUnlimited ? null : Math.max(0, Number(payload.maxStaff) || 0)

      // Sanitize custom domain if provided
      if (payload.customDomain) {
        payload.customDomain = sanitizeDomain(payload.customDomain)
      }

      // Normalize Indian mobile number format before sending
      if (payload.countryCode === "IN" && payload.contactNumber) {
        let clean = payload.contactNumber.trim().replace(/[\s\-+()]/g, "")
        if (clean.startsWith("91") && clean.length === 12) clean = clean.slice(2)
        else if (clean.startsWith("0")) clean = clean.replace(/^0+/, "")
        payload.contactNumber = clean
      }

      const response = await apiClient.createSuperAdminAccount(payload)

      if (response.success && response.data) {
        const acc = response.data.account
        const origin = typeof window !== "undefined" ? window.location.origin : ""
        const portalUrl = `${origin}/portal/login?tenant=${acc.accountId}`

        toast.success(`Leads Account "${acc.companyName}" created successfully!`)

        setSuccessMessage({
          accountId: acc.accountId,
          companyName: acc.companyName,
          adminEmail: acc.adminEmail,
          password: payload.password,
          portalUrl,
        })

        // Reset form
        setFormData({
          companyName: "",
          displayName: "",
          adminName: "",
          adminEmail: "",
          countryCode: "IN",
          contactNumber: "",
          password: "",
          confirmPassword: "",
          status: "active",
          customDomain: "",
          logoUrl: "",
          primaryColor: "#4f46e5",
          pageTitle: "",
          planSlug: "standard",
          maxAdmins: 1,
          maxStaff: 4,
          unlimitedStaff: false,
        })
        setShowPassword(false)
        setShowConfirmPassword(false)
        setIsAddModalOpen(false)

        // Seamlessly refresh stats, plans, and accounts
        loadStats()
        loadPlans()
        loadAccounts(debouncedSearch, statusFilter, 1, true, planFilter)
      } else {
        const errMsg = response.error || "Failed to create Leads Account"
        setActionError(errMsg)
        toast.error(errMsg)
      }
    } catch (err) {
      const errMsg = err.message || "Failed to create Leads Account"
      setActionError(errMsg)
      toast.error(errMsg)
    } finally {
      if (toastId) toast.dismiss(toastId)
      setIsSubmitting(false)
    }
  }

  // Open Edit Modal for an Account
  const handleOpenEditModal = (account) => {
    setEditFormData({
      id: account.id || account.accountId,
      companyName: account.companyName || "",
      displayName: account.displayName || "",
      adminName: account.adminName || "",
      adminEmail: account.adminEmail || "",
      adminPassword: "",
      countryCode: "IN",
      contactNumber: account.contactNumber || "",
      customDomain: account.customDomain || "",
      logoUrl: account.logoUrl || "",
      primaryColor: account.primaryColor || "#4f46e5",
      pageTitle: account.pageTitle || "",
    })
    setEditFormErrors({})
    setShowEditPassword(false)
    setIsEditModalOpen(true)
  }

  // Handle Edit Account Form Submission
  const handleUpdateAccount = async (e) => {
    e.preventDefault()
    if (!validateEditForm()) {
      toast.error("Please resolve the validation errors")
      return
    }

    try {
      setIsUpdating(true)
      const toastId = toast.loading("Saving account & white-label settings...")
      const { id, adminEmail, ...payload } = editFormData
      if (!payload.adminPassword || !payload.adminPassword.trim()) {
        delete payload.adminPassword
      } else {
        payload.adminPassword = payload.adminPassword.trim()
      }

      const response = await apiClient.updateSuperAdminAccount(id, payload)
      toast.dismiss(toastId)

      if (response.success) {
        toast.success(`Account "${editFormData.companyName}" updated successfully!`)
        setIsEditModalOpen(false)
        loadStats()
        loadPlans()
        loadAccounts(debouncedSearch, statusFilter, page, true, planFilter)
      } else {
        toast.error(response.error || "Failed to update account")
      }
    } catch (err) {
      toast.error(err.message || "Failed to update account")
    } finally {
      setIsUpdating(false)
    }
  }

  // Handle Account Status Toggle (Activate/Suspend)
  const handleToggleStatus = async () => {
    if (!accountToToggle) return

    const newStatus = accountToToggle.status === "active" ? "suspended" : "active"
    const toastId = toast.loading(`Updating account status to ${newStatus}...`)

    try {
      const response = await apiClient.updateAccountStatus(accountToToggle.id, newStatus)
      toast.dismiss(toastId)
      if (response.success) {
        toast.success(`Account "${accountToToggle.companyName}" is now ${newStatus}!`)
        setIsConfirmSuspendOpen(false)
        setAccountToToggle(null)
        loadStats()
        loadPlans()
        loadAccounts(debouncedSearch, statusFilter, page, true, planFilter)
      } else {
        const errMsg = response.error || "Failed to update status"
        toast.error(errMsg)
      }
    } catch (err) {
      toast.dismiss(toastId)
      const errMsg = err.message || "Failed to update status"
      toast.error(errMsg)
    }
  }

  // Handle Permanent Delete Account (Super Admin only)
  const handleDeleteAccount = async () => {
    if (!accountToDelete) return
    if (deleteConfirmationInput.trim() !== accountToDelete.accountId) {
      toast.error(`Please type the exact Account ID "${accountToDelete.accountId}" to confirm.`)
      return
    }

    setIsDeleting(true)
    const toastId = toast.loading(`Permanently deleting account "${accountToDelete.companyName}"...`)

    try {
      const response = await apiClient.deleteSuperAdminAccount(
        accountToDelete.id || accountToDelete.accountId,
        { confirmAccountId: deleteConfirmationInput.trim() }
      )
      toast.dismiss(toastId)
      if (response.success) {
        toast.success(`Account "${accountToDelete.companyName}" (${accountToDelete.accountId}) deleted successfully!`)
        if (typeof window !== "undefined") {
          const activeLocalTenant = localStorage.getItem("leadflow_active_tenant")
          if (activeLocalTenant === accountToDelete.accountId) {
            localStorage.removeItem("leadflow_active_tenant")
          }
        }
        setIsConfirmDeleteOpen(false)
        setAccountToDelete(null)
        setDeleteConfirmationInput("")
        loadStats()
        loadPlans()
        loadAccounts(debouncedSearch, statusFilter, page, true, planFilter)
      } else {
        const errMsg = response.error || "Failed to delete account"
        toast.error(errMsg)
      }
    } catch (err) {
      toast.dismiss(toastId)
      const errMsg = err.message || "Failed to delete account"
      toast.error(errMsg)
    } finally {
      setIsDeleting(false)
    }
  }

  // Compute filtered & paginated records
  const isPlanFiltering = planFilter !== "all"
  const filteredAccounts = isPlanFiltering
    ? accounts.filter((acc) => matchesPlanFilter(acc, planFilter))
    : accounts
  const effectiveTotalCount = isPlanFiltering ? filteredAccounts.length : totalAccountsCount
  const effectiveTotalPages = isPlanFiltering
    ? Math.max(1, Math.ceil(filteredAccounts.length / 10))
    : Math.max(1, totalPages)
  const displayedAccounts = isPlanFiltering
    ? filteredAccounts.slice((page - 1) * 10, page * 10)
    : filteredAccounts
  const startRecord = effectiveTotalCount === 0 ? 0 : (page - 1) * 10 + 1
  const endRecord = Math.min(page * 10, effectiveTotalCount)
  const summaryPlans =
    plans.length > 0
      ? plans
      : FALLBACK_PLANS.map((fallbackPlan) => ({
          ...fallbackPlan,
          tenantCount: accounts.filter((acc) => matchesPlanFilter(acc, fallbackPlan.slug)).length,
        }))

  return (
    <div className="space-y-4 animate-in fade-in duration-200">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-2.5 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Leads Accounts</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage customer accounts, tenant administrators, and white-label branding
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={() => refreshAllData()}
            disabled={refreshing}
            className="inline-flex items-center space-x-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 shadow-2xs transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>

          <button
            onClick={() => {
              setFormData({
                companyName: "",
                displayName: "",
                adminName: "",
                adminEmail: "",
                countryCode: "IN",
                contactNumber: "",
                password: "",
                confirmPassword: "",
                status: "active",
                customDomain: "",
                logoUrl: "",
                primaryColor: "#4f46e5",
                pageTitle: "",
                planSlug: "standard",
                maxAdmins: 1,
                maxStaff: 4,
                unlimitedStaff: false,
              })
              setFormErrors({})
              setActionError(null)
              setIsAddModalOpen(true)
            }}
            className="inline-flex items-center space-x-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Leads Account</span>
          </button>
        </div>
      </div>

      {/* Success Notification Banner when Account is created */}
      {successMessage && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 shadow-2xs space-y-3 animate-in fade-in">
          <div className="flex items-start justify-between">
            <div className="flex items-start space-x-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 mt-0.5 shrink-0" />
              <div>
                <h4 className="text-sm font-bold text-emerald-950">
                  Leads Account & Client Portal Provisioned Successfully!
                </h4>
                <p className="text-xs text-emerald-800 mt-0.5">
                  Account <strong>{successMessage.companyName}</strong> is active. You can share these credentials with the client:
                </p>
              </div>
            </div>
            <button
              onClick={() => setSuccessMessage(null)}
              className="text-emerald-500 hover:text-emerald-800 p-1 rounded-lg cursor-pointer"
              aria-label="Dismiss banner"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs bg-white p-3.5 rounded-lg border border-emerald-200">
            <div>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Dedicated Client Portal URL
              </span>
              <div className="flex items-center space-x-2 mt-1">
                <a
                  href={successMessage.portalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline truncate max-w-[260px] flex items-center space-x-1"
                >
                  <span>{successMessage.portalUrl}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                </a>
                <button
                  onClick={() => handleCopy(successMessage.portalUrl, "success-url")}
                  className="text-slate-400 hover:text-indigo-600 cursor-pointer p-0.5"
                  title="Copy URL"
                >
                  {copiedKey === "success-url" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                Account ID & Admin Email
              </span>
              <p className="font-mono text-xs text-slate-800 mt-1">
                ID: <span className="font-semibold text-indigo-700">{successMessage.accountId}</span> | Email: <span className="font-semibold">{successMessage.adminEmail}</span>
              </p>
            </div>

            <div className="md:col-span-2 pt-2 border-t border-emerald-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center space-x-2">
                <span className="text-slate-500 text-xs font-medium">Configured Password:</span>
                <span className="font-mono font-bold bg-slate-100 px-2.5 py-0.5 rounded text-slate-800 text-xs">
                  {successMessage.password}
                </span>
              </div>

              <div className="flex items-center space-x-2">
                <button
                  onClick={() => copyClientPackage(successMessage)}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-xs transition-colors cursor-pointer"
                >
                  {copiedKey === "pkg" ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedKey === "pkg" ? "Copied!" : "Copy Full Client Package"}</span>
                </button>

                <a
                  href={successMessage.portalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center space-x-1 px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg border border-indigo-200 transition-colors"
                >
                  <span>Open Portal</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Graceful Rate Limit Notification Banner */}
      {rateLimitWarning && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 flex items-center justify-between text-amber-800 text-xs animate-in fade-in">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{rateLimitWarning}</span>
          </div>
          <button
            onClick={() => setRateLimitWarning(null)}
            className="text-amber-600 hover:text-amber-800 p-1"
            title="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 4 Compact Summary Cards (Full Dataset Metrics) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Total Accounts */}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Total Accounts
            </p>
            <h3 className="text-xl font-bold text-slate-900 mt-1">{stats.totalAccounts}</h3>
          </div>
          <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Building2 className="w-5 h-5" />
          </div>
        </div>

        {/* Card 2: Active Accounts */}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Active Accounts
            </p>
            <h3 className="text-xl font-bold text-emerald-600 mt-1">{stats.activeAccounts}</h3>
          </div>
          <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>

        {/* Card 3: Suspended Accounts */}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Suspended Accounts
            </p>
            <h3 className="text-xl font-bold text-amber-600 mt-1">{stats.suspendedAccounts}</h3>
          </div>
          <div className="w-10 h-10 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" />
          </div>
        </div>

        {/* Card 4: Account Admins */}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Account Admins
            </p>
            <h3 className="text-xl font-bold text-slate-900 mt-1">{stats.totalAdmins}</h3>
          </div>
          <div className="w-10 h-10 rounded-lg bg-purple-50 text-purple-600 flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Subscription Plan Overview Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {summaryPlans.map((plan) => {
          const isFilterActive = planFilter === plan.slug
          const featurePills = FEATURE_META.filter((f) => Boolean(plan.features?.[f.key]))
          return (
            <button
              key={plan.slug}
              type="button"
              onClick={() => {
                setPlanFilter((prev) => (prev === plan.slug ? "all" : plan.slug))
                setPage(1)
              }}
              className={`text-left bg-white p-4 rounded-xl border transition-all cursor-pointer shadow-2xs ${
                isFilterActive
                  ? "border-indigo-600 ring-2 ring-indigo-600/20"
                  : "border-slate-200 hover:border-slate-300"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">{plan.name}</h3>
                    {isFilterActive && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                        Filtered
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-semibold text-indigo-700 mt-0.5">
                    {plan.priceMonthly !== null &&
                    plan.priceMonthly !== undefined &&
                    Number(plan.priceMonthly) > 0
                      ? `₹${Number(plan.priceMonthly).toLocaleString("en-IN")}/user`
                      : "Custom Pricing"}
                    {plan.billingNote ? (
                      <span className="text-slate-400 font-normal"> • {plan.billingNote}</span>
                    ) : null}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className="text-lg font-bold text-slate-900 block leading-none">
                    {Number(plan.tenantCount ?? 0)}
                  </span>
                  <span className="text-[10px] font-medium text-slate-500">active tenants</span>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {featurePills.slice(0, 4).map((feat) => (
                  <span
                    key={feat.key}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-50 border border-slate-200/80 text-[10px] font-medium text-slate-700"
                  >
                    <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                    <span>{feat.label}</span>
                  </span>
                ))}
                {featurePills.length > 4 && (
                  <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10px] font-semibold">
                    +{featurePills.length - 4} more
                  </span>
                )}
              </div>
            </button>
          )
        })}
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-col lg:flex-row items-center justify-between gap-3">
        <div className="relative w-full lg:w-96">
          {isSearching ? (
            <RefreshCw className="w-4 h-4 text-indigo-600 animate-spin absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          ) : (
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          )}
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by company, ID, admin email, domain..."
            className="w-full pl-9 pr-8 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white transition-colors"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => {
                setSearchInput("")
                setDebouncedSearch("")
                setPage(1)
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 rounded cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto justify-end">
          <div className="flex items-center space-x-2">
            <Layers className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-xs text-slate-500 font-medium">Plan:</span>
            <select
              value={planFilter}
              onChange={(e) => {
                setPlanFilter(e.target.value)
                setPage(1)
              }}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-600 cursor-pointer"
            >
              <option value="all">All Plans</option>
              <option value="trial">Trial</option>
              <option value="standard">Standard</option>
              <option value="professional">Professional</option>
              <option value="custom">Custom</option>
            </select>
          </div>

          <div className="flex items-center space-x-2">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-xs text-slate-500 font-medium">Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-600 cursor-pointer"
            >
              <option value="all">All Accounts</option>
              <option value="active">Active Only</option>
              <option value="suspended">Suspended Only</option>
            </select>
          </div>
        </div>
      </div>

      {/* Leads Accounts Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4 sm:px-6">Company / Account Name</th>
                <th className="py-3 px-4">Account ID</th>
                <th className="py-3 px-4">Account Admin</th>
                <th className="py-3 px-4">Admin Email</th>
                <th className="py-3 px-4">Custom Domain / Portal</th>
                <th className="py-3 px-4">Plan &amp; Seat Quotas</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Created Date</th>
                <th className="py-3 px-4 sm:px-6 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                      <span>Loading Leads Accounts...</span>
                    </div>
                  </td>
                </tr>
              ) : accountsLoadError ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <AlertTriangle className="w-8 h-8 text-rose-500" />
                      <p className="font-bold text-slate-800">Failed to Load Leads Accounts</p>
                      <p className="text-xs text-rose-600 max-w-sm">{accountsLoadError}</p>
                      <button
                        type="button"
                        onClick={() => loadAccounts(debouncedSearch, statusFilter, page, true, planFilter)}
                        className="mt-2 inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Retry</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ) : displayedAccounts.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <Building2 className="w-8 h-8 text-slate-300" />
                      <p className="font-medium text-slate-700">No Leads Accounts Found</p>
                      <p className="text-xs text-slate-400">
                        {debouncedSearch || statusFilter !== "all" || planFilter !== "all"
                          ? "Try adjusting your search query, plan filter, or status filter."
                          : "Get started by clicking 'Add Leads Account'."}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                displayedAccounts.map((account) => (
                  <tr key={account.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4 sm:px-6">
                      <div className="font-semibold text-slate-900">{account.companyName}</div>
                      <div className="text-[11px] text-slate-400">{account.displayName}</div>
                    </td>

                    <td className="py-3 px-4">
                      <div className="inline-flex items-center space-x-1.5 font-mono text-[11px] bg-slate-100 px-2 py-0.5 rounded text-slate-700">
                        <span>{account.accountId}</span>
                        <button
                          onClick={() => handleCopy(account.accountId, account.id)}
                          title="Copy Account ID"
                          className="text-slate-400 hover:text-indigo-600 cursor-pointer"
                        >
                          {copiedKey === account.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </td>

                    <td className="py-3 px-4 font-medium text-slate-800">
                      {account.adminName}
                    </td>

                    <td className="py-3 px-4 text-slate-600 font-mono text-[11px]">
                      {account.adminEmail}
                    </td>

                    <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                      {account.customDomain ? (
                        <div className="flex flex-col space-y-1">
                          {(() => {
                            const domainUrl = buildCustomDomainUrl(account.customDomain)
                            const isDomainVerified = account.domainStatus === "verified" || account.domainStatus === "active"
                            return (
                              <>
                                <div className="flex items-center space-x-1">
                                  {domainUrl ? (
                                    <a
                                      href={domainUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="group/domain inline-flex items-center space-x-1 font-mono font-medium text-indigo-600 hover:text-indigo-800 hover:underline text-[11px] truncate max-w-[150px] transition-colors"
                                      title={`Open ${domainUrl} in new tab`}
                                    >
                                      <Globe className="w-3 h-3 text-indigo-600 shrink-0 group-hover/domain:scale-110 transition-transform" />
                                      <span className="truncate">{account.customDomain}</span>
                                      <ExternalLink className="w-2.5 h-2.5 text-slate-400 group-hover/domain:text-indigo-600 shrink-0" />
                                    </a>
                                  ) : (
                                    <div className="flex items-center space-x-1">
                                      <Globe className="w-3 h-3 text-slate-400 shrink-0" />
                                      <span className="font-mono font-medium text-slate-800 text-[11px] truncate max-w-[130px]">
                                        {account.customDomain}
                                      </span>
                                    </div>
                                  )}
                                </div>
                                {isDomainVerified ? (
                                  <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[9px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 w-fit">
                                    <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                                    <span>Verified</span>
                                  </span>
                                ) : (
                                  <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-medium bg-amber-50 text-amber-700 border border-amber-200 w-fit">
                                      Pending DNS
                                    </span>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        handleVerifyDomain(account.id || account.accountId)
                                      }}
                                      disabled={verifyingDomainId === (account.id || account.accountId)}
                                      className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[9px] font-medium bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 transition-colors disabled:opacity-50 cursor-pointer"
                                      title="Re-verify DNS CNAME / A-Record resolution"
                                    >
                                      <RefreshCw className={`w-2.5 h-2.5 ${verifyingDomainId === (account.id || account.accountId) ? "animate-spin" : ""}`} />
                                      <span>Verify DNS</span>
                                    </button>
                                  </div>
                                )}
                              </>
                            )
                          })()}
                        </div>
                      ) : (
                        <div className="flex items-center space-x-1.5">
                          <Link
                            href={`/portal/login?tenant=${account.accountId}`}
                            target="_blank"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center space-x-1 text-[11px] font-mono text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded border border-indigo-200/80 transition-colors"
                            title="Open Client Portal in New Tab"
                          >
                            <span className="truncate max-w-[90px]">/portal?tenant={account.accountId}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </Link>
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4">
                      {(() => {
                        const trialInfo = getAccountTrialInfo(account)
                        const activeAdmins = Number(account.seatUsage?.activeAdmins ?? 0)
                        const activeStaff = Number(account.seatUsage?.activeStaff ?? 0)
                        const rawMaxAdmins = account.planLimits?.maxAdmins
                        const rawMaxStaff = account.planLimits?.maxStaff
                        const maxAdminsLabel =
                          rawMaxAdmins === null || rawMaxAdmins === undefined
                            ? account.planType === "trial"
                              ? "1"
                              : "∞"
                            : String(rawMaxAdmins)
                        const maxStaffLabel =
                          rawMaxStaff === null || rawMaxStaff === undefined
                            ? account.planType === "trial"
                              ? "0"
                              : "∞"
                            : String(rawMaxStaff)
                        return (
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide ${trialInfo.badgeClass}`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full mr-1.5 ${trialInfo.dotClass}`}
                              />
                              {trialInfo.label}
                            </span>
                            <div className="text-[10px] font-mono text-slate-600 leading-tight space-y-0.5">
                              <div>
                                Admins: <strong className="text-slate-800">{activeAdmins}</strong> / {maxAdminsLabel}
                              </div>
                              <div>
                                Staff: <strong className="text-slate-800">{activeStaff}</strong> / {maxStaffLabel}
                              </div>
                            </div>
                            {trialInfo.isTrial && account.trialEndsAt && (
                              <span className="text-[10px] text-slate-400">
                                Ends{" "}
                                {new Date(account.trialEndsAt).toLocaleDateString(undefined, {
                                  month: "short",
                                  day: "numeric",
                                })}
                              </span>
                            )}
                          </div>
                        )
                      })()}
                    </td>

                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide uppercase ${
                          account.status === "active"
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-amber-50 text-amber-700 border border-amber-200"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full mr-1.5 ${
                            account.status === "active" ? "bg-emerald-500" : "bg-amber-500"
                          }`}
                        />
                        {account.status}
                      </span>
                    </td>

                    <td className="py-3 px-4 text-slate-500 text-[11px]">
                      {new Date(account.createdAt).toLocaleDateString(undefined, {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                      })}
                    </td>

                    <td className="py-3 px-4 sm:px-6 text-right space-x-1.5 whitespace-nowrap">
                      {/* Access Tenant CRM */}
                      {account.status === "active" && (
                        <button
                          type="button"
                          onClick={() => handleAccessTenant(account)}
                          className="inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors cursor-pointer"
                          title="Enter CRM Pipeline for this tenant"
                        >
                          <ExternalLink className="w-3 h-3 text-emerald-600" />
                          <span>Access CRM</span>
                        </button>
                      )}

                      {/* Upgrade / Assign Plan & Manage Quotas */}
                      {(() => {
                        const trialInfo = getAccountTrialInfo(account)
                        return (
                          <button
                            type="button"
                            onClick={() => openTrialModal(account, "plan")}
                            className={`inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-semibold border rounded-md transition-colors cursor-pointer ${
                              trialInfo.isExpired
                                ? "text-rose-700 bg-rose-50 border-rose-200 hover:bg-rose-100"
                                : trialInfo.isTrial
                                  ? "text-violet-700 bg-violet-50 border-violet-200 hover:bg-violet-100"
                                  : "text-indigo-700 bg-indigo-50/70 border-indigo-200 hover:bg-indigo-100"
                            }`}
                            title={
                              trialInfo.isTrial
                                ? "Upgrade trial or assign subscription plan & seats"
                                : "Manage subscription plan, seat quotas & feature overrides"
                            }
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>{trialInfo.isTrial ? "Upgrade / Assign Plan" : "Manage Plan & Seats"}</span>
                          </button>
                        )
                      })()}

                      {/* View Details */}
                      <button
                        onClick={() => {
                          setSelectedAccount(account)
                          setIsDetailsModalOpen(true)
                        }}
                        className="inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                        title="View Account Details & White-Label"
                      >
                        <Eye className="w-3 h-3 text-slate-500" />
                        <span>Details</span>
                      </button>

                      {/* Edit Account & White-Label */}
                      <button
                        onClick={() => handleOpenEditModal(account)}
                        className="inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 transition-colors cursor-pointer"
                        title="Edit Account & Branding"
                      >
                        <Edit2 className="w-3 h-3 text-indigo-600" />
                        <span>Edit</span>
                      </button>

                      {/* Activate / Suspend with Confirmation */}
                      {account.status === "active" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setAccountToToggle(account)
                            setIsConfirmSuspendOpen(true)
                          }}
                          className="inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 transition-colors cursor-pointer"
                          title="Suspend Tenant Account"
                        >
                          <AlertTriangle className="w-3 h-3 text-amber-600" />
                          <span>Suspend</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setAccountToToggle(account)
                            setIsConfirmSuspendOpen(true)
                          }}
                          className="inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors cursor-pointer"
                          title="Activate Tenant Account"
                        >
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          <span>Activate</span>
                        </button>
                      )}

                      {/* Delete Account (Super Admin only) */}
                      <button
                        type="button"
                        onClick={() => {
                          setAccountToDelete(account)
                          setDeleteConfirmationInput("")
                          setIsConfirmDeleteOpen(true)
                        }}
                        className="inline-flex items-center space-x-1 px-2.5 py-1 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-md hover:bg-rose-100 transition-colors cursor-pointer"
                        title="Permanently Delete Tenant Account & Data"
                      >
                        <Trash2 className="w-3 h-3 text-rose-600" />
                        <span>Delete</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Section 3: Pagination Controls (Max 10 per page) */}
        <div className="p-3.5 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <div>
            Showing {startRecord}–{endRecord} of {effectiveTotalCount} accounts
          </div>

          <div className="flex items-center space-x-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center space-x-1 px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>

            <span className="px-3 py-1 font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg">
              Page {page} of {effectiveTotalPages}
            </span>

            <button
              disabled={page >= effectiveTotalPages}
              onClick={() => setPage((p) => Math.min(effectiveTotalPages, p + 1))}
              className="inline-flex items-center space-x-1 px-3 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition-colors cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* --- MODAL 1: Add Leads Account Form (Sections A & B + White-Label) --- */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full my-8 overflow-hidden">
            <div className="h-14 px-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center space-x-2 font-semibold text-slate-900 text-sm">
                <Building2 className="w-4 h-4 text-indigo-600" />
                <span>Add New Leads Account</span>
              </div>
              <button
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateAccount} className="p-6 space-y-6 max-h-[80vh] overflow-y-auto">
              {actionError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{actionError}</span>
                </div>
              )}

              {/* Section A: Account & White-Label Information */}
              <div className="space-y-4">
                <div className="flex items-center space-x-2 pb-2 border-b border-slate-100">
                  <Building2 className="w-4 h-4 text-indigo-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Section A: Account & White-Label Information
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Company Name */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Company / Leads Account Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Apex Dynamics Ltd"
                      value={formData.companyName}
                      onChange={(e) => setFormData({ ...formData, companyName: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                    />
                    {formErrors.companyName && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.companyName}</p>
                    )}
                  </div>

                  {/* Display Name */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Display Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Apex Dynamics"
                      value={formData.displayName}
                      onChange={(e) => setFormData({ ...formData, displayName: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                    />
                    {formErrors.displayName && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.displayName}</p>
                    )}
                  </div>

                  {/* Custom Domain (Optional) */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Custom Domain (Optional)
                    </label>
                    <div className="relative">
                      <Globe className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        placeholder="crm.yourcompany.com"
                        value={formData.customDomain}
                        onChange={(e) => setFormData({ ...formData, customDomain: e.target.value })}
                        className="w-full text-xs pl-8 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                      />
                    </div>
                    {formErrors.customDomain && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.customDomain}</p>
                    )}
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      Pending DNS CNAME pointing to <code className="font-mono">cname.vercel-dns.com</code>
                    </p>
                  </div>

                  {/* Logo URL (Optional) */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Logo URL (Optional)
                    </label>
                    <input
                      type="url"
                      placeholder="https://example.com/logo.png"
                      value={formData.logoUrl}
                      onChange={(e) => setFormData({ ...formData, logoUrl: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                    />
                  </div>

                  {/* Primary Brand Colour */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Primary Brand Colour
                    </label>
                    <div className="flex items-center space-x-2">
                      <input
                        type="color"
                        value={formData.primaryColor}
                        onChange={(e) => setFormData({ ...formData, primaryColor: e.target.value })}
                        className="w-8 h-8 rounded border border-slate-300 cursor-pointer p-0.5 bg-white"
                      />
                      <input
                        type="text"
                        value={formData.primaryColor}
                        onChange={(e) => setFormData({ ...formData, primaryColor: e.target.value })}
                        placeholder="#4f46e5"
                        className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-mono"
                      />
                    </div>
                  </div>

                  {/* Account Status */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Initial Status
                    </label>
                    <select
                      value={formData.status}
                      onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    >
                      <option value="active">Active (Default)</option>
                      <option value="suspended">Suspended</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Section B: Account Admin Information */}
              <div className="space-y-4">
                <div className="flex items-center space-x-2 pb-2 border-b border-slate-100">
                  <Users className="w-4 h-4 text-indigo-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Section B: Account Admin Information
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Admin Name */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Admin Full Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Sarah Jenkins"
                      value={formData.adminName}
                      onChange={(e) => setFormData({ ...formData, adminName: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                    />
                    {formErrors.adminName && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.adminName}</p>
                    )}
                  </div>

                  {/* Admin Email */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Admin Email <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="email"
                      required
                      placeholder="admin@apexdynamics.com"
                      value={formData.adminEmail}
                      onChange={(e) => setFormData({ ...formData, adminEmail: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                    />
                    {formErrors.adminEmail && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.adminEmail}</p>
                    )}
                  </div>

                  {/* Mobile Number with Indian / Global Rule */}
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Mobile Number (Validated)
                    </label>
                    <div className="flex space-x-2">
                      <select
                        value={formData.countryCode}
                        onChange={(e) => setFormData({ ...formData, countryCode: e.target.value })}
                        className="text-xs bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-600"
                      >
                        <option value="IN">🇮🇳 India (+91)</option>
                        <option value="US">🇺🇸 USA / Canada (+1)</option>
                        <option value="UK">🇬🇧 UK (+44)</option>
                        <option value="OTHER">🌐 Other</option>
                      </select>
                      <input
                        type="text"
                        placeholder={formData.countryCode === "IN" ? "10-digit mobile (e.g. 9876543210)" : "Phone number"}
                        value={formData.contactNumber}
                        onChange={(e) => setFormData({ ...formData, contactNumber: e.target.value })}
                        className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-mono"
                      />
                    </div>
                    {formErrors.contactNumber && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.contactNumber}</p>
                    )}
                  </div>

                  {/* Password */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Password <span className="text-red-500">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? "text" : "password"}
                        required
                        placeholder="Min. 8 characters"
                        value={formData.password}
                        onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                        className="w-full text-xs pl-3 pr-8 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none cursor-pointer"
                        title={showPassword ? "Hide password" : "Show password"}
                      >
                        {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    {formErrors.password && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.password}</p>
                    )}
                  </div>

                  {/* Confirm Password */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Confirm Password <span className="text-red-500">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type={showConfirmPassword ? "text" : "password"}
                        required
                        placeholder="Re-enter password"
                        value={formData.confirmPassword}
                        onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                        className="w-full text-xs pl-3 pr-8 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none cursor-pointer"
                        title={showConfirmPassword ? "Hide password" : "Show password"}
                      >
                        {showConfirmPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    {formErrors.confirmPassword && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.confirmPassword}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Section C: Subscription Plan & Seat Quotas */}
              <div className="space-y-4">
                <div className="flex items-center space-x-2 pb-2 border-b border-slate-100">
                  <Layers className="w-4 h-4 text-indigo-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Section C: Subscription Plan &amp; Seat Quotas
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Subscription Plan
                    </label>
                    <select
                      value={formData.planSlug}
                      onChange={(e) => {
                        const nextSlug = e.target.value
                        setFormData((prev) => ({
                          ...prev,
                          planSlug: nextSlug,
                          unlimitedStaff: nextSlug === "custom" ? prev.unlimitedStaff : false,
                        }))
                      }}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    >
                      <option value="standard">Standard (₹500/user)</option>
                      <option value="professional">Professional (₹1,000/user)</option>
                      <option value="custom">Custom (Enterprise)</option>
                    </select>
                  </div>

                  <div>
                    <label className="flex items-center gap-1 text-xs font-semibold text-slate-700 mb-1">
                      <Shield className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Admin Accounts</span>
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      required
                      value={formData.maxAdmins}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          maxAdmins: e.target.value === "" ? "" : Number(e.target.value),
                        })
                      }
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-semibold"
                    />
                    {formErrors.maxAdmins && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.maxAdmins}</p>
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-slate-700">
                        Staff Accounts
                      </label>
                      {formData.planSlug === "custom" && (
                        <label className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={formData.unlimitedStaff}
                            onChange={(e) =>
                              setFormData({ ...formData, unlimitedStaff: e.target.checked })
                            }
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span>Unlimited Staff</span>
                        </label>
                      )}
                    </div>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      disabled={formData.planSlug === "custom" && formData.unlimitedStaff}
                      required={!(formData.planSlug === "custom" && formData.unlimitedStaff)}
                      placeholder={
                        formData.planSlug === "custom" && formData.unlimitedStaff
                          ? "Unlimited"
                          : "e.g. 4"
                      }
                      value={
                        formData.planSlug === "custom" && formData.unlimitedStaff
                          ? ""
                          : formData.maxStaff
                      }
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          maxStaff: e.target.value === "" ? "" : Number(e.target.value),
                        })
                      }
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-semibold"
                    />
                    {formErrors.maxStaff && (
                      <p className="text-[11px] text-red-600 mt-1">{formErrors.maxStaff}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Informational Guidance */}
              <div className="text-[11px] text-slate-500 bg-slate-50 p-3 rounded-lg border border-slate-200 flex items-start space-x-2">
                <Lock className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
                <span>
                  The Admin will log in using this email and password. Passwords are securely hashed with bcrypt. A dedicated client portal path (<code className="font-mono text-indigo-700">/portal/login?tenant=...</code>) is automatically generated.
                </span>
              </div>

              {/* Modal Buttons */}
              <div className="pt-4 border-t border-slate-100 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm disabled:opacity-50 transition-colors cursor-pointer flex items-center space-x-1.5"
                >
                  {isSubmitting ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Creating Account...</span>
                    </>
                  ) : (
                    <span>Create Leads Account</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- MODAL 2: Edit Account & White-Label Settings --- */}
      {isEditModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-xl w-full my-8 overflow-hidden">
            <div className="h-14 px-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center space-x-2 font-semibold text-slate-900 text-sm">
                <Edit2 className="w-4 h-4 text-indigo-600" />
                <span>Edit Account & White-Label Settings</span>
              </div>
              <button
                onClick={() => setIsEditModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateAccount} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Company Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={editFormData.companyName}
                    onChange={(e) => setEditFormData({ ...editFormData, companyName: e.target.value })}
                    className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                  />
                  {editFormErrors.companyName && (
                    <p className="text-[11px] text-red-600 mt-1">{editFormErrors.companyName}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Display Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={editFormData.displayName}
                    onChange={(e) => setEditFormData({ ...editFormData, displayName: e.target.value })}
                    className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                  />
                  {editFormErrors.displayName && (
                    <p className="text-[11px] text-red-600 mt-1">{editFormErrors.displayName}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Admin Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={editFormData.adminName}
                    onChange={(e) => setEditFormData({ ...editFormData, adminName: e.target.value })}
                    className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                  />
                  {editFormErrors.adminName && (
                    <p className="text-[11px] text-red-600 mt-1">{editFormErrors.adminName}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Contact Number
                  </label>
                  <input
                    type="text"
                    placeholder="10-digit mobile"
                    value={editFormData.contactNumber}
                    onChange={(e) => setEditFormData({ ...editFormData, contactNumber: e.target.value })}
                    className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 font-mono"
                  />
                  {editFormErrors.contactNumber && (
                    <p className="text-[11px] text-red-600 mt-1">{editFormErrors.contactNumber}</p>
                  )}
                </div>
              </div>

              {/* White-Label Settings Section */}
              <div className="pt-3 border-t border-slate-100 space-y-3">
                <div className="flex items-center space-x-2">
                  <Palette className="w-4 h-4 text-indigo-600" />
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    White-Label Customization
                  </h4>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Custom Domain
                    </label>
                    <input
                      type="text"
                      placeholder="crm.yourbrand.com"
                      value={editFormData.customDomain}
                      onChange={(e) => setEditFormData({ ...editFormData, customDomain: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                    {editFormErrors.customDomain && (
                      <p className="text-[11px] text-red-600 mt-1">{editFormErrors.customDomain}</p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Browser Page Title
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Apex CRM Portal"
                      value={editFormData.pageTitle}
                      onChange={(e) => setEditFormData({ ...editFormData, pageTitle: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Logo URL
                    </label>
                    <input
                      type="url"
                      placeholder="https://example.com/logo.png"
                      value={editFormData.logoUrl}
                      onChange={(e) => setEditFormData({ ...editFormData, logoUrl: e.target.value })}
                      className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Brand Primary Colour
                    </label>
                    <div className="flex items-center space-x-2">
                      <input
                        type="color"
                        value={editFormData.primaryColor}
                        onChange={(e) => setEditFormData({ ...editFormData, primaryColor: e.target.value })}
                        className="w-8 h-8 rounded border border-slate-300 cursor-pointer p-0.5 bg-white"
                      />
                      <input
                        type="text"
                        value={editFormData.primaryColor}
                        onChange={(e) => setEditFormData({ ...editFormData, primaryColor: e.target.value })}
                        className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 font-mono"
                      />
                    </div>
                  </div>
                </div>

                {/* DNS Notice */}
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-[11px] leading-relaxed">
                  <strong>Notice on Domain Activation:</strong> Custom domain activation remains pending until DNS configuration is verified. Add a <code>CNAME</code> record pointing to <code>cname.vercel-dns.com</code> in your DNS provider.
                </div>
              </div>

              {/* Optional Admin Password Reset */}
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <div className="flex items-center space-x-2">
                  <Lock className="w-4 h-4 text-indigo-600" />
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Reset Admin Password (Optional)
                  </h4>
                </div>
                <p className="text-[11px] text-slate-500">
                  Leave blank to keep current password. Enter 8+ characters to set a new password for <span className="font-semibold text-slate-700">{editFormData.adminEmail || "tenant admin"}</span>.
                </p>
                <div className="max-w-sm">
                  <div className="relative">
                    <input
                      type={showEditPassword ? "text" : "password"}
                      placeholder="Enter new admin password"
                      value={editFormData.adminPassword}
                      onChange={(e) => setEditFormData({ ...editFormData, adminPassword: e.target.value })}
                      className="w-full text-xs px-3 py-2 pr-9 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEditPassword(!showEditPassword)}
                      className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                      title={showEditPassword ? "Hide password" : "Show password"}
                    >
                      {showEditPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {editFormErrors.adminPassword && (
                    <p className="text-[11px] text-red-600 mt-1">{editFormErrors.adminPassword}</p>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdating}
                  className="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm disabled:opacity-50 transition-colors cursor-pointer flex items-center space-x-1.5"
                >
                  {isUpdating ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Saving Changes...</span>
                    </>
                  ) : (
                    <span>Save Changes</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- MODAL 3: Account Details View + White-Label Summary --- */}
      {isDetailsModalOpen && selectedAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-lg w-full my-8 overflow-hidden">
            <div className="h-14 px-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center space-x-2 font-semibold text-slate-900 text-sm">
                <Info className="w-4 h-4 text-indigo-600" />
                <span>Account Details: {selectedAccount.companyName}</span>
              </div>
              <button
                onClick={() => setIsDetailsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/80">
                  <span className="text-slate-400 block text-[10px] font-semibold uppercase">
                    Account / Company
                  </span>
                  <p className="font-semibold text-slate-800 text-sm mt-0.5">
                    {selectedAccount.companyName}
                  </p>
                  <p className="text-[11px] text-slate-500">{selectedAccount.displayName}</p>
                </div>

                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/80">
                  <span className="text-slate-400 block text-[10px] font-semibold uppercase">
                    Tenant ID
                  </span>
                  <p className="font-mono font-semibold text-indigo-700 text-sm mt-0.5">
                    {selectedAccount.accountId}
                  </p>
                  <span className="text-[10px] text-slate-400">Isolated database partition</span>
                </div>
              </div>

              {/* Dedicated Client Portal Link */}
              <div className="bg-indigo-50/70 border border-indigo-200/80 rounded-xl p-3.5 space-y-1.5">
                <span className="text-slate-500 block text-[10px] font-semibold uppercase tracking-wider">
                  Client CRM Portal URL
                </span>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-indigo-700 text-xs truncate">
                    {origin ? `${origin}/portal/login?tenant=${selectedAccount.accountId}` : `/portal/login?tenant=${selectedAccount.accountId}`}
                  </span>
                  <div className="flex items-center space-x-1 shrink-0">
                    <button
                      onClick={() => {
                        const origin = typeof window !== "undefined" ? window.location.origin : ""
                        handleCopy(`${origin}/portal/login?tenant=${selectedAccount.accountId}`, `modal-url`)
                      }}
                      className="p-1 text-slate-500 hover:text-indigo-600 rounded cursor-pointer"
                      title="Copy Portal Link"
                    >
                      {copiedKey === "modal-url" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    <a
                      href={`/portal/login?tenant=${selectedAccount.accountId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1 text-indigo-600 hover:text-indigo-800 rounded cursor-pointer"
                      title="Launch Portal"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              </div>

              {/* White-Label Settings Summary */}
              <div className="border border-slate-200 rounded-xl p-4 space-y-2">
                <div className="flex items-center space-x-2">
                  <Globe className="w-3.5 h-3.5 text-indigo-600" />
                  <h4 className="font-semibold text-slate-800 text-xs uppercase tracking-wide">
                    White-Label Configuration
                  </h4>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs pt-1">
                  <div>
                    <span className="text-slate-400 block text-[11px]">Custom Domain</span>
                    {selectedAccount.customDomain ? (
                      (() => {
                        const domainUrl = buildCustomDomainUrl(selectedAccount.customDomain)
                        return domainUrl ? (
                          <a
                            href={domainUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group inline-flex items-center space-x-1.5 font-mono text-indigo-600 hover:text-indigo-800 hover:underline font-medium text-xs transition-colors mt-0.5"
                            title={`Open ${domainUrl} in new tab`}
                          >
                            <Globe className="w-3.5 h-3.5 text-indigo-600 shrink-0 group-hover:scale-110 transition-transform" />
                            <span>{selectedAccount.customDomain}</span>
                            <ExternalLink className="w-3 h-3 text-slate-400 group-hover:text-indigo-600 shrink-0" />
                          </a>
                        ) : (
                          <span className="font-mono text-slate-800 mt-0.5 block">
                            {selectedAccount.customDomain}
                          </span>
                        )
                      })()
                    ) : (
                      <span className="text-slate-400 italic text-xs mt-0.5 block">Not configured</span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Domain Status</span>
                    <div className="flex items-center space-x-1.5 mt-0.5">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium ${
                          selectedAccount.domainStatus === "verified" || selectedAccount.domainStatus === "active"
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : selectedAccount.customDomain
                            ? "bg-amber-50 text-amber-700 border border-amber-200"
                            : "bg-slate-100 text-slate-600 border border-slate-200"
                        }`}
                      >
                        {selectedAccount.customDomain
                          ? selectedAccount.domainStatus === "verified" || selectedAccount.domainStatus === "active"
                            ? "Verified"
                            : "Pending DNS Verification"
                          : "Unconfigured"}
                      </span>
                      {selectedAccount.customDomain &&
                        selectedAccount.domainStatus !== "verified" &&
                        selectedAccount.domainStatus !== "active" && (
                          <button
                            type="button"
                            onClick={() => handleVerifyDomain(selectedAccount.id || selectedAccount.accountId, true)}
                            disabled={verifyingDomainId === (selectedAccount.id || selectedAccount.accountId)}
                            className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 transition-colors disabled:opacity-50 cursor-pointer"
                            title="Verify DNS now"
                          >
                            <RefreshCw
                              className={`w-2.5 h-2.5 ${
                                verifyingDomainId === (selectedAccount.id || selectedAccount.accountId) ? "animate-spin" : ""
                              }`}
                            />
                            <span>Verify Now</span>
                          </button>
                        )}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Brand Colour</span>
                    <div className="flex items-center space-x-2 mt-0.5">
                      <span
                        className="w-4 h-4 rounded-full border border-slate-300"
                        style={{ backgroundColor: selectedAccount.primaryColor || "#4f46e5" }}
                      />
                      <span className="font-mono text-slate-700">
                        {selectedAccount.primaryColor || "#4f46e5"}
                      </span>
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Page Title</span>
                    <span className="text-slate-700">
                      {selectedAccount.pageTitle || "Default (LeadFlow CRM)"}
                    </span>
                  </div>
                </div>

                {selectedAccount.customDomain && (
                  <div className="mt-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600 space-y-1">
                    <p className="font-semibold text-slate-800">DNS CNAME Setup:</p>
                    <p>Host: <code className="font-mono bg-white px-1 py-0.5 rounded border border-slate-200">{selectedAccount.customDomain}</code></p>
                    <p>Value: <code className="font-mono bg-white px-1 py-0.5 rounded border border-slate-200">cname.vercel-dns.com</code></p>
                  </div>
                )}
              </div>

              {/* Account Administrator Details */}
              <div className="border border-slate-200 rounded-xl p-4 space-y-2">
                <h4 className="font-semibold text-slate-800 text-xs uppercase tracking-wide">
                  Account Administrator
                </h4>
                <div className="grid grid-cols-2 gap-3 text-xs pt-1">
                  <div>
                    <span className="text-slate-400 block text-[11px]">Full Name</span>
                    <span className="font-medium text-slate-700">{selectedAccount.adminName}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Email</span>
                    <span className="font-mono text-slate-700">{selectedAccount.adminEmail}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Contact Number</span>
                    <span className="text-slate-700 font-mono">
                      {selectedAccount.contactNumber || "Not specified"}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Account Status</span>
                    <span
                      className={`font-semibold capitalize ${
                        selectedAccount.status === "active" ? "text-emerald-600" : "text-amber-600"
                      }`}
                    >
                      {selectedAccount.status}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Subscription Plan</span>
                    <span className="font-semibold text-slate-800">
                      {getAccountTrialInfo(selectedAccount).label}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">Admin &amp; Staff Quotas</span>
                    <span className="font-medium text-slate-700 font-mono text-[11px]">
                      Admins: {selectedAccount.seatUsage?.activeAdmins ?? 0} /{" "}
                      {selectedAccount.planLimits?.maxAdmins ??
                        (selectedAccount.planType === "trial" ? 1 : "∞")}{" "}
                      • Staff: {selectedAccount.seatUsage?.activeStaff ?? 0} /{" "}
                      {selectedAccount.planLimits?.maxStaff ??
                        (selectedAccount.planType === "trial" ? 0 : "∞")}
                    </span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-slate-400 block text-[11px] mb-1">Enabled Modules</span>
                    <div className="flex flex-wrap gap-1.5">
                      {FEATURE_META.map((feat) => {
                        const enabled = Boolean(selectedAccount.planFeatures?.[feat.key])
                        return (
                          <span
                            key={feat.key}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border ${
                              enabled
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-slate-100 text-slate-500 border-slate-200"
                            }`}
                          >
                            {enabled ? (
                              <CheckCircle2 className="w-2.5 h-2.5" />
                            ) : (
                              <Lock className="w-2.5 h-2.5" />
                            )}
                            <span>{feat.label}</span>
                          </span>
                        )
                      })}
                    </div>
                  </div>
                  {selectedAccount.trialEndsAt && (
                    <div className="col-span-2">
                      <span className="text-slate-400 block text-[11px]">Trial Ends On</span>
                      <span className="font-medium text-slate-700">
                        {new Date(selectedAccount.trialEndsAt).toLocaleString()}
                      </span>
                    </div>
                  )}
                  {selectedAccount.trialNotes && (
                    <div className="col-span-2">
                      <span className="text-slate-400 block text-[11px]">Activation / Trial Notes</span>
                      <span className="font-medium text-slate-700">{selectedAccount.trialNotes}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/80 flex items-center justify-between text-slate-500">
                <span>Created On:</span>
                <span className="font-medium text-slate-700">
                  {new Date(selectedAccount.createdAt).toLocaleString()}
                </span>
              </div>

              <div className="pt-2 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    const acc = selectedAccount
                    setIsDetailsModalOpen(false)
                    openTrialModal(acc, "plan")
                  }}
                  className="inline-flex items-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-violet-700 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-lg transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Manage Plan &amp; Seats</span>
                </button>
                <button
                  onClick={() => setIsDetailsModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-lg transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- MODAL 4: Confirmation Dialog for Suspend/Activate --- */}
      {isConfirmSuspendOpen && accountToToggle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center space-x-3 text-slate-900">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                  accountToToggle.status === "active"
                    ? "bg-amber-50 text-amber-600"
                    : "bg-emerald-50 text-emerald-600"
                }`}
              >
                {accountToToggle.status === "active" ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="font-bold text-sm">
                  {accountToToggle.status === "active"
                    ? `Suspend ${accountToToggle.companyName}?`
                    : `Activate ${accountToToggle.companyName}?`}
                </h3>
                <p className="text-xs text-slate-500">Confirmation required</p>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              {accountToToggle.status === "active"
                ? `Suspending this account will immediately revoke API access and prevent account administrators (${accountToToggle.adminEmail}) from logging in.`
                : `Activating this account will restore full access to leads management for all associated administrators.`}
            </p>

            <div className="pt-3 flex items-center justify-end space-x-2">
              <button
                type="button"
                onClick={() => {
                  setIsConfirmSuspendOpen(false)
                  setAccountToToggle(null)
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleToggleStatus}
                className={`px-4 py-1.5 text-xs font-semibold text-white rounded-lg transition-colors cursor-pointer ${
                  accountToToggle.status === "active"
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-emerald-600 hover:bg-emerald-700"
                }`}
              >
                {accountToToggle.status === "active"
                  ? "Confirm Suspension"
                  : "Confirm Activation"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- MODAL 5: Permanent Delete Confirmation Modal --- */}
      {isConfirmDeleteOpen && accountToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-2xl border border-rose-200 shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center space-x-3 text-slate-900">
              <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">
                  Delete Account & Tenant Data
                </h3>
                <p className="text-xs text-rose-600 font-medium">Permanent, irreversible deletion</p>
              </div>
            </div>

            {/* Account Info Card */}
            <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Company Name:</span>
                <span className="font-semibold text-slate-900">{accountToDelete.companyName}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Account ID:</span>
                <span className="font-mono font-semibold px-2 py-0.5 bg-slate-200/70 text-slate-800 rounded text-[11px]">
                  {accountToDelete.accountId}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Admin Email:</span>
                <span className="font-medium text-slate-700">{accountToDelete.adminEmail}</span>
              </div>
            </div>

            {/* Warning Box */}
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 leading-relaxed space-y-1">
              <div className="font-bold flex items-center space-x-1.5 text-rose-700">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>Warning: All Associated Tenant Data Will Be Purged</span>
              </div>
              <p className="text-rose-800/90 pl-5">
                This operation will permanently delete all leads, calls, recordings, staff accounts, follow-ups, and AI intelligence for this tenant. This action <strong>cannot be undone</strong>.
              </p>
            </div>

            {/* Confirmation Input Field */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700">
                To confirm, please type the Account ID <span className="font-mono font-bold text-rose-700 select-all">{accountToDelete.accountId}</span> below:
              </label>
              <input
                type="text"
                value={deleteConfirmationInput}
                onChange={(e) => setDeleteConfirmationInput(e.target.value)}
                placeholder={`Type ${accountToDelete.accountId} here`}
                disabled={isDeleting}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500 bg-white"
                autoFocus
              />
            </div>

            {/* Modal Footer Buttons */}
            <div className="pt-2 flex items-center justify-end space-x-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  setIsConfirmDeleteOpen(false)
                  setAccountToDelete(null)
                  setDeleteConfirmationInput("")
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteConfirmationInput.trim() !== accountToDelete.accountId || isDeleting}
                onClick={handleDeleteAccount}
                className="inline-flex items-center space-x-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isDeleting ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Permanently Delete</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- MODAL 6: Assign / Upgrade Plan, Edit Seat Quotas & Extend Trial --- */}
      <PlanQuotaModal
        open={isTrialModalOpen}
        account={trialTargetAccount}
        plans={summaryPlans}
        initialMode={trialAction}
        onClose={() => {
          setIsTrialModalOpen(false)
          setTrialTargetAccount(null)
        }}
        onSuccess={handlePlanModalSuccess}
      />
    </div>
  )
}
