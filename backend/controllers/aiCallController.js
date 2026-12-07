const mongoose = require("mongoose")
const Call = require("../models/Call")
const Lead = require("../models/Lead")
const FollowUp = require("../models/FollowUp")
const { AITranscript } = require("../models/AITranscript")
const { AICallAnalysis } = require("../models/AICallAnalysis")
const { AIUsageLedger } = require("../models/AIUsageLedger")
const { enqueueCallIntelligenceJob, processCallIntelligenceJob } = require("../services/aiCallProcessingPipeline")
const { getTenantUsageStats } = require("../services/aiUsageService")
const { getEffectiveTenant, applyWorkspaceScope } = require("../middleware/tenantContext")
const audit = require("../services/auditService")
const { isTenantFeatureEnabled } = require("../services/trialEntitlementService")

/**
 * Helper to verify RBAC authority for AI report deletions
 */
function canManageAiReports(user) {
  if (!user) return false
  if (user.role === "super_admin" || user.role === "superadmin" || user.isSuperAdmin) return true
  if (user.role === "account_admin" || user.role === "admin" || user.role === "workspace_admin") return true
  const permissions = Array.isArray(user.permissions) ? user.permissions : []
  return permissions.some((p) =>
    p === "*" ||
    p === "calls.*" ||
    p === "calls.delete" ||
    p === "calls.manage" ||
    p === "calls.edit" ||
    p === "ai.*" ||
    p === "ai.manage" ||
    p === "ai.delete"
  )
}

/**
 * AI Call Intelligence Controller - Phase 3
 * 
 * Provides authenticated, tenant-isolated endpoints for:
 * - Triggering analysis for recorded calls
 * - Polling processing status
 * - Fetching transcript and intelligence analysis
 * - Reprocessing calls
 * - Querying dashboard metrics and usage summaries
 */

function getTenantId(req) {
  const effective = getEffectiveTenant ? getEffectiveTenant(req) : {}
  return effective.tenantId || req.tenantId || req.user?.tenantId
}

/**
 * 1. POST /api/ai-calls/:callId/analyze
 * Triggers or enqueues AI Call Intelligence processing for an eligible recorded call.
 */
async function triggerCallAnalysis(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const aiEnabled = await isTenantFeatureEnabled(tenantId, "aiCallSummary")
    if (!aiEnabled) {
      return res.status(403).json({
        success: false,
        code: "FEATURE_LOCKED_PLAN",
        feature: "aiCallSummary",
        error: "AI Call Summary is not included in your current plan. Upgrade to Professional or Custom to unlock AI call transcription and analysis.",
        message: "AI Call Summary is not included in your current plan. Upgrade to Professional or Custom to unlock AI call transcription and analysis.",
      })
    }

    const { callId } = req.params
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ success: false, message: "Invalid callId format" })
    }

    const callFilter = applyWorkspaceScope({ _id: callId, tenantId }, req)
    const call = await Call.findOne(callFilter)
    if (!call) {
      return res.status(404).json({ success: false, message: "Call not found" })
    }

    const hasRecording = Boolean(
      call.hasRecording ||
      call.recording?.status === "stored" ||
      call.recording?.fileId ||
      call.recording?.mp3FileId ||
      call.recordingFileId ||
      call.recordingUrl
    )

    if (!hasRecording) {
      return res.status(400).json({
        success: false,
        message: "This call does not have an available audio recording for AI analysis.",
      })
    }

    const force = Boolean(req.body?.force)
    const [latestTranscript, latestAnalysis] = await Promise.all([
      AITranscript.findOne({ tenantId, callId: call._id }).sort({ version: -1 }).lean(),
      AICallAnalysis.findOne({ tenantId, callId: call._id, deletedAt: null }).sort({ analysisVersion: -1 }).lean(),
    ])

    const currentStatus =
      call.metadata?.aiAnalysisStatus ||
      latestAnalysis?.status ||
      latestTranscript?.status ||
      "NOT_STARTED"

    const shouldForce =
      force ||
      ["FAILED", "PENDING", "NOT_STARTED", "NOT_ANALYZED", "COMPLETED"].includes(String(currentStatus).toUpperCase())
    const forceNewTranscript =
      req.body?.forceNewTranscript !== undefined
        ? Boolean(req.body.forceNewTranscript)
        : Boolean(!latestTranscript || latestTranscript.status !== "COMPLETED")

    call.metadata = call.metadata || {}
    call.metadata.aiAnalysisStatus = "PROCESSING"
    call.metadata.aiTranscriptStatus = forceNewTranscript ? "PROCESSING" : (latestTranscript?.status || "PROCESSING")
    call.metadata.aiQueuedAt = Date.now()
    delete call.metadata.aiErrorMessage
    call.markModified("metadata")
    await call.save()

    const enqueueResult = await enqueueCallIntelligenceJob({
      callId: call._id,
      tenantId,
      force: shouldForce,
      forceNewTranscript,
    })

    if (process.env.DISABLE_EMBEDDED_WORKER !== "true" && process.env.NODE_ENV !== "test") {
      try {
        const worker = require("../worker")
        if (typeof worker.wakeWorker === "function") {
          setImmediate(() => worker.wakeWorker())
        }
      } catch (_) {}
    }

    return res.status(202).json({
      success: true,
      message: enqueueResult.duplicate
        ? "AI intelligence job already queued or in progress."
        : "AI Call Intelligence job enqueued successfully.",
      status: "PROCESSING",
      data: {
        callId: call._id,
        status: "PROCESSING",
        enqueued: enqueueResult.enqueued,
        duplicate: enqueueResult.duplicate,
        jobId: enqueueResult.jobId,
      },
    })
  } catch (err) {
    console.error("Error in triggerCallAnalysis:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to trigger analysis" })
  }
}

