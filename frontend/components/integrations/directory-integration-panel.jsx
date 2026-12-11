"use client"

import React, { useEffect, useMemo, useState } from "react"
import { toast } from "react-hot-toast"
import { apiClient } from "@/lib/api"
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Info,
  Key,
  Mail,
  RefreshCw,
  Send,
  Shield,
  ShieldCheck,
  Users,
} from "lucide-react"

const PROVIDER_META = {
  justdial: {
    code: "JD",
    title: "Justdial Business Directory",
    shortName: "Justdial",
    subtitle: "Capture verified buyer inquiries, category leads, and keyword requests from Justdial in real time via GET or POST.",
    httpSupportLabel: "HTTP GET (Query Params) / POST",
    badgeBg: "bg-orange-500 text-white",
    headerTint: "bg-orange-50/40 border-orange-100",
    accentBtn: "bg-orange-600 hover:bg-orange-700 active:bg-orange-800",
    accentRing: "focus:ring-orange-500/20 focus:border-orange-500",
    accentText: "text-orange-600",
    pillBg: "bg-orange-50 text-orange-800 border-orange-200",
    apiKeyLabel: "Justdial API Key (Optional)",
    idFieldKey: "parentId",
    idFieldLabel: "Justdial Parent / Account ID (Optional)",
    idFieldPlaceholder: "e.g. JD_PARENT_8821",
    idFieldHint: "If set, incoming webhooks containing a mismatched parentid are rejected (401).",
    fieldsSummary:
      "leadid, leadtype, prefix, name / sender_name, mobile / phone, email, date, time, category / keyword, city, area / brancharea, pincode / branchpin, company, parentid, dncmobile, dncphone",
    hasActivationEmail: true,
  },
  "99acres": {
    code: "99",
    title: "99acres Property Portal",
    shortName: "99acres",
    subtitle: "Ingest real estate buyer & tenant inquiries with project, locality, budget, BHK, and verification specs into CRM.",
    httpSupportLabel: "HTTP POST (JSON / Form) / GET",
    badgeBg: "bg-sky-600 text-white",
    headerTint: "bg-sky-50/40 border-sky-100",
    accentBtn: "bg-sky-600 hover:bg-sky-700 active:bg-sky-800",
    accentRing: "focus:ring-sky-500/20 focus:border-sky-500",
    accentText: "text-sky-600",
    pillBg: "bg-sky-50 text-sky-800 border-sky-200",
    apiKeyLabel: "99acres API Key / Password (Optional)",
    idFieldKey: "username",
    idFieldLabel: "99acres Account Username / Email",
    idFieldPlaceholder: "e.g. sales@yourcompany.com",
    idFieldHint: "Account username or registered email associated with your 99acres CRM feed.",
    fieldsSummary:
      "query_id / inquiry_id, name / sender_name / buyer_name, mobile / phone, email, city, locality, project_name / property_name, property_id, property_type / bhk, budget, response_type, verified_phone, verified_email, date / time",
    hasActivationEmail: true,
  },
  housing: {
    code: "HS",
    title: "Housing.com Property Portal",
    shortName: "Housing.com",
    subtitle: "Sync buyer & tenant property leads, listing IDs, BHK configuration, micro-market, and budget from Housing.com.",
    httpSupportLabel: "HTTP POST (JSON / Form) / GET",
    badgeBg: "bg-violet-600 text-white",
    headerTint: "bg-violet-50/40 border-violet-100",
    accentBtn: "bg-violet-600 hover:bg-violet-700 active:bg-violet-800",
    accentRing: "focus:ring-violet-500/20 focus:border-violet-500",
    accentText: "text-violet-600",
    pillBg: "bg-violet-50 text-violet-800 border-violet-200",
    apiKeyLabel: "Housing.com CRM API Key (Optional)",
    idFieldKey: "profileId",
    idFieldLabel: "Housing.com Developer / Broker Profile ID",
    idFieldPlaceholder: "e.g. HS_PROF_4412",
    idFieldHint: "Your Housing.com builder or channel partner profile identifier.",
    fieldsSummary:
      "lead_id / enquiry_id, name / lead_name, mobile / phone, email, project_name / listing_title, project_id / listing_id, city, locality / micro_market, bhk / configuration, property_type, budget / min_price - max_price, source_medium, created_at",
    hasActivationEmail: true,
  },
  yellowpages: {
    code: "YP",
    title: "Yellow Pages Directory",
    shortName: "Yellow Pages",
    subtitle: "Route local directory listing inquiries, service requests, and customer messages directly to sales.",
    httpSupportLabel: "HTTP POST (JSON / Form) / GET",
    badgeBg: "bg-amber-500 text-white",
    headerTint: "bg-amber-50/40 border-amber-100",
    accentBtn: "bg-amber-600 hover:bg-amber-700 active:bg-amber-800",
    accentRing: "focus:ring-amber-500/20 focus:border-amber-500",
    accentText: "text-amber-600",
    pillBg: "bg-amber-50 text-amber-800 border-amber-200",
    apiKeyLabel: "Yellow Pages API Key (Optional)",
    idFieldKey: "listingId",
    idFieldLabel: "Yellow Pages Listing / Account ID",
    idFieldPlaceholder: "e.g. YP_LIST_774",
    idFieldHint: "Optional directory listing identifier for this branch or business account.",
    fieldsSummary:
      "lead_id / enquiry_id, name / sender_name, mobile / phone, email, company / business_name, category / service, city, locality / area, pincode, requirement / message, date / time",
    hasActivationEmail: false,
  },
}

