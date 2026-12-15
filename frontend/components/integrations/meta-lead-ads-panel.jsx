"use client"

import React, { useState, useEffect, useCallback } from "react"
import { toast } from "react-hot-toast"
import {
  Share2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  PauseCircle,
  PlayCircle,
  Trash2,
  Copy,
  Check,
  KeyRound,
  ExternalLink,
  Plus,
  X,
  Webhook,
  Filter,
  Clock,
  ShieldCheck,
} from "lucide-react"
import { apiClient } from "@/lib/api"

function formatIstDateTime(value) {
  if (!value) return "Never"
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return "Never"
  return `${d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  })} IST`
}

const METHOD_LABELS = {
  oauth: "1-Click OAuth",
  partner: "Partner / System User",
  byo: "BYO Polling",
}

const SAMPLE_INBOUND_JSON = JSON.stringify(
  {
    full_name: "Priya Sharma",
    email: "priya.sharma@example.com",
    phone_number: "+919876543210",
    city: "Mumbai",
    source: "Meta via Zapier",
    campaign_name: "Diwali Lead Gen",
    ad_name: "Video Ad 01",
    utm_source: "facebook",
    utm_medium: "paid_social",
    utm_campaign: "diwali_lead_gen",
    budget: "5L - 10L",
  },
  null,
  2
)

