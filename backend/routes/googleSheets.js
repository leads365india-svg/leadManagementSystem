const express = require("express")
const mongoose = require("mongoose")
const rateLimit = require("express-rate-limit")
const Account = require("../models/Account")
const User = require("../models/User")
const SpreadsheetOwner = require("../models/SpreadsheetOwner")
const SheetSyncConfig = require("../models/SheetSyncConfig")
const SheetSyncLog = require("../models/SheetSyncLog")
const { authenticate, requireAccountAdmin } = require("../middleware/authMiddleware")
const { runWithTenantContext } = require("../middleware/tenantContext")
const { resolveOrCreateDefaultTenantWorkspaceId } = require("../services/defaultWorkspaceService")
const { getServiceAccountEmail } = require("../services/googleSheetClient")
const { inspectSpreadsheet, syncSingleConfig, runDueSheetSyncs } = require("../services/googleSheetSync")
const { extractSpreadsheetId, safeEqualSecret } = require("../utils/sheetHelpers")

const router = express.Router()
const internalRouter = express.Router()

const manualSyncLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 2,
  keyGenerator: (req) => `${req.user?.tenantId || "anon"}:${req.params?.id || "sheet"}`,
  skip: (req) => req.method === "OPTIONS",
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    return res.status(429).json({
      success: false,
      code: "GOOGLE_SHEET_SYNC_RATE_LIMITED",
      error: "Please wait at least 60 seconds between manual sync requests for this sheet.",
    })
  },
})

function serializeWithId(doc) {
  if (!doc) return null
  const plain = typeof doc.toJSON === "function" ? doc.toJSON() : { ...doc }
  if (!plain.id && plain._id) {
    plain.id = plain._id.toString()
  }
  return plain
}

function getAuthenticatedTenantId(req) {
  const t = req.user?.tenantId ? String(req.user.tenantId).trim() : ""
  return t || null
}

router.use(authenticate, requireAccountAdmin)

router.param("id", (_req, res, next, id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ success: false, error: "Invalid Google Sheet configuration ID." })
  }
  next()
})

// 1. GET /api/integrations/google-sheets/service-account
router.get("/service-account", (_req, res) => {
  return res.status(200).json({
    success: true,
    serviceAccountEmail: getServiceAccountEmail(),
  })
})

// 2. POST /api/integrations/google-sheets/inspect
router.post("/inspect", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const { spreadsheetUrl, spreadsheetUrlOrId, spreadsheetId: bodySpreadsheetId, sheetName, headerRowNumber } =
      req.body || {}
    const spreadsheetId = extractSpreadsheetId(spreadsheetUrlOrId || spreadsheetUrl || bodySpreadsheetId)
    if (!spreadsheetId) {
      return res.status(400).json({ success: false, error: "Valid Google Spreadsheet URL or ID is required." })
    }

    const existingOwner = await SpreadsheetOwner.findOne({ spreadsheetId }).lean()
    if (existingOwner && String(existingOwner.tenantId) !== String(tenantId)) {
      return res.status(409).json({
        success: false,
        code: "SPREADSHEET_OWNED_BY_OTHER_TENANT",
        error: "This Google Spreadsheet is already connected to another CRM organization.",
      })
    }

    const inspection = await inspectSpreadsheet({
      spreadsheetId,
      sheetName,
      headerRowNumber,
    })

    return res.status(200).json({
      success: true,
      data: inspection,
    })
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      code: err.code || undefined,
      error: err.message || "Failed to inspect Google Spreadsheet",
    })
  }
})