const LEAD_STAGES = ["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"]

export default function DirectoryIntegrationPanel({
  provider,
  statusData,
  loading = false,
  staffList = [],
  teamsList = [],
  workspacesList = [],
  onRefresh,
}) {
  const meta = PROVIDER_META[provider] || PROVIDER_META.justdial
  const cfg = statusData?.config || {}
  const stats = statusData?.stats || {}

  const [enabled, setEnabled] = useState(true)
  const [apiKey, setApiKey] = useState("")
  const [showApiKey, setShowApiKey] = useState(false)
  const [portalIdentifier, setPortalIdentifier] = useState("")
  const [webhookSecretOverride, setWebhookSecretOverride] = useState("")
  const [leadSource, setLeadSource] = useState(meta.shortName)
  const [defaultStatus, setDefaultStatus] = useState("New")
  const [workspaceId, setWorkspaceId] = useState("")
  const [assignedStaffId, setAssignedStaffId] = useState("unassigned")
  const [defaultTeamId, setDefaultTeamId] = useState("")
  const [autoDeduplication, setAutoDeduplication] = useState(true)
  const [duplicateHandling, setDuplicateHandling] = useState("reject")
  const [dedupWindowHours, setDedupWindowHours] = useState(24)
  const [createRealTestLead, setCreateRealTestLead] = useState(false)

  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [showRotateModal, setShowRotateModal] = useState(false)
  const [newlyGeneratedSecret, setNewlyGeneratedSecret] = useState(null)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [copiedGetTestUrl, setCopiedGetTestUrl] = useState(false)
  const [copiedEmailDraft, setCopiedEmailDraft] = useState(false)
  const [activationExpanded, setActivationExpanded] = useState(false)
  const [lastTestResult, setLastTestResult] = useState(null)

  useEffect(() => {
    setNewlyGeneratedSecret(null)
    setLastTestResult(null)
    setWebhookSecretOverride("")
    setApiKey("")
    setActivationExpanded(false)
  }, [provider])

  useEffect(() => {
    if (!statusData) return
    const nextCfg = statusData.config || {}
    setEnabled(statusData.configured ? Boolean(statusData.enabled) : true)
    setPortalIdentifier(nextCfg[meta.idFieldKey] || "")
    setLeadSource(nextCfg.leadSource || meta.shortName)
    setDefaultStatus(nextCfg.defaultStatus || "New")
    setWorkspaceId(nextCfg.workspaceId || "")
    setAssignedStaffId(nextCfg.assignedStaffId || "unassigned")
    setDefaultTeamId(nextCfg.defaultTeamId || "")
    setAutoDeduplication(nextCfg.autoDeduplication !== false)
    setDuplicateHandling(nextCfg.duplicateHandling === "update" ? "update" : "reject")
    setDedupWindowHours(nextCfg.dedupWindowHours || 24)
  }, [statusData, meta.idFieldKey, meta.shortName])

  const effectiveStaff = statusData?.staff?.length ? statusData.staff : staffList
  const effectiveTeams = statusData?.teams?.length ? statusData.teams : teamsList
  const effectiveWorkspaces = statusData?.workspaces?.length ? statusData.workspaces : workspacesList

  const webhookUrl =
    statusData?.webhookUrl ||
    `${typeof window !== "undefined" ? window.location.origin : ""}/api/integrations/webhooks/${provider}`

  const isConfigured = Boolean(statusData?.configured)
  const isConnected = isConfigured && Boolean(statusData?.enabled)
  const lastEventTs = stats.lastEventAt || stats.lastReceivedAt || stats.lastSuccessAt

  const jdBrowserTestUrl = useMemo(() => {
    if (provider !== "justdial" || !webhookUrl) return ""
    const params = new URLSearchParams({
      leadid: "TEST-001",
      leadtype: "Free Listing / Paid",
      name: "Rahul Sharma",
      mobile: "9876543210",
      email: "rahul.sharma@example.com",
      category: "Modular Kitchens",
      city: "Mumbai",
      area: "Andheri West",
      company: "Sharma Interiors",
      ...(portalIdentifier.trim() ? { parentid: portalIdentifier.trim() } : {}),
    })
    const queryStr = params.toString().replace(/\+/g, "%20")
    const sep = webhookUrl.includes("?") ? "&" : "?"
    return `${webhookUrl}${sep}${queryStr}`
  }, [provider, webhookUrl, portalIdentifier])

  const activationEmailDraft = useMemo(() => {
    const activeUrl =
      webhookUrl + (isConfigured ? "" : "/<SAVE_TO_GENERATE_WEBHOOK_TOKEN>")
    const idTrimmed = portalIdentifier.trim()

    if (provider === "justdial") {
      return `Subject: Enable Real-Time Justdial Lead Push (API / Webhook Integration)

Hello Justdial Account Manager / Support Team,

Please configure real-time CRM lead forwarding for our Justdial business account${
        idTrimmed ? ` (Parent ID: ${idTrimmed})` : ""
      } using the webhook endpoint below:

Webhook URL (No custom HTTP headers required):
${activeUrl}

Supported Request Method: HTTP GET (query parameters) or HTTP POST (JSON / form-urlencoded)

Standard Parameters Expected:
leadid, leadtype, prefix, name, mobile, email, date, time, category, city, area, brancharea, pincode, company, parentid, dncmobile, dncphone

Please confirm once live lead push is enabled and trigger a sample test lead so we can verify receipt in our CRM Event Ledger.

Regards,
Sales Operations Team`
    }

    if (provider === "99acres") {
      return `Subject: Request to Configure CRM Webhook Lead Push for 99acres Account

Hello 99acres Account Manager / Technical Support,

Please enable real-time CRM lead webhook delivery for our 99acres account${
        idTrimmed ? ` (Account Username: ${idTrimmed})` : ""
      } to the following endpoint:

Webhook URL (No custom HTTP headers required):
${activeUrl}

HTTP Method: POST (Content-Type: application/json or application/x-www-form-urlencoded)

Fields Supported:
query_id, name, buyer_name, mobile, phone, email, city, locality, project_name, property_name, property_id, property_type, bhk, budget, response_type, verified_phone, verified_email, date, time

Kindly confirm activation and share a test response so we can confirm CRM ingestion.

Regards,
Sales Operations Team`
    }

    if (provider === "housing") {
      return `Subject: Enable Real-Time Housing.com CRM Lead Webhook Integration

Hello Housing.com Account Manager / Partner Support Team,

We would like to configure real-time webhook push for buyer and tenant leads from our Housing.com account${
        idTrimmed ? ` (Profile / Developer ID: ${idTrimmed})` : ""
      }. Please point our CRM webhook feed to:

Webhook URL (No custom HTTP headers required):
${activeUrl}

HTTP Method: POST (Content-Type: application/json or application/x-www-form-urlencoded)

Fields Supported:
lead_id, enquiry_id, name, lead_name, mobile, phone, email, project_name, listing_title, project_id, listing_id, city, locality, micro_market, bhk, configuration, property_type, budget, min_price, max_price, source_medium, created_at

Please confirm once enabled and dispatch a test lead for verification.

Regards,
Sales Operations Team`
    }

    return ""
  }, [provider, webhookUrl, isConfigured, portalIdentifier])

  const handleCopy = (value, kind) => {
    if (!value) return
    navigator.clipboard.writeText(value)
    if (kind === "url") {
      setCopiedUrl(true)
      setTimeout(() => setCopiedUrl(false), 2500)
      toast.success(`${meta.shortName} ready-to-use Webhook URL copied`)
    } else if (kind === "get_test") {
      setCopiedGetTestUrl(true)
      setTimeout(() => setCopiedGetTestUrl(false), 2500)
      toast.success("Justdial browser GET test URL copied — paste into any browser tab")
    } else if (kind === "email") {
      setCopiedEmailDraft(true)
      setTimeout(() => setCopiedEmailDraft(false), 2500)
      toast.success(`${meta.shortName} Account Manager activation email draft copied`)
    } else {
      setCopiedSecret(true)
      setTimeout(() => setCopiedSecret(false), 2500)
      toast.success(`${meta.shortName} Webhook Token copied`)
    }
  }

  const handleSave = async (e) => {
    if (e && e.preventDefault) e.preventDefault()
    try {
      setSaving(true)
      const payload = {
        enabled,
        [meta.idFieldKey]: portalIdentifier.trim(),
        leadSource: leadSource.trim() || meta.shortName,
        defaultStatus,
        workspaceId: workspaceId || null,
        assignedStaffId,
        defaultTeamId: defaultTeamId || null,
        autoDeduplication,
        duplicateHandling: autoDeduplication ? duplicateHandling : "allow",
        dedupWindowHours: Number(dedupWindowHours) || 24,
      }
      if (apiKey.trim()) {
        payload.apiKey = apiKey.trim()
      }
      if (webhookSecretOverride.trim()) {
        payload.webhookSecret = webhookSecretOverride.trim()
      }

      const res = await apiClient.saveDirectoryIntegrationConfig(provider, payload)
      if (res && res.success) {
        toast.success(res.message || `${meta.shortName} configuration saved`)
        if (res.rawWebhookSecret) {
          setNewlyGeneratedSecret(res.rawWebhookSecret)
        }
        setApiKey("")
        setWebhookSecretOverride("")
        if (onRefresh) await onRefresh()
      } else {
        toast.error(res?.error || `Failed to save ${meta.shortName} configuration`)
      }
    } catch (err) {
      toast.error(err.message || `Failed to save ${meta.shortName} configuration`)
    } finally {
      setSaving(false)
    }
  }

  const handleRotateSecret = async () => {
    try {
      setRotating(true)
      const res = await apiClient.rotateDirectoryIntegrationSecret(provider)
      if (res && res.success) {
        toast.success(res.message || `${meta.shortName} webhook token regenerated`)
        if (res.rawWebhookSecret) {
          setNewlyGeneratedSecret(res.rawWebhookSecret)
        }
        setShowRotateModal(false)
        if (onRefresh) await onRefresh()
      } else {
        toast.error(res?.error || "Failed to regenerate webhook token")
      }
    } catch (err) {
      toast.error(err.message || "Failed to regenerate webhook token")
    } finally {
      setRotating(false)
    }
  }

  const handleSendTestLead = async () => {
    try {
      setTesting(true)
      const res = await apiClient.sendDirectoryIntegrationTest(provider, {
        createRealLead: createRealTestLead,
      })
      if (res && res.success) {
        setLastTestResult(res)
        toast.success(
          res.message || `${meta.shortName} sample lead verified and recorded in Event Ledger`
        )
        if (onRefresh) await onRefresh()
      } else {
        toast.error(res?.error || `${meta.shortName} webhook verification failed`)
      }
    } catch (err) {
      toast.error(err.message || `${meta.shortName} test lead failed`)
    } finally {
      setTesting(false)
    }
  }

  const sampleExampleSnippet = useMemo(() => {
    if (provider === "justdial") {
      return `# 1. Browser GET Test URL (Paste in browser tab or configure in Justdial panel)\ncurl "${jdBrowserTestUrl || webhookUrl}"\n\n# 2. HTTP POST JSON Alternative\ncurl -X POST "${webhookUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(statusData?.samplePayload || {}, null, 2)}'`
    }
    return `# URL-tokenized POST (no custom headers required by ${meta.shortName})\ncurl -X POST "${webhookUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(statusData?.samplePayload || {}, null, 2)}'`
  }, [provider, webhookUrl, jdBrowserTestUrl, statusData?.samplePayload, meta.shortName])

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
      {/* Left 2 Columns: Configuration Form */}
      <div className="lg:col-span-2 space-y-6">
        <form onSubmit={handleSave} className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          {/* Card Header */}
          <div className={`p-6 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${meta.headerTint}`}>
            <div className="flex items-center gap-4">
              <div className={`w-12 h-12 rounded-xl flex items-center justify-center font-bold text-base shadow-sm shrink-0 ${meta.badgeBg}`}>
                {meta.code}
              </div>
              <div>
                <div className="flex items-center flex-wrap gap-2">
                  <h2 className="text-base font-bold text-slate-900">{meta.title}</h2>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                      isConnected
                        ? "bg-emerald-100 text-emerald-800"
                        : isConfigured
                        ? "bg-amber-100 text-amber-800"
                        : "bg-slate-200 text-slate-700"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isConnected
                          ? "bg-emerald-500 animate-pulse"
                          : isConfigured
                          ? "bg-amber-500"
                          : "bg-slate-400"
                      }`}
                    />
                    {isConnected ? "Connected" : isConfigured ? "Disabled" : "Disconnected"}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1">{meta.subtitle}</p>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  <span>
                    Last lead received:{" "}
                    <strong className="text-slate-700">
                      {lastEventTs ? new Date(lastEventTs).toLocaleString() : "Never"}
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Enable / Disable Toggle */}
            <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
              <span className="text-xs font-semibold text-slate-600">
                {enabled ? "Enabled" : "Disabled"}
              </span>
              <label className="relative inline-flex items-center cursor-pointer" title={`Toggle ${meta.shortName} integration`}>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600" />
              </label>
            </div>
          </div>

          <div className="p-6 space-y-6">
            {loading && !statusData && (
              <div className="py-4 text-xs text-slate-500 flex items-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
                <span>Loading {meta.shortName} configuration...</span>
              </div>
            )}

            {/* One-Time Generated Token Banner */}
            {newlyGeneratedSecret && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-amber-900 font-bold text-xs sm:text-sm">
                    <Key className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>New {meta.shortName} Webhook Token Active — Ready in Webhook URL</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNewlyGeneratedSecret(null)}
                    className="text-amber-700 hover:text-amber-900 text-xs font-semibold cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="text-xs text-amber-800">
                  Your Ready-to-Use Webhook URL above now embeds this new token automatically, or you can copy the raw token below for manual header/query setups.
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={newlyGeneratedSecret}
                    className="flex-1 bg-white border border-amber-300 rounded-lg px-3 py-2 text-xs font-mono font-bold text-slate-800 select-all"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy(newlyGeneratedSecret, "secret")}
                    className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSecret ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Ready-to-Use Tokenized Webhook URL */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                  <Globe className={`w-3.5 h-3.5 ${meta.accentText}`} />
                  Ready-to-Use Webhook URL
                </label>
                <span className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full font-semibold">
                  {meta.httpSupportLabel} &bull; No Custom Headers Needed
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                <input
                  type="text"
                  readOnly
                  value={webhookUrl}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-700 select-all min-w-0"
                />
                <button
                  type="button"
                  onClick={() => handleCopy(webhookUrl, "url")}
                  className="px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer shrink-0"
                >
                  {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUrl ? "Copied" : "Copy URL"}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                {isConfigured
                  ? `Your tenant ID and webhook security token are embedded directly in this URL so ${meta.shortName} can push leads immediately without custom HTTP headers.`
                  : `Click "Save Configuration" below to generate your Ready-to-Use URL with an embedded security token.`}
              </p>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600">
                <strong className="text-slate-800">UTM Attribution Support:</strong> Optional query or body keys{" "}
                <code className="font-mono text-slate-800">utm_source</code>,{" "}
                <code className="font-mono text-slate-800">utm_medium</code>,{" "}
                <code className="font-mono text-slate-800">utm_campaign</code>,{" "}
                <code className="font-mono text-slate-800">utm_content</code>,{" "}
                <code className="font-mono text-slate-800">utm_term</code>, and{" "}
                <code className="font-mono text-slate-800">utm_id</code> override default portal UTMs cleanly; otherwise category/project/property and city/locality map automatically.
              </div>

              {/* Justdial Browser GET Test URL Button */}
              {provider === "justdial" && (
                <div className="pt-2 flex items-center justify-between gap-3 flex-wrap bg-orange-50/70 border border-orange-200/80 rounded-xl p-3">
                  <div className="text-[11px] text-orange-900">
                    <strong className="font-semibold">Justdial Browser GET Test:</strong> Paste a sample{" "}
                    <code className="bg-white/80 px-1 py-0.5 rounded border border-orange-200 font-mono">
                      ?leadid=TEST-001&amp;name=Rahul%20Sharma&amp;mobile=9876543210
                    </code>{" "}
                    query URL directly in any browser tab to verify live delivery.
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(jdBrowserTestUrl, "get_test")}
                    disabled={!isConfigured}
                    title={isConfigured ? "Copy sample GET URL for browser test" : "Save configuration first to embed token"}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {copiedGetTestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedGetTestUrl ? "Copied GET Test URL" : "Copy Browser GET Test URL"}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Webhook Token Status + Regenerate Token */}
            <div className="space-y-2 pt-4 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                  <Key className={`w-3.5 h-3.5 ${meta.accentText}`} />
                  Embedded Webhook Security Token
                </label>
                {cfg.apiKeyLastRotatedAt && (
                  <span className="text-[11px] text-slate-400">
                    Last rotated: {new Date(cfg.apiKeyLastRotatedAt).toLocaleDateString()}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                <div className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-700 flex items-center justify-between min-w-0">
                  <span className="truncate">
                    {cfg.webhookSecretMasked || "Auto-generated on first Save or Regenerate"}
                  </span>
                  <span className="text-[10px] font-semibold text-slate-500 bg-slate-200/70 px-2 py-0.5 rounded ml-2 shrink-0">
                    AES-256 Vault
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRotateModal(true)}
                  className="px-3.5 py-2.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Regenerate Token</span>
                </button>
              </div>
            </div>

            {/* Portal-Specific Credentials */}
            <div className="pt-4 border-t border-slate-100 space-y-4">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-slate-500" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  {meta.shortName} Account Credentials (Encrypted at Rest)
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {meta.idFieldLabel}
                  </label>
                  <input
                    type="text"
                    value={portalIdentifier}
                    onChange={(e) => setPortalIdentifier(e.target.value)}
                    placeholder={meta.idFieldPlaceholder}
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  />
                  <p className="text-[11px] text-slate-400 mt-1">{meta.idFieldHint}</p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {meta.apiKeyLabel}
                  </label>
                  <div className="relative">
                    <input
                      type={showApiKey ? "text" : "password"}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={
                        cfg.hasProviderApiKey
                          ? `${cfg.providerApiKeyMasked || "••••••••"} (saved — leave blank to keep)`
                          : `Enter ${meta.shortName} key`
                      }
                      className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 pr-9 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey(!showApiKey)}
                      className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      aria-label={showApiKey ? "Hide API Key" : "Show API Key"}
                    >
                      {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Custom Webhook Token Override (Optional)
                  </label>
                  <input
                    type="password"
                    value={webhookSecretOverride}
                    onChange={(e) => setWebhookSecretOverride(e.target.value)}
                    placeholder="Leave blank to keep auto-generated URL token"
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  />
                </div>
              </div>
            </div>

            {/* Lead Attribution, Stage & Routing */}
            <div className="pt-4 border-t border-slate-100 space-y-4">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-slate-500" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Source Attribution, Workspace &amp; Assignment
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Lead Source Label
                  </label>
                  <input
                    type="text"
                    value={leadSource}
                    onChange={(e) => setLeadSource(e.target.value)}
                    placeholder={meta.shortName}
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Lead Stage
                  </label>
                  <select
                    value={defaultStatus}
                    onChange={(e) => setDefaultStatus(e.target.value)}
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  >
                    {LEAD_STAGES.map((stage) => (
                      <option key={stage} value={stage}>
                        {stage}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Workspace
                  </label>
                  <select
                    value={workspaceId}
                    onChange={(e) => setWorkspaceId(e.target.value)}
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  >
                    <option value="">Organization-Wide (Default / Unscoped)</option>
                    {effectiveWorkspaces.map((ws) => (
                      <option key={ws.id || ws._id} value={ws.id || ws._id}>
                        {ws.name}
                        {ws.isDefault ? " (Default)" : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Assignee (Staff)
                  </label>
                  <select
                    value={assignedStaffId}
                    onChange={(e) => setAssignedStaffId(e.target.value)}
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  >
                    <option value="unassigned">Unassigned (Use Assignment Rules)</option>
                    {effectiveStaff.map((member) => (
                      <option key={member.id || member._id} value={member.id || member._id}>
                        {member.name} ({member.role})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Team (Optional)
                  </label>
                  <select
                    value={defaultTeamId}
                    onChange={(e) => setDefaultTeamId(e.target.value)}
                    className={`w-full bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 ${meta.accentRing}`}
                  >
                    <option value="">None (Use Tenant Assignment Rules)</option>
                    {effectiveTeams.map((team) => (
                      <option key={team.id || team._id} value={team.id || team._id}>
                        {team.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Auto-Deduplication Settings */}
            <div className="pt-4 border-t border-slate-100 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    Auto-Deduplication
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Suppress or merge repeat inquiries using external lead ID, normalized phone, and email within your tenant scope.
                  </p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={autoDeduplication}
                    onChange={(e) => setAutoDeduplication(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600" />
                </label>
              </div>

              {autoDeduplication && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      When Duplicate Contact Matches
                    </label>
                    <select
                      value={duplicateHandling}
                      onChange={(e) => setDuplicateHandling(e.target.value)}
                      className="w-full bg-white border border-slate-200 rounded-lg py-2 px-2.5 text-xs text-slate-800 focus:outline-none"
                    >
                      <option value="reject">Suppress Duplicate (Return HTTP 200 &amp; Log Event)</option>
                      <option value="update">Merge Inquiry Note into Existing Lead</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Phone / Email Deduplication Window
                    </label>
                    <select
                      value={dedupWindowHours}
                      onChange={(e) => setDedupWindowHours(Number(e.target.value))}
                      className="w-full bg-white border border-slate-200 rounded-lg py-2 px-2.5 text-xs text-slate-800 focus:outline-none"
                    >
                      <option value={24}>24 Hours</option>
                      <option value={48}>48 Hours</option>
                      <option value={72}>72 Hours</option>
                      <option value={168}>7 Days (168 Hours)</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Test Verification Result Banner */}
            {lastTestResult && (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1.5">
                <div className="flex items-center gap-2 font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>{lastTestResult.message || `${meta.shortName} Webhook Verified`}</span>
                </div>
                {lastTestResult.leadPreview && (
                  <div className="text-[11px] text-emerald-800 grid grid-cols-2 gap-x-4 gap-y-1 pt-1">
                    <span>Name: <strong>{lastTestResult.leadPreview.name}</strong></span>
                    <span>Phone: <strong>{lastTestResult.leadPreview.phone}</strong></span>
                    <span>Source: <strong>{lastTestResult.leadPreview.source}</strong></span>
                    <span>Assigned: <strong>{lastTestResult.leadPreview.assignedTo}</strong></span>
                  </div>
                )}
              </div>
            )}

            {/* Action Buttons */}
            <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createRealTestLead}
                  onChange={(e) => setCreateRealTestLead(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                <span>Also create real sample lead in CRM Leads table during test</span>
              </label>

              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleSendTestLead}
                  disabled={testing}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold shadow-sm transition-all disabled:opacity-50 cursor-pointer"
                >
                  {testing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>{testing ? "Verifying..." : "Send Test Lead / Verify Webhook"}</span>
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-white text-xs font-semibold shadow-sm transition-all disabled:opacity-50 cursor-pointer ${meta.accentBtn}`}
                >
                  {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  <span>{saving ? "Saving..." : "Save Configuration"}</span>
                </button>
              </div>
            </div>
          </div>
        </form>

        {/* Collapsible Account Manager Activation Email Card (Justdial, 99acres, Housing.com) */}
        {meta.hasActivationEmail && (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-5 flex items-center justify-between gap-3 flex-wrap bg-slate-50/70 border-b border-slate-200/70">
              <button
                type="button"
                onClick={() => setActivationExpanded((prev) => !prev)}
                className="flex items-center gap-2.5 text-left cursor-pointer group"
              >
                <div className={`w-8 h-8 rounded-lg flex items-center justify-center border ${meta.pillBg}`}>
                  <Mail className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <span>Account Manager Activation Email</span>
                    {activationExpanded ? (
                      <ChevronUp className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Pre-filled request email with your live Webhook URL &amp; required {meta.shortName} payload parameters.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleCopy(activationEmailDraft, "email")}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold text-white shadow-xs transition-all cursor-pointer ${meta.accentBtn}`}
              >
                {copiedEmailDraft ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedEmailDraft ? "Copied Draft" : "Copy Email Draft"}</span>
              </button>
            </div>

            {activationExpanded && (
              <div className="p-5 space-y-3">
                <pre className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-[11px] font-mono text-slate-700 whitespace-pre-wrap leading-relaxed select-all">
                  {activationEmailDraft}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* Normalized Fields & Webhook Example Guide */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Info className={`w-4 h-4 ${meta.accentText}`} />
              <span>Supported {meta.shortName} Payload Fields &amp; Example Request</span>
            </h3>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${meta.pillBg}`}>
              Auto-Normalized
            </span>
          </div>
          <p className="text-xs text-slate-600">
            Recognized fields: <code className="bg-slate-100 px-1.5 py-0.5 rounded font-mono text-[11px]">{meta.fieldsSummary}</code>
          </p>
          <pre className="p-3.5 bg-slate-900 text-emerald-400 rounded-xl text-[11px] font-mono overflow-x-auto select-all">
            {sampleExampleSnippet}
          </pre>
        </div>
      </div>

      {/* Right Column: Metrics Sidebar */}
      <div className="space-y-6">
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Code2 className={`w-4 h-4 ${meta.accentText}`} />
              <h3 className="text-sm font-bold text-slate-900">{meta.shortName} Metrics</h3>
            </div>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${meta.pillBg}`}>
              Portal Feed
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
              <div className="text-[11px] font-medium text-slate-500 uppercase">Received</div>
              <div className="text-2xl font-bold text-slate-900 mt-1">{stats.totalReceived || 0}</div>
            </div>
            <div className="p-3.5 bg-emerald-50/50 rounded-xl border border-emerald-100">
              <div className="text-[11px] font-medium text-emerald-700 uppercase">Captured</div>
              <div className="text-2xl font-bold text-emerald-700 mt-1">{stats.totalSuccess || 0}</div>
            </div>
            <div className="p-3.5 bg-amber-50/50 rounded-xl border border-amber-100">
              <div className="text-[11px] font-medium text-amber-800 uppercase">Duplicates</div>
              <div className="text-2xl font-bold text-amber-700 mt-1">{stats.totalDuplicates || 0}</div>
            </div>
            <div className="p-3.5 bg-rose-50/50 rounded-xl border border-rose-100">
              <div className="text-[11px] font-medium text-rose-700 uppercase">Errors</div>
              <div className="text-2xl font-bold text-rose-700 mt-1">{stats.totalErrors || 0}</div>
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-xl text-xs space-y-2">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Lead Source:</span>
              <span className="font-semibold text-slate-800 truncate">{leadSource || meta.shortName}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Deduplication:</span>
              <span className="font-semibold text-emerald-700">
                {autoDeduplication ? "Enabled" : "Disabled"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Last Event:</span>
              <span className="font-semibold text-slate-700">
                {stats.lastEventAt || stats.lastReceivedAt
                  ? new Date(stats.lastEventAt || stats.lastReceivedAt).toLocaleString()
                  : "Never"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Last Captured:</span>
              <span className="font-semibold text-slate-700">
                {stats.lastSyncAt || stats.lastSuccessAt
                  ? new Date(stats.lastSyncAt || stats.lastSuccessAt).toLocaleString()
                  : "Never"}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSendTestLead}
            disabled={testing}
            className={`w-full py-2.5 px-4 rounded-xl text-white text-xs font-bold shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer ${meta.accentBtn}`}
          >
            <Send className={`w-3.5 h-3.5 ${testing ? "animate-spin" : ""}`} />
            <span>{testing ? "Sending Sample Lead..." : `Verify ${meta.shortName} Webhook`}</span>
          </button>
        </div>
      </div>

      {/* Confirm Rotate Webhook Token Modal */}
      {showRotateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Regenerate {meta.shortName} Webhook Token?
                </h3>
                <p className="text-xs text-slate-500">Security credential rotation</p>
              </div>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Regenerating your {meta.shortName} webhook token will <strong>immediately invalidate</strong> the previous tokenized Webhook URL. Any portal feed using the old URL will receive HTTP 401 until updated.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowRotateModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRotateSecret}
                disabled={rotating}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-sm transition-all cursor-pointer flex items-center gap-1.5"
              >
                {rotating && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Yes, Regenerate Token</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
