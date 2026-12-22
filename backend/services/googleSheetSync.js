const mongoose = require("mongoose")
const Account = require("../models/Account")
const User = require("../models/User")
const Lead = require("../models/Lead")
const SheetSyncConfig = require("../models/SheetSyncConfig")
const SheetSyncLog = require("../models/SheetSyncLog")
const { runWithTenantContext } = require("../middleware/tenantContext")
const { resolveOrCreateDefaultTenantWorkspaceId } = require("./defaultWorkspaceService")
const googleSheetClient = require("./googleSheetClient")
const {
  extractSpreadsheetId,
  escapeSheetTab,
  normalizeHeader,
  hashHeaders,
  cleanPhone,
  buildExternalLeadId,
  suggestMapping,
} = require("../utils/sheetHelpers")

function trimTrailingEmptyCells(row = []) {
  const arr = Array.isArray(row) ? row.map((v) => (v === undefined || v === null ? "" : String(v).trim())) : []
  let last = arr.length - 1
  while (last >= 0 && arr[last] === "") {
    last--
  }
  return arr.slice(0, last + 1)
}

function buildHeaderIndexMaps(headers = []) {
  const exactMap = new Map()
  const normMap = new Map()
  headers.forEach((h, idx) => {
    const raw = String(h || "").trim()
    if (!raw) return
    const exactKey = raw.toLowerCase()
    if (!exactMap.has(exactKey)) exactMap.set(exactKey, idx)
    const normKey = normalizeHeader(raw)
    if (normKey && !normMap.has(normKey)) normMap.set(normKey, idx)
  })
  return { exactMap, normMap }
}

function readMappedCell(row = [], headerName = "", { exactMap, normMap }) {
  const cleanHeader = String(headerName || "").trim()
  if (!cleanHeader) return ""
  let idx = exactMap.get(cleanHeader.toLowerCase())
  if (idx === undefined) {
    idx = normMap.get(normalizeHeader(cleanHeader))
  }
  if (idx === undefined || idx < 0 || idx >= row.length) return ""
  const val = row[idx]
  return val === undefined || val === null ? "" : String(val).trim()
}

/**
 * Resolve the last populated 1-based row index on a Google Sheet tab.
 */