// 3. POST /api/integrations/google-sheets
router.post("/", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    const userId = req.user?.id || req.user?._id || null
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const {
      spreadsheetUrl,
      spreadsheetUrlOrId,
      spreadsheetId: bodySpreadsheetId,
      sheetName,
      displayName,
      headerRowNumber = 1,
      sourceTag = "meta_google_sheet",
      externalIdHeader = "id",
      columnMapping = {},
      saveUnmappedAsCustomFields = true,
      defaultAssigneeId = null,
      syncExisting = false,
      workspaceId: requestedWorkspaceId = null,
    } = req.body || {}

    const spreadsheetId = extractSpreadsheetId(spreadsheetUrlOrId || spreadsheetUrl || bodySpreadsheetId)
    if (!spreadsheetId) {
      return res.status(400).json({ success: false, error: "Valid Google Spreadsheet URL or ID is required." })
    }

    const cleanSheetName = String(sheetName || "").trim()
    if (!cleanSheetName) {
      return res.status(400).json({ success: false, error: "Sheet tab name is required." })
    }

    // Fast duplicate check for this tenant + tab
    const existingTabConfig = await SheetSyncConfig.findOne({
      tenantId,
      spreadsheetId,
      sheetName: cleanSheetName,
    }).lean()
    if (existingTabConfig) {
      return res.status(409).json({
        success: false,
        code: "SHEET_TAB_ALREADY_CONNECTED",
        error: `Tab '${cleanSheetName}' from this spreadsheet is already connected.`,
      })
    }

    // Validate ownership claim before hitting Google API
    const existingOwner = await SpreadsheetOwner.findOne({ spreadsheetId }).lean()
    if (existingOwner && String(existingOwner.tenantId) !== String(tenantId)) {
      return res.status(409).json({
        success: false,
        code: "SPREADSHEET_OWNED_BY_OTHER_TENANT",
        error: "This Google Spreadsheet is already connected to another CRM organization.",
      })
    }

    // Inspect spreadsheet to verify access, header hash, and current last row cursor
    const inspection = await inspectSpreadsheet({
      spreadsheetId,
      sheetName: cleanSheetName,
      headerRowNumber,
    })

    // Resolve tenant workspace & optional assignee strictly inside tenant boundary
    const account = await Account.findOne({ accountId: tenantId }).select("workspaceModeEnabled").lean()
    let targetWorkspaceId = null
    if (account && account.workspaceModeEnabled === true) {
      const candidateWsId = requestedWorkspaceId || req.headers?.["x-workspace-id"] || req.workspaceId
      if (candidateWsId && candidateWsId !== "all" && candidateWsId !== "unassigned") {
        targetWorkspaceId = candidateWsId
      } else {
        targetWorkspaceId = await resolveOrCreateDefaultTenantWorkspaceId(tenantId)
      }
    }

    let validAssigneeId = null
    if (defaultAssigneeId) {
      const assigneeDoc = await User.findOne({
        _id: defaultAssigneeId,
        tenantId,
        isActive: { $ne: false },
      })
        .select("_id")
        .lean()
      if (!assigneeDoc) {
        return res.status(400).json({ success: false, error: "Invalid default assignee for this organization." })
      }
      validAssigneeId = assigneeDoc._id
    }

    // Atomically acquire or increment SpreadsheetOwner lock
    let ownerCreated = false
    let ownerDoc = await SpreadsheetOwner.findOneAndUpdate(
      { spreadsheetId, tenantId },
      { $inc: { activeConfigs: 1 } },
      { new: true }
    )
    if (!ownerDoc) {
      try {
        ownerDoc = await SpreadsheetOwner.create({
          spreadsheetId,
          tenantId,
          activeConfigs: 1,
        })
        ownerCreated = true
      } catch (ownerErr) {
        if (ownerErr?.code === 11000) {
          ownerDoc = await SpreadsheetOwner.findOneAndUpdate(
            { spreadsheetId, tenantId },
            { $inc: { activeConfigs: 1 } },
            { new: true }
          )
          if (!ownerDoc) {
            return res.status(409).json({
              success: false,
              code: "SPREADSHEET_OWNED_BY_OTHER_TENANT",
              error: "This Google Spreadsheet is already connected to another CRM organization.",
            })
          }
        } else {
          throw ownerErr
        }
      }
    }

    const safeHeaderRow = inspection.headerRowNumber
    const initialCursorRow = syncExisting
      ? safeHeaderRow
      : Math.max(safeHeaderRow, Number(inspection.currentLastRow || safeHeaderRow))

    let createdConfig
    try {
      createdConfig = await runWithTenantContext(
        {
          tenantId,
          workspaceId: targetWorkspaceId,
          mode: targetWorkspaceId ? "single_workspace" : "standalone",
          isSuperAdmin: false,
        },
        async () => {
          return SheetSyncConfig.create({
            tenantId,
            workspaceId: targetWorkspaceId,
            displayName: String(displayName || `${inspection.spreadsheetTitle} - ${inspection.sheetName}`)
              .trim()
              .slice(0, 140),
            spreadsheetId,
            spreadsheetTitle: inspection.spreadsheetTitle,
            sheetId: inspection.sheetId,
            sheetName: inspection.sheetName,
            headerRowNumber: safeHeaderRow,
            sourceTag: String(sourceTag || "meta_google_sheet").trim() || "meta_google_sheet",
            externalIdHeader: String(externalIdHeader || "id").trim() || "id",
            columnMapping: {
              name: String(columnMapping?.name || "").trim(),
              phone: String(columnMapping?.phone || "").trim(),
              email: String(columnMapping?.email || "").trim(),
              city: String(columnMapping?.city || "").trim(),
              campaign: String(columnMapping?.campaign || "").trim(),
              adset: String(columnMapping?.adset || "").trim(),
              adName: String(columnMapping?.adName || "").trim(),
              formName: String(columnMapping?.formName || "").trim(),
              createdAtSource: String(columnMapping?.createdAtSource || "").trim(),
              notes: String(columnMapping?.notes || "").trim(),
            },
            saveUnmappedAsCustomFields: Boolean(saveUnmappedAsCustomFields),
            defaultAssigneeId: validAssigneeId,
            lastSyncedRow: initialCursorRow,
            lastHeaderHash: inspection.headerHash,
            headerDriftDetected: false,
            status: "active",
            nextRunAfter: new Date(),
            createdBy: userId,
          })
        }
      )
    } catch (createErr) {
      // Roll back SpreadsheetOwner increment/creation if config creation fails
      if (ownerCreated) {
        await SpreadsheetOwner.deleteOne({ spreadsheetId, tenantId, activeConfigs: { $lte: 1 } }).catch(() => {})
      } else {
        await SpreadsheetOwner.updateOne(
          { spreadsheetId, tenantId, activeConfigs: { $gt: 0 } },
          { $inc: { activeConfigs: -1 } }
        ).catch(() => {})
      }
      if (createErr?.code === 11000) {
        return res.status(409).json({
          success: false,
          code: "SHEET_TAB_ALREADY_CONNECTED",
          error: `Tab '${inspection.sheetName}' from this spreadsheet is already connected.`,
        })
      }
      throw createErr
    }

    let initialSync = null
    if (syncExisting) {
      initialSync = await syncSingleConfig(createdConfig._id, { trigger: "initial" })
    }

    const freshConfig = await SheetSyncConfig.findOne({ _id: createdConfig._id, tenantId }).lean()
    const payloadConfig = serializeWithId(freshConfig || createdConfig)
    return res.status(201).json({
      success: true,
      data: payloadConfig,
      config: payloadConfig,
      initialSync,
    })
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      code: err.code || undefined,
      error: err.message || "Failed to connect Google Sheet",
    })
  }
})

