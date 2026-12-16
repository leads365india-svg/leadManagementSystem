"use client"

import React, { useState, useEffect, useCallback, useMemo, Suspense } from "react"
import Link from "next/link"
import dynamic from "next/dynamic"
import { apiClient } from "@/lib/api"
import { resolveCallRecordingUIState, isCallRecordingPlayable } from "@/lib/recording-status"
import { toast } from "react-hot-toast"
import Breadcrumb from "@/components/breadcrumb"
import { ScrollableTabs } from "@/components/ui/scrollable-tabs"
import { useAuth } from "@/lib/auth-context"
import TrialUpgradeModal from "@/components/trial-upgrade-modal"

const LeadDetailDrawer = dynamic(() => import("@/components/lead-detail-drawer"), {
  ssr: false,
})
const InBrowserAudioPlayer = dynamic(() => import("@/components/in-browser-audio-player"), {
  ssr: false,
})
import {
  Sparkles,
  PhoneCall,
  PhoneIncoming,
  PhoneOutgoing,
  Clock,
  User,
  Smartphone,
  CheckCircle2,
  AlertCircle,
  Search,
  Filter,
  Plus,
  RefreshCw,
  Eye,
  Edit2,
  Trash2,
  Check,
  X,
  Building2,
  Phone,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Shield,
  ShieldAlert,
  Mic,
  Activity,
  BarChart3,
  SlidersHorizontal,
  Lock,
} from "lucide-react"