/**
 * 2. GET /api/ai-calls/:callId/status
 * Retrieves real-time processing status of transcript and analysis for a given call.
 */
async function getCallStatus(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const { callId } = req.params
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ success: false, message: "Invalid callId format" })
    }

    const call = await Call.findOne(applyWorkspaceScope({ _id: callId, tenantId }, req))
      .populate("agentId", "name email")
      .populate("leadId", "name phone email")
    if (!call) {
      return res.status(404).json({ success: false, message: "Call not found" })
    }

    const [latestTranscript, latestAnalysis] = await Promise.all([
      AITranscript.findOne(applyWorkspaceScope({ tenantId, callId: call._id }, req))
        .sort({ version: -1 }),
      AICallAnalysis.findOne(applyWorkspaceScope({ tenantId, callId: call._id, deletedAt: null }, req))
        .sort({ analysisVersion: -1 }),
    ])

    const hasRecording = Boolean(
      call.hasRecording ||
      call.recording?.status === "stored" ||
      call.recording?.fileId ||
      call.recording?.mp3FileId ||
      call.recordingFileId ||
      call.recordingUrl
    )

    const queuedAtMs = Number(call.metadata?.aiQueuedAt || 0)
    const completedAtMs = latestAnalysis?.completedAt ? new Date(latestAnalysis.completedAt).getTime() : 0
    const isRequeuedAfterCompletion =
      call.metadata?.aiAnalysisStatus === "PROCESSING" && queuedAtMs > 0 && queuedAtMs > completedAtMs

    let overallStatus = "NOT_STARTED"
    if (!hasRecording) {
      overallStatus = "NOT_RECORDED"
    } else if (isRequeuedAfterCompletion) {
      overallStatus = "PROCESSING"
    } else if (latestAnalysis?.status === "COMPLETED") {
      overallStatus = "COMPLETED"
    } else if (
      latestAnalysis?.status === "PROCESSING" ||
      latestTranscript?.status === "PROCESSING" ||
      call.metadata?.aiAnalysisStatus === "PROCESSING"
    ) {
      overallStatus = "PROCESSING"
    } else if (
      latestAnalysis?.status === "FAILED" ||
      latestTranscript?.status === "FAILED" ||
      call.metadata?.aiAnalysisStatus === "FAILED"
    ) {
      overallStatus = "FAILED"
    } else if (
      latestTranscript?.status === "PENDING" ||
      latestAnalysis?.status === "PENDING" ||
      call.metadata?.aiAnalysisStatus === "PENDING"
    ) {
      overallStatus = "PENDING"
    }

    const transcriptPayload = latestTranscript
      ? {
          id: latestTranscript._id,
          status: latestTranscript.status,
          version: latestTranscript.version,
          language: latestTranscript.language,
          duration: latestTranscript.duration,
          completedAt: latestTranscript.completedAt,
          errorCode: latestTranscript.errorCode,
          safeErrorMessage: latestTranscript.safeErrorMessage,
        }
      : null

    const analysisPayload = latestAnalysis
      ? {
          id: latestAnalysis._id,
          status: latestAnalysis.status,
          analysisVersion: latestAnalysis.analysisVersion,
          callOutcome: latestAnalysis.callOutcome,
          sentiment: latestAnalysis.sentiment,
          completedAt: latestAnalysis.completedAt,
          errorCode: latestAnalysis.errorCode,
          safeErrorMessage: latestAnalysis.safeErrorMessage,
        }
      : null

    const callSummary = {
      _id: call._id,
      id: call._id,
      customerNumber: call.customerNumber || call.phoneNumber,
      direction: call.direction,
      duration: call.duration,
      durationSeconds: call.durationSeconds || call.duration,
      agentId: call.agentId,
      leadId: call.leadId,
      disposition: call.disposition,
      notes: call.notes,
      hasRecording,
      recording: call.recording,
      metadata: call.metadata,
      aiErrorMessage: call.metadata?.aiErrorMessage || null,
      createdAt: call.createdAt,
      startedAt: call.startedAt || call.createdAt,
    }

    const resolvedErrorMessage =
      latestAnalysis?.safeErrorMessage ||
      latestTranscript?.safeErrorMessage ||
      call.metadata?.aiErrorMessage ||
      null

    const statusData = {
      callId: call._id,
      call: callSummary,
      overallStatus,
      errorMessage: resolvedErrorMessage,
      hasRecording,
      transcript: transcriptPayload,
      analysis: analysisPayload,
    }

    return res.status(200).json({
      success: true,
      data: statusData,
      ...statusData,
    })
  } catch (err) {
    console.error("Error in getCallStatus:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch status" })
  }
}

