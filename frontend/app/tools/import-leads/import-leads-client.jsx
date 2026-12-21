"use client"

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react"
import Link from "next/link"
import { toast } from "react-hot-toast"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import {
  UploadCloud,
  FileSpreadsheet,
  FileJson,
  FileText,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  XCircle,
  ChevronRight,
  LayoutDashboard,
  Users,
  Download,
  RefreshCw,
  Building2,
  ShieldAlert,
  Check,
  Sparkles,
  Trash2,
  Layers,
  Plus,
  Sliders,
  X,
  Lock,
} from "lucide-react"

const WORKFLOW_STEPS = [
  { id: 1, title: "Upload File", subtitle: "CSV, Excel, or JSON" },
  { id: 2, title: "Map Columns", subtitle: "Match Lead schema" },
  { id: 3, title: "Preview & Validate", subtitle: "Check errors & duplicates" },
  { id: 4, title: "Confirm Import", subtitle: "Review scope & rules" },
  { id: 5, title: "Import Results", subtitle: "Progress & summary" },
]

const EXECUTE_BATCH_SIZE = 50
const PREVIEW_CHUNK_SIZE = 1000

function escapeCsvCell(val) {
  const str = String(val ?? "")
  const safe = /^[=+\-@\t\r]/.test(str) && !/^\+\d[\d\s().-]+$/.test(str) ? `'${str}` : str
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

function downloadCsvFile(filename, headers, rows) {
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => r.map(escapeCsvCell).join(",")),
  ]
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

