"use client"

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react"
import dynamic from "next/dynamic"
import { useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { useAuth } from "@/lib/auth-context"
import { apiClient } from "@/lib/api"
import { toast } from "react-hot-toast"
import Breadcrumb from "@/components/breadcrumb"
import InBrowserAudioPlayer from "@/components/in-browser-audio-player"
import { ScrollableTabs } from "@/components/ui/scrollable-tabs"

const LeadDetailDrawer = dynamic(() => import("@/components/lead-detail-drawer"), {
  ssr: false,
})
import {
  Users,
  User,
  UserPlus,
  Plus,
  Play,
  Search,
  Filter,
  RefreshCw,
  UploadCloud,
  Calendar,
  CalendarClock,
  Mail,
  Phone,
  Tag,
  SlidersHorizontal,
  Trash2,
  Edit2,
  Eye,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Clock,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  X,
  ExternalLink,
  Shield,
  PhoneCall,
  Sparkles,
  Layers,
  Inbox,
  FileSpreadsheet,
  Save,
  Activity,
  XCircle,
  Building2,
  MapPin,
  ChevronDown,
  PhoneIncoming,
  PhoneOutgoing,
} from "lucide-react"

// Status configurations with accessible color tokens and navigation labels
const STATUS_CONFIG = {
  New: {
    label: "New",
    dotColor: "bg-blue-500",
    badgeClasses: "bg-blue-50 text-blue-700 border-blue-200/80",
    navLabel: "New Leads",
  },
  Engaged: {
    label: "Engaged",
    dotColor: "bg-amber-500",
    badgeClasses: "bg-amber-50 text-amber-700 border-amber-200/80",
    navLabel: "Active Leads",
  },
  "Proposal Sent": {
    label: "Proposal Sent",
    dotColor: "bg-purple-500",
    badgeClasses: "bg-purple-50 text-purple-700 border-purple-200/80",
    navLabel: "Proposal Sent",
  },
  "Closed-Won": {
    label: "Closed-Won",
    dotColor: "bg-emerald-500",
    badgeClasses: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
    navLabel: "Order Placed",
  },
  "Closed-Lost": {
    label: "Closed-Lost",
    dotColor: "bg-rose-500",
    badgeClasses: "bg-rose-50 text-rose-700 border-rose-200/80",
    navLabel: "Lost Leads",
  },
}

const ALL_STATUSES = ["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"]

const LEAD_SOURCES = [
  "Website",
  "Facebook",
  "Instagram",
  "Meta Ads",
  "Google Ads",
  "IndiaMART",
  "Justdial",
  "99acres",
  "Housing.com",
  "Yellow Pages",
  "Zapier",
  "Shopify",
  "WhatsApp",
  "WhatsApp Cloud API",
  "Referral",
  "Cold Outreach",
  "Inbound Call",
  "Incoming Call",
  "Outbound Call",
  "Missed Call",
  "Manual Entry",
]

const getLeadSourceLabel = (lead) => {
  const raw = String(lead?.source || "").trim()
  if (raw.toLowerCase() === "meta") {
    const platform = String(lead?.platform || lead?.metadata?.platform || "").toLowerCase()
    if (platform === "ig" || platform === "instagram") return "Instagram"
    if (platform === "fb" || platform === "facebook") return "Facebook"
    return "Meta Ads"
  }
  return raw || "Website Form"
}

const getLeadUtmSummary = (lead) => {
  const first = lead?.attribution?.firstTouch || {}
  const meta = lead?.metadata || {}
  const platform = String(lead?.platform || meta.platform || "").toLowerCase()
  const campaign = meta.utmCampaign || first.campaign || lead?.campaignName || meta.campaignName || ""
  const ad =
    meta.utmContent ||
    first.content ||
    lead?.adName ||
    meta.adName ||
    first.adId ||
    lead?.adId ||
    meta.adId ||
    ""
  const source =
    meta.utmSource ||
    first.source ||
    (platform === "ig" ? "instagram" : platform === "fb" ? "facebook" : "")
  const medium = meta.utmMedium || first.medium || ""
  return { campaign, ad, source, medium }
}

export default function LeadsClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user: authUser, hasPermission, activeWorkspace } = useAuth()

  // Granular capability flags
  const canCreateLead = typeof hasPermission === "function" ? hasPermission("leads.create") : true
  const canImportLeads = typeof hasPermission === "function" ? (hasPermission("leads.create") || hasPermission("leads.import")) : true
  const canEditLead = typeof hasPermission === "function" ? hasPermission("leads.edit*") : true
  const canDeleteLead = typeof hasPermission === "function" ? (hasPermission("leads.delete*") || hasPermission("leads.delete")) : true
  const canAssignLead = typeof hasPermission === "function" ? hasPermission("leads.assign") : true

  // URL parameters state
  const currentPage = Number(searchParams.get("page")) || 1
  const currentLimit = Number(searchParams.get("limit")) || 10
  const currentSearch = searchParams.get("search") || ""
  const currentStatus = searchParams.get("status") || "all"
  const currentSource = searchParams.get("source") || "all"
  const currentUtm =
    searchParams.get("utm") ||
    searchParams.get("utmCampaign") ||
    searchParams.get("utmContent") ||
    ""
  const currentAssignedTo = searchParams.get("assignedTo") || "all"
  const currentLeadType = searchParams.get("leadType") || "all"
  const currentFromDate = searchParams.get("fromDate") || ""
  const currentToDate = searchParams.get("toDate") || ""
  const currentSortBy = searchParams.get("sortBy") || "lastInteractionAt"
  const currentSortOrder = searchParams.get("sortOrder") || "desc"

  // Local filter inputs state for controlled form fields
  const [filterInputs, setFilterInputs] = useState({
    name: searchParams.get("name") || currentSearch || "",
    phone: searchParams.get("phone") || "",
    email: searchParams.get("email") || "",
    status: currentStatus,
    source: currentSource,
    utm: currentUtm,
    assignedTo: currentAssignedTo,
    leadType: currentLeadType,
    fromDate: currentFromDate,
    toDate: currentToDate,
    limit: currentLimit,
  })

  // Table & Data State
  const [leadsData, setLeadsData] = useState(null)
  const [leadStats, setLeadStats] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState(null)
  const [copiedId, setCopiedId] = useState(null)
  const [isFilterOpen, setIsFilterOpen] = useState(false)

  // Modals state
  const [activeLeadDetails, setActiveLeadDetails] = useState(null)
  const [activePlayingCall, setActivePlayingCall] = useState(null)
  const [loadingRecordingId, setLoadingRecordingId] = useState(null)
  const [leadCalls, setLeadCalls] = useState([])
  const [loadingCalls, setLoadingCalls] = useState(false)
  const [editingLead, setEditingLead] = useState(null)
  const [leadToDelete, setLeadToDelete] = useState(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isUpdating, setIsUpdating] = useState(false)
  const [editFormErrors, setEditFormErrors] = useState({})
  const [updatingStatusId, setUpdatingStatusId] = useState(null)
  const [staffList, setStaffList] = useState([])
  const quickSearchInputRef = useRef(null)
  const hasUserEditedQuickSearchRef = useRef(false)
  const lastSyncedUrlSearchRef = useRef(searchParams.get("name") || searchParams.get("search") || "")
  const leadsAbortRef = useRef(null)
  const leadsReqIdRef = useRef(0)

  // Table row quick Closed-Won modal state
  const [wonClosureLead, setWonClosureLead] = useState(null)
  const [wonTableAmountInput, setWonTableAmountInput] = useState("")
  const [wonTableNotesInput, setWonTableNotesInput] = useState("")
  const [wonTableAmountError, setWonTableAmountError] = useState(null)
  const [isSavingTableWon, setIsSavingTableWon] = useState(false)

  const canViewStaff = typeof hasPermission === "function" ? hasPermission("staff.view") : false

  // Fetch staff list for assignment (only when authorized to view staff)
  useEffect(() => {
    if (!authUser || !canViewStaff) return
    let isMounted = true
    apiClient
      .getStaff({ limit: 100, status: "active" })
      .then((res) => {
        if (isMounted && res && res.success && Array.isArray(res.data?.staff)) {
          setStaffList(res.data.staff)
        }
      })
      .catch((err) => {
        console.warn("Failed to load staff list:", err)
      })
    return () => {
      isMounted = false
    }
  }, [authUser, canViewStaff])

  const activeLeadId = activeLeadDetails?._id || activeLeadDetails?.id

  useEffect(() => {
    if (!activeLeadId) {
      setLeadCalls([])
      return
    }

    let isMounted = true
    setLoadingCalls(true)
    apiClient
      .getLeadCalls(activeLeadId)
      .then((res) => {
        if (isMounted && res.success && Array.isArray(res.data)) {
          setLeadCalls(res.data)
        }
      })
      .catch((err) => {
        console.error("Failed to load calls for lead:", err)
        if (isMounted) setLeadCalls([])
      })
      .finally(() => {
        if (isMounted) setLoadingCalls(false)
      })

    return () => {
      isMounted = false
    }
  }, [activeLeadId])

  // Fetch lead statistics for live tab badges
  const fetchLeadStats = useCallback(async () => {
    try {
      const res = await apiClient.getLeadStats()
      if (res.success && res.data) {
        setLeadStats(res.data)
      }
    } catch (err) {
      console.error("Failed to load lead stats:", err)
    }
  }, [])

  // Fetch leads from backend API with complete filters
  const fetchLeads = useCallback(async () => {
    if (leadsAbortRef.current) {
      leadsAbortRef.current.abort()
    }
    const controller = new AbortController()
    leadsAbortRef.current = controller
    const reqId = ++leadsReqIdRef.current

    try {
      setRefreshing(true)
      setError(null)

      const response = await apiClient.getLeads(
        {
          page: currentPage,
          limit: currentLimit,
          search: currentSearch || searchParams.get("name") || undefined,
          phone: searchParams.get("phone") || undefined,
          email: searchParams.get("email") || undefined,
          status: currentStatus !== "all" ? currentStatus : undefined,
          source: currentSource !== "all" ? currentSource : undefined,
          utm: currentUtm || undefined,
          utmSource: searchParams.get("utmSource") || undefined,
          utmMedium: searchParams.get("utmMedium") || undefined,
          utmCampaign: searchParams.get("utmCampaign") || undefined,
          utmContent: searchParams.get("utmContent") || undefined,
          utmTerm: searchParams.get("utmTerm") || undefined,
          utmId: searchParams.get("utmId") || undefined,
          adId: searchParams.get("adId") || undefined,
          formId: searchParams.get("formId") || undefined,
          assignedTo: currentAssignedTo !== "all" ? currentAssignedTo : undefined,
          leadType: currentLeadType !== "all" ? currentLeadType : undefined,
          fromDate: currentFromDate || undefined,
          toDate: currentToDate || undefined,
          sortBy: currentSortBy,
          sortOrder: currentSortOrder,
        },
        { signal: controller.signal }
      )

      if (reqId !== leadsReqIdRef.current) return

      if (response.success && response.data) {
        setLeadsData(response.data)
      } else {
        setError(response.error || "Failed to fetch leads records")
      }
    } catch (err) {
      if (err?.name === "AbortError" || reqId !== leadsReqIdRef.current) return
      console.error("Error fetching leads:", err)
      setError("Unable to connect to lead service. Please try again.")
    } finally {
      if (reqId === leadsReqIdRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [
    currentPage,
    currentLimit,
    currentSearch,
    currentStatus,
    currentSource,
    currentUtm,
    currentAssignedTo,
    currentLeadType,
    currentFromDate,
    currentToDate,
    currentSortBy,
    currentSortOrder,
    searchParams,
  ])

  useEffect(() => {
    fetchLeads()
    return () => {
      if (leadsAbortRef.current) {
        leadsAbortRef.current.abort()
      }
    }
  }, [fetchLeads, activeWorkspace])

  useEffect(() => {
    fetchLeadStats()
  }, [fetchLeadStats, activeWorkspace])

  // Refresh leads & stats immediately when active workspace switches without requiring manual refresh
  useEffect(() => {
    if (typeof window === "undefined") return
    const handleWorkspaceChange = () => {
      fetchLeads()
      fetchLeadStats()
    }
    window.addEventListener("leadflow_workspace_changed", handleWorkspaceChange)
    return () => window.removeEventListener("leadflow_workspace_changed", handleWorkspaceChange)
  }, [fetchLeads, fetchLeadStats])

  // Debounced live Quick Search (only when user actively edited Quick Search input)
  useEffect(() => {
    if (!hasUserEditedQuickSearchRef.current) return
    const typed = filterInputs.name.trim()
    const currentUrlTerm = (searchParams.get("name") || searchParams.get("search") || "").trim()
    if (typed === currentUrlTerm) {
      hasUserEditedQuickSearchRef.current = false
      return
    }

    const timer = setTimeout(() => {
      const params = new URLSearchParams(searchParams.toString())
      if (typed) {
        params.set("search", typed)
        params.set("name", typed)
      } else {
        params.delete("search")
        params.delete("name")
      }
      params.set("page", "1")
      lastSyncedUrlSearchRef.current = typed
      hasUserEditedQuickSearchRef.current = false
      router.replace(`/leads?${params.toString()}`)
    }, 350)

    return () => clearTimeout(timer)
  }, [filterInputs.name, searchParams, router])

  // Sync local inputs when URL search params change externally (preserve active typing & cursor)
  useEffect(() => {
    const nextUrlName = searchParams.get("name") || searchParams.get("search") || ""
    const isInputFocused =
      typeof document !== "undefined" &&
      quickSearchInputRef.current &&
      document.activeElement === quickSearchInputRef.current
    const urlChangedExternally = nextUrlName !== lastSyncedUrlSearchRef.current
    lastSyncedUrlSearchRef.current = nextUrlName

    if (!isInputFocused && urlChangedExternally) {
      hasUserEditedQuickSearchRef.current = false
    }

    setFilterInputs((prev) => ({
      name: isInputFocused || hasUserEditedQuickSearchRef.current ? prev.name : nextUrlName,
      phone: searchParams.get("phone") || "",
      email: searchParams.get("email") || "",
      status: searchParams.get("status") || "all",
      source: searchParams.get("source") || "all",
      utm:
        searchParams.get("utm") ||
        searchParams.get("utmCampaign") ||
        searchParams.get("utmContent") ||
        "",
      assignedTo: searchParams.get("assignedTo") || "all",
      leadType: searchParams.get("leadType") || "all",
      fromDate: searchParams.get("fromDate") || "",
      toDate: searchParams.get("toDate") || "",
      limit: Number(searchParams.get("limit")) || 10,
    }))
  }, [searchParams])

  // Apply filters to URL
  const handleApplyFilters = (e) => {
    if (e && e.preventDefault) e.preventDefault()
    hasUserEditedQuickSearchRef.current = false

    const params = new URLSearchParams()

    if (filterInputs.name.trim()) {
      params.set("search", filterInputs.name.trim())
      params.set("name", filterInputs.name.trim())
    }
    lastSyncedUrlSearchRef.current = filterInputs.name.trim()
    if (filterInputs.phone.trim()) params.set("phone", filterInputs.phone.trim())
    if (filterInputs.email.trim()) params.set("email", filterInputs.email.trim())
    if (filterInputs.status && filterInputs.status !== "all") params.set("status", filterInputs.status)
    if (filterInputs.source && filterInputs.source !== "all") params.set("source", filterInputs.source)
    if (filterInputs.utm && filterInputs.utm.trim()) params.set("utm", filterInputs.utm.trim())
    if (filterInputs.assignedTo && filterInputs.assignedTo !== "all") params.set("assignedTo", filterInputs.assignedTo)
    if (filterInputs.leadType && filterInputs.leadType !== "all") params.set("leadType", filterInputs.leadType)
    if (filterInputs.fromDate) params.set("fromDate", filterInputs.fromDate)
    if (filterInputs.toDate) params.set("toDate", filterInputs.toDate)
    if (filterInputs.limit && filterInputs.limit !== 10) params.set("limit", filterInputs.limit.toString())

    params.set("page", "1")
    router.push(`/leads?${params.toString()}`)
    toast.success("Filters applied")
  }

  // Quick switch status tab
  const handleStatusTabClick = (statusKey) => {
    const params = new URLSearchParams(searchParams.toString())
    if (statusKey === "all") {
      params.delete("status")
    } else {
      params.set("status", statusKey)
    }
    params.set("page", "1")
    router.push(`/leads?${params.toString()}`)
  }

  // Clear all filters
  const handleClearFilters = () => {
    hasUserEditedQuickSearchRef.current = false
    lastSyncedUrlSearchRef.current = ""
    setFilterInputs({
      name: "",
      phone: "",
      email: "",
      status: "all",
      source: "all",
      utm: "",
      assignedTo: "all",
      leadType: "all",
      fromDate: "",
      toDate: "",
      limit: 10,
    })
    router.push("/leads")
    toast.success("Filters cleared")
  }

  // Handle single page navigation
  const handlePageChange = (newPage) => {
    const params = new URLSearchParams(searchParams.toString())
    params.set("page", newPage.toString())
    router.push(`/leads?${params.toString()}`)
  }

  // Handle items per page change
  const handleLimitChange = (newLimit) => {
    const params = new URLSearchParams(searchParams.toString())
    params.set("limit", newLimit.toString())
    params.set("page", "1")
    router.push(`/leads?${params.toString()}`)
  }

  // Handle column sorting toggle
  const handleSort = (field) => {
    const defaultOrder = field === "lastInteractionAt" || field === "createdAt" ? "desc" : "asc"
    const newOrder = currentSortBy === field ? (currentSortOrder === "asc" ? "desc" : "asc") : defaultOrder
    const params = new URLSearchParams(searchParams.toString())
    params.set("sortBy", field)
    params.set("sortOrder", newOrder)
    router.push(`/leads?${params.toString()}`)
  }

  // Copy helper
  const handleCopy = (text, id) => {
    if (!text) return
    navigator.clipboard.writeText(text)
    setCopiedId(id)
    toast.success("Copied to clipboard")
    setTimeout(() => setCopiedId(null), 2000)
  }

  // Handle lead deletion with confirmation modal
  const handleConfirmDelete = async () => {
    if (!leadToDelete) return
    const leadId = leadToDelete._id || leadToDelete.id
    const leadName = leadToDelete.name

    try {
      setIsDeleting(true)
      const res = await apiClient.deleteLead(leadId)
      if (res.success) {
        toast.success(`Lead "${leadName}" deleted successfully`)
        setLeadToDelete(null)
        if (activeLeadDetails && (activeLeadDetails._id === leadId || activeLeadDetails.id === leadId)) {
          setActiveLeadDetails(null)
        }
        fetchLeads()
        fetchLeadStats()
      } else {
        toast.error(res.error || "Failed to delete lead")
      }
    } catch (err) {
      toast.error(err.message || "Failed to delete lead")
    } finally {
      setIsDeleting(false)
    }
  }

  // Quick lead status change directly from table row or modal (Optimistic 0ms UI feedback)
  const handleQuickStatusChange = async (leadId, newStatus, currentStatus) => {
    if (newStatus === currentStatus) return

    // Intercept Closed-Won to require confirmation and valid final amount
    if (newStatus === "Closed-Won") {
      const leadsList = leadsData?.leads || []
      const targetLead = leadsList.find((l) => (l._id || l.id) === leadId)
      if (targetLead) {
        setWonClosureLead(targetLead)
        setWonTableAmountInput(
          targetLead.closedWonAmount !== undefined && targetLead.closedWonAmount !== null && Number(targetLead.closedWonAmount) > 0
            ? String(targetLead.closedWonAmount)
            : ""
        )
        setWonTableNotesInput(targetLead.closingNotes || "")
        setWonTableAmountError(null)
      }
      return
    }

    // Optimistic local state update (0ms UI latency)
    setLeadsData((prev) => {
      if (!prev || !Array.isArray(prev.leads)) return prev
      return {
        ...prev,
        leads: prev.leads.map((l) =>
          (l._id === leadId || l.id === leadId) ? { ...l, status: newStatus } : l
        ),
      }
    })

    try {
      setUpdatingStatusId(leadId)
      const res = await apiClient.updateLeadStatus(leadId, newStatus)
      if (res.success) {
        toast.success(`Lead moved to "${newStatus}"`)
        fetchLeadStats()
        if (activeLeadDetails && (activeLeadDetails._id === leadId || activeLeadDetails.id === leadId)) {
          setActiveLeadDetails((prev) => ({ ...prev, status: newStatus }))
        }
      } else {
        toast.error(res.error || "Failed to update status")
        fetchLeads()
      }
    } catch (err) {
      toast.error(err.message || "Failed to update status")
      fetchLeads()
    } finally {
      setUpdatingStatusId(null)
    }
  }

  // Handle Confirmed Closed-Won Submission from Table row
  const handleConfirmTableWonClosure = async (e) => {
    if (e) e.preventDefault()
    if (!wonClosureLead) return
    setWonTableAmountError(null)
    const amountNum = Number(wonTableAmountInput)
    if (!wonTableAmountInput || isNaN(amountNum) || amountNum <= 0) {
      setWonTableAmountError("A valid final closed won amount (greater than 0) is required when marking a lead as Closed-Won.")
      return
    }
    try {
      setIsSavingTableWon(true)
      const targetLeadId = wonClosureLead._id || wonClosureLead.id
      const res = await apiClient.updateLead(targetLeadId, {
        status: "Closed-Won",
        closedWonAmount: amountNum,
        closingNotes: wonTableNotesInput ? wonTableNotesInput.trim() : undefined,
      })
      if (res && res.success && res.data) {
        toast.success(`Deal Closed-Won for ${res.data.currency || wonClosureLead.currency || "INR"} ${amountNum.toLocaleString()}!`)
        setWonClosureLead(null)
        fetchLeads()
        fetchLeadStats()
        if (activeLeadDetails && (activeLeadDetails._id === targetLeadId || activeLeadDetails.id === targetLeadId)) {
          setActiveLeadDetails(res.data)
        }
      } else {
        const errMsg = res?.error || "Failed to mark deal as Closed-Won"
        setWonTableAmountError(errMsg)
        toast.error(errMsg)
      }
    } catch (err) {
      const errMsg = err.message || "Failed to mark deal as Closed-Won"
      setWonTableAmountError(errMsg)
      toast.error(errMsg)
    } finally {
      setIsSavingTableWon(false)
    }
  }

  const handleCancelTableWonClosure = () => {
    setWonClosureLead(null)
    setWonTableAmountError(null)
  }

  // Open Edit modal
  const handleOpenEditModal = (lead) => {
    setEditingLead({
      _id: lead._id || lead.id,
      name: lead.name || "",
      email: lead.email || "",
      phone: lead.phone || "",
      company: lead.company || lead.metadata?.company || "",
      city: lead.city || "",
      status: lead.status || "New",
      source: lead.source || "Website Form",
      assignedTo: lead.assignedTo || "Unassigned",
      message: lead.message || "",
      closedWonAmount: lead.closedWonAmount !== undefined && lead.closedWonAmount !== null && Number(lead.closedWonAmount) > 0 ? String(lead.closedWonAmount) : "",
      closingNotes: lead.closingNotes || "",
      expectedDealAmount: lead.expectedDealAmount,
      currency: lead.currency || "INR",
    })
    setEditFormErrors({})
  }

  // Save Edit modal changes
  const handleSaveEdit = async (e) => {
    e.preventDefault()
    if (!editingLead) return

    const errors = {}
    if (!editingLead.name.trim()) errors.name = "Lead name is required"
    const trimmedEmail = (editingLead.email || "").trim()
    if (trimmedEmail) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
      if (!emailRegex.test(trimmedEmail)) {
        errors.email = "Enter a valid email address"
      }
    }

    if (editingLead.status === "Closed-Won") {
      const wonAmt = Number(editingLead.closedWonAmount)
      if (!editingLead.closedWonAmount || isNaN(wonAmt) || wonAmt <= 0) {
        errors.closedWonAmount = "A valid final closed won amount (greater than 0) is required when marking a lead as Closed-Won."
      }
    }

    if (Object.keys(errors).length > 0) {
      setEditFormErrors(errors)
      toast.error("Please resolve the validation errors")
      return
    }

    try {
      setIsUpdating(true)
      const payload = {
        name: editingLead.name.trim(),
        email: editingLead.email.trim().toLowerCase(),
        phone: editingLead.phone.trim(),
        company: (editingLead.company || "").trim(),
        city: (editingLead.city || "").trim(),
        status: editingLead.status,
        source: editingLead.source.trim(),
        assignedTo: editingLead.assignedTo.trim(),
        message: editingLead.message.trim(),
      }

      if (editingLead.status === "Closed-Won") {
        payload.closedWonAmount = Number(editingLead.closedWonAmount)
        if (editingLead.closingNotes) {
          payload.closingNotes = editingLead.closingNotes.trim()
        }
      }

      const res = await apiClient.updateLead(editingLead._id, payload)
      if (res.success) {
        toast.success(`Lead "${editingLead.name}" updated successfully`)
        setEditingLead(null)
        fetchLeads()
        fetchLeadStats()
        if (activeLeadDetails && (activeLeadDetails._id === editingLead._id || activeLeadDetails.id === editingLead._id)) {
          setActiveLeadDetails((prev) => ({ ...prev, ...payload }))
        }
      } else {
        toast.error(res.error || "Failed to update lead")
      }
    } catch (err) {
      toast.error(err.message || "Failed to update lead")
    } finally {
      setIsUpdating(false)
    }
  }

  // Leads data list
  const allLeadsList = leadsData?.leads || []

  // Handle Play Recording for Lead table row
  const handlePlayRecording = async (lead) => {
    if (!lead) return
    const leadIdStr = String(lead._id || lead.id || "")
    if (!leadIdStr) {
      toast.error("Lead identifier missing.")
      return
    }

    // Toggle off if currently playing this lead's recording (0ms instant toggle)
    if (
      activePlayingCall &&
      (activePlayingCall.leadId === leadIdStr ||
        (lead.phone && (activePlayingCall.leadPhone === lead.phone || activePlayingCall.number === lead.phone)))
    ) {
      setActivePlayingCall(null)
      return
    }

    // Millisecond-fast instant playback: If lead already has latestCallId from API, open player immediately in 0ms!
    if (lead.latestCallId) {
      setActivePlayingCall({
        _id: lead.latestCallId,
        id: lead.latestCallId,
        callId: lead.latestCallId,
        leadId: leadIdStr,
        leadPhone: lead.phone,
        leadName: lead.name,
        agentName: lead.assignedTo || "Agent",
        recording: {
          duration: lead.latestRecordingDuration || 0,
          status: "stored",
        },
      })
      toast.success(`Playing recording for ${lead.name || "lead"}`)
      return
    }

    setLoadingRecordingId(leadIdStr)
    try {
      // 1. Fetch call records associated with this lead
      const res = await apiClient.getLeadCalls(leadIdStr)
      const calls = res?.success && Array.isArray(res.data) ? res.data : []

      if (calls.length === 0) {
        toast.error(`No call recordings found for ${lead.name || "this lead"}.`)
        return
      }

      // 2. Identify the latest call with an audio recording (sorted newest first)
      const getCallTime = (c) => {
        const t = c.startTimeMs || c.startedAt || c.createdAt || c.recording?.createdAt || c.metadata?.recordingUploadedAt || c.timestamp
        return t ? new Date(t).getTime() : 0
      }
      const sortedCalls = [...calls].sort((a, b) => getCallTime(b) - getCallTime(a))

      const isPlayable = (c) => {
        if (!c) return false
        if (c.recording?.status === "skipped_dnr" || c.recording?.status === "expired" || c.recording?.status === "failed") {
          return false
        }
        const hasGridFsFile = Boolean(c.recording?.mp3FileId || c.recording?.fileId)
        const hasImageKitFile = Boolean(
          c.recording?.imagekitMp3Url ||
          c.recording?.imagekitUrl ||
          c.recording?.imagekitFileId ||
          c.recording?.imagekitMp3FileId ||
          c.recording?.provider === "imagekit"
        )
        const hasRemoteUrl = Boolean(c.remoteRecordingUrl || c.recordingUrl || c.metadata?.recordingUrl)
        const hasValidStatus = c.recording?.status === "stored" || c.recording?.status === "ready"
        const hasSize = Boolean(c.recording?.sizeBytes > 0 || c.recording?.mp3SizeBytes > 0 || c.metadata?.recordingSizeBytes > 0)
        return (
          (hasGridFsFile && (hasSize || hasValidStatus)) ||
          (hasImageKitFile && (hasSize || hasValidStatus || c.hasRecording)) ||
          (hasValidStatus && hasRemoteUrl) ||
          Boolean(c.hasRecording && hasRemoteUrl)
        )
      }

      const playableCall = sortedCalls.find(isPlayable)

      if (!playableCall) {
        // Provide informative feedback if recordings were skipped or expired
        const hasDnr = calls.some((c) => c.recording?.status === "skipped_dnr")
        const hasExpired = calls.some((c) => c.recording?.status === "expired")
        if (hasDnr) {
          toast.error("Call recording skipped due to Do-Not-Record compliance policy.")
        } else if (hasExpired) {
          toast.error("Call recording has expired per the 30-day retention policy.")
        } else {
          toast.error(`No audio recording available for ${lead.name || "this lead"}.`)
        }
        return
      }

      // 3. Set the active playing call with all necessary player metadata
      const callId = playableCall._id || playableCall.id || playableCall.clientCallId
      setActivePlayingCall({
        ...playableCall,
        callId,
        leadId: leadIdStr,
        leadPhone: lead.phone || playableCall.number || playableCall.phone,
        leadName: lead.name,
        agentName: playableCall.agentName || playableCall.agentId?.name || lead.assignedTo || "Agent",
      })
      toast.success(`Playing recording for ${lead.name || "lead"}`)
    } catch (err) {
      console.error("Failed to load recording for lead:", err)
      toast.error(err.message || "Failed to load recording for this lead.")
    } finally {
      setLoadingRecordingId(null)
    }
  }

  // Filter count badge calculation
  const activeFiltersCount = useMemo(() => {
    let count = 0
    if (filterInputs.name.trim()) count++
    if (filterInputs.phone.trim()) count++
    if (filterInputs.email.trim()) count++
    if (filterInputs.status && filterInputs.status !== "all") count++
    if (filterInputs.source && filterInputs.source !== "all") count++
    if (filterInputs.utm && filterInputs.utm.trim()) count++
    if (filterInputs.assignedTo && filterInputs.assignedTo !== "all") count++
    if (filterInputs.leadType && filterInputs.leadType !== "all") count++
    if (filterInputs.fromDate) count++
    if (filterInputs.toDate) count++
    return count
  }, [filterInputs])

  // Real data metrics
  const totalLeads = leadsData?.total || 0
  const totalPages = leadsData?.totalPages || 1
  const startRecord = totalLeads === 0 ? 0 : (currentPage - 1) * currentLimit + 1
  const endRecord = Math.min(currentPage * currentLimit, totalLeads)

  // Quick navigation status tabs with real database counts
  const statusTabs = [
    { key: "all", label: "All Leads", count: leadStats?.total ?? totalLeads },
    { key: "New", label: "New Leads", count: leadStats?.statusCounts?.New ?? 0 },
    { key: "Engaged", label: "Active Leads", count: leadStats?.statusCounts?.Engaged ?? 0 },
    { key: "Proposal Sent", label: "Proposal Sent", count: leadStats?.statusCounts?.["Proposal Sent"] ?? 0 },
    { key: "Closed-Won", label: "Order Placed", count: leadStats?.statusCounts?.["Closed-Won"] ?? 0 },
    { key: "Closed-Lost", label: "Lost Leads", count: leadStats?.statusCounts?.["Closed-Lost"] ?? 0 },
  ]

  const displayTitle =
    currentStatus === "all"
      ? "All Leads"
      : STATUS_CONFIG[currentStatus]?.navLabel || `${currentStatus} Leads`

  return (
    <>
      <div className="w-full max-w-full min-w-0 overflow-x-hidden px-4 sm:px-6 lg:px-6 py-5 space-y-5 animate-in fade-in duration-200">
      {/* =========================================================================
          PAGE HEADER & PRIMARY ACTIONS
      ========================================================================= */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 pb-3 sm:pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">Manage Leads</h1>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              fetchLeads()
              fetchLeadStats()
            }}
            disabled={refreshing}
            className="inline-flex items-center space-x-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 shadow-2xs transition-colors cursor-pointer"
            title="Refresh Leads Data"
            aria-label="Refresh Leads Data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin text-indigo-600" : "text-slate-500"}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {canImportLeads && (
            <Link
              href="/tools/import-leads"
              className="inline-flex items-center space-x-1.5 px-3 sm:px-3.5 py-1.5 sm:py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg shadow-2xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <UploadCloud className="w-4 h-4 text-slate-500 shrink-0" />
              <span>Import Leads</span>
            </Link>
          )}

          {canCreateLead && (
            <Link
              href="/leads/new"
              className="inline-flex items-center space-x-1.5 px-3.5 sm:px-4 py-1.5 sm:py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>Add Lead</span>
            </Link>
          )}
        </div>
      </div>

      {/* =========================================================================
          STATUS QUICK NAVIGATION TAB BAR (Clean White & Light-Blue Palette)
      ========================================================================= */}
      <ScrollableTabs
        className="border-b border-slate-200"
        scrollClassName="gap-1 pb-1"
        ariaLabel="Lead pipeline status tabs"
      >
        {statusTabs.map((tab) => {
          const isActive = currentStatus === tab.key || (tab.key === "all" && currentStatus === "all")
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => handleStatusTabClick(tab.key)}
              className={`inline-flex items-center px-3 sm:px-3.5 py-2 text-xs font-medium rounded-t-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 focus:outline-none focus:ring-1 focus:ring-blue-400 ${
                isActive
                  ? "bg-blue-50/80 text-blue-700 border-blue-600 font-semibold"
                  : "bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 border-transparent"
              }`}
            >
              <span>{tab.label}</span>
              {tab.key === "New" && (
                <span className="ml-1.5 px-1.5 py-0.5 text-[11px] font-bold rounded-full bg-blue-100 text-blue-700 border border-blue-200/80 leading-none">
                  {tab.count}
                </span>
              )}
            </button>
          )
        })}
      </ScrollableTabs>

      {/* =========================================================================
          SEARCH & FILTER CONTROLS BAR
      ========================================================================= */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-3.5 space-y-3">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-3">
          {/* Quick Search Input */}
          <div className="relative w-full sm:max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={quickSearchInputRef}
              type="text"
              placeholder="Search leads by name, email, or phone number..."
              value={filterInputs.name}
              onChange={(e) => {
                hasUserEditedQuickSearchRef.current = true
                setFilterInputs({ ...filterInputs, name: e.target.value })
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleApplyFilters(e)
              }}
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white transition-colors"
            />
          </div>

          {/* Filter Bar Controls */}
          <div className="grid grid-cols-2 gap-2 w-full sm:flex sm:flex-wrap sm:items-center sm:w-auto sm:justify-end">
            <button
              type="button"
              onClick={handleApplyFilters}
              className="inline-flex items-center justify-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs transition-colors cursor-pointer whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Search</span>
            </button>

            <button
              type="button"
              onClick={() => setIsFilterOpen((prev) => !prev)}
              className={`inline-flex items-center justify-center space-x-1.5 px-3 py-2 text-xs font-medium border rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                isFilterOpen || activeFiltersCount > 0
                  ? "bg-indigo-50 border-indigo-200 text-indigo-700 font-semibold"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Filters</span>
              {activeFiltersCount > 0 && (
                <span className="w-4 h-4 rounded-full bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {activeFiltersCount}
                </span>
              )}
            </button>

            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="col-span-2 sm:col-span-1 px-2.5 py-1.5 sm:py-2 text-xs text-slate-500 hover:text-slate-800 transition-colors cursor-pointer text-center"
                title="Reset all filters"
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>

        {/* Expandable Advanced Filters Panel */}
        {isFilterOpen && (
          <form onSubmit={handleApplyFilters} className="pt-3 border-t border-slate-100 space-y-3.5 animate-in fade-in">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {/* Phone Filter */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Phone Number
                </label>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={filterInputs.phone}
                    onChange={(e) => setFilterInputs({ ...filterInputs, phone: e.target.value })}
                    placeholder="Filter by phone..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-mono"
                  />
                </div>
              </div>

              {/* Email Filter */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={filterInputs.email}
                    onChange={(e) => setFilterInputs({ ...filterInputs, email: e.target.value })}
                    placeholder="Filter by email..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-mono"
                  />
                </div>
              </div>

              {/* Status Filter */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Pipeline Status
                </label>
                <select
                  value={filterInputs.status}
                  onChange={(e) => setFilterInputs({ ...filterInputs, status: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white cursor-pointer"
                >
                  <option value="all">All Statuses</option>
                  {ALL_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              {/* Lead Source Filter */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Lead Source
                </label>
                <select
                  value={filterInputs.source}
                  onChange={(e) => setFilterInputs({ ...filterInputs, source: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white cursor-pointer"
                >
                  <option value="all">All Sources</option>
                  {LEAD_SOURCES.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              </div>

              {/* Campaign / Ad / UTM Filter */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Campaign / Ad / UTM
                </label>
                <div className="relative">
                  <Layers className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={filterInputs.utm}
                    onChange={(e) => setFilterInputs({ ...filterInputs, utm: e.target.value })}
                    placeholder="e.g. Summer Sale, Ad #1, utm..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                  />
                </div>
              </div>

              {/* From Date */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  From Date
                </label>
                <input
                  type="date"
                  value={filterInputs.fromDate}
                  onChange={(e) => setFilterInputs({ ...filterInputs, fromDate: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                />
              </div>

              {/* To Date */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  To Date
                </label>
                <input
                  type="date"
                  value={filterInputs.toDate}
                  onChange={(e) => setFilterInputs({ ...filterInputs, toDate: e.target.value })}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                />
              </div>

              {/* Assigned Representative */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Assigned To
                </label>
                <input
                  type="text"
                  placeholder="e.g. Unassigned"
                  value={filterInputs.assignedTo === "all" ? "" : filterInputs.assignedTo}
                  onChange={(e) => setFilterInputs({ ...filterInputs, assignedTo: e.target.value || "all" })}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                />
              </div>

              {/* Items per Page */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Page Limit
                </label>
                <select
                  value={filterInputs.limit}
                  onChange={(e) => setFilterInputs({ ...filterInputs, limit: Number(e.target.value) })}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white cursor-pointer"
                >
                  <option value={10}>10 per page</option>
                  <option value={25}>25 per page</option>
                  <option value={50}>50 per page</option>
                  <option value={100}>100 per page</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={handleClearFilters}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                Clear Filters
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs transition-colors cursor-pointer"
              >
                Apply Advanced Filters
              </button>
            </div>
          </form>
        )}
      </div>

      {/* =========================================================================
          LEADS DATA TABLE
      ========================================================================= */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden max-w-full">
        {/* Table Summary Bar */}
        <div className="px-4 py-3 bg-slate-50/60 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
          <div className="text-slate-700 font-semibold text-xs">
            All Leads: <span className="font-bold text-slate-900">{totalLeads}</span>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto thin-scrollbar max-w-full">
            <span className="text-slate-400 whitespace-nowrap shrink-0">Sort by:</span>
            <button
              type="button"
              onClick={() => handleSort("lastInteractionAt")}
              className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentSortBy === "lastInteractionAt"
                  ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <span>Latest Interaction</span>
              <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
            </button>
            <button
              type="button"
              onClick={() => handleSort("createdAt")}
              className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentSortBy === "createdAt"
                  ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <span>Date</span>
              <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
            </button>
            <button
              type="button"
              onClick={() => handleSort("name")}
              className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentSortBy === "name"
                  ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <span>Name</span>
              <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
            </button>
          </div>
        </div>

        {/* Mobile Card View (< md) */}
        <div className="md:hidden divide-y divide-slate-100">
          {loading ? (
            <div className="py-16 px-4 text-center text-slate-500 flex flex-col items-center justify-center space-y-3">
              <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin" />
              <p className="text-xs font-medium text-slate-600">Loading leads database from Atlas...</p>
            </div>
          ) : error ? (
            <div className="py-12 px-4 text-center flex flex-col items-center justify-center space-y-2 text-rose-600">
              <AlertCircle className="w-8 h-8" />
              <p className="font-semibold text-xs">{error}</p>
              <button
                type="button"
                onClick={() => fetchLeads()}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-2xs mt-2 transition-colors cursor-pointer"
              >
                Try Again
              </button>
            </div>
          ) : allLeadsList.length === 0 ? (
            <div className="py-14 px-4 text-center flex flex-col items-center justify-center">
              <div className="w-14 h-14 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 mb-3 shadow-2xs">
                <Users className="w-7 h-7 stroke-[1.8]" />
              </div>
              <h3 className="text-sm font-bold text-slate-900 mb-1">No leads found</h3>
              <p className="text-xs text-slate-500 max-w-sm mb-5 leading-relaxed">
                {activeFiltersCount > 0 || currentStatus !== "all"
                  ? "No leads match your current filter parameters. Try clearing or relaxing your search filters."
                  : "Your leads will appear here when you add them or capture them through your website lead feeds."}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {activeFiltersCount > 0 || currentStatus !== "all" ? (
                  <button
                    type="button"
                    onClick={handleClearFilters}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg shadow-2xs transition-colors cursor-pointer"
                  >
                    <Filter className="w-3.5 h-3.5 text-slate-400" />
                    <span>Reset Filters</span>
                  </button>
                ) : null}
                <Link
                  href="/leads/new"
                  className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Your First Lead</span>
                </Link>
              </div>
            </div>
          ) : (
            allLeadsList.map((lead, idx) => {
              const leadIdStr = lead._id || lead.id || `lead-${idx}`
              const statusInfo = STATUS_CONFIG[lead.status] || {
                label: lead.status || "New",
                dotColor: "bg-slate-400",
                badgeClasses: "bg-slate-50 text-slate-700 border-slate-200",
              }
              const isPlayingThisLead =
                activePlayingCall &&
                (activePlayingCall.leadId === leadIdStr ||
                  (lead.phone && (activePlayingCall.leadPhone === lead.phone || activePlayingCall.number === lead.phone)))

              return (
                <div key={leadIdStr} className="p-3.5 space-y-2.5 hover:bg-slate-50/80 transition-colors">
                  {/* Top Row: Avatar, Name/Company/City + Action Icons */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start space-x-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-xs uppercase shrink-0 mt-0.5">
                        {lead.name ? lead.name.charAt(0) : "L"}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setActiveLeadDetails(lead)}
                            className="font-bold text-xs text-slate-900 hover:text-indigo-600 transition-colors text-left truncate max-w-[180px] cursor-pointer"
                          >
                            {lead.name}
                          </button>
                          {(lead.metadata?.captureSource === "ANDROID_AUTO_CALL_CAPTURE" || lead.metadata?.autoCaptured === true) && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                              <PhoneIncoming className="w-2.5 h-2.5 text-amber-600" />
                              <span>Auto</span>
                            </span>
                          )}
                        </div>
                        {lead.company ? (
                          <p className="text-[11px] text-indigo-600 font-medium truncate flex items-center gap-1 mt-0.5">
                            <Building2 className="w-3 h-3 text-indigo-500 shrink-0" />
                            <span className="truncate">{lead.company}</span>
                          </p>
                        ) : null}
                        {lead.city ? (
                          <p className="text-[11px] text-slate-500 font-medium truncate flex items-center gap-1">
                            <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="truncate">{lead.city}</span>
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center space-x-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setActiveLeadDetails(lead)}
                        className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                        title="Quick View Lead Details"
                        aria-label={`View details for ${lead.name}`}
                      >
                        <Eye className="w-4 h-4" />
                      </button>

                      {Boolean(lead.hasRecording) && (
                        <button
                          type="button"
                          onClick={() => handlePlayRecording(lead)}
                          disabled={loadingRecordingId === leadIdStr}
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
                            isPlayingThisLead
                              ? "text-emerald-700 bg-emerald-100/90 hover:bg-emerald-200 ring-1 ring-emerald-400"
                              : "text-slate-500 hover:text-emerald-600 hover:bg-emerald-50"
                          }`}
                          title={isPlayingThisLead ? "Close Playing Recording" : "Play Call Recording"}
                          aria-label={`Play call recording for ${lead.name}`}
                        >
                          {loadingRecordingId === leadIdStr ? (
                            <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
                          ) : (
                            <Play className={`w-4 h-4 fill-current ${isPlayingThisLead ? "text-emerald-600" : ""}`} />
                          )}
                        </button>
                      )}

                      {canEditLead && (
                        <button
                          type="button"
                          onClick={() => handleOpenEditModal(lead)}
                          className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                          title="Edit Lead"
                          aria-label={`Edit ${lead.name}`}
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                      )}

                      {canDeleteLead && (
                        <button
                          type="button"
                          onClick={() => setLeadToDelete(lead)}
                          className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                          title="Delete Lead"
                          aria-label={`Delete ${lead.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Contact & Meta Row */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] font-mono text-slate-600">
                    {lead.phone && (
                      <a href={`tel:${lead.phone}`} className="flex items-center space-x-1.5 hover:text-indigo-600 truncate">
                        <Phone className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="truncate">{lead.phone}</span>
                      </a>
                    )}
                    {lead.email && (
                      <a href={`mailto:${lead.email}`} className="flex items-center space-x-1.5 hover:text-indigo-600 truncate">
                        <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="truncate">{lead.email}</span>
                      </a>
                    )}
                  </div>

                  {/* Bottom Bar: Stage Selector + Source/Owner/Date */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="relative inline-flex items-center w-[134px]">
                      <select
                        value={lead.status || "New"}
                        onChange={(e) => handleQuickStatusChange(leadIdStr, e.target.value, lead.status)}
                        disabled={updatingStatusId === leadIdStr}
                        aria-label={`Update pipeline status for ${lead.name}`}
                        className={`w-full text-[11px] font-semibold rounded-md pl-5 pr-5 py-1 border transition-colors cursor-pointer appearance-none focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50 truncate shadow-2xs ${statusInfo.badgeClasses}`}
                      >
                        {ALL_STATUSES.map((s) => (
                          <option key={s} value={s} className="bg-white text-slate-800 font-medium py-1">
                            {s} {s === "Engaged" ? "(Active)" : s === "Closed-Won" ? "(Won)" : s === "Closed-Lost" ? "(Lost)" : ""}
                          </option>
                        ))}
                      </select>
                      <span className={`w-1.5 h-1.5 rounded-full absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none ${statusInfo.dotColor}`} />
                      <ChevronDown className="w-3 h-3 text-slate-400 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-medium">
                        <Tag className="w-2.5 h-2.5 text-slate-400" />
                        <span>{getLeadSourceLabel(lead)}</span>
                      </span>
                      {(() => {
                        const utm = getLeadUtmSummary(lead)
                        if (!utm.campaign && !utm.ad && !(utm.source && utm.medium)) return null
                        return (
                          <>
                            {utm.campaign && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/80 text-[10px] font-medium max-w-[140px] truncate"
                                title={`Campaign: ${utm.campaign}`}
                              >
                                {utm.campaign}
                              </span>
                            )}
                            {utm.ad && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200/80 text-[10px] font-medium max-w-[130px] truncate"
                                title={`Ad: ${utm.ad}`}
                              >
                                Ad: {utm.ad}
                              </span>
                            )}
                            {!utm.campaign && !utm.ad && utm.source && utm.medium && (
                              <span
                                className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-50 text-slate-500 border border-slate-200 text-[10px] font-mono max-w-[140px] truncate"
                                title={`${utm.source} • ${utm.medium}`}
                              >
                                {utm.source} &bull; {utm.medium}
                              </span>
                            )}
                          </>
                        )
                      })()}
                      <span className="truncate max-w-[110px]">
                        {lead.ownerId?.name || (lead.assignedTo && lead.assignedTo !== "Unassigned" ? lead.assignedTo : "Unassigned")}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {lead.createdAt
                          ? new Date(lead.createdAt).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                            })
                          : ""}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Table Content (>= md) */}
        <div className="hidden md:block overflow-x-auto lg:overflow-x-visible w-full">
          <table className="w-full text-left border-collapse text-xs min-w-[780px] lg:min-w-0 lg:table-fixed">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider text-[10px] xl:text-[11px]">
                <th className="py-3 px-2.5 xl:px-3 lg:w-[17.5%] cursor-pointer hover:text-slate-900" onClick={() => handleSort("name")}>
                  <div className="flex items-center space-x-1">
                    <span>Name</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
                  </div>
                </th>
                <th className="py-3 px-2.5 xl:px-3 lg:w-[18%]">Contact Details</th>
                <th className="py-3 px-2 xl:px-2.5 lg:w-[10%]">Source</th>
                <th className="py-3 px-2 xl:px-2.5 lg:w-[13%]">Pipeline Status</th>
                <th className="py-3 px-2 xl:px-2.5 lg:w-[10%]">Assigned To</th>
                <th className="py-3 px-2 xl:px-2.5 lg:w-[10.5%] cursor-pointer hover:text-slate-900" onClick={() => handleSort("lastInteractionAt")}>
                  <div className="flex items-center space-x-1">
                    <span className="truncate">Last Interaction</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
                  </div>
                </th>
                <th className="py-3 px-2 xl:px-2.5 lg:w-[9.5%] cursor-pointer hover:text-slate-900" onClick={() => handleSort("createdAt")}>
                  <div className="flex items-center space-x-1">
                    <span className="truncate">Created Date</span>
                    <ArrowUpDown className="w-3 h-3 text-slate-400 shrink-0" />
                  </div>
                </th>
                <th className="py-3 px-2 xl:px-2.5 lg:w-[11.5%] text-right">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 text-slate-700">
              {loading ? (
                /* Loading State Rows */
                <tr>
                  <td colSpan={8} className="py-16 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center space-y-3">
                      <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                      <p className="text-xs font-medium text-slate-600">Loading leads database from Atlas...</p>
                    </div>
                  </td>
                </tr>
              ) : error ? (
                /* Error State Row */
                <tr>
                  <td colSpan={8} className="py-12 text-center">
                    <div className="flex flex-col items-center justify-center space-y-2 text-rose-600">
                      <AlertCircle className="w-8 h-8" />
                      <p className="font-semibold text-xs">{error}</p>
                      <button
                        type="button"
                        onClick={() => fetchLeads()}
                        className="px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-2xs mt-2 transition-colors cursor-pointer"
                      >
                        Try Again
                      </button>
                    </div>
                  </td>
                </tr>
              ) : allLeadsList.length === 0 ? (
                /* Empty State */
                <tr>
                  <td colSpan={8} className="py-16 sm:py-20 text-center">
                    <div className="max-w-md mx-auto px-4 flex flex-col items-center justify-center animate-in fade-in duration-200">
                      <div className="w-16 h-16 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 mb-4 shadow-2xs">
                        <Users className="w-8 h-8 stroke-[1.8]" />
                      </div>

                      <h3 className="text-base font-bold text-slate-900 mb-1">
                        No leads found
                      </h3>

                      <p className="text-xs text-slate-500 max-w-sm mb-6 leading-relaxed">
                        {activeFiltersCount > 0 || currentStatus !== "all"
                          ? "No leads match your current filter parameters. Try clearing or relaxing your search filters."
                          : "Your leads will appear here when you add them or capture them through your website lead feeds."}
                      </p>

                      <div className="flex flex-wrap items-center justify-center gap-3">
                        {activeFiltersCount > 0 || currentStatus !== "all" ? (
                          <button
                            type="button"
                            onClick={handleClearFilters}
                            className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg shadow-2xs transition-colors cursor-pointer"
                          >
                            <Filter className="w-3.5 h-3.5 text-slate-400" />
                            <span>Reset Filters</span>
                          </button>
                        ) : null}

                        <Link
                          href="/leads/new"
                          className="inline-flex items-center space-x-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-colors cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          <span>Add Your First Lead</span>
                        </Link>
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                /* Leads Rows */
                allLeadsList.map((lead, idx) => {
                  const leadIdStr = lead._id || lead.id || `lead-${idx}`
                  const shortId = leadIdStr.slice(-6).toUpperCase()
                  const statusInfo = STATUS_CONFIG[lead.status] || {
                    label: lead.status || "New",
                    dotColor: "bg-slate-400",
                    badgeClasses: "bg-slate-50 text-slate-700 border-slate-200",
                  }

                  return (
                    <tr
                      key={leadIdStr}
                      className="hover:bg-slate-50/80 transition-colors"
                    >



                      {/* 3. Name & Company */}
                      <td className="py-3 px-2.5 xl:px-3 font-semibold text-slate-900">
                        <div className="flex items-center space-x-2 min-w-0">
                          <div className="w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-[11px] uppercase shrink-0">
                            {lead.name ? lead.name.charAt(0) : "L"}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1 min-w-0">
                              <p
                                onClick={() => setActiveLeadDetails(lead)}
                                className="font-bold text-slate-900 truncate hover:text-indigo-600 transition-colors cursor-pointer"
                                title={lead.name}
                              >
                                {lead.name}
                              </p>
                              {(lead.metadata?.captureSource === "ANDROID_AUTO_CALL_CAPTURE" || lead.metadata?.autoCaptured === true) && (() => {
                                const isOutboundAuto =
                                  lead.metadata?.callDirection === "OUTGOING" ||
                                  lead.source === "Outbound Call"
                                const isMissedAuto =
                                  lead.metadata?.callDirection === "MISSED" ||
                                  lead.source === "Missed Call"
                                return (
                                  <span
                                    className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded text-[9px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 shrink-0"
                                    title={
                                      isOutboundAuto
                                        ? "Auto-captured from answered outgoing call"
                                        : isMissedAuto
                                          ? "Auto-captured from missed call"
                                          : "Auto-captured from incoming call"
                                    }
                                  >
                                    {isOutboundAuto ? (
                                      <PhoneOutgoing className="w-2.5 h-2.5 text-amber-600" />
                                    ) : (
                                      <PhoneIncoming className="w-2.5 h-2.5 text-amber-600" />
                                    )}
                                    <span>Auto</span>
                                  </span>
                                )
                              })()}
                            </div>
                            {lead.company ? (
                              <p className="text-[11px] text-indigo-600 font-medium truncate flex items-center gap-1" title={lead.company}>
                                <Building2 className="w-3 h-3 text-indigo-500 shrink-0" />
                                <span className="truncate">{lead.company}</span>
                              </p>
                            ) : lead.message ? (
                              <p className="text-[11px] text-slate-400 font-normal truncate" title={lead.message}>
                                {lead.message}
                              </p>
                            ) : null}
                            {lead.city ? (
                              <p className="text-[11px] text-slate-500 font-medium truncate flex items-center gap-1" title={lead.city}>
                                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="truncate">{lead.city}</span>
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      {/* 4. Contact Details (Email & Phone) */}
                      <td className="py-3 px-2.5 xl:px-3 font-mono text-slate-600">
                        <div className="space-y-0.5 min-w-0">
                          {lead.email ? (
                            <div className="flex items-center space-x-1 min-w-0">
                              <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                              <a
                                href={`mailto:${lead.email}`}
                                title={lead.email}
                                className="truncate block text-[11px] text-slate-700 hover:text-indigo-600"
                              >
                                {lead.email}
                              </a>
                            </div>
                          ) : null}
                          {lead.phone ? (
                            <div className="flex items-center space-x-1 text-slate-500 min-w-0">
                              <Phone className="w-3 h-3 text-slate-400 shrink-0" />
                              <a href={`tel:${lead.phone}`} className="truncate block text-[11px] hover:text-indigo-600">
                                {lead.phone}
                              </a>
                            </div>
                          ) : null}
                          {!lead.email && !lead.phone && <span className="text-slate-400">—</span>}
                        </div>
                      </td>

                      {/* 5. Lead Source & UTM / Ad Attribution */}
                      <td className="py-3 px-2 xl:px-2.5">
                        <div className="flex flex-col items-start gap-1 max-w-full">
                          <span
                            className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200 max-w-full"
                            title={getLeadSourceLabel(lead)}
                          >
                            <Tag className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                            <span className="truncate">{getLeadSourceLabel(lead)}</span>
                          </span>
                          {(() => {
                            const utm = getLeadUtmSummary(lead)
                            if (!utm.campaign && !utm.ad && !(utm.source && utm.medium)) return null
                            return (
                              <div className="flex flex-wrap items-center gap-1 max-w-full">
                                {utm.campaign && (
                                  <span
                                    className="inline-flex items-center px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/70 text-[10px] font-medium max-w-full truncate"
                                    title={`Campaign: ${utm.campaign}`}
                                  >
                                    {utm.campaign}
                                  </span>
                                )}
                                {utm.ad && (
                                  <span
                                    className="inline-flex items-center px-1.5 py-0.2 rounded bg-violet-50 text-violet-700 border border-violet-200/70 text-[10px] font-medium max-w-full truncate"
                                    title={`Ad: ${utm.ad}`}
                                  >
                                    Ad: {utm.ad}
                                  </span>
                                )}
                                {!utm.campaign && !utm.ad && utm.source && utm.medium && (
                                  <span
                                    className="inline-flex items-center px-1.5 py-0.2 rounded bg-slate-50 text-slate-500 border border-slate-200 text-[10px] font-mono max-w-full truncate"
                                    title={`${utm.source} • ${utm.medium}`}
                                  >
                                    {utm.source} &bull; {utm.medium}
                                  </span>
                                )}
                              </div>
                            )
                          })()}
                        </div>
                      </td>

                      {/* Pipeline Status (Compact Enterprise Pill) */}
                      <td className="py-3 px-2 xl:px-2.5 whitespace-nowrap">
                        <div className="relative inline-flex items-center w-full max-w-[116px]">
                          <select
                            value={lead.status || "New"}
                            onChange={(e) => handleQuickStatusChange(leadIdStr, e.target.value, lead.status)}
                            disabled={updatingStatusId === leadIdStr}
                            aria-label={`Update pipeline status for ${lead.name}`}
                            className={`w-full text-[11px] font-semibold rounded-md pl-4 pr-4 py-1 border transition-colors cursor-pointer appearance-none focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50 truncate shadow-2xs ${statusInfo.badgeClasses}`}
                            title="Click to change pipeline status"
                          >
                            {ALL_STATUSES.map((s) => (
                              <option key={s} value={s} className="bg-white text-slate-800 font-medium py-1">
                                {s} {s === "Engaged" ? "(Active)" : s === "Closed-Won" ? "(Won)" : s === "Closed-Lost" ? "(Lost)" : ""}
                              </option>
                            ))}
                          </select>
                          <span className={`w-1.5 h-1.5 rounded-full absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none ${statusInfo.dotColor}`} />
                          <ChevronDown className="w-3 h-3 text-slate-400 absolute right-1 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>
                      </td>

                      {/* 7. Assigned To */}
                      <td className="py-3 px-2 xl:px-2.5 text-slate-600">
                        {lead.ownerId?.name || (lead.assignedTo && lead.assignedTo !== "Unassigned") ? (
                          <span
                            className="block truncate font-medium text-slate-800"
                            title={lead.ownerId?.name || lead.assignedTo}
                          >
                            {lead.ownerId?.name || lead.assignedTo}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic">Unassigned</span>
                        )}
                      </td>

                      {/* 8. Last Voice Interaction */}
                      <td className="py-3 px-2 xl:px-2.5 text-slate-600 text-[11px]">
                        {lead.lastInteractionAt ? (
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <span
                              className="font-mono font-medium text-slate-700 truncate"
                              title={new Date(lead.lastInteractionAt).toLocaleString()}
                            >
                              {new Date(lead.lastInteractionAt).toLocaleString("en-US", {
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                              })}
                            </span>
                            {(lead.lastInteractionChannel || lead.lastInteractionDirection) && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 truncate">
                                <span className="truncate">
                                  {lead.lastInteractionChannel === "whatsapp_voice"
                                    ? "WhatsApp"
                                    : lead.lastInteractionChannel === "ai_phone"
                                      ? "AI Phone"
                                      : "Phone"}
                                </span>
                                {lead.lastInteractionDirection ? (
                                  <span className="text-slate-400 shrink-0">
                                    • {lead.lastInteractionDirection === "inbound" ? "In" : "Out"}
                                  </span>
                                ) : null}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 font-mono">—</span>
                        )}
                      </td>

                      {/* 9. Created Date */}
                      <td className="py-3 px-2 xl:px-2.5 whitespace-nowrap text-slate-600 font-mono text-[11px]">
                        {lead.createdAt ? (
                          new Date(lead.createdAt).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                          })
                        ) : (
                          "—"
                        )}
                      </td>

                      {/* 9. Actions */}
                      <td className="py-3 px-2 xl:px-2.5 whitespace-nowrap text-right">
                        <div className="flex items-center justify-end gap-0.5">
                          <button
                            type="button"
                            onClick={() => setActiveLeadDetails(lead)}
                            className="p-1 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition-colors cursor-pointer"
                            title="Quick View Lead Details"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {/* Play Recording Button - Dynamic: Only rendered if lead actually has recordings */}
                          {Boolean(lead.hasRecording) && (() => {
                            const isPlayingThisLead =
                              activePlayingCall &&
                              (activePlayingCall.leadId === leadIdStr ||
                                (lead.phone && (activePlayingCall.leadPhone === lead.phone || activePlayingCall.number === lead.phone)))
                            return (
                              <button
                                type="button"
                                onClick={() => handlePlayRecording(lead)}
                                disabled={loadingRecordingId === leadIdStr}
                                className={`p-1 rounded-md transition-colors cursor-pointer disabled:opacity-50 ${
                                  isPlayingThisLead
                                    ? "text-emerald-700 bg-emerald-100/90 hover:bg-emerald-200 ring-1 ring-emerald-400"
                                    : "text-slate-500 hover:text-emerald-600 hover:bg-emerald-50"
                                }`}
                                title={isPlayingThisLead ? "Close Playing Recording" : "Play Call Recording"}
                                aria-label={`Play call recording for ${lead.name}`}
                              >
                                {loadingRecordingId === leadIdStr ? (
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                                ) : (
                                  <Play className={`w-3.5 h-3.5 fill-current ${isPlayingThisLead ? "text-emerald-600" : ""}`} />
                                )}
                              </button>
                            )
                          })()}

                          {canEditLead && (
                            <button
                              type="button"
                              onClick={() => handleOpenEditModal(lead)}
                              className="p-1 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition-colors cursor-pointer"
                              title="Edit Lead"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {canDeleteLead && (
                            <button
                              type="button"
                              onClick={() => setLeadToDelete(lead)}
                              className="p-1 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors cursor-pointer"
                              title="Delete Lead"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        {/* =========================================================================
            TABLE FOOTER: PAGINATION & PAGE-SIZE SELECTION
        ========================================================================= */}
        <div className="px-4 py-3 bg-slate-50/60 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          {/* Summary Count */}
          <div className="text-slate-500 font-medium text-center sm:text-left">
            Showing <strong className="text-slate-900 font-bold">{totalLeads === 0 ? "0" : `${startRecord}–${endRecord}`}</strong> of{" "}
            <strong className="text-slate-900 font-bold">{totalLeads}</strong> leads
          </div>

          {/* Items Per Page Selector */}
          <div className="flex items-center space-x-2">
            <span className="text-slate-500 text-[11px] font-medium">Rows per page:</span>
            <select
              value={currentLimit}
              onChange={(e) => handleLimitChange(Number(e.target.value))}
              className="text-xs bg-white border border-slate-200 rounded-lg px-2 py-1 font-medium focus:outline-none focus:ring-2 focus:ring-indigo-600 cursor-pointer"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>

          {/* Navigation Controls */}
          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={() => handlePageChange(currentPage - 1)}
              disabled={currentPage <= 1 || totalLeads === 0}
              className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>

            <span className="px-3 py-1.5 rounded-lg bg-slate-100 font-semibold text-slate-700 text-xs">
              Page {totalLeads === 0 ? "1" : currentPage} of {totalPages}
            </span>

            <button
              type="button"
              onClick={() => handlePageChange(currentPage + 1)}
              disabled={currentPage >= totalPages || totalLeads === 0}
              className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* =========================================================================
          LEAD DETAIL DRAWER & ACTIVITY TIMELINE (Phase 10)
      ========================================================================= */}
      <LeadDetailDrawer
        isOpen={Boolean(activeLeadDetails)}
        leadId={activeLeadDetails?._id || activeLeadDetails?.id}
        initialLead={activeLeadDetails}
        onClose={() => setActiveLeadDetails(null)}
        onLeadUpdated={(updatedLead) => {
          if (!updatedLead || typeof updatedLead !== "object" || (!updatedLead?._id && !updatedLead?.id)) {
            fetchLeads()
            fetchLeadStats()
            return
          }
          setActiveLeadDetails((prev) => (prev ? { ...prev, ...updatedLead } : updatedLead))
          setLeadsData((prev) => {
            if (!prev?.leads || !Array.isArray(prev.leads)) return prev
            const targetId = updatedLead?._id || updatedLead?.id
            if (!targetId) return prev
            return {
              ...prev,
              leads: prev.leads.map((l) => {
                const currentId = l?._id || l?.id
                return currentId === targetId ? { ...l, ...updatedLead } : l
              }),
            }
          })
          fetchLeadStats()
        }}
        onEditLead={(leadToEdit) => {
          handleOpenEditModal(leadToEdit)
          setActiveLeadDetails(null)
        }}
        onDeleteLead={(leadToDelete) => {
          setLeadToDelete(leadToDelete)
          setActiveLeadDetails(null)
        }}
      />

      {/* In-Browser Streaming Audio Player Dock */}
      {activePlayingCall && (
        <div className="fixed bottom-20 lg:bottom-6 inset-x-3 sm:left-auto sm:right-6 z-40 sm:w-full max-w-md animate-in slide-in-from-bottom-5 duration-200 shadow-2xl">
          <InBrowserAudioPlayer
            callId={activePlayingCall.callId || activePlayingCall._id || activePlayingCall.id || activePlayingCall.clientCallId}
            recording={activePlayingCall.recording}
            agentName={activePlayingCall.agentName || activePlayingCall.agentId?.name || "Agent"}
            leadPhone={activePlayingCall.leadPhone || activePlayingCall.number || activePlayingCall.phoneNumber || activePlayingCall.phone}
            direction={activePlayingCall.direction || "outbound"}
            onClose={() => setActivePlayingCall(null)}
          />
        </div>
      )}

      {/* =========================================================================
          IN-PLACE EDIT LEAD MODAL
      ========================================================================= */}
      {editingLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity"
            onClick={() => setEditingLead(null)}
          />
          <div className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg max-h-[90dvh] overflow-y-auto p-4 sm:p-6 space-y-4 z-10 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-bold text-base text-slate-900">Edit Lead Record</h3>
                <p className="text-xs text-slate-500">Update information for #{editingLead._id.slice(-6).toUpperCase()}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingLead(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Name */}
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Full Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={editingLead.name}
                    onChange={(e) => setEditingLead({ ...editingLead, name: e.target.value })}
                    className={`w-full px-3 py-2 text-xs bg-slate-50 border rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white ${
                      editFormErrors.name ? "border-rose-400 ring-1 ring-rose-400" : "border-slate-300"
                    }`}
                  />
                  {editFormErrors.name && <p className="text-[11px] text-rose-600 mt-1">{editFormErrors.name}</p>}
                </div>

                {/* Email */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email Address <span className="text-slate-400 font-normal">(Optional)</span>
                  </label>
                  <input
                    type="email"
                    value={editingLead.email}
                    onChange={(e) => setEditingLead({ ...editingLead, email: e.target.value })}
                    className={`w-full px-3 py-2 text-xs bg-slate-50 border rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-mono ${
                      editFormErrors.email ? "border-rose-400 ring-1 ring-rose-400" : "border-slate-300"
                    }`}
                  />
                  {editFormErrors.email && <p className="text-[11px] text-rose-600 mt-1">{editFormErrors.email}</p>}
                </div>

                {/* Phone */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Phone Number</label>
                  <input
                    type="text"
                    value={editingLead.phone}
                    onChange={(e) => setEditingLead({ ...editingLead, phone: e.target.value })}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-mono"
                  />
                </div>

                {/* Company */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Company / Organization</label>
                  <input
                    type="text"
                    value={editingLead.company || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, company: e.target.value })}
                    placeholder="e.g. Acme Health Corp"
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                  />
                </div>

                {/* City */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                  <input
                    type="text"
                    value={editingLead.city || ""}
                    onChange={(e) => setEditingLead({ ...editingLead, city: e.target.value })}
                    placeholder="e.g. Jaipur"
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                  />
                </div>

                {/* Status */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Pipeline Status</label>
                  <select
                    value={editingLead.status}
                    onChange={(e) => setEditingLead({ ...editingLead, status: e.target.value })}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white font-medium cursor-pointer"
                  >
                    {ALL_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Source */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Lead Source</label>
                  <select
                    value={editingLead.source}
                    onChange={(e) => setEditingLead({ ...editingLead, source: e.target.value })}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white cursor-pointer"
                  >
                    {editingLead.source && !LEAD_SOURCES.includes(editingLead.source) && (
                      <option value={editingLead.source}>
                        {editingLead.source.toLowerCase() === "meta" ? "Meta Ads (meta)" : editingLead.source}
                      </option>
                    )}
                    {LEAD_SOURCES.map((src) => (
                      <option key={src} value={src}>
                        {src}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Closed-Won Amount & Closing Notes when status is Closed-Won */}
                {editingLead.status === "Closed-Won" && (
                  <div className="sm:col-span-2 p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-xl space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-emerald-800 flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span>Closed-Won Deal Finalization</span>
                      </span>
                      {editingLead.expectedDealAmount !== undefined && editingLead.expectedDealAmount !== null && Number(editingLead.expectedDealAmount) > 0 && (
                        <span className="text-[11px] text-slate-500 font-mono">
                          Expected: {editingLead.currency || "INR"} {Number(editingLead.expectedDealAmount).toLocaleString()}
                        </span>
                      )}
                    </div>

                    <div className="space-y-1">
                      <label className="block text-xs font-bold text-slate-700">
                        Final Closed Won Amount ({editingLead.currency || "INR"}) <span className="text-rose-500">*</span>
                      </label>
                      <div className="relative">
                        <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-xs font-bold text-slate-400">
                          {editingLead.currency || "INR"}
                        </span>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          required
                          value={editingLead.closedWonAmount || ""}
                          onChange={(e) => {
                            setEditingLead({ ...editingLead, closedWonAmount: e.target.value })
                            if (editFormErrors.closedWonAmount) {
                              setEditFormErrors({ ...editFormErrors, closedWonAmount: null })
                            }
                          }}
                          placeholder="e.g. 150000"
                          className={`w-full pl-12 pr-3 py-2 text-xs font-semibold bg-white border rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                            editFormErrors.closedWonAmount ? "border-rose-400 ring-1 ring-rose-400" : "border-slate-300"
                          }`}
                        />
                      </div>
                      {editFormErrors.closedWonAmount ? (
                        <p className="text-[11px] text-rose-600 font-medium flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{editFormErrors.closedWonAmount}</span>
                        </p>
                      ) : (
                        <p className="text-[10px] text-slate-400">Mandatory final closing deal amount (greater than 0)</p>
                      )}
                    </div>

                    <div className="space-y-1">
                      <label className="block text-xs font-semibold text-slate-700">
                        Closing Notes / Deal Reference (Optional)
                      </label>
                      <textarea
                        rows={2}
                        value={editingLead.closingNotes || ""}
                        onChange={(e) => setEditingLead({ ...editingLead, closingNotes: e.target.value })}
                        placeholder="e.g. Signed annual contract, hospital license confirmed..."
                        className="w-full p-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                  </div>
                )}

                {/* Assigned Representative */}
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Assigned Representative</label>
                  <select
                    value={editingLead.assignedTo}
                    onChange={(e) => setEditingLead({ ...editingLead, assignedTo: e.target.value })}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                  >
                    <option value="Unassigned">Unassigned</option>
                    {staffList.map((st) => (
                      <option key={st.id || st._id} value={st.name}>
                        {st.name} ({st.role})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Message / Notes */}
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Notes / Inquiry Details</label>
                  <textarea
                    rows={3}
                    value={editingLead.message}
                    onChange={(e) => setEditingLead({ ...editingLead, message: e.target.value })}
                    className="w-full p-2.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:bg-white"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingLead(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdating}
                  className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg shadow-sm transition-colors cursor-pointer"
                >
                  {isUpdating ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Changes</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          DELETE CONFIRMATION MODAL DIALOG
      ========================================================================= */}
      {leadToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity"
            onClick={() => !isDeleting && setLeadToDelete(null)}
          />
          <div className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6 space-y-4 z-10 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center space-x-3 text-rose-600">
              <div className="w-10 h-10 rounded-full bg-rose-50 flex items-center justify-center border border-rose-100 shrink-0">
                <AlertTriangle className="w-5 h-5 text-rose-600" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">Delete Lead Record</h3>
                <p className="text-xs text-slate-500">This action cannot be undone.</p>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to permanently delete lead <strong className="text-slate-900 font-bold">{leadToDelete.name}</strong> (
              <span className="font-mono text-slate-700">#LD-{(leadToDelete._id || leadToDelete.id || "").slice(-6).toUpperCase()}</span>)?
              This lead record and its communication logs will be removed from your database.
            </p>

            <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setLeadToDelete(null)}
                disabled={isDeleting}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg shadow-sm transition-colors cursor-pointer"
              >
                {isDeleting ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Permanently</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          CONFIRM CLOSED-WON DEAL MODAL (Table Row Dropdown Trigger)
      ========================================================================= */}
      {wonClosureLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs" onClick={handleCancelTableWonClosure} />
          <div className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md max-h-[90dvh] overflow-y-auto p-4 sm:p-6 space-y-4 z-10 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start space-x-3">
              <div className="p-2.5 bg-emerald-100 text-emerald-700 rounded-xl shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">Confirm Deal Closed-Won</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Record agreed deal amount and close <strong className="text-slate-800">{wonClosureLead.name}</strong>.
                </p>
              </div>
            </div>

            {/* Reference Card */}
            <div className="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 font-medium">Expected Deal Value (Reference):</span>
                <span className="font-bold text-slate-800 font-mono">
                  {wonClosureLead.expectedDealAmount !== undefined && wonClosureLead.expectedDealAmount !== null && Number(wonClosureLead.expectedDealAmount) > 0
                    ? `${wonClosureLead.currency || "INR"} ${Number(wonClosureLead.expectedDealAmount).toLocaleString()}`
                    : "Not Set"}
                </span>
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-slate-200/60 text-[11px]">
                <span className="text-slate-500 font-medium">Closing Representative:</span>
                <span className="font-semibold text-slate-700 flex items-center gap-1">
                  <User className="w-3 h-3 text-slate-400" />
                  {authUser?.name || authUser?.email || "Current User"}
                </span>
              </div>
            </div>

            <form onSubmit={handleConfirmTableWonClosure} className="space-y-4 pt-1">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700 block">
                  Final Closed Amount ({wonClosureLead.currency || "INR"}) <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-xs font-bold text-slate-400">
                    {wonClosureLead.currency || "INR"}
                  </span>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    required
                    value={wonTableAmountInput}
                    onChange={(e) => {
                      setWonTableAmountInput(e.target.value)
                      if (wonTableAmountError) setWonTableAmountError(null)
                    }}
                    placeholder="e.g. 150000"
                    className={`w-full pl-12 pr-3 py-2 text-sm font-semibold bg-white border rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      wonTableAmountError ? "border-rose-400 ring-1 ring-rose-400" : "border-slate-300"
                    }`}
                  />
                </div>
                {wonTableAmountError ? (
                  <p className="text-xs text-rose-600 font-medium flex items-center gap-1 mt-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{wonTableAmountError}</span>
                  </p>
                ) : (
                  <p className="text-[10px] text-slate-400">Must be greater than 0 to record won revenue</p>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 block">
                  Closing Notes / Contract Reference (Optional)
                </label>
                <textarea
                  rows={3}
                  value={wonTableNotesInput}
                  onChange={(e) => setWonTableNotesInput(e.target.value)}
                  placeholder="e.g. 20-bed HMS license with 1-year AMC and OT module included..."
                  className="w-full p-2.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleCancelTableWonClosure}
                  disabled={isSavingTableWon}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingTableWon || !wonTableAmountInput || Number(wonTableAmountInput) <= 0}
                  className="inline-flex items-center space-x-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg shadow-sm disabled:opacity-50 transition cursor-pointer"
                >
                  {isSavingTableWon ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Saving Won Deal...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Confirm Closed-Won</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
    </>
  )
}