/**
 * 3. GET /api/ai-calls/:callId/transcript
 * Fetches the transcript and segment timeline for a call.
 */
async function getCallTranscript(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const { callId } = req.params
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ success: false, message: "Invalid callId format" })
    }

    const transcript = await AITranscript.findOne(applyWorkspaceScope({ tenantId, callId }, req))
      .sort({ version: -1 })

    if (!transcript) {
      return res.status(404).json({ success: false, message: "Transcript not found for this call" })
    }

    return res.status(200).json({
      success: true,
      data: { transcript },
      transcript,
    })
  } catch (err) {
    console.error("Error in getCallTranscript:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch transcript" })
  }
}

/**
 * 4. GET /api/ai-calls/:callId/analysis
 * Fetches the detailed AI Call Intelligence report.
 */
async function getCallAnalysis(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const { callId } = req.params
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ success: false, message: "Invalid callId format" })
    }

    const analysis = await AICallAnalysis.findOne(applyWorkspaceScope({ tenantId, callId, deletedAt: null }, req))
      .sort({ analysisVersion: -1 })
      .populate("topicMatches.topicId", "name category primaryKeywords")

    if (!analysis) {
      return res.status(404).json({ success: false, message: "Analysis report not found for this call" })
    }

    return res.status(200).json({
      success: true,
      data: { analysis },
      analysis,
    })
  } catch (err) {
    console.error("Error in getCallAnalysis:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch analysis" })
  }
}

/**
 * 5. POST /api/ai-calls/:callId/reprocess
 * Admin/authorized user triggers re-analysis with optional new transcript generation.
 */
async function reprocessCall(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const aiEnabled = await isTenantFeatureEnabled(tenantId, "aiCallSummary")
    if (!aiEnabled) {
      return res.status(403).json({
        success: false,
        code: "FEATURE_LOCKED_PLAN",
        feature: "aiCallSummary",
        error: "AI Call Summary is not included in your current plan. Upgrade to Professional or Custom to unlock AI call transcription and analysis.",
        message: "AI Call Summary is not included in your current plan. Upgrade to Professional or Custom to unlock AI call transcription and analysis.",
      })
    }

    const { callId } = req.params
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ success: false, message: "Invalid callId format" })
    }

    const callFilter = applyWorkspaceScope({ _id: callId, tenantId }, req)
    const call = await Call.findOne(callFilter)
    if (!call) {
      return res.status(404).json({ success: false, message: "Call not found" })
    }

    const hasRecording = Boolean(
      call.hasRecording ||
      call.recording?.status === "stored" ||
      call.recording?.fileId ||
      call.recording?.mp3FileId ||
      call.recordingFileId ||
      call.recordingUrl
    )

    if (!hasRecording) {
      return res.status(400).json({
        success: false,
        message: "Cannot reprocess: Call does not have an available audio recording.",
      })
    }

    const forceNewTranscript = req.body?.forceNewTranscript !== false

    call.metadata = call.metadata || {}
    call.metadata.aiAnalysisStatus = "PROCESSING"
    call.metadata.aiTranscriptStatus = forceNewTranscript ? "PROCESSING" : (call.metadata.aiTranscriptStatus || "PROCESSING")
    call.metadata.aiQueuedAt = Date.now()
    delete call.metadata.aiErrorMessage
    call.markModified("metadata")
    await call.save()

    const enqueueResult = await enqueueCallIntelligenceJob({
      callId: call._id,
      tenantId,
      force: true,
      forceNewTranscript,
    })

    if (process.env.DISABLE_EMBEDDED_WORKER !== "true" && process.env.NODE_ENV !== "test") {
      try {
        const worker = require("../worker")
        if (typeof worker.wakeWorker === "function") {
          setImmediate(() => worker.wakeWorker())
        }
      } catch (_) {}
    }

    await audit.log({
      req,
      action: "ai_call.reprocess_requested",
      entity: "Call",
      summary: `Requested re-processing for call ${call._id} (forceNewTranscript: ${forceNewTranscript})`,
      details: { callId: call._id, forceNewTranscript },
    }).catch(() => {})

    return res.status(202).json({
      success: true,
      message: "Reprocessing job enqueued successfully.",
      status: "PROCESSING",
      data: {
        jobId: enqueueResult.jobId,
        callId: call._id,
        status: "PROCESSING",
        enqueued: enqueueResult.enqueued,
        duplicate: enqueueResult.duplicate,
      },
      jobId: enqueueResult.jobId,
    })
  } catch (err) {
    console.error("Error in reprocessCall:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to reprocess call" })
  }
}