function downloadSampleTemplate(format = "csv") {
  if (format === "json") {
    const sample = [
      {
        "Full Name": "Aarav Sharma",
        "Email Address": "aarav.sharma@example.com",
        Phone: "+91 98765 43210",
        Company: "Apex Clinics Pvt Ltd",
        City: "Mumbai",
        Source: "Trade Show",
        Status: "New",
        Notes: "Requested product demo for 3 clinics",
      },
      {
        "Full Name": "Priya Nair",
        "Email Address": "priya.nair@example.com",
        Phone: "9811122233",
        Company: "Horizon Logistics",
        City: "Bengaluru",
        Source: "Referral",
        Status: "Engaged",
        Notes: "Interested in annual plan",
      },
    ]
    const blob = new Blob([JSON.stringify(sample, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "leads-import-template.json"
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    return
  }

  downloadCsvFile(
    "leads-import-template.csv",
    ["Full Name", "Email Address", "Phone", "Company", "City", "Source", "Status", "Notes"],
    [
      ["Aarav Sharma", "aarav.sharma@example.com", "+91 98765 43210", "Apex Clinics Pvt Ltd", "Mumbai", "Trade Show", "New", "Requested product demo"],
      ["Priya Nair", "priya.nair@example.com", "9811122233", "Horizon Logistics", "Bengaluru", "Referral", "Engaged", "Interested in annual plan"],
    ],
  )
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 KB"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export default function ImportLeadsClient() {
  const { user, activeWorkspace, hasPermission } = useAuth()

  const canImportLeads =
    typeof hasPermission === "function"
      ? hasPermission("leads.create") || hasPermission("leads.import")
      : true

  const fileInputRef = useRef(null)

  const [step, setStep] = useState(1)
  const [configLoading, setConfigLoading] = useState(true)
  const [configError, setConfigError] = useState(null)
  const [importConfig, setImportConfig] = useState({
    supportedFields: [],
    customFields: [],
    limits: { maxFileBytes: 10 * 1024 * 1024, maxRows: 5000, supportedExtensions: [".csv", ".xlsx", ".xls", ".json"] },
    scope: { mode: "standalone", workspaceId: null, workspaceName: null, workspaceModeEnabled: false, canChooseWorkspace: false, availableWorkspaces: [] },
  })

  // Step 1: Upload state
  const [isDragging, setIsDragging] = useState(false)
  const [parsingFile, setParsingFile] = useState(false)
  const [parseError, setParseError] = useState(null)
  const [uploadedFileMeta, setUploadedFileMeta] = useState(null)
  const [parsedHeaders, setParsedHeaders] = useState([])
  const [parsedRows, setParsedRows] = useState([])
  const [sampleRows, setSampleRows] = useState([])
  const [nestedColumnMeta, setNestedColumnMeta] = useState({})
  const [nestedJsonInfo, setNestedJsonInfo] = useState(null)

  // Step 2: Mapping & options
  const [columnMapping, setColumnMapping] = useState({})
  const [columnSuggestions, setColumnSuggestions] = useState({})
  const [defaultSource, setDefaultSource] = useState("Bulk Import")
  const [targetWorkspaceId, setTargetWorkspaceId] = useState("")
  const [unmappedAckChecked, setUnmappedAckChecked] = useState(false)

  // Dynamic Custom Field Creation modal (single or bulk)
  const [cfModalOpen, setCfModalOpen] = useState(false)
  const [cfModalMode, setCfModalMode] = useState("single") // single | bulk
  const [cfDraftItems, setCfDraftItems] = useState([])
  const [creatingCustomFields, setCreatingCustomFields] = useState(false)
  const [cfCreateError, setCfCreateError] = useState(null)

  // Step 3: Preview & Validation
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState(null)
  const [previewData, setPreviewData] = useState(null)
  const [previewFilter, setPreviewFilter] = useState("all") // all | valid | duplicate | invalid

  // Step 5: Execute & Results
  const [importBatchId, setImportBatchId] = useState("")
  const [isImporting, setIsImporting] = useState(false)
  const [importProgress, setImportProgress] = useState({ processed: 0, total: 0, batchIndex: 0, totalBatches: 0 })
  const [importResult, setImportResult] = useState(null)
  const [failedChunkRows, setFailedChunkRows] = useState([])
  const [executeError, setExecuteError] = useState(null)
  const [resultsFilter, setResultsFilter] = useState("all") // all | imported | duplicate | skipped | failed

  const loadConfig = useCallback(async () => {
    try {
      setConfigLoading(true)
      setConfigError(null)
      const res = await apiClient.request("/leads/import/config")
      if (res?.success && res.data) {
        setImportConfig(res.data)
        setTargetWorkspaceId(res.data?.scope?.workspaceId || "")
        // Clear any stale preview validated under a prior workspace scope
        setPreviewData(null)
        setStep((prev) => (prev === 3 || prev === 4 ? 2 : prev))
      } else {
        setConfigError(res?.error || "Failed to load import settings")
      }
    } catch (err) {
      setConfigError(err.message || "Unable to load import settings")
    } finally {
      setConfigLoading(false)
    }
  }, [])

  useEffect(() => {
    if (user && canImportLeads) {
      loadConfig()
    } else {
      setConfigLoading(false)
    }
  }, [user, canImportLeads, activeWorkspace, loadConfig])

  useEffect(() => {
    if (typeof window === "undefined") return
    const handleWorkspaceChanged = () => {
      if (user && canImportLeads) {
        loadConfig()
      }
    }
    window.addEventListener("leadflow_workspace_changed", handleWorkspaceChanged)
    return () => window.removeEventListener("leadflow_workspace_changed", handleWorkspaceChanged)
  }, [user, canImportLeads, loadConfig])

  const canCreateCustomFields = useMemo(() => {
    if (importConfig?.scope?.canCreateCustomFields !== undefined) {
      return Boolean(importConfig.scope.canCreateCustomFields)
    }
    return user?.role === "account_admin"
  }, [importConfig, user])

  const allTargetFields = useMemo(() => {
    const std = (importConfig.supportedFields || []).map((f) => ({
      ...f,
      group: f.required || f.contactIdentity ? "Required / Contact" : "Optional Lead Fields",
    }))
    const cfs = (importConfig.customFields || []).map((cf) => ({
      key: cf.key,
      label: `${cf.label} (Custom)`,
      required: Boolean(cf.required),
      description: `Custom ${cf.type} field`,
      group: "Custom Fields",
    }))
    return [...std, ...cfs]
  }, [importConfig])

  const validTargetKeySet = useMemo(() => new Set(allTargetFields.map((f) => f.key)), [allTargetFields])

  const malformedContainerColumns = useMemo(() => {
    const set = new Set()
    for (const c of nestedJsonInfo?.containers || []) {
      if (c?.malformedRowCount > 0 && c?.column) {
        set.add(c.column)
      }
    }
    return set
  }, [nestedJsonInfo])

  const mappingStatus = useMemo(() => {
    const mappedTargets = new Set(Object.values(columnMapping).filter(Boolean))
    const hasName = mappedTargets.has("name")
    const hasEmailOrPhone = mappedTargets.has("email") || mappedTargets.has("phone")
    const unmappedHeaders = parsedHeaders.filter(
      (h) => !columnMapping[h] && !nestedColumnMeta?.[h]?.isContainer,
    )
    const mappedHeaders = parsedHeaders.filter((h) => Boolean(columnMapping[h]))
    const standardMappedHeaders = mappedHeaders.filter(
      (h) => !String(columnMapping[h]).startsWith("customField:") && validTargetKeySet.has(columnMapping[h]),
    )
    const customMappedHeaders = mappedHeaders.filter(
      (h) => String(columnMapping[h]).startsWith("customField:") && validTargetKeySet.has(columnMapping[h]),
    )
    const invalidHeaders = parsedHeaders.filter((h) => {
      const target = columnMapping[h]
      if (target && !validTargetKeySet.has(target)) return true
      if (nestedColumnMeta?.[h]?.isContainer && malformedContainerColumns.has(h)) return true
      return false
    })

    const missingRequired = []
    if (!hasName) missingRequired.push("Lead Name")
    if (!hasEmailOrPhone) missingRequired.push("Email or Phone")

    return {
      mappedTargets,
      hasName,
      hasEmailOrPhone,
      unmappedHeaders,
      mappedHeaders,
      standardMappedHeaders,
      customMappedHeaders,
      invalidHeaders,
      totalColumns: parsedHeaders.length,
      missingRequired,
      isReady: missingRequired.length === 0,
    }
  }, [columnMapping, parsedHeaders, nestedColumnMeta, validTargetKeySet, malformedContainerColumns])

  const fieldLabelLookup = useMemo(() => {
    const map = {}
    for (const f of allTargetFields) {
      map[f.key] = f.label
    }
    return map
  }, [allTargetFields])

  const dynamicFieldConflicts = useMemo(() => {
    if (!nestedJsonInfo?.hasNestedJson || !parsedRows.length) return []

    const findMatchingTargetForColumn = (header) => {
      const meta = nestedColumnMeta?.[header]
      if (meta?.isContainer) return null
      const leaf = meta?.isNested ? meta.path : header
      const norm = (s) =>
        String(s || "")
          .toLowerCase()
          .replace(/[_-]+/g, " ")
          .replace(/[^a-z0-9\s]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      const leafTok = norm(leaf)
      const fullTok = norm(header)
      const candidates = [
        ["name", ["name", "full name", "fullname", "lead name", "contact name", "customer name", "client name", "prospect", "prospect name"]],
        ["email", ["email", "email address", "e mail", "mail", "work email", "contact email", "primary email", "email id", "e mail id"]],
        ["phone", ["phone", "phone number", "phone no", "mobile", "mobile number", "mobile no", "contact", "contact number", "contact no", "cell", "telephone", "tel", "whatsapp", "whatsapp number", "whatsapp no"]],
        ["company", ["company", "company name", "organization", "organisation", "org", "business", "business name", "firm", "hospital", "clinic", "account name"]],
        ["source", ["source", "lead source", "channel", "origin", "campaign source", "acquisition channel"]],
        ["status", ["status", "lead status", "stage", "pipeline status", "pipeline stage"]],
        ["city", ["city", "location", "town"]],
        ["alternatePhone", ["alternate phone", "alt phone", "secondary phone", "phone 2", "mobile 2", "alternate mobile"]],
      ]
      for (const tok of meta?.isNested ? [fullTok, leafTok] : [fullTok]) {
        for (const [key, aliases] of candidates) {
          if (aliases.includes(tok)) return key
        }
      }
      return null
    }

    const normalizeVal = (target, raw) => {
      const s = String(raw ?? "").trim()
      if (!s) return ""
      if (target === "email") return s.toLowerCase()
      if (target === "phone" || target === "alternatePhone") {
        const digits = s.replace(/\D/g, "")
        return digits.length === 10 ? `+91${digits}` : digits.length >= 11 ? `+${digits}` : s.toLowerCase()
      }
      return s.replace(/\s+/g, " ").toLowerCase()
    }

    const mappedEntries = Object.entries(columnMapping).filter(([, t]) => Boolean(t))
    const conflicts = []

    for (const h of parsedHeaders) {
      if (columnMapping[h]) continue
      const candidateTarget = findMatchingTargetForColumn(h)
      if (!candidateTarget) continue

      const match = mappedEntries.find(([col, t]) => t === candidateTarget && col !== h)
      if (!match) continue

      const [primaryCol] = match
      const primaryIsNested = Boolean(nestedColumnMeta?.[primaryCol]?.isNested)
      const hIsNested = Boolean(nestedColumnMeta?.[h]?.isNested)
      if (!primaryIsNested && !hIsNested) continue

      let conflictCount = 0
      let sample = null
      for (const row of parsedRows) {
        const v1 = String(row[primaryCol] ?? "").trim()
        const v2 = String(row[h] ?? "").trim()
        if (!v1 || !v2) continue
        if (normalizeVal(candidateTarget, v1) !== normalizeVal(candidateTarget, v2)) {
          conflictCount++
          if (!sample) {
            sample = { rowNumber: row.__rowNumber, primaryValue: v1, secondaryValue: v2 }
          }
        }
      }

      if (conflictCount > 0) {
        conflicts.push({
          primaryColumn: primaryCol,
          secondaryColumn: h,
          targetField: candidateTarget,
          targetLabel: fieldLabelLookup[candidateTarget] || candidateTarget,
          conflictRowCount: conflictCount,
          sampleConflicts: sample ? [sample] : [],
        })
      }
    }

    return conflicts
  }, [nestedJsonInfo, parsedRows, columnMapping, parsedHeaders, nestedColumnMeta, fieldLabelLookup])

  const resetAllState = () => {
    setStep(1)
    setParseError(null)
    setPreviewError(null)
    setExecuteError(null)
    setUploadedFileMeta(null)
    setParsedHeaders([])
    setParsedRows([])
    setSampleRows([])
    setNestedColumnMeta({})
    setNestedJsonInfo(null)
    setColumnMapping({})
    setColumnSuggestions({})
    setUnmappedAckChecked(false)
    setCfModalOpen(false)
    setCfDraftItems([])
    setCfCreateError(null)
    setPreviewData(null)
    setImportResult(null)
    setFailedChunkRows([])
    setImportBatchId("")
    setImportProgress({ processed: 0, total: 0, batchIndex: 0, totalBatches: 0 })
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  const handleFileSelected = async (file) => {
    if (!file) return
    setParseError(null)
    setPreviewData(null)
    setImportResult(null)
    setFailedChunkRows([])

    const ext = file.name?.match(/\.[^.]+$/)?.[0]?.toLowerCase() || ""
    const allowed = new Set([".csv", ".xlsx", ".xls", ".json"])
    if (!allowed.has(ext)) {
      const msg = `Unsupported file '${file.name}'. Please upload a .csv, .xlsx, .xls, or .json file.`
      setParseError(msg)
      toast.error(msg)
      return
    }

    if (file.size === 0) {
      const msg = "Selected file is empty (0 bytes)."
      setParseError(msg)
      toast.error(msg)
      return
    }

    const maxBytes = importConfig?.limits?.maxFileBytes || 10 * 1024 * 1024
    if (file.size > maxBytes) {
      const msg = `File size (${formatBytes(file.size)}) exceeds maximum allowed 10 MB limit.`
      setParseError(msg)
      toast.error(msg)
      return
    }

    try {
      setParsingFile(true)
      const formData = new FormData()
      formData.append("file", file)
      if (importConfig?.scope?.canChooseWorkspace && targetWorkspaceId) {
        formData.append("targetWorkspaceId", targetWorkspaceId)
      }

      const res = await apiClient.request("/leads/import/parse", {
        method: "POST",
        body: formData,
      })

      if (!res?.success || !res.data) {
        const errMsg = res?.error || "Failed to read uploaded file"
        setParseError(errMsg)
        toast.error(errMsg)
        return
      }

      setUploadedFileMeta({
        fileName: res.data.fileName,
        fileSize: res.data.fileSize,
        fileType: res.data.fileType,
        sheetName: res.data.sheetName,
        totalRows: res.data.totalRows,
      })
      setParsedHeaders(res.data.headers || [])
      setParsedRows(res.data.rows || [])
      setSampleRows(res.data.sampleRows || [])
      setNestedColumnMeta(res.data.nestedColumnMeta || {})
      setNestedJsonInfo(res.data.nestedJson || null)
      setColumnMapping(res.data.autoMapping || {})
      setColumnSuggestions(res.data.columnSuggestions || {})
      setUnmappedAckChecked(false)

      // Suggest Meta Ads source automatically when Meta Lead Ads export headers are uploaded
      const lowerHeaders = new Set((res.data.headers || []).map((h) => String(h || "").toLowerCase().trim()))
      const looksLikeMetaAds =
        (lowerHeaders.has("campaign_id") || lowerHeaders.has("adset_id") || lowerHeaders.has("ad_id")) &&
        lowerHeaders.has("form_id")
      if (looksLikeMetaAds && !lowerHeaders.has("source") && defaultSource === "Bulk Import") {
        setDefaultSource("Meta Ads")
      }

      setStep(2)
      toast.success(`Parsed ${res.data.totalRows} row(s) from ${res.data.fileName}`)
    } catch (err) {
      const errMsg = err.message || "Failed to parse file"
      setParseError(errMsg)
      toast.error(errMsg)
    } finally {
      setParsingFile(false)
    }
  }

  const getSampleValuesForHeader = useCallback(
    (header) => {
      const scanList = parsedRows.length > 0 ? parsedRows : sampleRows
      const samples = []
      for (const r of scanList) {
        const val = r?.[header]
        if (String(val ?? "").trim() !== "") {
          samples.push(String(val).trim())
          if (samples.length >= 2) break
        }
      }
      return samples
    },
    [parsedRows, sampleRows],
  )

  const buildDraftForHeader = useCallback(
    (header) => {
      const hint = columnSuggestions?.[header]
      const fallbackLabel = String(header || "Custom Field")
        .replace(/[_-]+/g, " ")
        .trim()
        .slice(0, 100)
      const fallbackKey = String(header || "custom_field")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 50)
      return {
        header,
        label: hint?.suggestedLabel || fallbackLabel || "Custom Field",
        name: hint?.suggestedKey || fallbackKey || "custom_field",
        type: hint?.type || "text",
        sampleValues: getSampleValuesForHeader(header),
        selected: true,
      }
    },
    [columnSuggestions, getSampleValuesForHeader],
  )

  const openCustomFieldModalForHeaders = (headersList, mode = "single") => {
    if (!canCreateCustomFields) {
      toast.error("Account Admin or Settings permissions are required to create custom fields.")
      return
    }
    const drafts = headersList.filter(Boolean).map(buildDraftForHeader)
    if (drafts.length === 0) return
    setCfModalMode(mode)
    setCfDraftItems(drafts)
    setCfCreateError(null)
    setCfModalOpen(true)
  }

  const handleSubmitCreateCustomFields = async (e) => {
    if (e?.preventDefault) e.preventDefault()
    const selected = cfDraftItems.filter((item) => item.selected)
    if (selected.length === 0) {
      setCfCreateError("Select at least one column to create as a Custom Field.")
      return
    }

    for (const item of selected) {
      if (!item.label || item.label.trim().length < 2) {
        setCfCreateError(`Label for column '${item.header}' must be at least 2 characters.`)
        return
      }
    }

    try {
      setCreatingCustomFields(true)
      setCfCreateError(null)
      const res = await apiClient.createImportCustomFields({
        items: selected.map((item) => ({
          header: item.header,
          label: item.label.trim().slice(0, 100),
          name: item.name.trim().slice(0, 50),
          type: item.type || "text",
        })),
        targetWorkspaceId: importConfig?.scope?.canChooseWorkspace ? targetWorkspaceId || null : null,
      })

      if (!res?.success || !res.data) {
        throw new Error(res?.error || "Failed to create custom field(s)")
      }

      const freshFields = res.data.customFields || []
      setImportConfig((prev) => ({
        ...prev,
        customFields: freshFields,
      }))

      const createdList = res.data.created || []
      setColumnMapping((prev) => {
        const next = { ...prev }
        for (const created of createdList) {
          if (created.sourceHeader && created.key) {
            for (const [col, assigned] of Object.entries(next)) {
              if (col !== created.sourceHeader && assigned === created.key) {
                next[col] = ""
              }
            }
            next[created.sourceHeader] = created.key
          }
        }
        return next
      })
      setUnmappedAckChecked(false)
      setPreviewData(null)
      setCfModalOpen(false)
      setCfDraftItems([])
      toast.success(`Created & mapped ${createdList.length} custom field(s).`)
    } catch (err) {
      const msg = err?.message || "Failed to create custom field(s)"
      setCfCreateError(msg)
      toast.error(msg)
    } finally {
      setCreatingCustomFields(false)
    }
  }

  const handleMappingChange = (header, newTarget) => {
    if (newTarget === "__create_custom_field__") {
      openCustomFieldModalForHeaders([header], "single")
      return
    }
    setUnmappedAckChecked(false)
    setColumnMapping((prev) => {
      const next = { ...prev }
      if (newTarget) {
        for (const [col, assigned] of Object.entries(next)) {
          if (col !== header && assigned === newTarget) {
            next[col] = ""
          }
        }
      }
      next[header] = newTarget
      return next
    })
  }

  const projectMappedRows = useCallback(
    (rowsList) => {
      const mappedCols = Object.entries(columnMapping)
        .filter(([, target]) => Boolean(target))
        .map(([col]) => col)

      const containerCols = new Set(
        (nestedJsonInfo?.containers || []).map((c) => c.column).filter(Boolean),
      )
      for (const col of mappedCols) {
        const meta = nestedColumnMeta?.[col]
        if (meta?.isNested && meta.container) {
          containerCols.add(meta.container)
        }
      }

      const colsToInclude = Array.from(new Set([...mappedCols, ...containerCols]))

      return rowsList.map((row) => {
        const projected = { __rowNumber: row.__rowNumber }
        for (const col of colsToInclude) {
          if (row[col] !== undefined) {
            projected[col] = row[col]
          }
        }
        return projected
      })
    },
    [columnMapping, nestedJsonInfo, nestedColumnMeta],
  )

  const handleRunPreview = async () => {
    if (!mappingStatus.isReady) {
      toast.error(`Please map required fields: ${mappingStatus.missingRequired.join(", ")}`)
      return
    }

    setPreviewError(null)
    setPreviewLoading(true)
    setPreviewFilter("all")

    try {
      const projectedRows = projectMappedRows(parsedRows)
      const serializedApproxBytes = JSON.stringify(projectedRows).length

      let combinedSummary = { total: 0, valid: 0, invalid: 0, duplicate: 0, skipped: 0 }
      let combinedRows = []
      let combinedSampleValid = []
      let mappedFields = []

      if (serializedApproxBytes < 1200000 && projectedRows.length <= PREVIEW_CHUNK_SIZE) {
        const res = await apiClient.request("/leads/import/preview", {
          method: "POST",
          body: JSON.stringify({
            rows: projectedRows,
            mapping: columnMapping,
            defaultSource,
            targetWorkspaceId: importConfig?.scope?.canChooseWorkspace ? targetWorkspaceId || null : null,
          }),
        })

        if (!res?.success || !res.data) {
          throw new Error(res?.error || "Preview validation failed")
        }

        combinedSummary = res.data.summary
        combinedRows = res.data.rows || []
        combinedSampleValid = res.data.sampleValidLeads || []
        mappedFields = res.data.mappedFields || []
      } else {
        const seenEmails = new Set()
        const seenPhones = new Set()

        for (let i = 0; i < projectedRows.length; i += PREVIEW_CHUNK_SIZE) {
          const chunk = projectedRows.slice(i, i + PREVIEW_CHUNK_SIZE)
          const res = await apiClient.request("/leads/import/preview", {
            method: "POST",
            body: JSON.stringify({
              rows: chunk,
              mapping: columnMapping,
              defaultSource,
              targetWorkspaceId: importConfig?.scope?.canChooseWorkspace ? targetWorkspaceId || null : null,
              priorEmails: Array.from(seenEmails),
              priorPhones: Array.from(seenPhones),
            }),
          })

          if (!res?.success || !res.data) {
            throw new Error(res?.error || `Preview failed on rows ${i + 1}-${i + chunk.length}`)
          }

          const s = res.data.summary || {}
          combinedSummary.total += s.total || 0
          combinedSummary.valid += s.valid || 0
          combinedSummary.invalid += s.invalid || 0
          combinedSummary.duplicate += s.duplicate || 0
          combinedSummary.skipped += s.skipped || 0
          mappedFields = res.data.mappedFields || mappedFields

          const chunkRows = res.data.rows || []
          for (const pr of chunkRows) {
            combinedRows.push(pr)
            if (pr.status === "valid") {
              if (pr.data?.email) seenEmails.add(pr.data.email)
              if (pr.data?.phoneNormalized) seenPhones.add(pr.data.phoneNormalized)
              if (combinedSampleValid.length < 10) {
                combinedSampleValid.push({ rowNumber: pr.rowNumber, ...pr.data })
              }
            }
          }
        }
      }

      setPreviewData({
        summary: combinedSummary,
        rows: combinedRows,
        sampleValidLeads: combinedSampleValid,
        mappedFields,
      })
      setStep(3)
    } catch (err) {
      const errMsg = err.message || "Failed to validate import rows"
      setPreviewError(errMsg)
      toast.error(errMsg)
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleDownloadPreviewReport = () => {
    if (!previewData?.rows) return
    const issueRows = previewData.rows.filter((r) => r.status === "invalid" || r.status === "duplicate")
    if (issueRows.length === 0) {
      toast("No validation errors or duplicates to download.")
      return
    }
    const cfColumnsMap = new Map()
    for (const r of issueRows) {
      for (const cf of r.data?.customFields || []) {
        if (cf?.key && !cfColumnsMap.has(cf.key)) {
          cfColumnsMap.set(cf.key, cf.label || cf.key)
        }
      }
    }
    const cfEntries = Array.from(cfColumnsMap.entries())
    downloadCsvFile(
      `lead-import-validation-report-${Date.now()}.csv`,
      [
        "Row Number",
        "Validation Status",
        "Lead Name",
        "Email",
        "Phone",
        "Company",
        "City",
        "Source",
        ...cfEntries.map(([, label]) => label),
        "Reason",
      ],
      issueRows.map((r) => {
        const cfValByKey = new Map((r.data?.customFields || []).map((cf) => [cf.key, cf.value]))
        return [
          r.rowNumber,
          r.status === "duplicate" ? "Duplicate (Skipped)" : "Invalid",
          r.data?.name || "",
          r.data?.email || "",
          r.data?.phone || "",
          r.data?.company || "",
          r.data?.city || "",
          r.data?.source || "",
          ...cfEntries.map(([k]) => cfValByKey.get(k) ?? ""),
          r.reason || "",
        ]
      }),
    )
    toast.success("Downloaded validation report CSV")
  }

  const runBatchedExecution = async ({ rowsToProcess, batchId, resetExisting = true }) => {
    setIsImporting(true)
    setExecuteError(null)
    setFailedChunkRows([])

    const totalBatches = Math.ceil(rowsToProcess.length / EXECUTE_BATCH_SIZE)
    const accumulated = resetExisting
      ? {
          importBatchId: batchId,
          summary: { total: 0, imported: 0, skipped: 0, duplicate: 0, failed: 0 },
          results: [],
          errors: [],
        }
      : {
          importBatchId: batchId,
          summary: { ...(importResult?.summary || { total: 0, imported: 0, skipped: 0, duplicate: 0, failed: 0 }) },
          results: [...(importResult?.results || [])],
          errors: [...(importResult?.errors || [])],
        }

    const remainingFailed = []

    setImportProgress({ processed: 0, total: rowsToProcess.length, batchIndex: 0, totalBatches })

    for (let b = 0; b < totalBatches; b++) {
      const start = b * EXECUTE_BATCH_SIZE
      const chunk = rowsToProcess.slice(start, start + EXECUTE_BATCH_SIZE)

      try {
        const res = await apiClient.request("/leads/import/execute", {
          method: "POST",
          body: JSON.stringify({
            rows: chunk,
            mapping: columnMapping,
            defaultSource,
            targetWorkspaceId: importConfig?.scope?.canChooseWorkspace ? targetWorkspaceId || null : null,
            importBatchId: batchId,
            fileName: uploadedFileMeta?.fileName || "",
          }),
        })

        if (!res?.success || !res.data) {
          throw new Error(res?.error || `Batch ${b + 1} failed`)
        }

        const s = res.data.summary || {}
        accumulated.summary.total += s.total || 0
        accumulated.summary.imported += s.imported || 0
        accumulated.summary.skipped += s.skipped || 0
        accumulated.summary.duplicate += s.duplicate || 0
        accumulated.summary.failed += s.failed || 0
        if (Array.isArray(res.data.results)) accumulated.results.push(...res.data.results)
        if (Array.isArray(res.data.errors)) accumulated.errors.push(...res.data.errors)
      } catch (batchErr) {
        remainingFailed.push(...chunk)
        setExecuteError(
          `Batch ${b + 1} encountered an error (${batchErr.message}). Any already imported batches were saved safely.`,
        )
      }

      setImportProgress({
        processed: Math.min(start + chunk.length, rowsToProcess.length),
        total: rowsToProcess.length,
        batchIndex: b + 1,
        totalBatches,
      })
      setImportResult({
        ...accumulated,
        summary: { ...accumulated.summary },
        results: [...accumulated.results],
        errors: [...accumulated.errors],
      })
    }

    setFailedChunkRows(remainingFailed)
    setIsImporting(false)

    if (remainingFailed.length === 0) {
      toast.success(
        `Import finished: ${accumulated.summary.imported} imported, ${accumulated.summary.skipped} skipped`,
      )
    } else {
      toast.error(`${remainingFailed.length} row(s) in failed network batches can be safely retried.`)
    }
  }

  const handleConfirmImport = async () => {
    if (!previewData) return
    const batchId = `imp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    setImportBatchId(batchId)
    setStep(5)
    setResultsFilter("all")
    const projectedRows = projectMappedRows(parsedRows)
    await runBatchedExecution({ rowsToProcess: projectedRows, batchId, resetExisting: true })
  }

  const handleRetryFailedBatches = async () => {
    if (!failedChunkRows.length || !importBatchId) return
    await runBatchedExecution({
      rowsToProcess: failedChunkRows,
      batchId: importBatchId,
      resetExisting: false,
    })
  }

  const handleDownloadResultReport = () => {
    if (!importResult?.results) return
    const reportRows = importResult.results.filter((r) => r.outcome !== "imported")
    if (reportRows.length === 0) {
      toast("All rows imported cleanly with zero skipped or failed entries.")
      return
    }
    downloadCsvFile(
      `lead-import-results-${Date.now()}.csv`,
      ["Row Number", "Outcome", "Lead Name", "Email", "Phone", "Details"],
      reportRows.map((r) => [
        r.rowNumber,
        r.outcome,
        r.name || "",
        r.email || "",
        r.phone || "",
        r.reason || "",
      ]),
    )
    toast.success("Downloaded import result report CSV")
  }

  const filteredPreviewRows = useMemo(() => {
    if (!previewData?.rows) return []
    if (previewFilter === "all") return previewData.rows
    return previewData.rows.filter((r) => r.status === previewFilter)
  }, [previewData, previewFilter])

  const filteredResultRows = useMemo(() => {
    if (!importResult?.results) return []
    if (resultsFilter === "all") return importResult.results
    return importResult.results.filter((r) => r.outcome === resultsFilter)
  }, [importResult, resultsFilter])

  const activeScopeLabel = useMemo(() => {
    const scope = importConfig?.scope
    if (!scope || !scope.workspaceModeEnabled || scope.mode === "standalone") {
      return "Standard Organization Account (Standalone)"
    }
    if (scope.canChooseWorkspace) {
      if (targetWorkspaceId) {
        const ws = (scope.availableWorkspaces || []).find((w) => w.id === targetWorkspaceId)
        return ws ? `Target Workspace: ${ws.name}` : "Selected Workspace"
      }
      return "All Projects (Unassigned Attribution Pool)"
    }
    return scope.workspaceName ? `Active Workspace: ${scope.workspaceName}` : "Active Workspace"
  }, [importConfig, targetWorkspaceId])

  if (configLoading) {
    return (
      <div className="min-h-[calc(100vh-120px)] flex flex-col items-center justify-center bg-slate-50 space-y-3">
        <div className="w-9 h-9 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs font-medium text-slate-500">Preparing Lead Import workspace...</p>
      </div>
    )
  }

  if (!canImportLeads) {
    return (
      <div className="min-h-[calc(100vh-120px)] bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
        <div className="max-w-xl mx-auto bg-white rounded-2xl border border-rose-200 p-8 text-center shadow-xs space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-slate-900">Import Access Restricted</h1>
          <p className="text-xs text-slate-500 leading-relaxed">
            Your assigned role does not include permission to create or import leads (`leads.create`). Contact your Organization Administrator to request access.
          </p>
          <div className="pt-2 flex items-center justify-center gap-3">
            <Link
              href="/leads"
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
            >
              View Leads
            </Link>
            <Link
              href="/portal"
              className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors"
            >
              CRM Dashboard
            </Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-[calc(100vh-100px)] bg-gradient-to-b from-slate-50 via-slate-50 to-indigo-50/20 py-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Breadcrumb */}
        <nav aria-label="Breadcrumb" className="flex items-center space-x-2 text-xs text-slate-500">
          <Link href="/portal" className="hover:text-indigo-600 transition-colors flex items-center space-x-1">
            <LayoutDashboard className="w-3.5 h-3.5" />
            <span>Home</span>
          </Link>
          <ChevronRight className="w-3 h-3 text-slate-400" />
          <span className="text-slate-600 font-medium">Tools</span>
          <ChevronRight className="w-3 h-3 text-slate-400" />
          <span className="text-indigo-600 font-semibold">Import Leads</span>
        </nav>

        {/* Page Header Card */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 sm:p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-100">
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                  Tools
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                  <Building2 className="w-3 h-3 text-indigo-600" />
                  <span>{activeScopeLabel}</span>
                </span>
              </div>
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Import Leads</h1>
              <p className="mt-1 text-xs sm:text-sm text-slate-500 max-w-2xl">
                Bulk upload leads from CSV, Excel (.xlsx/.xls), or JSON files with automatic column mapping,
                validation, and tenant-scoped deduplication.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <Link
                href="/leads"
                className="inline-flex items-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
              >
                <Users className="w-4 h-4" />
                <span>View Leads</span>
              </Link>
              <Link
                href="/portal"
                className="inline-flex items-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>CRM Dashboard</span>
              </Link>
            </div>
          </div>

          {/* 5-Step Progress Indicator */}
          <ol className="pt-5 grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {WORKFLOW_STEPS.map((s) => {
              const isCompleted = step > s.id
              const isCurrent = step === s.id
              return (
                <li
                  key={s.id}
                  className={`flex items-center gap-2.5 p-2.5 rounded-xl border transition-colors ${
                    isCurrent
                      ? "bg-indigo-50/90 border-indigo-300 text-indigo-900"
                      : isCompleted
                      ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                      : "bg-slate-50/70 border-slate-200/80 text-slate-500"
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                      isCompleted
                        ? "bg-emerald-600 text-white"
                        : isCurrent
                        ? "bg-indigo-600 text-white"
                        : "bg-slate-200 text-slate-600"
                    }`}
                  >
                    {isCompleted ? <Check className="w-3.5 h-3.5" /> : s.id}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold truncate">{s.title}</p>
                    <p className="text-[10px] opacity-75 truncate">{s.subtitle}</p>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>

        {configError && (
          <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between text-xs text-rose-800">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{configError}</span>
            </div>
            <button
              type="button"
              onClick={loadConfig}
              className="px-3 py-1 bg-rose-600 text-white rounded-lg font-semibold hover:bg-rose-700 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* =====================================================================
            STEP 1: UPLOAD FILE
        ===================================================================== */}
        {step === 1 && (
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-6">
            {/* Workspace / Target Options when Org Admin is in All Projects */}
            {importConfig?.scope?.canChooseWorkspace && importConfig.scope.availableWorkspaces?.length > 0 && (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <label htmlFor="targetWorkspaceSelect" className="text-xs font-bold text-slate-800 block">
                    Destination Project / Workspace (All Projects Mode)
                  </label>
                  <p className="text-[11px] text-slate-500">
                    Choose a specific workspace or leave in the Organization Unassigned Pool.
                  </p>
                </div>
                <select
                  id="targetWorkspaceSelect"
                  value={targetWorkspaceId}
                  onChange={(e) => setTargetWorkspaceId(e.target.value)}
                  className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:w-64"
                >
                  <option value="">All Projects (Unassigned Pool)</option>
                  {importConfig.scope.availableWorkspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Drag and Drop Area */}
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setIsDragging(true)
              }}
              onDragLeave={(e) => {
                e.preventDefault()
                setIsDragging(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setIsDragging(false)
                const droppedFile = e.dataTransfer?.files?.[0]
                if (droppedFile) handleFileSelected(droppedFile)
              }}
              className={`border-2 border-dashed rounded-2xl p-8 sm:p-12 text-center transition-colors ${
                isDragging
                  ? "border-indigo-500 bg-indigo-50/70"
                  : "border-slate-300 hover:border-indigo-400 bg-slate-50/50"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.xls,.json"
                onChange={(e) => {
                  const chosen = e.target.files?.[0]
                  if (chosen) handleFileSelected(chosen)
                }}
                className="hidden"
                id="lead-import-file-input"
              />

              <div className="w-14 h-14 rounded-2xl bg-indigo-100 text-indigo-600 flex items-center justify-center mx-auto mb-4">
                {parsingFile ? (
                  <RefreshCw className="w-7 h-7 animate-spin" />
                ) : (
                  <UploadCloud className="w-7 h-7" />
                )}
              </div>

              <h2 className="text-base font-bold text-slate-900">
                {parsingFile ? "Parsing uploaded file..." : "Drag and drop your lead file here"}
              </h2>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                Supports CSV (`.csv`), Excel (`.xlsx`, `.xls`), and JSON (`.json`) up to 10 MB / 5,000 rows per import.
              </p>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={parsingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-xl shadow-xs transition-colors cursor-pointer"
                >
                  <UploadCloud className="w-4 h-4" />
                  <span>{parsingFile ? "Reading File..." : "Browse File"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => downloadSampleTemplate("csv")}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Sample CSV</span>
                </button>

                <button
                  type="button"
                  onClick={() => downloadSampleTemplate("json")}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Sample JSON</span>
                </button>
              </div>
            </div>

            {parseError && (
              <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-3 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Could not parse file</p>
                  <p className="mt-0.5">{parseError}</p>
                </div>
              </div>
            )}

            {/* Format Guidelines */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                  <FileText className="w-4 h-4 text-indigo-600" />
                  <span>CSV Files (.csv)</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  UTF-8 comma-separated file with column headers in the first row.
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                  <span>Excel Workbooks (.xlsx, .xls)</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  First non-empty worksheet is read automatically with phone digits preserved.
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                  <FileJson className="w-4 h-4 text-purple-600" />
                  <span>JSON Arrays (.json)</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Array of lead objects or <code className="bg-slate-200/60 px-1 rounded">{"{ \"leads\": [...] }"}</code>.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* =====================================================================
            STEP 2: MAP COLUMNS
        ===================================================================== */}
        {step === 2 && uploadedFileMeta && (
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Map Uploaded Columns to CRM Fields</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  File: <strong>{uploadedFileMeta.fileName}</strong> ({uploadedFileMeta.totalRows} rows,{" "}
                  {formatBytes(uploadedFileMeta.fileSize)})
                  {uploadedFileMeta.sheetName ? ` • Sheet: ${uploadedFileMeta.sheetName}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={resetAllState}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-rose-600 bg-slate-100 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer self-start"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Choose Different File</span>
              </button>
            </div>

            {/* Required & Optional Field Checklist */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
                <p className="text-xs font-bold text-slate-800 uppercase tracking-wider">Field Requirements</p>
                <div className="flex flex-wrap gap-2">
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
                      mappingStatus.hasName
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-rose-50 text-rose-700 border-rose-200"
                    }`}
                  >
                    {mappingStatus.hasName ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                    <span>Lead Name (Required)</span>
                  </span>

                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
                      mappingStatus.hasEmailOrPhone
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-rose-50 text-rose-700 border-rose-200"
                    }`}
                  >
                    {mappingStatus.hasEmailOrPhone ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : (
                      <AlertCircle className="w-3 h-3" />
                    )}
                    <span>Email or Phone (At least one required)</span>
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  {mappingStatus.mappedHeaders.length} mapped column(s) • {mappingStatus.unmappedHeaders.length} unmapped column(s)
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
                <label htmlFor="defaultLeadSource" className="text-xs font-bold text-slate-800 block">
                  Default Lead Source (for rows without a Source column)
                </label>
                <select
                  id="defaultLeadSource"
                  value={defaultSource}
                  onChange={(e) => setDefaultSource(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="Bulk Import">Bulk Import</option>
                  <option value="Manual Entry">Manual Entry</option>
                  <option value="Website">Website</option>
                  <option value="Referral">Referral</option>
                  <option value="Cold Outreach">Cold Outreach</option>
                  <option value="Google Ads">Google Ads</option>
                  <option value="Meta Ads">Meta Ads</option>
                </select>
              </div>
            </div>

            {previewError && (
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{previewError}</span>
              </div>
            )}

            {nestedJsonInfo?.hasNestedJson && (
              <div className="space-y-2.5">
                <div className="p-3.5 rounded-xl bg-indigo-50/80 border border-indigo-200 text-xs text-indigo-900 flex items-start gap-2.5">
                  <Layers className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      Nested JSON data detected and expanded into {nestedJsonInfo.extractedHeaders?.length || 0} mappable field(s)
                    </p>
                    <p className="text-[11px] text-indigo-700">
                      {(nestedJsonInfo.containers || [])
                        .map((c) => `${c.column} → ${c.extractedFields.length} field(s)`)
                        .join(" • ")}
                      . Unmapped metadata (such as ID, Form, OTP Verified, Date, IP) is skipped by default.
                    </p>
                  </div>
                </div>

                {(nestedJsonInfo.containers || []).some((c) => c.malformedRowCount > 0) && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold">Malformed JSON detected: </span>
                      <span>
                        {(nestedJsonInfo.containers || [])
                          .filter((c) => c.malformedRowCount > 0)
                          .map((c) => `${c.malformedRowCount} row(s) in '${c.column}' (e.g., row #${c.sampleMalformedRows?.[0]?.rowNumber || "?"})`)
                          .join("; ")}
                        . Those rows will be flagged during validation without aborting valid leads.
                      </span>
                    </div>
                  </div>
                )}

                {dynamicFieldConflicts.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">
                        Conflicting top-level and nested JSON values detected (preferring existing mapped column):
                      </p>
                      <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                        {dynamicFieldConflicts.map((c) => (
                          <li key={`${c.primaryColumn}-${c.secondaryColumn}`}>
                            <strong>{c.targetLabel}</strong>: <code>{c.primaryColumn}</code> vs <code>{c.secondaryColumn}</code> differ in {c.conflictRowCount} row(s)
                            {c.sampleConflicts?.[0]
                              ? ` (e.g., row #${c.sampleConflicts[0].rowNumber}: '${c.sampleConflicts[0].primaryValue}' vs '${c.sampleConflicts[0].secondaryValue}')`
                              : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Mapping Summary & Bulk Custom Field Action */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/90 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-slate-900">Column Mapping Summary</p>
                  <p className="text-[11px] text-slate-500">
                    Review how uploaded CSV/Excel columns map into CRM standard and custom fields.
                  </p>
                </div>
                {mappingStatus.unmappedHeaders.length > 0 && (
                  canCreateCustomFields ? (
                    <button
                      type="button"
                      onClick={() => openCustomFieldModalForHeaders(mappingStatus.unmappedHeaders, "bulk")}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg cursor-pointer self-start"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Create Custom Fields for All Unmapped Columns ({mappingStatus.unmappedHeaders.length})</span>
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                      <Lock className="w-3 h-3" />
                      Account Admin permission required to create new Custom Fields
                    </span>
                  )
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Total Columns</p>
                  <p className="text-base font-bold text-slate-900 mt-0.5">{mappingStatus.totalColumns}</p>
                </div>
                <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700">Standard Mapped</p>
                  <p className="text-base font-bold text-emerald-700 mt-0.5">{mappingStatus.standardMappedHeaders.length}</p>
                </div>
                <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700">Custom Fields Mapped</p>
                  <p className="text-base font-bold text-indigo-700 mt-0.5">{mappingStatus.customMappedHeaders.length}</p>
                </div>
                <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-700">Unmapped Columns</p>
                  <p className="text-base font-bold text-amber-700 mt-0.5">{mappingStatus.unmappedHeaders.length}</p>
                </div>
                <div className="p-2.5 rounded-lg bg-white border border-slate-200">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-700">Invalid Columns</p>
                  <p className="text-base font-bold text-rose-700 mt-0.5">{mappingStatus.invalidHeaders.length}</p>
                </div>
              </div>
            </div>

            {/* Column Mapping Table */}
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Uploaded Column</th>
                    <th className="py-3 px-4">Sample Value(s)</th>
                    <th className="py-3 px-4">CRM Lead Field</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsedHeaders.map((header) => {
                    const selectedTarget = columnMapping[header] || ""
                    const colMeta = nestedColumnMeta?.[header]
                    const extractedSamples = getSampleValuesForHeader(header)
                    const sampleValues = extractedSamples.join(" | ")
                    const isCustomMapped = selectedTarget.startsWith("customField:")
                    const isInvalidColumn =
                      (selectedTarget && !validTargetKeySet.has(selectedTarget)) ||
                      (colMeta?.isContainer && malformedContainerColumns.has(header))

                    return (
                      <tr key={header} className={`hover:bg-slate-50/70 ${colMeta?.isNested ? "bg-indigo-50/15" : ""}`}>
                        <td className="py-3 px-4 font-semibold text-slate-900">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="break-all max-w-xs">{header}</span>
                            {colMeta?.isNested && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                From {colMeta.container}
                              </span>
                            )}
                            {colMeta?.isContainer && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-purple-50 text-purple-700 border border-purple-200">
                                JSON Object ({colMeta.children?.length || 0} fields)
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          className="py-3 px-4 text-slate-500 font-mono text-[11px] max-w-xs truncate"
                          title={sampleValues || ""}
                        >
                          {sampleValues || <span className="italic text-slate-400">Empty</span>}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            aria-label={`Map column ${header}`}
                            value={selectedTarget}
                            onChange={(e) => handleMappingChange(header, e.target.value)}
                            className="w-full sm:w-64 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                            <option value="">-- Do not import (Ignore Column) --</option>
                            {["Required / Contact", "Optional Lead Fields", "Custom Fields"].map((groupName) => {
                              const items = allTargetFields.filter((f) => f.group === groupName)
                              if (items.length === 0) return null
                              return (
                                <optgroup key={groupName} label={groupName}>
                                  {items.map((f) => {
                                    const takenByOther =
                                      mappingStatus.mappedTargets.has(f.key) && selectedTarget !== f.key
                                    return (
                                      <option key={f.key} value={f.key}>
                                        {f.label}
                                        {f.required ? " *" : ""}
                                        {takenByOther ? " (Already mapped — reassign)" : ""}
                                      </option>
                                    )
                                  })}
                                </optgroup>
                              )
                            })}
                            {!colMeta?.isContainer && canCreateCustomFields && (
                              <optgroup label="Create New Custom Field">
                                <option value="__create_custom_field__">+ Create as Custom Field...</option>
                              </optgroup>
                            )}
                          </select>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isInvalidColumn ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                <XCircle className="w-3 h-3" />
                                Invalid Column
                              </span>
                            ) : selectedTarget ? (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                  isCustomMapped
                                    ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                                    : "bg-emerald-50 text-emerald-700 border-emerald-200"
                                }`}
                              >
                                <Check className="w-3 h-3" />
                                {isCustomMapped ? "Custom Field" : "Standard Mapped"}
                              </span>
                            ) : colMeta?.isContainer ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
                                Expanded to Fields
                              </span>
                            ) : (
                              <>
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200">
                                  Unmapped (Ignored)
                                </span>
                                {canCreateCustomFields && (
                                  <button
                                    type="button"
                                    onClick={() => openCustomFieldModalForHeaders([header], "single")}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    <span>Create as Custom Field</span>
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {mappingStatus.unmappedHeaders.length > 0 && (
              <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Unmapped columns ignored: </span>
                  <span>{mappingStatus.unmappedHeaders.join(", ")}</span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <button
                type="button"
                disabled={!mappingStatus.isReady || previewLoading}
                onClick={handleRunPreview}
                className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg shadow-xs cursor-pointer"
              >
                {previewLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Validating Rows...</span>
                  </>
                ) : (
                  <>
                    <span>Preview & Validate</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* =====================================================================
            STEP 3: PREVIEW & VALIDATE
        ===================================================================== */}
        {step === 3 && previewData && (
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">Preview & Validation Report</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  No leads have been saved yet. Review validation checks and duplicate matches before confirming.
                </p>
              </div>
              {(previewData.summary.invalid > 0 || previewData.summary.duplicate > 0) && (
                <button
                  type="button"
                  onClick={handleDownloadPreviewReport}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg shadow-2xs cursor-pointer self-start"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Download Error Report (CSV)</span>
                </button>
              )}
            </div>

            {/* KPI Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/90">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Total Rows</p>
                <p className="text-2xl font-bold text-slate-900 mt-1">{previewData.summary.total}</p>
              </div>
              <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">Valid Records</p>
                <p className="text-2xl font-bold text-emerald-700 mt-1">{previewData.summary.valid}</p>
              </div>
              <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-700">
                  Duplicate (Skipped)
                </p>
                <p className="text-2xl font-bold text-amber-700 mt-1">{previewData.summary.duplicate}</p>
              </div>
              <div className="p-4 rounded-xl bg-rose-50/70 border border-rose-200">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-rose-700">Invalid Records</p>
                <p className="text-2xl font-bold text-rose-700 mt-1">{previewData.summary.invalid}</p>
              </div>
            </div>

            {/* Filter Tabs */}
            <div className="flex flex-wrap items-center gap-2">
              {[
                { key: "all", label: `All (${previewData.summary.total})` },
                { key: "valid", label: `Valid (${previewData.summary.valid})` },
                { key: "duplicate", label: `Duplicates (${previewData.summary.duplicate})` },
                { key: "invalid", label: `Invalid (${previewData.summary.invalid})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setPreviewFilter(tab.key)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                    previewFilter === tab.key
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Validation Rows Table (paginated cap 200 displayed in DOM cleanly) */}
            <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[420px]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="py-2.5 px-3">Row</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Name</th>
                    <th className="py-2.5 px-3">Email</th>
                    <th className="py-2.5 px-3">Phone</th>
                    <th className="py-2.5 px-3">Company</th>
                    <th className="py-2.5 px-3">City</th>
                    <th className="py-2.5 px-3">Source</th>
                    <th className="py-2.5 px-3">Custom Fields</th>
                    <th className="py-2.5 px-3">Validation / Duplicate Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPreviewRows.slice(0, 200).map((row) => (
                    <tr key={`${row.rowNumber}-${row.status}`} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-mono text-slate-500">#{row.rowNumber}</td>
                      <td className="py-2.5 px-3">
                        {row.status === "valid" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" /> Valid
                          </span>
                        ) : row.status === "duplicate" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                            <AlertTriangle className="w-3 h-3" /> Duplicate
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                            <XCircle className="w-3 h-3" /> Invalid
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-slate-900">{row.data?.name || "—"}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">{row.data?.email || "—"}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">
                        {row.data?.phoneNormalized || row.data?.phone || "—"}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{row.data?.company || "—"}</td>
                      <td className="py-2.5 px-3 text-slate-600">{row.data?.city || "—"}</td>
                      <td className="py-2.5 px-3 text-slate-600">{row.data?.source || defaultSource}</td>
                      <td className="py-2.5 px-3 text-[11px]">
                        {Array.isArray(row.data?.customFields) && row.data.customFields.length > 0 ? (
                          <div className="flex flex-wrap gap-1 max-w-xs">
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                              {row.data.customFields.length} field(s)
                            </span>
                            {row.data.customFields.slice(0, 2).map((cf) => (
                              <span
                                key={cf.key}
                                title={`${cf.label}: ${cf.value}`}
                                className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 truncate max-w-[140px]"
                              >
                                {cf.label}: {String(cf.value)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[11px]">
                        {row.reason ? (
                          <span className={row.status === "duplicate" ? "text-amber-700" : "text-rose-700 font-medium"}>
                            {row.reason}
                          </span>
                        ) : Array.isArray(row.warnings) && row.warnings.length > 0 ? (
                          <span className="text-amber-700 font-medium">{row.warnings.join("; ")}</span>
                        ) : (
                          <span className="text-slate-400">Ready to import</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredPreviewRows.length === 0 && (
                    <tr>
                      <td colSpan={10} className="py-8 text-center text-slate-400">
                        No rows match this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {filteredPreviewRows.length > 200 && (
              <p className="text-[11px] text-slate-500">
                Showing first 200 of {filteredPreviewRows.length} rows in preview table. Download the CSV report to inspect all issues.
              </p>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Mapping</span>
              </button>

              <button
                type="button"
                disabled={previewData.summary.valid === 0}
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg shadow-xs cursor-pointer"
              >
                <span>Continue to Confirmation</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* =====================================================================
            STEP 4: CONFIRM IMPORT
        ===================================================================== */}
        {step === 4 && previewData && (
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-6">
            <div className="flex items-start gap-3 pb-4 border-b border-slate-100">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Confirm Lead Import</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Review your final import summary before committing records to the CRM database.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
                <p className="font-bold text-slate-800 uppercase tracking-wider text-[11px]">Import Target & Rules</p>
                <div className="space-y-1.5 text-slate-600">
                  <p>
                    <span className="font-semibold text-slate-800">File:</span> {uploadedFileMeta?.fileName}
                  </p>
                  <p>
                    <span className="font-semibold text-slate-800">Scope:</span> {activeScopeLabel}
                  </p>
                  <p>
                    <span className="font-semibold text-slate-800">Duplicate Policy:</span> Skip existing leads (never overwrite)
                  </p>
                  <p>
                    <span className="font-semibold text-slate-800">Default Source:</span> {defaultSource}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2">
                <p className="font-bold text-slate-800 uppercase tracking-wider text-[11px]">Records Summary</p>
                <div className="space-y-1.5 text-slate-600">
                  <p>
                    <span className="font-semibold text-emerald-700">New leads to import:</span>{" "}
                    <strong className="text-emerald-700">{previewData.summary.valid}</strong>
                  </p>
                  <p>
                    <span className="font-semibold text-amber-700">Duplicates to skip:</span>{" "}
                    <strong className="text-amber-700">{previewData.summary.duplicate}</strong>
                  </p>
                  <p>
                    <span className="font-semibold text-rose-700">Invalid rows skipped/rejected:</span>{" "}
                    <strong className="text-rose-700">{previewData.summary.invalid}</strong>
                  </p>
                  <p>
                    <span className="font-semibold text-slate-800">Batching:</span> Safe chunks of{" "}
                    {EXECUTE_BATCH_SIZE} rows per request
                  </p>
                </div>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-3 text-xs">
              <p className="font-bold text-slate-800 uppercase tracking-wider text-[11px]">
                Column Preservation Summary
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-white border border-emerald-200">
                  <p className="font-semibold text-emerald-800 mb-1">
                    Data That Will Be Imported ({mappingStatus.mappedHeaders.length} column(s))
                  </p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {mappingStatus.mappedHeaders
                      .map((h) => `${h} → ${fieldLabelLookup[columnMapping[h]] || columnMapping[h]}`)
                      .join(", ")}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white border border-slate-200">
                  <p className="font-semibold text-slate-800 mb-1">
                    Columns Excluded From Import ({mappingStatus.unmappedHeaders.length})
                  </p>
                  {mappingStatus.unmappedHeaders.length > 0 ? (
                    <p className="text-[11px] text-amber-700 leading-relaxed">
                      {mappingStatus.unmappedHeaders.join(", ")}
                    </p>
                  ) : (
                    <p className="text-[11px] text-emerald-700">
                      All uploaded columns are mapped — zero columns will be discarded.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {mappingStatus.unmappedHeaders.length > 0 && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-2.5 text-xs text-amber-950">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      {mappingStatus.unmappedHeaders.length} column(s) are still unmapped and their data will NOT be saved
                    </p>
                    <p className="text-[11px] text-amber-800 mt-0.5">
                      Go back to Mapping if you want to create Custom Fields for them, or confirm below to proceed without importing them:{" "}
                      <span className="font-mono font-semibold">{mappingStatus.unmappedHeaders.join(", ")}</span>
                    </p>
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-1 cursor-pointer select-none font-semibold text-amber-900">
                  <input
                    id="unmappedAckCheckbox"
                    type="checkbox"
                    checked={unmappedAckChecked}
                    onChange={(e) => setUnmappedAckChecked(e.target.checked)}
                    className="w-4 h-4 rounded border-amber-400 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    I understand that {mappingStatus.unmappedHeaders.length} unmapped column(s) will be skipped and not stored in the CRM.
                  </span>
                </label>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Preview</span>
              </button>

              <button
                type="button"
                disabled={mappingStatus.unmappedHeaders.length > 0 && !unmappedAckChecked}
                onClick={handleConfirmImport}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-sm cursor-pointer"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Confirm & Start Import</span>
              </button>
            </div>
          </div>
        )}

        {/* =====================================================================
            STEP 5: IMPORT PROGRESS & RESULTS
        ===================================================================== */}
        {step === 5 && (
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {isImporting ? "Importing Leads..." : "Import Complete"}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Batch {importProgress.batchIndex} of {Math.max(1, importProgress.totalBatches)} •{" "}
                  {importProgress.processed} / {importProgress.total} rows processed
                </p>
              </div>
              {!isImporting && importResult?.results?.some((r) => r.outcome !== "imported") && (
                <button
                  type="button"
                  onClick={handleDownloadResultReport}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg shadow-2xs cursor-pointer self-start"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Download Results Report</span>
                </button>
              )}
            </div>

            {/* Progress Bar */}
            <div className="space-y-1.5">
              <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    isImporting ? "bg-indigo-600" : executeError ? "bg-amber-500" : "bg-emerald-600"
                  }`}
                  style={{
                    width: `${
                      importProgress.total > 0
                        ? Math.round((importProgress.processed / importProgress.total) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
            </div>

            {executeError && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{executeError}</span>
                </div>
                {failedChunkRows.length > 0 && !isImporting && (
                  <button
                    type="button"
                    onClick={handleRetryFailedBatches}
                    className="px-3.5 py-1.5 bg-amber-600 text-white font-semibold rounded-lg hover:bg-amber-700 cursor-pointer shrink-0"
                  >
                    Retry Failed Batch
                  </button>
                )}
              </div>
            )}

            {/* Final Breakdown Summary */}
            {importResult && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/90">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Processed</p>
                    <p className="text-2xl font-bold text-slate-900 mt-1">{importResult.summary.total}</p>
                  </div>
                  <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">Imported</p>
                    <p className="text-2xl font-bold text-emerald-700 mt-1">{importResult.summary.imported}</p>
                  </div>
                  <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-blue-700">Skipped</p>
                    <p className="text-2xl font-bold text-blue-700 mt-1">{importResult.summary.skipped}</p>
                  </div>
                  <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-700">Duplicates</p>
                    <p className="text-2xl font-bold text-amber-700 mt-1">{importResult.summary.duplicate}</p>
                  </div>
                  <div className="p-4 rounded-xl bg-rose-50/70 border border-rose-200">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-rose-700">Failed</p>
                    <p className="text-2xl font-bold text-rose-700 mt-1">{importResult.summary.failed}</p>
                  </div>
                </div>

                {/* Result Outcome Filter */}
                <div className="flex flex-wrap items-center gap-2">
                  {[
                    { key: "all", label: `All (${importResult.summary.total})` },
                    { key: "imported", label: `Imported (${importResult.summary.imported})` },
                    { key: "duplicate", label: `Duplicates (${importResult.summary.duplicate})` },
                    { key: "skipped", label: `Skipped (${importResult.summary.skipped})` },
                    { key: "failed", label: `Failed (${importResult.summary.failed})` },
                  ].map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setResultsFilter(tab.key)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                        resultsFilter === tab.key
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[380px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
                      <tr>
                        <th className="py-2.5 px-3">Row</th>
                        <th className="py-2.5 px-3">Outcome</th>
                        <th className="py-2.5 px-3">Lead Name</th>
                        <th className="py-2.5 px-3">Email</th>
                        <th className="py-2.5 px-3">Phone</th>
                        <th className="py-2.5 px-3">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredResultRows.slice(0, 200).map((row, idx) => (
                        <tr key={`${row.rowNumber}-${row.outcome}-${idx}`} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-mono text-slate-500">#{row.rowNumber}</td>
                          <td className="py-2.5 px-3">
                            {row.outcome === "imported" ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3" /> Imported
                              </span>
                            ) : row.outcome === "duplicate" ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                <AlertTriangle className="w-3 h-3" /> Duplicate
                              </span>
                            ) : row.outcome === "skipped" ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                Skipped
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                <XCircle className="w-3 h-3" /> Failed
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-900">{row.name || "—"}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">{row.email || "—"}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">{row.phone || "—"}</td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-600">
                            {row.reason || (row.outcome === "imported" ? "Created in CRM" : "")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {!isImporting && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={resetAllState}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  <span>Import Another File</span>
                </button>

                <div className="flex items-center gap-2.5">
                  <Link
                    href="/leads"
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-xs"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>View Imported Leads</span>
                  </Link>
                  <Link
                    href="/portal"
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                  >
                    <LayoutDashboard className="w-3.5 h-3.5" />
                    <span>CRM Dashboard</span>
                  </Link>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Custom Field Modal (Single & Bulk) */}
      {cfModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Sliders className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {cfModalMode === "bulk"
                      ? `Create Custom Fields (${cfDraftItems.filter((i) => i.selected).length} selected)`
                      : "Create Custom Field From CSV Column"}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    New Custom Fields are scoped strictly to your tenant and defaults to Text so all CSV values are preserved verbatim.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={creatingCustomFields}
                onClick={() => setCfModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitCreateCustomFields} className="flex flex-col flex-1 min-h-0">
              <div className="p-6 overflow-y-auto space-y-4">
                {cfCreateError && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{cfCreateError}</span>
                  </div>
                )}

                {cfDraftItems.map((item, idx) => (
                  <div
                    key={item.header}
                    className={`p-4 rounded-xl border space-y-3 ${
                      item.selected ? "bg-slate-50/70 border-slate-200" : "bg-slate-50/30 border-slate-200/60 opacity-60"
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                      <div className="space-y-1">
                        {cfModalMode === "bulk" && (
                          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={(e) => {
                                const checked = e.target.checked
                                setCfDraftItems((prev) =>
                                  prev.map((d, i) => (i === idx ? { ...d, selected: checked } : d)),
                                )
                              }}
                              className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                            />
                            <span>Include this column</span>
                          </label>
                        )}
                        <p className="text-[11px] text-slate-600 break-all">
                          <span className="font-semibold text-slate-800">Original Header:</span>{" "}
                          <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-800">
                            {item.header}
                          </code>
                        </p>
                        <p className="text-[11px] text-slate-500 font-mono">
                          <span className="font-sans font-semibold text-slate-600">Sample Values:</span>{" "}
                          {item.sampleValues?.length > 0 ? item.sampleValues.join(" | ") : "Empty in sample rows"}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Display Label (max 100 chars)
                        </label>
                        <input
                          type="text"
                          maxLength={100}
                          disabled={!item.selected}
                          value={item.label}
                          onChange={(e) => {
                            const val = e.target.value
                            setCfDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, label: val } : d)),
                            )
                          }}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          placeholder="e.g. Wooden Doors Budget"
                        />
                      </div>

                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Field Key ({item.name.length}/50 chars, lowercase)
                        </label>
                        <input
                          type="text"
                          maxLength={50}
                          disabled={!item.selected}
                          value={item.name}
                          onChange={(e) => {
                            const clean = e.target.value
                              .toLowerCase()
                              .replace(/[^a-z0-9_]+/g, "_")
                              .slice(0, 50)
                            setCfDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, name: clean } : d)),
                            )
                          }}
                          className="w-full px-2.5 py-1.5 font-mono text-[11px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          placeholder="meta_wooden_doors_budget"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">Type</label>
                        <select
                          disabled={!item.selected}
                          value={item.type}
                          onChange={(e) => {
                            const val = e.target.value
                            setCfDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, type: val } : d)),
                            )
                          }}
                          className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          <option value="text">Text</option>
                          <option value="number">Number</option>
                          <option value="date">Date</option>
                          <option value="email">Email</option>
                          <option value="phone">Phone</option>
                          <option value="checkbox">Checkbox</option>
                          <option value="textarea">Textarea</option>
                        </select>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={creatingCustomFields}
                  onClick={() => setCfModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingCustomFields || cfDraftItems.filter((i) => i.selected).length === 0}
                  className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg shadow-xs cursor-pointer"
                >
                  {creatingCustomFields ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Creating Fields...</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" />
                      <span>
                        Create & Map {cfDraftItems.filter((i) => i.selected).length} Custom Field(s)
                      </span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