async function getCurrentLastRow(sheets, spreadsheetId, sheetName) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${escapeSheetTab(sheetName)}!A:ZZ`,
  })
  const rows = Array.isArray(res?.data?.values) ? res.data.values : []
  return rows.length
}

/**
 * Inspect spreadsheet metadata, tabs, header row, sample rows, and suggested column mapping.
 */
async function inspectSpreadsheet({
  spreadsheetUrlOrId,
  spreadsheetUrl,
  spreadsheetId: directId,
  sheetName,
  headerRowNumber = 1,
} = {}) {
  const spreadsheetId = extractSpreadsheetId(spreadsheetUrlOrId || spreadsheetUrl || directId)
  if (!spreadsheetId) {
    const err = new Error("Invalid Google Spreadsheet URL or ID.")
    err.statusCode = 400
    throw err
  }

  const headerRow = Math.min(20, Math.max(1, parseInt(headerRowNumber, 10) || 1))
  const sheets = googleSheetClient.getSheetsClient()

  let metaRes
  try {
    metaRes = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: "properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)",
    })
  } catch (err) {
    const parsed = googleSheetClient.extractGoogleError(err)
    const wrapped = new Error(parsed.message)
    wrapped.statusCode = parsed.statusCode
    wrapped.code = parsed.googleCode
    throw wrapped
  }

  const rawSheets = Array.isArray(metaRes?.data?.sheets) ? metaRes.data.sheets : []
  const tabs = rawSheets
    .map((s) => s?.properties)
    .filter(Boolean)
    .map((p) => ({
      sheetId: Number(p.sheetId || 0),
      title: String(p.title || "Sheet1"),
      rowCount: Number(p.gridProperties?.rowCount || 0),
    }))

  if (tabs.length === 0) {
    const err = new Error("This Google Spreadsheet has no accessible sheet tabs.")
    err.statusCode = 404
    throw err
  }

  let selectedTab = tabs[0]
  if (sheetName && String(sheetName).trim()) {
    const requested = String(sheetName).trim()
    const exactTab = tabs.find((t) => t.title === requested)
    const ciTab = tabs.find((t) => t.title.toLowerCase() === requested.toLowerCase())
    if (!exactTab && !ciTab) {
      const err = new Error(`Sheet tab '${requested}' was not found in this spreadsheet.`)
      err.statusCode = 404
      throw err
    }
    selectedTab = exactTab || ciTab
  }

  let valuesRes
  try {
    valuesRes = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${escapeSheetTab(selectedTab.title)}!A${headerRow}:ZZ${headerRow + 4}`,
    })
  } catch (err) {
    const parsed = googleSheetClient.extractGoogleError(err)
    const wrapped = new Error(parsed.message)
    wrapped.statusCode = parsed.statusCode
    wrapped.code = parsed.googleCode
    throw wrapped
  }

  const allPreviewRows = Array.isArray(valuesRes?.data?.values) ? valuesRes.data.values : []
  const rawHeaders = trimTrailingEmptyCells(allPreviewRows[0] || [])
  const headers = rawHeaders.map((h, i) => h || `column_${i + 1}`)

  const sampleRows = allPreviewRows
    .slice(1, 4)
    .filter((row) => Array.isArray(row) && row.some((cell) => String(cell ?? "").trim() !== ""))
    .map((row) => {
      const obj = {}
      headers.forEach((header, idx) => {
        obj[header] = row[idx] !== undefined && row[idx] !== null ? String(row[idx]).trim() : ""
      })
      return obj
    })

  const currentLastRow = await getCurrentLastRow(sheets, spreadsheetId, selectedTab.title)

  return {
    spreadsheetId,
    spreadsheetTitle: String(metaRes?.data?.properties?.title || spreadsheetId).trim(),
    sheetId: selectedTab.sheetId,
    sheetName: selectedTab.title,
    sheets: tabs,
    headerRowNumber: headerRow,
    headers,
    sampleRows,
    suggestedMapping: suggestMapping(headers),
    headerHash: hashHeaders(headers),
    currentLastRow,
  }
}

/**
 * Atomically acquire an exclusive lease lock on a SheetSyncConfig.
 */
async function acquireLock(configId) {
  const lockMs = Math.max(10000, Number(process.env.SHEET_SYNC_LOCK_MS || 180000))
  const now = new Date()
  const lockUntil = new Date(now.getTime() + lockMs)

  return SheetSyncConfig.findOneAndUpdate(
    {
      _id: configId,
      $or: [{ syncLockUntil: null }, { syncLockUntil: { $lte: now } }],
    },
    { $set: { syncLockUntil: lockUntil } },
    { new: true }
  ).setOptions({ skipTenantFilter: true })
}

/**
 * Release the exclusive lease lock while applying state/cursor updates cleanly.
 */
async function releaseLock(configId, setFields = {}, incFields = null) {
  const update = {
    $set: {
      syncLockUntil: null,
      ...setFields,
    },
  }
  if (incFields && Object.keys(incFields).length > 0) {
    update.$inc = incFields
  }
  return SheetSyncConfig.updateOne({ _id: configId }, update).setOptions({ skipTenantFilter: true })
}

/**
 * Sync a single connected Sheet tab config within bounded row window & strict tenant isolation.
 */