/**
 * 6. GET /api/ai-calls
 * Lists recorded calls and their associated AI intelligence status with pagination and filters.
 */
async function listAnalyzedCalls(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const {
      page = 1,
      limit = 20,
      status,
      callOutcome,
      sentiment,
      agentId,
      search,
      startDate,
      endDate,
    } = req.query

    const pageNum = Math.max(1, parseInt(page, 10) || 1)
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20))
    const skip = (pageNum - 1) * limitNum

    const callFilter = {
      tenantId,
      $or: [
        { hasRecording: true },
        { "recording.status": "stored" },
        { "recording.fileId": { $exists: true, $ne: null } },
        { "recording.mp3FileId": { $exists: true, $ne: null } },
        { recordingFileId: { $exists: true, $ne: null } },
        { recordingUrl: { $exists: true, $ne: null, $ne: "" } },
      ],
    }

    if (startDate || endDate) {
      callFilter.createdAt = {}
      if (startDate) callFilter.createdAt.$gte = new Date(startDate)
      if (endDate) callFilter.createdAt.$lte = new Date(endDate)
    }

    if (agentId) {
      callFilter.agentId = agentId
    }

    if (search && search.trim()) {
      const searchRegex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
      callFilter.$or = [
        { customerNumber: searchRegex },
        { notes: searchRegex },
      ]
    }

    // Parallel fetch: calls with recordings and total count
    applyWorkspaceScope(callFilter, req)
    const [calls, total] = await Promise.all([
      Call.find(callFilter)
        .populate("leadId", "name phone email")
        .populate("agentId", "name email")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Call.countDocuments(callFilter),
    ])

    const callIds = calls.map((c) => c._id)

    // Fetch corresponding latest analyses and transcripts for these calls (excluding soft-deleted analyses)
    const [analyses, transcripts] = await Promise.all([
      AICallAnalysis.find(applyWorkspaceScope({
        tenantId,
        callId: { $in: callIds },
        deletedAt: null,
      }, req))
        .populate("topicMatches.topicId", "name category primaryKeywords")
        .sort({ analysisVersion: -1 })
        .lean(),
      AITranscript.find(applyWorkspaceScope({
        tenantId,
        callId: { $in: callIds },
      }, req))
        .select("callId status version safeErrorMessage errorCode")
        .sort({ version: -1 })
        .lean(),
    ])

    const analysisMap = new Map()
    for (const a of analyses) {
      const cIdStr = a.callId ? a.callId.toString() : null
      if (cIdStr && !analysisMap.has(cIdStr)) {
        analysisMap.set(cIdStr, a)
      }
    }

    const transcriptMap = new Map()
    for (const t of transcripts) {
      const cIdStr = t.callId ? t.callId.toString() : null
      if (cIdStr && !transcriptMap.has(cIdStr)) {
        transcriptMap.set(cIdStr, t)
      }
    }

    // Map into unified call objects with attached aiAnalysis
    let mappedCalls = calls.map((c) => {
      const cIdStr = c._id.toString()
      const analysis = analysisMap.get(cIdStr) || null
      const transcript = transcriptMap.get(cIdStr) || null
      const metaStatus = String(c.metadata?.aiAnalysisStatus || "").toUpperCase()
      const queuedAtMs = Number(c.metadata?.aiQueuedAt || 0)
      const completedAtMs = analysis?.completedAt ? new Date(analysis.completedAt).getTime() : 0

      let intelligenceStatus = "NOT_ANALYZED"
      if (metaStatus === "PROCESSING" && (!analysis?.completedAt || queuedAtMs > completedAtMs)) {
        intelligenceStatus = "PROCESSING"
      } else if (analysis?.status) {
        intelligenceStatus = analysis.status
      } else if (metaStatus === "FAILED" || transcript?.status === "FAILED") {
        intelligenceStatus = "FAILED"
      } else if (metaStatus === "PROCESSING" || transcript?.status === "PROCESSING") {
        intelligenceStatus = "PROCESSING"
      } else if (metaStatus === "PENDING" || transcript?.status === "PENDING") {
        intelligenceStatus = "PENDING"
      }

      const aiErrorMessage =
        analysis?.safeErrorMessage ||
        transcript?.safeErrorMessage ||
        c.metadata?.aiErrorMessage ||
        null

      return {
        ...c,
        id: c._id,
        aiAnalysis: analysis,
        aiTranscript: transcript,
        aiErrorMessage,
        intelligenceStatus,
      }
    })

    // Filter by analysis status/outcome/sentiment if specified
    if (status && status.toUpperCase() !== "ALL") {
      const targetStatus = status.toUpperCase()
      mappedCalls = mappedCalls.filter((c) => c.intelligenceStatus === targetStatus)
    }
    if (callOutcome && callOutcome.toUpperCase() !== "ALL") {
      const targetOutcome = callOutcome.toUpperCase()
      mappedCalls = mappedCalls.filter((c) => c.aiAnalysis?.callOutcome === targetOutcome)
    }
    if (sentiment && sentiment.toUpperCase() !== "ALL") {
      const targetSentiment = sentiment.toUpperCase()
      mappedCalls = mappedCalls.filter((c) => c.aiAnalysis?.sentiment === targetSentiment)
    }

    const mappedAnalyses = mappedCalls.map((c) => c.aiAnalysis).filter(Boolean)

    return res.status(200).json({
      success: true,
      data: {
        calls: mappedCalls,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          totalPages: Math.ceil(total / limitNum),
        },
      },
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
      calls: mappedCalls,
      analyses: mappedAnalyses,
    })
  } catch (err) {
    console.error("Error in listAnalyzedCalls:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to list analyzed calls" })
  }
}