// 4. GET /api/integrations/google-sheets
router.get("/", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const configs = await SheetSyncConfig.find({ tenantId })
      .sort({ createdAt: -1 })
      .lean()

    return res.status(200).json({
      success: true,
      serviceAccountEmail: getServiceAccountEmail(),
      count: configs.length,
      data: configs.map(serializeWithId),
    })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Failed to list Google Sheets" })
  }
})

// 5. GET /api/integrations/google-sheets/:id
router.get("/:id", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const config = await SheetSyncConfig.findOne({ _id: req.params.id, tenantId }).lean()
    if (!config) {
      return res.status(404).json({ success: false, error: "Google Sheet configuration not found" })
    }

    return res.status(200).json({ success: true, data: serializeWithId(config) })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Failed to fetch Google Sheet config" })
  }
})

// 6. PATCH /api/integrations/google-sheets/:id
router.patch("/:id", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const existing = await SheetSyncConfig.findOne({ _id: req.params.id, tenantId })
    if (!existing) {
      return res.status(404).json({ success: false, error: "Google Sheet configuration not found" })
    }

    const body = req.body || {}
    if (body.displayName !== undefined) existing.displayName = String(body.displayName).trim().slice(0, 140)
    if (body.sourceTag !== undefined) existing.sourceTag = String(body.sourceTag).trim() || "meta_google_sheet"
    if (body.externalIdHeader !== undefined) existing.externalIdHeader = String(body.externalIdHeader).trim() || "id"
    if (body.saveUnmappedAsCustomFields !== undefined) {
      existing.saveUnmappedAsCustomFields = Boolean(body.saveUnmappedAsCustomFields)
    }
    if (body.headerRowNumber !== undefined) {
      existing.headerRowNumber = Math.min(20, Math.max(1, parseInt(body.headerRowNumber, 10) || 1))
    }

    if (body.defaultAssigneeId !== undefined) {
      if (!body.defaultAssigneeId) {
        existing.defaultAssigneeId = null
      } else {
        const assignee = await User.findOne({
          _id: body.defaultAssigneeId,
          tenantId,
          isActive: { $ne: false },
        })
          .select("_id")
          .lean()
        if (!assignee) {
          return res.status(400).json({ success: false, error: "Invalid default assignee for this organization." })
        }
        existing.defaultAssigneeId = assignee._id
      }
    }

    if (body.columnMapping && typeof body.columnMapping === "object") {
      existing.columnMapping = {
        name: String(body.columnMapping.name ?? existing.columnMapping?.name ?? "").trim(),
        phone: String(body.columnMapping.phone ?? existing.columnMapping?.phone ?? "").trim(),
        email: String(body.columnMapping.email ?? existing.columnMapping?.email ?? "").trim(),
        city: String(body.columnMapping.city ?? existing.columnMapping?.city ?? "").trim(),
        campaign: String(body.columnMapping.campaign ?? existing.columnMapping?.campaign ?? "").trim(),
        adset: String(body.columnMapping.adset ?? existing.columnMapping?.adset ?? "").trim(),
        adName: String(body.columnMapping.adName ?? existing.columnMapping?.adName ?? "").trim(),
        formName: String(body.columnMapping.formName ?? existing.columnMapping?.formName ?? "").trim(),
        createdAtSource: String(
          body.columnMapping.createdAtSource ?? existing.columnMapping?.createdAtSource ?? ""
        ).trim(),
        notes: String(body.columnMapping.notes ?? existing.columnMapping?.notes ?? "").trim(),
      }
      existing.headerDriftDetected = false
    }

    if (body.clearHeaderDrift === true) {
      existing.headerDriftDetected = false
    }

    if (body.status === "paused") {
      existing.status = "paused"
    } else if (body.status === "active") {
      existing.status = "active"
      existing.nextRunAfter = new Date()
      existing.consecutiveFailures = 0
      existing.lastError = null
      existing.lastErrorCode = null
    }

    await existing.save()
    return res.status(200).json({ success: true, data: existing })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Failed to update Google Sheet configuration" })
  }
})

