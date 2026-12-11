"use client"

import React, { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { toast } from "react-hot-toast"
import { apiClient, API_BASE_URL } from "@/lib/api"
import { ScrollableTabs } from "@/components/ui/scrollable-tabs"
import DirectoryIntegrationPanel from "@/components/integrations/directory-integration-panel"
import {
  Globe,
  Key,
  Copy,
  Check,
  RefreshCw,
  AlertTriangle,
  Shield,
  ShieldCheck,
  ShieldAlert,
  Users,
  FileText,
  Mail,
  Phone,
  Layers,
  Sparkles,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Clock,
  Send,
  Code2,
  Lock,
  Eye,
  EyeOff,
  Sliders,
  Database,
  ArrowRight,
  Info,
  X,
  Share2,
  Briefcase,
  Play,
  RotateCw,
  Activity,
  LayoutGrid,
  ArrowUpRight,
  Plus,
  Trash2,
  Terminal,
  PlayCircle,
  Edit3,
  QrCode,
  MessageSquare,
  Smartphone,
} from "lucide-react"

const DEFAULT_BLOCKED_DOMAINS = [
  "mailinator.com",
  "tempmail.com",
  "guerrillamail.com",
  "10minutemail.com",
  "throwawaymail.com",
  "yopmail.com",
]

const DIRECTORY_PROVIDERS = [
  {
    id: "justdial",
    label: "Justdial",
    code: "JD",
    subtitle: "Business Directory Webhook",
    description: "Real-time buyer inquiries, service categories, keywords, and branch areas from Justdial.",
    badgeClass: "bg-orange-500 text-white",
    tabActiveClass: "border-orange-600 text-orange-600 bg-orange-50/40 rounded-t-lg",
    btnClass: "bg-orange-50 hover:bg-orange-100 text-orange-800",
  },
  {
    id: "99acres",
    label: "99acres",
    code: "99",
    subtitle: "Real Estate Portal Webhook",
    description: "Property buyer inquiries with project name, locality, budget, BHK, and property type.",
    badgeClass: "bg-sky-600 text-white",
    tabActiveClass: "border-sky-600 text-sky-600 bg-sky-50/40 rounded-t-lg",
    btnClass: "bg-sky-50 hover:bg-sky-100 text-sky-800",
  },
  {
    id: "housing",
    label: "Housing.com",
    code: "HS",
    subtitle: "Property Portal Webhook",
    description: "Buyer & tenant inquiries, listing IDs, BHK configuration, micro-market locality, and budget from Housing.com.",
    badgeClass: "bg-violet-600 text-white",
    tabActiveClass: "border-violet-600 text-violet-600 bg-violet-50/40 rounded-t-lg",
    btnClass: "bg-violet-50 hover:bg-violet-100 text-violet-800",
  },
  {
    id: "yellowpages",
    label: "Yellow Pages",
    code: "YP",
    subtitle: "Listing Inquiry Webhook",
    description: "Directory listing inquiries, business category requests, and location leads from Yellow Pages.",
    badgeClass: "bg-amber-500 text-white",
    tabActiveClass: "border-amber-600 text-amber-700 bg-amber-50/40 rounded-t-lg",
    btnClass: "bg-amber-50 hover:bg-amber-100 text-amber-800",
  },
]

const getEventSourceBadgeClass = (evt) => {
  const src = String(evt?.source || evt?.integrationType || "").toLowerCase()
  if (src.includes("justdial")) return "bg-orange-50 text-orange-800 border-orange-200"
  if (src.includes("99acres")) return "bg-sky-50 text-sky-800 border-sky-200"
  if (src.includes("housing")) return "bg-violet-50 text-violet-800 border-violet-200"
  if (src.includes("yellow")) return "bg-amber-50 text-amber-800 border-amber-200"
  if (src.includes("indiamart")) return "bg-emerald-50 text-emerald-800 border-emerald-200"
  if (src.includes("google")) return "bg-teal-50 text-teal-800 border-teal-200"
  if (src.includes("facebook") || src.includes("meta") || src.includes("instagram")) {
    return "bg-blue-50 text-blue-800 border-blue-200"
  }
  return "bg-slate-100 text-slate-800 border-slate-200"
}

const getEventStatusBadgeClass = (status) => {
  if (status === "completed" || status === "processed" || status === "success" || status === "succeeded") {
    return "bg-emerald-100 text-emerald-800"
  }
  if (status === "duplicate" || status === "rejected") {
    return "bg-amber-100 text-amber-800"
  }
  if (status === "failed") {
    return "bg-rose-100 text-rose-800"
  }
  if (status === "test") {
    return "bg-sky-100 text-sky-800"
  }
  if (status === "replayed") {
    return "bg-purple-100 text-purple-800"
  }
  return "bg-blue-100 text-blue-800"
}

export default function LeadFeedsClient() {
  // Active Integration Navigation Tab (Phase 26: Integration Studio Overview is default)
  const [activeTab, setActiveTab] = useState("overview") // "overview" | "website" | "indiamart" | "meta" | "google" | "generic" | "events"

  // Loading & Action states for Website
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [rotating, setRotating] = useState(false)

  // Configuration state for Website
  const [enabled, setEnabled] = useState(true)
  const [apiKeyMasked, setApiKeyMasked] = useState("")
  const [apiKeyLastRotatedAt, setApiKeyLastRotatedAt] = useState(null)
  const [webhookUrl, setWebhookUrl] = useState("")
  const [staffList, setStaffList] = useState([])
  const [assignedStaffId, setAssignedStaffId] = useState("unassigned")
  const [assignedStaffName, setAssignedStaffName] = useState("Unassigned")
  const [acceptedFormsText, setAcceptedFormsText] = useState("")
  const [blockedDomainsText, setBlockedDomainsText] = useState("")
  const [duplicateHandling, setDuplicateHandling] = useState("reject")
  const [stats, setStats] = useState({
    totalReceived: 0,
    totalSuccess: 0,
    totalErrors: 0,
    lastReceivedAt: null,
    lastSuccessAt: null,
    lastErrorAt: null,
    lastErrorMessage: "",
  })

  // Email verification settings for Website
  const [requireVerifiedEmail, setRequireVerifiedEmail] = useState(false)
  const [holdUntilConfirmed, setHoldUntilConfirmed] = useState(false)
  const [strictVerification, setStrictVerification] = useState(false)
  const [allowPhoneOnly, setAllowPhoneOnly] = useState(true)

  // Website UI modals & accordion state
  const [websiteCardOpen, setWebsiteCardOpen] = useState(true)
  const [codeSampleOpen, setCodeSampleOpen] = useState(false)
  const [showRotateModal, setShowRotateModal] = useState(false)
  const [newlyGeneratedKey, setNewlyGeneratedKey] = useState(null)
  const [showTestResultModal, setShowTestResultModal] = useState(false)
  const [testResult, setTestResult] = useState(null)
  const [copiedKey, setCopiedKey] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState(false)
  const [copiedMetaUrl, setCopiedMetaUrl] = useState(false)
  const [copiedMetaVerifyToken, setCopiedMetaVerifyToken] = useState(false)
  const [activeDocTab, setActiveDocTab] = useState("wordpress")

  // Phase 22: Website Snippet, Allowed Origins & Attribution State
  const [siteKey, setSiteKey] = useState("")
  const [snippetUrl, setSnippetUrl] = useState("")
  const [allowedOrigins, setAllowedOrigins] = useState([])
  const [newOrigin, setNewOrigin] = useState("")
  const [originError, setOriginError] = useState("")
  const [copiedSiteKey, setCopiedSiteKey] = useState(false)
  const [copiedSnippet, setCopiedSnippet] = useState(false)
  const [rotatingSiteKey, setRotatingSiteKey] = useState(false)
  const [showRotateSiteKeyModal, setShowRotateSiteKeyModal] = useState(false)

  // ========================================================
  // Multi-Platform Website Integrations Studio State
  // ========================================================
  const [websiteIntegrations, setWebsiteIntegrations] = useState([])
  const [loadingIntegrations, setLoadingIntegrations] = useState(false)
  const [selectedIntegration, setSelectedIntegration] = useState(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showSnippetsModal, setShowSnippetsModal] = useState(false)
  const [showMappingModal, setShowMappingModal] = useState(false)
  const [showTestModal, setShowTestModal] = useState(false)
  const [saveAsRealLead, setSaveAsRealLead] = useState(false)
  const [integrationSnippets, setIntegrationSnippets] = useState(null)
  const [loadingSnippets, setLoadingSnippets] = useState(false)
  const [testingIntegration, setTestingIntegration] = useState(false)
  const [integrationTestResult, setIntegrationTestResult] = useState(null)
  const [selectedPlatformFilter, setSelectedPlatformFilter] = useState("all")
  const [activeSnippetTab, setActiveSnippetTab] = useState("wordpress")
  const [copiedSnippetCode, setCopiedSnippetCode] = useState(false)

  // Creation form state
  const [createForm, setCreateForm] = useState({
    name: "",
    type: "wordpress",
    websiteDomain: "",
    allowedOrigins: "",
    defaultStatus: "New",
    leadSource: "",
    assignedStaffId: "unassigned",
  })
  const [creatingIntegration, setCreatingIntegration] = useState(false)
  const [createdIntegrationCredentials, setCreatedIntegrationCredentials] = useState(null)

  // Field mapping state
  const [editingMappings, setEditingMappings] = useState([])
  const [savingMappings, setSavingMappings] = useState(false)
  const [tenantCustomFields, setTenantCustomFields] = useState([])
  const [loadingCustomFields, setLoadingCustomFields] = useState(false)
  const [mappingConflictError, setMappingConflictError] = useState("")

  // Custom test payload state
  const [testPayloadText, setTestPayloadText] = useState("")

  // ==========================================
  // IndiaMART Integration State (Phase 13)
  // ==========================================
  const [indiamartData, setIndiamartData] = useState({
    configured: false,
    status: "disconnected",
    reconnectNeeded: false,
    integration: null,
  })
  const [loadingIndiaMart, setLoadingIndiaMart] = useState(false)
  const [syncingIndiaMart, setSyncingIndiaMart] = useState(false)
  const [showIndiaMartModal, setShowIndiaMartModal] = useState(false)
  const [connectingIndiaMart, setConnectingIndiaMart] = useState(false)
  const [indiaMartForm, setIndiaMartForm] = useState({
    crmKey: "",
    mobileNumber: "",
    name: "IndiaMART Lead Manager",
    assignedStaffId: "unassigned",
  })

  // ==========================================
  // Meta Lead Ads Integration State (Phase 12)
  // ==========================================
  const [metaData, setMetaData] = useState({
    configured: false,
    status: "disconnected",
    subscribed: false,
    reconnectNeeded: false,
    reconnectReason: "",
    webhookUrl: "",
    verifyToken: "",
    pageAccessTokenMasked: "",
    hasAppSecret: false,
    integration: null,
  })
  const [loadingMeta, setLoadingMeta] = useState(false)
  const [reconcilingMeta, setReconcilingMeta] = useState(false)
  const [refreshingMetaForms, setRefreshingMetaForms] = useState(false)
  const [showMetaModal, setShowMetaModal] = useState(false)
  const [connectingMeta, setConnectingMeta] = useState(false)
  const [metaForm, setMetaForm] = useState({
    pageId: "",
    pageName: "",
    pageAccessToken: "",
    appSecret: "",
    duplicateHandling: "update",
    assignedStaffId: "unassigned",
  })
  const [backfillDays, setBackfillDays] = useState(7)

  // ==========================================
  // Google Lead Forms Integration State (Phase 23)
  // ==========================================
  const [googleData, setGoogleData] = useState({
    configured: false,
    status: "disconnected",
    integration: null,
    googleSource: {},
    webhookUrl: "",
    googleKeyMasked: "",
    googleKeyLastRotatedAt: null,
    stats: {},
  })
  const [loadingGoogle, setLoadingGoogle] = useState(false)
  const [savingGoogle, setSavingGoogle] = useState(false)
  const [testingGoogle, setTestingGoogle] = useState(false)
  const [rotatingGoogleKey, setRotatingGoogleKey] = useState(false)
  const [showGoogleModal, setShowGoogleModal] = useState(false)
  const [showRotateGoogleModal, setShowRotateGoogleModal] = useState(false)
  const [newlyGeneratedGoogleKey, setNewlyGeneratedGoogleKey] = useState(null)
  const [copiedGoogleKey, setCopiedGoogleKey] = useState(false)
  const [copiedGoogleUrl, setCopiedGoogleUrl] = useState(false)
  const [googleForm, setGoogleForm] = useState({
    name: "Google Ads Lead Form",
    assignedStaffId: "unassigned",
    duplicateHandling: "update",
  })

  // ==========================================
  // Generic Connector State (Phase 24: Zapier, Make, n8n)
  // ==========================================
  const [genericData, setGenericData] = useState({
    configured: false,
    status: "active",
    integration: null,
    webhookUrl: "",
    apiKeyMasked: "",
    apiKeyLastRotatedAt: null,
    duplicateHandling: "update",
    assignedStaffId: "unassigned",
    assignedStaffName: "Unassigned",
    stats: {},
  })
  const [loadingGeneric, setLoadingGeneric] = useState(false)
  const [savingGeneric, setSavingGeneric] = useState(false)
  const [testingGeneric, setTestingGeneric] = useState(false)
  const [rotatingGenericKey, setRotatingGenericKey] = useState(false)
  const [showGenericModal, setShowGenericModal] = useState(false)
  const [showRotateGenericModal, setShowRotateGenericModal] = useState(false)
  const [newlyGeneratedGenericKey, setNewlyGeneratedGenericKey] = useState(null)
  const [copiedGenericKey, setCopiedGenericKey] = useState(false)
  const [copiedGenericUrl, setCopiedGenericUrl] = useState(false)
  const [activeGenericRecipeTab, setActiveGenericRecipeTab] = useState("zapier")
  const [genericForm, setGenericForm] = useState({
    assignedStaffId: "unassigned",
    duplicateHandling: "update",
    status: "active",
  })

  // ==========================================
  // Directory Lead Feeds State (Justdial, 99acres, Housing.com, Yellow Pages)
  // ==========================================
  const [directoryData, setDirectoryData] = useState({
    justdial: null,
    "99acres": null,
    housing: null,
    yellowpages: null,
  })
  const [loadingDirectory, setLoadingDirectory] = useState({})
  const [testingDirectory, setTestingDirectory] = useState({})
  const [workspacesList, setWorkspacesList] = useState([])
  const [teamsList, setTeamsList] = useState([])

  // ==========================================
  // Integration Events Ledger State (Phase 11 / Phase 26)
  // ==========================================
  const [events, setEvents] = useState([])
  const [loadingEvents, setLoadingEvents] = useState(false)
  const [replayingEventId, setReplayingEventId] = useState(null)
  const [eventSourceFilter, setEventSourceFilter] = useState("all")
  const [selectedEvent, setSelectedEvent] = useState(null)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [copiedEventPayload, setCopiedEventPayload] = useState(false)

  // ==========================================
  // Official WhatsApp Cloud API State (Multi-Tenant + Click-to-WhatsApp Ads)
  // ==========================================
  const [whatsAppCloudData, setWhatsAppCloudData] = useState({
    configured: false,
    active: false,
    status: "inactive",
    displayPhoneNumber: "",
    phoneNumberIdMasked: "",
    wabaId: "",
    hasAccessToken: false,
    accessTokenMasked: "",
    hasAppSecret: false,
    appSecretMasked: "",
    hasGlobalAppSecret: false,
    verifyToken: "",
    webhookUrl: "",
    tenantWebhookUrl: "",
    stats: {},
  })
  const [loadingWhatsAppCloud, setLoadingWhatsAppCloud] = useState(false)
  const [savingWhatsAppCloud, setSavingWhatsAppCloud] = useState(false)
  const [disconnectingWhatsAppCloud, setDisconnectingWhatsAppCloud] = useState(false)
  const [showWaCloudToken, setShowWaCloudToken] = useState(false)
  const [showWaCloudSecret, setShowWaCloudSecret] = useState(false)
  const [copiedWaCloudUrl, setCopiedWaCloudUrl] = useState(false)
  const [copiedWaTenantUrl, setCopiedWaTenantUrl] = useState(false)
  const [copiedWaVerifyToken, setCopiedWaVerifyToken] = useState(false)
  const [whatsAppCloudForm, setWhatsAppCloudForm] = useState({
    phoneNumberId: "",
    wabaId: "",
    displayPhoneNumber: "",
    accessToken: "",
    appSecret: "",
    verifyToken: "",
    status: "active",
  })

  // ==========================================
  // WhatsApp QR Sync State (Free Multi-Tenant Baileys Sync)
  // ==========================================
  const [whatsAppQrData, setWhatsAppQrData] = useState({
    status: "disconnected",
    qrDataUrl: "",
    phoneNumber: "",
    pushName: "",
    connectedAt: null,
    lastError: null,
  })
  const [loadingWhatsAppQr, setLoadingWhatsAppQr] = useState(false)
  const [connectingWhatsAppQr, setConnectingWhatsAppQr] = useState(false)
  const [disconnectingWhatsAppQr, setDisconnectingWhatsAppQr] = useState(false)
  const [showWhatsAppQrModal, setShowWhatsAppQrModal] = useState(false)
  const whatsAppQrPollTimerRef = React.useRef(null)
  const isWhatsAppQrModalOpenRef = React.useRef(false)

  // Load Website settings on mount
  const loadSettings = useCallback(async () => {
    try {
      setLoading(true)
      const res = await apiClient.getLeadFeedSettings()
      if (res.success && res.data) {
        const { config, staff, webhookUrl: url, rawApiKey } = res.data
        const ws = config.websiteSource || {}

        setEnabled(Boolean(ws.enabled))
        setApiKeyMasked(ws.apiKeyMasked || "")
        setApiKeyLastRotatedAt(ws.apiKeyLastRotatedAt)
        setWebhookUrl(url || "")
        setSnippetUrl(res.data.snippetUrl || (url ? url.replace(/\/leads\/website$/, "/snippet.js") : ""))
        setSiteKey(ws.siteKey || "")
        setAllowedOrigins(Array.isArray(ws.allowedOrigins) ? ws.allowedOrigins : [])
        setStaffList(staff || [])
        setAssignedStaffId(ws.assignedStaffId || "unassigned")
        setAssignedStaffName(ws.assignedStaffName || "Unassigned")
        setAcceptedFormsText((ws.acceptedForms || []).join("\n"))
        setBlockedDomainsText((ws.blockedDomains || []).join("\n"))
        setDuplicateHandling(ws.duplicateHandling || "reject")
        setStats(ws.stats || {})

        const ev = ws.emailVerification || {}
        setRequireVerifiedEmail(Boolean(ev.requireVerifiedEmail))
        setHoldUntilConfirmed(Boolean(ev.holdUntilConfirmed))
        setStrictVerification(Boolean(ev.strictVerification))
        setAllowPhoneOnly(ev.allowPhoneOnly !== undefined ? Boolean(ev.allowPhoneOnly) : true)

        if (rawApiKey) {
          setNewlyGeneratedKey(rawApiKey)
        }
      }
    } catch (err) {
      console.error("Failed to load Lead Feeds config:", err)
      toast.error(err.message || "Failed to load lead feed configuration")
    } finally {
      setLoading(false)
    }
  }, [])

  // Load Website Integrations
  const fetchWebsiteIntegrations = useCallback(async () => {
    try {
      setLoadingIntegrations(true)
      const res = await apiClient.getIntegrations()
      if (res && res.success) {
        const all = res.data || []
        const websiteTypes = ["website", "wordpress", "html", "php", "react", "nextjs", "webhook", "generic"]
        const filtered = all.filter((i) => websiteTypes.includes(i.type))
        setWebsiteIntegrations(filtered)
      }
    } catch (err) {
      console.error("Failed to load website integrations:", err)
    } finally {
      setLoadingIntegrations(false)
    }
  }, [])

  // Create new integration
  const handleCreateIntegration = async (e) => {
    e.preventDefault()
    if (!createForm.name.trim()) {
      toast.error("Please enter a name for the integration")
      return
    }

    try {
      setCreatingIntegration(true)
      const origins = createForm.allowedOrigins
        ? createForm.allowedOrigins.split(/[\n,]+/).map((o) => o.trim()).filter(Boolean)
        : []

      const payload = {
        name: createForm.name.trim(),
        type: createForm.type,
        assignedStaffId: createForm.assignedStaffId,
        settings: {
          websiteDomain: createForm.websiteDomain.trim(),
          allowedOrigins: origins,
          defaultStatus: createForm.defaultStatus,
          leadSource: createForm.leadSource.trim() || undefined,
          duplicateHandling: "reject",
        },
      }

      const res = await apiClient.createIntegration(payload)
      if (res && res.success) {
        toast.success("Website integration created successfully!")
        setCreatedIntegrationCredentials({
          rawApiKey: res.rawApiKey,
          siteKey: res.siteKey || res.data?.siteKey,
          name: res.data?.name,
          type: res.data?.type,
        })
        fetchWebsiteIntegrations()
      } else {
        toast.error(res?.error || "Failed to create integration")
      }
    } catch (err) {
      toast.error(err.message || "Failed to create integration")
    } finally {
      setCreatingIntegration(false)
    }
  }

  // Open Code Snippets modal
  const handleOpenSnippets = async (integration) => {
    setSelectedIntegration(integration)
    setShowSnippetsModal(true)
    setActiveSnippetTab("universal")
    try {
      setLoadingSnippets(true)
      const res = await apiClient.getIntegrationSnippets(integration.id || integration._id)
      if (res && res.success && res.data) {
        setIntegrationSnippets(res.data.snippets)
      }
    } catch (err) {
      toast.error("Failed to load integration code snippets")
    } finally {
      setLoadingSnippets(false)
    }
  }

  // Open Field Mapping modal
  const handleOpenMapping = async (integration) => {
    setSelectedIntegration(integration)
    setMappingConflictError("")
    setShowMappingModal(true)

    // Load existing mappings or fallback to standard defaults
    const currentMappings =
      Array.isArray(integration.fieldMapping) && integration.fieldMapping.length > 0
        ? JSON.parse(JSON.stringify(integration.fieldMapping))
        : [
            { sourceField: "name", targetField: "name", transform: "trim", defaultValue: "", required: false },
            { sourceField: "email", targetField: "email", transform: "lowercase", defaultValue: "", required: false },
            { sourceField: "phone", targetField: "phone", transform: "phone_e164", defaultValue: "", required: false },
            { sourceField: "message", targetField: "message", transform: "trim", defaultValue: "", required: false },
          ]
    setEditingMappings(currentMappings)

    // Fetch tenant's configured custom fields
    try {
      setLoadingCustomFields(true)
      const res = await apiClient.getCustomFields({ status: "active" })
      if (res && res.success) {
        setTenantCustomFields(res.data || [])
      }
    } catch (err) {
      console.error("Failed to load tenant custom fields for mapping:", err)
    } finally {
      setLoadingCustomFields(false)
    }
  }

  // Save Field Mappings with conflict validation
  const handleSaveMapping = async () => {
    if (!selectedIntegration) return
    setMappingConflictError("")

    // 1. Filter out empty rows
    const validMappings = editingMappings.filter((m) => m.sourceField?.trim() && m.targetField?.trim())

    if (validMappings.length === 0) {
      setMappingConflictError("Please configure at least one valid source -> target field mapping")
      return
    }

    // 2. Validate conflict: duplicate target fields
    const seenTargets = new Set()
    for (const map of validMappings) {
      const cleanTarget = map.targetField.trim()
      if (seenTargets.has(cleanTarget)) {
        const errMsg = `Mapping conflict: Multiple source fields are mapped to the same CRM field '${cleanTarget}'. Each CRM field should only be mapped once.`
        setMappingConflictError(errMsg)
        toast.error(`Conflict: duplicate mapping to '${cleanTarget}'`)
        return
      }
      seenTargets.add(cleanTarget)
    }

    // 3. Validate conflict: duplicate source fields
    const seenSources = new Set()
    for (const map of validMappings) {
      const cleanSource = map.sourceField.trim()
      if (seenSources.has(cleanSource)) {
        const errMsg = `Mapping conflict: Source form field '${cleanSource}' is mapped multiple times.`
        setMappingConflictError(errMsg)
        toast.error(`Conflict: duplicate source '${cleanSource}'`)
        return
      }
      seenSources.add(cleanSource)
    }

    try {
      setSavingMappings(true)
      const payloadMappings = validMappings.map((m) => ({
        sourceField: m.sourceField.trim(),
        targetField: m.targetField.trim(),
        transform: m.transform || "none",
        defaultValue: m.defaultValue?.trim() || "",
        required: Boolean(m.required),
      }))

      const res = await apiClient.updateIntegration(selectedIntegration.id || selectedIntegration._id, {
        fieldMapping: payloadMappings,
      })

      if (res && res.success) {
        toast.success("Field mapping updated successfully!")
        setShowMappingModal(false)
        fetchWebsiteIntegrations()
      } else {
        setMappingConflictError(res?.error || "Failed to update field mappings")
        toast.error(res?.error || "Failed to update field mappings")
      }
    } catch (err) {
      setMappingConflictError(err.message || "Failed to update field mappings")
      toast.error(err.message || "Failed to update field mappings")
    } finally {
      setSavingMappings(false)
    }
  }

  // Open Test Modal
  const handleOpenTest = (integration) => {
    setSelectedIntegration(integration)
    setIntegrationTestResult(null)
    setSaveAsRealLead(false)
    setTestPayloadText(
      JSON.stringify(
        {
          name: "Test Lead (" + integration.name + ")",
          email: "test.lead@example.com",
          phone: "+919876543210",
          message: "Testing website lead ingestion pipeline",
          source: integration.settings?.leadSource || "Website Test",
        },
        null,
        2
      )
    )
    setShowTestModal(true)
  }

  // Run Test
  const handleRunTest = async () => {
    if (!selectedIntegration) return
    try {
      setTestingIntegration(true)
      let parsed = {}
      try {
        parsed = JSON.parse(testPayloadText)
      } catch (e) {
        toast.error("Invalid JSON payload: " + e.message)
        return
      }

      const res = await apiClient.testIntegration(
        selectedIntegration.id || selectedIntegration._id,
        parsed,
        { createRealLead: saveAsRealLead }
      )
      if (res && res.success) {
        setIntegrationTestResult(res.data || res)
        if (saveAsRealLead || res.createdRealLead) {
          toast.success("Real lead created successfully in CRM! Visible on /leads")
        } else {
          toast.success("Test lead simulation executed successfully!")
        }
      } else {
        toast.error(res?.error || "Test simulation failed")
      }
    } catch (err) {
      toast.error(err.message || "Test lead failed")
    } finally {
      setTestingIntegration(false)
    }
  }

  // Toggle active/inactive
  const handleToggleIntegrationStatus = async (integration) => {
    const newStatus = integration.status === "active" ? "inactive" : "active"
    try {
      const res = await apiClient.updateIntegration(integration.id || integration._id, {
        status: newStatus,
      })
      if (res && res.success) {
        toast.success(`Integration marked as ${newStatus}`)
        fetchWebsiteIntegrations()
      }
    } catch (err) {
      toast.error("Failed to update status")
    }
  }

  // Rotate Key
  const handleRotateIntegrationKey = async (integration) => {
    if (!confirm(`Are you sure you want to rotate the API key for "${integration.name}"? The existing key will be immediately invalidated.`)) {
      return
    }
    try {
      const res = await apiClient.rotateIntegrationApiKey(integration.id || integration._id)
      if (res && res.success) {
        toast.success("API key rotated successfully!")
        setNewlyGeneratedKey(res.data?.rawApiKey)
        setShowRotateModal(true)
        fetchWebsiteIntegrations()
      }
    } catch (err) {
      toast.error("Failed to rotate key")
    }
  }

  // Delete Integration
  const handleDeleteIntegration = async (integration) => {
    if (!confirm(`Are you sure you want to delete "${integration.name}"? Incoming submissions from this website will be rejected.`)) {
      return
    }
    try {
      const res = await apiClient.deleteIntegration(integration.id || integration._id)
      if (res && res.success) {
        toast.success("Integration deleted successfully")
        fetchWebsiteIntegrations()
      }
    } catch (err) {
      toast.error("Failed to delete integration")
    }
  }

  // Load IndiaMART Status
  const loadIndiaMartStatus = useCallback(async () => {
    try {
      setLoadingIndiaMart(true)
      const res = await apiClient.getIndiaMartStatus()
      if (res && res.success) {
        setIndiamartData({
          configured: Boolean(res.configured),
          status: res.status || (res.configured ? "active" : "disconnected"),
          reconnectNeeded: Boolean(res.reconnectNeeded),
          integration: res.integration || null,
        })
      }
    } catch (err) {
      console.error("Failed to load IndiaMART status:", err)
    } finally {
      setLoadingIndiaMart(false)
    }
  }, [])

  // Load Meta Status
  const loadMetaStatus = useCallback(async () => {
    try {
      setLoadingMeta(true)
      const res = await apiClient.getMetaStatus()
      if (res && res.success) {
        const integ = res.integration || null
        const settings = integ?.settings || {}
        setMetaData({
          configured: Boolean(res.configured),
          status: res.status || integ?.status || (res.configured ? "active" : "disconnected"),
          subscribed: Boolean(res.subscribed ?? settings.subscribed),
          reconnectNeeded: Boolean(res.reconnectNeeded ?? settings.reconnectNeeded),
          reconnectReason: res.reconnectReason || settings.reconnectReason || settings.lastSubscriptionError || "",
          webhookUrl: res.webhookUrl || `${API_BASE_URL}/integrations/webhooks/meta`,
          verifyToken: res.verifyToken || "leadflow_meta_verify_token_2026",
          pageAccessTokenMasked: res.pageAccessTokenMasked || "",
          hasAppSecret: Boolean(res.hasAppSecret),
          integration: integ,
        })
      }
    } catch (err) {
      console.error("Failed to load Meta status:", err)
    } finally {
      setLoadingMeta(false)
    }
  }, [])

  // Load Events Ledger
  const loadEvents = useCallback(async () => {
    try {
      setLoadingEvents(true)
      const query = { limit: 25 }
      if (eventSourceFilter !== "all") query.source = eventSourceFilter
      const res = await apiClient.getIntegrationEvents(query)
      if (res && res.success) {
        setEvents(res.data || [])
      }
    } catch (err) {
      console.error("Failed to load integration events:", err)
    } finally {
      setLoadingEvents(false)
    }
  }, [eventSourceFilter])

  // Load Google Ads Status (Phase 23)
  const loadGoogleStatus = useCallback(async () => {
    try {
      setLoadingGoogle(true)
      const res = await apiClient.getGoogleAdsStatus()
      if (res && res.success) {
        setGoogleData({
          configured: Boolean(res.configured),
          status: res.status || (res.configured ? "active" : "disconnected"),
          integration: res.integration || null,
          googleSource: res.googleSource || {},
          webhookUrl: res.webhookUrl || "",
          googleKeyMasked: res.googleKeyMasked || "",
          googleKeyLastRotatedAt: res.googleKeyLastRotatedAt || null,
          stats: res.stats || {},
        })
        if (res.staff && res.staff.length > 0 && staffList.length === 0) {
          setStaffList(res.staff)
        }
        if (res.googleSource) {
          setGoogleForm((prev) => ({
            ...prev,
            assignedStaffId: res.googleSource.assignedStaffId || "unassigned",
            duplicateHandling: res.googleSource.duplicateHandling || "update",
          }))
        }
      }
    } catch (err) {
      console.error("Failed to load Google Ads status:", err)
    } finally {
      setLoadingGoogle(false)
    }
  }, [staffList.length])

  // Load Generic Connector Status (Phase 24)
  const loadGenericStatus = useCallback(async () => {
    try {
      setLoadingGeneric(true)
      const res = await apiClient.getGenericConnectorStatus()
      if (res && res.success) {
        const intg = res.integration || {}
        setGenericData({
          configured: Boolean(res.configured),
          status: intg.status || "active",
          integration: intg,
          webhookUrl: res.webhookUrl || "",
          apiKeyMasked: intg.apiKeyMasked || "",
          apiKeyLastRotatedAt: intg.apiKeyLastRotatedAt || null,
          duplicateHandling: intg.duplicateHandling || "update",
          assignedStaffId: intg.assignedStaffId || "unassigned",
          assignedStaffName: intg.assignedStaffName || "Unassigned",
          stats: intg.stats || {},
        })
        if (res.rawKeyOnce) {
          setNewlyGeneratedGenericKey(res.rawKeyOnce)
        }
        setGenericForm({
          assignedStaffId: intg.assignedStaffId || "unassigned",
          duplicateHandling: intg.duplicateHandling || "update",
          status: intg.status || "active",
        })
      }
    } catch (err) {
      console.error("Failed to load Generic Connector status:", err)
    } finally {
      setLoadingGeneric(false)
    }
  }, [])

  // Load Directory Provider Status (Justdial, 99acres, Housing.com, Yellow Pages)
  const loadDirectoryStatus = useCallback(async (provider) => {
    try {
      setLoadingDirectory((prev) => ({ ...prev, [provider]: true }))
      const res = await apiClient.getDirectoryIntegrationStatus(provider)
      if (res && res.success) {
        setDirectoryData((prev) => ({ ...prev, [provider]: res }))
        if (Array.isArray(res.staff) && res.staff.length > 0) {
          setStaffList((prev) => (prev.length > 0 ? prev : res.staff))
        }
        if (Array.isArray(res.workspaces)) {
          setWorkspacesList(res.workspaces)
        }
        if (Array.isArray(res.teams)) {
          setTeamsList(res.teams)
        }
      }
    } catch (err) {
      console.error(`Failed to load ${provider} status:`, err)
    } finally {
      setLoadingDirectory((prev) => ({ ...prev, [provider]: false }))
    }
  }, [])

  const handleQuickTestDirectory = async (provider) => {
    try {
      setTestingDirectory((prev) => ({ ...prev, [provider]: true }))
      const res = await apiClient.sendDirectoryIntegrationTest(provider, { createRealLead: false })
      if (res && res.success) {
        toast.success(res.message || "Sample test lead verified and logged in Event Ledger")
        await Promise.allSettled([loadDirectoryStatus(provider), loadEvents()])
      } else {
        toast.error(res?.error || "Test verification failed")
      }
    } catch (err) {
      toast.error(err.message || "Test verification failed")
    } finally {
      setTestingDirectory((prev) => ({ ...prev, [provider]: false }))
    }
  }

  // Phase 11 & Phase 26: Handle Replay Integration Event
  const handleReplayEvent = async (id) => {
    try {
      setReplayingEventId(id)
      const res = await apiClient.replayIntegrationEvent(id)
      if (res && res.success) {
        toast.success(res.message || "Event replayed successfully!")
        loadEvents()
      } else {
        toast.error(res?.error || "Failed to replay event")
      }
    } catch (err) {
      toast.error(err.message || "Failed to replay event")
    } finally {
      setReplayingEventId(null)
    }
  }

  // ==========================================
  // Official WhatsApp Cloud API Helpers
  // ==========================================
  const loadWhatsAppCloudStatus = useCallback(async () => {
    try {
      setLoadingWhatsAppCloud(true)
      const res = await apiClient.getWhatsAppCloudStatus()
      if (res && res.success && res.data) {
        setWhatsAppCloudData(res.data)
        setWhatsAppCloudForm((prev) => ({
          ...prev,
          wabaId: res.data.wabaId || "",
          displayPhoneNumber: res.data.displayPhoneNumber || "",
          verifyToken: res.data.verifyToken || "",
          status: res.data.status || "active",
          accessToken: "",
          appSecret: "",
        }))
      }
    } catch (err) {
      console.warn("Failed to load WhatsApp Cloud API status:", err)
    } finally {
      setLoadingWhatsAppCloud(false)
    }
  }, [])

  const handleSaveWhatsAppCloud = async (e) => {
    e.preventDefault()
    if (!whatsAppCloudForm.phoneNumberId.trim()) {
      toast.error("Phone Number ID is required")
      return
    }
    try {
      setSavingWhatsAppCloud(true)
      const payload = {
        phoneNumberId: whatsAppCloudForm.phoneNumberId.trim(),
        wabaId: whatsAppCloudForm.wabaId.trim(),
        displayPhoneNumber: whatsAppCloudForm.displayPhoneNumber.trim(),
        status: whatsAppCloudForm.status,
      }
      if (whatsAppCloudForm.accessToken.trim()) {
        payload.accessToken = whatsAppCloudForm.accessToken.trim()
      }
      if (whatsAppCloudForm.appSecret.trim()) {
        payload.appSecret = whatsAppCloudForm.appSecret.trim()
      }
      if (whatsAppCloudForm.verifyToken.trim()) {
        payload.verifyToken = whatsAppCloudForm.verifyToken.trim()
      }

      const res = await apiClient.connectWhatsAppCloud(payload)
      if (res && res.success && res.data) {
        setWhatsAppCloudData(res.data)
        setWhatsAppCloudForm((prev) => ({
          ...prev,
          phoneNumberId: "",
          accessToken: "",
          appSecret: "",
          wabaId: res.data.wabaId || "",
          displayPhoneNumber: res.data.displayPhoneNumber || "",
          verifyToken: res.data.verifyToken || "",
          status: res.data.status || "active",
        }))
        toast.success("WhatsApp Cloud API configuration saved!")
      } else {
        toast.error(res?.error || "Failed to save WhatsApp Cloud API configuration")
      }
    } catch (err) {
      toast.error(err.message || "Failed to save WhatsApp Cloud API configuration")
    } finally {
      setSavingWhatsAppCloud(false)
    }
  }

  const handleDisconnectWhatsAppCloud = async () => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        "Unlink Official WhatsApp Cloud API for this organization? Incoming Cloud API webhooks will stop routing until reconnected."
      )
    ) {
      return
    }
    try {
      setDisconnectingWhatsAppCloud(true)
      const res = await apiClient.disconnectWhatsAppCloud()
      if (res && res.success) {
        toast.success("WhatsApp Cloud API unlinked")
        await loadWhatsAppCloudStatus()
      } else {
        toast.error(res?.error || "Failed to disconnect WhatsApp Cloud API")
      }
    } catch (err) {
      toast.error(err.message || "Failed to disconnect WhatsApp Cloud API")
    } finally {
      setDisconnectingWhatsAppCloud(false)
    }
  }

  // ==========================================
  // WhatsApp QR Sync Helpers
  // ==========================================
  const loadWhatsAppQrStatus = useCallback(async () => {
    try {
      setLoadingWhatsAppQr(true)
      const res = await apiClient.getWhatsAppQrStatus()
      if (res && res.success && res.data) {
        setWhatsAppQrData(res.data)
        if (res.data.status === "connected") {
          if (whatsAppQrPollTimerRef.current) {
            clearTimeout(whatsAppQrPollTimerRef.current)
            whatsAppQrPollTimerRef.current = null
          }
        }
      }
    } catch (err) {
      console.warn("Failed to load WhatsApp QR status:", err)
    } finally {
      setLoadingWhatsAppQr(false)
    }
  }, [])

  const stopWhatsAppQrPolling = useCallback(() => {
    if (whatsAppQrPollTimerRef.current) {
      clearTimeout(whatsAppQrPollTimerRef.current)
      whatsAppQrPollTimerRef.current = null
    }
  }, [])

  const closeWhatsAppQrModal = useCallback(() => {
    isWhatsAppQrModalOpenRef.current = false
    stopWhatsAppQrPolling()
    setShowWhatsAppQrModal(false)
  }, [stopWhatsAppQrPolling])

  const startWhatsAppQrPolling = useCallback(() => {
    stopWhatsAppQrPolling()
    let connectingWaitCount = 0
    let consecutiveErrors = 0
    const MAX_CONNECTING_WAITS = 24 // ~60s max waiting for initial unpaired QR

    const scheduleNextCheck = () => {
      if (!isWhatsAppQrModalOpenRef.current) {
        stopWhatsAppQrPolling()
        return
      }
      whatsAppQrPollTimerRef.current = setTimeout(async () => {
        if (!isWhatsAppQrModalOpenRef.current) {
          stopWhatsAppQrPolling()
          return
        }
        try {
          const res = await apiClient.getWhatsAppQrStatus()
          if (!isWhatsAppQrModalOpenRef.current) {
            stopWhatsAppQrPolling()
            return
          }
          if (res && res.success && res.data) {
            consecutiveErrors = 0
            setWhatsAppQrData(res.data)

            if (res.data.status === "connected") {
              stopWhatsAppQrPolling()
              toast.success(`WhatsApp connected successfully (${res.data.phoneNumber || "Paired"})!`)
              return
            }

            if (res.data.status === "failed" || (res.data.status === "disconnected" && res.data.lastError)) {
              stopWhatsAppQrPolling()
              return
            }

            const isAwaitingUnpairedQr =
              res.data.status === "connecting" && !res.data.qrDataUrl && !res.data.phoneNumber
            if (isAwaitingUnpairedQr) {
              connectingWaitCount += 1
              if (connectingWaitCount >= MAX_CONNECTING_WAITS) {
                stopWhatsAppQrPolling()
                setWhatsAppQrData((prev) => ({
                  ...prev,
                  status: "failed",
                  qrDataUrl: "",
                  lastError:
                    prev.lastError ||
                    "Timed out waiting for WhatsApp QR code. Click Regenerate QR to clear session state and try again.",
                }))
                return
              }
            } else {
              connectingWaitCount = 0
            }
          } else if (res && res.success === false) {
            consecutiveErrors += 1
            if (consecutiveErrors >= 3) {
              stopWhatsAppQrPolling()
              setWhatsAppQrData((prev) => ({
                ...prev,
                status: "failed",
                qrDataUrl: "",
                lastError: res.error || "Unable to fetch WhatsApp QR status. Click Regenerate QR to try again.",
              }))
              return
            }
          }
        } catch (err) {
          consecutiveErrors += 1
          if (consecutiveErrors >= 3) {
            stopWhatsAppQrPolling()
            setWhatsAppQrData((prev) => ({
              ...prev,
              status: "failed",
              qrDataUrl: "",
              lastError: err?.message || "Lost connection while checking WhatsApp QR status. Click Regenerate QR to retry.",
            }))
            return
          }
        }
        if (isWhatsAppQrModalOpenRef.current) {
          scheduleNextCheck()
        }
      }, 2500)
    }

    scheduleNextCheck()
  }, [stopWhatsAppQrPolling])

  useEffect(() => {
    isWhatsAppQrModalOpenRef.current = showWhatsAppQrModal
  }, [showWhatsAppQrModal])

  useEffect(() => {
    return () => {
      isWhatsAppQrModalOpenRef.current = false
      if (whatsAppQrPollTimerRef.current) {
        clearTimeout(whatsAppQrPollTimerRef.current)
        whatsAppQrPollTimerRef.current = null
      }
    }
  }, [])

  const handleConnectWhatsAppQr = async (forceNewArg = false) => {
    const forceNew = forceNewArg === true
    stopWhatsAppQrPolling()
    isWhatsAppQrModalOpenRef.current = true
    setShowWhatsAppQrModal(true)
    setConnectingWhatsAppQr(true)
    setWhatsAppQrData((prev) => ({
      ...prev,
      status: "connecting",
      qrDataUrl: "",
      lastError: null,
    }))

    try {
      const res = await apiClient.connectWhatsAppQr(undefined, { forceNew })
      if (res && res.success) {
        if (res.data) {
          setWhatsAppQrData(res.data)
          if (res.data.status === "failed" || (res.data.status === "disconnected" && res.data.lastError)) {
            return
          }
          if (res.data.status === "connected") {
            return
          }
        }
        if (isWhatsAppQrModalOpenRef.current) {
          startWhatsAppQrPolling()
        }
      } else {
        const errMsg = res?.error || "Failed to initialize WhatsApp QR session"
        setWhatsAppQrData((prev) => ({
          ...prev,
          status: "failed",
          qrDataUrl: "",
          lastError: errMsg,
        }))
        toast.error(errMsg)
      }
    } catch (err) {
      console.error("Failed to connect WhatsApp QR:", err)
      const errMsg = err?.message || "Failed to initialize WhatsApp QR session"
      setWhatsAppQrData((prev) => ({
        ...prev,
        status: "failed",
        qrDataUrl: "",
        lastError: errMsg,
      }))
      toast.error(errMsg)
    } finally {
      setConnectingWhatsAppQr(false)
    }
  }

  const handleDisconnectWhatsAppQr = async () => {
    if (typeof window !== "undefined" && !window.confirm("Are you sure you want to disconnect WhatsApp? Synced messages will remain in CRM, but phone sync will stop.")) {
      return
    }
    try {
      setDisconnectingWhatsAppQr(true)
      stopWhatsAppQrPolling()
      const res = await apiClient.disconnectWhatsAppQr()
      if (res && res.success) {
        setWhatsAppQrData({
          status: "disconnected",
          qrDataUrl: "",
          phoneNumber: "",
          pushName: "",
          connectedAt: null,
          lastError: null,
        })
        setShowWhatsAppQrModal(false)
        toast.success("WhatsApp disconnected successfully")
      } else {
        toast.error(res?.error || "Failed to disconnect WhatsApp")
      }
    } catch (err) {
      console.error("Failed to disconnect WhatsApp:", err)
      toast.error(err.message || "Failed to disconnect WhatsApp")
    } finally {
      setDisconnectingWhatsAppQr(false)
    }
  }

  // Phase 26/27: Load all statuses for Integration Studio Overview (optimized, no redundant requests)
  const loadAllStatuses = useCallback(async (showToast = false) => {
    try {
      setRefreshingAll(true)
      await Promise.allSettled([
        loadSettings(),
        fetchWebsiteIntegrations(),
        loadIndiaMartStatus(),
        loadMetaStatus(),
        loadGoogleStatus(),
        loadGenericStatus(),
        loadDirectoryStatus("justdial"),
        loadDirectoryStatus("99acres"),
        loadDirectoryStatus("housing"),
        loadDirectoryStatus("yellowpages"),
        loadWhatsAppCloudStatus(),
        loadWhatsAppQrStatus(),
        loadEvents(),
      ])
      if (showToast) {
        toast.success("Integration feeds refreshed!")
      }
    } catch (err) {
      console.error("Failed to refresh Integration Studio:", err)
      if (showToast) {
        toast.error("Failed to refresh feeds")
      }
    } finally {
      setRefreshingAll(false)
    }
  }, [loadSettings, fetchWebsiteIntegrations, loadIndiaMartStatus, loadMetaStatus, loadGoogleStatus, loadGenericStatus, loadDirectoryStatus, loadWhatsAppCloudStatus, loadWhatsAppQrStatus, loadEvents])

  useEffect(() => {
    if (activeTab === "overview") {
      loadAllStatuses(false)
    } else if (activeTab === "website") {
      loadSettings()
      fetchWebsiteIntegrations()
    } else if (activeTab === "indiamart") {
      loadIndiaMartStatus()
    } else if (activeTab === "meta") {
      loadMetaStatus()
    } else if (activeTab === "whatsapp-cloud") {
      loadWhatsAppCloudStatus()
    } else if (activeTab === "google") {
      loadGoogleStatus()
    } else if (activeTab === "generic") {
      loadGenericStatus()
    } else if (["justdial", "99acres", "housing", "yellowpages"].includes(activeTab)) {
      loadDirectoryStatus(activeTab)
    } else if (activeTab === "events") {
      loadEvents()
    }
  }, [activeTab, loadAllStatuses, loadSettings, fetchWebsiteIntegrations, loadIndiaMartStatus, loadMetaStatus, loadWhatsAppCloudStatus, loadGoogleStatus, loadGenericStatus, loadDirectoryStatus, loadEvents])

  // Save Website changes
  const handleSaveWebsite = async () => {
    try {
      setSaving(true)

      const acceptedForms = acceptedFormsText
        .split("\n")
        .map((f) => f.trim())
        .filter(Boolean)

      const blockedDomains = blockedDomainsText
        .split("\n")
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean)

      const payload = {
        enabled,
        assignedStaffId,
        acceptedForms,
        blockedDomains,
        allowedOrigins,
        duplicateHandling,
        emailVerification: {
          requireVerifiedEmail,
          holdUntilConfirmed,
          strictVerification,
          allowPhoneOnly,
        },
      }

      const res = await apiClient.updateLeadFeedSettings(payload)
      if (res.success) {
        toast.success("Website Lead Feed configuration saved successfully!")
        if (res.data?.websiteSource) {
          setAssignedStaffName(res.data.websiteSource.assignedStaffName)
          if (Array.isArray(res.data.websiteSource.allowedOrigins)) {
            setAllowedOrigins(res.data.websiteSource.allowedOrigins)
          }
        }
      } else {
        toast.error(res.error || "Failed to save configuration")
      }
    } catch (err) {
      toast.error(err.message || "An error occurred while saving")
    } finally {
      setSaving(false)
    }
  }

  // Add Allowed Origin (Phase 22)
  const handleAddOrigin = () => {
    if (!newOrigin) return
    const trimmed = newOrigin.trim().toLowerCase()
    if (!/^https?:\/\/(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(trimmed)) {
      setOriginError("Origin must include http:// or https:// and a valid hostname (e.g. https://example.com or https://*.example.com)")
      return
    }
    const parts = trimmed.replace(/^https?:\/\//, "").split("/")
    if (parts.length > 1 && parts[1]) {
      setOriginError("Origin must not include path, parameters or hash")
      return
    }
    if (allowedOrigins.includes(trimmed)) {
      setOriginError("This origin is already in your allowed list")
      return
    }
    setAllowedOrigins([...allowedOrigins, trimmed])
    setNewOrigin("")
    setOriginError("")
  }

  // Remove Allowed Origin (Phase 22)
  const handleRemoveOrigin = (indexToRemove) => {
    setAllowedOrigins(allowedOrigins.filter((_, idx) => idx !== indexToRemove))
  }

  // Rotate Key
  const handleRotateKey = async () => {
    try {
      setRotating(true)
      const res = await apiClient.rotateLeadFeedApiKey()
      if (res.success && res.data) {
        setNewlyGeneratedKey(res.data.rawApiKey)
        setApiKeyMasked(res.data.apiKeyMasked)
        setApiKeyLastRotatedAt(res.data.apiKeyLastRotatedAt)
        toast.success("API key successfully rotated! Previous key invalidated.")
      } else {
        toast.error(res.error || "Failed to rotate API key")
      }
    } catch (err) {
      toast.error(err.message || "Key rotation failed")
    } finally {
      setRotating(false)
    }
  }

  // Rotate Public Site Key (Phase 22)
  const handleRotateSiteKey = async () => {
    try {
      setRotatingSiteKey(true)
      const res = await apiClient.rotateLeadFeedSiteKey()
      if (res && res.success && res.data) {
        setSiteKey(res.data.siteKey)
        setShowRotateSiteKeyModal(false)
        toast.success("Website Public Site Key rotated successfully!")
      } else {
        toast.error(res?.error || "Failed to rotate site key")
      }
    } catch (err) {
      toast.error(err.message || "Failed to rotate site key")
    } finally {
      setRotatingSiteKey(false)
    }
  }

  // Send diagnostic or real test lead
  const handleSendTestLead = async (createReal = false) => {
    try {
      setTesting(true)
      const res = await apiClient.sendLeadFeedTest({ createRealLead: createReal })
      if (res.success) {
        setTestResult({ ...res.data, createdRealLead: createReal })
        setShowTestResultModal(true)
        if (createReal) {
          toast.success("Real lead created successfully in your CRM!")
        } else {
          toast.success("Test lead processed! Integration pipeline is healthy.")
        }
        loadSettings()
      } else {
        toast.error(res.error || "Test submission failed")
      }
    } catch (err) {
      toast.error(err.message || "Failed to execute test submission")
    } finally {
      setTesting(false)
    }
  }

  // IndiaMART: Connect Form Submit
  const handleConnectIndiaMartSubmit = async (e) => {
    e.preventDefault()
    if (!indiaMartForm.crmKey || indiaMartForm.crmKey.trim().length < 8) {
      toast.error("Valid IndiaMART glusr_crm_key is required (min 8 characters)")
      return
    }

    try {
      setConnectingIndiaMart(true)
      const res = await apiClient.connectIndiaMartIntegration({
        crmKey: indiaMartForm.crmKey.trim(),
        mobileNumber: indiaMartForm.mobileNumber.trim(),
        name: indiaMartForm.name.trim() || "IndiaMART Lead Manager",
        assignedStaffId: indiaMartForm.assignedStaffId,
      })

      if (res && res.success) {
        toast.success("IndiaMART integration connected successfully!")
        setShowIndiaMartModal(false)
        setIndiaMartForm({ crmKey: "", mobileNumber: "", name: "IndiaMART Lead Manager", assignedStaffId: "unassigned" })
        loadIndiaMartStatus()
      } else {
        toast.error(res?.error || "Failed to connect IndiaMART")
      }
    } catch (err) {
      toast.error(err.message || "Failed to connect IndiaMART")
    } finally {
      setConnectingIndiaMart(false)
    }
  }

  // IndiaMART: Trigger On-Demand Sync
  const handleTriggerIndiaMartSync = async () => {
    if (!indiamartData.integration?._id && !indiamartData.integration?.id) {
      toast.error("IndiaMART is not configured yet. Click 'Connect IndiaMART' first.")
      return
    }
    const integrationId = indiamartData.integration._id || indiamartData.integration.id

    try {
      setSyncingIndiaMart(true)
      const res = await apiClient.triggerIndiaMartSync(integrationId, { lookbackHours: 24 })
      if (res && res.success) {
        toast.success("IndiaMART lead sync initiated! Checking new buyer inquiries...")
        setTimeout(() => {
          loadIndiaMartStatus()
        }, 3000)
      } else {
        toast.error(res?.error || "Failed to initiate IndiaMART sync")
      }
    } catch (err) {
      toast.error(err.message || "Sync request failed")
    } finally {
      setSyncingIndiaMart(false)
    }
  }

  // Meta: Open Connect/Update Modal pre-filling safe non-secret configuration
  const openMetaModal = () => {
    const existingSettings = metaData.integration?.settings || {}
    setMetaForm({
      pageId: existingSettings.pageId || "",
      pageName: existingSettings.pageName || "",
      pageAccessToken: "",
      appSecret: "",
      duplicateHandling: existingSettings.duplicateHandling || "update",
      assignedStaffId: metaData.integration?.assignedStaffId || "unassigned",
    })
    setShowMetaModal(true)
  }

  // Meta: Refresh actual Lead Forms from Graph API
  const handleRefreshMetaForms = async () => {
    const integrationId = metaData.integration?._id || metaData.integration?.id
    if (!integrationId) return
    try {
      setRefreshingMetaForms(true)
      const res = await apiClient.getMetaForms(integrationId)
      if (res && res.success) {
        toast.success(`Synced ${res.count || 0} Meta lead form(s) from Page`)
        loadMetaStatus()
      } else {
        toast.error(res?.error || "Failed to fetch Meta lead forms")
      }
    } catch (err) {
      toast.error(err.message || "Failed to fetch Meta lead forms")
    } finally {
      setRefreshingMetaForms(false)
    }
  }

  // Meta: Connect Form Submit
  const handleConnectMetaSubmit = async (e) => {
    e.preventDefault()
    if (!metaForm.pageId.trim() || !metaForm.pageAccessToken.trim()) {
      toast.error("Page ID and Page Access Token are required to connect Meta Lead Ads")
      return
    }

    try {
      setConnectingMeta(true)
      const res = await apiClient.connectMetaIntegration({
        pageId: metaForm.pageId.trim(),
        pageName: metaForm.pageName.trim() || `Facebook Page ${metaForm.pageId.trim()}`,
        pageAccessToken: metaForm.pageAccessToken.trim(),
        appSecret: metaForm.appSecret.trim(),
        duplicateHandling: metaForm.duplicateHandling,
        assignedStaffId: metaForm.assignedStaffId,
      })

      if (res && res.success && res.subscribed !== false) {
        toast.success(`Meta Lead Ads connected & subscribed (${res.formsCount || 0} form(s) discovered)!`)
        setShowMetaModal(false)
        setMetaForm({
          pageId: "",
          pageName: "",
          pageAccessToken: "",
          appSecret: "",
          duplicateHandling: "update",
          assignedStaffId: "unassigned",
        })
        loadMetaStatus()
      } else {
        toast.error(res?.error || "Meta Page subscription failed. Please verify Page Access Token and permissions.")
        loadMetaStatus()
      }
    } catch (err) {
      toast.error(err.message || "Failed to connect Meta integration")
      loadMetaStatus()
    } finally {
      setConnectingMeta(false)
    }
  }

  // Meta: Reconcile / Backfill Leads
  const handleReconcileMeta = async () => {
    if (!metaData.integration?._id && !metaData.integration?.id) {
      toast.error("Meta Lead Ads is not connected. Click 'Connect Facebook Page' first.")
      return
    }
    const integrationId = metaData.integration._id || metaData.integration.id

    try {
      setReconcilingMeta(true)
      const res = await apiClient.triggerMetaBackfill(integrationId, backfillDays)
      if (res && res.success) {
        toast.success(res.message || `Meta reconciliation completed for last ${backfillDays} days`)
        loadMetaStatus()
      } else {
        toast.error(res?.error || "Failed to reconcile Meta leads")
        loadMetaStatus()
      }
    } catch (err) {
      toast.error(err.message || "Reconciliation failed")
      loadMetaStatus()
    } finally {
      setReconcilingMeta(false)
    }
  }

  // Connect / Update Google Ads Integration
  const handleConnectGoogleSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault()
    try {
      setSavingGoogle(true)
      const res = await apiClient.connectGoogleAdsIntegration(googleForm)
      if (res && res.success) {
        toast.success(res.message || "Google Ads Lead Form integration configured successfully!")
        if (res.rawKey) {
          setNewlyGeneratedGoogleKey(res.rawKey)
        }
        setShowGoogleModal(false)
        loadGoogleStatus()
      } else {
        toast.error(res?.error || "Failed to configure Google Ads integration")
      }
    } catch (err) {
      toast.error(err.message || "Error configuring Google Ads integration")
    } finally {
      setSavingGoogle(false)
    }
  }

  // Rotate Google Ads Webhook Key
  const handleRotateGoogleKey = async () => {
    try {
      setRotatingGoogleKey(true)
      const res = await apiClient.rotateGoogleAdsKey()
      if (res && res.success) {
        toast.success("Google Ads webhook key rotated successfully!")
        if (res.rawKey) {
          setNewlyGeneratedGoogleKey(res.rawKey)
        }
        setShowRotateGoogleModal(false)
        loadGoogleStatus()
      } else {
        toast.error(res?.error || "Failed to rotate Google Ads key")
      }
    } catch (err) {
      toast.error(err.message || "Error rotating key")
    } finally {
      setRotatingGoogleKey(false)
    }
  }

  // Send Google Ads Test Lead
  const handleSendGoogleTest = async () => {
    try {
      setTestingGoogle(true)
      const res = await apiClient.sendGoogleAdsTestLead()
      if (res && res.success) {
        toast.success(res.message || "Test lead processed successfully!")
        loadGoogleStatus()
      } else {
        toast.error(res?.error || "Failed to send test lead")
      }
    } catch (err) {
      toast.error(err.message || "Test lead failed")
    } finally {
      setTestingGoogle(false)
    }
  }

  // Generic Connector Handlers (Phase 24)
  const handleConnectGenericSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault()
    try {
      setSavingGeneric(true)
      const res = await apiClient.connectGenericConnector(genericForm)
      if (res && res.success) {
        toast.success(res.message || "Generic Connector settings updated successfully")
        setShowGenericModal(false)
        loadGenericStatus()
      } else {
        toast.error(res?.error || "Failed to update Generic Connector settings")
      }
    } catch (err) {
      toast.error(err.message || "Failed to update settings")
    } finally {
      setSavingGeneric(false)
    }
  }

  const handleRotateGenericKey = async () => {
    try {
      setRotatingGenericKey(true)
      const res = await apiClient.rotateGenericConnectorKey()
      if (res && res.success) {
        toast.success("Generic Connector API key rotated successfully!")
        if (res.rawKey) {
          setNewlyGeneratedGenericKey(res.rawKey)
        }
        setShowRotateGenericModal(false)
        loadGenericStatus()
      } else {
        toast.error(res?.error || "Failed to rotate API key")
      }
    } catch (err) {
      toast.error(err.message || "Error rotating key")
    } finally {
      setRotatingGenericKey(false)
    }
  }

  const handleSendGenericTest = async () => {
    try {
      setTestingGeneric(true)
      const res = await apiClient.sendGenericConnectorTestLead()
      if (res && res.success) {
        toast.success(res.message || "Simulated test lead ingested successfully!")
        loadGenericStatus()
      } else {
        toast.error(res?.error || "Failed to send test lead")
      }
    } catch (err) {
      toast.error(err.message || "Test lead failed")
    } finally {
      setTestingGeneric(false)
    }
  }

  const copyToClipboard = (text, type) => {
    if (!text) return
    navigator.clipboard.writeText(text)
    if (type === "url") {
      setCopiedUrl(true)
      setTimeout(() => setCopiedUrl(false), 2500)
      toast.success("Webhook URL copied to clipboard")
    } else if (type === "googleUrl") {
      setCopiedGoogleUrl(true)
      setTimeout(() => setCopiedGoogleUrl(false), 2500)
      toast.success("Google Webhook URL copied to clipboard")
    } else if (type === "googleKey") {
      setCopiedGoogleKey(true)
      setTimeout(() => setCopiedGoogleKey(false), 2500)
      toast.success("Google Webhook Key copied to clipboard")
    } else if (type === "genericUrl") {
      setCopiedGenericUrl(true)
      setTimeout(() => setCopiedGenericUrl(false), 2500)
      toast.success("Generic Webhook URL copied to clipboard")
    } else if (type === "genericKey") {
      setCopiedGenericKey(true)
      setTimeout(() => setCopiedGenericKey(false), 2500)
      toast.success("Generic Connector API Key copied to clipboard")
    } else if (type === "siteKey") {
      setCopiedSiteKey(true)
      setTimeout(() => setCopiedSiteKey(false), 2500)
      toast.success("Public Site Key copied to clipboard")
    } else if (type === "metaUrl") {
      setCopiedMetaUrl(true)
      setTimeout(() => setCopiedMetaUrl(false), 2500)
      toast.success("Meta Callback URL copied to clipboard")
    } else if (type === "metaVerifyToken") {
      setCopiedMetaVerifyToken(true)
      setTimeout(() => setCopiedMetaVerifyToken(false), 2500)
      toast.success("Meta Verify Token copied to clipboard")
    } else if (type === "waCloudUrl") {
      setCopiedWaCloudUrl(true)
      setTimeout(() => setCopiedWaCloudUrl(false), 2500)
      toast.success("WhatsApp Central Webhook URL copied to clipboard")
    } else if (type === "waTenantUrl") {
      setCopiedWaTenantUrl(true)
      setTimeout(() => setCopiedWaTenantUrl(false), 2500)
      toast.success("Tenant WhatsApp Webhook URL copied to clipboard")
    } else if (type === "waVerifyToken") {
      setCopiedWaVerifyToken(true)
      setTimeout(() => setCopiedWaVerifyToken(false), 2500)
      toast.success("WhatsApp Verify Token copied to clipboard")
    } else if (type === "snippet") {
      setCopiedSnippet(true)
      setTimeout(() => setCopiedSnippet(false), 2500)
      toast.success("JavaScript Snippet tag copied to clipboard")
    } else {
      setCopiedKey(true)
      setTimeout(() => setCopiedKey(false), 2500)
      toast.success("API Key copied to clipboard")
    }
  }

  const handleResetBlockedDomains = () => {
    setBlockedDomainsText(DEFAULT_BLOCKED_DOMAINS.join("\n"))
  }

  return (
    <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Top Breadcrumb & Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200/80 pb-6">
        <div>
          <nav className="flex items-center gap-2 text-xs font-medium text-slate-500 mb-2">
            <Link href="/leads" className="hover:text-slate-800 transition-colors">
              CRM
            </Link>
            <span>/</span>
            <span className="text-slate-400">Settings</span>
            <span>/</span>
            <span className="text-indigo-600 font-semibold">Integrations</span>
          </nav>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shadow-sm">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Lead Feeds & Integration Center</h1>
              <p className="text-sm text-slate-500 mt-0.5">
                Connect and synchronize B2B lead sources, website webhooks, IndiaMART, Meta Ads, Google Lead Forms, Justdial, 99acres, Housing.com &amp; Yellow Pages.
              </p>
            </div>
          </div>
        </div>

        {/* Global Action Buttons */}
        {activeTab === "overview" && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => loadAllStatuses(true)}
              disabled={refreshingAll}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 text-slate-500 ${refreshingAll ? "animate-spin" : ""}`} />
              <span>Refresh Statuses</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("events")}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>View Event Ledger</span>
            </button>
          </div>
        )}

        {activeTab === "website" && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={handleSendTestLead}
              disabled={testing || !enabled}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {testing ? (
                <RefreshCw className="w-4 h-4 animate-spin text-slate-500" />
              ) : (
                <Send className="w-4 h-4 text-slate-600" />
              )}
              Send Test Lead
            </button>

            <button
              type="button"
              onClick={handleSaveWebsite}
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium shadow-sm shadow-indigo-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving ? (
                <RefreshCw className="w-4 h-4 animate-spin text-white" />
              ) : (
                <Check className="w-4 h-4 text-white" />
              )}
              Save Website Settings
            </button>
          </div>
        )}

        {activeTab === "indiamart" && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={handleTriggerIndiaMartSync}
              disabled={syncingIndiaMart || !indiamartData.configured}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white text-sm font-medium shadow-sm shadow-amber-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <RotateCw className={`w-4 h-4 ${syncingIndiaMart ? "animate-spin" : ""}`} />
              {syncingIndiaMart ? "Syncing..." : "Sync IndiaMART Now"}
            </button>
            <button
              type="button"
              onClick={() => setShowIndiaMartModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <Key className="w-4 h-4 text-amber-600" />
              {indiamartData.configured ? "Reconfigure Credentials" : "Connect IndiaMART"}
            </button>
          </div>
        )}

        {activeTab === "meta" && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={handleReconcileMeta}
              disabled={reconcilingMeta || !metaData.configured}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white text-sm font-medium shadow-sm shadow-blue-100 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <RotateCw className={`w-4 h-4 ${reconcilingMeta ? "animate-spin" : ""}`} />
              {reconcilingMeta ? "Reconciling..." : "Reconcile Leads"}
            </button>
            <button
              type="button"
              onClick={openMetaModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <Share2 className="w-4 h-4 text-blue-600" />
              {metaData.configured ? "Update Meta Page" : "Connect Facebook Page"}
            </button>
          </div>
        )}

        {activeTab === "google" && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={handleSendGoogleTest}
              disabled={testingGoogle || !googleData.configured}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {testingGoogle ? (
                <RefreshCw className="w-4 h-4 animate-spin text-slate-500" />
              ) : (
                <Send className="w-4 h-4 text-slate-600" />
              )}
              Send Google Test Lead
            </button>
            <button
              type="button"
              onClick={() => setShowGoogleModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <Sliders className="w-4 h-4" />
              {googleData.configured ? "Configure Google Settings" : "Enable Google Integration"}
            </button>
          </div>
        )}

        {activeTab === "generic" && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={handleSendGenericTest}
              disabled={testingGeneric || genericData.status !== "active"}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {testingGeneric ? (
                <RefreshCw className="w-4 h-4 animate-spin text-slate-500" />
              ) : (
                <Send className="w-4 h-4 text-violet-600" />
              )}
              Send Test Lead
            </button>
            <button
              type="button"
              onClick={() => setShowGenericModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-violet-600 hover:bg-violet-700 active:bg-violet-800 text-white text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <Sliders className="w-4 h-4" />
              Configure Settings
            </button>
          </div>
        )}

        {["justdial", "99acres", "housing", "yellowpages"].includes(activeTab) && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => loadDirectoryStatus(activeTab)}
              disabled={Boolean(loadingDirectory[activeTab])}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 text-slate-500 ${loadingDirectory[activeTab] ? "animate-spin" : ""}`} />
              <span>Refresh Status</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("events")}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>View Event Ledger</span>
            </button>
          </div>
        )}

        {activeTab === "events" && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={loadEvents}
              disabled={loadingEvents}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium shadow-sm transition-all cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 text-slate-500 ${loadingEvents ? "animate-spin" : ""}`} />
              Refresh Ledger
            </button>
          </div>
        )}
      </div>

      {/* Modern Platform Tab Navigation Selector */}
      <ScrollableTabs
        className="border-b border-slate-200"
        scrollClassName="gap-1.5 pb-px"
        ariaLabel="Lead feed integration channels"
      >
        <button
          type="button"
          onClick={() => setActiveTab("overview")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "overview"
              ? "border-indigo-600 text-indigo-600 bg-indigo-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <LayoutGrid className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span>Integration Studio</span>
          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800">
            Overview
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("website")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "website"
              ? "border-indigo-600 text-indigo-600 bg-indigo-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <Globe className="w-3.5 h-3.5 shrink-0" />
          <span>Website & Webhooks</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${enabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
            {enabled ? "Active" : "Disabled"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("indiamart")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "indiamart"
              ? "border-amber-600 text-amber-600 bg-amber-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <Briefcase className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>IndiaMART Lead Manager</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${indiamartData.configured ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
            {indiamartData.configured ? "Connected" : "Disconnected"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("meta")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "meta"
              ? "border-blue-600 text-blue-600 bg-blue-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <Share2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <span>Meta Lead Ads (FB & IG)</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
            !metaData.configured
              ? "bg-slate-200 text-slate-600"
              : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
              ? "bg-amber-100 text-amber-800"
              : "bg-emerald-100 text-emerald-800"
          }`}>
            {!metaData.configured
              ? "Disconnected"
              : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
              ? "Action Needed"
              : "Connected"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("whatsapp-cloud")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "whatsapp-cloud"
              ? "border-emerald-600 text-emerald-700 bg-emerald-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>WhatsApp Cloud API</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
            whatsAppCloudData.active
              ? "bg-emerald-100 text-emerald-800"
              : whatsAppCloudData.configured
              ? "bg-amber-100 text-amber-800"
              : "bg-slate-200 text-slate-600"
          }`}>
            {whatsAppCloudData.active
              ? "Active"
              : whatsAppCloudData.configured
              ? "Paused"
              : "Not Configured"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("google")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "google"
              ? "border-emerald-600 text-emerald-600 bg-emerald-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <Code2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>Google Lead Forms (Google Ads)</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${googleData.configured ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
            {googleData.configured ? "Active" : "Disconnected"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("generic")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "generic"
              ? "border-violet-600 text-violet-600 bg-violet-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 text-violet-600 shrink-0" />
          <span>Zapier, Make & n8n</span>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${genericData.status === "active" ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>
            {genericData.status === "active" ? "Active" : "Disabled"}
          </span>
        </button>

        {DIRECTORY_PROVIDERS.map((prov) => {
          const provState = directoryData[prov.id]
          const isProvConnected = Boolean(provState?.configured && provState?.enabled)
          return (
            <button
              key={prov.id}
              type="button"
              onClick={() => setActiveTab(prov.id)}
              className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === prov.id
                  ? prov.tabActiveClass
                  : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
              }`}
            >
              <span className={`inline-flex items-center justify-center w-4 h-4 rounded text-[9px] font-bold shrink-0 ${prov.badgeClass}`}>
                {prov.code}
              </span>
              <span>{prov.label}</span>
              <span
                className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                  isProvConnected ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"
                }`}
              >
                {isProvConnected ? "Connected" : "Disconnected"}
              </span>
            </button>
          )
        })}

        <button
          type="button"
          onClick={() => setActiveTab("events")}
          className={`flex items-center space-x-1.5 py-2.5 px-3 text-xs sm:text-[13px] font-semibold border-b-2 transition-all cursor-pointer whitespace-nowrap shrink-0 ${
            activeTab === "events"
              ? "border-purple-600 text-purple-600 bg-purple-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300"
          }`}
        >
          <FileText className="w-3.5 h-3.5 text-purple-600 shrink-0" />
          <span>Integration Event Ledger</span>
          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
            Audit
          </span>
        </button>
      </ScrollableTabs>

      {/* ========================================================
          TAB 0: PHASE 26 INTEGRATION STUDIO OVERVIEW & MONITORING
      ======================================================== */}
      {activeTab === "overview" && (
        <div className="space-y-8 animate-in fade-in duration-150">
          {/* Health Alert Banner */}
          {indiamartData.reconnectNeeded ? (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center flex-shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-rose-900">IndiaMART CRM Key Expired or Revoked</h4>
                  <p className="text-xs text-rose-700 mt-0.5">
                    Background polling has been halted. Reconnect your IndiaMART glusr_crm_key to restore automated inquiry ingestion.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("indiamart")}
                className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm transition-all cursor-pointer whitespace-nowrap"
              >
                Reconnect IndiaMART
              </button>
            </div>
          ) : (
            <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-slate-50 border border-emerald-200/80 rounded-xl p-4 flex items-center justify-between gap-4 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center flex-shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-emerald-950">
                    Ingestion Pipelines Operational &bull; Multi-Tenant Isolated
                  </h4>
                  <p className="text-xs text-emerald-800/90 mt-0.5">
                    All webhook endpoints, polling workers, idempotency deduplication ledgers, and secure key vaults are running normally.
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100/80 text-emerald-800 text-xs font-bold border border-emerald-200">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                100% Operational
              </span>
            </div>
          )}

          {/* Global Ingestion KPI Summary Grid */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4 shadow-sm min-w-0">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Monitored Channels</span>
                <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <LayoutGrid className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold text-slate-900">
                  {[
                    enabled,
                    indiamartData.configured,
                    metaData.configured,
                    googleData.configured,
                    genericData.status === "active",
                    ...DIRECTORY_PROVIDERS.map((p) => Boolean(directoryData[p.id]?.configured && directoryData[p.id]?.enabled)),
                  ].filter(Boolean).length}{" "}
                  / 9
                </span>
                <span className="text-xs font-medium text-emerald-600">Active</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">Multi-tenant inbound channels</p>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Leads Ingested</span>
                <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <Database className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold text-slate-900">
                  {(stats.totalReceived || 0) +
                    (googleData.stats?.totalReceived || 0) +
                    (genericData.stats?.totalReceived || 0) +
                    (indiamartData.integration?.stats?.totalReceived || 0) +
                    DIRECTORY_PROVIDERS.reduce((sum, p) => sum + (directoryData[p.id]?.stats?.totalReceived || 0), 0)}
                </span>
                <span className="text-xs font-medium text-slate-500">Recorded</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">Across all enabled feeds</p>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Valid Dispatched</span>
                <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-600 flex items-center justify-center">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold text-slate-900">
                  {(stats.validLeads || stats.totalSuccess || 0) +
                    (googleData.stats?.validLeads || googleData.stats?.totalSuccess || 0) +
                    (genericData.stats?.validLeads || genericData.stats?.totalSuccess || 0) +
                    (indiamartData.integration?.stats?.leadsCreated || indiamartData.integration?.stats?.totalSuccess || 0) +
                    DIRECTORY_PROVIDERS.reduce((sum, p) => sum + (directoryData[p.id]?.stats?.totalSuccess || 0), 0)}
                </span>
                <span className="text-xs font-medium text-teal-600">In CRM</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">De-duplicated & normalized</p>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Errors / Blocked</span>
                <div className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                  <AlertTriangle className="w-4 h-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold text-slate-900">
                  {(stats.spamBlocked || 0) +
                    (stats.duplicateRejected || 0) +
                    (googleData.stats?.errors || googleData.stats?.totalErrors || 0) +
                    (genericData.stats?.errors || genericData.stats?.totalErrors || 0) +
                    (indiamartData.integration?.stats?.errors || indiamartData.integration?.stats?.totalErrors || 0) +
                    DIRECTORY_PROVIDERS.reduce(
                      (sum, p) =>
                        sum +
                        (directoryData[p.id]?.stats?.totalErrors || 0) +
                        (directoryData[p.id]?.stats?.totalDuplicates || 0),
                      0
                    )}
                </span>
                <span className="text-xs font-medium text-rose-600">Shielded</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">Spam, rejected & dropped</p>
            </div>
          </div>

          {/* 5 Channel Integration Health Grid */}
          <div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Configured Integration Feeds</h3>
                <p className="text-xs text-slate-500">Live operational status, sync watermarks, and key vault health</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {/* Channel 1: IndiaMART */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center font-bold text-sm shadow-sm">
                        IM
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">IndiaMART Lead Manager</h4>
                        <span className="text-[11px] text-slate-500">B2B Marketplace Polling</span>
                      </div>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      indiamartData.configured
                        ? indiamartData.reconnectNeeded
                          ? "bg-rose-100 text-rose-800"
                          : "bg-emerald-100 text-emerald-800"
                        : "bg-slate-100 text-slate-600"
                    }`}>
                      {indiamartData.configured
                        ? indiamartData.reconnectNeeded
                          ? "Auth Required"
                          : "Connected"
                        : "Disconnected"}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Auto-pulls direct buyer inquiries, RFQs, and requirements every 5–15 minutes via IndiaMART CRM API.
                  </p>

                  <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Key Vault:</span>
                      <span className="font-mono text-slate-700">
                        {indiamartData.configured ? "••••••••••••[LOCKED]" : "Not configured"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Last Sync:</span>
                      <span className="text-slate-700">
                        {indiamartData.integration?.lastSyncAt
                          ? new Date(indiamartData.integration.lastSyncAt).toLocaleTimeString()
                          : "Never"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Ingested Leads:</span>
                      <span className="font-semibold text-slate-800">
                        {indiamartData.integration?.stats?.leadsCreated || 0}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={handleTriggerIndiaMartSync}
                    disabled={syncingIndiaMart || !indiamartData.configured}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingIndiaMart ? "animate-spin" : ""}`} />
                    <span>Sync Now</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("indiamart")}
                    className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer"
                  >
                    Configure
                  </button>
                </div>
              </div>

              {/* Channel 2: Google Ads */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center font-bold text-sm shadow-sm">
                        <Code2 className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">Google Ads Lead Forms</h4>
                        <span className="text-[11px] text-slate-500">HTTP Webhook Extension</span>
                      </div>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      googleData.configured ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"
                    }`}>
                      {googleData.configured ? "Active Webhook" : "Disconnected"}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Zero-delay lead capture from Google Search, Display, YouTube, and Discovery lead form extensions.
                  </p>

                  <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Webhook Key:</span>
                      <span className="font-mono text-slate-700">
                        {googleData.googleKeyMasked || "••••••••••••[VAULT]"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Last Received:</span>
                      <span className="text-slate-700">
                        {googleData.stats?.lastReceivedAt
                          ? new Date(googleData.stats.lastReceivedAt).toLocaleTimeString()
                          : "Awaiting leads"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Ingested Leads:</span>
                      <span className="font-semibold text-slate-800">
                        {googleData.stats?.validLeads || 0}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={handleSendGoogleTest}
                    disabled={testingGoogle}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    <Send className={`w-3.5 h-3.5 ${testingGoogle ? "animate-spin" : ""}`} />
                    <span>Send Test Lead</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("google")}
                    className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer"
                  >
                    Configure
                  </button>
                </div>
              </div>

              {/* Channel 3: Generic Connector */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-violet-50 border border-violet-100 text-violet-600 flex items-center justify-center font-bold text-sm shadow-sm">
                        <Sparkles className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">Zapier, Make, n8n & Pabbly</h4>
                        <span className="text-[11px] text-slate-500">Universal Inbound REST</span>
                      </div>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      genericData.status === "active" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"
                    }`}>
                      {genericData.status === "active" ? "Active Endpoint" : "Disabled"}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Universal webhook ingestion for 2,000+ third-party tools, iPaaS flows, and automation recipes.
                  </p>

                  <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Connector Key:</span>
                      <span className="font-mono text-slate-700">
                        {genericData.apiKeyMasked || "••••••••••••[VAULT]"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Last Ingested:</span>
                      <span className="text-slate-700">
                        {genericData.stats?.lastReceivedAt
                          ? new Date(genericData.stats.lastReceivedAt).toLocaleTimeString()
                          : "Awaiting leads"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Valid Leads:</span>
                      <span className="font-semibold text-slate-800">
                        {genericData.stats?.validLeads || 0}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={handleSendGenericTest}
                    disabled={testingGeneric}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-violet-50 hover:bg-violet-100 text-violet-800 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    <Send className={`w-3.5 h-3.5 ${testingGeneric ? "animate-spin" : ""}`} />
                    <span>Send Test Lead</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("generic")}
                    className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer"
                  >
                    Configure
                  </button>
                </div>
              </div>

              {/* Channel 4: Website & Webhook Feed */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center font-bold text-sm shadow-sm">
                        <Globe className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">Website Forms & JS Snippet</h4>
                        <span className="text-[11px] text-slate-500">Public Forms & Webhooks</span>
                      </div>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      enabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"
                    }`}>
                      {enabled ? "Active" : "Disabled"}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Embedded website lead capture snippet and direct JSON webhook feeds with spam protection.
                  </p>

                  <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Site Key:</span>
                      <span className="font-mono text-slate-700">
                        {siteKey ? `${siteKey.slice(0, 10)}...` : "—"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Last Received:</span>
                      <span className="text-slate-700">
                        {stats.lastReceivedAt ? new Date(stats.lastReceivedAt).toLocaleTimeString() : "Ready"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Valid Leads:</span>
                      <span className="font-semibold text-slate-800">
                        {stats.validLeads || 0}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={handleSendTestLead}
                    disabled={testing || !enabled}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                  >
                    <Send className={`w-3.5 h-3.5 ${testing ? "animate-spin" : ""}`} />
                    <span>Send Test Lead</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("website")}
                    className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer"
                  >
                    Configure
                  </button>
                </div>
              </div>

              {/* Channel 5: Meta Lead Ads */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center font-bold text-sm shadow-sm">
                        <Share2 className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">Meta Lead Ads</h4>
                        <span className="text-[11px] text-slate-500">Facebook & Instagram</span>
                      </div>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      !metaData.configured
                        ? "bg-slate-100 text-slate-600"
                        : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
                        ? "bg-amber-100 text-amber-800"
                        : "bg-emerald-100 text-emerald-800"
                    }`}>
                      {!metaData.configured
                        ? "Disconnected"
                        : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
                        ? "Reconnect Required"
                        : "Connected"}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Real-time Graph API webhook sync for Facebook Page instant lead forms and Instagram campaign leads.
                  </p>

                  <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Page Subscriptions:</span>
                      <span className="text-slate-700 font-semibold">
                        {metaData.configured && metaData.subscribed ? "1 Active" : "0 Active"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Webhook Status:</span>
                      <span className="text-slate-700">
                        {!metaData.configured
                          ? "Not registered"
                          : metaData.subscribed
                          ? "Subscribed (v21.0)"
                          : "Subscription Pending"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Key Vault:</span>
                      <span className="font-mono text-slate-700">
                        {metaData.pageAccessTokenMasked || (metaData.configured ? "••••••••••••[VAULT]" : "None")}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setActiveTab("meta")}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-800 text-xs font-semibold transition-all cursor-pointer"
                  >
                    <span>Manage Meta Settings</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Channel 6: Free Multi-Tenant WhatsApp Web QR Sync */}
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center font-bold text-sm shadow-sm">
                        <MessageSquare className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">WhatsApp Sync (Free QR)</h4>
                        <span className="text-[11px] text-slate-500">Phone-Linked Message Mirror</span>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                        whatsAppQrData.status === "connected"
                          ? "bg-emerald-100 text-emerald-800"
                          : whatsAppQrData.status === "qr_ready"
                          ? "bg-amber-100 text-amber-800"
                          : whatsAppQrData.status === "reconnecting"
                          ? "bg-amber-100 text-amber-800"
                          : whatsAppQrData.status === "connecting"
                          ? "bg-sky-100 text-sky-800"
                          : whatsAppQrData.status === "failed"
                          ? "bg-rose-100 text-rose-700"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {whatsAppQrData.status === "connected" ? (
                        <>
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                          <span>Connected</span>
                        </>
                      ) : whatsAppQrData.status === "qr_ready" ? (
                        <>
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-ping" />
                          <span>Scan QR</span>
                        </>
                      ) : whatsAppQrData.status === "reconnecting" ? (
                        <>
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                          <span>Reconnecting...</span>
                        </>
                      ) : whatsAppQrData.status === "connecting" ? (
                        <span>Connecting...</span>
                      ) : whatsAppQrData.status === "failed" ? (
                        <span>Attention Needed</span>
                      ) : (
                        <span>Disconnected</span>
                      )}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Mirror both incoming customer messages and phone-sent outgoing messages into CRM Leads by scanning a QR code with WhatsApp on your phone.
                  </p>

                  <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Linked Phone:</span>
                      <span className="font-semibold text-slate-800">
                        {whatsAppQrData.phoneNumber || "Not paired"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Push Name:</span>
                      <span className="text-slate-700">
                        {whatsAppQrData.pushName || "—"}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Connected At:</span>
                      <span className="text-slate-700">
                        {whatsAppQrData.connectedAt
                          ? new Date(whatsAppQrData.connectedAt).toLocaleString()
                          : "Never"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                  {whatsAppQrData.status === "connected" || whatsAppQrData.status === "reconnecting" ? (
                    <>
                      <button
                        type="button"
                        onClick={handleDisconnectWhatsAppQr}
                        disabled={disconnectingWhatsAppQr}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
                      >
                        {disconnectingWhatsAppQr ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        <span>Disconnect</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          loadWhatsAppQrStatus()
                          isWhatsAppQrModalOpenRef.current = true
                          setShowWhatsAppQrModal(true)
                          if (whatsAppQrData.status === "reconnecting") {
                            startWhatsAppQrPolling()
                          }
                        }}
                        className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer"
                      >
                        {whatsAppQrData.status === "reconnecting" ? "Check Status" : "Status"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleConnectWhatsAppQr(false)}
                      disabled={connectingWhatsAppQr}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm shadow-emerald-100 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {connectingWhatsAppQr ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <QrCode className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {whatsAppQrData.phoneNumber
                          ? "Reconnect WhatsApp"
                          : whatsAppQrData.status === "qr_ready"
                          ? "View QR Code"
                          : "Connect WhatsApp (QR)"}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Channels 7-10: Directory Lead Feeds (Justdial, 99acres, Housing.com, Yellow Pages) */}
              {DIRECTORY_PROVIDERS.map((prov) => {
                const state = directoryData[prov.id]
                const isConnected = Boolean(state?.configured && state?.enabled)
                const isDisabled = Boolean(state?.configured && !state?.enabled)
                return (
                  <div
                    key={prov.id}
                    className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between hover:border-slate-300 transition-all"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between">
                        <div className="flex items-center gap-3">
                          <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm shadow-sm ${prov.badgeClass}`}>
                            {prov.code}
                          </div>
                          <div>
                            <h4 className="text-sm font-bold text-slate-900">{prov.label}</h4>
                            <span className="text-[11px] text-slate-500">{prov.subtitle}</span>
                          </div>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                            isConnected
                              ? "bg-emerald-100 text-emerald-800"
                              : isDisabled
                              ? "bg-amber-100 text-amber-800"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {isConnected ? "Connected" : isDisabled ? "Disabled" : "Disconnected"}
                        </span>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">{prov.description}</p>

                      <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs">
                        <div className="flex justify-between">
                          <span className="text-slate-400">Secret Vault:</span>
                          <span className="font-mono text-slate-700">
                            {state?.config?.webhookSecretMasked || "Not configured"}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Last Event:</span>
                          <span className="text-slate-700">
                            {state?.stats?.lastEventAt || state?.stats?.lastReceivedAt
                              ? new Date(state.stats.lastEventAt || state.stats.lastReceivedAt).toLocaleTimeString()
                              : "Awaiting leads"}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Captured Leads:</span>
                          <span className="font-semibold text-slate-800">
                            {state?.stats?.totalSuccess || 0}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pt-4 mt-4 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => handleQuickTestDirectory(prov.id)}
                        disabled={Boolean(testingDirectory[prov.id])}
                        className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer ${prov.btnClass}`}
                      >
                        <Send className={`w-3.5 h-3.5 ${testingDirectory[prov.id] ? "animate-spin" : ""}`} />
                        <span>Verify Webhook</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab(prov.id)}
                        className="px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer"
                      >
                        Configure
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Live Recent Event Activity Stream (Phase 26) */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Activity className="w-4 h-4 text-indigo-600" />
                  <span>Recent Integration Event Activity</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Append-only streaming ledger of incoming webhook payloads and processing results
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("events")}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 cursor-pointer"
              >
                <span>View Full Ledger</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[10px]">
                    <th className="py-2.5 px-4">Event ID</th>
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Idempotency Key</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {events.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        No recent integration events recorded. Send a test lead from any feed above to trigger activity.
                      </td>
                    </tr>
                  ) : (
                    events.slice(0, 6).map((evt) => (
                      <tr key={evt._id || evt.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2.5 px-4 font-mono font-semibold text-slate-700 select-all">
                          {(evt._id || evt.id)?.substring(0, 10)}...
                        </td>
                        <td className="py-2.5 px-4">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getEventSourceBadgeClass(evt)}`}>
                            {evt.source || evt.integrationType || "Webhook"}
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${getEventStatusBadgeClass(evt.status)}`}>
                            {evt.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-500">
                          {evt.createdAt ? new Date(evt.createdAt).toLocaleTimeString() : "—"}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 select-all truncate max-w-[160px]">
                          {evt.idempotencyKey || "—"}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setSelectedEvent(evt)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-all cursor-pointer mr-1.5"
                          >
                            <Eye className="w-3 h-3" />
                            <span>Inspect</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReplayEvent(evt._id || evt.id)}
                            disabled={replayingEventId === (evt._id || evt.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-100 hover:bg-indigo-50 hover:text-indigo-600 text-slate-700 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            <span>Replay</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TAB 1: WEBSITE FORMS & REST WEBHOOK
      ======================================================== */}
      {activeTab === "website" && (
        <div className="space-y-8">
          {/* Website Integrations Studio Header */}
          <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-100">
              <div>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
                    <Globe className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">Website Lead Integrations</h2>
                    <p className="text-xs text-slate-500">
                      Receive leads automatically from any external website platform (WordPress, HTML/JS, PHP, React, Next.js, or Webhooks).
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setCreatedIntegrationCredentials(null)
                    setShowCreateModal(true)
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Add Website Integration
                </button>
              </div>
            </div>

            {/* Platform Filter Tabs */}
            <ScrollableTabs
              className="pt-4"
              scrollClassName="gap-2 pb-1"
              ariaLabel="Website integration platform filters"
            >
              {[
                { id: "all", label: "All Integrations", count: websiteIntegrations.length },
                { id: "wordpress", label: "WordPress", count: websiteIntegrations.filter((i) => i.type === "wordpress").length },
                { id: "html", label: "HTML / JS", count: websiteIntegrations.filter((i) => i.type === "html" || i.type === "website").length },
                { id: "php", label: "PHP", count: websiteIntegrations.filter((i) => i.type === "php").length },
                { id: "react", label: "React", count: websiteIntegrations.filter((i) => i.type === "react").length },
                { id: "nextjs", label: "Next.js", count: websiteIntegrations.filter((i) => i.type === "nextjs").length },
                { id: "webhook", label: "Webhooks", count: websiteIntegrations.filter((i) => i.type === "webhook" || i.type === "generic").length },
              ].map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setSelectedPlatformFilter(filter.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    selectedPlatformFilter === filter.id
                      ? "bg-slate-900 text-white font-semibold"
                      : "bg-slate-100 hover:bg-slate-200 text-slate-700"
                  }`}
                >
                  <span>{filter.label}</span>
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                    selectedPlatformFilter === filter.id ? "bg-slate-700 text-slate-200" : "bg-slate-200 text-slate-600"
                  }`}>
                    {filter.count}
                  </span>
                </button>
              ))}
            </ScrollableTabs>

            {/* Integrations List Grid */}
            <div className="mt-6">
              {loadingIntegrations ? (
                <div className="py-12 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Loading website integrations...
                </div>
              ) : websiteIntegrations.length === 0 ? (
                <div className="py-12 px-6 text-center border-2 border-dashed border-slate-200 rounded-xl bg-slate-50/50">
                  <Globe className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                  <h3 className="text-sm font-bold text-slate-800">No Website Integrations Yet</h3>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1 mb-4">
                    Connect your WordPress, React, Next.js, PHP, or HTML website to ingest leads seamlessly into Leads-365 CRM.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedIntegrationCredentials(null)
                      setShowCreateModal(true)
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    Connect Your First Website
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {websiteIntegrations
                    .filter((item) => {
                      if (selectedPlatformFilter === "all") return true
                      if (selectedPlatformFilter === "html") return item.type === "html" || item.type === "website"
                      if (selectedPlatformFilter === "webhook") return item.type === "webhook" || item.type === "generic"
                      return item.type === selectedPlatformFilter
                    })
                    .map((item) => {
                      const isItemActive = item.status === "active"
                      return (
                        <div
                          key={item.id || item._id}
                          className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:shadow-md transition-all flex flex-col justify-between"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-3 mb-3">
                              <div className="flex items-center gap-2.5">
                                <div className="w-9 h-9 rounded-lg bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-xs uppercase">
                                  {item.type?.slice(0, 2) || "WB"}
                                </div>
                                <div>
                                  <h4 className="text-sm font-bold text-slate-900 leading-tight">{item.name}</h4>
                                  <span className="text-[11px] text-slate-400 capitalize">{item.type} Integration</span>
                                </div>
                              </div>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  isItemActive
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                    : "bg-slate-100 text-slate-600 border border-slate-200"
                                }`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${isItemActive ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                                {isItemActive ? "Active" : "Disabled"}
                              </span>
                            </div>

                            <div className="space-y-1.5 my-3 bg-slate-50 p-2.5 rounded-lg text-[11px] border border-slate-100">
                              <div className="flex items-center justify-between text-slate-600">
                                <span className="font-mono text-slate-400">Domain:</span>
                                <span className="font-medium truncate max-w-[160px]">{item.settings?.websiteDomain || "All origins"}</span>
                              </div>
                              {item.siteKey && (
                                <div className="flex items-center justify-between text-slate-600">
                                  <span className="font-mono text-slate-400">Site Key:</span>
                                  <span className="font-mono text-indigo-600 truncate max-w-[160px]">{item.siteKey}</span>
                                </div>
                              )}
                              <div className="flex items-center justify-between text-slate-600">
                                <span className="font-mono text-slate-400">Received / Success:</span>
                                <span className="font-semibold text-slate-700">
                                  {item.stats?.totalReceived || 0} / {item.stats?.totalSuccess || 0}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleOpenSnippets(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-medium transition cursor-pointer"
                                title="View Code Snippets & Instructions"
                              >
                                <Code2 className="w-3.5 h-3.5" />
                                Code
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenMapping(item)}
                                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-medium transition cursor-pointer"
                                title="Configure Field Mapping"
                              >
                                <Sliders className="w-3.5 h-3.5" />
                                Mapping
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenTest(item)}
                                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-medium transition cursor-pointer"
                                title="Send Test Lead"
                              >
                                <PlayCircle className="w-3.5 h-3.5" />
                                Test
                              </button>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleToggleIntegrationStatus(item)}
                                className="p-1.5 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                                title={isItemActive ? "Disable Integration" : "Activate Integration"}
                              >
                                <Shield className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRotateIntegrationKey(item)}
                                className="p-1.5 rounded-md text-amber-500 hover:text-amber-700 hover:bg-amber-50 transition cursor-pointer"
                                title="Rotate API Key"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteIntegration(item)}
                                className="p-1.5 rounded-md text-rose-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                                title="Deactivate / Delete"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                </div>
              )}
            </div>
          </div>

          {/* Legacy Global Feed Settings Accordion */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left 2 Columns: Main Website Feed Settings */}
          <div className="lg:col-span-2 space-y-6">
            {/* Section A: Website Lead Source Card */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden transition-all">
              <div className="p-6 bg-slate-50/50 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors ${
                      enabled
                        ? "bg-emerald-50 border border-emerald-200/80 text-emerald-600"
                        : "bg-slate-100 border border-slate-200 text-slate-400"
                    }`}
                  >
                    <Globe className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="text-base font-semibold text-slate-900">Website & Webhook Feed</h2>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${
                          enabled
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${enabled ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                        {enabled ? "Active & Receiving" : "Integration Disabled"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Accept leads directly from HTML forms, WordPress, Webflow, or custom backends via REST Webhook.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-4 self-end sm:self-center">
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
                  </label>

                  <button
                    type="button"
                    onClick={() => setWebsiteCardOpen(!websiteCardOpen)}
                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                    title={websiteCardOpen ? "Collapse Section" : "Expand Section"}
                  >
                    {websiteCardOpen ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              {websiteCardOpen && (
                <div className="p-6 space-y-6">
                  {/* Webhook URL */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                        Webhook Endpoint URL
                      </label>
                      <span className="text-xs text-slate-500">Method: HTTP POST</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          readOnly
                          value={webhookUrl}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg py-2.5 px-3.5 text-xs font-mono text-slate-700 select-all focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(webhookUrl, "url")}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-sm transition-all active:scale-95 cursor-pointer"
                      >
                        {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedUrl ? "Copied" : "Copy URL"}
                      </button>
                    </div>
                    <p className="text-xs text-slate-500 mt-1.5">
                      Send JSON with header: <code className="text-slate-700 bg-slate-100 px-1 py-0.5 rounded">x-api-key: [Your API Key]</code>.
                    </p>
                  </div>

                  {/* Integration API Key */}
                  <div className="pt-4 border-t border-slate-100">
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                        Integration API Secret Key
                      </label>
                      {apiKeyLastRotatedAt && (
                        <span className="text-xs text-slate-400">
                          Last rotated: {new Date(apiKeyLastRotatedAt).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          readOnly
                          value={newlyGeneratedKey || apiKeyMasked || "lf_live_••••••••••••••••••••"}
                          className={`w-full border rounded-lg py-2.5 px-3.5 text-xs font-mono select-all focus:outline-none ${
                            newlyGeneratedKey
                              ? "bg-amber-50 border-amber-300 text-amber-900 font-semibold"
                              : "bg-slate-50 border-slate-200 text-slate-700"
                          }`}
                        />
                        {newlyGeneratedKey && (
                          <span className="absolute right-3 top-2.5 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-amber-200 text-amber-800 rounded">
                            Unmasked (Copy Now)
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => copyToClipboard(newlyGeneratedKey || apiKeyMasked, "key")}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-sm transition-all active:scale-95 cursor-pointer"
                      >
                        {copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey ? "Copied" : "Copy Key"}
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowRotateModal(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-rose-200 bg-rose-50/70 hover:bg-rose-100 text-rose-700 text-xs font-medium transition-all active:scale-95 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Rotate Key
                      </button>
                    </div>
                  </div>

                  {/* Automated Staff Assignment */}
                  <div className="pt-4 border-t border-slate-100">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                      Default Assigned Staff Member
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <select
                          value={assignedStaffId}
                          onChange={(e) => setAssignedStaffId(e.target.value)}
                          className="w-full bg-white border border-slate-200 rounded-lg py-2.5 px-3 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                        >
                          <option value="unassigned">Unassigned (Round-Robin Pool)</option>
                          {staffList.map((member) => (
                            <option key={member.id || member._id} value={member.id || member._id}>
                              {member.name} ({member.role})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex items-center text-xs text-slate-500">
                        {assignedStaffId === "unassigned" ? (
                          <span>Leads route to unassigned pool for team claim or round-robin routing.</span>
                        ) : (
                          <span>Leads will be assigned immediately to {assignedStaffName}.</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Duplicate Handling */}
                  <div className="pt-4 border-t border-slate-100">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 mb-2">
                      Duplicate Lead Handling
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className={`p-3 rounded-lg border text-xs cursor-pointer flex items-start gap-3 transition-colors ${
                        duplicateHandling === "reject" ? "bg-indigo-50/60 border-indigo-200 text-indigo-900" : "bg-white border-slate-200 text-slate-700"
                      }`}>
                        <input
                          type="radio"
                          name="duplicateHandling"
                          value="reject"
                          checked={duplicateHandling === "reject"}
                          onChange={(e) => setDuplicateHandling(e.target.value)}
                          className="mt-0.5 text-indigo-600"
                        />
                        <div>
                          <strong className="block font-semibold">Reject Duplicate (Recommended)</strong>
                          <span className="text-[11px] text-slate-500">Returns 409 Conflict if phone or email already exists.</span>
                        </div>
                      </label>
                      <label className={`p-3 rounded-lg border text-xs cursor-pointer flex items-start gap-3 transition-colors ${
                        duplicateHandling === "update" ? "bg-indigo-50/60 border-indigo-200 text-indigo-900" : "bg-white border-slate-200 text-slate-700"
                      }`}>
                        <input
                          type="radio"
                          name="duplicateHandling"
                          value="update"
                          checked={duplicateHandling === "update"}
                          onChange={(e) => setDuplicateHandling(e.target.value)}
                          className="mt-0.5 text-indigo-600"
                        />
                        <div>
                          <strong className="block font-semibold">Update Existing Lead</strong>
                          <span className="text-[11px] text-slate-500">Appends latest submission inquiry note to existing lead.</span>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Section B: Website Snippet, Allowed Origins & Attribution (Phase 22) */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden transition-all">
              <div className="p-6 bg-slate-50/50 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200/80 text-indigo-600 flex items-center justify-center">
                    <Code2 className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="text-base font-semibold text-slate-900">Website Snippet & Allowed Origins</h2>
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium border bg-indigo-50 text-indigo-700 border-indigo-200">
                        Phase 22
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Embed our non-blocking JavaScript snippet to automatically capture leads and UTM attribution from your approved websites.
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* 1. Public Site Key */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                      Public Site Key
                    </label>
                    <span className="text-[11px] text-emerald-600 font-medium">Safe for Browser Embed</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <input
                        type="text"
                        readOnly
                        value={siteKey || "lf_site_••••••••••••••••••••"}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg py-2.5 px-3.5 text-xs font-mono text-slate-800 select-all focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(siteKey, "siteKey")}
                      disabled={!siteKey}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-sm transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                    >
                      {copiedSiteKey ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedSiteKey ? "Copied" : "Copy Key"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRotateSiteKeyModal(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-medium transition-all active:scale-95 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Rotate
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 mt-1.5">
                    Unlike the private API key, the public site key is designed to be public in your HTML. It only accepts submissions matching your authorized origins below.
                  </p>
                </div>

                {/* 2. Allowed Origins Manager */}
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                        Authorized Website Origins (CORS & Ingestion Guard)
                      </label>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Only browser submissions originating from these domains are accepted. Wildcards supported (e.g. <code className="text-slate-700 bg-slate-100 px-1 py-0.5 rounded font-mono">https://*.example.com</code>).
                      </p>
                    </div>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${allowedOrigins.length > 0 ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                      {allowedOrigins.length} {allowedOrigins.length === 1 ? "Origin" : "Origins"} Configured
                    </span>
                  </div>

                  {/* Add origin input */}
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="https://example.com or https://*.example.com"
                        value={newOrigin}
                        onChange={(e) => {
                          setNewOrigin(e.target.value)
                          if (originError) setOriginError("")
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault()
                            handleAddOrigin()
                          }
                        }}
                        className="flex-1 bg-white border border-slate-200 rounded-lg py-2 px-3 text-xs text-slate-800 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddOrigin}
                        className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium shadow-sm transition-all cursor-pointer"
                      >
                        Add Origin
                      </button>
                    </div>
                    {originError && (
                      <p className="text-xs text-rose-600 flex items-center gap-1 mt-1">
                        <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                        {originError}
                      </p>
                    )}
                  </div>

                  {/* List of Origins */}
                  {allowedOrigins.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {allowedOrigins.map((orig, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-800 text-xs font-mono"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                          <span>{orig}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveOrigin(idx)}
                            className="text-slate-400 hover:text-rose-600 ml-1 transition-colors cursor-pointer"
                            title="Remove origin"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3 bg-amber-50 rounded-lg border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <strong>No allowed origins configured.</strong> Public browser snippet submissions will be rejected with HTTP 403 until you add your website&apos;s origin. Server-to-server submissions using your private API key are unaffected.
                      </div>
                    </div>
                  )}
                </div>

                {/* 3. Embeddable Snippet Code */}
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                        HTML Embed Script
                      </label>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Place this snippet before the closing <code className="text-slate-700 bg-slate-100 px-1 py-0.5 rounded font-mono">&lt;/body&gt;</code> tag of your website pages.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(`<script src="${snippetUrl || "/api/integrations/snippet.js"}" data-site-key="${siteKey || ""}" async defer></script>`, "snippet")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium shadow-sm transition-all cursor-pointer"
                    >
                      {copiedSnippet ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedSnippet ? "Copied" : "Copy Tag"}
                    </button>
                  </div>

                  <div className="bg-slate-900 rounded-lg p-3 text-xs font-mono text-emerald-400 overflow-x-auto select-all">
                    {`<script src="${snippetUrl || "/api/integrations/snippet.js"}" data-site-key="${siteKey || ""}" async defer></script>`}
                  </div>

                  <div className="bg-slate-50 p-4 rounded-lg border border-slate-200 space-y-4 text-xs text-slate-600">
                    <div className="font-semibold text-slate-800 flex items-center gap-1.5 text-sm">
                      <Sparkles className="w-4 h-4 text-indigo-600" />
                      Universal Dynamic Website Form SDK Features
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-1">
                        <strong className="text-slate-900 block font-semibold">1. Safe, Explicit Form Selection</strong>
                        <p className="text-[11px] text-slate-500">
                          Add <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-indigo-600">data-leads365-form</code> or class <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-indigo-600">leads365-form</code> to target forms. Excludes passwords, login, search, and checkout forms automatically.
                        </p>
                      </div>

                      <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-1">
                        <strong className="text-slate-900 block font-semibold">2. Dynamic Custom Field Extraction</strong>
                        <p className="text-[11px] text-slate-500">
                          Automatically extracts human-readable labels from <code className="bg-slate-100 px-1 py-0.5 rounded font-mono">&lt;label&gt;</code>, <code className="bg-slate-100 px-1 py-0.5 rounded font-mono">aria-label</code>, or placeholders. Supports text, select, radio, and multi-checkboxes in submission order.
                        </p>
                      </div>

                      <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-1">
                        <strong className="text-slate-900 block font-semibold">3. Built-in Anti-Spam & Concurrency</strong>
                        <p className="text-[11px] text-slate-500">
                          Prevents duplicate submissions via client idempotency keys, locks forms while submitting, and silently filters honeypots and spam bots.
                        </p>
                      </div>

                      <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-1">
                        <strong className="text-slate-900 block font-semibold">4. Multi-Touch Attribution Tracking</strong>
                        <p className="text-[11px] text-slate-500">
                          Captures <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-slate-700">utm_source</code>, <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-slate-700">gclid</code>, <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-slate-700">fbclid</code>, landing page, and referrer with first-touch write-once guarantee.
                        </p>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-200">
                      <span className="font-semibold text-slate-800 block mb-1.5">Universal Form Examples & Usage:</span>
                      <div className="space-y-2">
                        <details className="bg-white p-3 rounded-lg border border-slate-200 cursor-pointer">
                          <summary className="font-semibold text-indigo-700 hover:text-indigo-800 text-xs">
                            Example A: Medical365 Healthcare Form (Multiple Custom Fields & Checkboxes)
                          </summary>
                          <div className="mt-2 text-[11px] font-mono bg-slate-900 text-slate-100 p-3 rounded overflow-x-auto select-all">
{`<!-- Medical365 Dynamic Website Form -->
<form data-leads365-form id="medical-inquiry-form">
  <input type="text" name="first_name" placeholder="First Name" required />
  <input type="text" name="last_name" placeholder="Last Name" required />
  <input type="email" name="work_email" placeholder="Work Email" required />
  <input type="tel" name="phone" placeholder="+1234567890" required />
  <input type="text" name="organization_name" placeholder="Organization Name" />
  
  <label for="facility_type">Facility Type</label>
  <select id="facility_type" name="facility_type">
    <option value="Multi-Specialty Hospital">Multi-Specialty Hospital</option>
    <option value="Diagnostic Center">Diagnostic Center</option>
    <option value="Clinic">Clinic</option>
  </select>

  <label for="bed_count">No. of Beds / Doctors</label>
  <select id="bed_count" name="bed_count">
    <option value="1-50 Beds">1-50 Beds</option>
    <option value="51-200 Beds">51-200 Beds</option>
    <option value="200+ Beds">200+ Beds</option>
  </select>

  <label>Key Challenges</label>
  <input type="checkbox" name="challenges" value="Staff Shortage" /> Staff Shortage
  <input type="checkbox" name="challenges" value="High Wait Times" /> High Wait Times
  <input type="checkbox" name="challenges" value="Billing Discrepancies" /> Billing Discrepancies

  <button type="submit">Request Consultation</button>