/**
 * 7. GET /api/ai-calls/dashboard
 * Aggregates high-level KPI metrics, outcome charts, sentiment distribution, and topic frequency.
 */
async function getDashboardMetrics(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const { startDate, endDate } = req.query
    const dateFilter = {}
    if (startDate || endDate) {
      dateFilter.createdAt = {}
      if (startDate) dateFilter.createdAt.$gte = new Date(startDate)
      if (endDate) dateFilter.createdAt.$lte = new Date(endDate)
    }

    const recordingQuery = {
      tenantId,
      $or: [
        { hasRecording: true },
        { "recording.status": "stored" },
        { "recording.fileId": { $exists: true, $ne: null } },
        { "recording.mp3FileId": { $exists: true, $ne: null } },
        { recordingFileId: { $exists: true, $ne: null } },
        { recordingUrl: { $exists: true, $ne: null, $ne: "" } },
      ],
      ...dateFilter,
    }

    // Parallel fetch: Total recorded calls, analyses, and transcripts
    applyWorkspaceScope(recordingQuery, req)
    const analysisMetricQuery = applyWorkspaceScope({ tenantId, ...dateFilter, deletedAt: null }, req)
    const transcriptMetricQuery = applyWorkspaceScope({ tenantId, ...dateFilter }, req)
    const [totalRecordedCalls, allAnalyses, allTranscripts, failedCallsWithoutAnalysis, processingCallsWithoutAnalysis] = await Promise.all([
      Call.countDocuments(recordingQuery),
      AICallAnalysis.find(analysisMetricQuery).lean(),
      AITranscript.find(transcriptMetricQuery).select("callId duration status").lean(),
      Call.find({ ...recordingQuery, "metadata.aiAnalysisStatus": "FAILED" }).select("_id").lean(),
      Call.find({ ...recordingQuery, "metadata.aiAnalysisStatus": { $in: ["PROCESSING", "PENDING"] } }).select("_id").lean(),
    ])

    let analyzedCount = 0
    let pendingCount = 0
    let failedCount = 0

    const outcomeDistribution = {}
    const sentimentDistribution = {}
    const topicFrequency = {}
    const analysisCallIds = new Set()

    for (const a of allAnalyses) {
      if (a.callId) analysisCallIds.add(a.callId.toString())
      if (a.status === "COMPLETED") {
        analyzedCount++
        outcomeDistribution[a.callOutcome] = (outcomeDistribution[a.callOutcome] || 0) + 1
        sentimentDistribution[a.sentiment] = (sentimentDistribution[a.sentiment] || 0) + 1

        for (const tm of a.topicMatches || []) {
          const tName = tm.topicName || "Unknown"
          topicFrequency[tName] = (topicFrequency[tName] || 0) + 1
        }
      } else if (a.status === "PROCESSING" || a.status === "PENDING") {
        pendingCount++
      } else if (a.status === "FAILED") {
        failedCount++
      }
    }

    for (const fc of failedCallsWithoutAnalysis) {
      if (!analysisCallIds.has(fc._id.toString())) {
        failedCount++
      }
    }
    for (const pc of processingCallsWithoutAnalysis) {
      if (!analysisCallIds.has(pc._id.toString())) {
        pendingCount++
      }
    }

    let totalAudioSeconds = 0
    for (const t of allTranscripts) {
      if (t.status === "COMPLETED") {
        totalAudioSeconds += t.duration || 0
      }
    }

    const topTopicsList = Object.entries(topicFrequency)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)

    const kpis = {
      totalRecordedCalls,
      analyzedCount,
      pendingCount,
      failedCount,
      totalAudioMinutes: Number((totalAudioSeconds / 60).toFixed(2)),
    }

    const data = {
      eligibleRecordedCalls: totalRecordedCalls,
      analyzedCalls: analyzedCount,
      processingCalls: pendingCount,
      failedCalls: failedCount,
      pendingCalls: pendingCount,
      totalAudioSeconds,
      analysisRate: totalRecordedCalls > 0 ? Number(((analyzedCount / totalRecordedCalls) * 100).toFixed(1)) : 0,
      outcomeDistribution,
      sentimentDistribution,
      topTopics: topTopicsList,
    }

    return res.status(200).json({
      success: true,
      data,
      kpis,
      outcomeDistribution,
      sentimentDistribution,
      topTopics: topTopicsList,
    })
  } catch (err) {
    console.error("Error in getDashboardMetrics:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch dashboard metrics" })
  }
}

