"use client"

import React, { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { toast } from "react-hot-toast"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import TrialUpgradeModal from "@/components/trial-upgrade-modal"
import {
  Users,
  UserPlus,
  Shield,
  Phone,
  Mail,
  Search,
  CheckCircle2,
  XCircle,
  AlertCircle,
  RefreshCw,
  MoreVertical,
  Edit2,
  Key,
  Copy,
  Check,
  UserCheck,
  UserX,
  Layers,
  ArrowRight,
  X,
  ExternalLink,
  Sliders,
  Briefcase,
  Eye,
  EyeOff,
  Lock,
  Sparkles,
} from "lucide-react"

const isAdminRoleSlug = (roleValue = "") => {
  const norm = String(roleValue || "").trim().toLowerCase()
  return norm === "account_admin" || norm === "admin" || norm === "account admin"
}

export default function StaffClient() {
  const { user, accountEntitlements, refreshEntitlements } = useAuth()
  const [loading, setLoading] = useState(true)
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false)
  const [upgradeReason, setUpgradeReason] = useState("Add Team Seats")
  const [staff, setStaff] = useState([])
  const [teams, setTeams] = useState([])
  const [availableRoles, setAvailableRoles] = useState([])
  const [stats, setStats] = useState({
    totalStaff: 0,
    activeCount: 0,
    agentsCount: 0,
    managersCount: 0,
  })

  // Filters
  const [search, setSearch] = useState("")
  const [roleFilter, setRoleFilter] = useState("all")
  const [teamFilter, setTeamFilter] = useState("all")
  const [statusFilter, setStatusFilter] = useState("all")

  // Modals state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [isResetModalOpen, setIsResetModalOpen] = useState(false)
  const [isTeamsModalOpen, setIsTeamsModalOpen] = useState(false)
  const [selectedStaff, setSelectedStaff] = useState(null)
  const [generatedInvite, setGeneratedInvite] = useState(null)
  const [generatedResetUrl, setGeneratedResetUrl] = useState(null)
  const [copiedLink, setCopiedLink] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Form states
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    phone: "",
    role: "agent",
    teamId: "",
    maxOpenLeads: 50,
    password: "",
    confirmPassword: "",
  })
  const [showStaffPassword, setShowStaffPassword] = useState(false)

  const [teamFormData, setTeamFormData] = useState({
    name: "",
    description: "",
    managerId: "",
  })

  // Fetch teams and roles metadata once or on team updates
  const fetchTeamsAndRoles = useCallback(async () => {
    try {
      const [teamsRes, rolesRes] = await Promise.all([
        apiClient.getTeams().catch(() => ({ data: [] })),
        apiClient.getRoles().catch(() => ({ data: { roles: [] } })),
      ])

      if (teamsRes.success) {
        setTeams(teamsRes.data || [])
      }

      if (rolesRes.success && rolesRes.data?.roles) {
        setAvailableRoles(rolesRes.data.roles)
      }
    } catch (_) {}
  }, [])

  // Fetch staff list based on search and filters
  const fetchStaffData = useCallback(async () => {
    try {
      setLoading(true)
      const staffRes = await apiClient.getStaff({
        search,
        role: roleFilter,
        teamId: teamFilter,
        status: statusFilter,
      })

      if (staffRes.success) {
        setStaff(staffRes.data.staff || [])
        setStats(
          staffRes.data.stats || {
            totalStaff: staffRes.data.staff?.length || 0,
            activeCount: staffRes.data.staff?.filter((s) => s.isActive).length || 0,
            agentsCount: staffRes.data.staff?.filter((s) => s.role === "agent").length || 0,
            managersCount: staffRes.data.staff?.filter((s) => s.role === "manager").length || 0,
          }
        )
      }
    } catch (err) {
      console.error("Failed to load staff:", err)
      toast.error(err.message || "Failed to load staff list")
    } finally {
      setLoading(false)
    }
  }, [search, roleFilter, teamFilter, statusFilter])

  useEffect(() => {
    fetchTeamsAndRoles()
  }, [fetchTeamsAndRoles])

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchStaffData()
    }, 250)
    return () => clearTimeout(timer)
  }, [fetchStaffData])

  const isSuperAdmin = user?.role === "super_admin"
  const limits = accountEntitlements?.limits || {}
  const usage = accountEntitlements?.usage || {}

  const maxAdmins =
    limits.maxAdmins !== undefined
      ? limits.maxAdmins === null
        ? null
        : Number(limits.maxAdmins)
      : accountEntitlements?.isTrial && Number(accountEntitlements?.maxUsers ?? 1) === 1
      ? 1
      : null

  const maxStaff =
    limits.maxStaff !== undefined
      ? limits.maxStaff === null
        ? null
        : Number(limits.maxStaff)
      : accountEntitlements?.isTrial && Number(accountEntitlements?.maxUsers ?? 1) === 1
      ? 0
      : null

  const activeAdmins = Number(
    usage.activeAdmins ?? staff.filter((s) => s.isActive && isAdminRoleSlug(s.role)).length
  )
  const activeStaff = Number(
    usage.activeStaff ?? staff.filter((s) => s.isActive && !isAdminRoleSlug(s.role)).length
  )

  const isAdminSeatLimitReached = Boolean(
    !isSuperAdmin && maxAdmins !== null && activeAdmins >= maxAdmins
  )
  const isStaffSeatLimitReached = Boolean(
    !isSuperAdmin && maxStaff !== null && activeStaff >= maxStaff
  )
  const isAllSeatsLimitReached = Boolean(
    !isSuperAdmin && isAdminSeatLimitReached && isStaffSeatLimitReached
  )

  // Handle Create Staff
  const handleCreateStaff = async (e) => {
    e.preventDefault()
    if (!formData.name.trim() || !formData.email.trim()) {
      toast.error("Name and Email are required")
      return
    }
    if (!formData.password || formData.password.length < 6) {
      toast.error("Password must be at least 6 characters")
      return
    }
    if (formData.confirmPassword && formData.password !== formData.confirmPassword) {
      toast.error("Passwords do not match")
      return
    }

    const creatingAdmin = isAdminRoleSlug(formData.role)
    if (creatingAdmin && isAdminSeatLimitReached) {
      toast.error(`Admin seat limit reached (${activeAdmins}/${maxAdmins}). Contact us to add more admin seats.`)
      setUpgradeReason("Admin Seat Quota Upgrade")
      setUpgradeModalOpen(true)
      return
    }
    if (!creatingAdmin && isStaffSeatLimitReached) {
      toast.error(`Staff seat limit reached (${activeStaff}/${maxStaff}). Contact us to add more seats.`)
      setUpgradeReason("Staff Seat Quota Upgrade")
      setUpgradeModalOpen(true)
      return
    }

    try {
      setSubmitting(true)
      const res = await apiClient.createStaff({
        name: formData.name.trim(),
        email: formData.email.trim(),
        phone: formData.phone.trim(),
        role: formData.role,
        teamId: formData.teamId || null,
        maxOpenLeads: formData.maxOpenLeads,
        password: formData.password,
      })

      if (res.success) {
        toast.success(`Staff member '${res.data.staff.name}' created! They can log in immediately.`)
        setIsAddModalOpen(false)
        setFormData({
          name: "",
          email: "",
          phone: "",
          role: !isStaffSeatLimitReached ? "agent" : "account_admin",
          teamId: "",
          maxOpenLeads: 50,
          password: "",
          confirmPassword: "",
        })
        fetchStaffData()
        refreshEntitlements?.()
      }
    } catch (err) {
      toast.error(err.message || "Failed to create staff member")
      if (err?.code === "ADMIN_SEAT_LIMIT_REACHED" || err?.code === "STAFF_SEAT_LIMIT_REACHED") {
        setUpgradeReason(
          err.code === "ADMIN_SEAT_LIMIT_REACHED" ? "Admin Seat Quota Upgrade" : "Staff Seat Quota Upgrade"
        )
        setUpgradeModalOpen(true)
        refreshEntitlements?.()
      }
    } finally {
      setSubmitting(false)
    }
  }

  // Handle Edit Staff
  const handleUpdateStaff = async (e) => {
    e.preventDefault()
    if (!selectedStaff) return

    try {
      setSubmitting(true)
      const res = await apiClient.updateStaff(selectedStaff.id, {
        name: formData.name,
        phone: formData.phone,
        role: formData.role,
        teamId: formData.teamId || null,
        maxOpenLeads: formData.maxOpenLeads,
      })

      if (res.success) {
        toast.success("Staff member updated successfully")
        setIsEditModalOpen(false)
        setSelectedStaff(null)
        fetchStaffData()
        refreshEntitlements?.()
      }
    } catch (err) {
      toast.error(err.message || "Failed to update staff member")
      if (err?.code === "ADMIN_SEAT_LIMIT_REACHED" || err?.code === "STAFF_SEAT_LIMIT_REACHED") {
        setUpgradeReason(
          err.code === "ADMIN_SEAT_LIMIT_REACHED" ? "Admin Seat Quota Upgrade" : "Staff Seat Quota Upgrade"
        )
        setUpgradeModalOpen(true)
        refreshEntitlements?.()
      }
    } finally {
      setSubmitting(false)
    }
  }

  // Toggle Deactivate / Reactivate
  const handleToggleStatus = async (member) => {
    const memberIsAdmin = isAdminRoleSlug(member.role)
    const bucketLimitHit = memberIsAdmin ? isAdminSeatLimitReached : isStaffSeatLimitReached

    if (!member.isActive && bucketLimitHit) {
      toast.error(
        memberIsAdmin
          ? `Admin seat limit reached (${activeAdmins}/${maxAdmins}). Contact us to add more admin seats.`
          : `Staff seat limit reached (${activeStaff}/${maxStaff}). Contact us to add more seats.`
      )
      setUpgradeReason(memberIsAdmin ? "Admin Seat Quota Upgrade" : "Staff Seat Quota Upgrade")
      setUpgradeModalOpen(true)
      return
    }

    const actionName = member.isActive ? "deactivate" : "reactivate"
    if (!confirm(`Are you sure you want to ${actionName} ${member.name}?`)) return

    try {
      const res = await apiClient.toggleStaffStatus(member.id)
      if (res.success) {
        toast.success(res.message)
        fetchStaffData()
        refreshEntitlements?.()
      }
    } catch (err) {
      toast.error(err.message || `Failed to ${actionName} staff member`)
      if (err?.code === "ADMIN_SEAT_LIMIT_REACHED" || err?.code === "STAFF_SEAT_LIMIT_REACHED") {
        setUpgradeReason(
          err.code === "ADMIN_SEAT_LIMIT_REACHED" ? "Admin Seat Quota Upgrade" : "Staff Seat Quota Upgrade"
        )
        setUpgradeModalOpen(true)
        refreshEntitlements?.()
      }
    }
  }

  // Reset Password Trigger
  const handleResetPassword = async (member) => {
    try {
      setSubmitting(true)
      const res = await apiClient.resetStaffPassword(member.id)
      if (res.success) {
        setGeneratedResetUrl(res.data.resetUrl)
        setSelectedStaff(member)
        setIsResetModalOpen(true)
      }
    } catch (err) {
      toast.error(err.message || "Failed to generate password reset")
    } finally {
      setSubmitting(false)
    }
  }

  // Create Team
  const handleCreateTeam = async (e) => {
    e.preventDefault()
    if (!teamFormData.name.trim()) {
      toast.error("Team name is required")
      return
    }

    try {
      setSubmitting(true)
      const res = await apiClient.createTeam({
        name: teamFormData.name.trim(),
        description: teamFormData.description.trim(),
        managerId: teamFormData.managerId || null,
      })

      if (res.success) {
        toast.success(`Team '${res.data.name}' created successfully`)
        setTeamFormData({ name: "", description: "", managerId: "" })
        fetchTeamsAndRoles()
        fetchStaffData()
      }
    } catch (err) {
      toast.error(err.message || "Failed to create team")
    } finally {
      setSubmitting(false)
    }
  }

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text)
    setCopiedLink(true)
    toast.success("Link copied to clipboard!")
    setTimeout(() => setCopiedLink(false), 2000)
  }

  const openEditModal = (member) => {
    setSelectedStaff(member)
    setFormData({
      name: member.name,
      email: member.email,
      phone: member.phone || "",
      role: member.role,
      teamId: member.teamId || "",
      maxOpenLeads: member.maxOpenLeads || 50,
    })
    setIsEditModalOpen(true)
  }

  return (
    <div className="px-3 sm:px-6 py-4 sm:py-6 space-y-6 max-w-7xl mx-auto pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">Staff & Agent Management</h1>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 font-semibold border border-indigo-200 dark:border-indigo-800">
              Phase 4 Core
            </span>
            {accountEntitlements && (
              <>
                <span
                  className={`inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full font-semibold border ${
                    isAdminSeatLimitReached
                      ? "bg-amber-50 text-amber-800 border-amber-200"
                      : "bg-indigo-50 text-indigo-700 border-indigo-200"
                  }`}
                >
                  {isAdminSeatLimitReached ? <Lock className="w-3 h-3" /> : <Shield className="w-3 h-3" />}
                  Admin Seats: {activeAdmins} / {maxAdmins === null ? "Unlimited" : maxAdmins}
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full font-semibold border ${
                    isStaffSeatLimitReached
                      ? "bg-amber-50 text-amber-800 border-amber-200"
                      : "bg-emerald-50 text-emerald-700 border-emerald-200"
                  }`}
                >
                  {isStaffSeatLimitReached ? <Lock className="w-3 h-3" /> : <Users className="w-3 h-3" />}
                  Staff Seats: {activeStaff} / {maxStaff === null ? "Unlimited" : maxStaff}
                </span>
              </>
            )}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Manage sales reps, team leads, department structures, and lead assignment capacity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <Link
            href="/settings/roles"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-750 transition-colors shadow-sm"
          >
            <Shield className="w-4 h-4 text-purple-600 dark:text-purple-400" />
            Roles & Permissions
          </Link>

          <button
            onClick={() => setIsTeamsModalOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-750 transition-colors shadow-sm"
          >
            <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Manage Teams ({teams.length})
          </button>

          <button
            type="button"
            disabled={isAllSeatsLimitReached}
            title={
              isAllSeatsLimitReached
                ? `All Admin (${activeAdmins}/${maxAdmins}) and Staff (${activeStaff}/${maxStaff}) seats are in use.`
                : isStaffSeatLimitReached
                ? `Staff seats full (${activeStaff}/${maxStaff}). You can still add Admin seats.`
                : "Add Staff Member"
            }
            onClick={() => {
              if (isAllSeatsLimitReached) {
                setUpgradeReason("Add Team Seats")
                setUpgradeModalOpen(true)
                return
              }
              setGeneratedInvite(null)
              setFormData({
                name: "",
                email: "",
                phone: "",
                role: !isStaffSeatLimitReached ? "agent" : "account_admin",
                teamId: "",
                maxOpenLeads: 50,
                password: "",
                confirmPassword: "",
              })
              setIsAddModalOpen(true)
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white rounded-lg shadow-sm transition-colors ${
              isAllSeatsLimitReached
                ? "bg-slate-400 cursor-not-allowed opacity-70"
                : "bg-indigo-600 hover:bg-indigo-700 cursor-pointer"
            }`}
          >
            {isAllSeatsLimitReached ? <Lock className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
            Add Staff Member
          </button>
        </div>
      </div>

      {(isStaffSeatLimitReached || isAdminSeatLimitReached) && (
        <div className="p-4 rounded-xl bg-amber-50/90 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-amber-100 text-amber-700 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <p className="text-sm font-bold text-amber-950">
                {accountEntitlements?.isTrial
                  ? `15-Day Free Trial Seat Quota: ${activeAdmins}/${maxAdmins ?? 1} Admin • ${activeStaff}/${maxStaff ?? 0} Staff`
                  : isStaffSeatLimitReached && isAdminSeatLimitReached
                  ? `Admin (${activeAdmins}/${maxAdmins}) and Staff (${activeStaff}/${maxStaff}) seat limits reached`
                  : isStaffSeatLimitReached
                  ? `Staff seat limit reached (${activeStaff}/${maxStaff}). Contact us to add more seats.`
                  : `Admin seat limit reached (${activeAdmins}/${maxAdmins}). Contact us to add more admin seats.`}
              </p>
              <p className="text-xs text-amber-800 mt-0.5">
                {isAllSeatsLimitReached
                  ? "Adding or reactivating team members requires additional seat allocation or a plan upgrade."
                  : isStaffSeatLimitReached
                  ? "You can still manage roles, teams, or open Admin seats within your plan quota. Upgrade or request extra staff seats anytime."
                  : "Staff seats remain available within your quota. Contact our team to increase your Admin seat limit."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setUpgradeReason(
                isStaffSeatLimitReached ? "Staff Seat Quota Upgrade" : "Admin Seat Quota Upgrade"
              )
              setUpgradeModalOpen(true)
            }}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs transition-colors shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Request More Seats</span>
          </button>
        </div>
      )}

      {/* Metric Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white dark:bg-slate-850 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Staff</span>
            <Users className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.totalStaff || staff.length}</div>
          <div className="text-xs text-slate-500 mt-1">Configured CRM users</div>
        </div>

        <div className="bg-white dark:bg-slate-850 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Active Staff</span>
            <UserCheck className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-emerald-600 dark:text-emerald-400">{stats.activeCount}</div>
          <div className="text-xs text-emerald-600/80 mt-1">Ready to receive leads</div>
        </div>

        <div className="bg-white dark:bg-slate-850 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Agents</span>
            <Briefcase className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.agentsCount}</div>
          <div className="text-xs text-slate-500 mt-1">Dialer & lead handlers</div>
        </div>

        <div className="bg-white dark:bg-slate-850 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Managers</span>
            <Shield className="w-4 h-4 text-amber-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{stats.managersCount}</div>
          <div className="text-xs text-slate-500 mt-1">Team supervisors</div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white dark:bg-slate-850 p-3.5 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <div className="relative flex-1 min-w-0 sm:min-w-[240px]">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, email, or phone number..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:text-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="all">All Roles</option>
            {availableRoles.length > 0 ? (
              availableRoles.map((r) => (
                <option key={r.slug} value={r.slug}>
                  {r.name}
                </option>
              ))
            ) : (
              <>
                <option value="account_admin">Account Admin</option>
                <option value="manager">Manager</option>
                <option value="sales_executive">Sales Executive</option>
                <option value="telecaller">Telecaller</option>
                <option value="marketing">Marketing</option>
                <option value="agent">Agent</option>
                <option value="viewer">Viewer</option>
              </>
            )}
          </select>

          <select
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value)}
            className="text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="all">All Teams</option>
            <option value="unassigned">Unassigned</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="inactive">Deactivated Only</option>
          </select>

          <button
            onClick={fetchStaffData}
            title="Refresh List"
            className="p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors border border-slate-200 dark:border-slate-700"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Staff Table */}
      <div className="bg-white dark:bg-slate-850 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-600 dark:text-slate-300">
            <thead className="bg-slate-50 dark:bg-slate-900 text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-3 px-4">Staff Member</th>
                <th className="py-3 px-4">Phone</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Team</th>
                <th className="py-3 px-4">Max Capacity</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Last Active</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {loading && staff.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-500" />
                    Loading staff members...
                  </td>
                </tr>
              ) : staff.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500">
                    <Users className="w-8 h-8 mx-auto mb-2 text-slate-400" />
                    No staff members match the selected criteria.
                  </td>
                </tr>
              ) : (
                staff.map((member) => {
                  const roleBadgeStyles = {
                    account_admin: "bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800",
                    manager: "bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800",
                    sales_executive: "bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800",
                    telecaller: "bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800",
                    marketing: "bg-pink-50 dark:bg-pink-950/60 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800",
                    agent: "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800",
                    viewer: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700",
                  }

                  const matchedAvailableRole = availableRoles.find((r) => r.slug === member.role)
                  const roleLabels = {
                    account_admin: "Account Admin",
                    manager: "Manager",
                    sales_executive: "Sales Executive",
                    telecaller: "Telecaller",
                    marketing: "Marketing",
                    agent: "Agent",
                    viewer: "Viewer",
                  }
                  const displayRoleLabel = matchedAvailableRole?.name || roleLabels[member.role] || member.role

                  const initials = member.name
                    ? member.name
                        .split(" ")
                        .map((n) => n[0])
                        .slice(0, 2)
                        .join("")
                        .toUpperCase()
                    : "??"

                  return (
                    <tr
                      key={member.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 font-semibold text-xs flex items-center justify-center border border-indigo-200 dark:border-indigo-800">
                            {initials}
                          </div>
                          <div>
                            <div className="font-medium text-slate-900 dark:text-white">{member.name}</div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">{member.email}</div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-4 text-xs font-mono">
                        {member.phone || <span className="text-slate-400">—</span>}
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium border ${
                            roleBadgeStyles[member.role] || "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {member.role === "account_admin" && <Shield className="w-3 h-3" />}
                          {member.role === "manager" && <Briefcase className="w-3 h-3" />}
                          {member.role === "agent" && <UserCheck className="w-3 h-3" />}
                          {displayRoleLabel}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-xs">
                        {member.teamName && member.teamName !== "Unassigned" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                            <Layers className="w-3 h-3 text-indigo-500" />
                            {member.teamName}
                          </span>
                        ) : (
                          <span className="text-slate-400">Unassigned</span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-xs font-medium">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          {member.maxOpenLeads} leads
                        </span>
                      </td>

                      <td className="py-3 px-4">
                        {member.isActive ? (
                          <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-medium border border-emerald-200 dark:border-emerald-800">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 font-medium border border-rose-200 dark:border-rose-800">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                            Deactivated
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-xs text-slate-500">
                        {member.lastLoginAt ? new Date(member.lastLoginAt).toLocaleDateString() : "Never"}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => openEditModal(member)}
                            title="Edit Staff Member"
                            className="p-1.5 text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>

                          <button
                            onClick={() => handleResetPassword(member)}
                            title="Reset Password"
                            className="p-1.5 text-slate-500 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                          >
                            <Key className="w-4 h-4" />
                          </button>

                          {(() => {
                            const memberIsAdmin = isAdminRoleSlug(member.role)
                            const reactivateBlocked = Boolean(
                              !member.isActive &&
                                (memberIsAdmin ? isAdminSeatLimitReached : isStaffSeatLimitReached)
                            )
                            return (
                              <button
                                type="button"
                                disabled={reactivateBlocked}
                                onClick={() => handleToggleStatus(member)}
                                title={
                                  reactivateBlocked
                                    ? memberIsAdmin
                                      ? `Admin seat limit reached (${activeAdmins}/${maxAdmins}).`
                                      : `Staff seat limit reached (${activeStaff}/${maxStaff}).`
                                    : member.isActive
                                    ? "Deactivate Account"
                                    : "Reactivate Account"
                                }
                                className={`p-1.5 rounded-md transition-colors ${
                                  reactivateBlocked
                                    ? "text-slate-300 cursor-not-allowed opacity-60"
                                    : member.isActive
                                    ? "text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                    : "text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                                }`}
                              >
                                {member.isActive ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                              </button>
                            )
                          })()}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: Add Staff Member */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-850 rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto border border-slate-200 dark:border-slate-800 shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-semibold text-slate-900 dark:text-white">Add Staff Member</h3>
              </div>
              <button
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateStaff} className="p-4 sm:p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Full Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g. Alex Morgan"
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Email Address <span className="text-rose-500">*</span>
                </label>
                <input
                  type="email"
                  required
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  placeholder="alex@agency.com"
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Password Direct Creation */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Initial Password <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showStaffPassword ? "text" : "password"}
                      required
                      minLength={6}
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      placeholder="Min 6 characters"
                      className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 pr-10 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowStaffPassword(!showStaffPassword)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                      aria-label={showStaffPassword ? "Hide password" : "Show password"}
                    >
                      {showStaffPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Confirm Password <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type={showStaffPassword ? "text" : "password"}
                    required
                    minLength={6}
                    value={formData.confirmPassword}
                    onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                    placeholder="Re-enter password"
                    className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Phone Number (for dialer & call match)
                </label>
                <input
                  type="tel"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  placeholder="+1 555-0199"
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Role <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={formData.role}
                    onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                    className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {availableRoles.length > 0 ? (
                      availableRoles.map((r) => {
                        const rIsAdmin = isAdminRoleSlug(r.slug) || isAdminRoleSlug(r.name)
                        const optLocked = rIsAdmin ? isAdminSeatLimitReached : isStaffSeatLimitReached
                        return (
                          <option key={r.slug} value={r.slug} disabled={optLocked}>
                            {r.name} {r.isSystem ? `(${r.slug === "account_admin" ? "Admin" : r.slug})` : "(Custom)"}
                            {optLocked ? (rIsAdmin ? " - Admin Quota Full" : " - Staff Quota Full") : ""}
                          </option>
                        )
                      })
                    ) : (
                      <>
                        <option value="sales_executive" disabled={isStaffSeatLimitReached}>
                          Sales Executive{isStaffSeatLimitReached ? " - Staff Quota Full" : ""}
                        </option>
                        <option value="telecaller" disabled={isStaffSeatLimitReached}>
                          Telecaller{isStaffSeatLimitReached ? " - Staff Quota Full" : ""}
                        </option>
                        <option value="marketing" disabled={isStaffSeatLimitReached}>
                          Marketing{isStaffSeatLimitReached ? " - Staff Quota Full" : ""}
                        </option>
                        <option value="manager" disabled={isStaffSeatLimitReached}>
                          Manager (Team Lead){isStaffSeatLimitReached ? " - Staff Quota Full" : ""}
                        </option>
                        <option value="agent" disabled={isStaffSeatLimitReached}>
                          Agent (Sales Rep){isStaffSeatLimitReached ? " - Staff Quota Full" : ""}
                        </option>
                        <option value="viewer" disabled={isStaffSeatLimitReached}>
                          Viewer (Read Only){isStaffSeatLimitReached ? " - Staff Quota Full" : ""}
                        </option>
                        <option value="account_admin" disabled={isAdminSeatLimitReached}>
                          Account Admin{isAdminSeatLimitReached ? " - Admin Quota Full" : ""}
                        </option>
                      </>
                    )}
                  </select>
                  {(isStaffSeatLimitReached || isAdminSeatLimitReached) && (
                    <p className="text-[11px] text-amber-700 mt-1">
                      {isStaffSeatLimitReached
                        ? `Staff quota reached (${activeStaff}/${maxStaff}).`
                        : `Admin quota reached (${activeAdmins}/${maxAdmins}).`}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Department / Team
                  </label>
                  <select
                    value={formData.teamId}
                    onChange={(e) => setFormData({ ...formData, teamId: e.target.value })}
                    className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">Unassigned</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Max Open Leads Capacity
                </label>
                <input
                  type="number"
                  min="0"
                  max="1000"
                  value={formData.maxOpenLeads}
                  onChange={(e) => setFormData({ ...formData, maxOpenLeads: Number(e.target.value) || 0 })}
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <span className="text-[11px] text-slate-500 mt-0.5 block">
                  Used by automatic assignment rules to balance team workload.
                </span>
              </div>

              <div className="pt-4 flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 text-sm text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors disabled:opacity-50"
                >
                  {submitting ? "Creating..." : "Create Staff Member"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Edit Staff Member */}
      {isEditModalOpen && selectedStaff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-850 rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto border border-slate-200 dark:border-slate-800 shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Edit2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-semibold text-slate-900 dark:text-white">Edit Staff Details</h3>
              </div>
              <button
                onClick={() => setIsEditModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUpdateStaff} className="p-4 sm:p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Email Address (Read-only)
                </label>
                <input
                  type="email"
                  disabled
                  value={formData.email}
                  className="w-full text-sm bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 text-slate-500 cursor-not-allowed"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Phone Number
                </label>
                <input
                  type="tel"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Role
                  </label>
                  <select
                    value={formData.role}
                    onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                    className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {availableRoles.length > 0 ? (
                      availableRoles.map((r) => {
                        const rIsAdmin = isAdminRoleSlug(r.slug) || isAdminRoleSlug(r.name)
                        const currentlyAdmin = isAdminRoleSlug(selectedStaff?.role)
                        const editOptLocked = Boolean(
                          !isSuperAdmin &&
                            selectedStaff?.isActive &&
                            ((rIsAdmin && !currentlyAdmin && isAdminSeatLimitReached) ||
                              (!rIsAdmin && currentlyAdmin && isStaffSeatLimitReached))
                        )
                        return (
                          <option key={r.slug} value={r.slug} disabled={editOptLocked}>
                            {r.name} {r.isSystem ? `(${r.slug === "account_admin" ? "Admin" : r.slug})` : "(Custom)"}
                            {editOptLocked ? (rIsAdmin ? " - Admin Quota Full" : " - Staff Quota Full") : ""}
                          </option>
                        )
                      })
                    ) : (
                      <>
                        {[
                          { value: "sales_executive", label: "Sales Executive" },
                          { value: "telecaller", label: "Telecaller" },
                          { value: "marketing", label: "Marketing" },
                          { value: "manager", label: "Manager" },
                          { value: "agent", label: "Agent" },
                          { value: "viewer", label: "Viewer" },
                          { value: "account_admin", label: "Account Admin" },
                        ].map((opt) => {
                          const rIsAdmin = isAdminRoleSlug(opt.value)
                          const currentlyAdmin = isAdminRoleSlug(selectedStaff?.role)
                          const editOptLocked = Boolean(
                            !isSuperAdmin &&
                              selectedStaff?.isActive &&
                              ((rIsAdmin && !currentlyAdmin && isAdminSeatLimitReached) ||
                                (!rIsAdmin && currentlyAdmin && isStaffSeatLimitReached))
                          )
                          return (
                            <option key={opt.value} value={opt.value} disabled={editOptLocked}>
                              {opt.label}
                              {editOptLocked ? (rIsAdmin ? " - Admin Quota Full" : " - Staff Quota Full") : ""}
                            </option>
                          )
                        })}
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Team / Department
                  </label>
                  <select
                    value={formData.teamId}
                    onChange={(e) => setFormData({ ...formData, teamId: e.target.value })}
                    className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">Unassigned</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Max Open Leads Capacity
                </label>
                <input
                  type="number"
                  min="0"
                  max="1000"
                  value={formData.maxOpenLeads}
                  onChange={(e) => setFormData({ ...formData, maxOpenLeads: Number(e.target.value) || 0 })}
                  className="w-full text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="pt-4 flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 text-sm text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors disabled:opacity-50"
                >
                  {submitting ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Reset Password Link */}
      {isResetModalOpen && selectedStaff && generatedResetUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-850 rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto border border-slate-200 dark:border-slate-800 shadow-xl p-4 sm:p-6 space-y-4">
            <div className="flex items-center gap-2 text-slate-900 dark:text-white font-semibold">
              <Key className="w-5 h-5 text-amber-500" />
              Password Reset Link Generated
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              A secure one-time password reset link has been created for <strong>{selectedStaff.name}</strong>. Share this link directly with them:
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                readOnly
                value={generatedResetUrl}
                className="flex-1 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5 font-mono text-slate-700 dark:text-slate-300 select-all"
              />
              <button
                onClick={() => copyToClipboard(generatedResetUrl)}
                className="px-3 py-2 bg-indigo-600 text-white rounded-lg text-xs font-semibold hover:bg-indigo-700 transition-colors flex items-center gap-1.5"
              >
                {copiedLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copiedLink ? "Copied" : "Copy"}
              </button>
            </div>

            <div className="pt-3 flex justify-end">
              <button
                onClick={() => setIsResetModalOpen(false)}
                className="px-4 py-2 text-sm font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: Teams Management */}
      {isTeamsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-850 rounded-2xl max-w-2xl w-full border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden max-h-[90dvh] flex flex-col">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-semibold text-slate-900 dark:text-white">Teams & Departments</h3>
              </div>
              <button
                onClick={() => setIsTeamsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6">
              {/* Create Team Form */}
              <form onSubmit={handleCreateTeam} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                  Create New Team
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Team Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={teamFormData.name}
                      onChange={(e) => setTeamFormData({ ...teamFormData, name: e.target.value })}
                      placeholder="e.g. Outbound Inquiries"
                      className="w-full text-xs bg-white dark:bg-slate-850 border border-slate-200 dark:border-slate-700 rounded-lg p-2 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Assign Team Lead / Manager
                    </label>
                    <select
                      value={teamFormData.managerId}
                      onChange={(e) => setTeamFormData({ ...teamFormData, managerId: e.target.value })}
                      className="w-full text-xs bg-white dark:bg-slate-850 border border-slate-200 dark:border-slate-700 rounded-lg p-2 text-slate-900 dark:text-white"
                    >
                      <option value="">No Manager</option>
                      {staff
                        .filter((s) => s.role === "manager" || s.role === "account_admin")
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.role})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={teamFormData.description}
                    onChange={(e) => setTeamFormData({ ...teamFormData, description: e.target.value })}
                    placeholder="Brief description of department scope..."
                    className="w-full text-xs bg-white dark:bg-slate-850 border border-slate-200 dark:border-slate-700 rounded-lg p-2 text-slate-900 dark:text-white"
                  />
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors disabled:opacity-50"
                  >
                    Add Team
                  </button>
                </div>
              </form>

              {/* Existing Teams List */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Active Teams ({teams.length})
                </div>
                {teams.length === 0 ? (
                  <div className="text-center py-6 text-sm text-slate-400">
                    No teams created yet. Use the form above to add your first sales squad.
                  </div>
                ) : (
                  teams.map((t) => (
                    <div
                      key={t.id}
                      className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
                    >
                      <div>
                        <div className="font-semibold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                          {t.name}
                          <span className="text-xs font-normal px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                            {t.memberCount || 0} members
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          Manager: {t.managerName || "None"} {t.description ? `• ${t.description}` : ""}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <TrialUpgradeModal
        open={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        title="Expand Your Leads365 Team Seats"
        subtitle="Request additional Admin or Staff seats or upgrade your subscription plan."
        reason={upgradeReason}
        targetPlan={accountEntitlements?.isTrial ? "Standard or Professional Plan" : "Seat Expansion / Upgrade"}
      />
    </div>
  )
}