</form>`}
                          </div>
                        </details>

                        <details className="bg-white p-3 rounded-lg border border-slate-200 cursor-pointer">
                          <summary className="font-semibold text-indigo-700 hover:text-indigo-800 text-xs">
                            Example B: Simple Service / Furniture Business (Name, Phone, Message)
                          </summary>
                          <div className="mt-2 text-[11px] font-mono bg-slate-900 text-slate-100 p-3 rounded overflow-x-auto select-all">
{`<!-- Simple Contact Form -->
<form class="leads365-form">
  <input type="text" name="name" placeholder="Your Name" required />
  <input type="tel" name="phone" placeholder="Phone Number" required />
  <textarea name="message" placeholder="What furniture pieces are you looking for?"></textarea>
  <button type="submit">Send Message</button>
</form>`}
                          </div>
                        </details>

                        <details className="bg-white p-3 rounded-lg border border-slate-200 cursor-pointer">
                          <summary className="font-semibold text-indigo-700 hover:text-indigo-800 text-xs">
                            Example C: Custom Selector & Headless / SPA Integration
                          </summary>
                          <div className="mt-2 text-[11px] space-y-2">
                            <p className="text-slate-600 font-sans">
                              Target specific forms with <code className="bg-slate-100 px-1 py-0.5 rounded font-mono">data-form-selector</code> on the script tag:
                            </p>
                            <div className="font-mono bg-slate-900 text-slate-100 p-2.5 rounded overflow-x-auto select-all">
{`<script src="${snippetUrl || "/api/integrations/snippet.js"}" 
  data-site-key="${siteKey || ""}" 
  data-form-selector="#custom-form, .quote-form" 
  async defer>