/**
 * 8. GET /api/ai-calls/usage
 * Aggregates AI resource consumption for the authenticated tenant.
 */
async function getUsageMetrics(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const { startDate, endDate } = req.query
    const usageStats = await getTenantUsageStats({ tenantId, startDate, endDate })

    return res.status(200).json({
      success: true,
      usage: usageStats,
    })
  } catch (err) {
    console.error("Error in getUsageMetrics:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch usage metrics" })
  }
}

/**
 * 9. GET /api/ai-calls/:callId/analysis/linked-followups
 * Retrieves count and details of linked follow-up tasks for warning before report deletion.
 */
async function getLinkedFollowUps(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    const { callId } = req.params
    if (!mongoose.Types.ObjectId.isValid(callId)) {
      return res.status(400).json({ success: false, message: "Invalid callId format" })
    }

    const callFilter = applyWorkspaceScope({ _id: callId, tenantId }, req)
    const call = await Call.findOne(callFilter)
    if (!call) {
      return res.status(404).json({ success: false, message: "Call not found" })
    }

    const analysis = await AICallAnalysis.findOne({ tenantId, callId: call._id, deletedAt: null })
      .sort({ analysisVersion: -1 })
      .setOptions({ skipTenantFilter: true })

    const orConditions = [{ sourceCallId: call._id.toString() }]
    if (analysis?._id) {
      orConditions.push({ aiAnalysisId: analysis._id })
      orConditions.push({ "metadata.aiAnalysisId": analysis._id })
    }
    if (analysis?.scheduledFollowUpId) {
      orConditions.push({ _id: analysis.scheduledFollowUpId })
    }

    const followUps = await FollowUp.find({
      tenantId,
      $or: orConditions,
      deletedAt: null,
    })
      .select("_id title type status scheduledAt assignedTo priority createdBy")
      .lean()
      .setOptions({ skipTenantFilter: true })

    const pendingCount = followUps.filter((f) => f.status === "pending" || f.status === "due").length

    return res.status(200).json({
      success: true,
      data: {
        callId: call._id,
        analysisId: analysis?._id || null,
        totalLinked: followUps.length,
        pendingCount,
        followUps,
      },
    })
  } catch (err) {
    console.error("Error in getLinkedFollowUps:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch linked follow-ups" })
  }
}