function CallRecordingStatusCell({ call, isPlaying, onTogglePlay }) {
  const recState = resolveCallRecordingUIState(call)

  if (recState.key === "playable") {
    return (
      <button
        type="button"
        onClick={onTogglePlay}
        className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg border transition shadow-2xs ${
          isPlaying
            ? "bg-indigo-600 text-white border-indigo-700 ring-2 ring-indigo-400/30"
            : "bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-indigo-200"
        }`}
        title="Play audio recording in browser"
      >
        <Mic className="w-3.5 h-3.5" />
        <span>{isPlaying ? "Playing" : "Play"}</span>
      </button>
    )
  }

  if (recState.key === "skipped_dnr") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md"
        title="Excluded by Do-Not-Record compliance"
      >
        <Shield className="w-3 h-3 text-rose-500" /> Skipped (DNR)
      </span>
    )
  }

  if (recState.key === "expired") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md"
        title="Purged after 30-day retention"
      >
        <Clock className="w-3 h-3 text-amber-500" /> Purged (30d)
      </span>
    )
  }

  if (recState.key === "uploading") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
        <RefreshCw className="w-3 h-3 animate-spin text-amber-600" /> Uploading
      </span>
    )
  }

  if (recState.key === "processing") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-md">
        <RefreshCw className="w-3 h-3 animate-spin text-sky-600" /> Processing
      </span>
    )
  }

  if (recState.key === "failed") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-md"
        title={call.recording?.failureReason || "Recording upload permanently failed"}
      >
        <AlertCircle className="w-3 h-3 text-rose-600" /> Upload Failed
      </span>
    )
  }

  if (recState.key === "unavailable") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium text-orange-700 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded-md"
        title="Recording file or URL is invalid or unavailable"
      >
        <AlertCircle className="w-3 h-3 text-orange-500" /> Unavailable
      </span>
    )
  }

  return <span className="text-slate-400 text-[11px]">No Recording</span>
}

export default function CallReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50">
          <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin" />
        </div>
      }
    >
      <CallReportsClient />
    </Suspense>
  )
}

function CallReportsClient() {
  const { user, accountEntitlements } = useAuth()
  const isAiLockedForTrial = Boolean(
    user?.role !== "super_admin" && accountEntitlements?.features?.aiCallSummary === false
  )
  const isCallRecordingLocked = Boolean(
    user?.role !== "super_admin" && accountEntitlements?.features?.callRecording === false
  )
  const currentPlanLabel =
    accountEntitlements?.planName ||
    (accountEntitlements?.isTrial ? "15-Day Free Trial" : "Standard Plan")
  const [upgradeModal, setUpgradeModal] = useState({
    open: false,
    title: "Upgrade to Professional Plan",
    subtitle: "Unlock AI Call Summaries, Call Recording & Mobile APK Sync.",
    reason: "Upgrade to Professional Plan",
    targetPlan: "Professional Plan",
  })
  const openUpgradeModal = (opts = {}) => {
    setUpgradeModal({
      open: true,
      title: opts.title || "Upgrade to Professional Plan",
      subtitle: opts.subtitle || "Unlock AI Call Summaries, Call Recording & Mobile APK Sync.",
      reason: opts.reason || "Upgrade to Professional Plan",
      targetPlan: opts.targetPlan || "Professional Plan",
    })
  }

  // Navigation tabs: "logs" | "devices"
  const [activeTab, setActiveTab] = useState("logs")

  // Calls state
  const [calls, setCalls] = useState([])
  const [loadingCalls, setLoadingCalls] = useState(true)
  const [metrics, setMetrics] = useState({
    totalCalls: 0,
    inboundCalls: 0,
    outboundCalls: 0,
    totalDurationSeconds: 0,
    avgDurationSeconds: 0,
    completedCalls: 0,
    connectRate: 0,
    byDisposition: [],
    byStatus: [],
  })
  const [loadingMetrics, setLoadingMetrics] = useState(true)

  // Filters
  const [searchTerm, setSearchTerm] = useState("")
  const [directionFilter, setDirectionFilter] = useState("all")
  const [statusFilter, setStatusFilter] = useState("all")
  const [dispositionFilter, setDispositionFilter] = useState("all")
  const [recordingFilter, setRecordingFilter] = useState("all") // "all" | "stored" | "missing" | "expired" | "skipped_dnr"
  const [sourceFilter, setSourceFilter] = useState("all")
  const [activePlayingCall, setActivePlayingCall] = useState(null)
  const [dateRange, setDateRange] = useState("all")
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalCount, setTotalCount] = useState(0)

  // Devices state
  const [devices, setDevices] = useState([])
  const [loadingDevices, setLoadingDevices] = useState(false)

  // Modals & Drawers
  const [selectedLeadId, setSelectedLeadId] = useState(null)
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [showLogCallModal, setShowLogCallModal] = useState(false)
  const [submittingCall, setSubmittingCall] = useState(false)
  const [logCallForm, setLogCallForm] = useState({
    number: "",
    direction: "outbound",
    duration: 60,
    status: "completed",
    disposition: "Interested",
    notes: "",
  })

  // Edit call modal
  const [editingCall, setEditingCall] = useState(null)
  const [savingEdit, setSavingEdit] = useState(false)

  // Compute date range query params
  const dateQueryParams = useMemo(() => {
    const now = new Date()
    if (dateRange === "today") {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
      return { startDate: startOfDay }
    } else if (dateRange === "week") {
      const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()
      return { startDate: weekAgo }
    } else if (dateRange === "month") {
      const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()
      return { startDate: monthAgo }
    }
    return {}
  }, [dateRange])

  // Fetch Calls
  const fetchCalls = useCallback(async () => {
    try {
      setLoadingCalls(true)
      const query = {
        page,
        limit: 15,
        ...dateQueryParams,
      }
      if (directionFilter !== "all") query.direction = directionFilter
      if (statusFilter !== "all") query.status = statusFilter
      if (dispositionFilter !== "all") query.disposition = dispositionFilter
      if (sourceFilter !== "all") query.source = sourceFilter
      if (recordingFilter === "stored") query.hasRecording = "true"
      else if (recordingFilter === "missing") query.missingRecording = "true"
      else if (recordingFilter === "none") query.recordingStatus = "none"
      else if (recordingFilter === "uploading") query.recordingStatus = "uploading"
      else if (recordingFilter === "processing") query.recordingStatus = "processing"
      else if (recordingFilter === "failed") query.recordingStatus = "failed"
      else if (recordingFilter === "unavailable") query.recordingStatus = "unavailable"
      else if (recordingFilter === "expired") query.recordingStatus = "expired"
      else if (recordingFilter === "skipped_dnr") query.recordingStatus = "skipped_dnr"

      const res = await apiClient.getCalls(query)
      if (res && res.success && res.data) {
        setCalls(res.data.calls || [])
        setTotalPages(res.data.pagination?.pages || 1)
        setTotalCount(res.data.pagination?.total || 0)
      } else {
        setCalls([])
      }
    } catch (err) {
      console.error("Failed to fetch calls:", err)
      toast.error(err.message || "Failed to load calls")
      setCalls([])
    } finally {
      setLoadingCalls(false)
    }
  }, [page, directionFilter, statusFilter, dispositionFilter, recordingFilter, sourceFilter, dateQueryParams])

  // Fetch Metrics
  const fetchMetrics = useCallback(async () => {
    try {
      setLoadingMetrics(true)
      const res = await apiClient.getCallMetrics(dateQueryParams)
      if (res && res.success && res.data) {
        setMetrics(res.data)
      }
    } catch (err) {
      console.error("Failed to load call metrics:", err)
    } finally {
      setLoadingMetrics(false)
    }
  }, [dateQueryParams])

  // Fetch Devices
  const fetchDevices = useCallback(async () => {
    try {
      setLoadingDevices(true)
      const res = await apiClient.getDevices()
      if (res && res.success && res.data) {
        setDevices(res.data.devices || [])
      }
    } catch (err) {
      console.error("Failed to load devices:", err)
      toast.error(err.message || "Failed to load devices")
    } finally {
      setLoadingDevices(false)
    }
  }, [])

  useEffect(() => {
    fetchCalls()
  }, [fetchCalls])

  useEffect(() => {
    fetchMetrics()
  }, [fetchMetrics])

  useEffect(() => {
    if (activeTab === "devices") {
      fetchDevices()
    }
  }, [activeTab, fetchDevices])

  // Handle Log Call submit
  const handleLogCallSubmit = async (e) => {
    e.preventDefault()
    if (isCallRecordingLocked) {
      openUpgradeModal({
        title: "Unlock Call Recording & Call Reports",
        subtitle: "Android APK Call Recording & Call Reports are included in the Professional Plan.",
        reason: "Unlock Call Recording & Call Reports",
        targetPlan: "Professional Plan",
      })
      return
    }
    if (!logCallForm.number.trim()) {
      toast.error("Please enter a phone number")
      return
    }

    try {
      setSubmittingCall(true)
      const payload = {
        number: logCallForm.number.trim(),
        direction: logCallForm.direction,
        duration: Number(logCallForm.duration) || 0,
        status: logCallForm.status,
        disposition: logCallForm.disposition,
        notes: logCallForm.notes,
        startedAt: new Date(Date.now() - (Number(logCallForm.duration) || 0) * 1000).toISOString(),
        endedAt: new Date().toISOString(),
      }

      const res = await apiClient.logCall(payload)
      if (res && res.success) {
        toast.success("Call logged successfully")
        setShowLogCallModal(false)
        setLogCallForm({
          number: "",
          direction: "outbound",
          duration: 60,
          status: "completed",
          disposition: "Interested",
          notes: "",
        })
        fetchCalls()
        fetchMetrics()
      } else {
        toast.error(res?.message || "Failed to log call")
        if (res?.code === "FEATURE_LOCKED_PLAN") openUpgradeModal({ targetPlan: "Professional Plan" })
      }
    } catch (err) {
      toast.error(err.message || "Failed to log call")
      if (err?.code === "FEATURE_LOCKED_PLAN") openUpgradeModal({ targetPlan: "Professional Plan" })
    } finally {
      setSubmittingCall(false)
    }
  }

  // Handle Edit Call submit
  const handleEditCallSubmit = async (e) => {
    e.preventDefault()
    if (!editingCall) return
    if (isCallRecordingLocked) {
      openUpgradeModal({ targetPlan: "Professional Plan" })
      return
    }

    try {
      setSavingEdit(true)
      const res = await apiClient.updateCall(editingCall._id || editingCall.id, {
        disposition: editingCall.disposition,
        notes: editingCall.notes,
      })
      if (res && res.success) {
        toast.success("Call updated successfully")
        setEditingCall(null)
        fetchCalls()
      } else {
        toast.error(res?.message || "Failed to update call")
        if (res?.code === "FEATURE_LOCKED_PLAN") openUpgradeModal({ targetPlan: "Professional Plan" })
      }
    } catch (err) {
      toast.error(err.message || "Failed to update call")
      if (err?.code === "FEATURE_LOCKED_PLAN") openUpgradeModal({ targetPlan: "Professional Plan" })
    } finally {
      setSavingEdit(false)
    }
  }

  // Handle Device Status toggle
  const handleToggleDeviceStatus = async (device) => {
    if (isCallRecordingLocked) {
      openUpgradeModal({
        title: "Unlock Mobile APK Devices",
        subtitle: "Android APK Call Recording & Mobile Device sync are included in the Professional Plan.",
        reason: "Unlock Mobile APK Devices",
        targetPlan: "Professional Plan",
      })
      return
    }
    const newStatus = device.status?.toLowerCase() === "active" ? "revoked" : "active"
    try {
      const res = await apiClient.updateDeviceStatus(device._id || device.id, newStatus)
      if (res && res.success) {
        toast.success(`Device marked as ${newStatus}`)
        fetchDevices()
      } else {
        toast.error(res?.message || "Failed to update device status")
        if (res?.code === "FEATURE_LOCKED_PLAN") openUpgradeModal({ targetPlan: "Professional Plan" })
      }
    } catch (err) {
      toast.error(err.message || "Failed to update device status")
      if (err?.code === "FEATURE_LOCKED_PLAN") openUpgradeModal({ targetPlan: "Professional Plan" })
    }
  }

  // Format duration helper
  const formatDuration = (seconds = 0) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60)
      const remMins = mins % 60
      return `${hrs}h ${remMins}m`
    }
    return `${mins}m ${secs}s`
  }

  // Client-side search filter for calls
  const filteredCalls = useMemo(() => {
    if (!searchTerm.trim()) return calls
    const term = searchTerm.toLowerCase()
    return calls.filter(
      (c) =>
        (c.number && c.number.toLowerCase().includes(term)) ||
        (c.phoneNormalized && c.phoneNormalized.toLowerCase().includes(term)) ||
        (c.leadId?.name && c.leadId.name.toLowerCase().includes(term)) ||
        (c.notes && c.notes.toLowerCase().includes(term)) ||
        (c.disposition && c.disposition.toLowerCase().includes(term))
    )
  }, [calls, searchTerm])

  return (
    <div className="min-h-screen bg-slate-50/60 p-4 sm:p-6 lg:p-8 space-y-6">
      {/* Breadcrumb & Header */}
      <div className="space-y-3">
        <Breadcrumb
          items={[
            { label: "Dashboard", href: "/dashboard" },
            { label: "Communication", href: "/communication/follow-ups" },
            { label: "Call Reports", active: true },
          ]}
        />
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-slate-900 flex items-center gap-2.5">
              <PhoneCall className="w-6 h-6 text-indigo-600" />
              <span>Call Reports & Telephony</span>
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Analyze agent calling activity, track call duration metrics, monitor mobile hardware, and inspect logs.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => {
                fetchCalls()
                fetchMetrics()
                if (activeTab === "devices") fetchDevices()
                toast.success("Call reports refreshed")
              }}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 shadow-2xs transition"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>

            {isCallRecordingLocked ? (
              <button
                type="button"
                onClick={() =>
                  openUpgradeModal({
                    title: "Upgrade to Professional Plan",
                    subtitle: "Android APK Call Recording & Call Reports are included in the Professional Plan.",
                    reason: "Unlock Call Reports & Call Recording",
                    targetPlan: "Professional Plan",
                  })
                }
                className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-xl hover:bg-amber-100 shadow-2xs transition cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5 text-amber-600" />
                <span>Log Call</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowLogCallModal(true)}
                className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-bold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 shadow-xs transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Log Call</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {(isAiLockedForTrial || isCallRecordingLocked) && (
        <div className="p-3.5 rounded-xl bg-indigo-50/80 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start gap-2.5 text-xs text-indigo-950">
            <Lock className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
            <span>
              {isCallRecordingLocked ? (
                <>
                  <strong>Android APK Call Recording &amp; Call Reports are included in the Professional Plan</strong> — Preview your Call Reports dashboard below. Upgrade your {currentPlanLabel} to log calls, register APK devices, play recordings, and unlock AI Call Intelligence.
                </>
              ) : (
                <>
                  <strong>AI Call Summary is not included in your {currentPlanLabel}</strong> — Call recording audio playback remains active below. Upgrade to the Professional Plan for AI summaries.
                </>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              openUpgradeModal({
                title: isCallRecordingLocked
                  ? "Unlock Call Recording & AI Summary"
                  : "Unlock AI Call Summary",
                subtitle: isCallRecordingLocked
                  ? "Upgrade to the Professional Plan to unlock Android APK Call Sync, Cloud Recordings, and AI Call Intelligence."
                  : "Upgrade to the Professional Plan to unlock AI Call Transcription, Sentiment Analysis, and Executive Summaries.",
                reason: isCallRecordingLocked
                  ? "Unlock Call Recording & AI Summary"
                  : "Unlock AI Call Summary",
                targetPlan: "Professional Plan",
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Upgrade to Professional</span>
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <ScrollableTabs
        className="border-b border-slate-200"
        scrollClassName="gap-4 sm:gap-8 whitespace-nowrap text-sm font-semibold"
        ariaLabel="Call reports tabs"
      >
        <button
          type="button"
          onClick={() => setActiveTab("logs")}
          className={`pb-3 border-b-2 flex items-center space-x-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "logs"
              ? "border-indigo-600 text-indigo-600"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          <BarChart3 className="w-4 h-4 shrink-0" />
          <span>Call Logs & Metrics</span>
          <span className="px-2 py-0.5 rounded-full text-xs bg-indigo-50 text-indigo-700 font-bold">
            {totalCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("devices")}
          className={`pb-3 border-b-2 flex items-center space-x-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "devices"
              ? "border-indigo-600 text-indigo-600"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          <Smartphone className="w-4 h-4 shrink-0" />
          <span>Mobile Devices</span>
          <span className="px-2 py-0.5 rounded-full text-xs bg-slate-100 text-slate-600 font-bold">
            {devices.length}
          </span>
        </button>
      </ScrollableTabs>

      {/* TAB 1: CALL LOGS & METRICS */}
      {activeTab === "logs" && (
        <div className="space-y-6">
          {/* Key Metrics Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            {/* Total Calls */}
            <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-2 min-w-0">
              <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
                <span>Total Calls</span>
                <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600">
                  <PhoneCall className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl font-black text-slate-900">
                {loadingMetrics ? "—" : metrics.totalCalls}
              </div>
              <div className="flex items-center space-x-3 text-xs text-slate-500 font-medium">
                <span className="text-emerald-600 font-semibold">{metrics.outboundCalls} Outbound</span>
                <span>•</span>
                <span className="text-blue-600 font-semibold">{metrics.inboundCalls} Inbound</span>
              </div>
            </div>

            {/* Total Duration */}
            <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-2 min-w-0">
              <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
                <span>Total Duration</span>
                <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
                  <Clock className="w-4 h-4" />
                </div>
              </div>
              <div className="text-xl sm:text-2xl font-black text-slate-900">
                {loadingMetrics ? "—" : formatDuration(metrics.totalDurationSeconds)}
              </div>
              <div className="text-xs text-slate-500 font-medium">
                Avg: <span className="font-semibold text-slate-700">{formatDuration(metrics.avgDurationSeconds)}</span> per call
              </div>
            </div>

            {/* Connect Rate */}
            <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-2 min-w-0">
              <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
                <span>Connect Rate</span>
                <div className="p-2 rounded-xl bg-amber-50 text-amber-600">
                  <Activity className="w-4 h-4" />
                </div>
              </div>
              <div className="text-xl sm:text-2xl font-black text-slate-900">
                {loadingMetrics ? "—" : `${metrics.connectRate}%`}
              </div>
              <div className="text-xs text-slate-500 font-medium">
                <span className="font-semibold text-slate-700">{metrics.completedCalls}</span> completed connections
              </div>
            </div>

            {/* Lead Telephony Health */}
            <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-2xs space-y-2 min-w-0">
              <div className="flex items-center justify-between text-xs font-bold text-slate-500 uppercase tracking-wider">
                <span>Top Disposition</span>
                <div className="p-2 rounded-xl bg-purple-50 text-purple-600">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              </div>
              <div className="text-xl sm:text-2xl font-black text-slate-900 truncate">
                {loadingMetrics
                  ? "—"
                  : metrics.byDisposition?.[0]?._id || "Interested"}
              </div>
              <div className="text-xs text-slate-500 font-medium truncate">
                {metrics.byDisposition?.[0]?.count ? `${metrics.byDisposition[0].count} interactions logged` : "No logs recorded"}
              </div>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              {/* Search */}
              <div className="relative w-full md:flex-1 md:max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search by phone, lead name, notes, disposition..."
                  className="w-full pl-9 pr-3 py-2 text-xs font-medium rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-slate-50/50"
                />
              </div>

              {/* Filters */}
              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full md:w-auto">
                {/* Date Range */}
                <select
                  value={dateRange}
                  onChange={(e) => setDateRange(e.target.value)}
                  className="text-xs font-medium rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">All Dates</option>
                  <option value="today">Today</option>
                  <option value="week">Last 7 Days</option>
                  <option value="month">Last 30 Days</option>
                </select>

                {/* Direction */}
                <select
                  value={directionFilter}
                  onChange={(e) => setDirectionFilter(e.target.value)}
                  className="text-xs font-medium rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">All Directions</option>
                  <option value="outbound">Outbound</option>
                  <option value="inbound">Inbound</option>
                  <option value="missed">Missed</option>
                  <option value="rejected">Rejected</option>
                </select>

                {/* Status */}
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="text-xs font-medium rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">All Statuses</option>
                  <option value="completed">Completed</option>
                  <option value="missed">Missed</option>
                  <option value="rejected">Rejected</option>
                  <option value="busy">Busy</option>
                  <option value="no-answer">No Answer</option>
                  <option value="failed">Failed</option>
                </select>

                {/* Disposition */}
                <select
                  value={dispositionFilter}
                  onChange={(e) => setDispositionFilter(e.target.value)}
                  className="text-xs font-medium rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">All Dispositions</option>
                  <option value="Interested">Interested</option>
                  <option value="Follow-up Required">Follow-up Required</option>
                  <option value="Not Interested">Not Interested</option>
                  <option value="Wrong Number">Wrong Number</option>
                  <option value="Left Voicemail">Left Voicemail</option>
                </select>

                {/* Recording Status Filter */}
                <select
                  value={recordingFilter}
                  onChange={(e) => setRecordingFilter(e.target.value)}
                  className="text-xs font-medium rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-semibold"
                >
                  <option value="all">All Audio</option>
                  <option value="stored">Has Stored Recording</option>
                  <option value="uploading">Uploading</option>
                  <option value="processing">Processing</option>
                  <option value="failed">Upload Failed</option>
                  <option value="unavailable">Unavailable</option>
                  <option value="none">No Recording</option>
                  <option value="missing">Missing Recording</option>
                  <option value="skipped_dnr">Skipped (DNR)</option>
                  <option value="expired">Purged (30d)</option>
                </select>

                {/* Source Filter */}
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  className="text-xs font-medium rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="all">All Sources</option>
                  <option value="whatsapp_voip">WhatsApp VoIP</option>
                  <option value="android_sync">SIM / Mobile</option>
                  <option value="twilio">Twilio</option>
                  <option value="exotel">Exotel</option>
                  <option value="manual">Manual</option>
                </select>
              </div>
            </div>
          </div>

          {/* Call Logs Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="px-5 py-3.5">Direction</th>
                    <th className="px-5 py-3.5">Phone & Lead</th>
                    <th className="px-5 py-3.5">Agent</th>
                    <th className="px-5 py-3.5">Duration</th>
                    <th className="px-5 py-3.5">Status & Disposition</th>
                    <th className="px-5 py-3.5">Recording</th>
                    <th className="px-5 py-3.5">Started At</th>
                    <th className="px-5 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingCalls ? (
                    <tr>
                      <td colSpan={8} className="px-5 py-12 text-center text-slate-400">
                        <RefreshCw className="w-6 h-6 animate-spin mx-auto text-indigo-600 mb-2" />
                        Loading call interactions...
                      </td>
                    </tr>
                  ) : filteredCalls.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-5 py-12 text-center text-slate-500 space-y-2">
                        <PhoneCall className="w-8 h-8 text-slate-300 mx-auto" />
                        <p className="font-semibold text-slate-700">No call logs found</p>
                        <p className="text-xs text-slate-400">
                          Try adjusting your filter settings or click &quot;Log Call&quot; to create a new record.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    filteredCalls.map((call) => {
                      const normDirection = String(call.direction || "").toLowerCase()
                      const isOutbound = normDirection === "outbound"
                      const isMissedDir = normDirection === "missed"
                      const isRejectedDir = normDirection === "rejected"
                      const normStatus = String(call.status || "").toLowerCase()
                      const displayStatus =
                        normStatus === "missed" || (isMissedDir && normStatus === "completed")
                          ? "missed"
                          : normStatus === "rejected" || (isRejectedDir && normStatus === "completed")
                          ? "rejected"
                          : normStatus || "completed"
                      return (
                        <tr key={call._id || call.id} className="hover:bg-slate-50/60 transition-colors">
                          {/* Direction */}
                          <td className="px-5 py-4 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${
                                  isOutbound
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200/60"
                                    : isMissedDir
                                    ? "bg-amber-50 text-amber-700 border border-amber-200/60"
                                    : isRejectedDir
                                    ? "bg-rose-50 text-rose-700 border border-rose-200/60"
                                    : "bg-blue-50 text-blue-700 border border-blue-200/60"
                                }`}
                              >
                                {isOutbound ? <PhoneOutgoing className="w-3.5 h-3.5" /> : <PhoneIncoming className="w-3.5 h-3.5" />}
                                <span className="capitalize">{normDirection || "inbound"}</span>
                              </span>
                              {call.source === "whatsapp_voip" && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  WhatsApp
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Phone & Lead */}
                          <td className="px-5 py-4">
                            <div className="font-mono font-semibold text-slate-900">
                              {call.phoneNormalized || call.number}
                            </div>
                            {call.leadId ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedLeadId(call.leadId._id || call.leadId)
                                  setIsDrawerOpen(true)
                                }}
                                className="text-indigo-600 hover:text-indigo-800 hover:underline font-medium text-[11px] flex items-center gap-1 mt-0.5"
                              >
                                <span>{call.leadId.name || "View Lead"}</span>
                                <Eye className="w-3 h-3" />
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-400">Unlinked Lead</span>
                            )}
                          </td>

                          {/* Agent */}
                          <td className="px-5 py-4 whitespace-nowrap">
                            <div className="font-medium text-slate-800 flex items-center gap-1.5">
                              <User className="w-3.5 h-3.5 text-slate-400" />
                              <span>{call.agentId?.name || "Agent"}</span>
                            </div>
                            {call.agentId?.email && (
                              <span className="text-[10px] text-slate-400 block">{call.agentId.email}</span>
                            )}
                          </td>

                          {/* Duration */}
                          <td className="px-5 py-4 whitespace-nowrap font-mono text-slate-700 font-semibold">
                            {formatDuration(call.duration)}
                          </td>

                          {/* Status & Disposition */}
                          <td className="px-5 py-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-full capitalize ${
                                  displayStatus === "completed"
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200/50"
                                    : displayStatus === "busy" || displayStatus === "missed"
                                    ? "bg-amber-50 text-amber-700 border border-amber-200/50"
                                    : "bg-rose-50 text-rose-700 border border-rose-200/50"
                                }`}
                              >
                                {displayStatus}
                              </span>
                              {call.disposition && (
                                <span className="text-[10px] font-medium bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md border border-slate-200">
                                  {call.disposition}
                                </span>
                              )}
                            </div>
                            {call.notes && (
                              <p className="text-[11px] text-slate-500 mt-1 line-clamp-1 max-w-xs">{call.notes}</p>
                            )}
                          </td>

                          {/* Recording */}
                          <td className="px-5 py-4 whitespace-nowrap">
                            {isCallRecordingLocked ? (
                              <button
                                type="button"
                                onClick={() =>
                                  openUpgradeModal({
                                    title: "Unlock Call Recording & APK Sync",
                                    subtitle:
                                      "Android APK Call Recording & Call Reports are included in the Professional Plan.",
                                    reason: "Unlock Call Recording",
                                    targetPlan: "Professional Plan",
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition cursor-pointer"
                                title="Call Recording requires the Professional Plan"
                              >
                                <Lock className="w-3 h-3" />
                                <span>Pro Plan Only</span>
                              </button>
                            ) : (
                              <CallRecordingStatusCell
                                call={call}
                                isPlaying={activePlayingCall?._id === (call._id || call.id)}
                                onTogglePlay={() =>
                                  setActivePlayingCall(
                                    activePlayingCall?._id === (call._id || call.id) ? null : call,
                                  )
                                }
                              />
                            )}
                          </td>

                          {/* Started At */}
                          <td className="px-5 py-4 whitespace-nowrap text-slate-500 text-[11px]">
                            {call.startedAt ? new Date(call.startedAt).toLocaleString() : "—"}
                          </td>

                          {/* Actions */}
                          <td className="px-5 py-4 whitespace-nowrap text-right">
                            <div className="flex items-center justify-end space-x-1">
                              {isCallRecordingPlayable(call) && (
                                isAiLockedForTrial ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openUpgradeModal({
                                        title: "Unlock AI Call Summary",
                                        subtitle:
                                          "AI Call Transcription and Executive Summaries require the Professional Plan.",
                                        reason: "Unlock AI Call Summary",
                                        targetPlan: "Professional Plan",
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition cursor-pointer"
                                    title={`AI Call Summary requires Professional Plan (${currentPlanLabel})`}
                                  >
                                    <Lock className="w-3 h-3" />
                                    <span>AI Locked</span>
                                  </button>
                                ) : (
                                  <Link
                                    href={`/dashboard/ai-call-intelligence?callId=${call._id || call.id}`}
                                    className="p-1.5 text-indigo-500 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg transition"
                                    title="AI Call Intelligence & Report"
                                  >
                                    <Sparkles className="w-3.5 h-3.5" />
                                  </Link>
                                )
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  isCallRecordingLocked
                                    ? openUpgradeModal({
                                        title: "Upgrade to Professional Plan",
                                        subtitle: "Editing call logs requires the Professional Plan.",
                                        reason: "Unlock Call Reports & Call Recording",
                                        targetPlan: "Professional Plan",
                                      })
                                    : setEditingCall({ ...call })
                                }
                                className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                                title={isCallRecordingLocked ? "Upgrade to Professional to edit calls" : "Edit notes & disposition"}
                              >
                                {isCallRecordingLocked ? <Lock className="w-3.5 h-3.5 text-amber-600" /> : <Edit2 className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="px-4 sm:px-5 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  Showing page <strong className="text-slate-800">{page}</strong> of{" "}
                  <strong className="text-slate-800">{totalPages}</strong>
                </span>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                    className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage(page + 1)}
                    className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MOBILE DEVICES */}
      {activeTab === "devices" && (
        <div className="space-y-6">
          {isCallRecordingLocked && (
            <div className="bg-gradient-to-r from-indigo-50 via-white to-violet-50 border border-indigo-200 rounded-2xl p-6 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Lock className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Android APK Call Sync &amp; Call Recording
                    </h3>
                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200">
                      Professional Plan
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
                    Your current <strong>{currentPlanLabel}</strong> does not include Android APK call recording capture or field hardware recording sync. Upgrade to the <strong>Professional Plan</strong> to enable seamless APK recording sync and cloud playback.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  openUpgradeModal({
                    title: "Upgrade to Professional Plan",
                    subtitle:
                      "Unlock Android APK Call Recording Sync, Cloud Playback, and AI Call Intelligence.",
                    reason: "Unlock Mobile APK Call Sync & Recordings",
                    targetPlan: "Professional Plan",
                  })
                }
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors shrink-0 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Upgrade to Professional</span>
              </button>
            </div>
          )}

          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-indigo-600" />
              <span>Registered Field Hardware</span>
            </h2>
            <p className="text-xs text-slate-500">
              Mobile phones utilized by sales agents to conduct client calls. Call interactions and recording events sync automatically when devices are marked active and supported on your plan.
            </p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="px-5 py-3.5">Device Label & Model</th>
                  <th className="px-5 py-3.5">Assigned Staff</th>
                  <th className="px-5 py-3.5">OS & App Version</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Last Seen</th>
                  <th className="px-5 py-3.5 text-right">Access Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingDevices ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-slate-400">
                      <RefreshCw className="w-6 h-6 animate-spin mx-auto text-indigo-600 mb-2" />
                      Loading mobile devices...
                    </td>
                  </tr>
                ) : devices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-slate-500 space-y-2">
                      <Smartphone className="w-8 h-8 text-slate-300 mx-auto" />
                      <p className="font-semibold text-slate-700">No field hardware registered</p>
                      <p className="text-xs text-slate-400">
                        Devices will appear here once agents login via the Leads-365 mobile app.
                      </p>
                    </td>
                  </tr>
                ) : (
                  devices.map((device) => {
                    const isActive = device.status?.toLowerCase() === "active"
                    return (
                      <tr key={device._id || device.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="px-5 py-4">
                          <div className="font-bold text-slate-900">{device.label || "Mobile Device"}</div>
                          <span className="text-[11px] text-slate-500 font-mono">{device.model || "Generic Smartphone"}</span>
                        </td>

                        <td className="px-5 py-4">
                          <div className="font-medium text-slate-800">{device.userId?.name || "Agent"}</div>
                          <span className="text-[10px] text-slate-400">{device.userId?.email || "—"}</span>
                        </td>

                        <td className="px-5 py-4 text-slate-600">
                          <div>{device.osVersion || "Android / iOS"}</div>
                          <span className="text-[10px] font-mono text-slate-400">App: {device.appVersion || "v1.0.0"}</span>
                        </td>

                        <td className="px-5 py-4">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                              isActive
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200/60"
                                : "bg-rose-50 text-rose-700 border border-rose-200/60"
                            }`}
                          >
                            {isActive ? <Shield className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
                            <span className="capitalize">{device.status}</span>
                          </span>
                        </td>

                        <td className="px-5 py-4 text-slate-500 text-[11px]">
                          {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : "Never"}
                        </td>

                        <td className="px-5 py-4 text-right">
                          {isCallRecordingLocked ? (
                            <button
                              type="button"
                              onClick={() => handleToggleDeviceStatus(device)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg border text-amber-900 bg-amber-50 border-amber-200 hover:bg-amber-100 transition cursor-pointer"
                            >
                              <Lock className="w-3.5 h-3.5 text-amber-600" />
                              <span>{isActive ? "Revoke Device" : "Reactivate"}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleDeviceStatus(device)}
                              className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition cursor-pointer ${
                                isActive
                                  ? "text-rose-600 bg-rose-50 border-rose-200 hover:bg-rose-100"
                                  : "text-emerald-600 bg-emerald-50 border-emerald-200 hover:bg-emerald-100"
                              }`}
                            >
                              {isActive ? "Revoke Device" : "Reactivate"}
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: LOG CALL */}
      {showLogCallModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/40 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto shadow-2xl border border-slate-200 p-4 sm:p-6 space-y-4 animate-in fade-in duration-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
                <PhoneCall className="w-4 h-4 text-indigo-600" />
                <span>Log New Call Interaction</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowLogCallModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleLogCallSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  Phone Number *
                </label>
                <input
                  type="text"
                  required
                  value={logCallForm.number}
                  onChange={(e) => setLogCallForm({ ...logCallForm, number: e.target.value })}
                  placeholder="+91 9876543210"
                  className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Direction</label>
                  <select
                    value={logCallForm.direction}
                    onChange={(e) => setLogCallForm({ ...logCallForm, direction: e.target.value })}
                    className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="outbound">Outbound</option>
                    <option value="inbound">Inbound</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Duration (sec)</label>
                  <input
                    type="number"
                    min="0"
                    value={logCallForm.duration}
                    onChange={(e) => setLogCallForm({ ...logCallForm, duration: e.target.value })}
                    className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={logCallForm.status}
                    onChange={(e) => setLogCallForm({ ...logCallForm, status: e.target.value })}
                    className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="completed">Completed</option>
                    <option value="busy">Busy</option>
                    <option value="no-answer">No Answer</option>
                    <option value="failed">Failed</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">Disposition</label>
                  <select
                    value={logCallForm.disposition}
                    onChange={(e) => setLogCallForm({ ...logCallForm, disposition: e.target.value })}
                    className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="Interested">Interested</option>
                    <option value="Follow-up Required">Follow-up Required</option>
                    <option value="Not Interested">Not Interested</option>
                    <option value="Wrong Number">Wrong Number</option>
                    <option value="Left Voicemail">Left Voicemail</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={3}
                  value={logCallForm.notes}
                  onChange={(e) => setLogCallForm({ ...logCallForm, notes: e.target.value })}
                  placeholder="Summary of conversation, objections, requirements..."
                  className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowLogCallModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingCall}
                  className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl disabled:opacity-50"
                >
                  {submittingCall ? "Saving..." : "Save Call Record"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDIT CALL */}
      {editingCall && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/40 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto shadow-2xl border border-slate-200 p-4 sm:p-6 space-y-4 animate-in fade-in duration-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
                <Edit2 className="w-4 h-4 text-indigo-600" />
                <span>Update Call Outcome</span>
              </h3>
              <button
                type="button"
                onClick={() => setEditingCall(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEditCallSubmit} className="space-y-3.5 text-xs">
              <div>
                <span className="text-[11px] text-slate-400 block">Phone</span>
                <span className="font-mono font-semibold text-slate-800">{editingCall.phoneNormalized || editingCall.number}</span>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Disposition</label>
                <select
                  value={editingCall.disposition || "Interested"}
                  onChange={(e) => setEditingCall({ ...editingCall, disposition: e.target.value })}
                  className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="Interested">Interested</option>
                  <option value="Follow-up Required">Follow-up Required</option>
                  <option value="Not Interested">Not Interested</option>
                  <option value="Wrong Number">Wrong Number</option>
                  <option value="Left Voicemail">Left Voicemail</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">Call Notes</label>
                <textarea
                  rows={3}
                  value={editingCall.notes || ""}
                  onChange={(e) => setEditingCall({ ...editingCall, notes: e.target.value })}
                  className="w-full text-xs rounded-xl border border-slate-300 p-2.5 font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingCall(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl disabled:opacity-50"
                >
                  {savingEdit ? "Updating..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Lead Detail Drawer Integration */}
      <LeadDetailDrawer
        isOpen={isDrawerOpen}
        leadId={selectedLeadId}
        onClose={() => {
          setIsDrawerOpen(false)
          setSelectedLeadId(null)
        }}
        onLeadUpdated={() => {
          fetchCalls()
          fetchMetrics()
        }}
      />

      {/* In-Browser Streaming Audio Player Dock */}
      {activePlayingCall && (
        <div className="fixed bottom-20 lg:bottom-6 inset-x-3 sm:left-auto sm:right-6 z-40 sm:w-full max-w-md animate-in slide-in-from-bottom-5 duration-200 shadow-2xl">
          <InBrowserAudioPlayer
            callId={activePlayingCall._id || activePlayingCall.id}
            recording={activePlayingCall.recording}
            agentName={activePlayingCall.agentId?.name || "Agent"}
            leadPhone={activePlayingCall.phoneNormalized || activePlayingCall.number}
            direction={activePlayingCall.direction}
            onClose={() => setActivePlayingCall(null)}
          />
        </div>
      )}

      <TrialUpgradeModal
        open={upgradeModal.open}
        onClose={() => setUpgradeModal((prev) => ({ ...prev, open: false }))}
        title={upgradeModal.title}
        subtitle={upgradeModal.subtitle}
        reason={upgradeModal.reason}
        targetPlan={upgradeModal.targetPlan}
      />
    </div>
  )
}