async function syncSingleConfig(configOrId, { trigger = "cron", isRescan = false, maxRowsPerRun } = {}) {
  const startedAt = Date.now()
  const configId = configOrId?._id || configOrId
  if (!configId) {
    return { status: "skipped", reason: "missing_config_id", fetched: 0, inserted: 0, duplicates: 0, skipped: 0 }
  }

  const lockedDoc = await acquireLock(configId)
  if (!lockedDoc) {
    return {
      status: "skipped",
      reason: "locked",
      configId: String(configId),
      fetched: 0,
      inserted: 0,
      duplicates: 0,
      skipped: 0,
    }
  }

  const cfg = lockedDoc.toObject ? lockedDoc.toObject() : lockedDoc
  const tenantId = cfg.tenantId
  const now = new Date()
  let targetWorkspaceId = null

  try {
    const account = await Account.findOne({ accountId: tenantId })
      .select("workspaceModeEnabled status")
      .lean()

    if (account && account.status === "suspended") {
      await releaseLock(cfg._id, {
        status: "paused",
        lastErrorCode: "ACCOUNT_SUSPENDED",
        lastError: "Tenant account is suspended",
      })
      return {
        status: "skipped",
        reason: "account_suspended",
        configId: String(cfg._id),
        fetched: 0,
        inserted: 0,
        duplicates: 0,
        skipped: 0,
      }
    }

    if (account && account.workspaceModeEnabled === true) {
      targetWorkspaceId = cfg.workspaceId || (await resolveOrCreateDefaultTenantWorkspaceId(tenantId))
    }

    let assigneeUser = null
    if (cfg.defaultAssigneeId) {
      assigneeUser = await User.findOne({
        _id: cfg.defaultAssigneeId,
        tenantId,
        isActive: { $ne: false },
      })
        .select("_id name")
        .lean()
    }

    const sheets = googleSheetClient.getSheetsClient()
    const headerRow = Math.min(20, Math.max(1, Number(cfg.headerRowNumber || 1)))
    const escapedTab = escapeSheetTab(cfg.sheetName)

    const headerRes = await sheets.spreadsheets.values.get({
      spreadsheetId: cfg.spreadsheetId,
      range: `${escapedTab}!A${headerRow}:ZZ${headerRow}`,
    })
    const liveHeaders = trimTrailingEmptyCells(headerRes?.data?.values?.[0] || [])
    const currentHeaderHash = hashHeaders(liveHeaders)
    const driftTriggered = Boolean(
      cfg.lastHeaderHash && liveHeaders.length > 0 && currentHeaderHash !== cfg.lastHeaderHash
    )
    const nextHeaderDrift = Boolean(cfg.headerDriftDetected || driftTriggered)
    const headerMaps = buildHeaderIndexMaps(liveHeaders)

    const batchLimit = Math.max(
      1,
      Number(maxRowsPerRun || process.env.SHEET_SYNC_MAX_ROWS_PER_RUN || 500)
    )
    const cursorBase = isRescan ? headerRow : Math.max(headerRow, Number(cfg.lastSyncedRow || headerRow))
    const startRow = cursorBase + 1
    const fetchEndRow = startRow + batchLimit

    const dataRes = await sheets.spreadsheets.values.get({
      spreadsheetId: cfg.spreadsheetId,
      range: `${escapedTab}!A${startRow}:ZZ${fetchEndRow}`,
    })

    const rawRows = Array.isArray(dataRes?.data?.values) ? dataRes.data.values : []
    const hasMoreRows = rawRows.length > batchLimit
    const rowsToProcess = hasMoreRows ? rawRows.slice(0, batchLimit) : rawRows

    if (rowsToProcess.length === 0) {
      const nextRunAfter = new Date(now.getTime() + 90 * 1000)
      await releaseLock(cfg._id, {
        lastHeaderHash: currentHeaderHash || cfg.lastHeaderHash || "",
        headerDriftDetected: nextHeaderDrift,
        status: cfg.status === "paused" && trigger === "cron" ? "paused" : "active",
        nextRunAfter,
        consecutiveFailures: 0,
        lastSyncedAt: now,
        lastSuccessAt: now,
        lastError: null,
        lastErrorCode: null,
      })

      await runWithTenantContext(
        {
          tenantId,
          workspaceId: targetWorkspaceId,
          mode: targetWorkspaceId ? "single_workspace" : "standalone",
          isSuperAdmin: false,
        },
        async () => {
          await SheetSyncLog.create({
            tenantId,
            workspaceId: targetWorkspaceId,
            configId: cfg._id,
            trigger: isRescan ? "rescan" : trigger,
            status: "success",
            startRow,
            endRow: startRow - 1,
            fetched: 0,
            inserted: 0,
            duplicates: 0,
            skipped: 0,
            durationMs: Date.now() - startedAt,
          })
        }
      )

      return {
        status: "success",
        configId: String(cfg._id),
        headerDriftDetected: nextHeaderDrift,
        fetched: 0,
        inserted: 0,
        duplicates: 0,
        skipped: 0,
        hasMoreRows: false,
      }
    }

    const mapping = cfg.columnMapping || {}
    const mappedHeaderNormSet = new Set(
      [
        cfg.externalIdHeader || "id",
        mapping.name,
        mapping.phone,
        mapping.email,
        mapping.city,
        mapping.campaign,
        mapping.adset,
        mapping.adName,
        mapping.formName,
        mapping.createdAtSource,
        mapping.notes,
      ]
        .filter(Boolean)
        .map((h) => normalizeHeader(h))
    )

    const leadDocs = []
    let skipped = 0

    for (let i = 0; i < rowsToProcess.length; i++) {
      const row = Array.isArray(rowsToProcess[i]) ? rowsToProcess[i] : []
      const rowNumber = startRow + i
      const isCompletelyBlank = row.every((cell) => String(cell ?? "").trim() === "")
      if (isCompletelyBlank) {
        continue
      }

      const rawName = readMappedCell(row, mapping.name, headerMaps)
      const rawPhone = readMappedCell(row, mapping.phone, headerMaps)
      const rawEmail = readMappedCell(row, mapping.email, headerMaps)
      const rawCity = readMappedCell(row, mapping.city, headerMaps)
      const rawCampaign = readMappedCell(row, mapping.campaign, headerMaps)
      const rawAdset = readMappedCell(row, mapping.adset, headerMaps)
      const rawAdName = readMappedCell(row, mapping.adName, headerMaps)
      const rawFormName = readMappedCell(row, mapping.formName, headerMaps)
      const rawCreatedAt = readMappedCell(row, mapping.createdAtSource, headerMaps)
      const rawNotes = readMappedCell(row, mapping.notes, headerMaps)
      const rawExternalId = readMappedCell(row, cfg.externalIdHeader || "id", headerMaps)

      const cleanedPhone = cleanPhone(rawPhone)
      const cleanEmail = rawEmail ? rawEmail.toLowerCase().trim() : ""

      if (!rawName && !cleanedPhone && !rawPhone && !cleanEmail) {
        skipped++
        continue
      }

      let safeName = rawName.trim()
      if (safeName.length < 2) {
        safeName = cleanedPhone ? `Lead (${cleanedPhone})` : cleanEmail || "Google Sheet Lead"
      }
      if (safeName.length > 100) {
        safeName = safeName.slice(0, 100).trim()
      }

      const externalLeadId = buildExternalLeadId({
        rawId: rawExternalId,
        name: safeName,
        phone: cleanedPhone || rawPhone,
        email: cleanEmail,
        rowNumber,
        spreadsheetId: cfg.spreadsheetId,
      })
      const metaLeadId = externalLeadId.startsWith("meta:") ? externalLeadId.slice(5) : undefined

      let createdAt = now
      if (rawCreatedAt) {
        const parsed = new Date(rawCreatedAt)
        if (!Number.isNaN(parsed.getTime())) {
          createdAt = parsed
        }
      }

      const customFieldsMap = {}
      const structuredCustomFields = []
      if (cfg.saveUnmappedAsCustomFields !== false) {
        liveHeaders.forEach((h, idx) => {
          const cleanH = String(h || "").trim()
          if (!cleanH) return
          const normH = normalizeHeader(cleanH)
          if (!normH || mappedHeaderNormSet.has(normH)) return
          const cellVal = row[idx] !== undefined && row[idx] !== null ? String(row[idx]).trim() : ""
          if (!cellVal) return
          customFieldsMap[cleanH] = cellVal
          structuredCustomFields.push({
            key: normH,
            label: cleanH,
            value: cellVal,
            type: "text",
            order: structuredCustomFields.length + 1,
          })
        })
      }

      const leadDoc = {
        tenantId,
        workspaceId: targetWorkspaceId,
        name: safeName,
        phone: cleanedPhone || rawPhone || "",
        phoneNormalized: cleanedPhone || "",
        email: cleanEmail || "",
        city: rawCity || "",
        status: "New",
        source: cfg.sourceTag || "meta_google_sheet",
        campaignName: rawCampaign || "",
        adsetName: rawAdset || "",
        adName: rawAdName || "",
        ...(rawFormName ? { formName: rawFormName } : {}),
        message: rawNotes ? rawNotes.slice(0, 2000) : "",
        externalLeadId,
        externalSource: "google_sheets",
        sheetConfigId: cfg._id,
        ...(metaLeadId ? { metaLeadId } : {}),
        ...(assigneeUser
          ? {
              ownerId: assigneeUser._id,
              assignedStaffId: assigneeUser._id.toString(),
              assignedTo: assigneeUser.name,
            }
          : {
              assignedStaffId: "unassigned",
              assignedTo: "Unassigned",
            }),
        customFields: structuredCustomFields,
        createdAt,
        lastActivityAt: createdAt,
        metadata: {
          sheetConfigId: String(cfg._id),
          spreadsheetId: cfg.spreadsheetId,
          sheetName: cfg.sheetName,
          sheetRowNumber: rowNumber,
          ...(rawFormName ? { formName: rawFormName } : {}),
          ...(rawCreatedAt ? { createdAtSource: rawCreatedAt } : {}),
          customFields: structuredCustomFields,
          customFieldsMap,
        },
      }

      leadDocs.push(leadDoc)
    }

    let inserted = 0
    let duplicates = 0

    await runWithTenantContext(
      {
        tenantId,
        workspaceId: targetWorkspaceId,
        mode: targetWorkspaceId ? "single_workspace" : "standalone",
        isSuperAdmin: false,
      },
      async () => {
        if (leadDocs.length > 0) {
          try {
            const insertedDocs = await Lead.insertMany(leadDocs, { ordered: false })
            inserted += Array.isArray(insertedDocs) ? insertedDocs.length : leadDocs.length
          } catch (bulkErr) {
            if (Array.isArray(bulkErr?.writeErrors)) {
              const dupErrs = bulkErr.writeErrors.filter((e) => (e?.code ?? e?.err?.code) === 11000).length
              const otherErrs = bulkErr.writeErrors.length - dupErrs
              const actualInserted = Number.isFinite(bulkErr?.result?.insertedCount)
                ? bulkErr.result.insertedCount
                : Array.isArray(bulkErr?.insertedDocs)
                  ? bulkErr.insertedDocs.length
                  : Math.max(0, leadDocs.length - bulkErr.writeErrors.length)
              inserted += actualInserted
              duplicates += dupErrs
              skipped += otherErrs
            } else if (bulkErr?.code === 11000) {
              duplicates += 1
            } else {
              throw bulkErr
            }
          }
        }

        const processedEndRow = startRow + rowsToProcess.length - 1
        await SheetSyncLog.create({
          tenantId,
          workspaceId: targetWorkspaceId,
          configId: cfg._id,
          trigger: isRescan ? "rescan" : trigger,
          status: skipped > 0 && inserted === 0 && duplicates === 0 ? "partial" : "success",
          startRow,
          endRow: processedEndRow,
          fetched: rowsToProcess.length,
          inserted,
          duplicates,
          skipped,
          durationMs: Date.now() - startedAt,
        })
      }
    )

    const processedEndRow = startRow + rowsToProcess.length - 1
    const nextCursorRow = Math.max(Number(cfg.lastSyncedRow || headerRow), processedEndRow)
    const nextRunAfter = hasMoreRows ? now : new Date(now.getTime() + 90 * 1000)

    await releaseLock(
      cfg._id,
      {
        lastSyncedRow: nextCursorRow,
        lastHeaderHash: currentHeaderHash || cfg.lastHeaderHash || "",
        headerDriftDetected: nextHeaderDrift,
        status: cfg.status === "paused" && trigger === "cron" ? "paused" : "active",
        nextRunAfter,
        consecutiveFailures: 0,
        lastSyncedAt: now,
        lastSuccessAt: now,
        lastError: null,
        lastErrorCode: null,
      },
      {
        "stats.totalFetched": rowsToProcess.length,
        "stats.totalInserted": inserted,
        "stats.totalDuplicates": duplicates,
        "stats.totalSkipped": skipped,
      }
    )

    return {
      status: "success",
      configId: String(cfg._id),
      startRow,
      endRow: processedEndRow,
      fetched: rowsToProcess.length,
      inserted,
      duplicates,
      skipped,
      hasMoreRows,
      headerDriftDetected: nextHeaderDrift,
    }
  } catch (err) {
    const { statusCode, googleCode, message } = googleSheetClient.extractGoogleError(err)
    const nextFailures = Number(cfg.consecutiveFailures || 0) + 1
    const backoffMinutes = Math.min(60, 2 ** Math.min(nextFailures, 6))
    const nextRunAfter = new Date(now.getTime() + backoffMinutes * 60 * 1000)

    const nextStatus =
      statusCode === 403
        ? "auth_revoked"
        : statusCode === 404
          ? "not_found"
          : cfg.status === "paused" && trigger === "cron"
            ? "paused"
            : "error"

    await releaseLock(cfg._id, {
      status: nextStatus,
      consecutiveFailures: nextFailures,
      nextRunAfter,
      lastSyncedAt: now,
      lastErrorCode: googleCode,
      lastError: String(message).slice(0, 500),
    })

    try {
      await runWithTenantContext(
        {
          tenantId,
          workspaceId: targetWorkspaceId,
          mode: targetWorkspaceId ? "single_workspace" : "standalone",
          isSuperAdmin: false,
        },
        async () => {
          await SheetSyncLog.create({
            tenantId,
            workspaceId: targetWorkspaceId,
            configId: cfg._id,
            trigger: isRescan ? "rescan" : trigger,
            status: "failed",
            durationMs: Date.now() - startedAt,
            errorCode: googleCode,
            errorMessage: String(message).slice(0, 500),
          })
        }
      )
    } catch (_) {}

    return {
      status: "failed",
      configId: String(cfg._id),
      statusCode,
      errorCode: googleCode,
      error: message,
      nextStatus,
      backoffMinutes,
    }
  }
}