/**
 * 10. DELETE /api/ai-calls/:callId/analysis
 * Soft-deletes an individual AI Call Intelligence report while strictly preserving:
 * - Original Call record, audio recording, and AITranscript
 * - Customer/Lead contact and CRM records
 * - Human-created and AI-scheduled follow-up tasks
 * - Quotations, brochures, and email history
 */
async function deleteCallAnalysis(req, res) {
  try {
    const tenantId = getTenantId(req)
    if (!tenantId) {
      return res.status(401).json({ success: false, message: "Tenant context missing" })
    }

    if (!canManageAiReports(req.user)) {
      return res.status(403).json({
        success: false,
        message: "Access denied. Insufficient permissions to delete AI Call Intelligence reports.",
      })
    }

    const targetId =
      req.params.callId ||
      req.params.reportId ||
      req.params.analysisId ||
      req.params.id ||
      req.body?.reportId ||
      req.body?.analysisId ||
      req.body?.callId
    if (!targetId || !mongoose.Types.ObjectId.isValid(targetId)) {
      return res.status(400).json({ success: false, message: "Invalid callId or reportId format" })
    }

    // Tenant- & workspace-isolated lookup: try finding Call first, or find AICallAnalysis directly
    let call = await Call.findOne(applyWorkspaceScope({ _id: targetId, tenantId }, req))
    let analysis = null

    if (call) {
      // If a specific reportId/analysisId was also sent in body or query, verify it matches
      const specificReportId =
        req.body?.reportId || req.body?.analysisId || req.query?.reportId || req.query?.analysisId
      if (specificReportId && mongoose.Types.ObjectId.isValid(specificReportId)) {
        analysis = await AICallAnalysis.findOne(applyWorkspaceScope({
          _id: specificReportId,
          tenantId,
          callId: call._id,
          deletedAt: null,
        }, req))
      }
      if (!analysis) {
        analysis = await AICallAnalysis.findOne(applyWorkspaceScope({
          tenantId,
          callId: call._id,
          deletedAt: null,
        }, req))
          .sort({ analysisVersion: -1 })
      }
    } else {
      // targetId was not a Call ID; check if it is an AICallAnalysis ID directly
      analysis = await AICallAnalysis.findOne(applyWorkspaceScope({
        _id: targetId,
        tenantId,
        deletedAt: null,
      }, req))

      if (analysis && analysis.callId) {
        call = await Call.findOne(applyWorkspaceScope({ _id: analysis.callId, tenantId }, req))
      }
    }

    if (!analysis) {
      return res.status(404).json({
        success: false,
        message: "Active AI Call Intelligence report not found for this call.",
      })
    }

    // Verify workspaceId authorization if workspace-scoped
    const targetWorkspaceId = analysis.workspaceId || (call && call.workspaceId)
    if (targetWorkspaceId && req.user?.role !== "account_admin" && req.user?.role !== "super_admin") {
      const WorkspaceMembership = require("../models/WorkspaceMembership")
      const membership = await WorkspaceMembership.findOne({
        tenantId,
        workspaceId: targetWorkspaceId,
        userId: req.user?._id || req.user?.id,
        status: "active",
      }).setOptions({ skipTenantFilter: true }).lean()

      if (!membership) {
        return res.status(403).json({
          success: false,
          message: "Access denied: You do not have active membership in this workspace.",
        })
      }
    }

    // 1. Soft delete the AI Call Analysis document
    const now = new Date()
    analysis.deletedAt = now
    analysis.deletedBy = req.user?._id || null
    analysis.deletedByName = req.user?.name || req.user?.email || "System User"
    analysis.deletedReason = (req.body?.reason || "Deleted by user from AI Call Intelligence").trim()
    await analysis.save()

    // 2. Query linked follow-up tasks to report preservation stats
    const orConditions = []
    if (call && call._id) {
      orConditions.push({ sourceCallId: call._id.toString() })
    }
    if (analysis._id) {
      orConditions.push({ aiAnalysisId: analysis._id })
      orConditions.push({ "metadata.aiAnalysisId": analysis._id })
    }
    if (analysis.scheduledFollowUpId) {
      orConditions.push({ _id: analysis.scheduledFollowUpId })
    }

    let linkedFollowUps = []
    if (orConditions.length > 0) {
      linkedFollowUps = await FollowUp.find({
        tenantId,
        $or: orConditions,
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })
    }

    // PRESERVATION GUARANTEE: Never delete or modify follow-up tasks!
    // All linked follow-up documents (both manual and AI-scheduled) are left completely untouched and active.

    // 3. Clear any stale AITranscript for this call so an old/bad transcript never lingers
    if (analysis.callId) {
      await AITranscript.deleteMany({ tenantId, callId: analysis.callId }).setOptions({ skipTenantFilter: true })
    }

    // 4. Clear denormalized AI fields on Call document (preserving Call record and recording audio)
    if (call) {
      call.metadata = call.metadata || {}
      call.metadata.aiAnalysisStatus = "NOT_ANALYZED"
      call.metadata.aiAnalysisId = null
      call.metadata.aiTranscriptId = null
      call.metadata.aiTranscriptStatus = null
      call.metadata.aiErrorMessage = null
      call.metadata.aiCallOutcome = null
      call.metadata.aiSentiment = null
      call.metadata.aiProductRelevanceScore = null
      call.metadata.aiProductFit = null
      call.metadata.aiCustomerRequestedProduct = null
      call.metadata.aiLeadQualificationScore = null
      call.metadata.aiQualificationStatus = null
      call.metadata.aiQualificationReason = null
      call.metadata.aiCallbackRequested = null
      call.metadata.aiRequestedCallbackDateTime = null
      call.metadata.aiCallbackDirection = null
      call.metadata.aiDirection = null
      call.metadata.aiTaskAction = null
      call.metadata.aiAnalyzedAt = null
      call.markModified("metadata")
      await call.save().catch((err) => console.warn("Failed saving call metadata on AI report delete:", err))
    }

    // 4. Clean denormalized AI analysis fields on Lead if linked
    const leadId = call?.leadId?._id || call?.leadId
    if (leadId) {
      try {
        const lead = await Lead.findOne({ _id: leadId, tenantId })
        if (lead && lead.metadata) {
          // If lead's current AI metrics reference this deleted report, reset them
          if (String(lead.metadata.aiAnalysisId) === String(analysis._id)) {
            lead.metadata.lastCallOutcome = null
            lead.metadata.productRelevanceScore = null
            lead.metadata.productFit = null
            lead.metadata.customerRequestedProduct = null
            lead.metadata.leadQualificationScore = null
            lead.metadata.qualificationStatus = null
            lead.metadata.qualificationReason = null
            lead.metadata.lastAiAnalyzedAt = null
            lead.metadata.aiAnalysisId = null
            lead.markModified("metadata")
            await lead.save().catch(() => {})
          }
        }
      } catch (leadErr) {
        console.warn("Failed updating linked lead metadata on AI report delete:", leadErr)
      }
    }

    // 5. Audit Logging
    if (audit && typeof audit.log === "function") {
      await audit.log({
        req,
        tenantId,
        action: "ai_call.report_deleted",
        category: "ai_call_intelligence",
        entity: "AICallAnalysis",
        entityId: analysis._id,
        summary: `Soft-deleted AI Call Intelligence report v${analysis.analysisVersion} for call ${call ? call._id : analysis.callId}`,
        details: {
          callId: call ? call._id : analysis.callId,
          analysisId: analysis._id,
          version: analysis.analysisVersion,
          deletedBy: req.user?._id,
          deletedByName: analysis.deletedByName,
          preservedFollowUpsCount: linkedFollowUps.length,
          originalCallPreserved: true,
          transcriptCleared: Boolean(analysis.callId),
          recordingPreserved: true,
        },
      }).catch(() => {})
    }

    return res.status(200).json({
      success: true,
      message: "AI Call Intelligence report deleted successfully.",
      data: {
        callId: call ? call._id : analysis.callId,
        analysisId: analysis._id,
        analysisVersion: analysis.analysisVersion,
        deletedAt: analysis.deletedAt,
        deletedByName: analysis.deletedByName,
        preservedFollowUpsCount: linkedFollowUps.length,
      },
    })
  } catch (err) {
    console.error("Error in deleteCallAnalysis:", err)
    return res.status(500).json({ success: false, message: err.message || "Failed to delete AI Call Intelligence report" })
  }
}

module.exports = {
  triggerCallAnalysis,
  getCallStatus,
  getCallTranscript,
  getCallAnalysis,
  reprocessCall,
  listAnalyzedCalls,
  getDashboardMetrics,
  getUsageMetrics,
  getLinkedFollowUps,
  deleteCallAnalysis,
}
