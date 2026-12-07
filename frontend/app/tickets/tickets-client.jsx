"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import dynamic from "next/dynamic"
import {
  Ticket,
  Plus,
  Search,
  RefreshCw,
  Clock,
  AlertTriangle,
  CheckCircle2,
  Inbox,
  Loader2,
  ChevronLeft,
  ChevronRight,
  UserCheck,
  ShieldAlert,
  Link2,
  X,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import CreateTicketModal from "@/components/create-ticket-modal"
import TicketDetailDrawer from "@/components/ticket-detail-drawer"
import {
  TICKET_STATUS_TABS,
  TICKET_STATUS_META,
  TICKET_PRIORITY_OPTIONS,
  TICKET_PRIORITY_META,
  getEntityId,
  getTicketCategoryLabel,
  getSlaStatusInfo,
  formatTicketDateTime,
} from "@/lib/ticket-ui"

const LeadDetailDrawer = dynamic(
  () => import("@/components/lead-detail-drawer"),
  { ssr: false }
)

const DEFAULT_LIMIT = 20

export default function TicketsClient() {
  const { user, activeWorkspace, hasPermission } = useAuth()

  const canViewTickets =
    typeof hasPermission === "function" ? hasPermission("tickets.view") : false
  const canCreateTicket =
    typeof hasPermission === "function" ? hasPermission("tickets.create") : false
  const canAssignTicket =
    typeof hasPermission === "function" ? hasPermission("tickets.assign") : false
  const canViewStaff =
    typeof hasPermission === "function" ? hasPermission("staff.view") : false

  const activeWorkspaceId = getEntityId(activeWorkspace)

  const [stats, setStats] = useState({
    open: 0,
    in_progress: 0,
    overdue: 0,
    resolvedToday: 0,
  })
  const [statsLoading, setStatsLoading] = useState(false)

  const [tickets, setTickets] = useState([])
  const [pagination, setPagination] = useState({
    page: 1,
    limit: DEFAULT_LIMIT,
    total: 0,
    totalPages: 1,
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")

  // Filters
  const [statusFilter, setStatusFilter] = useState("all")
  const [priorityFilter, setPriorityFilter] = useState("all")
  const [assigneeFilter, setAssigneeFilter] = useState("all")
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [searchInput, setSearchInput] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [page, setPage] = useState(1)
  const [workspaceTick, setWorkspaceTick] = useState(0)

  const [staffList, setStaffList] = useState([])

  // Modals & Drawers
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [selectedTicketId, setSelectedTicketId] = useState(null)
  const [selectedTicketInitial, setSelectedTicketInitial] = useState(null)
  const [inspectingLeadId, setInspectingLeadId] = useState(null)
  const [inspectingLeadInitial, setInspectingLeadInitial] = useState(null)

  const listAbortRef = useRef(null)
  const statsAbortRef = useRef(null)
  const reqIdRef = useRef(0)

  // Listen to explicit workspace switches
  useEffect(() => {
    const handleWorkspaceChanged = () => {
      setPage(1)
      setWorkspaceTick((n) => n + 1)
    }
    window.addEventListener("leadflow_workspace_changed", handleWorkspaceChanged)
    return () => {
      window.removeEventListener(
        "leadflow_workspace_changed",
        handleWorkspaceChanged
      )
    }
  }, [])

  // Debounce search input by 350ms
  useEffect(() => {
    const timer = setTimeout(() => {
      const trimmed = searchInput.trim()
      setDebouncedSearch((prev) => {
        if (prev !== trimmed) {
          setPage(1)
        }
        return trimmed
      })
    }, 350)
    return () => clearTimeout(timer)
  }, [searchInput])

  // Load staff list once when permitted
  useEffect(() => {
    if (!canViewTickets || (!canAssignTicket && !canViewStaff)) return

    let cancelled = false
    apiClient
      .getStaff({ limit: 100, status: "active" })
      .then((res) => {
        if (cancelled) return
        const rows = res?.staff || res?.data?.staff || res?.data || []
        if (Array.isArray(rows)) setStaffList(rows)
      })
      .catch(() => {
        // Non-fatal if user lacks staff.view permission
      })

    return () => {
      cancelled = true
    }
  }, [canViewTickets, canAssignTicket, canViewStaff, activeWorkspaceId, workspaceTick])

  const fetchStats = useCallback(async () => {
    if (!canViewTickets) return

    if (statsAbortRef.current) {
      statsAbortRef.current.abort()
    }
    const controller = new AbortController()
    statsAbortRef.current = controller

    try {
      setStatsLoading(true)
      const res = await apiClient.getTicketStats({ signal: controller.signal })
      if (controller.signal.aborted) return
      const data = res?.data || res || {}
      setStats({
        open: Number(data.open || 0),
        in_progress: Number(data.in_progress || 0),
        overdue: Number(data.overdue || 0),
        resolvedToday: Number(data.resolvedToday || 0),
      })
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return
    } finally {
      if (!controller.signal.aborted) {
        setStatsLoading(false)
      }
    }
  }, [canViewTickets])

  const fetchTickets = useCallback(async () => {
    if (!canViewTickets) return

    if (listAbortRef.current) {
      listAbortRef.current.abort()
    }
    const controller = new AbortController()
    listAbortRef.current = controller
    const currentReqId = ++reqIdRef.current

    try {
      setLoading(true)
      setError("")

      const query = {
        page,
        limit: DEFAULT_LIMIT,
      }
      if (statusFilter !== "all") query.status = statusFilter
      if (priorityFilter !== "all") query.priority = priorityFilter
      if (assigneeFilter !== "all") query.assignedTo = assigneeFilter
      if (overdueOnly) query.overdueOnly = "true"
      if (debouncedSearch) query.search = debouncedSearch

      const res = await apiClient.getTickets(query, {
        signal: controller.signal,
      })

      if (controller.signal.aborted || currentReqId !== reqIdRef.current) return

      const payload = res?.data || res || {}
      const list = Array.isArray(payload.tickets)
        ? payload.tickets
        : Array.isArray(res?.tickets)
        ? res.tickets
        : []
      const pg = payload.pagination || res?.pagination || {}

      setTickets(list)
      setPagination({
        page: Number(pg.page || page),
        limit: Number(pg.limit || DEFAULT_LIMIT),
        total: Number(pg.total ?? list.length),
        totalPages: Math.max(1, Number(pg.totalPages || 1)),
      })
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return
      setError(err?.message || "Failed to load support tickets.")
    } finally {
      if (!controller.signal.aborted && currentReqId === reqIdRef.current) {
        setLoading(false)
      }
    }
  }, [
    canViewTickets,
    page,
    statusFilter,
    priorityFilter,
    assigneeFilter,
    overdueOnly,
    debouncedSearch,
  ])

  useEffect(() => {
    fetchStats()
    return () => {
      if (statsAbortRef.current) statsAbortRef.current.abort()
    }
  }, [fetchStats, activeWorkspaceId, workspaceTick])

  useEffect(() => {
    fetchTickets()
    return () => {
      if (listAbortRef.current) listAbortRef.current.abort()
    }
  }, [fetchTickets, activeWorkspaceId, workspaceTick])

  const handleRefreshAll = () => {
    fetchStats()
    fetchTickets()
  }

  const handleClearFilters = () => {
    setStatusFilter("all")
    setPriorityFilter("all")
    setAssigneeFilter("all")
    setOverdueOnly(false)
    setSearchInput("")
    setDebouncedSearch("")
    setPage(1)
  }

  const hasActiveFilters =
    statusFilter !== "all" ||
    priorityFilter !== "all" ||
    assigneeFilter !== "all" ||
    overdueOnly ||
    debouncedSearch.length > 0

  const handleTicketCreated = () => {
    if (page !== 1) {
      setPage(1)
    } else {
      fetchTickets()
    }
    fetchStats()
  }

  const handleTicketUpdated = (updatedTicket) => {
    if (!updatedTicket) {
      fetchTickets()
      fetchStats()
      return
    }
    const updatedId = getEntityId(updatedTicket)
    setTickets((prev) =>
      prev.map((row) =>
        getEntityId(row) === updatedId ? updatedTicket : row
      )
    )
    if (getEntityId(selectedTicketInitial) === updatedId) {
      setSelectedTicketInitial(updatedTicket)
    }
    fetchStats()
  }

  const handleTicketDeleted = (deletedId) => {
    setTickets((prev) => prev.filter((row) => getEntityId(row) !== deletedId))
    fetchTickets()
    fetchStats()
  }

  if (!canViewTickets) {
    return (
      <div className="px-4 sm:px-6 lg:px-6 py-8">
        <div className="max-w-lg mx-auto bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3 shadow-2xs">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-slate-900">Access Restricted</h1>
          <p className="text-sm text-slate-500">
            You do not have permission to view support tickets. Contact your administrator if you need access.
          </p>
        </div>
      </div>
    )
  }

  const startItem =
    pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.limit + 1
  const endItem = Math.min(
    pagination.total,
    pagination.page * pagination.limit
  )

  return (
    <div className="px-4 sm:px-6 lg:px-6 py-5 space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Ticket className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Support Tickets
            </h1>
            <p className="text-xs text-slate-500">
              Manage customer support requests, SLA deadlines, and resolution threads
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loading || statsLoading}
            className="h-9 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                loading || statsLoading ? "animate-spin text-indigo-600" : "text-slate-500"
              }`}
            />
            <span>Refresh</span>
          </button>

          {canCreateTicket && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="h-9 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Ticket</span>
            </button>
          )}
        </div>
      </div>

      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => {
            setStatusFilter(statusFilter === "open" ? "all" : "open")
            setOverdueOnly(false)
            setPage(1)
          }}
          className={`text-left p-4 rounded-2xl border bg-white shadow-2xs transition-all cursor-pointer ${
            statusFilter === "open" && !overdueOnly
              ? "border-sky-400 ring-2 ring-sky-500/15"
              : "border-slate-200/90 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">Open</span>
            <span className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
              <Inbox className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-slate-900">
            {stats.open}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Awaiting first triage
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter(statusFilter === "in_progress" ? "all" : "in_progress")
            setOverdueOnly(false)
            setPage(1)
          }}
          className={`text-left p-4 rounded-2xl border bg-white shadow-2xs transition-all cursor-pointer ${
            statusFilter === "in_progress" && !overdueOnly
              ? "border-indigo-400 ring-2 ring-indigo-500/15"
              : "border-slate-200/90 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">
              In Progress
            </span>
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Clock className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-slate-900">
            {stats.in_progress}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Actively worked by team
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setOverdueOnly((prev) => !prev)
            setStatusFilter("all")
            setPage(1)
          }}
          className={`text-left p-4 rounded-2xl border shadow-2xs transition-all cursor-pointer ${
            stats.overdue > 0
              ? overdueOnly
                ? "bg-rose-50/70 border-rose-400 ring-2 ring-rose-500/20"
                : "bg-rose-50/40 border-rose-200 hover:border-rose-300"
              : overdueOnly
              ? "bg-amber-50/60 border-amber-400 ring-2 ring-amber-500/20"
              : "bg-white border-slate-200/90 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span
              className={`text-xs font-semibold ${
                stats.overdue > 0 ? "text-rose-700" : "text-slate-500"
              }`}
            >
              Overdue
            </span>
            <span
              className={`w-8 h-8 rounded-xl flex items-center justify-center ${
                stats.overdue > 0
                  ? "bg-rose-100 text-rose-600"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              <AlertTriangle className="w-4 h-4" />
            </span>
          </div>
          <div
            className={`text-2xl font-bold ${
              stats.overdue > 0 ? "text-rose-700" : "text-slate-900"
            }`}
          >
            {stats.overdue}
          </div>
          <div
            className={`text-[11px] mt-0.5 ${
              stats.overdue > 0 ? "text-rose-600 font-medium" : "text-slate-500"
            }`}
          >
            {stats.overdue > 0 ? "Past SLA deadline" : "All tickets within SLA"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter(statusFilter === "resolved" ? "all" : "resolved")
            setOverdueOnly(false)
            setPage(1)
          }}
          className={`text-left p-4 rounded-2xl border bg-white shadow-2xs transition-all cursor-pointer ${
            statusFilter === "resolved" && !overdueOnly
              ? "border-emerald-400 ring-2 ring-emerald-500/15"
              : "border-slate-200/90 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">
              Resolved Today
            </span>
            <span className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </span>
          </div>
          <div className="text-2xl font-bold text-slate-900">
            {stats.resolvedToday}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Closed or resolved since midnight
          </div>
        </button>
      </div>

      {/* Main Filter + Table Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {/* Status Tabs */}
        <div className="px-4 pt-3 border-b border-slate-100 flex items-center gap-1 overflow-x-auto">
          {TICKET_STATUS_TABS.map((tab) => {
            const isActive = statusFilter === tab.value
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.value)
                  setPage(1)
                }}
                className={`px-3 py-2 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                  isActive
                    ? "border-indigo-600 text-indigo-600"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        {/* Search & Secondary Filters */}
        <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center gap-3 bg-slate-50/50">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search #TKT-..., subject, customer name, phone, email..."
              className="w-full h-9 pl-9 pr-8 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput("")
                  setDebouncedSearch("")
                  setPage(1)
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Priority Filter */}
            <select
              value={priorityFilter}
              onChange={(e) => {
                setPriorityFilter(e.target.value)
                setPage(1)
              }}
              aria-label="Filter by priority"
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="all">All Priorities</option>
              {TICKET_PRIORITY_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>

            {/* Assignee Filter */}
            <div className="relative flex items-center">
              <UserCheck className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <select
                value={assigneeFilter}
                onChange={(e) => {
                  setAssigneeFilter(e.target.value)
                  setPage(1)
                }}
                aria-label="Filter by assignee"
                className="h-9 pl-8 pr-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 max-w-[200px]"
              >
                <option value="all">All Assignees</option>
                <option value="me">Assigned to Me</option>
                <option value="unassigned">Unassigned</option>
                {staffList.map((member) => {
                  const id = getEntityId(member)
                  if (!id || id === getEntityId(user)) return null
                  return (
                    <option key={id} value={id}>
                      {member.name || member.email}
                    </option>
                  )
                })}
              </select>
            </div>

            {/* Overdue Only Toggle */}
            <button
              type="button"
              onClick={() => {
                setOverdueOnly((prev) => !prev)
                setPage(1)
              }}
              className={`h-9 px-3 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                overdueOnly
                  ? "bg-rose-50 border-rose-300 text-rose-700"
                  : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Overdue Only</span>
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="h-9 px-2.5 rounded-xl text-xs font-semibold text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Error Alert */}
        {error && (
          <div className="m-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              onClick={fetchTickets}
              className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Loading / Empty / Data Table */}
        {loading && tickets.length === 0 ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-400 gap-2">
            <Loader2 className="w-7 h-7 animate-spin text-indigo-500" />
            <span className="text-xs font-medium">Loading support tickets...</span>
          </div>
        ) : tickets.length === 0 ? (
          <div className="py-16 px-4 flex flex-col items-center justify-center text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
              <Ticket className="w-6 h-6" />
            </div>
            <div className="space-y-1 max-w-sm">
              <h3 className="text-sm font-bold text-slate-900">
                {hasActiveFilters ? "No matching tickets" : "No support tickets yet"}
              </h3>
              <p className="text-xs text-slate-500">
                {hasActiveFilters
                  ? "Try clearing your filters or searching with a different keyword."
                  : "Create your first support ticket to track customer inquiries and SLA targets."}
              </p>
            </div>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleClearFilters}
                className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Clear Filters
              </button>
            ) : (
              canCreateTicket && (
                <button
                  type="button"
                  onClick={() => setShowCreateModal(true)}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>New Ticket</span>
                </button>
              )
            )}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-4">Ticket</th>
                    <th className="py-3 px-4">Customer / Lead</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Priority</th>
                    <th className="py-3 px-4">Assignee</th>
                    <th className="py-3 px-4">SLA</th>
                    <th className="py-3 px-4 text-right">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {tickets.map((tkt) => {
                    const tid = getEntityId(tkt)
                    const statusMeta =
                      TICKET_STATUS_META[tkt.status] || TICKET_STATUS_META.open
                    const priorityMeta =
                      TICKET_PRIORITY_META[tkt.priority] ||
                      TICKET_PRIORITY_META.medium
                    const sla = getSlaStatusInfo(tkt)
                    const leadObj =
                      tkt.leadId && typeof tkt.leadId === "object"
                        ? tkt.leadId
                        : null

                    return (
                      <tr
                        key={tid}
                        onClick={() => {
                          setSelectedTicketId(tid)
                          setSelectedTicketInitial(tkt)
                        }}
                        className="hover:bg-indigo-50/35 transition-colors cursor-pointer group"
                      >
                        <td className="py-3.5 px-4 max-w-[300px]">
                          <div className="flex items-center gap-2 mb-1">
                            <span className="font-mono text-[11px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
                              #{tkt.ticketNumber}
                            </span>
                            <span className="text-[11px] text-slate-500 font-medium">
                              {getTicketCategoryLabel(tkt.category)}
                            </span>
                          </div>
                          <div className="font-semibold text-slate-900 group-hover:text-indigo-700 truncate">
                            {tkt.subject}
                          </div>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-medium text-slate-800 truncate max-w-[180px]">
                            {tkt.customerName || leadObj?.name || "—"}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-1.5 mt-0.5">
                            <span>
                              {tkt.customerPhone || leadObj?.phone || tkt.customerEmail || ""}
                            </span>
                            {leadObj && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">
                                <Link2 className="w-2.5 h-2.5" />
                                <span>Lead</span>
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${statusMeta.badgeClass}`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass}`}
                            />
                            <span>{statusMeta.label}</span>
                          </span>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${priorityMeta.badgeClass}`}
                          >
                            {priorityMeta.label}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          {tkt.assignedTo ? (
                            <span className="font-medium text-slate-700">
                              {tkt.assignedTo.name || tkt.assignedTo.email}
                            </span>
                          ) : (
                            <span className="text-slate-400 italic">
                              Unassigned
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${sla.pillClass}`}
                          >
                            <Clock className="w-3 h-3" />
                            <span>{sla.label}</span>
                          </span>
                        </td>

                        <td className="py-3.5 px-4 text-right text-[11px] text-slate-500 whitespace-nowrap">
                          {formatTicketDateTime(tkt.updatedAt || tkt.createdAt)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-100">
              {tickets.map((tkt) => {
                const tid = getEntityId(tkt)
                const statusMeta =
                  TICKET_STATUS_META[tkt.status] || TICKET_STATUS_META.open
                const priorityMeta =
                  TICKET_PRIORITY_META[tkt.priority] ||
                  TICKET_PRIORITY_META.medium
                const sla = getSlaStatusInfo(tkt)

                return (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => {
                      setSelectedTicketId(tid)
                      setSelectedTicketInitial(tkt)
                    }}
                    className="w-full p-4 text-left hover:bg-slate-50 transition-colors space-y-2 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
                        #{tkt.ticketNumber}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${sla.pillClass}`}
                      >
                        <Clock className="w-3 h-3" />
                        <span>{sla.label}</span>
                      </span>
                    </div>

                    <div className="text-sm font-semibold text-slate-900">
                      {tkt.subject}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusMeta.badgeClass}`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${statusMeta.dotClass}`}
                        />
                        <span>{statusMeta.label}</span>
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${priorityMeta.badgeClass}`}
                      >
                        {priorityMeta.label}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {tkt.assignedTo?.name || "Unassigned"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span className="truncate">
                        {tkt.customerName || tkt.leadId?.name || "No customer name"}
                      </span>
                      <span>{formatTicketDateTime(tkt.updatedAt || tkt.createdAt)}</span>
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Pagination Footer */}
            <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-500">
              <div>
                Showing{" "}
                <span className="font-semibold text-slate-800">
                  {startItem}–{endItem}
                </span>{" "}
                of{" "}
                <span className="font-semibold text-slate-800">
                  {pagination.total}
                </span>{" "}
                tickets
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={pagination.page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>
                <span className="px-2 font-medium text-slate-700">
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages || loading}
                  onClick={() =>
                    setPage((p) => Math.min(pagination.totalPages, p + 1))
                  }
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Create Ticket Modal */}
      <CreateTicketModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreated={handleTicketCreated}
        staffList={staffList}
      />

      {/* Ticket Detail Drawer */}
      <TicketDetailDrawer
        isOpen={Boolean(selectedTicketId)}
        ticketId={selectedTicketId}
        initialTicket={selectedTicketInitial}
        onClose={() => {
          setSelectedTicketId(null)
          setSelectedTicketInitial(null)
        }}
        onTicketUpdated={handleTicketUpdated}
        onTicketDeleted={handleTicketDeleted}
        onOpenLead={(leadId, leadSnapshot) => {
          setInspectingLeadId(leadId)
          setInspectingLeadInitial(leadSnapshot || null)
        }}
        staffList={staffList}
      />

      {/* Linked Lead Quick Drawer */}
      {inspectingLeadId && (
        <LeadDetailDrawer
          isOpen={Boolean(inspectingLeadId)}
          leadId={inspectingLeadId}
          initialLead={inspectingLeadInitial}
          onClose={() => {
            setInspectingLeadId(null)
            setInspectingLeadInitial(null)
          }}
          onLeadUpdated={() => {}}
        />
      )}
    </div>
  )
}