/**
 * Poll and sync all due active SheetSyncConfigs with bounded concurrency & error isolation.
 */
async function runDueSheetSyncs() {
  const now = new Date()
  const dueConfigs = await SheetSyncConfig.find({
    status: "active",
    nextRunAfter: { $lte: now },
    $or: [{ syncLockUntil: null }, { syncLockUntil: { $lte: now } }],
  })
    .setOptions({ skipTenantFilter: true })
    .sort({ nextRunAfter: 1 })
    .limit(50)
    .select("_id")
    .lean()

  if (dueConfigs.length === 0) {
    return { dueCount: 0, processed: 0, results: [] }
  }

  const concurrency = Math.max(1, Number(process.env.SHEET_SYNC_CONCURRENCY || 4))
  const queue = [...dueConfigs]
  const results = []

  const runWorker = async () => {
    while (queue.length > 0) {
      const next = queue.shift()
      if (!next) break
      try {
        const res = await syncSingleConfig(next._id, { trigger: "cron" })
        results.push(res)
      } catch (err) {
        results.push({
          status: "failed",
          configId: String(next._id),
          error: err?.message || "Unexpected sync error",
        })
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, () => runWorker())
  await Promise.all(workers)

  return {
    dueCount: dueConfigs.length,
    processed: results.length,
    results,
  }
}

module.exports = {
  inspectSpreadsheet,
  getCurrentLastRow,
  acquireLock,
  releaseLock,
  syncSingleConfig,
  runDueSheetSyncs,
}
