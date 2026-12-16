const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const Lead = require("../models/Lead")
const Call = require("../models/Call")
const FollowUp = require("../models/FollowUp")
const Device = require("../models/Device")
const { Activity } = require("../models/Activity")
const callService = require("./callService")
const { getJwtSecret } = require("../middleware/authMiddleware")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
const { buildInitialRecordingSubdoc } = require("../utils/recordingStatusResolver")
const { applyWorkspaceScope } = require("../middleware/tenantContext")

/**
 * Leads-365 CRM - Mobile Sync Service (Phase 15)
 * 
 * Provides:
 * - Agent-scoped incremental delta lead sync (only agent's owned leads + removedLeadIds)
 * - Mobile call reporting with clientCallId idempotency and lead matching
 * - Pre-flight recording upload eligibility ticket issuance
 */

/**
 * Synchronizes leads for an authenticated mobile agent.
 * 
 * @param {object} params
 * @param {string} params.tenantId - Tenant account ID
 * @param {string|mongoose.Types.ObjectId} params.agentId - Calling agent ID
 * @param {string|Date} [params.since] - Optional ISO date or timestamp cursor
 * @param {string|mongoose.Types.ObjectId} [params.deviceId] - Active mobile device ID
 * @returns {Promise<object>} Sync payload with leads, removedLeadIds, and syncTimestamp
 */