</script>`}
                            </div>
                            <p className="text-slate-600 font-sans pt-1">
                              Or trigger programmatically in React / Next.js / Vue SPAs:
                            </p>
                            <div className="font-mono bg-slate-900 text-slate-100 p-2.5 rounded overflow-x-auto select-all">
{`window.Leads365.capture({
  name: "Dr. Sarah Smith",
  email: "sarah@apexcare.org",
  phone: "+15551234567",
  company: "Apex Care Hospital",
  customFields: [
    { key: "facility_type", label: "Facility Type", value: "Super-Specialty", type: "select" },
    { key: "bed_count", label: "Bed Count", value: "150 Beds", type: "select" }
  ]
});`}
                            </div>
                          </div>
                        </details>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Health & Pipeline Stats */}
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-600" />
                  <h3 className="text-sm font-bold text-slate-900">Website Pipeline Metrics</h3>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                  Live
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Total Received</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">{stats.totalReceived || 0}</div>
                </div>
                <div className="p-3.5 bg-emerald-50/50 rounded-xl border border-emerald-100">
                  <div className="text-[11px] font-medium text-emerald-700 uppercase">Processed</div>
                  <div className="text-2xl font-bold text-emerald-700 mt-1">{stats.totalSuccess || 0}</div>
                </div>
                <div className="p-3.5 bg-rose-50/50 rounded-xl border border-rose-100 col-span-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[11px] font-medium text-rose-700 uppercase">Rejected / Errors</div>
                      <div className="text-xl font-bold text-rose-700 mt-0.5">{stats.totalErrors || 0}</div>
                    </div>
                    {stats.lastErrorMessage && (
                      <span className="text-[10px] text-rose-600 font-mono max-w-[150px] truncate">
                        {stats.lastErrorMessage}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-500 space-y-1.5 pt-2">
                <div className="flex justify-between">
                  <span>Last Ingested:</span>
                  <span className="font-semibold text-slate-700">
                    {stats.lastReceivedAt ? new Date(stats.lastReceivedAt).toLocaleString() : "No events yet"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Last Success:</span>
                  <span className="font-semibold text-emerald-700">
                    {stats.lastSuccessAt ? new Date(stats.lastSuccessAt).toLocaleString() : "—"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* ========================================================
          TAB 2: INDIAMART LEAD MANAGER INTEGRATION (PHASE 13)
      ======================================================== */}
      {activeTab === "indiamart" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-6 bg-amber-50/30 border-b border-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-xl bg-amber-500 text-white flex items-center justify-center font-bold text-lg shadow-sm">
                    IM
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="text-base font-bold text-slate-900">IndiaMART B2B Lead Manager</h2>
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        indiamartData.configured ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"
                      }`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${indiamartData.configured ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                        {indiamartData.configured ? "Connected & Active" : "Not Configured"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Automatically capture incoming buyer inquiries, RFQs, calls, and catalog leads from IndiaMART Lead Manager API v2.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowIndiaMartModal(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
                  >
                    <Key className="w-3.5 h-3.5" />
                    {indiamartData.configured ? "Update Key" : "Connect Now"}
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* Active Connection Summary */}
                {indiamartData.configured ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">GLUSR CRM Key</div>
                        <div className="text-sm font-mono font-bold text-slate-800 mt-0.5">
                          {indiamartData.integration?.crmKeyMasked || "glusr_••••••••••••••••"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Assigned Staff Target</div>
                        <div className="text-sm font-bold text-slate-800 mt-0.5">
                          {indiamartData.integration?.assignedStaffName || "Unassigned (Round-Robin)"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Last Sync Watermark</div>
                        <div className="text-xs font-mono text-slate-700 mt-0.5">
                          {indiamartData.integration?.lastSyncTime
                            ? new Date(indiamartData.integration.lastSyncTime).toLocaleString()
                            : "Awaiting initial sync"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Integration Health</div>
                        <div className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 mt-0.5">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Connected & Polling</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-4 bg-amber-50 rounded-xl border border-amber-200">
                      <div>
                        <div className="text-xs font-bold text-amber-900">Push Webhook Feed (Optional Instant Push)</div>
                        <div className="text-[11px] text-amber-700 mt-0.5">
                          IndiaMART can push real-time inquiries directly to your Leads-365 endpoint:
                        </div>
                        <code className="text-[11px] font-mono text-amber-950 bg-amber-100 px-2 py-0.5 rounded mt-1.5 inline-block select-all">
                          {typeof window !== "undefined" ? `${window.location.origin}/api/integrations/webhooks/indiamart` : "/api/integrations/webhooks/indiamart"}
                        </code>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8 space-y-4">
                    <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
                      <Briefcase className="w-7 h-7" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">Connect your IndiaMART Seller Account</h3>
                      <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                        Generate your glusr_crm_key from the IndiaMART Seller portal to pull real-time verified buyer inquiries directly into Leads-365.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowIndiaMartModal(true)}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-md shadow-amber-200 transition-all cursor-pointer"
                    >
                      <Key className="w-4 h-4" />
                      Configure IndiaMART CRM Key
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Step-by-Step Setup Guide */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Info className="w-4 h-4 text-amber-600" />
                How to Generate Your IndiaMART CRM Key
              </h3>
              <ol className="space-y-3 text-xs text-slate-600 list-decimal list-inside leading-relaxed">
                <li>Log in to your <strong>IndiaMART Seller Portal</strong> (seller.indiamart.com).</li>
                <li>Navigate to <strong>Settings</strong> &rarr; <strong>Lead Manager</strong> &rarr; <strong>CRM Integration</strong>.</li>
                <li>Click <strong>Generate CRM Key</strong> to receive your unique <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-slate-800">glusr_crm_key</code>.</li>
                <li>Copy the key, return to Leads-365, and click <strong>Connect IndiaMART</strong> above.</li>
                <li>Paste the key and save. Inbound B2B buyer leads will now synchronize automatically.</li>
              </ol>
              <div className="p-3 rounded-lg bg-amber-50/70 border border-amber-200/80 text-[11px] text-amber-900 space-y-1">
                <div className="font-semibold">Automatic Per-Inquiry UTM Attribution</div>
                <p>
                  IndiaMART product, subject, enquiry type, and buyer city automatically map to <code className="font-mono">utm_campaign</code>, <code className="font-mono">utm_content</code>, and <code className="font-mono">utm_term</code>. Push webhooks also accept explicit <code className="font-mono">utm_source</code>, <code className="font-mono">utm_medium</code>, <code className="font-mono">utm_campaign</code>, <code className="font-mono">utm_content</code>, <code className="font-mono">utm_term</code>, and <code className="font-mono">utm_id</code> parameters.
                </p>
              </div>
            </div>
          </div>

          {/* IndiaMART Metrics Sidebar */}
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-amber-600" />
                  <h3 className="text-sm font-bold text-slate-900">IndiaMART Ingestion Stats</h3>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  B2B
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Buyer Leads</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">
                    {indiamartData.integration?.stats?.totalReceived || 0}
                  </div>
                </div>
                <div className="p-3.5 bg-emerald-50/50 rounded-xl border border-emerald-100">
                  <div className="text-[11px] font-medium text-emerald-700 uppercase">Imported</div>
                  <div className="text-2xl font-bold text-emerald-700 mt-1">
                    {indiamartData.integration?.stats?.totalSuccess || 0}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 rounded-xl text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Scheduled Polling:</span>
                  <span className="font-semibold text-slate-800">Every 15 minutes</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Status:</span>
                  <span className="font-semibold text-emerald-600">
                    {indiamartData.configured ? "Active Connector" : "Not Active"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleTriggerIndiaMartSync}
                disabled={syncingIndiaMart || !indiamartData.configured}
                className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <RotateCw className={`w-3.5 h-3.5 ${syncingIndiaMart ? "animate-spin" : ""}`} />
                {syncingIndiaMart ? "Synchronizing Leads..." : "Run Immediate Sync"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TAB 3: META (FB & IG) LEAD ADS INTEGRATION (PHASE 12)
      ======================================================== */}
      {activeTab === "meta" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-6 bg-blue-50/30 border-b border-blue-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-lg shadow-sm">
                    <Share2 className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="text-base font-bold text-slate-900">Meta (Facebook & IG) Lead Ads</h2>
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        !metaData.configured
                          ? "bg-slate-200 text-slate-700"
                          : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
                          ? "bg-amber-100 text-amber-800"
                          : "bg-emerald-100 text-emerald-800"
                      }`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${
                          !metaData.configured
                            ? "bg-slate-400"
                            : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
                            ? "bg-amber-500"
                            : "bg-emerald-500 animate-pulse"
                        }`} />
                        {!metaData.configured
                          ? "Not Configured"
                          : (metaData.status === "error" || metaData.reconnectNeeded || !metaData.subscribed)
                          ? "Action Required / Reconnect"
                          : "Connected & Active"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Stream leads in real time from Facebook & Instagram Instant Forms using Meta Webhooks and Graph API.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={openMetaModal}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    {metaData.configured ? "Update Page" : "Connect Page"}
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {metaData.configured ? (
                  <div className="space-y-4">
                    {(metaData.reconnectNeeded || metaData.status === "error" || !metaData.subscribed) && (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <div className="font-bold">Meta Page Connection Needs Attention</div>
                          <div className="text-amber-800">
                            {metaData.reconnectReason || "Page is not subscribed to leadgen events. Reconnect using a valid Page Access Token with leads_retrieval and pages_manage_metadata permissions."}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Connected Page Name</div>
                        <div className="text-sm font-bold text-slate-900 mt-0.5">
                          {metaData.integration?.settings?.pageName || metaData.integration?.name || "Meta Facebook Page"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Page ID</div>
                        <div className="text-sm font-mono text-slate-700 mt-0.5">
                          {metaData.integration?.settings?.pageId || "Configured"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Default Assigned Staff</div>
                        <div className="text-sm font-bold text-slate-800 mt-0.5">
                          {metaData.integration?.assignedStaffName || "Unassigned (Round-Robin)"}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-500 uppercase">Webhook Subscription</div>
                        {metaData.subscribed ? (
                          <div className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 mt-0.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Subscribed to leadgen changes</span>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1 text-xs font-bold text-amber-700 mt-0.5">
                            <AlertCircle className="w-3.5 h-3.5" />
                            <span>Not subscribed to leadgen</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Connected Meta Lead Forms */}
                    <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-bold text-slate-900">
                            Synced Lead Forms ({metaData.integration?.settings?.forms?.length || 0})
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Actual Meta Instant Form IDs fetched from your Facebook Page.
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleRefreshMetaForms}
                          disabled={refreshingMetaForms}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${refreshingMetaForms ? "animate-spin" : ""}`} />
                          {refreshingMetaForms ? "Syncing..." : "Refresh Forms"}
                        </button>
                      </div>
                      {Array.isArray(metaData.integration?.settings?.formDetails) && metaData.integration.settings.formDetails.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {metaData.integration.settings.formDetails.map((f) => (
                            <div key={f.id} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs">
                              <div className="font-semibold text-slate-800 truncate">{f.name || "Lead Form"}</div>
                              <div className="font-mono text-[11px] text-slate-500 mt-0.5">ID: {f.id}</div>
                            </div>
                          ))}
                        </div>
                      ) : Array.isArray(metaData.integration?.settings?.forms) && metaData.integration.settings.forms.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {metaData.integration.settings.forms.map((fid) => (
                            <span key={fid} className="px-2 py-1 bg-white border border-slate-200 rounded-md font-mono text-[11px] text-slate-700">
                              {fid}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-500">
                          No lead forms discovered yet. Click &ldquo;Refresh Forms&rdquo; after creating a Lead Ad form on your Page.
                        </div>
                      )}
                    </div>

                    {/* Backfill / Reconciliation Tool */}
                    <div className="p-4 bg-blue-50/60 rounded-xl border border-blue-200 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-bold text-blue-900">Historical Lead Reconciliation (Backfill)</div>
                          <div className="text-[11px] text-blue-700 mt-0.5">
                            Retrieve any past leads from your Meta lead forms that were missed during server downtime.
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={backfillDays}
                            onChange={(e) => setBackfillDays(Number(e.target.value))}
                            className="bg-white border border-blue-200 rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-800 focus:outline-none"
                          >
                            <option value={7}>Last 7 Days</option>
                            <option value={14}>Last 14 Days</option>
                            <option value={30}>Last 30 Days</option>
                          </select>
                          <button
                            type="button"
                            onClick={handleReconcileMeta}
                            disabled={reconcilingMeta}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                          >
                            <RotateCw className={`w-3.5 h-3.5 ${reconcilingMeta ? "animate-spin" : ""}`} />
                            {reconcilingMeta ? "Reconciling..." : "Run Backfill"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-8 space-y-4">
                    <div className="w-14 h-14 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center mx-auto">
                      <Share2 className="w-7 h-7" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">Connect Facebook & Instagram Lead Ads</h3>
                      <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
                        Connect your Facebook Page Access Token to stream leads from ad forms instantly into your CRM pipeline.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={openMetaModal}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md shadow-blue-200 transition-all cursor-pointer"
                    >
                      <Share2 className="w-4 h-4" />
                      Configure Meta Page Token
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Meta Webhook Endpoint Info */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                Meta Webhooks Callback Configuration
              </h3>
              <p className="text-xs text-slate-600">
                In your Meta App Dashboard &rarr; Webhooks &rarr; Page &rarr; Edit Subscription:
              </p>
              <div className="space-y-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 font-mono text-xs">
                <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
                  <div className="min-w-0 flex-1">
                    <span className="text-slate-400">Callback URL: </span>
                    <span className="font-semibold text-slate-900 select-all break-all">
                      {metaData.webhookUrl || `${API_BASE_URL}/integrations/webhooks/meta`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      copyToClipboard(
                        metaData.webhookUrl || `${API_BASE_URL}/integrations/webhooks/meta`,
                        "metaUrl"
                      )
                    }
                    className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-sans text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedMetaUrl ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedMetaUrl ? "Copied" : "Copy"}</span>
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
                  <div className="min-w-0 flex-1">
                    <span className="text-slate-400">Verify Token: </span>
                    <span className="font-semibold text-slate-900 select-all break-all">
                      {metaData.verifyToken || "leadflow_meta_verify_token_2026"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      copyToClipboard(
                        metaData.verifyToken || "leadflow_meta_verify_token_2026",
                        "metaVerifyToken"
                      )
                    }
                    className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-sans text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    {copiedMetaVerifyToken ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedMetaVerifyToken ? "Copied" : "Copy"}</span>
                  </button>
                </div>
                <div>
                  <span className="text-slate-400">Fields to Subscribe: </span>
                  <span className="font-semibold text-indigo-700">leadgen</span>
                </div>
                <div className="font-sans text-[11px] text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5">
                  <strong>Signature Verification:</strong> Configure your <strong>Meta App Secret</strong> in the Connect Meta modal (or <code className="font-mono">META_APP_SECRET</code> on the server) so incoming <code className="font-mono">X-Hub-Signature-256</code> webhook payloads verify cleanly.
                </div>
              </div>
              <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200/80 text-[11px] text-blue-900 space-y-1">
                <div className="font-semibold">Per-Ad &amp; UTM Attribution Ready</div>
                <p>
                  Every Facebook/Instagram lead automatically captures <code className="font-mono">campaign_name</code> &rarr; <code className="font-mono">utm_campaign</code>, <code className="font-mono">ad_name</code> &rarr; <code className="font-mono">utm_content</code>, <code className="font-mono">adset_name</code> &rarr; <code className="font-mono">utm_term</code>, plus <code className="font-mono">ad_id</code>. Hidden form fields or tracking params named <code className="font-mono">utm_source</code>, <code className="font-mono">utm_medium</code>, <code className="font-mono">utm_campaign</code>, <code className="font-mono">utm_content</code>, <code className="font-mono">utm_term</code>, or <code className="font-mono">utm_id</code> override fallbacks cleanly without cluttering notes.
                </p>
              </div>
            </div>
          </div>

          {/* Meta Ingestion Stats Sidebar */}
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Share2 className="w-4 h-4 text-blue-600" />
                  <h3 className="text-sm font-bold text-slate-900">Meta Ads Metrics</h3>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200">
                  Ads
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Total Received</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">
                    {metaData.integration?.stats?.totalReceived || 0}
                  </div>
                </div>
                <div className="p-3.5 bg-emerald-50/50 rounded-xl border border-emerald-100">
                  <div className="text-[11px] font-medium text-emerald-700 uppercase">Processed</div>
                  <div className="text-2xl font-bold text-emerald-700 mt-1">
                    {metaData.integration?.stats?.totalSuccess || 0}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 rounded-xl text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Pipeline Routing:</span>
                  <span className="font-semibold text-slate-800">Real-Time Webhook</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Duplicate Check:</span>
                  <span className="font-semibold text-slate-800">Auto-Deduplicated</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TAB 3B: OFFICIAL WHATSAPP CLOUD API (CLICK-TO-WHATSAPP ADS & DIRECT REPLY)
      ======================================================== */}
      {activeTab === "whatsapp-cloud" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-6 bg-emerald-50/40 border-b border-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold shadow-sm shrink-0">
                    <MessageSquare className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <h2 className="text-base font-bold text-slate-900">Official WhatsApp Cloud API</h2>
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                          whatsAppCloudData.active
                            ? "bg-emerald-100 text-emerald-800"
                            : whatsAppCloudData.configured
                            ? "bg-amber-100 text-amber-800"
                            : "bg-slate-200 text-slate-700"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            whatsAppCloudData.active
                              ? "bg-emerald-500 animate-pulse"
                              : whatsAppCloudData.configured
                              ? "bg-amber-500"
                              : "bg-slate-400"
                          }`}
                        />
                        {whatsAppCloudData.active
                          ? "Active & Connected"
                          : whatsAppCloudData.configured
                          ? "Paused (Inactive)"
                          : "Not Configured"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Capture Click-to-WhatsApp Ads (<code className="font-mono">msg.referral</code> UTMs) and reply directly from the CRM Lead Detail Drawer.
                    </p>
                  </div>
                </div>

                {whatsAppCloudData.configured && (
                  <button
                    type="button"
                    onClick={handleDisconnectWhatsAppCloud}
                    disabled={disconnectingWhatsAppCloud}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{disconnectingWhatsAppCloud ? "Disconnecting..." : "Disconnect"}</span>
                  </button>
                )}
              </div>

              <div className="p-6 space-y-6">
                {/* Webhook URLs & Verify Token */}
                <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200 font-mono text-xs">
                  <div className="font-sans text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span>Webhook Endpoints &amp; Verification</span>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
                    <div className="min-w-0 flex-1">
                      <span className="text-slate-400">Tenant Webhook URL (Per-Tenant Meta App): </span>
                      <span className="font-semibold text-slate-900 select-all break-all">
                        {whatsAppCloudData.tenantWebhookUrl || `${API_BASE_URL}/integrations/webhooks/whatsapp`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        copyToClipboard(
                          whatsAppCloudData.tenantWebhookUrl || `${API_BASE_URL}/integrations/webhooks/whatsapp`,
                          "waTenantUrl"
                        )
                      }
                      className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-sans text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedWaTenantUrl ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedWaTenantUrl ? "Copied" : "Copy"}</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
                    <div className="min-w-0 flex-1">
                      <span className="text-slate-400">Central Webhook URL (Shared Meta App): </span>
                      <span className="font-semibold text-slate-900 select-all break-all">
                        {whatsAppCloudData.webhookUrl || `${API_BASE_URL}/integrations/webhooks/whatsapp`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        copyToClipboard(
                          whatsAppCloudData.webhookUrl || `${API_BASE_URL}/integrations/webhooks/whatsapp`,
                          "waCloudUrl"
                        )
                      }
                      className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-sans text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedWaCloudUrl ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedWaCloudUrl ? "Copied" : "Copy"}</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap sm:flex-nowrap">
                    <div className="min-w-0 flex-1">
                      <span className="text-slate-400">Verify Token: </span>
                      <span className="font-semibold text-slate-900 select-all break-all">
                        {whatsAppCloudData.verifyToken || "leadflow_whatsapp_verify_token_2026"}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        copyToClipboard(
                          whatsAppCloudData.verifyToken || "leadflow_whatsapp_verify_token_2026",
                          "waVerifyToken"
                        )
                      }
                      className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-sans text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedWaVerifyToken ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedWaVerifyToken ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                </div>

                {/* Credentials Form */}
                <form onSubmit={handleSaveWhatsAppCloud} className="space-y-4 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Phone Number ID <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={whatsAppCloudForm.phoneNumberId}
                        onChange={(e) => setWhatsAppCloudForm({ ...whatsAppCloudForm, phoneNumberId: e.target.value })}
                        placeholder={
                          whatsAppCloudData.phoneNumberIdMasked
                            ? `Configured (${whatsAppCloudData.phoneNumberIdMasked}) — re-enter ID to update`
                            : "e.g. 100609346426745"
                        }
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        WABA ID (Optional)
                      </label>
                      <input
                        type="text"
                        value={whatsAppCloudForm.wabaId}
                        onChange={(e) => setWhatsAppCloudForm({ ...whatsAppCloudForm, wabaId: e.target.value })}
                        placeholder="e.g. 104593847291039"
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Display Phone Number
                      </label>
                      <input
                        type="text"
                        value={whatsAppCloudForm.displayPhoneNumber}
                        onChange={(e) =>
                          setWhatsAppCloudForm({ ...whatsAppCloudForm, displayPhoneNumber: e.target.value })
                        }
                        placeholder="e.g. +91 98765 43210"
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Connection Status
                      </label>
                      <select
                        value={whatsAppCloudForm.status}
                        onChange={(e) => setWhatsAppCloudForm({ ...whatsAppCloudForm, status: e.target.value })}
                        className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                      >
                        <option value="active">Active (Receive &amp; Reply)</option>
                        <option value="inactive">Inactive (Paused)</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Permanent System User Access Token {whatsAppCloudData.hasAccessToken ? `(${whatsAppCloudData.accessTokenMasked})` : ""}
                    </label>
                    <div className="relative">
                      <input
                        type={showWaCloudToken ? "text" : "password"}
                        value={whatsAppCloudForm.accessToken}
                        onChange={(e) => setWhatsAppCloudForm({ ...whatsAppCloudForm, accessToken: e.target.value })}
                        placeholder={
                          whatsAppCloudData.hasAccessToken
                            ? "Configured — leave blank to keep existing encrypted token"
                            : "EAABw... (whatsapp_business_messaging permission)"
                        }
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 pr-10 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowWaCloudToken((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        {showWaCloudToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Meta App Secret (Optional per-tenant override)
                      </label>
                      <div className="relative">
                        <input
                          type={showWaCloudSecret ? "text" : "password"}
                          value={whatsAppCloudForm.appSecret}
                          onChange={(e) => setWhatsAppCloudForm({ ...whatsAppCloudForm, appSecret: e.target.value })}
                          placeholder={
                            whatsAppCloudData.hasAppSecret
                              ? `Configured (${whatsAppCloudData.appSecretMasked})`
                              : "Leave blank to use Central Meta App Secret"
                          }
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 pr-10 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowWaCloudSecret((v) => !v)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          {showWaCloudSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Custom Verify Token (Optional)
                      </label>
                      <input
                        type="text"
                        value={whatsAppCloudForm.verifyToken}
                        onChange={(e) => setWhatsAppCloudForm({ ...whatsAppCloudForm, verifyToken: e.target.value })}
                        placeholder="Leave blank for global verify token"
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="submit"
                      disabled={savingWhatsAppCloud || loadingWhatsAppCloud}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-all disabled:opacity-50 cursor-pointer"
                    >
                      {savingWhatsAppCloud ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>{savingWhatsAppCloud ? "Saving..." : "Save Cloud API Settings"}</span>
                    </button>
                  </div>
                </form>

                {/* CTWA Attribution Callout */}
                <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200/80 text-[11px] text-emerald-950 space-y-1">
                  <div className="font-bold">Click-to-WhatsApp Ads (CTWA) Automatic UTM Attribution</div>
                  <p>
                    Inbound messages triggered from Facebook/Instagram Click-to-WhatsApp ads automatically capture{" "}
                    <code className="font-mono">msg.referral</code> fields: <code className="font-mono">utm_source=&quot;whatsapp_ads&quot;</code>,{" "}
                    <code className="font-mono">utm_medium=&quot;ctwa_ad&quot;</code>, <code className="font-mono">referral.headline</code> &rarr;{" "}
                    <code className="font-mono">utm_campaign</code>, <code className="font-mono">referral.source_id</code> &rarr;{" "}
                    <code className="font-mono">utm_content</code>, and <code className="font-mono">referral.ctwa_clid</code> &rarr;{" "}
                    <code className="font-mono">fbclid</code>, updating repeat ad clicks automatically.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Sidebar Metrics */}
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-emerald-600" />
                  <h3 className="text-sm font-bold text-slate-900">WhatsApp Cloud Metrics</h3>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Cloud API
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Received</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">
                    {whatsAppCloudData.stats?.totalReceived || 0}
                  </div>
                </div>
                <div className="p-3.5 bg-emerald-50/50 rounded-xl border border-emerald-100">
                  <div className="text-[11px] font-medium text-emerald-700 uppercase">Processed / Sent</div>
                  <div className="text-2xl font-bold text-emerald-700 mt-1">
                    {whatsAppCloudData.stats?.totalSuccess || 0}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 rounded-xl text-xs space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Display Number:</span>
                  <span className="font-semibold text-slate-800 truncate">
                    {whatsAppCloudData.displayPhoneNumber || "Not set"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">CRM Direct Replies:</span>
                  <span className={`font-semibold ${whatsAppCloudData.active ? "text-emerald-700" : "text-slate-500"}`}>
                    {whatsAppCloudData.active ? "Enabled in Lead Drawer" : "Mirror Only"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TAB: GOOGLE ADS LEAD FORM WEBHOOK (PHASE 23)
      ======================================================== */}
      {activeTab === "google" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            {/* Header Card */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-6 bg-emerald-50/30 border-b border-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold text-lg shadow-sm">
                    <Code2 className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="text-base font-bold text-slate-900">Google Ads Lead Form Extensions</h2>
                      <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        googleData.configured ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"
                      }`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${googleData.configured ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                        {googleData.configured ? "Connected & Active" : "Not Configured"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Direct server-to-server webhook ingestion for Google Lead Form assets with constant-time HMAC security & automated UTM attribution.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGoogleModal(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition-all cursor-pointer"
                  >
                    <Sliders className="w-3.5 h-3.5" />
                    {googleData.configured ? "Update Settings" : "Enable Ingestion"}
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* One-Time Generated Key Banner if just generated */}
                {newlyGeneratedGoogleKey && (
                  <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-amber-800 font-bold text-sm">
                        <Key className="w-4 h-4 text-amber-600" />
                        <span>New Google Webhook Key Generated — Copy Now</span>
                      </div>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-200 text-amber-900">
                        Shown Once
                      </span>
                    </div>
                    <p className="text-xs text-amber-700">
                      This key will not be displayed in full again. Paste it immediately into your Google Ads Lead Form webhook delivery key field.
                    </p>
                    <div className="flex items-center gap-2 mt-2">
                      <input
                        type="text"
                        readOnly
                        value={newlyGeneratedGoogleKey}
                        className="flex-1 bg-white border border-amber-300 rounded-lg px-3 py-2 text-xs font-mono font-bold text-slate-800 select-all"
                      />
                      <button
                        type="button"
                        onClick={() => copyToClipboard(newlyGeneratedGoogleKey, "googleKey")}
                        className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedGoogleKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedGoogleKey ? "Copied" : "Copy Key"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Webhook Delivery URL */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Globe className="w-3.5 h-3.5 text-emerald-600" />
                      Google Webhook Delivery URL
                    </label>
                    <span className="text-[11px] text-slate-400">Post directly from Google Ads</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={googleData.webhookUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/api/integrations/webhooks/google`}
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-700 select-all"
                    />
                    <button
                      type="button"
                      onClick={() => copyToClipboard(googleData.webhookUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/api/integrations/webhooks/google`, "googleUrl")}
                      className="px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                    >
                      {copiedGoogleUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedGoogleUrl ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                {/* Webhook Secret Key */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Key className="w-3.5 h-3.5 text-emerald-600" />
                      Webhook Key (Shared Secret)
                    </label>
                    {googleData.googleKeyLastRotatedAt && (
                      <span className="text-[11px] text-slate-400">
                        Rotated: {new Date(googleData.googleKeyLastRotatedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-600 flex items-center justify-between">
                      <span>{googleData.googleKeyMasked || "No key generated yet"}</span>
                      <span className="text-[10px] font-semibold text-slate-400 bg-slate-200/60 px-2 py-0.5 rounded">
                        AES-256 Vault
                      </span>
                    </div>
                    {googleData.configured && (
                      <button
                        type="button"
                        onClick={() => setShowRotateGoogleModal(true)}
                        className="px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-amber-600" />
                        Rotate Key
                      </button>
                    )}
                  </div>
                </div>

                {/* Configuration Breakdown */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
                  <div>
                    <div className="text-xs font-semibold text-slate-500 uppercase">Assigned Staff</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">
                      {googleData.googleSource?.assignedStaffName || "Unassigned (Round-Robin Pool)"}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">Incoming Google leads automatically assigned</p>
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-slate-500 uppercase">Duplicate Handling</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5 capitalize">
                      {googleData.googleSource?.duplicateHandling || "update"}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {googleData.googleSource?.duplicateHandling === "reject"
                        ? "Reject repeat submissions"
                        : "Merge & update existing lead activity"}
                    </p>
                  </div>
                </div>

                {/* Setup Guide */}
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center gap-2 font-bold text-xs text-slate-800">
                    <Info className="w-4 h-4 text-emerald-600" />
                    <span>How to configure Webhook Delivery in Google Ads:</span>
                  </div>
                  <div className="p-4 space-y-2 text-xs text-slate-600 leading-relaxed">
                    <p>1. Sign in to your <strong>Google Ads account</strong>.</p>
                    <p>2. In the left navigation menu, click <strong>Ads & assets</strong> &gt; <strong>Assets</strong> &gt; <strong>Lead form</strong>.</p>
                    <p>3. Create a new lead form asset or edit an existing one.</p>
                    <p>4. Expand the <strong>Lead delivery option</strong> section and choose <strong>Manage leads with a webhook</strong>.</p>
                    <p>5. Copy and paste the <strong>Google Webhook Delivery URL</strong> and your <strong>Webhook Key</strong> from above.</p>
                    <p>6. Click <strong>Send test data</strong> in Google Ads to verify the connection. Our endpoint will respond with HTTP 200 without creating junk CRM leads.</p>
                    <div className="mt-2 p-3 rounded-lg bg-emerald-50/70 border border-emerald-200/80 text-[11px] text-emerald-900">
                      <strong>Per-Ad UTM Tracking:</strong> Maps <code className="font-mono">campaign_name</code> / <code className="font-mono">campaign_id</code> &rarr; <code className="font-mono">utm_campaign</code>, <code className="font-mono">creative_id</code> &rarr; <code className="font-mono">utm_content</code>, <code className="font-mono">adgroup_id</code> &rarr; <code className="font-mono">utm_term</code>, and extracts explicit <code className="font-mono">utm_source</code>, <code className="font-mono">utm_medium</code>, <code className="font-mono">utm_campaign</code>, <code className="font-mono">utm_content</code>, <code className="font-mono">utm_term</code>, and <code className="font-mono">utm_id</code> from query params, body, or form columns cleanly.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-5">
              <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Code2 className="w-4 h-4 text-emerald-600" />
                  <h3 className="text-sm font-bold text-slate-900">Google Ingestion Stats</h3>
                </div>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                  Real-time
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Total Received</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">
                    {googleData.stats?.totalReceived || 0}
                  </div>
                </div>
                <div className="p-3.5 bg-emerald-50/50 rounded-xl border border-emerald-100">
                  <div className="text-[11px] font-medium text-emerald-700 uppercase">Processed</div>
                  <div className="text-2xl font-bold text-emerald-700 mt-1">
                    {googleData.stats?.totalSuccess || 0}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 rounded-xl text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Security Mode:</span>
                  <span className="font-semibold text-emerald-700">HMAC Timing-Safe</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">UTM Attribution:</span>
                  <span className="font-semibold text-slate-800">google / cpc</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Last Delivery:</span>
                  <span className="font-semibold text-slate-700">
                    {googleData.stats?.lastReceivedAt
                      ? new Date(googleData.stats.lastReceivedAt).toLocaleString()
                      : "Never"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleSendGoogleTest}
                disabled={testingGoogle || !googleData.configured}
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Send className={`w-3.5 h-3.5 ${testingGoogle ? "animate-spin" : ""}`} />
                {testingGoogle ? "Dispatching Test..." : "Send Test Google Lead"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TAB 4: GENERIC CONNECTOR (ZAPIER, MAKE, N8N, PABBLY) (PHASE 24)
      ======================================================== */}
      {activeTab === "generic" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left 2 Columns: Connector Configuration & Recipes */}
          <div className="lg:col-span-2 space-y-6">
            {/* Section A: Inbound Feed Endpoint & Security */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-6 bg-slate-50/50 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-violet-600 animate-pulse" />
                    <h2 className="text-base font-bold text-slate-900">
                      Generic Automation Connector (Zapier, Make, n8n, Pabbly)
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Ingest leads from any automation platform, form builder, or webhook forwarder with unified deduplication, assignment, and attribution.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
                      genericData.status === "active"
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : "bg-slate-100 text-slate-600 border border-slate-200"
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {genericData.status === "active" ? "Connector Active" : "Connector Disabled"}
                  </span>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* One-Time Rotated Key Banner */}
                {newlyGeneratedGenericKey && (
                  <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-3">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-2 text-amber-800 font-bold text-sm">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>New Connector API Key Generated — Copy Now</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setNewlyGeneratedGenericKey(null)}
                        className="text-amber-500 hover:text-amber-700 text-xs font-medium cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                    <p className="text-xs text-amber-700">
                      This raw API key is displayed <strong>only once</strong> for security. Update your Zapier, Make, or n8n workflow headers immediately.
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={newlyGeneratedGenericKey}
                        className="flex-1 bg-white border border-amber-300 rounded-lg px-3 py-2 text-xs font-mono font-bold text-slate-800 select-all"
                      />
                      <button
                        type="button"
                        onClick={() => copyToClipboard(newlyGeneratedGenericKey, "genericKey")}
                        className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold transition-all shadow-sm cursor-pointer"
                      >
                        {copiedGenericKey ? "Copied!" : "Copy Key"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Webhook Intake URL */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Globe className="w-3.5 h-3.5 text-violet-600" />
                      Inbound Webhook Intake URL
                    </label>
                    <span className="text-[11px] text-slate-400">Target for POST requests</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={genericData.webhookUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/api/integrations/webhooks/generic`}
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-700 select-all"
                    />
                    <button
                      type="button"
                      onClick={() => copyToClipboard(genericData.webhookUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/api/integrations/webhooks/generic`, "genericUrl")}
                      className="px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                    >
                      {copiedGenericUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedGenericUrl ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>

                {/* API Key */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Key className="w-3.5 h-3.5 text-violet-600" />
                      Connector API Key (Secret)
                    </label>
                    <span className="text-[11px] text-slate-400">Pass in &apos;x-api-key&apos; header</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={genericData.apiKeyMasked || "gen_live_••••••••••••••••••••••••"}
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-mono text-slate-600 select-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRotateGenericModal(true)}
                      className="px-3 py-2.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Rotate Key
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Authenticates webhook delivery securely.</span>
                    <span>
                      Last rotated:{" "}
                      {genericData.apiKeyLastRotatedAt
                        ? new Date(genericData.apiKeyLastRotatedAt).toLocaleDateString()
                        : "Initial Setup"}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Section B: Integration Recipes (Zapier, Make, n8n, Pabbly, cURL) */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Code2 className="w-4 h-4 text-violet-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Integration Setup Guides & Recipes
                  </h3>
                </div>

                {/* Platform Selector Buttons */}
                <div className="flex items-center gap-1 bg-white p-1 rounded-lg border border-slate-200">
                  {["zapier", "make", "n8n", "pabbly", "curl"].map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveGenericRecipeTab(tab)}
                      className={`px-3 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer capitalize ${
                        activeGenericRecipeTab === tab
                          ? "bg-violet-600 text-white shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {tab === "curl" ? "cURL" : tab}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-6">
                {activeGenericRecipeTab === "zapier" && (
                  <div className="space-y-4 text-xs text-slate-600 leading-relaxed">
                    <div className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      Zapier Setup (Webhooks by Zapier)
                    </div>
                    <ol className="list-decimal pl-5 space-y-2">
                      <li>Create a new Zap with any trigger (e.g., <strong>Facebook Lead Ads</strong>, <strong>Typeform</strong>, or <strong>Google Forms</strong>).</li>
                      <li>Add an Action: choose <strong>Webhooks by Zapier</strong> &rarr; event: <strong>POST</strong>.</li>
                      <li>Set <strong>URL</strong> to your Inbound Intake URL above.</li>
                      <li>Set <strong>Payload Type</strong> to <code>json</code>.</li>
                      <li>Map your lead fields in the <strong>Data</strong> section: <code>name</code>, <code>email</code>, <code>phone</code>, <code>company</code>, <code>message</code>.</li>
                      <li>In <strong>Headers</strong>, add: <code>x-api-key</code> with your secret API key.</li>
                    </ol>
                  </div>
                )}

                {activeGenericRecipeTab === "make" && (
                  <div className="space-y-4 text-xs text-slate-600 leading-relaxed">
                    <div className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-purple-500" />
                      Make.com (Integromat) Setup
                    </div>
                    <ol className="list-decimal pl-5 space-y-2">
                      <li>Add an <strong>HTTP</strong> module to your scenario &rarr; select <strong>Make a request</strong>.</li>
                      <li>Set <strong>URL</strong> to your Intake URL.</li>
                      <li>Set <strong>Method</strong> to <code>POST</code>.</li>
                      <li>In <strong>Headers</strong>, add <code>x-api-key: [Your API Key]</code> and <code>Content-Type: application/json</code>.</li>
                      <li>Set <strong>Body type</strong> to <code>Raw</code> &rarr; <strong>Content type</strong> to <code>JSON (application/json)</code>.</li>
                      <li>Provide JSON with <code>name</code>, <code>email</code>, <code>phone</code>, <code>company</code>, and <code>source: &quot;Make.com&quot;</code>.</li>
                    </ol>
                  </div>
                )}

                {activeGenericRecipeTab === "n8n" && (
                  <div className="space-y-4 text-xs text-slate-600 leading-relaxed">
                    <div className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-rose-500" />
                      n8n (Self-Hosted / Cloud) Setup
                    </div>
                    <ol className="list-decimal pl-5 space-y-2">
                      <li>Add an <strong>HTTP Request</strong> node to your workflow.</li>
                      <li>Set <strong>Method</strong> to <code>POST</code>.</li>
                      <li>Set <strong>URL</strong> to your Intake URL.</li>
                      <li>Under <strong>Authentication</strong>, choose <strong>Generic Credential Type</strong> &rarr; <strong>Header Auth</strong> (Name: <code>x-api-key</code>).</li>
                      <li>Set <strong>Send Body</strong> to <code>true</code> &rarr; <strong>Specify Body</strong> as <code>JSON</code>.</li>
                      <li>Pass mapped node parameters into the JSON body.</li>
                    </ol>
                  </div>
                )}

                {activeGenericRecipeTab === "pabbly" && (
                  <div className="space-y-4 text-xs text-slate-600 leading-relaxed">
                    <div className="font-semibold text-slate-900 text-sm flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-blue-500" />
                      Pabbly Connect Setup
                    </div>
                    <ol className="list-decimal pl-5 space-y-2">
                      <li>Choose action step <strong>API by Pabbly</strong> &rarr; action event <strong>Execute API Request</strong>.</li>
                      <li>Action Type: <strong>POST</strong>.</li>
                      <li>API Endpoint URL: Your Inbound Intake URL.</li>
                      <li>Headers: key <code>x-api-key</code> with your API key.</li>
                      <li>Payload Type: <code>JSON</code>. Set Request Data with your lead attributes.</li>
                    </ol>
                  </div>
                )}

                {activeGenericRecipeTab === "curl" && (
                  <div className="space-y-3">
                    <div className="font-semibold text-slate-900 text-xs">Test Terminal Command:</div>
                    <pre className="p-3 bg-slate-900 text-emerald-400 rounded-lg text-[11px] font-mono overflow-x-auto select-all">
{`curl -X POST "${genericData.webhookUrl || `${API_BASE_URL}/integrations/webhooks/generic`}" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${newlyGeneratedGenericKey || genericData.apiKeyMasked || "YOUR_API_KEY"}" \\
  -d '{
    "name": "Rohit Verma",
    "email": "rohit@example.in",
    "phone": "+91 98765 43210",
    "company": "Apex Diagnostics",
    "source": "Zapier",
    "message": "Interested in diagnostic equipment demo."
  }'`}
                    </pre>
                  </div>
                )}
              </div>
            </div>

            {/* Section C: Field Mapping Reference */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Supported Inbound Field Names</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Our intelligent normalizer automatically recognizes any of these standard naming conventions:
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border border-slate-200 rounded-lg">
                  <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">CRM Field</th>
                      <th className="py-2.5 px-3">Accepted Inbound Keys</th>
                      <th className="py-2.5 px-3">Requirement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">Name</td>
                      <td className="py-2 px-3 font-mono text-[11px]">name, full_name, fullName, or first_name + last_name</td>
                      <td className="py-2 px-3 text-emerald-600 font-medium">Auto-fallback</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">Email</td>
                      <td className="py-2 px-3 font-mono text-[11px]">email, email_address, emailAddress, work_email</td>
                      <td className="py-2 px-3 text-slate-600">Email or Phone required</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">Phone</td>
                      <td className="py-2 px-3 font-mono text-[11px]">phone, phone_number, mobile, mobile_number, tel</td>
                      <td className="py-2 px-3 text-slate-600">Normalized to E.164</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">Company</td>
                      <td className="py-2 px-3 font-mono text-[11px]">company, company_name, organization, org</td>
                      <td className="py-2 px-3 text-slate-400">Optional</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">City / Location</td>
                      <td className="py-2 px-3 font-mono text-[11px]">city, location, town</td>
                      <td className="py-2 px-3 text-slate-400">Optional</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">Attribution</td>
                      <td className="py-2 px-3 font-mono text-[11px]">utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, ad_name, ad_id, adset_name, gclid, fbclid</td>
                      <td className="py-2 px-3 text-slate-400">Query or Body (Stripped from notes)</td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 font-semibold text-slate-900">Custom Fields</td>
                      <td className="py-2 px-3 font-mono text-[11px]">Any other parameters (e.g. budget, requirement)</td>
                      <td className="py-2 px-3 text-slate-600">Saved in metadata & notes</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Right Column: Status & Operational Controls */}
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-6">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Sliders className="w-4 h-4 text-violet-600" />
                Connector Configuration
              </h3>

              <div className="space-y-4 text-xs">
                <div>
                  <div className="text-slate-500 font-medium mb-1">Assigned Agent</div>
                  <div className="font-semibold text-slate-800 bg-slate-50 p-2.5 rounded-lg border border-slate-100 flex items-center justify-between">
                    <span>{genericData.assignedStaffName || "Unassigned"}</span>
                    <button
                      type="button"
                      onClick={() => setShowGenericModal(true)}
                      className="text-violet-600 hover:text-violet-800 font-bold text-[11px] cursor-pointer"
                    >
                      Change
                    </button>
                  </div>
                </div>

                <div>
                  <div className="text-slate-500 font-medium mb-1">Duplicate Lead Policy</div>
                  <div className="font-semibold text-slate-800 bg-slate-50 p-2.5 rounded-lg border border-slate-100 flex items-center justify-between">
                    <span className="capitalize">{genericData.duplicateHandling || "update"}</span>
                    <button
                      type="button"
                      onClick={() => setShowGenericModal(true)}
                      className="text-violet-600 hover:text-violet-800 font-bold text-[11px] cursor-pointer"
                    >
                      Change
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">
                    {genericData.duplicateHandling === "update"
                      ? "Appends new inquiries to the existing lead timeline."
                      : "Rejects repeat submissions to avoid duplicates."}
                  </p>
                </div>
              </div>

              {/* Statistics */}
              <div className="grid grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-100">
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Received</div>
                  <div className="text-2xl font-bold text-slate-900 mt-1">
                    {genericData.stats?.totalReceived || 0}
                  </div>
                </div>
                <div className="p-3.5 bg-violet-50/50 rounded-xl border border-violet-100">
                  <div className="text-[11px] font-medium text-violet-700 uppercase">Processed</div>
                  <div className="text-2xl font-bold text-violet-700 mt-1">
                    {genericData.stats?.totalSuccess || 0}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 rounded-xl text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Security Mode:</span>
                  <span className="font-semibold text-violet-700">SHA-256 Constant-Time</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Tenant Isolation:</span>
                  <span className="font-semibold text-emerald-700">Strict Ambient Context</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Last Delivery:</span>
                  <span className="font-semibold text-slate-700">
                    {genericData.stats?.lastReceivedAt
                      ? new Date(genericData.stats.lastReceivedAt).toLocaleString()
                      : "Never"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleSendGenericTest}
                disabled={testingGeneric || genericData.status !== "active"}
                className="w-full py-2.5 px-4 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Send className={`w-3.5 h-3.5 ${testingGeneric ? "animate-spin" : ""}`} />
                {testingGeneric ? "Dispatching Test Lead..." : "Send Test Inbound Lead"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TABS: DIRECTORY LEAD FEEDS (JUSTDIAL, 99ACRES, HOUSING.COM, YELLOW PAGES)
      ======================================================== */}
      {["justdial", "99acres", "housing", "yellowpages"].includes(activeTab) && (
        <DirectoryIntegrationPanel
          provider={activeTab}
          statusData={directoryData[activeTab]}
          loading={Boolean(loadingDirectory[activeTab])}
          staffList={staffList}
          teamsList={teamsList}
          workspacesList={workspacesList}
          onRefresh={async () => {
            await Promise.allSettled([loadDirectoryStatus(activeTab), loadEvents()])
          }}
        />
      )}

      {/* ========================================================
          TAB 5: INTEGRATION EVENT LEDGER & AUDIT (PHASE 11)
      ======================================================== */}
      {activeTab === "events" && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/60">
            <div>
              <h2 className="text-base font-bold text-slate-900">Append-Only Integration Event Ledger</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Immutable audit trail of all webhook intakes, signatures, idempotency deduplication and replay states.
              </p>
            </div>

            <div className="flex items-center gap-3">
              <select
                value={eventSourceFilter}
                onChange={(e) => setEventSourceFilter(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-700 focus:outline-none"
              >
                <option value="all">All Sources</option>
                <option value="Website">Website Form</option>
                <option value="IndiaMART">IndiaMART</option>
                <option value="Facebook">Meta / Facebook</option>
                <option value="Google Ads">Google Ads</option>
                <option value="Generic">Zapier / Make / Generic</option>
                <option value="Justdial">Justdial</option>
                <option value="99acres">99acres</option>
                <option value="Housing.com">Housing.com</option>
                <option value="Yellow Pages">Yellow Pages</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                  <th className="py-3 px-4">Event ID</th>
                  <th className="py-3 px-4">Source</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Idempotency Key</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingEvents ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      <RefreshCw className="w-5 h-5 animate-spin mx-auto text-indigo-600 mb-2" />
                      Loading event ledger...
                    </td>
                  </tr>
                ) : events.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      No integration events recorded yet. Submit a test lead or configure a webhook.
                    </td>
                  </tr>
                ) : (
                  events.map((evt) => (
                    <tr key={evt._id || evt.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 font-mono font-semibold text-slate-700 select-all">
                        {(evt._id || evt.id)?.substring(0, 10)}...
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getEventSourceBadgeClass(evt)}`}>
                          {evt.source || evt.integrationType || "Webhook"}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${getEventStatusBadgeClass(evt.status)}`}>
                          {evt.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500">
                        {evt.createdAt ? new Date(evt.createdAt).toLocaleString() : "—"}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600 select-all truncate max-w-[180px]">
                        {evt.idempotencyKey || "—"}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedEvent(evt)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-all cursor-pointer mr-1.5"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Inspect</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReplayEvent(evt._id || evt.id)}
                          disabled={replayingEventId === (evt._id || evt.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-100 hover:bg-indigo-50 hover:text-indigo-600 text-slate-700 text-xs font-semibold transition-all disabled:opacity-50 cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          <span>Replay</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: CONNECT INDIAMART (PHASE 13)
      ======================================================== */}
      {showIndiaMartModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center font-bold text-sm">
                  IM
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect IndiaMART CRM Key</h3>
                  <p className="text-xs text-slate-500">Encrypted with AES-256-GCM in backend vault</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowIndiaMartModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConnectIndiaMartSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  IndiaMART glusr_crm_key <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={indiaMartForm.crmKey}
                  onChange={(e) => setIndiaMartForm({ ...indiaMartForm, crmKey: e.target.value })}
                  placeholder="Paste your GLUSR CRM Key here"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Registered Mobile Number (Optional)
                </label>
                <input
                  type="text"
                  value={indiaMartForm.mobileNumber}
                  onChange={(e) => setIndiaMartForm({ ...indiaMartForm, mobileNumber: e.target.value })}
                  placeholder="e.g. 9876543210"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Default Assigned Staff Member
                </label>
                <select
                  value={indiaMartForm.assignedStaffId}
                  onChange={(e) => setIndiaMartForm({ ...indiaMartForm, assignedStaffId: e.target.value })}
                  className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                >
                  <option value="unassigned">Unassigned (Round-Robin Pool)</option>
                  {staffList.map((m) => (
                    <option key={m.id || m._id} value={m.id || m._id}>
                      {m.name} ({m.role})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowIndiaMartModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connectingIndiaMart}
                  className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow-sm transition-all disabled:opacity-50 cursor-pointer"
                >
                  {connectingIndiaMart ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-white" /> : <Check className="w-3.5 h-3.5 text-white" />}
                  Connect & Verify
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: CONNECT META LEAD ADS (PHASE 12)
      ======================================================== */}
      {showMetaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center">
                  <Share2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Connect Meta Facebook Page</h3>
                  <p className="text-xs text-slate-500">Subscribe Page to leadgen webhook updates</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMetaModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConnectMetaSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Facebook Page ID <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={metaForm.pageId}
                  onChange={(e) => setMetaForm({ ...metaForm, pageId: e.target.value })}
                  placeholder="e.g. 104829104819028"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Page Name (Optional)
                </label>
                <input
                  type="text"
                  value={metaForm.pageName}
                  onChange={(e) => setMetaForm({ ...metaForm, pageName: e.target.value })}
                  placeholder="e.g. Medical 365 Official"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Page Access Token <span className="text-rose-500">*</span>
                </label>
                <input
                  type="password"
                  required
                  value={metaForm.pageAccessToken}
                  onChange={(e) => setMetaForm({ ...metaForm, pageAccessToken: e.target.value })}
                  placeholder="EAABw..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  Page Access Token for this Page (must not be a User Access Token) with leads_retrieval &amp; pages_manage_metadata permissions.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Meta App Secret (Recommended for Signature Validation)
                </label>
                <input
                  type="password"
                  value={metaForm.appSecret}
                  onChange={(e) => setMetaForm({ ...metaForm, appSecret: e.target.value })}
                  placeholder="Leave blank to use server META_APP_SECRET"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  Required to verify incoming <code className="font-mono">X-Hub-Signature-256</code> Meta webhook signatures unless <code className="font-mono">META_APP_SECRET</code> is set on the server.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Default Assigned Staff Member
                </label>
                <select
                  value={metaForm.assignedStaffId}
                  onChange={(e) => setMetaForm({ ...metaForm, assignedStaffId: e.target.value })}
                  className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                >
                  <option value="unassigned">Unassigned (Round-Robin Pool)</option>
                  {staffList.map((m) => (
                    <option key={m.id || m._id} value={m.id || m._id}>
                      {m.name} ({m.role})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowMetaModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connectingMeta}
                  className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-all disabled:opacity-50 cursor-pointer"
                >
                  {connectingMeta ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-white" /> : <Check className="w-3.5 h-3.5 text-white" />}
                  Connect Page
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: ROTATE WEBSITE API KEY
      ======================================================== */}
      {showRotateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-lg font-bold text-slate-900">Rotate Integration API Key?</h3>
              <p className="text-sm text-slate-500 mt-2">
                Rotating this API key will <strong>immediately revoke the previous key</strong>. Any external forms or webhooks using the old key will stop receiving leads until updated.
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowRotateModal(false)}
                disabled={rotating}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>

              <button
                type="button"
                onClick={async () => {
                  await handleRotateKey()
                  setShowRotateModal(false)
                }}
                disabled={rotating}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
              >
                {rotating ? <RefreshCw className="w-4 h-4 animate-spin text-white" /> : null}
                Yes, Rotate Key
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: ROTATE PUBLIC SITE KEY (PHASE 22)
      ======================================================== */}
      {showRotateSiteKeyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-100 text-amber-600 flex items-center justify-center mx-auto">
              <RefreshCw className="w-6 h-6" />
            </div>

            <div className="text-center">
              <h3 className="text-lg font-bold text-slate-900">Rotate Public Site Key?</h3>
              <p className="text-sm text-slate-500 mt-2">
                Rotating this site key will immediately revoke the old site key. You will need to update the <code className="text-slate-800 bg-slate-100 px-1 py-0.5 rounded font-mono">data-site-key</code> attribute on your website pages.
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowRotateSiteKeyModal(false)}
                disabled={rotatingSiteKey}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>

              <button
                type="button"
                onClick={handleRotateSiteKey}
                disabled={rotatingSiteKey}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
              >
                {rotatingSiteKey ? <RefreshCw className="w-4 h-4 animate-spin text-white" /> : null}
                Yes, Rotate Site Key
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: CONFIGURE GOOGLE ADS SETTINGS (PHASE 23)
      ======================================================== */}
      {showGoogleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold text-sm">
                  <Code2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Google Ads Integration Settings</h3>
                  <p className="text-xs text-slate-500">Configure assignment & duplicate handling</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGoogleModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConnectGoogleSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Default Assigned Staff Member
                </label>
                <select
                  value={googleForm.assignedStaffId}
                  onChange={(e) => setGoogleForm({ ...googleForm, assignedStaffId: e.target.value })}
                  className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                >
                  <option value="unassigned">Unassigned (Round-Robin Pool)</option>
                  {staffList.map((m) => (
                    <option key={m.id || m._id} value={m.id || m._id}>
                      {m.name} ({m.role})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Duplicate Submission Handling
                </label>
                <div className="space-y-2 pt-1">
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="radio"
                      name="googleDuplicate"
                      value="update"
                      checked={googleForm.duplicateHandling === "update"}
                      onChange={() => setGoogleForm({ ...googleForm, duplicateHandling: "update" })}
                      className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                    />
                    <div>
                      <span className="font-semibold text-slate-800">Update Existing Lead (Recommended)</span>
                      <p className="text-[11px] text-slate-500">
                        Append new inquiry details to timeline and update last contact timestamp.
                      </p>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="radio"
                      name="googleDuplicate"
                      value="reject"
                      checked={googleForm.duplicateHandling === "reject"}
                      onChange={() => setGoogleForm({ ...googleForm, duplicateHandling: "reject" })}
                      className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                    />
                    <div>
                      <span className="font-semibold text-slate-800">Reject Duplicate</span>
                      <p className="text-[11px] text-slate-500">
                        Do not create new lead or modify existing record if contact details already exist.
                      </p>
                    </div>
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowGoogleModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGoogle}
                  className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-sm transition-all disabled:opacity-50 cursor-pointer"
                >
                  {savingGoogle ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-white" /> : <Check className="w-3.5 h-3.5 text-white" />}
                  Save Configuration
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: ROTATE GOOGLE WEBHOOK KEY (PHASE 23)
      ======================================================== */}
      {showRotateGoogleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Rotate Google Webhook Key?</h3>
                <p className="text-xs text-slate-500">Immediate key revocation</p>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Rotating your Google Webhook Key will <strong>immediately invalidate</strong> the current key. Any webhook deliveries from Google Ads using the old key will fail with HTTP 401 until you paste the new key into Google Ads.
            </p>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowRotateGoogleModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRotateGoogleKey}
                disabled={rotatingGoogleKey}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
              >
                {rotatingGoogleKey ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-white" /> : null}
                Yes, Rotate Key Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: TEST LEAD RESULTS
      ======================================================== */}
      {showTestResultModal && testResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Diagnostic Test Result</h3>
                  <p className="text-xs text-slate-500">Pipeline verification passed</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTestResultModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Integration Status:</span>
                <span className="font-semibold text-emerald-700">Online & Enabled</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Assigned Staff Target:</span>
                <span className="font-semibold text-slate-800">{testResult.validationResults?.assignedStaff}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Form Rule Check:</span>
                <span className="font-semibold text-emerald-700">Accepted</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Domain Spam Filter:</span>
                <span className="font-semibold text-emerald-700">Passed</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Duplicate Handling Rule:</span>
                <span className="font-semibold text-slate-800 capitalize">
                  {testResult.validationResults?.duplicateHandling}
                </span>
              </div>
            </div>

            {testResult.createdRealLead ? (
              <div className="p-3.5 bg-emerald-50 rounded-xl border border-emerald-200 text-xs text-emerald-800 space-y-2">
                <div className="font-bold flex items-center gap-1.5 text-emerald-950">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>Real Lead Created in CRM Database!</span>
                </div>
                <p className="text-emerald-800">
                  This lead has been saved in your CRM account. You can view, edit, and call this lead immediately on the Leads page.
                </p>
                <div className="pt-1">
                  <Link
                    href="/leads"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium text-xs shadow-xs transition"
                  >
                    <span>View in Leads</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            ) : (
              <div className="p-3.5 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900 space-y-2.5">
                <div className="font-semibold flex items-center gap-1.5 text-amber-950">
                  <Info className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>Notice: Diagnostic Simulation Mode</span>
                </div>
                <p className="text-amber-800 leading-relaxed">
                  This diagnostic test checked your integration health <strong>without saving dummy records</strong> to your leads table.
                </p>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => handleSendTestLead(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg font-medium text-xs shadow-xs transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create as Real Lead in CRM Now</span>
                </button>
              </div>
            )}

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowTestResultModal(false)}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: CONFIGURE GENERIC CONNECTOR (PHASE 24)
      ======================================================== */}
      {showGenericModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-violet-50 text-violet-600 flex items-center justify-center">
                  <Sliders className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Configure Generic Connector</h3>
                  <p className="text-xs text-slate-500">Automation ingestion preferences</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGenericModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConnectGenericSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Default Assigned Staff Member
                </label>
                <select
                  value={genericForm.assignedStaffId}
                  onChange={(e) => setGenericForm({ ...genericForm, assignedStaffId: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-600"
                >
                  <option value="unassigned">Unassigned (Pool)</option>
                  {staffList.map((s) => (
                    <option key={s._id || s.id} value={s._id || s.id}>
                      {s.name} ({s.email})
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  All inbound automation leads without explicit assignee will be assigned to this user.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Duplicate Lead Policy
                </label>
                <select
                  value={genericForm.duplicateHandling}
                  onChange={(e) => setGenericForm({ ...genericForm, duplicateHandling: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-600"
                >
                  <option value="update">Update Existing Lead (Append Inquiry to Timeline Note)</option>
                  <option value="reject">Reject Duplicate (Return HTTP 409 Conflict)</option>
                  <option value="allow">Allow Duplicate (Create Separate Record)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Connector Status
                </label>
                <select
                  value={genericForm.status}
                  onChange={(e) => setGenericForm({ ...genericForm, status: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-600"
                >
                  <option value="active">Active (Accepting Inbound Leads)</option>
                  <option value="inactive">Inactive (Reject With HTTP 403 Forbidden)</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowGenericModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGeneric}
                  className="px-5 py-2 text-xs font-bold text-white bg-violet-600 hover:bg-violet-700 rounded-lg shadow-sm transition-all cursor-pointer flex items-center gap-1.5"
                >
                  {savingGeneric && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  Save Configuration
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: ROTATE GENERIC CONNECTOR KEY (PHASE 24)
      ======================================================== */}
      {showRotateGenericModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Rotate Generic Connector Key?</h3>
                <p className="text-xs text-slate-500">Security credential regeneration</p>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Rotating your connector key will <strong>immediately invalidate</strong> the previous key. Any Zapier, Make, or n8n workflow currently dispatching leads with the old key will fail authentication until updated with the new key.
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowRotateGenericModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRotateGenericKey}
                disabled={rotatingGenericKey}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-sm transition-all cursor-pointer flex items-center gap-1.5"
              >
                {rotatingGenericKey && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                Yes, Rotate Key Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: INSPECT INTEGRATION EVENT (PHASE 26)
      ======================================================== */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 flex-shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-sm">
                  <Eye className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Integration Event Inspector</h3>
                  <p className="text-xs text-slate-500 font-mono">
                    ID: {selectedEvent._id || selectedEvent.id}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEvent(null)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Event Metadata Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 p-3 rounded-xl border border-slate-200/80 flex-shrink-0">
              <div>
                <span className="text-slate-500 block">Source</span>
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border mt-0.5 ${getEventSourceBadgeClass(selectedEvent)}`}>
                  {selectedEvent.source || selectedEvent.integrationType || "Webhook"}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Status</span>
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-bold uppercase tracking-wider text-[10px] mt-0.5 ${getEventStatusBadgeClass(selectedEvent.status)}`}>
                  {selectedEvent.status}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">HTTP Code</span>
                <span className="font-mono font-semibold text-slate-800">{selectedEvent.httpStatus || 200}</span>
              </div>
              <div>
                <span className="text-slate-500 block">Created At</span>
                <span className="text-slate-700">
                  {selectedEvent.createdAt ? new Date(selectedEvent.createdAt).toLocaleTimeString() : "—"}
                </span>
              </div>
            </div>

            {/* Idempotency Key */}
            <div className="flex-shrink-0">
              <label className="text-xs font-semibold text-slate-600 mb-1 block">Idempotency Key</label>
              <div className="font-mono text-xs bg-slate-100 px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 select-all truncate">
                {selectedEvent.idempotencyKey || "None (non-deduplicated)"}
              </div>
            </div>

            {/* Scrubbed Payload Viewer */}
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-semibold text-slate-600">
                  Scrubbed Payload (Vault Redacted)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const json = JSON.stringify(selectedEvent.rawPayload || selectedEvent.normalizedPayload || {}, null, 2)
                    navigator.clipboard.writeText(json)
                    setCopiedEventPayload(true)
                    setTimeout(() => setCopiedEventPayload(false), 2000)
                    toast.success("Payload copied to clipboard")
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-700 cursor-pointer"
                >
                  {copiedEventPayload ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedEventPayload ? "Copied!" : "Copy JSON"}</span>
                </button>
              </div>
              <pre className="flex-1 bg-slate-900 text-slate-100 p-3.5 rounded-xl text-xs font-mono overflow-auto max-h-60 border border-slate-800 selection:bg-indigo-500 selection:text-white">
                {JSON.stringify(selectedEvent.rawPayload || selectedEvent.normalizedPayload || {}, null, 2)}
              </pre>
            </div>

            {/* Result / Error Details */}
            {selectedEvent.errorMessage && (
              <div className="bg-rose-50 border border-rose-200 p-3 rounded-xl text-xs text-rose-700 flex-shrink-0">
                <strong>Error details:</strong> {selectedEvent.errorMessage}
              </div>
            )}

            {/* Modal Footer Actions */}
            <div className="flex items-center justify-between pt-3 border-t border-slate-100 flex-shrink-0">
              <span className="text-[11px] text-slate-400">
                Tenant isolation enforced &bull; Append-only audit
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedEvent(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await handleReplayEvent(selectedEvent._id || selectedEvent.id)
                    setSelectedEvent(null)
                  }}
                  disabled={replayingEventId === (selectedEvent._id || selectedEvent.id)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-50"
                >
                  {replayingEventId === (selectedEvent._id || selectedEvent.id) ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  Replay Event
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 1: ADD WEBSITE INTEGRATION
      ======================================================== */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
                  <Globe className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Add New Website Integration</h3>
                  <p className="text-xs text-slate-500">Configure incoming lead feed from your website or app</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {createdIntegrationCredentials ? (
              <div className="mt-5 space-y-4">
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs">
                  <div className="flex items-center gap-2 font-bold mb-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    Integration Created Successfully!
                  </div>
                  <p>Save your credentials now. Your private API key will not be shown again.</p>
                </div>

                {createdIntegrationCredentials.rawApiKey && (
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-slate-700">Private API Key (Save Securely)</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={createdIntegrationCredentials.rawApiKey}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs font-mono text-slate-800"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(createdIntegrationCredentials.rawApiKey)
                          toast.success("API key copied!")
                        }}
                        className="px-3 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-medium cursor-pointer"
                      >
                        Copy
                      </button>
                    </div>
                  </div>
                )}

                {createdIntegrationCredentials.siteKey && (
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-slate-700">Public Site Key (For HTML/JS Forms)</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={createdIntegrationCredentials.siteKey}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs font-mono text-slate-800"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(createdIntegrationCredentials.siteKey)
                          toast.success("Site key copied!")
                        }}
                        className="px-3 py-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium cursor-pointer"
                      >
                        Copy
                      </button>
                    </div>
                  </div>
                )}

                <div className="pt-4 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreateModal(false)
                      setCreatedIntegrationCredentials(null)
                    }}
                    className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer"
                  >
                    Done & View Integrations
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateIntegration} className="mt-5 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Integration Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Main Company Website"
                    value={createForm.name}
                    onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                    className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Platform Type *</label>
                  <select
                    value={createForm.type}
                    onChange={(e) => setCreateForm({ ...createForm, type: e.target.value })}
                    className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none capitalize"
                  >
                    <option value="wordpress">WordPress (Elementor / CF7 / WPForms / PHP)</option>
                    <option value="html">HTML / JavaScript Static Form</option>
                    <option value="php">PHP Website (cURL / Backend)</option>
                    <option value="react">React Website / Component</option>
                    <option value="nextjs">Next.js (App Router / Server Action)</option>
                    <option value="webhook">Custom Webhook / External API</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Website Domain</label>
                    <input
                      type="text"
                      placeholder="e.g. mycompany.com"
                      value={createForm.websiteDomain}
                      onChange={(e) => setCreateForm({ ...createForm, websiteDomain: e.target.value })}
                      className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Lead Source Label</label>
                    <input
                      type="text"
                      placeholder="e.g. WordPress, Landing Page"
                      value={createForm.leadSource}
                      onChange={(e) => setCreateForm({ ...createForm, leadSource: e.target.value })}
                      className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Allowed Origins (for public browser forms)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="https://mycompany.com&#10;http://localhost:3000"
                    value={createForm.allowedOrigins}
                    onChange={(e) => setCreateForm({ ...createForm, allowedOrigins: e.target.value })}
                    className="w-full border border-slate-200 rounded-lg p-2.5 text-xs font-mono focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">Separate origins by commas or newlines</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Default Lead Status</label>
                    <select
                      value={createForm.defaultStatus}
                      onChange={(e) => setCreateForm({ ...createForm, defaultStatus: e.target.value })}
                      className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    >
                      <option value="New">New</option>
                      <option value="Engaged">Engaged</option>
                      <option value="Qualified">Qualified</option>
                      <option value="Proposal Sent">Proposal Sent</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Assign Incoming Leads To</label>
                    <select
                      value={createForm.assignedStaffId}
                      onChange={(e) => setCreateForm({ ...createForm, assignedStaffId: e.target.value })}
                      className="w-full border border-slate-200 rounded-lg p-2.5 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    >
                      <option value="unassigned">Unassigned (Queue)</option>
                      {staffList.map((s) => (
                        <option key={s.id || s._id} value={s.id || s._id}>
                          {s.name} ({s.email})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="pt-4 flex items-center justify-end gap-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(false)}
                    className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creatingIntegration}
                    className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer"
                  >
                    {creatingIntegration ? "Creating..." : "Create Integration"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 2: CODE SNIPPETS & SETUP INSTRUCTIONS
      ======================================================== */}
      {showSnippetsModal && selectedIntegration && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
                  <Code2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Integration Setup & Code Snippets</h3>
                  <p className="text-xs text-slate-500">
                    {selectedIntegration.name} ({selectedIntegration.type})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSnippetsModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Platform Selector Tabs inside Snippets Modal */}
            <ScrollableTabs
              className="pt-4 border-b border-slate-100 shrink-0"
              scrollClassName="gap-1.5 pb-2"
              ariaLabel="Integration snippet platforms"
            >
              {[
                { id: "universal", label: "Universal Form SDK (Recommended)" },
                { id: "wordpress", label: "WordPress" },
                { id: "html", label: "HTML / JS" },
                { id: "php", label: "PHP Backend" },
                { id: "react", label: "React" },
                { id: "nextjs", label: "Next.js" },
                { id: "webhook", label: "Custom Webhook" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSnippetTab(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeSnippetTab === tab.id
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 hover:bg-slate-200 text-slate-700"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </ScrollableTabs>

            {/* Code & Instructions Content */}
            <div className="flex-1 overflow-y-auto py-4 space-y-4">
              {loadingSnippets ? (
                <div className="py-16 text-center text-slate-400 text-xs flex items-center justify-center gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Generating integration code...
                </div>
              ) : integrationSnippets ? (
                <>
                  {activeSnippetTab === "universal" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-indigo-50 border border-indigo-200 rounded-xl text-indigo-950 space-y-2">
                        <strong className="block font-bold">Universal Dynamic Form Integration</strong>
                        <p className="text-[11px] leading-relaxed">
                          Embed one lightweight script tag into your website pages. It dynamically discovers all form inputs, extracts human-readable labels from form labels or placeholders, preserves submission order, and transmits standard contact details and custom fields without hardcoding!
                        </p>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-800">1. Embed Script Tag (Before &lt;/body&gt;)</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.universal?.scriptTag || "")
                              toast.success("Script tag copied!")
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            Copy Tag
                          </button>
                        </div>
                        <pre className="bg-slate-900 text-emerald-400 p-3.5 rounded-xl font-mono text-[11px] overflow-x-auto select-all">
                          {integrationSnippets.universal?.scriptTag}
                        </pre>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-800">2. Medical365 Multi-Field Form Example</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.universal?.medicalExample || "")
                              toast.success("Medical365 form HTML copied!")
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            Copy HTML
                          </button>
                        </div>
                        <pre className="bg-slate-900 text-slate-200 p-3.5 rounded-xl font-mono text-[11px] overflow-x-auto select-all">
                          {integrationSnippets.universal?.medicalExample}
                        </pre>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-800">3. Simple Form Example</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.universal?.simpleExample || "")
                              toast.success("Simple form HTML copied!")
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            Copy HTML
                          </button>
                        </div>
                        <pre className="bg-slate-900 text-slate-200 p-3.5 rounded-xl font-mono text-[11px] overflow-x-auto select-all">
                          {integrationSnippets.universal?.simpleExample}
                        </pre>
                      </div>
                    </div>
                  )}

                  {activeSnippetTab === "wordpress" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-1">
                        <div className="font-bold text-slate-900">WordPress Webhook URL</div>
                        <div className="font-mono text-indigo-600 select-all">{integrationSnippets.wordpress?.webhookUrl}</div>
                        {selectedIntegration.siteKey && (
                          <div className="font-mono text-slate-500 pt-1">Site Key: {selectedIntegration.siteKey}</div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div className="font-bold text-slate-900">Elementor Form Instructions</div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] whitespace-pre-wrap">
                          {integrationSnippets.wordpress?.elementorInstructions}
                        </pre>
                      </div>

                      <div className="space-y-2">
                        <div className="font-bold text-slate-900">Contact Form 7 / WPForms Instructions</div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] whitespace-pre-wrap">
                          {integrationSnippets.wordpress?.cf7WebhookInstructions}
                        </pre>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">Custom PHP Hook (functions.php)</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.wordpress?.customPhpHook || "")
                              toast.success("PHP hook code copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy PHP Hook
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.wordpress?.customPhpHook}
                        </pre>
                      </div>
                    </div>
                  )}

                  {activeSnippetTab === "html" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-800">
                        <strong>Anti-Bot Honeypot Included:</strong> The form snippet below includes a hidden honeypot trap field (<code>_hp_trap</code>) to silently discard spam bot submissions without annoying CAPTCHAs.
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">HTML Form & JavaScript Snippet</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.html?.htmlForm || "")
                              toast.success("HTML code copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy HTML Form
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.html?.htmlForm}
                        </pre>
                      </div>
                    </div>
                  )}

                  {activeSnippetTab === "php" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800">
                        <strong>HMAC-SHA256 & Timestamp Protection:</strong> This server-to-server PHP script securely signs every payload with an HMAC-SHA256 signature and attaches timestamp and idempotency headers to guarantee authenticity and prevent replay attacks.
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">Production-Ready PHP Integration Script</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.php?.serverScript || "")
                              toast.success("PHP script copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy PHP Script
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.php?.serverScript}
                        </pre>
                      </div>
                    </div>
                  )}

                  {activeSnippetTab === "react" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-xl text-blue-950 space-y-1.5">
                        <div className="font-bold flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 text-blue-600" />
                          <span>Browser Authentication &amp; Domain Allowlisting</span>
                        </div>
                        <p className="text-[11px] leading-relaxed">
                          Browser SPAs authenticate using the public <strong>Site Key ({selectedIntegration.siteKey})</strong>.
                          Ensure your website domain (e.g. <code>https://yourdomain.com</code>) is added to <strong>Allowed Origins</strong> in integration settings.
                          Private API keys are never exposed in browser bundles.
                        </p>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">React LeadCaptureForm Component</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.react?.component || "")
                              toast.success("React component copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy React Component
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.react?.component}
                        </pre>
                      </div>
                    </div>
                  )}

                  {activeSnippetTab === "nextjs" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-indigo-50 border border-indigo-200 rounded-xl text-indigo-900">
                        <strong>Environment Variable Security:</strong> Private API keys are strictly kept on the server inside <code>.env.local</code>. The client browser only calls your internal <code>/api/contact</code> route.
                      </div>

                      <div className="space-y-2">
                        <div className="font-bold text-slate-900">1. .env.local Configuration</div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.nextjs?.envExample}
                        </pre>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">2. App Router Server Route (app/api/contact/route.js)</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.nextjs?.routeHandler || "")
                              toast.success("Route handler copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy Server Handler
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.nextjs?.routeHandler}
                        </pre>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">3. Client Form Component (app/components/ContactForm.jsx)</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.nextjs?.clientComponent || "")
                              toast.success("Client form copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy Client Form
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.nextjs?.clientComponent}
                        </pre>
                      </div>
                    </div>
                  )}

                  {activeSnippetTab === "webhook" && (
                    <div className="space-y-4 text-xs text-slate-700">
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-1">
                        <div className="font-bold text-slate-900">Webhook Endpoint URL</div>
                        <div className="font-mono text-indigo-600 select-all">{integrationSnippets.webhook?.webhookUrl}</div>
                        <div className="text-[11px] text-slate-500 pt-1">HTTP Method: POST | Content-Type: application/json</div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">cURL Example</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(integrationSnippets.webhook?.curlExample || "")
                              toast.success("cURL command copied!")
                            }}
                            className="text-indigo-600 hover:text-indigo-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Copy cURL
                          </button>
                        </div>
                        <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg font-mono text-[11px] overflow-x-auto">
                          {integrationSnippets.webhook?.curlExample}
                        </pre>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="py-8 text-center text-slate-500 text-xs">Could not load snippets</div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setShowSnippetsModal(false)}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 3: FIELD MAPPING CONFIGURATION
      ======================================================== */}
      {showMappingModal && selectedIntegration && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150 max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
                  <Sliders className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="text-base font-bold text-slate-900">Integration Field Mapping</h3>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                      {selectedIntegration.type?.toUpperCase()}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Map incoming website form fields to standard CRM fields &amp; custom attributes for {selectedIntegration.name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMappingModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto py-4 space-y-4 text-xs">
              {/* Conflict Error Alert */}
              {mappingConflictError && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start space-x-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="font-bold block">Mapping Conflict Detected</span>
                    <span className="text-[11px] leading-relaxed block">{mappingConflictError}</span>
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 bg-slate-50 rounded-xl border border-slate-200 text-slate-600 text-[11px]">
                <p>
                  Incoming form fields map to standard CRM properties or custom fields. Custom fields are automatically saved in{" "}
                  <code className="font-mono font-bold text-indigo-700">lead.metadata.customFields</code>.
                </p>
                <Link
                  href="/settings/custom-fields"
                  target="_blank"
                  className="inline-flex items-center space-x-1 text-indigo-600 hover:text-indigo-800 font-semibold shrink-0 cursor-pointer"
                >
                  <span>Configure Custom Fields</span>
                  <ExternalLink className="w-3 h-3" />
                </Link>
              </div>

              {/* Table / Row mapping manager */}
              <div className="overflow-x-auto">
                <div className="space-y-2 min-w-[620px]">
                  <div className="grid grid-cols-12 gap-2 text-[10px] font-bold text-slate-400 uppercase tracking-wider px-2">
                  <div className="col-span-3">Website Form Field</div>
                  <div className="col-span-1 text-center"></div>
                  <div className="col-span-3">CRM Target Field</div>
                  <div className="col-span-2">Transform</div>
                  <div className="col-span-2">Default Value</div>
                  <div className="col-span-1 text-right">Req.</div>
                </div>

                {editingMappings.map((map, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-12 gap-2 items-center p-2.5 bg-slate-50/70 hover:bg-slate-50 rounded-xl border border-slate-200 transition"
                  >
                    {/* Source Field Input */}
                    <div className="col-span-3">
                      <input
                        type="text"
                        placeholder="e.g. your-name or budget"
                        value={map.sourceField}
                        onChange={(e) => {
                          const copy = [...editingMappings]
                          copy[idx].sourceField = e.target.value
                          setEditingMappings(copy)
                          setMappingConflictError("")
                        }}
                        className="w-full border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs bg-white font-mono focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      />
                    </div>

                    {/* Arrow */}
                    <div className="col-span-1 flex justify-center text-slate-400">
                      <ArrowRight className="w-4 h-4" />
                    </div>

                    {/* Target Field Select */}
                    <div className="col-span-3">
                      <select
                        value={map.targetField}
                        onChange={(e) => {
                          const copy = [...editingMappings]
                          copy[idx].targetField = e.target.value
                          setEditingMappings(copy)
                          setMappingConflictError("")
                        }}
                        className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white text-slate-800 font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                      >
                        <option value="">-- Select CRM Target --</option>
                        <optgroup label="Standard CRM Fields">
                          <option value="name">Lead Name (name)</option>
                          <option value="email">Email Address (email)</option>
                          <option value="phone">Phone Number (phone)</option>
                          <option value="company">Company Name (company)</option>
                          <option value="message">Message / Inquiry (message)</option>
                          <option value="formId">Form ID (formId)</option>
                          <option value="landingPage">Landing Page (landingPage)</option>
                          <option value="source">Lead Source (source)</option>
                        </optgroup>
                        {tenantCustomFields.length > 0 && (
                          <optgroup label="Tenant Custom Fields">
                            {tenantCustomFields.map((cf) => (
                              <option key={cf.id || cf._id} value={cf.name}>
                                {cf.label} ({cf.name}) [{cf.type}]
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>

                    {/* Transform */}
                    <div className="col-span-2">
                      <select
                        value={map.transform || "none"}
                        onChange={(e) => {
                          const copy = [...editingMappings]
                          copy[idx].transform = e.target.value
                          setEditingMappings(copy)
                        }}
                        className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white text-slate-700 focus:outline-none cursor-pointer"
                      >
                        <option value="none">No transform</option>
                        <option value="trim">Trim</option>
                        <option value="lowercase">Lowercase</option>
                        <option value="uppercase">Uppercase</option>
                        <option value="phone_e164">Phone E.164</option>
                      </select>
                    </div>

                    {/* Default Fallback Value */}
                    <div className="col-span-2">
                      <input
                        type="text"
                        placeholder="Fallback"
                        value={map.defaultValue || ""}
                        onChange={(e) => {
                          const copy = [...editingMappings]
                          copy[idx].defaultValue = e.target.value
                          setEditingMappings(copy)
                        }}
                        className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-xs bg-white text-slate-700 focus:outline-none"
                      />
                    </div>

                    {/* Required Checkbox & Remove */}
                    <div className="col-span-1 flex items-center justify-end space-x-1">
                      <input
                        type="checkbox"
                        checked={Boolean(map.required)}
                        onChange={(e) => {
                          const copy = [...editingMappings]
                          copy[idx].required = e.target.checked
                          setEditingMappings(copy)
                        }}
                        title="Mark as required field (rejects if missing)"
                        className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMappings(editingMappings.filter((_, i) => i !== idx))
                          setMappingConflictError("")
                        }}
                        className="p-1 text-slate-400 hover:text-rose-600 rounded transition cursor-pointer"
                        title="Remove mapping"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingMappings([
                      ...editingMappings,
                      { sourceField: "", targetField: "", transform: "trim", defaultValue: "", required: false },
                    ])
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-dashed border-indigo-300 text-indigo-600 hover:bg-indigo-50 text-xs font-semibold transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Field Mapping Rule</span>
                </button>

                {loadingCustomFields && (
                  <span className="text-[11px] text-slate-400 flex items-center gap-1">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    <span>Syncing custom fields...</span>
                  </span>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="text-slate-400 text-[11px]">
                {editingMappings.length} mappings configured
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowMappingModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingMappings}
                  onClick={handleSaveMapping}
                  className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer flex items-center space-x-1.5"
                >
                  {savingMappings && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{savingMappings ? "Saving Mappings..." : "Save Field Mappings"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 4: TEST INTEGRATION SIMULATION
      ======================================================== */}
      {showTestModal && selectedIntegration && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
                  <PlayCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Test Website Integration</h3>
                  <p className="text-xs text-slate-500">Simulate incoming lead payload for {selectedIntegration.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto py-4 space-y-4">
              <div className="flex items-center gap-2.5 p-3 bg-amber-50/80 border border-amber-200 rounded-xl text-xs text-amber-900">
                <input
                  type="checkbox"
                  id="saveRealLead"
                  checked={saveAsRealLead}
                  onChange={(e) => setSaveAsRealLead(e.target.checked)}
                  className="rounded border-amber-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer"
                />
                <label htmlFor="saveRealLead" className="cursor-pointer font-medium select-none">
                  Save as real lead in CRM database (immediately appears on <Link href="/leads" className="font-bold underline text-indigo-600">/leads</Link>)
                </label>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Test JSON Payload</label>
                <textarea
                  rows={7}
                  value={testPayloadText}
                  onChange={(e) => setTestPayloadText(e.target.value)}
                  className="w-full border border-slate-200 rounded-lg p-3 text-xs font-mono bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {integrationTestResult && (
                <div className="space-y-3">
                  {integrationTestResult.createdRealLead || saveAsRealLead ? (
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span className="font-semibold">Real lead created in CRM! Check your Leads page.</span>
                      </div>
                      <Link
                        href="/leads"
                        className="inline-flex items-center gap-1 font-bold text-emerald-700 hover:text-emerald-900 underline"
                      >
                        <span>Open Leads</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  ) : (
                    <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-800 flex items-start gap-2">
                      <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                      <span>
                        <strong>Simulation Mode:</strong> This pipeline check was successful without writing dummy records to your CRM database. Check the box above if you want to create an actual lead in your CRM table.
                      </span>
                    </div>
                  )}

                  <div className="p-4 bg-slate-900 text-slate-100 rounded-xl space-y-2 text-xs">
                    <div className="flex items-center justify-between text-emerald-400 font-bold">
                      <span>Result Payload</span>
                      <span>HTTP 200 OK</span>
                    </div>
                    <pre className="text-[11px] text-slate-300 font-mono overflow-x-auto whitespace-pre-wrap">
                      {JSON.stringify(integrationTestResult, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-medium cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                disabled={testingIntegration}
                onClick={handleRunTest}
                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer"
              >
                {testingIntegration
                  ? (saveAsRealLead ? "Creating Real Lead..." : "Sending Simulation...")
                  : (saveAsRealLead ? "Create Real Lead in CRM" : "Send Test Lead (Simulate)")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL: WHATSAPP QR SYNC (FREE BAILEYS LINK)
      ======================================================== */}
      {showWhatsAppQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="p-5 bg-gradient-to-r from-emerald-600 to-teal-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/10 backdrop-blur-xs flex items-center justify-center text-white font-bold">
                  <QrCode className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">Link WhatsApp via QR</h3>
                  <p className="text-xs text-emerald-100 mt-0.5">
                    Free Multi-Tenant WhatsApp Web Mirror
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeWhatsAppQrModal}
                className="text-white/80 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-5">
              {whatsAppQrData.status === "connected" ? (
                <div className="text-center py-6 space-y-4">
                  <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center shadow-inner">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <div>
                    <h4 className="text-base font-bold text-slate-900">WhatsApp Connected!</h4>
                    <p className="text-xs text-slate-500 mt-1">
                      Paired with <strong className="text-slate-800">{whatsAppQrData.phoneNumber}</strong> {whatsAppQrData.pushName ? `(${whatsAppQrData.pushName})` : ""}
                    </p>
                    <p className="text-xs text-emerald-700 bg-emerald-50 rounded-lg p-2.5 mt-3 border border-emerald-100">
                      Incoming customer messages and phone-sent messages are now automatically synced into CRM Leads in real-time.
                    </p>
                  </div>
                  <div className="pt-2 flex justify-center gap-3">
                    <button
                      type="button"
                      onClick={closeWhatsAppQrModal}
                      className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all cursor-pointer"
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectWhatsAppQr}
                      disabled={disconnectingWhatsAppQr}
                      className="px-4 py-2 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
                    >
                      Disconnect Device
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Instructions */}
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs text-slate-700 space-y-2">
                    <div className="font-bold text-slate-900 flex items-center gap-1.5">
                      <Smartphone className="w-4 h-4 text-emerald-600" />
                      <span>Follow these steps on your phone:</span>
                    </div>
                    <ol className="list-decimal list-inside space-y-1 text-[11px] text-slate-600 pl-1 leading-relaxed">
                      <li>Open <strong>WhatsApp</strong> or <strong>WhatsApp Business</strong> on your phone</li>
                      <li>Tap <strong>Settings</strong> (iPhone) or <strong>Menu &gt; Linked Devices</strong> (Android)</li>
                      <li>Tap <strong>Link a Device</strong> and point your camera at this QR code</li>
                    </ol>
                  </div>

                  {/* QR Code Container */}
                  <div className="flex flex-col items-center justify-center p-4 bg-slate-50/50 rounded-xl border border-slate-200">
                    {whatsAppQrData.qrDataUrl ? (
                      <div className="p-3 bg-white rounded-xl shadow-md border border-slate-200 relative group">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={whatsAppQrData.qrDataUrl}
                          alt="WhatsApp Link QR Code"
                          className="w-60 h-60 object-contain rounded-lg"
                        />
                      </div>
                    ) : whatsAppQrData.status === "reconnecting" ? (
                      <div className="w-60 h-60 flex flex-col items-center justify-center space-y-3 p-4 text-center bg-amber-50/70 rounded-xl border border-dashed border-amber-300">
                        <RefreshCw className="w-8 h-8 animate-spin text-amber-600" />
                        <p className="text-xs font-bold text-amber-900">Reconnecting Paired Session</p>
                        <p className="text-[11px] text-amber-700 leading-snug">
                          Preserving your credentials for <strong>{whatsAppQrData.phoneNumber || "your phone"}</strong> and retrying automatically...
                        </p>
                      </div>
                    ) : !connectingWhatsAppQr &&
                      (whatsAppQrData.status === "failed" || Boolean(whatsAppQrData.lastError)) ? (
                      <div className="w-60 h-60 flex flex-col items-center justify-center space-y-2.5 p-4 text-center bg-rose-50/70 rounded-xl border border-dashed border-rose-300">
                        <AlertCircle className="w-8 h-8 text-rose-500" />
                        <p className="text-xs font-bold text-rose-800">
                          {whatsAppQrData.phoneNumber ? "Connection Paused" : "QR Generation Failed"}
                        </p>
                        <p className="text-[11px] text-rose-600 leading-snug">
                          {whatsAppQrData.phoneNumber ? (
                            <>Click <strong>Reconnect</strong> or <strong>Regenerate QR</strong> below to resume syncing.</>
                          ) : (
                            <>Click <strong>Regenerate QR</strong> below to reset session credentials and generate a fresh QR code.</>
                          )}
                        </p>
                      </div>
                    ) : (
                      <div className="w-60 h-60 flex flex-col items-center justify-center space-y-3 bg-white rounded-xl border border-dashed border-slate-300">
                        <RefreshCw className="w-8 h-8 animate-spin text-emerald-600" />
                        <span className="text-xs text-slate-500 font-medium">Generating WhatsApp QR code...</span>
                      </div>
                    )}

                    {(whatsAppQrData.qrDataUrl ||
                      connectingWhatsAppQr ||
                      (whatsAppQrData.status !== "failed" && !whatsAppQrData.lastError)) && (
                      <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                        <span>Auto-detecting scan... Keep this window open</span>
                      </div>
                    )}
                  </div>

                  {whatsAppQrData.lastError && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{whatsAppQrData.lastError}</span>
                    </div>
                  )}

                  {/* Footer buttons */}
                  <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => handleConnectWhatsAppQr(true)}
                      disabled={connectingWhatsAppQr}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${connectingWhatsAppQr ? "animate-spin" : ""}`} />
                      <span>{connectingWhatsAppQr ? "Regenerating..." : "Regenerate QR"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={closeWhatsAppQrModal}
                      className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-all cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  )
}