export default function MetaLeadAdsPanel({ onStatusChange }) {
  const [loading, setLoading] = useState(true)
  const [statusData, setStatusData] = useState({
    connected: false,
    connections: [],
    webhookUrl: "",
    verifyToken: "",
    oauthConfigured: false,
    inboundWebhook: null,
  })
  const [startingOAuth, setStartingOAuth] = useState(false)
  const [showManualModal, setShowManualModal] = useState(false)
  const [manualForm, setManualForm] = useState({
    pageId: "",
    accessToken: "",
    method: "partner",
  })
  const [submittingManual, setSubmittingManual] = useState(false)
  const [adIdDrafts, setAdIdDrafts] = useState({})
  const [savingPageId, setSavingPageId] = useState(null)
  const [syncingPageId, setSyncingPageId] = useState(null)
  const [disconnectTarget, setDisconnectTarget] = useState(null)
  const [disconnecting, setDisconnecting] = useState(false)
  const [regeneratingWebhook, setRegeneratingWebhook] = useState(false)
  const [copiedKey, setCopiedKey] = useState(null)

  const loadStatus = useCallback(async () => {
    try {
      setLoading(true)
      const res = await apiClient.getMetaStatus()
      if (res && res.success) {
        const connections = Array.isArray(res.connections) ? res.connections : []
        setStatusData({
          connected: Boolean(res.connected),
          connections,
          webhookUrl: res.webhookUrl || "",
          verifyToken: res.verifyToken || "",
          oauthConfigured: Boolean(res.oauthConfigured),
          inboundWebhook: res.inboundWebhook || null,
        })
        const drafts = {}
        for (const c of connections) {
          drafts[c.pageId] = Array.isArray(c.allowedAdIds) ? c.allowedAdIds.join(", ") : ""
        }
        setAdIdDrafts(drafts)
      }
    } catch (err) {
      toast.error(err?.message || "Failed to load Meta Lead Ads status")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadStatus()
  }, [loadStatus])

  const notifyParent = () => {
    if (typeof onStatusChange === "function") {
      onStatusChange()
    }
  }

  const handleCopy = async (text, key) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success("Copied to clipboard")
      setTimeout(() => setCopiedKey(null), 2000)
    } catch (_) {
      toast.error("Copy failed")
    }
  }

  const handleStartFacebookOAuth = async () => {
    try {
      setStartingOAuth(true)
      const returnOrigin = typeof window !== "undefined" ? window.location.origin : ""
      const res = await apiClient.getMetaOAuthUrl(returnOrigin)
      if (res?.success && res.url) {
        window.location.href = res.url
      } else {
        toast.error(res?.error || "Meta OAuth is not configured on the server.")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to start Facebook OAuth flow")
    } finally {
      setStartingOAuth(false)
    }
  }

  const handleManualConnect = async (e) => {
    e.preventDefault()
    if (!manualForm.pageId.trim() || !manualForm.accessToken.trim()) {
      toast.error("Page ID and Access Token are required")
      return
    }
    try {
      setSubmittingManual(true)
      const res = await apiClient.connectMetaManual({
        pageId: manualForm.pageId.trim(),
        accessToken: manualForm.accessToken.trim(),
        method: manualForm.method,
      })
      if (res?.success) {
        toast.success(res.message || "Facebook Page connected")
        setShowManualModal(false)
        setManualForm({ pageId: "", accessToken: "", method: "partner" })
        await loadStatus()
        notifyParent()
      } else {
        toast.error(res?.error || "Failed to connect Page")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to connect Page")
    } finally {
      setSubmittingManual(false)
    }
  }

  const handleToggleForm = async (conn, formId, nextEnabled) => {
    const updatedForms = (conn.forms || []).map((f) =>
      f.id === formId ? { id: f.id, enabled: nextEnabled } : { id: f.id, enabled: f.enabled !== false }
    )
    try {
      setSavingPageId(conn.pageId)
      const res = await apiClient.updateMetaConnectionFilters(conn.pageId, { forms: updatedForms })
      if (res?.success) {
        toast.success(`Form ${nextEnabled ? "enabled" : "paused"}`)
        await loadStatus()
      } else {
        toast.error(res?.error || "Failed to update form toggle")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to update form toggle")
    } finally {
      setSavingPageId(null)
    }
  }

  const handleSaveAdFilter = async (conn) => {
    const raw = adIdDrafts[conn.pageId] || ""
    const parsedIds = raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    try {
      setSavingPageId(conn.pageId)
      const res = await apiClient.updateMetaConnectionFilters(conn.pageId, {
        allowedAdIds: parsedIds,
      })
      if (res?.success) {
        toast.success(
          parsedIds.length > 0
            ? `Filtering leads to ${parsedIds.length} Ad ID(s)`
            : "Allowed Ad IDs filter cleared (capturing all ads)"
        )
        await loadStatus()
      } else {
        toast.error(res?.error || "Failed to update Ad IDs filter")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to update Ad IDs filter")
    } finally {
      setSavingPageId(null)
    }
  }

  const handleTogglePause = async (conn) => {
    const nextStatus = conn.status === "paused" ? "active" : "paused"
    try {
      setSavingPageId(conn.pageId)
      const res = await apiClient.updateMetaConnectionFilters(conn.pageId, { status: nextStatus })
      if (res?.success) {
        toast.success(nextStatus === "paused" ? "Page ingestion paused" : "Page ingestion resumed")
        await loadStatus()
        notifyParent()
      } else {
        toast.error(res?.error || "Failed to change connection status")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to change connection status")
    } finally {
      setSavingPageId(null)
    }
  }

  const handleSyncNow = async (conn) => {
    try {
      setSyncingPageId(conn.pageId)
      const res = await apiClient.syncMetaConnectionNow(conn.pageId, 7)
      if (res?.success) {
        const saved = res.pollResult?.saved || 0
        const fetched = res.pollResult?.fetched || 0
        toast.success(`Synced forms & polled ${fetched} lead(s) (${saved} new saved)`)
        await loadStatus()
        notifyParent()
      } else {
        toast.error(res?.error || "Sync failed")
      }
    } catch (err) {
      toast.error(err?.message || "Sync failed")
    } finally {
      setSyncingPageId(null)
    }
  }

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget) return
    try {
      setDisconnecting(true)
      const res = await apiClient.disconnectMetaConnection(disconnectTarget.pageId)
      if (res?.success) {
        toast.success(`Disconnected "${disconnectTarget.pageName || disconnectTarget.pageId}"`)
        setDisconnectTarget(null)
        await loadStatus()
        notifyParent()
      } else {
        toast.error(res?.error || "Failed to disconnect Page")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to disconnect Page")
    } finally {
      setDisconnecting(false)
    }
  }

  const handleRegenerateInboundKey = async () => {
    const confirmed = window.confirm(
      "Regenerate your Inbound Webhook URL? Existing Zapier / Pabbly / Make automations using the old URL will stop working until updated."
    )
    if (!confirmed) return
    try {
      setRegeneratingWebhook(true)
      const res = await apiClient.regenerateMetaInboundWebhookKey()
      if (res?.success && res.inboundWebhook) {
        setStatusData((prev) => ({ ...prev, inboundWebhook: res.inboundWebhook }))
        toast.success("Inbound Webhook URL regenerated")
      } else {
        toast.error(res?.error || "Failed to regenerate webhook key")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to regenerate webhook key")
    } finally {
      setRegeneratingWebhook(false)
    }
  }

  const connections = statusData.connections || []
  const hasNeedsReconnect = connections.some((c) => c.status === "needs_reconnect")
  const hasActive = connections.some((c) => c.status === "active")
  const overallStatus = hasNeedsReconnect
    ? "needs_reconnect"
    : hasActive
    ? "active"
    : connections.length > 0
    ? "paused"
    : "disconnected"

  const lastLeadTimestamp = connections.reduce((latest, c) => {
    const t = Math.max(
      c.lastWebhookAt ? new Date(c.lastWebhookAt).getTime() : 0,
      c.lastPollAt ? new Date(c.lastPollAt).getTime() : 0
    )
    return t > latest ? t : latest
  }, 0)

  return (
    <div className="space-y-6">
      {/* Header & Primary 3 Connection Options */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-6 bg-blue-50/40 border-b border-blue-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <Share2 className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-base font-bold text-slate-900">
                  Meta (Facebook &amp; Instagram) Lead Ads
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                    overallStatus === "active"
                      ? "bg-emerald-100 text-emerald-800"
                      : overallStatus === "needs_reconnect"
                      ? "bg-rose-100 text-rose-800"
                      : overallStatus === "paused"
                      ? "bg-amber-100 text-amber-800"
                      : "bg-slate-200 text-slate-700"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      overallStatus === "active"
                        ? "bg-emerald-500 animate-pulse"
                        : overallStatus === "needs_reconnect"
                        ? "bg-rose-500"
                        : overallStatus === "paused"
                        ? "bg-amber-500"
                        : "bg-slate-400"
                    }`}
                  />
                  {overallStatus === "active"
                    ? "Active"
                    : overallStatus === "needs_reconnect"
                    ? "Needs Reconnect"
                    : overallStatus === "paused"
                    ? "Paused"
                    : "Not Connected"}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Multi-tenant real-time Lead Ads webhook ingestion with AES-256-GCM token vault, per-form/ad filters, and automatic safety-net polling.
              </p>
              <div className="flex items-center gap-4 mt-2 text-[11px] text-slate-500 flex-wrap">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  Last lead received:{" "}
                  <strong className="text-slate-700">
                    {lastLeadTimestamp ? formatIstDateTime(lastLeadTimestamp) : "Never"}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Tenant-isolated Page lock &amp; encrypted token storage
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleStartFacebookOAuth}
              disabled={startingOAuth}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              {startingOAuth ? "Redirecting..." : "Connect with Facebook"}
            </button>
            <button
              type="button"
              onClick={() => setShowManualModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold shadow-2xs transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Manual / Partner / BYO
            </button>
            <button
              type="button"
              onClick={loadStatus}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-xs font-semibold cursor-pointer"
              title="Refresh status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Connected Pages List */}
        <div className="p-6 space-y-5">
          {loading ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Loading Meta Lead Ads connections...
            </div>
          ) : connections.length === 0 ? (
            <div className="p-6 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 text-center space-y-2">
              <div className="text-sm font-bold text-slate-800">No Facebook Pages Connected Yet</div>
              <p className="text-xs text-slate-600 max-w-xl mx-auto">
                Click <strong>Connect with Facebook</strong> for 1-click OAuth setup, use{" "}
                <strong>Manual / Partner / BYO</strong> with a System User token, or copy your{" "}
                <strong>Inbound Webhook URL</strong> below for Zapier / Pabbly / Make.
              </p>
            </div>
          ) : (
            connections.map((conn) => {
              const isSaving = savingPageId === conn.pageId
              const isSyncing = syncingPageId === conn.pageId
              const lastReceived = conn.lastWebhookAt || conn.lastPollAt

              return (
                <div
                  key={conn.pageId}
                  className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-2xs"
                >
                  {conn.status === "needs_reconnect" && (
                    <div className="px-4 py-3 bg-rose-50 border-b border-rose-200 flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 text-xs text-rose-900">
                        <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-bold">Reconnect Required</div>
                          <div className="text-rose-800 mt-0.5">
                            {conn.lastError || "Your Facebook Page token expired or lost Leads Access. Please reconnect."}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleStartFacebookOAuth}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shrink-0 cursor-pointer"
                      >
                        Reconnect
                      </button>
                    </div>
                  )}

                  {conn.status !== "needs_reconnect" && conn.lastError && (
                    <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs text-amber-900">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>{conn.lastError}</span>
                    </div>
                  )}

                  <div className="p-4 sm:p-5 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-900">
                          {conn.pageName || "Facebook Page"}
                        </h3>
                        <span className="px-2 py-0.5 rounded-md bg-slate-200/80 text-slate-700 font-mono text-[11px]">
                          ID: {conn.pageId}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 text-[11px] font-semibold">
                          {METHOD_LABELS[conn.method] || conn.method}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            conn.status === "active"
                              ? "bg-emerald-100 text-emerald-800"
                              : conn.status === "needs_reconnect"
                              ? "bg-rose-100 text-rose-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {conn.status === "active"
                            ? "Active"
                            : conn.status === "needs_reconnect"
                            ? "Needs Reconnect"
                            : "Paused"}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-4 flex-wrap">
                        <span>
                          Last webhook: <strong className="text-slate-700">{formatIstDateTime(conn.lastWebhookAt)}</strong>
                        </span>
                        <span>
                          Last poll: <strong className="text-slate-700">{formatIstDateTime(conn.lastPollAt)}</strong>
                        </span>
                        <span>
                          Last lead activity: <strong className="text-slate-700">{formatIstDateTime(lastReceived)}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => handleSyncNow(conn)}
                        disabled={isSyncing}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                        {isSyncing ? "Syncing..." : "Sync Now"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTogglePause(conn)}
                        disabled={isSaving}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        {conn.status === "paused" ? (
                          <>
                            <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
                            Resume
                          </>
                        ) : (
                          <>
                            <PauseCircle className="w-3.5 h-3.5 text-amber-600" />
                            Pause
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDisconnectTarget(conn)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-semibold cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Disconnect
                      </button>
                    </div>
                  </div>

                  {/* Lead Forms Toggles + Allowed Ad IDs Filter */}
                  <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          Synced Lead Forms ({(conn.forms || []).length})
                        </h4>
                        <span className="text-[11px] text-slate-400">Toggle individual forms ON/OFF</span>
                      </div>
                      {(conn.forms || []).length === 0 ? (
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
                          No lead forms returned yet. Click <strong>Sync Now</strong> after creating a Meta Instant Form.
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                          {(conn.forms || []).map((form) => (
                            <div
                              key={form.id}
                              className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50/50"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-800 truncate">
                                  {form.name || `Form ${form.id}`}
                                </div>
                                <div className="text-[10px] font-mono text-slate-500">
                                  {form.id} &bull; {form.status || "ACTIVE"}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleToggleForm(conn, form.id, !(form.enabled !== false))}
                                className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-colors cursor-pointer shrink-0 ${
                                  form.enabled !== false
                                    ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                                    : "bg-slate-200 text-slate-600 hover:bg-slate-300"
                                }`}
                              >
                                {form.enabled !== false ? "ON" : "OFF"}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1.5">
                        <Filter className="w-3.5 h-3.5 text-slate-500" />
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          Allowed Ad IDs Filter (Optional)
                        </h4>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Leave blank to capture leads from <strong>all ads</strong> on this Page. Enter comma-separated Meta Ad IDs to restrict ingestion to specific ads only.
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={adIdDrafts[conn.pageId] ?? ""}
                          onChange={(e) =>
                            setAdIdDrafts((prev) => ({ ...prev, [conn.pageId]: e.target.value }))
                          }
                          placeholder="e.g. 120210987654321, 120210987654322"
                          className="flex-1 px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
                        />
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => handleSaveAdFilter(conn)}
                          className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                        >
                          Save Filter
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Method 3: Inbound Webhook URL (Zapier / Pabbly / Make / Website) + Send Test Lead Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                <Webhook className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Method 3: Inbound Webhook URL (Zapier / Pabbly / Make / Website)
                </h3>
                <p className="text-xs text-slate-500">
                  POST leads from any automation platform or external form directly into your tenant CRM pipeline.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRegenerateInboundKey}
              disabled={regeneratingWebhook}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {regeneratingWebhook ? "Regenerating..." : "Regenerate Key"}
            </button>
          </div>

          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
            <code className="text-xs font-mono text-slate-800 break-all flex-1 select-all">
              {statusData.inboundWebhook?.url || "Generating tenant webhook URL..."}
            </code>
            <button
              type="button"
              onClick={() => handleCopy(statusData.inboundWebhook?.url, "inboundUrl")}
              className="px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedKey === "inboundUrl" ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedKey === "inboundUrl" ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="text-[11px] text-slate-500">
            Last received via inbound webhook:{" "}
            <strong className="text-slate-700">
              {formatIstDateTime(statusData.inboundWebhook?.lastReceivedAt)}
            </strong>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Sample JSON Payload (HTTP POST)</span>
              <button
                type="button"
                onClick={() => handleCopy(SAMPLE_INBOUND_JSON, "sampleJson")}
                className="text-[11px] font-semibold text-indigo-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === "sampleJson" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedKey === "sampleJson" ? "Copied JSON" : "Copy JSON"}
              </button>
            </div>
            <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed">
              {SAMPLE_INBOUND_JSON}
            </pre>
          </div>
        </div>

        {/* Send Test Lead & Central Webhook Reference */}
        <div className="space-y-5">
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-3.5">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <h3 className="text-sm font-bold text-slate-900">Send Test Lead</h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Verify end-to-end delivery after connecting your Page using Meta&apos;s official Lead Ads Testing Tool:
            </p>
            <ol className="text-xs text-slate-600 list-decimal pl-4 space-y-1.5">
              <li>Open Meta&apos;s Lead Ads Testing Tool below.</li>
              <li>Select your connected Facebook Page and Lead Form.</li>
              <li>Click <strong>Create Lead</strong> (delete any old test lead first if needed).</li>
              <li>Your test lead appears in Leads 365 within seconds with full campaign &amp; ad attribution.</li>
            </ol>
            <a
              href="https://developers.facebook.com/tools/lead-ads-testing"
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors"
            >
              Open Meta Lead Ads Testing Tool
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Central Meta App Webhook (Admin Reference)
            </h4>
            <div className="space-y-2 text-[11px]">
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                <span className="font-mono text-slate-800 break-all">{statusData.webhookUrl || "/api/webhooks/meta"}</span>
                <button
                  type="button"
                  onClick={() => handleCopy(statusData.webhookUrl, "metaWebhookUrl")}
                  className="text-slate-600 hover:text-slate-900 shrink-0 cursor-pointer"
                >
                  {copiedKey === "metaWebhookUrl" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              {statusData.verifyToken && (
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                  <span className="font-mono text-slate-700 break-all">
                    Verify Token: <strong>{statusData.verifyToken}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(statusData.verifyToken, "metaVerify")}
                    className="text-slate-600 hover:text-slate-900 shrink-0 cursor-pointer"
                  >
                    {copiedKey === "metaVerify" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Manual / Partner / BYO Connect Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Manual / Partner / BYO Meta Connect</h3>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleManualConnect} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Connection Method
                </label>
                <select
                  value={manualForm.method}
                  onChange={(e) => setManualForm((p) => ({ ...p, method: e.target.value }))}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                >
                  <option value="partner">Partner / System User Token (Real-time Webhook + 20m Poller)</option>
                  <option value="byo">BYO App Token (5m Safety-Net Polling — No Webhook Subscription)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Facebook Page ID
                </label>
                <input
                  type="text"
                  required
                  value={manualForm.pageId}
                  onChange={(e) => setManualForm((p) => ({ ...p, pageId: e.target.value }))}
                  placeholder="e.g. 109876543210987"
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  System User / Page Access Token
                </label>
                <textarea
                  required
                  rows={3}
                  value={manualForm.accessToken}
                  onChange={(e) => setManualForm((p) => ({ ...p, accessToken: e.target.value }))}
                  placeholder="EAA..."
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Token is exchanged for a Page token and stored encrypted using AES-256-GCM.
                </p>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingManual}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {submittingManual ? "Connecting..." : "Connect Page"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Disconnect Confirmation Modal */}
      {disconnectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Disconnect Facebook Page?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  This will unsubscribe <strong>{disconnectTarget.pageName || disconnectTarget.pageId}</strong> from
                  Meta Lead Ads webhooks and permanently delete its encrypted Page Access Token from your workspace.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDisconnectTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDisconnect}
                disabled={disconnecting}
                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {disconnecting ? "Disconnecting..." : "Disconnect Page"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