async function syncAgentLeads({ tenantId, agentId, since = null, deviceId = null }) {
  if (!tenantId || !agentId) {
    throw new Error("Missing required tenantId or agentId for mobile sync")
  }

  const agentObjId = mongoose.Types.ObjectId.isValid(agentId) ? new mongoose.Types.ObjectId(agentId) : agentId
  const syncStartTime = new Date()

  let sinceDate = null
  if (since) {
    const parsed = new Date(since)
    if (!isNaN(parsed.getTime())) {
      sinceDate = parsed
    }
  }

  // 1. Query active leads owned by this agent (respecting Mode B active workspace scope)
  const query = applyWorkspaceScope({
    tenantId,
    ownerId: agentObjId,
    deletedAt: null,
  })

  if (sinceDate) {
    // Delta sync: fetch records created or updated since the timestamp
    query.updatedAt = { $gte: sinceDate }
  }

  const activeLeads = await Lead.find(query)
    .setOptions({ skipTenantFilter: true })
    .select("_id name phone phoneNormalized status company city nextFollowUpDate updatedAt createdAt metadata")
    .sort({ updatedAt: -1 })
    .lean()

  const leadIds = activeLeads.map((l) => l._id)

  // 2. Fetch upcoming pending follow-ups for these leads
  let followUpMap = new Map()
  if (leadIds.length > 0) {
    const pendingFollowUps = await FollowUp.find({
      tenantId,
      leadId: { $in: leadIds },
      status: "pending",
    })
      .setOptions({ skipTenantFilter: true })
      .sort({ scheduledAt: 1 })
      .select("leadId scheduledAt title priority")
      .lean()

    for (const f of pendingFollowUps) {
      const lid = f.leadId.toString()
      if (!followUpMap.has(lid)) {
        followUpMap.set(lid, {
          scheduledAt: f.scheduledAt,
          title: f.title,
          priority: f.priority,
        })
      }
    }
  }

  // 3. Format leads with minimum required fields
  const formattedLeads = activeLeads.map((lead) => {
    const lid = lead._id.toString()
    const nextFu = followUpMap.get(lid)

    return {
      id: lead._id,
      name: lead.name || "Unknown Lead",
      phone: lead.phone || "",
      phoneNormalized: lead.phoneNormalized || normalizePhoneE164(lead.phone, "+91") || lead.phone,
      status: lead.status || "New",
      company: lead.company || "",
      city: lead.city || "",
      nextFollowUp: nextFu ? nextFu.scheduledAt : lead.nextFollowUpDate || null,
      followUpSummary: nextFu ? nextFu.title : null,
      updatedAt: lead.updatedAt,
      createdAt: lead.createdAt,
    }
  })

  // 4. Calculate removedLeadIds if delta sync
  const removedSet = new Set()

  if (sinceDate) {
    // 4a. Leads deleted since `sinceDate`
    const deletedLeads = await Lead.find({
      tenantId,
      deletedAt: { $gte: sinceDate },
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id")
      .lean()

    deletedLeads.forEach((l) => removedSet.add(l._id.toString()))

    // 4b. Leads reassigned away from this agent since `sinceDate`
    try {
      const reassignmentActivities = await Activity.find({
        tenantId,
        type: "lead.owner_changed",
        createdAt: { $gte: sinceDate },
        $or: [
          { "payload.fromOwnerId": agentObjId },
          { "payload.fromOwnerId": agentId.toString() },
        ],
      })
        .setOptions({ skipTenantFilter: true })
        .select("leadId")
        .lean()

      for (const act of reassignmentActivities) {
        if (act.leadId) {
          const actLeadIdStr = act.leadId.toString()
          // Check if this lead is currently active and still owned by this agent
          const isStillOwned = activeLeads.some((l) => l._id.toString() === actLeadIdStr)
          if (!isStillOwned) {
            removedSet.add(actLeadIdStr)
          }
        }
      }
    } catch (actErr) {
      console.warn("[MobileSyncService] Activity reassignment check warning:", actErr.message)
    }
  }

  // 5. Update device lastSyncAt
  if (deviceId) {
    Device.updateOne(
      { _id: deviceId, tenantId },
      { $set: { lastSyncAt: syncStartTime, lastSeenAt: syncStartTime } }
    ).exec().catch(() => {})
  }

  return {
    success: true,
    syncTimestamp: syncStartTime.toISOString(),
    isDelta: Boolean(sinceDate),
    leads: formattedLeads,
    removedLeadIds: Array.from(removedSet),
    total: formattedLeads.length,
    removedCount: removedSet.size,
  }
}

/**
 * Reports a completed call from the mobile dialer/sync engine.
 * Supports clientCallId idempotency to handle offline retries cleanly.
 */
async function reportMobileCall({ tenantId, agentId, deviceId, callData = {} }) {
  if (!tenantId || !agentId) {
    throw new Error("Missing required tenantId or agentId for mobile call report")
  }

  const rawNumber = (callData.phoneNumber || callData.phoneNumberNormalized || callData.number || callData.phone || "").trim()

  const {
    direction: rawDirectionInput,
    duration = 0,
    status = "completed",
    disposition = "Interested",
    notes = "",
    startedAt = null,
    endedAt = null,
    clientCallId = null,
    recording = {},
  } = callData

  const normalizedDirToken = String(
    rawDirectionInput ?? callData.callDirection ?? callData.call_direction ?? ""
  ).trim().toLowerCase()
  const rawCallTypeToken = callData.call_type ?? callData.callType
  const numericCallType =
    rawCallTypeToken !== undefined && rawCallTypeToken !== null && rawCallTypeToken !== "" && Number.isFinite(Number(rawCallTypeToken))
      ? Number(rawCallTypeToken)
      : null
  const direction =
    normalizedDirToken === "missed" || numericCallType === 3
      ? "MISSED"
      : normalizedDirToken === "rejected" || numericCallType === 5 || numericCallType === 6
        ? "REJECTED"
        : normalizedDirToken === "outbound" || normalizedDirToken === "outgoing" || numericCallType === 2
          ? "outbound"
          : normalizedDirToken === "inbound" || normalizedDirToken === "incoming" || numericCallType === 1
            ? "inbound"
            : "outbound"
  const effectiveStatus =
    direction === "MISSED"
      ? "missed"
      : direction === "REJECTED"
        ? "rejected"
        : status

  const normalizedUploadStatus = String(
    callData.recording_upload_status ||
      callData.recordingUploadStatus ||
      recording?.uploadState ||
      recording?.status ||
      "",
  )
    .trim()
    .toLowerCase()
  const rawSourceAvailable =
    callData.recording_available ??
    callData.recordingAvailable ??
    callData.recording_found ??
    callData.recordingFound ??
    recording?.sourceAvailable
  const explicitTaskId =
    callData.upload_task_id || callData.uploadTaskId || recording?.uploadTaskId || null
  const normalizedRecordingInput = buildInitialRecordingSubdoc({
    recordingInput: {
      ...(recording && typeof recording === "object" ? recording : {}),
      status:
        normalizedUploadStatus === "failed" ||
        normalizedUploadStatus === "upload_failed" ||
        normalizedUploadStatus === "permanent_failure"
          ? "failed"
          : normalizedUploadStatus === "uploading" || normalizedUploadStatus === "queued"
            ? "uploading"
            : normalizedUploadStatus === "skipped_dnr"
              ? "skipped_dnr"
              : normalizedUploadStatus === "none" ||
                  normalizedUploadStatus === "no_recording" ||
                  normalizedUploadStatus === "not_found"
                ? "none"
                : recording?.status,
      sourceAvailable: rawSourceAvailable === true,
      uploadTaskId:
        explicitTaskId ||
        (rawSourceAvailable === true &&
        ["uploading", "queued", "in_progress"].includes(normalizedUploadStatus) &&
        clientCallId
          ? `mobile_${String(clientCallId).trim()}`
          : null),
      uploadState:
        normalizedUploadStatus === "uploading" || normalizedUploadStatus === "in_progress"
          ? "uploading"
          : normalizedUploadStatus === "queued"
            ? "queued"
            : normalizedUploadStatus === "failed" ||
                normalizedUploadStatus === "upload_failed" ||
                normalizedUploadStatus === "permanent_failure"
              ? "failed"
              : undefined,
      failureReason:
        callData.recording_failure_reason ||
        callData.recordingFailureReason ||
        recording?.failureReason ||
        null,
      isPermanentFailure: Boolean(
        callData.recording_permanent_failure ??
          callData.recordingPermanentFailure ??
          recording?.isPermanentFailure,
      ),
    },
  })

  if (!rawNumber) {
    const err = new Error("Phone number is required to log a call")
    err.status = 400
    err.statusCode = 400
    throw err
  }

  // 1. Idempotency Check on clientCallId
  if (clientCallId && typeof clientCallId === "string" && clientCallId.trim()) {
    const existingCall = await Call.findOne({
      tenantId,
      agentId,
      clientCallId: clientCallId.trim(),
    }).setOptions({ skipTenantFilter: true })

    if (existingCall) {
      if (
        !["stored", "ready", "skipped_dnr", "expired"].includes(existingCall.recording?.status) &&
        (normalizedRecordingInput.status === "uploading" ||
          normalizedRecordingInput.status === "failed" ||
          rawSourceAvailable === false ||
          ["none", "no_recording", "not_found"].includes(normalizedUploadStatus))
      ) {
        const currentRec = existingCall.recording?.toObject
          ? existingCall.recording.toObject()
          : existingCall.recording || {}
        existingCall.recording = {
          ...currentRec,
          status:
            normalizedRecordingInput.status === "uploading"
              ? "uploading"
              : normalizedRecordingInput.status === "failed"
                ? "failed"
                : "none",
          uploadTaskId: normalizedRecordingInput.uploadTaskId || currentRec.uploadTaskId || null,
          uploadState: normalizedRecordingInput.uploadState || "none",
          sourceAvailable: Boolean(normalizedRecordingInput.sourceAvailable),
          uploadStartedAt: normalizedRecordingInput.uploadStartedAt || currentRec.uploadStartedAt || null,
          uploadUpdatedAt: new Date(),
          failureReason: normalizedRecordingInput.failureReason || null,
          isPermanentFailure: Boolean(normalizedRecordingInput.isPermanentFailure),
        }
        await existingCall.save().catch(() => {})
      }
      return {
        success: true,
        call: existingCall,
        isDuplicate: true,
        duplicate: true,
        message: "Call already recorded (idempotent submission)",
      }
    }
  }

  // 2. Delegate to callService.logCall with source 'android_sync'
  const result = await callService.logCall({
    tenantId,
    agentId,
    deviceId,
    number: rawNumber,
    direction,
    duration: Number(duration) || 0,
    status: effectiveStatus,
    disposition,
    notes,
    source: callData.source === "whatsapp_voip" ? "whatsapp_voip" : "android_sync",
    startedAt,
    endedAt,
    recording: normalizedRecordingInput,
    actor: { id: agentId, role: "agent", name: "Mobile Agent" },
  })

  // 3. Attach clientCallId if provided
  if (clientCallId && result.call) {
    result.call.clientCallId = clientCallId.trim()
    await result.call.save()
  }

  // 4. If auto lead capture requested and no lead was matched by logCall
  // Supports answered inbound/missed calls and answered outgoing calls (duration >= tenant minDuration).
  let autoCreatedLead = false
  const clientAutoRequested = Boolean(callData.autoCreateLead || callData.auto_create_lead || (callData.leadId && String(callData.leadId).startsWith("lead_auto_")))
  if (clientAutoRequested && !result.lead && result.call) {
    try {
      const Account = require("../models/Account")
      const tenantAccount = tenantId
        ? await Account.findOne({
            $or: [
              { accountId: tenantId },
              ...(mongoose.Types.ObjectId.isValid(tenantId) ? [{ _id: tenantId }] : []),
            ],
          }).lean()
        : null

      const tenantAutoLeadEnabled =
        tenantAccount?.metadata?.autoLeadCaptureEnabled !== undefined
          ? Boolean(tenantAccount.metadata.autoLeadCaptureEnabled)
          : Boolean(tenantAccount)
      const tenantAutoLeadOutgoingEnabled =
        tenantAccount?.metadata?.autoLeadCaptureOutgoingEnabled !== undefined
          ? Boolean(tenantAccount.metadata.autoLeadCaptureOutgoingEnabled)
          : tenantAutoLeadEnabled
      const validDurations = [0, 5, 10, 15, 30]
      const minDuration = validDurations.includes(Number(tenantAccount?.metadata?.autoLeadMinDurationSeconds))
        ? Number(tenantAccount.metadata.autoLeadMinDurationSeconds)
        : 10

      const numericDuration = Number(duration) || 0
      const outcomeToken = `${status || ""} ${disposition || ""}`.toLowerCase()
      const isMissedOrRejected =
        normalizedDirToken === "missed" ||
        normalizedDirToken === "rejected" ||
        numericCallType === 3 ||
        numericCallType === 5 ||
        numericCallType === 6 ||
        outcomeToken.includes("missed") ||
        outcomeToken.includes("reject") ||
        outcomeToken.includes("unanswered") ||
        outcomeToken.includes("busy") ||
        outcomeToken.includes("declined")
      const isOutgoingCall = direction === "outbound" || numericCallType === 2
      const isAnswered = !isMissedOrRejected && numericDuration >= minDuration

      const isInboundAutoCandidate = tenantAutoLeadEnabled && !isOutgoingCall && ((direction === "inbound" && isAnswered) || isMissedOrRejected)
      const isOutgoingAutoCandidate = tenantAutoLeadEnabled && tenantAutoLeadOutgoingEnabled && isOutgoingCall && isAnswered

      if (isInboundAutoCandidate || isOutgoingAutoCandidate) {
        const leadService = require("./leadService")
        const normNumber = normalizePhoneE164(rawNumber, "+91") || rawNumber
        const autoSource = isOutgoingAutoCandidate ? "Outbound Call" : (isMissedOrRejected ? "Missed Call" : "Incoming Call")
        const autoName = isOutgoingAutoCandidate ? `Outbound Contact - ${normNumber}` : `Unknown Caller - ${normNumber}`
        const autoMessage = isOutgoingAutoCandidate
          ? `Auto-captured from answered outgoing call (${numericDuration}s)`
          : (isMissedOrRejected
            ? "Auto-captured from missed call (0s)"
            : `Auto-captured from answered incoming call (${numericDuration}s)`)

        const autoRes = await leadService.createOrMergeLead({
          tenantId,
          source: autoSource,
          payload: {
            name: autoName,
            phone: rawNumber,
            status: "New",
            workspaceId: result.call.workspaceId || null,
            ownerId: agentId,
            assignedStaffId: agentId.toString(),
            assignedTo: "Mobile Agent",
            message: autoMessage,
            metadata: {
              captureSource: "ANDROID_AUTO_CALL_CAPTURE",
              autoCaptured: true,
              callDirection: isOutgoingAutoCandidate ? "OUTGOING" : (isMissedOrRejected ? "MISSED" : "INCOMING"),
              initialPhone: rawNumber,
              capturedAt: Date.now(),
            },
          },
          options: {
            duplicateHandling: "merge",
            overwriteName: false,
            defaultCountry: "+91",
          },
          actor: { id: agentId, role: "agent", name: "Mobile Agent" },
        })
        if (autoRes?.lead) {
          result.lead = autoRes.lead
          result.call.leadId = autoRes.lead._id
          result.call.isUnlinked = false
          await result.call.save()
          autoCreatedLead = true
        }
      }
    } catch (autoErr) {
      console.warn("Notice: auto lead creation in mobileSyncService:", autoErr.message)
    }
  }

  return {
    success: true,
    call: result.call,
    isDuplicate: false,
    duplicate: false,
    leadMatched: Boolean(result.lead),
    autoLeadCreated: autoCreatedLead,
    lead: result.lead
      ? {
          id: result.lead._id,
          name: result.lead.name,
          phone: result.lead.phone,
          status: result.lead.status,
        }
      : null,
  }
}

/**
 * Pre-flight verification for audio recording upload ticket (Phase 15 / 16 integration).
 * Verifies call exists, belongs to agent, is linked to a lead, and DNR is not active.
 */
async function issueRecordingTicket({
  tenantId,
  agentId,
  callId,
  deviceId = null,
  tokenVersion = undefined,
  workspaceId = null,
  sourceAvailable = false,
  uploadTaskId = null,
  uploadState = null,
}) {
  if (!callId) {
    const err = new Error("Missing callId")
    err.statusCode = 400
    throw err
  }

  // Support lookup by either clientCallId (e.g. Android UUID) or Mongo _id
  const isObjectId = mongoose.Types.ObjectId.isValid(callId)
  const callQuery = {
    $or: [
      { clientCallId: callId },
      ...(isObjectId ? [{ _id: callId }] : [])
    ]
  }
  if (tenantId) {
    callQuery.tenantId = tenantId
  }
  if (workspaceId) {
    callQuery.workspaceId = workspaceId
  }
  if (agentId) {
    callQuery.agentId = agentId
  }

  const call = await Call.findOne(callQuery)

  if (!call) {
    const err = new Error("Call log not found or does not belong to this agent")
    err.status = 404
    err.statusCode = 404
    err.code = "CALL_NOT_FOUND"
    throw err
  }

  // Check 1: Must be linked to a CRM Lead and not marked personal
  if (!call.leadId || call.isPersonal) {
    const err = new Error("Recording permitted only for CRM leads. Unlinked or personal calls cannot be recorded.")
    err.status = 403
    err.statusCode = 403
    err.code = "RECORDING_NOT_PERMITTED"
    throw err
  }

  // Check 2: Evaluate DNR and Consent eligibility via PrivacyService
  const lead = await Lead.findOne({ _id: call.leadId, tenantId }).setOptions({ skipTenantFilter: true }).lean()
  const privacyService = require("./privacyService")
  const privacyCheck = await privacyService.evaluateRecordingEligibility({
    tenantId,
    lead,
    phoneNumber: call.number,
  })

  if (!privacyCheck.allowed) {
    const err = new Error(privacyCheck.message || "Recording prohibited by privacy policy.")
    err.status = 403
    err.statusCode = 403
    err.code = privacyCheck.reason || "RECORDING_FORBIDDEN_DNR"
    throw err
  }

  // Issue short-lived recording upload ticket (valid for 15-30 minutes)
  const jwtSecret = getJwtSecret()
  const ticketPayload = {
    callId: call._id.toString(),
    leadId: call.leadId.toString(),
    tenantId: call.tenantId || tenantId,
    workspaceId: call.workspaceId ? call.workspaceId.toString() : (workspaceId || null),
    agentId: agentId.toString(),
    purpose: "recording_upload",
  }
  if (deviceId) ticketPayload.deviceId = deviceId.toString()
  if (tokenVersion !== undefined) ticketPayload.tokenVersion = tokenVersion

  const ticketToken = jwt.sign(
    ticketPayload,
    jwtSecret,
    {
      subject: "recording_upload_ticket",
      expiresIn: "30m",
    },
  )

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000)

  // Only track an active upload task when the caller confirms the source recording exists
  // and the call does not already have a stored/terminal recording status.
  let activeUploadTaskId = uploadTaskId || call.recording?.uploadTaskId || null
  const currentRecStatus = call.recording?.status
  const canTrackActiveUpload =
    sourceAvailable === true &&
    !["stored", "ready", "skipped_dnr", "expired", "purged"].includes(currentRecStatus)

  if (canTrackActiveUpload) {
    const now = new Date()
    activeUploadTaskId = activeUploadTaskId || `ticket_${call._id}_${now.getTime()}`
    await Call.updateOne(
      { _id: call._id, "recording.status": { $nin: ["stored", "ready", "skipped_dnr", "expired", "purged"] } },
      {
        $set: {
          "recording.status": "uploading",
          "recording.uploadTaskId": activeUploadTaskId,
          "recording.uploadState": uploadState === "uploading" ? "uploading" : "queued",
          "recording.sourceAvailable": true,
          "recording.uploadStartedAt": call.recording?.uploadStartedAt || now,
          "recording.uploadUpdatedAt": now,
          "recording.failureReason": null,
          "recording.isPermanentFailure": false,
        },
      },
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})
  }

  return {
    eligible: true,
    callId: call._id,
    leadId: call.leadId,
    uploadUrl: `/api/calls/${call._id}/recording`,
    ticket: ticketToken,
    uploadTaskId: activeUploadTaskId,
    expiresAt: expiresAt.toISOString(),
    maxSizeBytes: 52428800, // 50MB maximum audio payload
    acceptedFormats: ["audio/mp4", "audio/m4a", "audio/3gpp", "audio/aac", "audio/mpeg", "audio/wav"],
  }
}

module.exports = {
  syncAgentLeads,
  reportMobileCall,
  issueRecordingTicket,
}