// 7. POST /api/integrations/google-sheets/:id/sync-now
router.post("/:id/sync-now", manualSyncLimiter, async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const config = await SheetSyncConfig.findOne({ _id: req.params.id, tenantId }).lean()
    if (!config) {
      return res.status(404).json({ success: false, error: "Google Sheet configuration not found" })
    }

    const result = await syncSingleConfig(config._id, { trigger: "manual" })
    return res.status(200).json({
      success: result.status !== "failed",
      data: result,
      ...(result.status === "failed" ? { error: result.error } : {}),
    })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Manual sync failed" })
  }
})

// 8. POST /api/integrations/google-sheets/:id/rescan
router.post("/:id/rescan", manualSyncLimiter, async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const config = await SheetSyncConfig.findOne({ _id: req.params.id, tenantId }).lean()
    if (!config) {
      return res.status(404).json({ success: false, error: "Google Sheet configuration not found" })
    }

    const result = await syncSingleConfig(config._id, { trigger: "rescan", isRescan: true })
    return res.status(200).json({
      success: result.status !== "failed",
      data: result,
      ...(result.status === "failed" ? { error: result.error } : {}),
    })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Full rescan failed" })
  }
})

// 9. GET /api/integrations/google-sheets/:id/logs
router.get("/:id/logs", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const config = await SheetSyncConfig.findOne({ _id: req.params.id, tenantId }).select("_id").lean()
    if (!config) {
      return res.status(404).json({ success: false, error: "Google Sheet configuration not found" })
    }

    const logs = await SheetSyncLog.find({ tenantId, configId: config._id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean()

    return res.status(200).json({
      success: true,
      count: logs.length,
      data: logs.map(serializeWithId),
    })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Failed to load sync logs" })
  }
})

// 10. DELETE /api/integrations/google-sheets/:id
router.delete("/:id", async (req, res) => {
  try {
    const tenantId = getAuthenticatedTenantId(req)
    if (!tenantId) {
      return res.status(403).json({ success: false, error: "Tenant context required" })
    }

    const deleted = await SheetSyncConfig.findOneAndDelete({ _id: req.params.id, tenantId }).lean()
    if (!deleted) {
      return res.status(404).json({ success: false, error: "Google Sheet configuration not found" })
    }

    // Decrement or release global SpreadsheetOwner lock so another tenant may connect if released
    const updatedOwner = await SpreadsheetOwner.findOneAndUpdate(
      { spreadsheetId: deleted.spreadsheetId, tenantId },
      { $inc: { activeConfigs: -1 } },
      { new: true }
    )
    if (updatedOwner && updatedOwner.activeConfigs <= 0) {
      await SpreadsheetOwner.deleteOne({
        spreadsheetId: deleted.spreadsheetId,
        tenantId,
        activeConfigs: { $lte: 0 },
      })
    }

    // Clean sync logs for this config while leaving all synced Lead records untouched
    await SheetSyncLog.deleteMany({ tenantId, configId: deleted._id }).catch(() => {})

    return res.status(200).json({
      success: true,
      message: "Google Sheet disconnected successfully. Synced leads were preserved.",
    })
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message || "Failed to disconnect Google Sheet" })
  }
})

// Internal secret-protected cron endpoint: POST /api/internal/google-sheets/run-sync
internalRouter.post("/run-sync", async (req, res) => {
  try {
    const providedSecret = req.header("x-sync-secret") || ""
    const expectedSecret = process.env.SHEET_SYNC_CRON_SECRET || ""
    if (!safeEqualSecret(providedSecret, expectedSecret)) {
      return res.status(401).json({
        success: false,
        error: "Unauthorized: Invalid or missing x-sync-secret header.",
      })
    }

    const summary = await runDueSheetSyncs()
    return res.status(200).json({
      success: true,
      ...summary,
    })
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message || "Internal Google Sheets sync run failed",
    })
  }
})

module.exports = {
  router,
  internalRouter,
}
