"use client"

import React, { useState, useEffect, useCallback } from "react"
import { toast } from "react-hot-toast"
import { apiClient } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  FileSpreadsheet,
  Copy,
  Check,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Trash2,
  RotateCw,
  Sliders,
  ListChecks,
  Plus,
  ArrowRight,
  ArrowLeft,
  Info,
  Clock,
  ExternalLink,
  ShieldCheck,
} from "lucide-react"

const STATUS_META = {
  active: { label: "Active", className: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  paused: { label: "Paused", className: "bg-amber-100 text-amber-800 border-amber-200" },
  auth_revoked: { label: "Access Removed", className: "bg-rose-100 text-rose-800 border-rose-200" },
  not_found: { label: "Sheet Not Found", className: "bg-rose-100 text-rose-800 border-rose-200" },
  error: { label: "Error", className: "bg-rose-100 text-rose-800 border-rose-200" },
}

const MAPPING_FIELDS = [
  { key: "name", label: "Full Name", target: "columnMapping" },
  { key: "phone", label: "Phone Number", target: "columnMapping" },
  { key: "email", label: "Email Address", target: "columnMapping" },
  { key: "externalIdHeader", label: "External Lead ID (for Dedup)", target: "root" },
  { key: "city", label: "City", target: "columnMapping" },
  { key: "campaign", label: "Campaign Name", target: "columnMapping" },
  { key: "adset", label: "Ad Set Name", target: "columnMapping" },
  { key: "adName", label: "Ad Name", target: "columnMapping" },
  { key: "formName", label: "Form Name", target: "columnMapping" },
  { key: "createdAtSource", label: "Lead Created Timestamp", target: "columnMapping" },
  { key: "notes", label: "Notes / Message", target: "columnMapping" },
]

function formatDateTime(val) {
  if (!val) return "Never"
  const d = new Date(val)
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

export default function GoogleSheetsPanel() {
  const [loading, setLoading] = useState(true)
  const [serviceAccountEmail, setServiceAccountEmail] = useState("")
  const [configs, setConfigs] = useState([])
  const [staffList, setStaffList] = useState([])
  const [copiedEmail, setCopiedEmail] = useState(false)

  // Wizard State (Steps 1-3)
  const [showWizard, setShowWizard] = useState(true)
  const [wizardStep, setWizardStep] = useState(1)
  const [spreadsheetUrl, setSpreadsheetUrl] = useState("")
  const [selectedTab, setSelectedTab] = useState("")
  const [headerRowNumber, setHeaderRowNumber] = useState(1)
  const [syncExisting, setSyncExisting] = useState(false)
  const [displayName, setDisplayName] = useState("")
  const [sourceTag, setSourceTag] = useState("meta_google_sheet")
  const [defaultAssigneeId, setDefaultAssigneeId] = useState("")
  const [saveUnmappedAsCustomFields, setSaveUnmappedAsCustomFields] = useState(true)
  const [externalIdHeader, setExternalIdHeader] = useState("id")
  const [columnMapping, setColumnMapping] = useState({
    name: "",
    phone: "",
    email: "",
    city: "",
    campaign: "",
    adset: "",
    adName: "",
    formName: "",
    createdAtSource: "",
    notes: "",
  })
  const [inspectResult, setInspectResult] = useState(null)
  const [inspecting, setInspecting] = useState(false)
  const [connecting, setConnecting] = useState(false)

  // Dashboard Action States
  const [cooldowns, setCooldowns] = useState({})
  const [nowMs, setNowMs] = useState(Date.now())
  const [busyConfigId, setBusyConfigId] = useState(null)

  // Modals (Edit Mapping, Logs, Disconnect)
  const [editTarget, setEditTarget] = useState(null)
  const [editForm, setEditForm] = useState(null)
  const [editHeaders, setEditHeaders] = useState([])
  const [savingEdit, setSavingEdit] = useState(false)

  const [logsTarget, setLogsTarget] = useState(null)
  const [logsLoading, setLogsLoading] = useState(false)
  const [logs, setLogs] = useState([])

  const [disconnectTarget, setDisconnectTarget] = useState(null)
  const [disconnecting, setDisconnecting] = useState(false)

  const loadData = useCallback(async () => {
    try {
      setLoading(true)
      const [sheetsRes, saRes, staffRes] = await Promise.all([
        apiClient.listGoogleSheets().catch(() => null),
        apiClient.getGoogleSheetServiceAccount().catch(() => null),
        apiClient.getStaff().catch(() => null),
      ])

      const loadedConfigs = Array.isArray(sheetsRes?.data) ? sheetsRes.data : []
      setConfigs(loadedConfigs)
      setShowWizard(loadedConfigs.length === 0)

      const saEmail = saRes?.serviceAccountEmail || sheetsRes?.serviceAccountEmail || ""
      setServiceAccountEmail(saEmail)

      const staffItems = Array.isArray(staffRes?.data?.staff)
        ? staffRes.data.staff
        : Array.isArray(staffRes?.data)
        ? staffRes.data
        : []
      setStaffList(staffItems.filter((u) => u && u.isActive !== false))
    } catch (err) {
      toast.error(err.message || "Failed to load Google Sheets integrations")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  // 1-second tick only while at least one cooldown is active
  useEffect(() => {
    const hasActiveCooldown = Object.values(cooldowns).some((until) => until > Date.now())
    if (!hasActiveCooldown) return undefined
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [cooldowns])

  const handleCopyEmail = async () => {
    if (!serviceAccountEmail) {
      toast.error("Service Account email is not configured on the backend yet.")
      return
    }
    try {
      await navigator.clipboard.writeText(serviceAccountEmail)
      setCopiedEmail(true)
      toast.success("Service Account email copied")
      setTimeout(() => setCopiedEmail(false), 2000)
    } catch {
      toast.error("Could not copy email to clipboard")
    }
  }

  const applyInspectionResult = (data) => {
    setInspectResult(data)
    setSelectedTab(data.sheetName || "")
    setDisplayName((prev) => prev || `${data.spreadsheetTitle} - ${data.sheetName}`)
    const suggested = data.suggestedMapping || {}
    setExternalIdHeader(suggested.externalIdHeader || "id")
    setColumnMapping({
      name: suggested.name || "",
      phone: suggested.phone || "",
      email: suggested.email || "",
      city: suggested.city || "",
      campaign: suggested.campaign || "",
      adset: suggested.adset || "",
      adName: suggested.adName || "",
      formName: suggested.formName || "",
      createdAtSource: suggested.createdAtSource || "",
      notes: suggested.notes || "",
    })
  }

  const handleInspectSheet = async (overrideTab = undefined, overrideHeaderRow = undefined) => {
    if (!spreadsheetUrl.trim()) {
      toast.error("Please enter your Google Spreadsheet URL or ID.")
      return
    }
    try {
      setInspecting(true)
      const res = await apiClient.inspectGoogleSheet({
        spreadsheetUrl: spreadsheetUrl.trim(),
        sheetName: overrideTab !== undefined ? overrideTab : selectedTab || undefined,
        headerRowNumber: overrideHeaderRow !== undefined ? overrideHeaderRow : headerRowNumber,
      })
      if (res?.success && res?.data) {
        applyInspectionResult(res.data)
        toast.success(`Loaded ${res.data.headers?.length || 0} column(s) from '${res.data.sheetName}'`)
      }
    } catch (err) {
      toast.error(err.message || "Failed to inspect Google Sheet")
    } finally {
      setInspecting(false)
    }
  }

  const handleConnectSheet = async (e) => {
    e.preventDefault()
    if (!inspectResult?.spreadsheetId || !selectedTab) {
      toast.error("Please inspect your Google Sheet first.")
      return
    }
    try {
      setConnecting(true)
      const res = await apiClient.connectGoogleSheet({
        spreadsheetUrl: spreadsheetUrl.trim(),
        spreadsheetId: inspectResult.spreadsheetId,
        sheetName: selectedTab,
        displayName: displayName.trim() || `${inspectResult.spreadsheetTitle} - ${selectedTab}`,
        headerRowNumber,
        sourceTag: sourceTag.trim() || "meta_google_sheet",
        externalIdHeader: externalIdHeader.trim() || "id",
        columnMapping,
        saveUnmappedAsCustomFields,
        defaultAssigneeId: defaultAssigneeId || null,
        syncExisting,
      })

      if (res?.success) {
        toast.success(
          syncExisting && res?.initialSync?.inserted !== undefined
            ? `Connected! Imported ${res.initialSync.inserted} lead(s).`
            : "Google Sheet connected and scheduled for sync!"
        )
        setWizardStep(1)
        setSpreadsheetUrl("")
        setInspectResult(null)
        setDisplayName("")
        setSyncExisting(false)
        setShowWizard(false)
        await loadData()
      }
    } catch (err) {
      toast.error(err.message || "Failed to connect Google Sheet")
    } finally {
      setConnecting(false)
    }
  }

  const startCooldown = (configId) => {
    const until = Date.now() + 30 * 1000
    setNowMs(Date.now())
    setCooldowns((prev) => ({ ...prev, [configId]: until }))
  }

  const handleSyncNow = async (cfg) => {
    const id = cfg.id || cfg._id
    try {
      setBusyConfigId(id)
      startCooldown(id)
      const res = await apiClient.syncGoogleSheetNow(id)
      if (res?.success) {
        const d = res.data || {}
        toast.success(
          `Sync finished: ${d.inserted || 0} inserted, ${d.duplicates || 0} duplicates, ${d.skipped || 0} skipped.`
        )
      } else {
        toast.error(res?.error || "Sync failed")
      }
      await loadData()
    } catch (err) {
      toast.error(err.message || "Failed to sync sheet")
    } finally {
      setBusyConfigId(null)
    }
  }

  const handleRescan = async (cfg) => {
    const id = cfg.id || cfg._id
    try {
      setBusyConfigId(id)
      startCooldown(id)
      const res = await apiClient.rescanGoogleSheet(id)
      if (res?.success) {
        const d = res.data || {}
        toast.success(
          `Full rescan finished: ${d.inserted || 0} inserted, ${d.duplicates || 0} duplicates checked.`
        )
      } else {
        toast.error(res?.error || "Full rescan failed")
      }
      await loadData()
    } catch (err) {
      toast.error(err.message || "Full rescan failed")
    } finally {
      setBusyConfigId(null)
    }
  }

  const handleTogglePause = async (cfg) => {
    const id = cfg.id || cfg._id
    const nextStatus = cfg.status === "paused" ? "active" : "paused"
    try {
      setBusyConfigId(id)
      const res = await apiClient.updateGoogleSheet(id, { status: nextStatus })
      if (res?.success) {
        toast.success(nextStatus === "paused" ? "Sheet sync paused" : "Sheet sync resumed")
        await loadData()
      }
    } catch (err) {
      toast.error(err.message || "Failed to update sync status")
    } finally {
      setBusyConfigId(null)
    }
  }

  const handleOpenEditModal = async (cfg) => {
    const id = cfg.id || cfg._id
    setEditTarget(cfg)
    setEditForm({
      id,
      displayName: cfg.displayName || "",
      sourceTag: cfg.sourceTag || "meta_google_sheet",
      externalIdHeader: cfg.externalIdHeader || "id",
      saveUnmappedAsCustomFields: cfg.saveUnmappedAsCustomFields !== false,
      defaultAssigneeId: cfg.defaultAssigneeId || "",
      columnMapping: { ...(cfg.columnMapping || {}) },
    })

    try {
      const res = await apiClient.inspectGoogleSheet({
        spreadsheetId: cfg.spreadsheetId,
        sheetName: cfg.sheetName,
        headerRowNumber: cfg.headerRowNumber || 1,
      })
      setEditHeaders(Array.isArray(res?.data?.headers) ? res.data.headers : [])
    } catch {
      const fallbackHeaders = Object.values(cfg.columnMapping || {}).filter(Boolean)
      if (cfg.externalIdHeader) fallbackHeaders.push(cfg.externalIdHeader)
      setEditHeaders(Array.from(new Set(fallbackHeaders)))
    }
  }

  const handleSaveEditMapping = async (e) => {
    e.preventDefault()
    if (!editForm?.id) return
    try {
      setSavingEdit(true)
      const res = await apiClient.updateGoogleSheet(editForm.id, {
        displayName: editForm.displayName,
        sourceTag: editForm.sourceTag,
        externalIdHeader: editForm.externalIdHeader,
        saveUnmappedAsCustomFields: editForm.saveUnmappedAsCustomFields,
        defaultAssigneeId: editForm.defaultAssigneeId || null,
        columnMapping: editForm.columnMapping,
        clearHeaderDrift: true,
      })
      if (res?.success) {
        toast.success("Column mapping saved")
        setEditTarget(null)
        setEditForm(null)
        await loadData()
      }
    } catch (err) {
      toast.error(err.message || "Failed to update column mapping")
    } finally {
      setSavingEdit(false)
    }
  }

  const handleOpenLogs = async (cfg) => {
    const id = cfg.id || cfg._id
    setLogsTarget(cfg)
    setLogs([])
    try {
      setLogsLoading(true)
      const res = await apiClient.getGoogleSheetLogs(id)
      setLogs(Array.isArray(res?.data) ? res.data : [])
    } catch (err) {
      toast.error(err.message || "Failed to load sync logs")
    } finally {
      setLogsLoading(false)
    }
  }

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget) return
    const id = disconnectTarget.id || disconnectTarget._id
    try {
      setDisconnecting(true)
      const res = await apiClient.disconnectGoogleSheet(id)
      if (res?.success) {
        toast.success("Google Sheet disconnected. Existing leads remain intact.")
        setDisconnectTarget(null)
        await loadData()
      }
    } catch (err) {
      toast.error(err.message || "Failed to disconnect sheet")
    } finally {
      setDisconnecting(false)
    }
  }

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-500">
        Loading Google Sheets lead sync workspace...
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-bold text-slate-900">Google Sheets Lead Sync</h2>
              <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[11px]">
                Multi-Tenant Polling (2m)
              </Badge>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Sync Meta Instant Forms, landing page exports, or team tracker sheets directly into your CRM with
              automatic deduplication and column drift protection.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {configs.length > 0 && (
            <Button
              type="button"
              variant={showWizard ? "outline" : "default"}
              size="sm"
              onClick={() => {
                setShowWizard((prev) => !prev)
                setWizardStep(1)
              }}
              className={!showWizard ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""}
            >
              <Plus className="w-4 h-4 mr-1.5" />
              {showWizard ? "Hide Setup Wizard" : "Connect New Sheet"}
            </Button>
          )}
        </div>
      </div>

      {/* ========================================================
          STEPS 1 - 3: 4-STEP SETUP WIZARD
      ======================================================== */}
      {showWizard && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <span
                className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${
                  wizardStep >= 1 ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"
                }`}
              >
                1
              </span>
              <span className={wizardStep === 1 ? "text-slate-900 font-bold" : "text-slate-500"}>Share Access</span>
              <span className="text-slate-300">/</span>
              <span
                className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${
                  wizardStep >= 2 ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"
                }`}
              >
                2
              </span>
              <span className={wizardStep === 2 ? "text-slate-900 font-bold" : "text-slate-500"}>Sheet &amp; Tab</span>
              <span className="text-slate-300">/</span>
              <span
                className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold ${
                  wizardStep >= 3 ? "bg-emerald-600 text-white" : "bg-slate-200 text-slate-600"
                }`}
              >
                3
              </span>
              <span className={wizardStep === 3 ? "text-slate-900 font-bold" : "text-slate-500"}>Column Mapping</span>
            </div>
            <span className="text-[11px] font-medium text-slate-500">Step {wizardStep} of 3 before Dashboard</span>
          </div>

          <div className="p-5 sm:p-6">
            {/* STEP 1: SHARE ACCESS */}
            {wizardStep === 1 && (
              <div className="space-y-5 max-w-2xl">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Step 1 — Grant Read-Only Viewer Access to Our Sync Service Account
                  </h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Open your Google Sheet, click <strong>Share</strong>, and invite this service account email as{" "}
                    <strong>Viewer</strong>:
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-500">
                      CRM Google Service Account Email
                    </div>
                    <div className="mt-1 font-mono text-xs sm:text-sm font-semibold text-slate-900 break-all">
                      {serviceAccountEmail || "Not configured (set GOOGLE_SERVICE_ACCOUNT_EMAIL in backend env)"}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCopyEmail}
                    disabled={!serviceAccountEmail}
                    className="shrink-0"
                  >
                    {copiedEmail ? (
                      <>
                        <Check className="w-3.5 h-3.5 mr-1.5 text-emerald-600" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 mr-1.5" /> Copy Email
                      </>
                    )}
                  </Button>
                </div>

                <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-700">
                  <li>Open your target Google Sheet in Google Drive.</li>
                  <li>
                    Click the blue <strong>Share</strong> button in the top-right corner.
                  </li>
                  <li>
                    Paste the service account email above, set permission to <strong>Viewer</strong>, uncheck Notify
                    people (optional), and click <strong>Share</strong>.
                  </li>
                </ol>

                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
                  <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong>Meta Instant Forms / Zapier Sheet Note:</strong> Google Sheets does not allow private sheets
                    to be edited by unauthenticated connectors without sharing. Only keep &ldquo;Anyone with the link
                    can edit&rdquo; enabled if your external Meta webhook tool specifically requires it; our CRM itself
                    only needs read-only <strong>Viewer</strong> access.
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <Button
                    type="button"
                    onClick={() => setWizardStep(2)}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    I&apos;ve Shared the Sheet <ArrowRight className="w-4 h-4 ml-1.5" />
                  </Button>
                </div>
              </div>
            )}

            {/* STEP 2: SHEET URL & TAB SETUP */}
            {wizardStep === 2 && (
              <div className="space-y-5 max-w-2xl">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Step 2 — Sheet URL &amp; Tab Setup</h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Paste your Google Sheet URL or ID and fetch columns directly from the live spreadsheet.
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-700">Google Spreadsheet URL or ID</label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      type="text"
                      value={spreadsheetUrl}
                      onChange={(e) => setSpreadsheetUrl(e.target.value)}
                      placeholder="https://docs.google.com/spreadsheets/d/1AbC.../edit"
                      className="text-xs font-mono flex-1"
                    />
                    <Button
                      type="button"
                      onClick={() => handleInspectSheet()}
                      disabled={inspecting || !spreadsheetUrl.trim()}
                      className="bg-slate-900 hover:bg-slate-800 text-white shrink-0"
                    >
                      {inspecting ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" /> Fetching...
                        </>
                      ) : (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Fetch Columns
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                {inspectResult && (
                  <div className="p-4 rounded-xl bg-emerald-50/50 border border-emerald-200 space-y-4">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="text-xs font-bold text-emerald-900">
                        Spreadsheet: {inspectResult.spreadsheetTitle}
                      </div>
                      <Badge variant="outline" className="bg-white text-emerald-800 border-emerald-200 text-[11px]">
                        {inspectResult.currentLastRow || 0} row(s) detected
                      </Badge>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Sheet Tab</label>
                        <select
                          value={selectedTab}
                          onChange={(e) => {
                            const nextTab = e.target.value
                            setSelectedTab(nextTab)
                            handleInspectSheet(nextTab, headerRowNumber)
                          }}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        >
                          {(inspectResult.sheets || []).map((tab) => (
                            <option key={tab.sheetId ?? tab.title} value={tab.title}>
                              {tab.title}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Header Row Number (1-20)
                        </label>
                        <div className="flex gap-2">
                          <Input
                            type="number"
                            min={1}
                            max={20}
                            value={headerRowNumber}
                            onChange={(e) => setHeaderRowNumber(Math.min(20, Math.max(1, Number(e.target.value) || 1)))}
                            className="text-xs bg-white"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleInspectSheet(selectedTab, headerRowNumber)}
                            disabled={inspecting}
                          >
                            Reload
                          </Button>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Connection Name</label>
                        <Input
                          type="text"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="e.g. Meta Leads - Summer Campaign"
                          className="text-xs bg-white"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Default Assignee (Optional)
                        </label>
                        <select
                          value={defaultAssigneeId}
                          onChange={(e) => setDefaultAssigneeId(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        >
                          <option value="">Unassigned (Use default CRM queue)</option>
                          {staffList.map((u) => (
                            <option key={u._id || u.id} value={u._id || u.id}>
                              {u.name} ({u.role})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <label className="flex items-start gap-2.5 p-3 rounded-lg bg-white border border-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={syncExisting}
                        onChange={(e) => setSyncExisting(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <div className="text-xs">
                        <span className="font-semibold text-slate-800">
                          Import existing historical rows on connect
                        </span>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Leave unchecked (default) to start syncing only newly added rows from row{" "}
                          {(inspectResult.currentLastRow || headerRowNumber) + 1} onward.
                        </p>
                      </div>
                    </label>
                  </div>
                )}

                <div className="pt-2 flex items-center justify-between">
                  <Button type="button" variant="outline" onClick={() => setWizardStep(1)}>
                    <ArrowLeft className="w-4 h-4 mr-1.5" /> Back
                  </Button>
                  <Button
                    type="button"
                    disabled={!inspectResult || !(inspectResult.headers || []).length}
                    onClick={() => setWizardStep(3)}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    Configure Column Mapping <ArrowRight className="w-4 h-4 ml-1.5" />
                  </Button>
                </div>
              </div>
            )}

            {/* STEP 3: COLUMN MAPPING & SAMPLE PREVIEW */}
            {wizardStep === 3 && inspectResult && (
              <form onSubmit={handleConnectSheet} className="space-y-5">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Step 3 — Map Columns &amp; Preview Data</h3>
                  <p className="text-xs text-slate-600 mt-1">
                    Verify the auto-suggested column mapping for <strong>{inspectResult.sheetName}</strong>. Unmapped
                    columns can be preserved automatically as custom lead fields.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {MAPPING_FIELDS.map((field) => {
                    const currentVal =
                      field.target === "root" ? externalIdHeader : columnMapping[field.key] || ""
                    return (
                      <div key={field.key} className="space-y-1">
                        <label className="block text-[11px] font-semibold text-slate-700">{field.label}</label>
                        <select
                          value={currentVal}
                          onChange={(e) => {
                            const val = e.target.value
                            if (field.target === "root") {
                              setExternalIdHeader(val)
                            } else {
                              setColumnMapping((prev) => ({ ...prev, [field.key]: val }))
                            }
                          }}
                          className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        >
                          <option value="">-- Not Mapped --</option>
                          {(inspectResult.headers || []).map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </div>
                    )
                  })}
                </div>

                {/* Save unmapped as customFields */}
                <label className="flex items-start gap-2.5 p-3.5 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveUnmappedAsCustomFields}
                    onChange={(e) => setSaveUnmappedAsCustomFields(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="text-xs">
                    <span className="font-semibold text-slate-800">
                      Save any unmapped columns as Lead Custom Fields
                    </span>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Preserves Meta ad form answers (budget, timeline, project stage, etc.) on every lead record.
                    </p>
                  </div>
                </label>

                {/* Sample rows preview */}
                {Array.isArray(inspectResult.sampleRows) && inspectResult.sampleRows.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-700">
                      Live Sample Rows ({inspectResult.sampleRows.length} preview)
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="min-w-full divide-y divide-slate-200 text-xs">
                        <thead className="bg-slate-50">
                          <tr>
                            {(inspectResult.headers || []).map((h) => (
                              <th
                                key={h}
                                className="px-3 py-2 text-left text-[11px] font-semibold text-slate-600 whitespace-nowrap"
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {inspectResult.sampleRows.map((rowObj, idx) => (
                            <tr key={idx}>
                              {(inspectResult.headers || []).map((h) => (
                                <td key={h} className="px-3 py-2 text-slate-700 whitespace-nowrap max-w-[220px] truncate">
                                  {rowObj[h] || "—"}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="pt-2 flex items-center justify-between">
                  <Button type="button" variant="outline" onClick={() => setWizardStep(2)}>
                    <ArrowLeft className="w-4 h-4 mr-1.5" /> Back
                  </Button>
                  <Button
                    type="submit"
                    disabled={connecting}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    {connecting ? (
                      <>
                        <RefreshCw className="w-4 h-4 mr-1.5 animate-spin" /> Connecting...
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-4 h-4 mr-1.5" /> Connect Sheet &amp; Save
                      </>
                    )}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ========================================================
          STEP 4: CONNECTED SHEETS DASHBOARD
      ======================================================== */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">
            Connected Spreadsheets ({configs.length})
          </h3>
          <Button type="button" variant="outline" size="sm" onClick={loadData}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Refresh
          </Button>
        </div>

        {configs.length === 0 ? (
          <div className="bg-white rounded-xl border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500">
            No Google Sheets connected yet. Follow Steps 1–3 above to connect your first lead sheet.
          </div>
        ) : (
          <div className="space-y-4">
            {configs.map((cfg) => {
              const id = cfg.id || cfg._id
              const badgeMeta = STATUS_META[cfg.status] || STATUS_META.error
              const cooldownUntil = cooldowns[id] || 0
              const cooldownLeft = Math.max(0, Math.ceil((cooldownUntil - nowMs) / 1000))
              const isBusy = busyConfigId === id

              return (
                <div key={id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-sm font-bold text-slate-900">{cfg.displayName}</h4>
                        <Badge variant="outline" className={`text-[11px] font-semibold ${badgeMeta.className}`}>
                          {badgeMeta.label}
                        </Badge>
                        {cfg.headerDriftDetected && (
                          <Badge
                            variant="outline"
                            className="bg-amber-100 text-amber-900 border-amber-300 text-[11px] font-semibold"
                          >
                            <AlertTriangle className="w-3 h-3 mr-1" /> Headers Changed
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 flex items-center gap-3 flex-wrap">
                        <span>
                          Spreadsheet: <strong className="text-slate-700">{cfg.spreadsheetTitle || cfg.spreadsheetId}</strong>
                        </span>
                        <span>
                          Tab: <strong className="text-slate-700">{cfg.sheetName}</strong>
                        </span>
                        <span>Cursor Row: {cfg.lastSyncedRow || 1}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy || cooldownLeft > 0}
                        onClick={() => handleSyncNow(cfg)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs"
                      >
                        <RotateCw className={`w-3.5 h-3.5 mr-1 ${isBusy ? "animate-spin" : ""}`} />
                        {cooldownLeft > 0 ? `Sync Now (${cooldownLeft}s)` : "Sync Now"}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy || cooldownLeft > 0}
                        onClick={() => handleRescan(cfg)}
                        className="text-xs"
                      >
                        Full Rescan
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenEditModal(cfg)}
                        className="text-xs"
                      >
                        <Sliders className="w-3.5 h-3.5 mr-1" /> Edit Mapping
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenLogs(cfg)}
                        className="text-xs"
                      >
                        <ListChecks className="w-3.5 h-3.5 mr-1" /> View Logs
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => handleTogglePause(cfg)}
                        className="text-xs"
                      >
                        {cfg.status === "paused" ? (
                          <>
                            <PlayCircle className="w-3.5 h-3.5 mr-1 text-emerald-600" /> Resume
                          </>
                        ) : (
                          <>
                            <PauseCircle className="w-3.5 h-3.5 mr-1 text-amber-600" /> Pause
                          </>
                        )}
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setDisconnectTarget(cfg)}
                        className="text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5 mr-1" /> Disconnect
                      </Button>
                    </div>
                  </div>

                  {/* Header Drift Alert Banner */}
                  {cfg.headerDriftDetected && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          Column headers on <strong>{cfg.sheetName}</strong> changed since setup. Mapped headers continue
                          matching by name, but please review your column mapping to confirm any new columns.
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleOpenEditModal(cfg)}
                        className="bg-white border-amber-300 text-amber-900 text-xs shrink-0"
                      >
                        Review Mapping
                      </Button>
                    </div>
                  )}

                  {/* Metrics Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                      <div className="text-[11px] text-slate-500 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> Last Synced
                      </div>
                      <div className="text-xs font-semibold text-slate-800 mt-1">{formatDateTime(cfg.lastSyncedAt)}</div>
                    </div>
                    <div className="p-3 rounded-lg bg-emerald-50/60 border border-emerald-100">
                      <div className="text-[11px] text-emerald-700">Inserted</div>
                      <div className="text-base font-bold text-emerald-900 mt-0.5">
                        {cfg.stats?.totalInserted ?? 0}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-amber-50/60 border border-amber-100">
                      <div className="text-[11px] text-amber-700">Duplicates</div>
                      <div className="text-base font-bold text-amber-900 mt-0.5">
                        {cfg.stats?.totalDuplicates ?? 0}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                      <div className="text-[11px] text-slate-500">Fetched / Skipped</div>
                      <div className="text-base font-bold text-slate-800 mt-0.5">
                        {cfg.stats?.totalFetched ?? 0} / {cfg.stats?.totalSkipped ?? 0}
                      </div>
                    </div>
                  </div>

                  {/* Error Alert if present */}
                  {cfg.lastError && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <div>
                        <strong>Last Error ({cfg.lastErrorCode || "SYNC_ERROR"}):</strong> {cfg.lastError}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* ========================================================
          EDIT MAPPING MODAL
      ======================================================== */}
      <Dialog open={Boolean(editTarget)} onOpenChange={(open) => !open && setEditTarget(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto bg-white">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              Edit Column Mapping — {editTarget?.displayName}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Update field mappings or assignees. Saving also clears the Headers Changed warning banner.
            </DialogDescription>
          </DialogHeader>

          {editForm && (
            <form onSubmit={handleSaveEditMapping} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Display Name</label>
                  <Input
                    value={editForm.displayName}
                    onChange={(e) => setEditForm((p) => ({ ...p, displayName: e.target.value }))}
                    className="text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Default Assignee</label>
                  <select
                    value={editForm.defaultAssigneeId}
                    onChange={(e) => setEditForm((p) => ({ ...p, defaultAssigneeId: e.target.value }))}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white"
                  >
                    <option value="">Unassigned</option>
                    {staffList.map((u) => (
                      <option key={u._id || u.id} value={u._id || u.id}>
                        {u.name} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {MAPPING_FIELDS.map((field) => {
                  const val =
                    field.target === "root"
                      ? editForm.externalIdHeader
                      : editForm.columnMapping?.[field.key] || ""
                  const options = Array.from(new Set([...(editHeaders || []), val].filter(Boolean)))
                  return (
                    <div key={field.key}>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">{field.label}</label>
                      <select
                        value={val}
                        onChange={(e) => {
                          const next = e.target.value
                          if (field.target === "root") {
                            setEditForm((p) => ({ ...p, externalIdHeader: next }))
                          } else {
                            setEditForm((p) => ({
                              ...p,
                              columnMapping: { ...p.columnMapping, [field.key]: next },
                            }))
                          }
                        }}
                        className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 bg-white"
                      >
                        <option value="">-- Not Mapped --</option>
                        {options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={editForm.saveUnmappedAsCustomFields}
                  onChange={(e) =>
                    setEditForm((p) => ({ ...p, saveUnmappedAsCustomFields: e.target.checked }))
                  }
                />
                Save unmapped columns as Lead Custom Fields
              </label>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={savingEdit} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                  {savingEdit ? "Saving..." : "Save Mapping"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* ========================================================
          SYNC LOGS MODAL
      ======================================================== */}
      <Dialog open={Boolean(logsTarget)} onOpenChange={(open) => !open && setLogsTarget(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto bg-white">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              Sync Logs — {logsTarget?.displayName}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Last 50 sync runs (30-day retention, PII-free telemetry).
            </DialogDescription>
          </DialogHeader>

          {logsLoading ? (
            <div className="py-8 text-center text-xs text-slate-500">Loading logs...</div>
          ) : logs.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">No sync logs recorded yet.</div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold text-slate-600">Timestamp</th>
                    <th className="px-3 py-2 text-left font-semibold text-slate-600">Trigger</th>
                    <th className="px-3 py-2 text-left font-semibold text-slate-600">Status</th>
                    <th className="px-3 py-2 text-left font-semibold text-slate-600">Rows</th>
                    <th className="px-3 py-2 text-left font-semibold text-slate-600">In / Dup / Skip</th>
                    <th className="px-3 py-2 text-left font-semibold text-slate-600">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {logs.map((log) => (
                    <tr key={log.id || log._id}>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-700">{formatDateTime(log.createdAt)}</td>
                      <td className="px-3 py-2 capitalize text-slate-700">{log.trigger}</td>
                      <td className="px-3 py-2">
                        <Badge
                          variant="outline"
                          className={
                            log.status === "failed"
                              ? "bg-rose-50 text-rose-700 border-rose-200"
                              : log.status === "partial"
                              ? "bg-amber-50 text-amber-700 border-amber-200"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200"
                          }
                        >
                          {log.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                        {log.startRow > 0 ? `${log.startRow}-${log.endRow}` : "—"}
                      </td>
                      <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                        {log.inserted || 0} / {log.duplicates || 0} / {log.skipped || 0}
                      </td>
                      <td className="px-3 py-2 text-slate-500 whitespace-nowrap">{log.durationMs || 0}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ========================================================
          DISCONNECT CONFIRMATION MODAL
      ======================================================== */}
      <Dialog open={Boolean(disconnectTarget)} onOpenChange={(open) => !open && setDisconnectTarget(null)}>
        <DialogContent className="max-w-md bg-white">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">Disconnect Google Sheet?</DialogTitle>
            <DialogDescription className="text-xs text-slate-600 pt-1">
              Disconnecting <strong>{disconnectTarget?.displayName}</strong> stops automated syncing and releases ownership
              of the tab. Existing CRM leads already imported from this sheet will be preserved.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDisconnectTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={disconnecting}
              onClick={handleConfirmDisconnect}
              className="bg-rose-600 hover:bg-rose-700 text-white"
            >
              {disconnecting ? "Disconnecting..." : "Disconnect Sheet"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
