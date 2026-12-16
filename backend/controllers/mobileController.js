const crypto = require("crypto")
const fs = require("fs")
const path = require("path")
const jwt = require("jsonwebtoken")
const mongoose = require("mongoose")
const Lead = require("../models/Lead")
const Call = require("../models/Call")
const FollowUp = require("../models/FollowUp")
const MobileSyncTombstone = require("../models/MobileSyncTombstone")
const TenantPhoneContact = require("../models/TenantPhoneContact")
const User = require("../models/User")
const Account = require("../models/Account")
const Device = require("../models/Device")
const { getJwtSecret } = require("../middleware/authMiddleware")
const { getEffectiveTenant, applyWorkspaceScope } = require("../middleware/tenantContext")
const {
  buildInitialRecordingSubdoc,
  enrichCallsWithRecordingStatus,
} = require("../utils/recordingStatusResolver")
const {
  isTenantFeatureEnabled,
  getAccountEntitlementsByTenantId,
} = require("../services/trialEntitlementService")

const CALL_RECORDING_LOCKED_MESSAGE =
  "Android APK & Call Recording are available on the Professional plan."

async function ensureMobileCallRecordingEnabled(req, res) {
  if (req.user?.role === "super_admin") return true
  const tenantId = req.tenantId || req.user?.tenantId || req.device?.tenantId
  if (!tenantId) return true
  const allowed = await isTenantFeatureEnabled(tenantId, "callRecording")
  if (!allowed) {
    res.status(403).json({
      success: false,
      code: "FEATURE_LOCKED_PLAN",
      feature: "callRecording",
      error: CALL_RECORDING_LOCKED_MESSAGE,
      message: CALL_RECORDING_LOCKED_MESSAGE,
    })
    return false
  }
  return true
}

// Escape special characters before compiling user-supplied regex patterns
const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Mask sensitive phone number for server-side logging
const maskPhone = (phone) => {
  if (!phone || typeof phone !== "string") return "***"
  const cleaned = phone.trim()
  if (cleaned.length <= 4) return "****"
  return `${cleaned.slice(0, 2)}****${cleaned.slice(-2)}`
}

/**
 * Normalizes mobile upload status payloads into canonical Call.recording subdocuments.
 * Never infers uploading status when source availability or upload task context is missing.
 */
function buildMobileRecordingInput(body = {}, clientCallId = null) {
  const b = body && typeof body === "object" ? body : {}
  const nestedRec = b.recording && typeof b.recording === "object" ? b.recording : {}
  const rawUploadStatus = String(
    b.recording_upload_status ||
      b.recordingUploadStatus ||
      nestedRec.uploadState ||
      nestedRec.status ||
      "",
  )
    .trim()
    .toLowerCase()
  const rawSourceAvailable =
    b.recording_available ??
    b.recordingAvailable ??
    b.recording_found ??
    b.recordingFound ??
    nestedRec.sourceAvailable
  const explicitTaskId = b.upload_task_id || b.uploadTaskId || nestedRec.uploadTaskId || null

  const mappedStatus =
    rawUploadStatus === "failed" ||
    rawUploadStatus === "upload_failed" ||
    rawUploadStatus === "permanent_failure"
      ? "failed"
      : rawUploadStatus === "uploading" || rawUploadStatus === "queued" || rawUploadStatus === "in_progress"
        ? "uploading"
        : rawUploadStatus === "processing"
          ? "processing"
          : rawUploadStatus === "skipped_dnr"
            ? "skipped_dnr"
            : rawUploadStatus === "unavailable"
              ? "unavailable"
              : rawUploadStatus === "none" ||
                  rawUploadStatus === "no_recording" ||
                  rawUploadStatus === "not_found" ||
                  rawUploadStatus === "source_missing"
                ? "none"
                : nestedRec.status

  const resolvedTaskId =
    explicitTaskId ||
    (rawSourceAvailable === true &&
    ["uploading", "queued", "in_progress"].includes(rawUploadStatus) &&
    clientCallId
      ? `mobile_${String(clientCallId).trim()}`
      : null)

  return buildInitialRecordingSubdoc({
    recordingInput: {
      ...nestedRec,
      status: mappedStatus,
      sourceAvailable: rawSourceAvailable === true,
      uploadTaskId: resolvedTaskId,
      uploadState:
        rawUploadStatus === "uploading" || rawUploadStatus === "in_progress"
          ? "uploading"
          : rawUploadStatus === "queued"
            ? "queued"
            : rawUploadStatus === "failed" ||
                rawUploadStatus === "upload_failed" ||
                rawUploadStatus === "permanent_failure"
              ? "failed"
              : nestedRec.uploadState,
      failureReason:
        b.recording_failure_reason || b.recordingFailureReason || nestedRec.failureReason || null,
      isPermanentFailure: Boolean(
        b.recording_permanent_failure ??
          b.recordingPermanentFailure ??
          nestedRec.isPermanentFailure,
      ),
    },
  })
}

function hasExplicitMobileRecordingFields(body = {}) {
  if (!body || typeof body !== "object") return false
  return (
    body.recording_available !== undefined ||
    body.recordingAvailable !== undefined ||
    body.recording_found !== undefined ||
    body.recordingFound !== undefined ||
    body.recording_upload_status !== undefined ||
    body.recordingUploadStatus !== undefined ||
    body.upload_task_id !== undefined ||
    body.uploadTaskId !== undefined ||
    body.recording_failure_reason !== undefined ||
    body.recordingFailureReason !== undefined ||
    body.recording_permanent_failure !== undefined ||
    body.recordingPermanentFailure !== undefined ||
    (body.recording && typeof body.recording === "object" && Object.keys(body.recording).length > 0)
  )
}

function applyMobileRecordingUpdateToDoc(callDoc, body = {}, now = new Date()) {
  if (!callDoc || !hasExplicitMobileRecordingFields(body)) return false
  const currentStatus = callDoc.recording?.status
  if (["stored", "ready", "skipped_dnr", "expired", "purged"].includes(currentStatus)) {
    return false
  }
  const nextRec = buildMobileRecordingInput(body, callDoc.clientCallId)
  const existingRec = callDoc.recording?.toObject
    ? callDoc.recording.toObject()
    : callDoc.recording || {}

  callDoc.recording = {
    ...existingRec,
    status: nextRec.status,
    uploadTaskId: nextRec.uploadTaskId || existingRec.uploadTaskId || null,
    uploadState: nextRec.uploadState,
    sourceAvailable: nextRec.sourceAvailable,
    uploadStartedAt: nextRec.uploadStartedAt || existingRec.uploadStartedAt || null,
    uploadUpdatedAt: now,
    failureReason: nextRec.failureReason || null,
    isPermanentFailure: Boolean(nextRec.isPermanentFailure),
  }
  if (["none", "failed", "unavailable", "uploading", "skipped_dnr"].includes(nextRec.status)) {
    callDoc.hasRecording = false
  }
  return true
}

/**
 * GET /api/mobile/v1/leads/sync
 * Mobile delta-sync API delivering only leads assigned to the authenticated agent.
 */
const syncMobileLeads = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to sync leads.",
      })
    }

    const tenantId = user.tenantId
    const isTenantAdmin = user.role === "account_admin" || user.role === "super_admin"

    // Parse 'since' watermark query parameter (milliseconds epoch)
    const sinceParam = req.query.since
    let sinceDate = null
    if (sinceParam) {
      const sinceMs = parseInt(sinceParam, 10)
      if (!isNaN(sinceMs) && sinceMs > 0) {
        sinceDate = new Date(sinceMs)
      }
    }

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500)

    // Build lead query strictly scoped to tenant, workspace, and agent assignment
    const { tenantId: effectiveTenant } = getEffectiveTenant(req)
    const scopedTenantId = effectiveTenant || tenantId
    if (!scopedTenantId && user.role !== "super_admin") {
      return res.status(401).json({
        success: false,
        error: "Tenant context required to sync leads.",
      })
    }

    const leadQuery = { isTest: { $ne: true } }
    if (scopedTenantId) {
      leadQuery.tenantId = scopedTenantId
    }
    applyWorkspaceScope(leadQuery, req)

    if (!isTenantAdmin) {
      // Regular agent: only retrieve leads assigned to their user ID or agent name.
      // Combine with $and if applyWorkspaceScope already added an $or clause (e.g., unassigned_review).
      const agentOrClause = {
        $or: [{ assignedStaffId: user.id }, { assignedTo: user.name }],
      }
      if (leadQuery.$or) {
        const existingOr = leadQuery.$or
        delete leadQuery.$or
        leadQuery.$and = [...(leadQuery.$and || []), { $or: existingOr }, agentOrClause]
      } else {
        leadQuery.$or = agentOrClause.$or
      }
    }

    if (sinceDate) {
      leadQuery.updatedAt = { $gte: sinceDate }
    }

    const leads = await Lead.find(leadQuery)
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean()

    // Map to MobileLeadDto matching Android expectation
    const mappedLeads = leads.map((lead) => {
      const updatedAtMs = lead.updatedAt ? new Date(lead.updatedAt).getTime() : Date.now()
      return {
        id: lead._id.toString(),
        name: lead.name || "",
        phone: lead.phone || "",
        normalized_phone: lead.metadata?.normalizedPhone || lead.phone || "",
        status: lead.status || "New",
        next_followup_at: lead.metadata?.nextFollowUpAt || null,
        notes: lead.message || lead.metadata?.notes || "",
        is_do_not_record: Boolean(lead.metadata?.isDoNotRecord),
        assigned_to_agent_id: lead.assignedStaffId || user.id,
        updated_at: updatedAtMs,
      }
    })

    // Resolve deleted or reassigned lead IDs if delta sync
    let deletedLeadIds = []
    if (sinceDate) {
      const tombstoneQuery = { timestamp: { $gte: sinceDate } }
      if (user.role !== "super_admin" && tenantId) {
        tombstoneQuery.tenantId = tenantId
      }
      if (!isTenantAdmin) {
        tombstoneQuery.$or = [
          { assignedStaffId: user.id },
          { assignedStaffId: user.name },
          { assignedStaffId: "all" },
        ]
      }

      const tombstones = await MobileSyncTombstone.find(tombstoneQuery).select("leadId").lean()
      deletedLeadIds = [...new Set(tombstones.map((t) => t.leadId))]
    }

    return res.status(200).json({
      success: true,
      server_time: Date.now(),
      has_more: false,
      leads: mappedLeads,
      tombstones: deletedLeadIds,
      data: {
        leads: mappedLeads,
        deleted_lead_ids: deletedLeadIds,
        full_sync_required: false,
      },
    })
  } catch (error) {
    console.error("Error in syncMobileLeads:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error during lead synchronization",
    })
  }
}

/**
 * POST /api/mobile/v1/calls
 * Mobile call-reporting API with strict agent/lead ownership and clientCallId idempotency.
 */
const reportMobileCall = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to report calls.",
      })
    }
    if (!(await ensureMobileCallRecordingEnabled(req, res))) return
    let targetTenantId = user.tenantId || "default"

    const {
      client_call_id,
      lead_id,
      phone_number,
      call_direction,
      start_time_ms,
      ended_at_ms,
      duration_seconds,
      call_outcome,
      notes,
      next_followup_at,
      sim_id,
      auto_create_lead,
      call_type,
      source,
      call_channel,
      contact_name,
      source_app,
    } = req.body

    const isWhatsAppVoip = source === "whatsapp_voip" || call_channel === "WHATSAPP_VOIP"

    // 1. Validate required fields
    if (!client_call_id || typeof client_call_id !== "string" || !client_call_id.trim()) {
      return res.status(400).json({
        success: false,
        error: "client_call_id is required for idempotency",
      })
    }

    const rawPhoneStr = typeof phone_number === "string" ? phone_number.trim() : ""
    const rawContactName = typeof contact_name === "string" ? String(contact_name).trim() : ""
    const rawPhoneDigits = rawPhoneStr.replace(/\D/g, "")

    let effectivePhone = rawPhoneStr
    let contactMatchedLead = null
    let contactMatchAmbiguous = false
    let hasValidResolvedPhone = rawPhoneDigits.length >= 7

    if (!isWhatsAppVoip) {
      if (!rawPhoneStr) {
        return res.status(400).json({
          success: false,
          error: "phone_number is required",
        })
      }
    } else {
      if (!rawPhoneStr && !rawContactName) {
        return res.status(400).json({
          success: false,
          error: "phone_number or contact_name is required",
        })
      }

      if (rawPhoneDigits.length < 7 && rawContactName) {
        const exactNameRegex = new RegExp("^" + escapeRegex(rawContactName) + "$", "i")
        const contactMatch = await TenantPhoneContact.findOne({
          tenantId: targetTenantId,
          name: exactNameRegex,
        })
          .setOptions({ skipTenantFilter: true })
          .lean()

        if (contactMatch?.normalizedPhone) {
          effectivePhone = contactMatch.normalizedPhone
          hasValidResolvedPhone = effectivePhone.replace(/\D/g, "").length >= 7
          if (hasValidResolvedPhone) {
            const { normalizePhoneE164: normalizeForContact } = require("../utils/phoneNormalizer")
            const resolvedNorm = normalizeForContact(effectivePhone, "+91") || effectivePhone
            const phoneContactLeads = await Lead.find({
              tenantId: targetTenantId,
              deletedAt: null,
              $or: [
                { phoneNormalized: resolvedNorm },
                { phone: effectivePhone },
                { "metadata.normalizedPhone": resolvedNorm },
              ],
            })
              .limit(2)
              .setOptions({ skipTenantFilter: true })
            if (phoneContactLeads.length === 1) {
              contactMatchedLead = phoneContactLeads[0]
            } else if (phoneContactLeads.length > 1) {
              contactMatchAmbiguous = true
            }
          }
        } else {
          const nameContactLeads = await Lead.find({
            tenantId: targetTenantId,
            name: exactNameRegex,
            deletedAt: null,
          })
            .limit(2)
            .setOptions({ skipTenantFilter: true })
          if (nameContactLeads.length === 1) {
            contactMatchedLead = nameContactLeads[0]
          } else if (nameContactLeads.length > 1) {
            contactMatchAmbiguous = true
          }

          const leadPhone = contactMatchedLead ? (contactMatchedLead.phoneNormalized || contactMatchedLead.phone) : ""
          if (leadPhone) {
            effectivePhone = leadPhone
            hasValidResolvedPhone = effectivePhone.replace(/\D/g, "").length >= 7
          } else {
            effectivePhone = rawContactName
            hasValidResolvedPhone = false
          }
        }
      }
    }

    if (!start_time_ms || typeof start_time_ms !== "number") {
      return res.status(400).json({
        success: false,
        error: "Valid start_time_ms timestamp is required",
      })
    }

    const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
    const effectiveDigits = effectivePhone.replace(/\D/g, "")
    const normPhone = effectiveDigits.length >= 5
      ? (normalizePhoneE164(effectivePhone, "+91") || effectivePhone)
      : effectivePhone

    // 1b. Fetch trusted tenant-level configuration from Account metadata
    const tenantAccount = targetTenantId
      ? await Account.findOne({
          $or: [
            { accountId: targetTenantId },
            ...(mongoose.Types.ObjectId.isValid(targetTenantId) ? [{ _id: targetTenantId }] : []),
          ],
        }).lean()
      : null

    const tenantAutoLeadEnabled = tenantAccount?.metadata?.autoLeadCaptureEnabled !== undefined
      ? Boolean(tenantAccount.metadata.autoLeadCaptureEnabled)
      : (tenantAccount ? true : false)
    const tenantAutoLeadOutgoingEnabled = tenantAccount?.metadata?.autoLeadCaptureOutgoingEnabled !== undefined
      ? Boolean(tenantAccount.metadata.autoLeadCaptureOutgoingEnabled)
      : tenantAutoLeadEnabled
    const validDurations = [0, 5, 10, 15, 30]
    const configuredMinDuration = validDurations.includes(Number(tenantAccount?.metadata?.autoLeadMinDurationSeconds))
      ? Number(tenantAccount.metadata.autoLeadMinDurationSeconds)
      : 10

    // 1c. Independent Server-Side Validation:
    // Verify native CallLog metadata, direction, outcome, and duration threshold.
    // Client flag alone is never treated as sufficient authorization, and client cannot lower threshold.
    const rawDirectionInput = call_direction ?? req.body?.callDirection ?? req.body?.direction ?? ""
    const normalizedDirectionInput = String(rawDirectionInput).trim().toUpperCase()
    const rawCallTypeInput = call_type ?? req.body?.callType
    const resolvedCallTypeNum =
      rawCallTypeInput !== undefined && rawCallTypeInput !== null && rawCallTypeInput !== "" && Number.isFinite(Number(rawCallTypeInput))
        ? Number(rawCallTypeInput)
        : null

    const isMissedOrRejected =
      normalizedDirectionInput === "MISSED" ||
      normalizedDirectionInput === "REJECTED" ||
      (resolvedCallTypeNum !== null && (resolvedCallTypeNum === 3 || resolvedCallTypeNum === 5 || resolvedCallTypeNum === 6)) || // Native CallLog.Calls.MISSED_TYPE=3, REJECTED_TYPE=5
      String(call_outcome || "").toLowerCase().includes("missed") ||
      String(call_outcome || "").toLowerCase().includes("reject") ||
      String(call_outcome || "").toLowerCase().includes("unanswered") ||
      String(call_outcome || "").toLowerCase().includes("busy") ||
      String(call_outcome || "").toLowerCase().includes("declined")

    const isOutgoingDirection =
      normalizedDirectionInput === "OUTGOING" ||
      normalizedDirectionInput === "OUTBOUND" ||
      resolvedCallTypeNum === 2
    const isIncomingDirection =
      !isMissedOrRejected &&
      !isOutgoingDirection &&
      (normalizedDirectionInput === "INCOMING" ||
        normalizedDirectionInput === "INBOUND" ||
        (normalizedDirectionInput === "" && resolvedCallTypeNum === 1))
    const isAnsweredCall = !isMissedOrRejected && typeof duration_seconds === "number" && duration_seconds >= configuredMinDuration
    const callerDigits = (normPhone || "").replace(/\D/g, "")
    const isValidCallerId = hasValidResolvedPhone &&
      callerDigits.length >= 7 &&
      !effectivePhone.toLowerCase().includes("unknown") &&
      !effectivePhone.toLowerCase().includes("private")

    const clientRequestedAutoLead = Boolean(auto_create_lead || (lead_id && String(lead_id).startsWith("lead_auto_")))

    // Strictly enforce server-controlled authorization:
    // Tenant must have explicitly enabled the feature; client cannot unilaterally authorize auto-creation.
    // Outgoing calls only trigger auto-lead capture when answered (not missed/busy/declined) and duration >= configuredMinDuration.
    const isInboundAutoLead =
      tenantAutoLeadEnabled &&
      ((isIncomingDirection && isAnsweredCall) || (isMissedOrRejected && !isOutgoingDirection))
    const isOutgoingAutoLead =
      tenantAutoLeadEnabled &&
      tenantAutoLeadOutgoingEnabled &&
      isOutgoingDirection &&
      isAnsweredCall
    const isAutoLead = clientRequestedAutoLead && isValidCallerId && (isInboundAutoLead || isOutgoingAutoLead)

    // 1c-bis. Resolve workspaceId early so auto-created leads inherit active Mode B workspaceId (Mode A stays null)
    let resolvedWorkspaceId = null
    let workspaceConflict = null

    const resolveCallWorkspace = async (currentLead = null) => {
      let nextWorkspaceId = null
      let nextConflict = null

      if (!tenantAccount || !tenantAccount.workspaceModeEnabled) {
        return { workspaceId: null, conflict: null, forbidden: false }
      }

      const WorkspaceMembership = require("../models/WorkspaceMembership")
      const Workspace = require("../models/Workspace")

      const explicitWorkspaceId = req.body.workspace_id || req.body.workspaceId || req.headers?.["x-workspace-id"] || null
      const isAccountAdmin = user.role === "account_admin" || user.role === "super_admin"
      const simWorkspaceId = req.body.sim_workspace_id || null

      let leadWorkspaceId = currentLead?.workspaceId ? currentLead.workspaceId.toString() : null
      if (!leadWorkspaceId && (effectivePhone || normPhone)) {
        const phoneMatchQuery = applyWorkspaceScope(
          {
            tenantId: targetTenantId,
            $or: [
              { phoneNormalized: normPhone },
              { phone: effectivePhone },
              { alternatePhone: normPhone },
              { alternatePhone: effectivePhone },
              { "metadata.normalizedPhone": normPhone },
            ],
            deletedAt: null,
          },
          req
        )
        const phoneMatch = await Lead.findOne(phoneMatchQuery)
          .setOptions({ skipTenantFilter: true })
          .select("_id workspaceId")
          .lean()
        if (phoneMatch?.workspaceId) {
          leadWorkspaceId = phoneMatch.workspaceId.toString()
        }
      }

      let agentDefaultWorkspaceId = null
      const agentMemberships = await WorkspaceMembership.find({
        tenantId: targetTenantId,
        userId: user.id || user._id,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()

      if (agentMemberships.length > 0) {
        const defaultWs = await Workspace.findOne({
          _id: { $in: agentMemberships.map((m) => m.workspaceId) },
          isDefault: true,
          status: "active",
          isSystemManaged: { $ne: true },
        })
          .setOptions({ skipTenantFilter: true })
          .lean()
        agentDefaultWorkspaceId = defaultWs ? defaultWs._id.toString() : agentMemberships[0].workspaceId.toString()
      }

      const isInbound = isIncomingDirection || isMissedOrRejected
      if (isInbound) {
        if (simWorkspaceId && leadWorkspaceId && simWorkspaceId !== leadWorkspaceId) {
          nextConflict = {
            simWorkspace: simWorkspaceId,
            leadWorkspace: leadWorkspaceId,
            detectedAt: new Date(),
          }
          nextWorkspaceId = leadWorkspaceId
        } else {
          nextWorkspaceId =
            simWorkspaceId ||
            leadWorkspaceId ||
            (explicitWorkspaceId ? explicitWorkspaceId.toString() : null) ||
            agentDefaultWorkspaceId
        }
      } else {
        nextWorkspaceId =
          leadWorkspaceId ||
          (explicitWorkspaceId ? explicitWorkspaceId.toString() : null) ||
          simWorkspaceId ||
          agentDefaultWorkspaceId
      }

      if (nextWorkspaceId) {
        const activeResolvedWs = mongoose.Types.ObjectId.isValid(nextWorkspaceId)
          ? await Workspace.findOne({
              _id: nextWorkspaceId,
              tenantId: targetTenantId,
              status: "active",
            })
              .setOptions({ skipTenantFilter: true })
              .select("_id")
              .lean()
          : null

        if (!activeResolvedWs) {
          nextWorkspaceId =
            agentDefaultWorkspaceId ||
            (req.tenantContext?.workspaceId ? req.tenantContext.workspaceId.toString() : null)
        }
      }

      if (nextWorkspaceId && !isAccountAdmin) {
        const isMember = agentMemberships.some((m) => m.workspaceId.toString() === nextWorkspaceId.toString())
        if (!isMember) {
          if (agentDefaultWorkspaceId) {
            nextWorkspaceId = agentDefaultWorkspaceId
          } else {
            return { workspaceId: null, conflict: null, forbidden: true }
          }
        }
      }

      return { workspaceId: nextWorkspaceId || null, conflict: nextConflict, forbidden: false }
    }

    const preLeadWorkspace = await resolveCallWorkspace(null)
    if (preLeadWorkspace.forbidden) {
      return res.status(403).json({
        success: false,
        code: "FORBIDDEN_WORKSPACE_ACCESS",
        error: "Access denied: You are not authorized to report calls in this workspace.",
      })
    }
    resolvedWorkspaceId = preLeadWorkspace.workspaceId
    workspaceConflict = preLeadWorkspace.conflict

    let lead = null
    let autoLeadCreated = false
    let isUnlinkedCall = (!lead_id || lead_id === "unlinked" || String(lead_id).startsWith("lead_auto_"))

    if (isAutoLead) {
      // Automatic Lead Capture Flow:
      // 1. Check Do-Not-Record (DNR) Policy for incoming caller
      const dnrMatch = await Lead.findOne({
        tenantId: targetTenantId,
        $or: [
          { phone: effectivePhone },
          { phoneNormalized: normPhone },
          { alternatePhone: normPhone },
          { alternatePhone: effectivePhone },
          { "metadata.normalizedPhone": normPhone },
        ],
        "metadata.isDoNotRecord": true,
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true }).lean()

      if (dnrMatch) {
        return res.status(400).json({
          success: false,
          error: "Call reporting rejected: Phone number is marked Do-Not-Record (DNR).",
        })
      }

      // 2. Query existing leads in caller's tenant (and active workspace in strict mode)
      const matchingLeadQuery = applyWorkspaceScope(
        {
          tenantId: targetTenantId,
          deletedAt: null,
          $or: [
            { phoneNormalized: normPhone },
            { phone: effectivePhone },
            { alternatePhone: normPhone },
            { alternatePhone: effectivePhone },
            { "metadata.normalizedPhone": normPhone },
          ],
        },
        req
      )
      const matchingLeads = await Lead.find(matchingLeadQuery).setOptions({ skipTenantFilter: true })

      if (matchingLeads.length === 1) {
        // Single unambiguous match: attach call to existing lead (preserve name, avoid duplicate)
        lead = matchingLeads[0]
        isUnlinkedCall = false
      } else if (matchingLeads.length > 1) {
        // Multiple matches: flag ambiguous, do not guess
        lead = null
        isUnlinkedCall = true
      } else {
        // 0 matches: create provisional CRM lead
        const leadService = require("../services/leadService")
        const autoLeadSource = isOutgoingDirection
          ? "Outbound Call"
          : (isMissedOrRejected ? "Missed Call" : "Incoming Call")
        const autoLeadName = isOutgoingDirection
          ? `Outbound Contact - ${normPhone}`
          : `Unknown Caller - ${normPhone}`
        const autoLeadMessage = isOutgoingDirection
          ? `Auto-captured from answered outgoing call (${duration_seconds || 0}s)`
          : (isMissedOrRejected
            ? "Auto-captured from missed call (0s)"
            : `Auto-captured from answered incoming call (${duration_seconds || 0}s)`)
        const autoLeadResult = await leadService.createOrMergeLead({
          tenantId: targetTenantId,
          source: autoLeadSource,
          payload: {
            name: autoLeadName,
            phone: effectivePhone,
            status: "New",
            workspaceId: resolvedWorkspaceId || null,
            ownerId: user.id || user._id,
            assignedStaffId: (user.id || user._id)?.toString(),
            assignedTo: user.name || "Agent",
            message: autoLeadMessage,
            metadata: {
              captureSource: "ANDROID_AUTO_CALL_CAPTURE",
              autoCaptured: true,
              callDirection: isOutgoingDirection ? "OUTGOING" : (isMissedOrRejected ? "MISSED" : "INCOMING"),
              initialPhone: effectivePhone,
              capturedAt: Date.now(),
              reportedByDeviceId: sim_id || null,
            },
          },
          options: {
            duplicateHandling: "merge",
            overwriteName: false,
            defaultCountry: "+91",
          },
          actor: user,
        })
        lead = autoLeadResult.lead
        isUnlinkedCall = false
        autoLeadCreated = true
      }
    } else if (!isUnlinkedCall) {
      if (!lead_id || !mongoose.Types.ObjectId.isValid(lead_id)) {
        return res.status(400).json({
          success: false,
          error: "Valid lead_id is required for linked calls",
        })
      }

      lead = await Lead.findById(lead_id)
      if (!lead) {
        return res.status(404).json({
          success: false,
          error: "Lead not found",
        })
      }

      // Tenant boundary check
      if (user.role !== "super_admin" && lead.tenantId !== user.tenantId) {
        return res.status(403).json({
          success: false,
          error: "Access denied. Cross-tenant lead call reporting is prohibited.",
        })
      }

      const isTenantAdmin = user.role === "account_admin" || user.role === "super_admin"
      const userIdStr = (user.id || user._id)?.toString()
      const isAssignedAgent =
        (lead.assignedStaffId && userIdStr && lead.assignedStaffId.toString() === userIdStr) ||
        (lead.assignedTo && userIdStr && lead.assignedTo.toString() === userIdStr) ||
        (lead.assignedTo && user.name && typeof lead.assignedTo === "string" && lead.assignedTo.toLowerCase() === user.name.toLowerCase()) ||
        (!lead.assignedStaffId || lead.assignedStaffId === "unassigned")

      if (!isTenantAdmin && !isAssignedAgent) {
        return res.status(403).json({
          success: false,
          error: "Access denied: Lead is not assigned to this agent.",
        })
      }

      // Do-Not-Record (DNR) Policy Check
      if (lead.metadata?.isDoNotRecord === true) {
        return res.status(400).json({
          success: false,
          error: "Call reporting rejected: Lead is marked Do-Not-Record (DNR).",
        })
      }
    } else {
      // Check if this incoming number or contact-matched lead is in tenant DNR list
      const dnrMatch = await Lead.findOne({
        tenantId: user.tenantId,
        $or: [{ phone: effectivePhone }, { "metadata.normalizedPhone": normPhone }],
        "metadata.isDoNotRecord": true,
      }).lean()
      if (dnrMatch || contactMatchedLead?.metadata?.isDoNotRecord === true) {
        return res.status(400).json({
          success: false,
          error: "Call reporting rejected: Phone number is marked Do-Not-Record (DNR).",
        })
      }
      if (contactMatchedLead) {
        const wsMatchesScope =
          req.tenantContext?.mode !== "single_workspace" ||
          !contactMatchedLead.workspaceId ||
          !req.tenantContext.workspaceId ||
          contactMatchedLead.workspaceId.toString() === req.tenantContext.workspaceId.toString()
        if (wsMatchesScope) {
          lead = contactMatchedLead
          isUnlinkedCall = false
        }
      } else if (!contactMatchAmbiguous && (normPhone || hasValidResolvedPhone || effectivePhone)) {
        const leadInteractionService = require("../services/leadInteractionService")
        const resolvedPhoneLead = await leadInteractionService.resolveUnambiguousLeadForCall({
          tenantId: targetTenantId,
          workspaceId:
            req.tenantContext?.mode === "single_workspace"
              ? req.tenantContext.workspaceId
              : (req.body?.workspace_id || null),
          workspaceMode: req.tenantContext?.mode || (req.body?.workspace_id ? "single_workspace" : "all"),
          phone: normPhone || effectivePhone,
          allowNameFallback: false,
        })
        if (!resolvedPhoneLead.ambiguous && resolvedPhoneLead.lead) {
          if (resolvedPhoneLead.lead.metadata?.isDoNotRecord === true) {
            return res.status(400).json({
              success: false,
              error: "Call reporting rejected: Phone number is marked Do-Not-Record (DNR).",
            })
          }
          lead = resolvedPhoneLead.lead
          isUnlinkedCall = false
        }
      }
    }

    targetTenantId = (lead ? lead.tenantId : user.tenantId) || "default"
    const trimmedClientCallId = client_call_id.trim()

    // 1d. Re-verify Workspace Attribution if an existing lead with its own workspaceId was resolved
    if (lead && lead.workspaceId && tenantAccount && tenantAccount.workspaceModeEnabled) {
      const postLeadWorkspace = await resolveCallWorkspace(lead)
      if (postLeadWorkspace.forbidden) {
        return res.status(403).json({
          success: false,
          code: "FORBIDDEN_WORKSPACE_ACCESS",
          error: "Access denied: You are not authorized to report calls in this workspace.",
        })
      }
      resolvedWorkspaceId = postLeadWorkspace.workspaceId
      workspaceConflict = postLeadWorkspace.conflict
    }

    // Helper: Idempotently create or update follow-up for a call event
    const syncFollowUpForCall = async (targetLead) => {
      if (!targetLead || !next_followup_at || typeof next_followup_at !== "number") return

      targetLead.metadata = targetLead.metadata || {}
      targetLead.metadata.nextFollowUpAt = next_followup_at

      try {
        const scheduledDate = new Date(next_followup_at)
        const callIdempKey = `call_fu_${targetLead._id}_${trimmedClientCallId}`

        // 1. Check if any follow-up already exists for this exact sourceCallId or idempotencyKey
        let existingFollowUp = await FollowUp.findOne({
          tenantId: targetLead.tenantId,
          sourceCallId: trimmedClientCallId,
        }).setOptions({ skipTenantFilter: true })

        if (!existingFollowUp) {
          existingFollowUp = await FollowUp.findOne({
            tenantId: targetLead.tenantId,
            idempotencyKey: callIdempKey,
          }).setOptions({ skipTenantFilter: true })
        }

        if (existingFollowUp) {
          // If already completed or cancelled, do not recreate or reset to pending
          if (existingFollowUp.status === "completed") {
            return
          }
          if (existingFollowUp.status === "pending") {
            if (resolvedWorkspaceId && !existingFollowUp.workspaceId) {
              existingFollowUp.workspaceId = resolvedWorkspaceId
            }
            existingFollowUp.sourceCallId = trimmedClientCallId
            existingFollowUp.idempotencyKey = callIdempKey
            existingFollowUp.title = `Call Follow-up: ${call_outcome || "Follow-up"}`
            existingFollowUp.scheduledAt = scheduledDate
            if (notes && notes.trim()) {
              existingFollowUp.notes = notes.trim()
            }
            existingFollowUp.assignedTo = user.name || existingFollowUp.assignedTo || "Agent"
            existingFollowUp.assignedStaffId = user.id || existingFollowUp.assignedStaffId || "unassigned"
            await existingFollowUp.save()
          }
        } else {
          try {
            await FollowUp.create({
              workspaceId: resolvedWorkspaceId || targetLead.workspaceId || null,
              leadId: targetLead._id,
              tenantId: targetLead.tenantId,
              sourceCallId: trimmedClientCallId,
              idempotencyKey: callIdempKey,
              title: `Call Follow-up: ${call_outcome || "Follow-up"}`,
              type: "call",
              scheduledAt: scheduledDate,
              status: "pending",
              priority: "medium",
              notes: notes ? notes.trim() : "Scheduled from mobile call summary",
              assignedTo: user.name || "Agent",
              assignedStaffId: user.id,
              createdBy: user.name || "Mobile Agent",
            })
          } catch (createErr) {
            if (createErr.code === 11000) {
              // Concurrency race: existing reminder created simultaneously
              const raceMatch = await FollowUp.findOne({
                tenantId: targetLead.tenantId,
                $or: [{ sourceCallId: trimmedClientCallId }, { idempotencyKey: callIdempKey }],
              })
              if (raceMatch && raceMatch.status === "pending") {
                raceMatch.title = `Call Follow-up: ${call_outcome || "Follow-up"}`
                raceMatch.scheduledAt = scheduledDate
                await raceMatch.save()
              }
            } else {
              throw createErr
            }
          }
        }
      } catch (followUpErr) {
        console.warn("Could not create/update follow-up task:", followUpErr.message)
      }
    }

    // Helper: Update lead CRM state on call report
    const leadInteractionService = require("../services/leadInteractionService")
    const syncLeadState = async (targetLead, syncedCall = null) => {
      if (!targetLead) return
      const validCrmStatuses = ["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"]
      const oldStatus = targetLead.status
      let needsLeadSave = false
      if (call_outcome && validCrmStatuses.includes(call_outcome)) {
        if (call_outcome !== oldStatus) {
          targetLead.status = call_outcome
          const historyEntry = {
            fromStatus: oldStatus,
            toStatus: call_outcome,
            transitionedAt: new Date(),
            transitionedBy: user?.name || user?.email || "Mobile Sync",
            reason: `Mobile Call Outcome: ${call_outcome}`,
          }
          targetLead.metadata = targetLead.metadata || {}
          targetLead.metadata.statusHistory = Array.isArray(targetLead.metadata.statusHistory)
            ? [...targetLead.metadata.statusHistory, historyEntry]
            : [historyEntry]
          needsLeadSave = true

          try {
            const { activity } = require("../services/activityService")
            activity.record({
              tenantId: targetLead.tenantId,
              leadId: targetLead._id,
              type: "lead.status_changed",
              actor: user || { name: "Mobile App", role: "mobile_agent" },
              payload: {
                fromStatus: oldStatus,
                toStatus: call_outcome,
                reason: `Mobile Call Outcome: ${call_outcome}`,
              },
            }).catch(() => {})
          } catch (_) {}
        }
      }
      targetLead.metadata = targetLead.metadata || {}

      const callInteractionPayload = {
        ...(syncedCall && typeof syncedCall.toObject === "function" ? syncedCall.toObject() : syncedCall || {}),
        call_type,
        call_direction,
        call_outcome,
        ...(call_outcome ? { callOutcome: call_outcome, disposition: call_outcome } : {}),
        duration_seconds:
          duration_seconds !== undefined
            ? duration_seconds
            : (syncedCall?.durationSeconds ?? syncedCall?.duration ?? 0),
        start_time_ms,
        ended_at_ms,
        source: syncedCall?.source || (isWhatsAppVoip ? "whatsapp_voip" : "android_sync"),
        call_channel,
        source_app,
      }

      const interactionEligibility = leadInteractionService.isSuccessfulVoiceCall(callInteractionPayload)
      if (interactionEligibility.connected) {
        const interactionTs = leadInteractionService.resolveCallInteractionTimestamp(callInteractionPayload)
        const currentLastCallAt = targetLead.metadata.lastCallAt ? new Date(targetLead.metadata.lastCallAt) : null
        targetLead.metadata.lastCallOutcome = call_outcome || "Connected"
        if (!currentLastCallAt || interactionTs > currentLastCallAt) {
          targetLead.metadata.lastCallAt = interactionTs
        }
        needsLeadSave = true
      }

      if (notes && notes.trim()) {
        targetLead.metadata.lastCallNotes = notes.trim()
        needsLeadSave = true
      }
      await syncFollowUpForCall(targetLead)
      if (needsLeadSave) {
        targetLead.markModified("metadata")
        await targetLead.save()
      }

      if (interactionEligibility.connected) {
        try {
          await leadInteractionService.recordSuccessfulCallInteraction({
            tenantId: targetLead.tenantId || targetTenantId,
            call: syncedCall,
            callData: callInteractionPayload,
            lead: targetLead,
          })
        } catch (intErr) {
          console.warn("[MobileController] Non-blocking interaction update failure:", intErr.message)
        }
      }
    }

    // 2. Idempotency Check: enforce strict tenant boundary when resolving clientCallId
    const existingCall = await Call.findOne({ clientCallId: trimmedClientCallId, tenantId: targetTenantId })
    if (existingCall) {
      if (resolvedWorkspaceId && existingCall.workspaceId && existingCall.workspaceId.toString() !== resolvedWorkspaceId.toString()) {
        const isAccountAdmin = user.role === "account_admin" || user.role === "super_admin"
        if (!isAccountAdmin) {
          return res.status(403).json({
            success: false,
            code: "FORBIDDEN_WORKSPACE_ACCESS",
            error: "Access denied: Existing call belongs to a different workspace.",
          })
        }
      }
      let isUpdated = false
      const preConnOutcomes = new Set(["", "ringing", "initiated", "dialing", "queued", "pending", "unanswered", "missed"])
      const prevOutcome = String(existingCall.callOutcome || existingCall.disposition || "").trim().toLowerCase()
      if (
        call_outcome &&
        existingCall.callOutcome !== call_outcome &&
        (call_outcome !== "Connected" || preConnOutcomes.has(prevOutcome))
      ) {
        existingCall.callOutcome = call_outcome
        existingCall.disposition = call_outcome
        isUpdated = true
      }
      const incomingNotes = notes ? notes.trim() : ""
      const existingNotes = String(existingCall.notes || "").trim()
      const existingHasAutoNote = existingNotes.includes("Auto-captured")
      const incomingHasAutoNote = incomingNotes.includes("Auto-captured")
      if (
        incomingNotes &&
        existingNotes !== incomingNotes &&
        (!existingHasAutoNote || incomingHasAutoNote || incomingNotes.length > existingNotes.length)
      ) {
        existingCall.notes = incomingNotes
        isUpdated = true
      }
      if (next_followup_at && typeof next_followup_at === "number" && existingCall.nextFollowUpAt !== next_followup_at) {
        existingCall.nextFollowUpAt = next_followup_at
        isUpdated = true
      }
      if (duration_seconds && (!existingCall.durationSeconds || Number(duration_seconds) > Number(existingCall.durationSeconds))) {
        existingCall.durationSeconds = duration_seconds
        existingCall.duration = duration_seconds
        isUpdated = true
      }
      const computedExistingEndedAt = ended_at_ms
        ? new Date(ended_at_ms)
        : (duration_seconds > 0 && start_time_ms ? new Date(start_time_ms + Number(duration_seconds) * 1000) : null)
      if (computedExistingEndedAt && (!existingCall.endedAt || existingCall.endedAt < computedExistingEndedAt)) {
        existingCall.endedAt = computedExistingEndedAt
        isUpdated = true
      }
      if (sim_id && !existingCall.simId) {
        existingCall.simId = sim_id.trim()
        isUpdated = true
      }
      if (lead && (!existingCall.leadId || existingCall.isUnlinked)) {
        existingCall.leadId = lead._id
        existingCall.isUnlinked = false
        if (existingCall.metadata) {
          existingCall.metadata.isUnlinked = false
          existingCall.metadata.attribution = "lead"
        }
        isUpdated = true
      }
      if (resolvedWorkspaceId && !existingCall.workspaceId) {
        existingCall.workspaceId = resolvedWorkspaceId
        isUpdated = true
      }
      if (applyMobileRecordingUpdateToDoc(existingCall, req.body)) {
        isUpdated = true
      }
      if (isUpdated) {
        await existingCall.save()
      }

      let interactionLead = lead
      if (!interactionLead && existingCall.leadId) {
        interactionLead = await Lead.findOne({ _id: existingCall.leadId, tenantId: targetTenantId, deletedAt: null }).setOptions({
          skipTenantFilter: true,
        })
      }
      if (interactionLead) {
        await syncLeadState(interactionLead, existingCall)
      }

      return res.status(200).json({
        success: true,
        call_id: existingCall._id.toString(),
        lead_id: lead ? lead._id.toString() : (existingCall.leadId ? existingCall.leadId.toString() : null),
        workspace_id: existingCall.workspaceId ? existingCall.workspaceId.toString() : (resolvedWorkspaceId || null),
        auto_lead_created: Boolean(autoLeadCreated),
        message: isUpdated ? "Call report updated successfully (idempotent upsert)" : "Call report already received (idempotent)",
        call: existingCall,
      })
    }

    // 2b. Fallback candidate match for existing call without clientCallId or overlapping WhatsApp VoIP capture
    const minTime = start_time_ms - 5000
    const maxTime = start_time_ms + 5000
    const directionValues = isOutgoingDirection
      ? ["OUTGOING", "outbound"]
      : isMissedOrRejected
        ? ["MISSED", "REJECTED"]
        : (isIncomingDirection ? ["INCOMING", "inbound"] : ["OUTGOING", "outbound"])

    const candidateQuery = {
      tenantId: targetTenantId,
      agentId: user.id,
      clientCallId: null,
      $or: [
        { phoneNormalized: normPhone },
        { phoneNumber: effectivePhone },
        { number: effectivePhone },
      ],
      startTimeMs: { $gte: minTime, $lte: maxTime },
      callDirection: { $in: directionValues },
    }
    if (req.tenantContext?.mode === "single_workspace") {
      const scopedWs = resolvedWorkspaceId || req.tenantContext.workspaceId
      if (scopedWs) {
        candidateQuery.workspaceId = scopedWs
      }
    }

    let candidateCalls = await Call.find(candidateQuery).setOptions({ skipTenantFilter: true })
    let matchedViaWhatsAppOverlap = false

    // For WhatsApp VoIP calls, also coalesce overlapping captures that may have generated distinct clientCallIds
    if (candidateCalls.length === 0 && isWhatsAppVoip && start_time_ms) {
      const incomingDurationMs = Math.max(1, Number(duration_seconds) || 1) * 1000
      const incomingEndMs = start_time_ms + incomingDurationMs
      const waOverlapWindowMs = 60000
      const waPhoneClauses = [
        { phoneNormalized: normPhone },
        { phoneNumber: effectivePhone },
        { number: effectivePhone },
      ].filter((clause) => Object.values(clause)[0])
      const last10Digits = String(normPhone || effectivePhone || "").replace(/\D/g, "").slice(-10)
      if (last10Digits.length >= 7) {
        waPhoneClauses.push({ phoneNormalized: { $regex: `${last10Digits}$` } })
        waPhoneClauses.push({ phoneNumber: { $regex: `${last10Digits}$` } })
      }
      const waQuery = {
        tenantId: targetTenantId,
        agentId: user.id,
        source: "whatsapp_voip",
        callDirection: { $in: directionValues },
        startTimeMs: {
          $gte: start_time_ms - waOverlapWindowMs,
          $lte: incomingEndMs + 15000,
        },
      }
      if (waPhoneClauses.length > 0) {
        waQuery.$or = waPhoneClauses
      }
      if (req.tenantContext?.mode === "single_workspace") {
        const scopedWs = resolvedWorkspaceId || req.tenantContext.workspaceId
        if (scopedWs) {
          waQuery.workspaceId = scopedWs
        }
      }
      const rawWaCandidates = await Call.find(waQuery)
        .sort({ hasRecording: -1, startTimeMs: 1 })
        .setOptions({ skipTenantFilter: true })
      const overlappingWa = rawWaCandidates.filter((cand) => {
        const candStart = Number(cand.startTimeMs) || 0
        const candEnd = candStart + Math.max(1, Number(cand.durationSeconds || cand.duration) || 1) * 1000
        const overlaps = candStart <= (incomingEndMs + 15000) && candEnd >= (start_time_ms - 15000)
        const closeStart = Math.abs(candStart - start_time_ms) <= waOverlapWindowMs
        return overlaps || closeStart
      })
      if (overlappingWa.length >= 1) {
        candidateCalls = [overlappingWa[0]]
        matchedViaWhatsAppOverlap = true
      }
    }

    if (candidateCalls.length === 1) {
      const matchedCall = candidateCalls[0]
      const isUnassigned = !matchedCall.clientCallId
      const isSameClient = matchedCall.clientCallId === trimmedClientCallId

      if (isUnassigned || isSameClient || matchedViaWhatsAppOverlap) {
        // Unambiguous single match: merge/link to this canonical call record
        if (isUnassigned) {
          matchedCall.clientCallId = trimmedClientCallId
        }
        const prevMatchedOutcome = String(matchedCall.callOutcome || matchedCall.disposition || "").trim().toLowerCase()
        if (
          call_outcome &&
          (call_outcome !== "Connected" ||
            new Set(["", "ringing", "initiated", "dialing", "queued", "pending", "unanswered", "missed"]).has(prevMatchedOutcome))
        ) {
          matchedCall.callOutcome = call_outcome
          matchedCall.disposition = call_outcome
        }
        const incomingMatchedNotes = notes ? notes.trim() : ""
        const prevMatchedNotes = String(matchedCall.notes || "").trim()
        const prevHasAutoNote = prevMatchedNotes.includes("Auto-captured")
        const incomingHasAutoNote = incomingMatchedNotes.includes("Auto-captured")
        if (
          incomingMatchedNotes &&
          prevMatchedNotes !== incomingMatchedNotes &&
          (!prevHasAutoNote || incomingHasAutoNote || incomingMatchedNotes.length > prevMatchedNotes.length)
        ) {
          matchedCall.notes = incomingMatchedNotes
        }
        if (next_followup_at) {
          matchedCall.nextFollowUpAt = next_followup_at
        }
        if (duration_seconds && (!matchedCall.durationSeconds || Number(duration_seconds) > Number(matchedCall.durationSeconds))) {
          matchedCall.durationSeconds = duration_seconds
          matchedCall.duration = duration_seconds
        }
        const computedMatchedEndedAt = ended_at_ms
          ? new Date(ended_at_ms)
          : (duration_seconds > 0 && start_time_ms ? new Date(start_time_ms + Number(duration_seconds) * 1000) : null)
        if (computedMatchedEndedAt && (!matchedCall.endedAt || matchedCall.endedAt < computedMatchedEndedAt)) {
          matchedCall.endedAt = computedMatchedEndedAt
        }
        if (lead && (!matchedCall.leadId || matchedCall.isUnlinked)) {
          matchedCall.leadId = lead._id
          matchedCall.isUnlinked = false
          if (matchedCall.metadata) {
            matchedCall.metadata.isUnlinked = false
            matchedCall.metadata.attribution = "lead"
          }
        }
        if (resolvedWorkspaceId && !matchedCall.workspaceId) {
          matchedCall.workspaceId = resolvedWorkspaceId
        }
        applyMobileRecordingUpdateToDoc(matchedCall, req.body)
        await matchedCall.save()

        let matchedInteractionLead = lead
        if (!matchedInteractionLead && matchedCall.leadId) {
          matchedInteractionLead = await Lead.findOne({ _id: matchedCall.leadId, tenantId: targetTenantId, deletedAt: null }).setOptions({
            skipTenantFilter: true,
          })
        }
        if (matchedInteractionLead) {
          await syncLeadState(matchedInteractionLead, matchedCall)
        }

        return res.status(200).json({
          success: true,
          call_id: matchedCall._id.toString(),
          lead_id: lead ? lead._id.toString() : (matchedCall.leadId ? matchedCall.leadId.toString() : null),
          workspace_id: matchedCall.workspaceId ? matchedCall.workspaceId.toString() : (resolvedWorkspaceId || null),
          auto_lead_created: Boolean(autoLeadCreated),
          message: matchedViaWhatsAppOverlap
            ? "Merged overlapping WhatsApp VoIP call into existing canonical record"
            : "Matched existing call record by candidate signature (idempotent merge)",
          call: matchedCall,
        })
      }
    }

    // 4. Create and Persist Call Record
    const resolvedCallDirection = isOutgoingDirection
      ? "OUTGOING"
      : isMissedOrRejected
        ? (normalizedDirectionInput === "REJECTED" || resolvedCallTypeNum === 5 || resolvedCallTypeNum === 6 ? "REJECTED" : "MISSED")
        : (isIncomingDirection || resolvedCallTypeNum === 1 ? "INCOMING" : "OUTGOING")
    const resolvedCallOutcome = (call_outcome && call_outcome !== "Connected")
      ? call_outcome
      : (isMissedOrRejected ? "Missed" : "Connected")

    const resolvedCallStatus = isMissedOrRejected
      ? (resolvedCallDirection === "REJECTED" ? "rejected" : "missed")
      : "completed"

    const newCall = await Call.create({
      clientCallId: trimmedClientCallId,
      workspaceId: resolvedWorkspaceId || null,
      leadId: lead ? lead._id : null,
      isUnlinked: !lead,
      tenantId: targetTenantId,
      agentId: user.id,
      agentName: user.name || "Agent",
      phoneNumber: effectivePhone,
      callDirection: resolvedCallDirection,
      status: resolvedCallStatus,
      startTimeMs: start_time_ms,
      endedAt: ended_at_ms
        ? new Date(ended_at_ms)
        : (duration_seconds > 0 && start_time_ms ? new Date(start_time_ms + Number(duration_seconds) * 1000) : null),
      durationSeconds: duration_seconds || 0,
      callOutcome: resolvedCallOutcome,
      notes: notes ? notes.trim() : (isUnlinkedCall ? (isMissedOrRejected ? "Unlinked Missed Call" : "Unlinked Call (Website Call attribution unverified)") : ""),
      nextFollowUpAt: next_followup_at || null,
      simId: sim_id ? sim_id.trim() : null,
      source: isWhatsAppVoip ? "whatsapp_voip" : "android_sync",
      recording: buildMobileRecordingInput(req.body, trimmedClientCallId),
      metadata: {
        reportedVia: "android_app",
        reportedAt: Date.now(),
        isUnlinked: !lead,
        attribution: isUnlinkedCall ? "unverified" : "lead",
        sourceApp: source_app || null,
        contactName: contact_name ? String(contact_name).trim() : null,
        workspaceConflict: workspaceConflict || undefined,
      },
    })

    // 5. Update CRM Lead State, Activity Timeline & FollowUp if applicable
    if (lead) {
      await syncLeadState(lead, newCall)
      try {
        const { activity } = require("../services/activityService")
        activity.record({
          tenantId: targetTenantId,
          workspaceId: resolvedWorkspaceId || lead.workspaceId || null,
          leadId: lead._id,
          type: "call.logged",
          actor: {
            id: user.id || user._id,
            name: user.name || "Agent",
            email: user.email || "",
            role: user.role || "agent",
          },
          payload: {
            callId: newCall._id,
            clientCallId: trimmedClientCallId,
            direction: newCall.direction,
            callDirection: resolvedCallDirection,
            status: resolvedCallStatus,
            durationSeconds: newCall.durationSeconds || 0,
            disposition: resolvedCallOutcome,
            source: newCall.source,
            autoLeadCreated,
          },
        }).catch(() => {})
      } catch (_) {}
    }

    return res.status(201).json({
      success: true,
      call_id: newCall._id.toString(),
      lead_id: lead ? lead._id.toString() : null,
      workspace_id: resolvedWorkspaceId || null,
      auto_lead_created: autoLeadCreated,
      message: autoLeadCreated ? "Call recorded and lead auto-created successfully" : "Call recorded and synced successfully",
    })
  } catch (error) {
    // Handle unique constraint collision in race conditions
    if (error.code === 11000) {
      const existing = await Call.findOne({
        tenantId: req.user?.tenantId || "default",
        clientCallId: req.body.client_call_id?.trim(),
      }).setOptions({ skipTenantFilter: true })
      if (existing) {
        return res.status(200).json({
          success: true,
          call_id: existing._id.toString(),
          lead_id: existing.leadId ? existing.leadId.toString() : null,
          auto_lead_created: false,
          message: "Call report already received (idempotent)",
          call: existing,
        })
      }
    }

    console.error("Error in reportMobileCall:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error while reporting call",
    })
  }
}

/**
 * GET /api/mobile/v1/calls
 * Retrieve calls for the authenticated agent
 */
const getMobileCalls = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to view calls.",
      })
    }

    const query = {}
    if (user.role !== "super_admin") {
      if (!user.tenantId) {
        return res.status(401).json({ success: false, error: "Tenant context missing" })
      }
      query.tenantId = user.tenantId
    } else if (req.tenantId) {
      query.tenantId = req.tenantId
    }
    applyWorkspaceScope(query, req)

    const isTenantAdmin = user.role === "account_admin" || user.role === "super_admin"
    if (!isTenantAdmin) {
      query.agentId = user.id
    }

    const rawCalls = await Call.find(query)
      .sort({ startTimeMs: -1 })
      .limit(50)
      .lean()

    const calls = await enrichCallsWithRecordingStatus(rawCalls)

    const formattedCalls = calls.map((c) => {
      const isCloud = c.source === "ai_receptionist" || Boolean(c.metadata?.aiReceptionist)
      const isWhatsApp = c.source === "whatsapp_voip"
      const isRecReady = Boolean(c.isRecordingPlayable)
      return ({
      ...c,
      id: c._id.toString(),
      clientCallId: c.clientCallId || c._id.toString(),
      source: c.source || "manual",
      callOutcome: c.callOutcome || c.disposition || "Connected",
      outcome: c.callOutcome || c.disposition || "Connected",
      hasRecording: isRecReady,
      recordingOrigin: isWhatsApp ? "whatsapp_voip" : (isCloud ? "ai_receptionist" : "sim_call"),
      isCloudRecording: isCloud,
      recordingReady: isRecReady,
      remoteRecordingUrl: isRecReady ? `/api/mobile/v1/calls/${c._id}/recording` : null,
    })})

    return res.status(200).json({
      success: true,
      data: formattedCalls,
    })
  } catch (error) {
    console.error("Error in getMobileCalls:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error retrieving calls",
    })
  }
}

async function resolveTenantWorkspacesForUser(user, account) {
  let workspacesList = []
  let activeWorkspaceId = null

  if (!user || !account || !account.workspaceModeEnabled) {
    return { workspacesList, activeWorkspaceId }
  }

  const WorkspaceMembership = require("../models/WorkspaceMembership")
  const Workspace = require("../models/Workspace")

  const isAccountAdmin = user.role === "account_admin" || user.role === "super_admin"
  if (isAccountAdmin) {
    const allWs = await Workspace.find({
      tenantId: user.tenantId,
      status: "active",
      isSystemManaged: { $ne: true },
    })
      .setOptions({ skipTenantFilter: true })
      .sort({ isDefault: -1, name: 1 })
      .lean()
    workspacesList = allWs.map((ws) => ({
      id: ws._id.toString(),
      name: ws.name,
      slug: ws.slug,
      isDefault: Boolean(ws.isDefault),
      role: "workspace_admin",
    }))
  } else {
    const memberships = await WorkspaceMembership.find({
      tenantId: user.tenantId,
      userId: user.id || user._id,
      status: "active",
    })
      .setOptions({ skipTenantFilter: true })
      .lean()

    if (memberships.length > 0) {
      const wsIds = memberships.map((m) => m.workspaceId)
      const wsDocs = await Workspace.find({
        _id: { $in: wsIds },
        tenantId: user.tenantId,
        status: "active",
        isSystemManaged: { $ne: true },
      })
        .setOptions({ skipTenantFilter: true })
        .sort({ isDefault: -1, name: 1 })
        .lean()

      const roleMap = new Map()
      memberships.forEach((m) => roleMap.set(m.workspaceId.toString(), m.role))

      workspacesList = wsDocs.map((ws) => ({
        id: ws._id.toString(),
        name: ws.name,
        slug: ws.slug,
        isDefault: Boolean(ws.isDefault),
        role: roleMap.get(ws._id.toString()) || "agent",
      }))
    }
  }

  if (workspacesList.length > 0) {
    const defaultWs = workspacesList.find((w) => w.isDefault)
    activeWorkspaceId = defaultWs ? defaultWs.id : workspacesList[0].id
  }

  return { workspacesList, activeWorkspaceId }
}

/**
 * POST /api/mobile/v1/auth/login
 * Mobile agent authentication endpoint delivering accessToken, refreshToken, user & agency metadata.
 */
const mobileLogin = async (req, res) => {
  try {
    const { email, password, deviceId } = req.body
    const headerDeviceId =
      typeof req.headers?.["x-device-id"] === "string" && req.headers["x-device-id"].trim()
        ? req.headers["x-device-id"].trim()
        : null
    const resolvedDeviceId =
      typeof deviceId === "string" && deviceId.trim() ? deviceId.trim() : headerDeviceId

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        error: "Email and password are required",
      })
    }

    const invalidCreds = () =>
      res.status(401).json({
        success: false,
        error: "Invalid email or password",
      })

    const user = await User.findOne({ email: email.toLowerCase().trim() }).select("+password")
    if (!user) {
      return invalidCreds()
    }

    // Verify password BEFORE revealing account suspension, agency status, or device revocation details
    const isMatch = await user.comparePassword(password)
    if (!isMatch) {
      return invalidCreds()
    }

    if (user.status === "suspended" || user.isActive === false) {
      return res.status(403).json({
        success: false,
        error:
          user.status === "suspended"
            ? "Account has been suspended. Please contact support."
            : "Account has been deactivated. Please contact your administrator.",
      })
    }

    // Check tenant account status
    let account = null
    if (user.tenantId) {
      account = await Account.findOne({ accountId: user.tenantId }).lean()
      if (account && account.status === "suspended") {
        return res.status(403).json({
          success: false,
          error: `Your Agency (${account.companyName}) is currently suspended. Please contact your administrator.`,
        })
      }
    }

    // Check device revocation status if deviceId provided (body or X-Device-Id header)
    if (resolvedDeviceId) {
      const devOr = [{ deviceId: resolvedDeviceId }, { deviceUuid: resolvedDeviceId }]
      if (mongoose.Types.ObjectId.isValid(resolvedDeviceId)) {
        devOr.push({ _id: resolvedDeviceId })
      }
      const dev = await Device.findOne({ $or: devOr, tenantId: user.tenantId })
        .setOptions({ skipTenantFilter: true })
        .lean()
      if (dev && String(dev.status || "").toUpperCase() === "REVOKED") {
        return res.status(200).json({
          success: true,
          data: {
            accessToken: "",
            refreshToken: "",
            expiresInSec: 0,
            user: {
              id: user._id.toString(),
              name: user.name,
              email: user.email,
              role: user.role,
              status: user.status,
            },
            agency: {
              id: account?._id.toString() || user.tenantId || "default",
              name: account?.companyName || account?.displayName || "Leads365 Agency",
              accountId: user.tenantId,
            },
            minVersionCode: 1,
            isUpdateRequired: false,
            isRevoked: true,
          },
          message: "Device session has been revoked by agency administrator.",
        })
      }
    }

    if (user.tenantId && user.role !== "super_admin") {
      const { account: entAccount, entitlements } = await getAccountEntitlementsByTenantId(user.tenantId)
      if (entAccount && entitlements) {
        if (entitlements.isTrialExpired) {
          return res.status(402).json({
            success: false,
            code: "TRIAL_EXPIRED",
            error: "Your 15-day free trial has expired. Please upgrade or contact your administrator to activate your account.",
            message: "Your 15-day free trial has expired. Please upgrade or contact your administrator to activate your account.",
          })
        }
        if (!entitlements.features?.callRecording) {
          return res.status(403).json({
            success: false,
            code: "FEATURE_LOCKED_PLAN",
            feature: "callRecording",
            planSlug: entitlements.planSlug || null,
            planType: entitlements.planType || "active",
            error: CALL_RECORDING_LOCKED_MESSAGE,
            message: CALL_RECORDING_LOCKED_MESSAGE,
          })
        }
      }
    }

    const secret = getJwtSecret()
    const currentTokenVersion = user.tokenVersion || 1
    const accessToken = jwt.sign(
      {
        id: user._id.toString(),
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        tokenVersion: currentTokenVersion,
        type: "access",
        ...(resolvedDeviceId ? { deviceId: resolvedDeviceId } : {}),
      },
      secret,
      { expiresIn: "24h" }
    )

    const refreshToken = jwt.sign(
      {
        id: user._id.toString(),
        email: user.email,
        tenantId: user.tenantId,
        tokenVersion: currentTokenVersion,
        type: "refresh",
        ...(resolvedDeviceId ? { deviceId: resolvedDeviceId } : {}),
      },
      secret,
      { expiresIn: "30d" }
    )

    const { workspacesList, activeWorkspaceId } = await resolveTenantWorkspacesForUser(user, account)

    return res.status(200).json({
      success: true,
      data: {
        accessToken,
        refreshToken,
        expiresInSec: 86400,
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          status: user.status,
        },
        agency: {
          id: account?._id.toString() || user.tenantId || "default",
          name: account?.companyName || account?.displayName || "Leads365 Agency",
          accountId: user.tenantId,
        },
        workspaces: workspacesList,
        activeWorkspaceId: activeWorkspaceId,
        minVersionCode: 1,
        isUpdateRequired: false,
        isRevoked: false,
      },
      message: "Login successful",
    })
  } catch (error) {
    console.error("Error in mobileLogin:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error during mobile login",
    })
  }
}

/**
 * POST /api/mobile/v1/auth/refresh
 * Token refresh endpoint generating new accessToken and refreshToken pair.
 */
const mobileRefreshToken = async (req, res) => {
  try {
    const { refreshToken } = req.body
    if (!refreshToken || typeof refreshToken !== "string") {
      return res.status(400).json({
        success: false,
        error: "refreshToken is required",
      })
    }

    const secret = getJwtSecret()
    let decoded
    try {
      decoded = jwt.verify(refreshToken.trim(), secret)
    } catch (jwtErr) {
      return res.status(401).json({
        success: false,
        error: "Invalid or expired refresh token",
      })
    }

    if (!decoded || !decoded.id) {
      return res.status(401).json({
        success: false,
        error: "Malformed refresh token",
      })
    }

    if (decoded.type !== "refresh") {
      return res.status(401).json({
        success: false,
        code: "INVALID_TOKEN_TYPE",
        error: "Invalid token type. Expected refresh token.",
      })
    }

    const user = await User.findById(decoded.id)
    if (!user || user.status === "suspended" || user.isActive === false) {
      return res.status(401).json({
        success: false,
        error: "User session revoked or suspended",
      })
    }

    const userTokenVersion = user.tokenVersion || 1
    if (
      (decoded.tokenVersion !== undefined && decoded.tokenVersion !== userTokenVersion) ||
      (decoded.tokenVersion === undefined && userTokenVersion > 1)
    ) {
      return res.status(401).json({
        success: false,
        error: "Refresh token invalidated. Please log in again.",
      })
    }

    const headerRefreshDeviceId =
      typeof req.headers?.["x-device-id"] === "string" && req.headers["x-device-id"].trim()
        ? req.headers["x-device-id"].trim()
        : null
    const refreshDeviceLookupId = decoded.deviceId
      ? String(decoded.deviceId).trim()
      : headerRefreshDeviceId

    if (refreshDeviceLookupId) {
      const devOr = [{ deviceId: refreshDeviceLookupId }, { deviceUuid: refreshDeviceLookupId }]
      if (mongoose.Types.ObjectId.isValid(refreshDeviceLookupId)) {
        devOr.push({ _id: refreshDeviceLookupId })
      }
      const device = await Device.findOne({ $or: devOr, tenantId: user.tenantId })
        .setOptions({ skipTenantFilter: true })
        .lean()
      const isObjectIdTokenOnly =
        Boolean(decoded.deviceId) &&
        mongoose.Types.ObjectId.isValid(String(decoded.deviceId)) &&
        !device
      if (isObjectIdTokenOnly || (device && String(device.status || "").toUpperCase() === "REVOKED")) {
        return res.status(403).json({
          success: false,
          code: "DEVICE_REVOKED",
          error: "Device session revoked by administrator.",
        })
      }
    }

    if (user.tenantId) {
      const account = await Account.findOne({ accountId: user.tenantId }).lean()
      if (account && account.status === "suspended") {
        return res.status(403).json({
          success: false,
          error: "Agency account is suspended",
        })
      }

      if (account && user.role !== "super_admin") {
        const { entitlements } = await getAccountEntitlementsByTenantId(user.tenantId)
        if (entitlements?.isTrialExpired) {
          return res.status(402).json({
            success: false,
            code: "TRIAL_EXPIRED",
            error: "Your 15-day free trial has expired. Please upgrade or contact your administrator to activate your account.",
            message: "Your 15-day free trial has expired. Please upgrade or contact your administrator to activate your account.",
          })
        }
        if (entitlements && !entitlements.features?.callRecording) {
          return res.status(403).json({
            success: false,
            code: "FEATURE_LOCKED_PLAN",
            feature: "callRecording",
            planSlug: entitlements.planSlug || null,
            planType: entitlements.planType || "active",
            error: CALL_RECORDING_LOCKED_MESSAGE,
            message: CALL_RECORDING_LOCKED_MESSAGE,
          })
        }
      }
    }

    const persistedRefreshDeviceId = decoded.deviceId
      ? String(decoded.deviceId).trim()
      : headerRefreshDeviceId

    const newAccessToken = jwt.sign(
      {
        id: user._id.toString(),
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        type: "access",
        ...(user.tokenVersion !== undefined ? { tokenVersion: user.tokenVersion } : {}),
        ...(persistedRefreshDeviceId ? { deviceId: persistedRefreshDeviceId } : {}),
      },
      secret,
      { expiresIn: "24h" }
    )

    const newRefreshToken = jwt.sign(
      {
        id: user._id.toString(),
        email: user.email,
        tenantId: user.tenantId,
        type: "refresh",
        ...(user.tokenVersion !== undefined ? { tokenVersion: user.tokenVersion } : {}),
        ...(persistedRefreshDeviceId ? { deviceId: persistedRefreshDeviceId } : {}),
      },
      secret,
      { expiresIn: "30d" }
    )

    const refreshAccount = user.tenantId
      ? await Account.findOne({ accountId: user.tenantId }).lean()
      : null
    const { workspacesList, activeWorkspaceId } = await resolveTenantWorkspacesForUser(user, refreshAccount)

    return res.status(200).json({
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      expiresInSec: 86400,
      activeWorkspaceId,
      active_workspace_id: activeWorkspaceId,
      workspaces: workspacesList,
    })
  } catch (error) {
    console.error("Error in mobileRefreshToken:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error refreshing token",
    })
  }
}

/**
 * POST /api/mobile/v1/devices/register
 * Mobile device registration endpoint.
 */
const mobileRegisterDevice = async (req, res) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to register device",
      })
    }

    const {
      deviceId,
      deviceModel,
      manufacturer,
      osVersion,
      sdkInt,
      appVersionCode,
      appVersionName,
      fcmToken,
    } = req.body

    let device
    if (deviceId && typeof deviceId === "string" && deviceId.trim()) {
      device = await Device.findOne({
        deviceId: deviceId.trim(),
        userId: user.id,
        ...(user.tenantId && user.role !== "super_admin" ? { tenantId: user.tenantId } : {}),
      })
    }

    if (device) {
      if (String(device.status || "").toUpperCase() === "REVOKED") {
        return res.status(403).json({
          success: false,
          code: "DEVICE_REVOKED",
          error: "This device has been revoked by your agency administrator.",
        })
      }
      if (deviceModel !== undefined) device.deviceModel = String(deviceModel).trim()
      if (manufacturer !== undefined) device.manufacturer = String(manufacturer).trim()
      if (osVersion !== undefined) device.osVersion = String(osVersion).trim()
      if (typeof sdkInt === "number") device.sdkInt = sdkInt
      if (typeof appVersionCode === "number") device.appVersionCode = appVersionCode
      if (appVersionName !== undefined) device.appVersionName = String(appVersionName).trim()
      if (fcmToken !== undefined) device.fcmToken = fcmToken ? String(fcmToken).trim() : null
      device.lastSeenAt = new Date()
      device.status = "ACTIVE"
      await device.save()
    } else {
      const targetDeviceId =
        deviceId && typeof deviceId === "string" && deviceId.trim()
          ? deviceId.trim()
          : `dev_${crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex")}`

      device = await Device.create({
        deviceId: targetDeviceId,
        userId: user.id,
        tenantId: user.tenantId || "default-tenant",
        deviceModel: deviceModel ? String(deviceModel).trim() : "",
        manufacturer: manufacturer ? String(manufacturer).trim() : "",
        osVersion: osVersion ? String(osVersion).trim() : "",
        sdkInt: typeof sdkInt === "number" ? sdkInt : 0,
        appVersionCode: typeof appVersionCode === "number" ? appVersionCode : 0,
        appVersionName: appVersionName ? String(appVersionName).trim() : "",
        fcmToken: fcmToken ? String(fcmToken).trim() : null,
        status: "ACTIVE",
        registeredAt: new Date(),
        lastSeenAt: new Date(),
      })
    }

    return res.status(200).json({
      success: true,
      data: {
        deviceId: device.deviceId,
        status: device.status,
        registeredAt: device.registeredAt ? device.registeredAt.getTime() : Date.now(),
        fcmToken: device.fcmToken,
      },
      message: "Device registered successfully",
    })
  } catch (error) {
    console.error("Error in mobileRegisterDevice:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error registering device",
    })
  }
}

/**
 * POST /api/mobile/v1/push-token
 * Phase 10: Authenticated FCM device token registration and refresh.
 */
const updateMobilePushToken = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to update push token",
      })
    }

    const token = req.body.token || req.body.fcmToken
    const deviceId = req.body.deviceId

    if (!token || typeof token !== "string" || !token.trim()) {
      return res.status(400).json({
        success: false,
        error: "Push token is required",
      })
    }

    const trimmedToken = token.trim()

    // 1. If deviceId is provided, query by deviceId and enforce agent/tenant ownership
    let device = null
    if (deviceId && typeof deviceId === "string" && deviceId.trim()) {
      const existingAny = await Device.findOne({ deviceId: deviceId.trim() })
      if (existingAny) {
        if (
          existingAny.userId.toString() !== user.id.toString() ||
          (user.tenantId && user.role !== "super_admin" && existingAny.tenantId !== user.tenantId)
        ) {
          return res.status(403).json({
            success: false,
            error: "Device belongs to another agent or agency account",
          })
        }
        device = existingAny
      }
    }

    // 2. Fallback to the latest active device for this agent
    if (!device) {
      const query = { userId: user.id, status: "ACTIVE" }
      if (user.role !== "super_admin" && user.tenantId) {
        query.tenantId = user.tenantId
      }
      device = await Device.findOne(query).sort({ updatedAt: -1 })
    }

    // 3. Upsert if no device record exists yet
    if (!device) {
      const generatedDeviceId =
        deviceId && typeof deviceId === "string" && deviceId.trim()
          ? deviceId.trim()
          : `dev_${crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex")}`

      device = await Device.create({
        deviceId: generatedDeviceId,
        userId: user.id,
        tenantId: user.tenantId || "default-tenant",
        fcmToken: trimmedToken,
        status: "ACTIVE",
        registeredAt: new Date(),
        lastSeenAt: new Date(),
      })
    } else {
      device.fcmToken = trimmedToken
      device.lastSeenAt = new Date()
      await device.save()
    }

    return res.status(200).json({
      success: true,
      data: {
        deviceId: device.deviceId,
        fcmToken: device.fcmToken,
        lastSeenAt: device.lastSeenAt.getTime(),
      },
      message: "Push token registered successfully",
    })
  } catch (error) {
    console.error("Error in updateMobilePushToken:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error updating push token",
    })
  }
}

/**
 * POST /api/mobile/v1/auth/logout
 * Mobile agent logout endpoint. Cleans up push token to avoid token leaks across agents.
 */
const mobileLogout = async (req, res) => {
  try {
    const user = req.user
    const { deviceId } = req.body || {}

    if (user && deviceId && typeof deviceId === "string") {
      await Device.updateOne(
        { deviceId: deviceId.trim(), userId: user.id },
        { $set: { fcmToken: null, lastSeenAt: new Date() } }
      )
    }

    return res.status(200).json({
      success: true,
      message: "Logged out successfully",
    })
  } catch (error) {
    console.error("Error in mobileLogout:", error.message)
    return res.status(200).json({
      success: true,
      message: "Logged out successfully",
    })
  }
}

/**
 * POST /api/mobile/v1/devices/:deviceId/revoke
 * Agency admin device revocation endpoint.
 */
const mobileRevokeDevice = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({ success: false, error: "Authentication required" })
    }

    const { deviceId } = req.params
    if (!deviceId || !String(deviceId).trim()) {
      return res.status(400).json({ success: false, error: "deviceId is required" })
    }

    const trimmedDeviceId = String(deviceId).trim()
    const lookupQuery = {
      $or: [
        { deviceId: trimmedDeviceId },
        { deviceUuid: trimmedDeviceId },
        ...(mongoose.Types.ObjectId.isValid(trimmedDeviceId) ? [{ _id: trimmedDeviceId }] : []),
      ],
    }
    if (user.role !== "super_admin") {
      lookupQuery.tenantId = user.tenantId
    }

    const device = await Device.findOne(lookupQuery).setOptions({ skipTenantFilter: true })
    if (!device) {
      return res.status(404).json({ success: false, error: "Device not found" })
    }

    const isPrivileged = user.role === "account_admin" || user.role === "super_admin"
    const currentUserId = String(user.id || user._id || "")
    const isOwnDevice = device.userId && currentUserId && String(device.userId) === currentUserId
    if (!isPrivileged && !isOwnDevice) {
      return res.status(403).json({
        success: false,
        error: "Forbidden: Only administrators or the device owner can revoke this device.",
      })
    }

    device.status = "REVOKED"
    device.lastSeenAt = new Date()
    await device.save()

    return res.status(200).json({
      success: true,
      data: {
        deviceId: device.deviceId || device.deviceUuid || device._id.toString(),
        status: device.status,
      },
      message: "Device revoked successfully",
    })
  } catch (error) {
    console.error("Error in mobileRevokeDevice:", error.message)
    return res.status(500).json({ success: false, error: "Internal server error revoking device" })
  }
}

/**
 * PUT /api/calls/:callId/recording & /api/mobile/v1/calls/:callId/recording
 * Phase 8: Streaming call recording upload with checksum verification and lead/agent eligibility checks.
 */
const uploadMobileRecording = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to upload recordings.",
      })
    }
    if (!(await ensureMobileCallRecordingEnabled(req, res))) return

    const callId = req.params.callId || req.params.id
    if (!callId || !callId.trim()) {
      return res.status(400).json({
        success: false,
        error: "callId parameter is required",
      })
    }

    // 1. Locate Call Record by clientCallId or _id (strictly scoped by tenant & workspace)
    const trimmedCallId = callId.trim()
    const isObjectId = mongoose.Types.ObjectId.isValid(trimmedCallId)
    const callQuery = {
      $or: [
        { clientCallId: trimmedCallId },
        ...(isObjectId ? [{ _id: trimmedCallId }] : [])
      ]
    }
    if (user.role !== "super_admin") {
      callQuery.tenantId = user.tenantId
    }
    applyWorkspaceScope(callQuery, req)
    let call = await Call.findOne(callQuery)

    // Fallback reconciliation: If not found by ID, attempt candidate matching from headers
    if (!call && user?.tenantId) {
      const explicitPhone = req.headers["x-phone-number"] || null
      const clientFileName = req.headers["x-file-name"] || req.headers["x-filename"] || ""
      const phoneCandidate = explicitPhone || (clientFileName.match(/\d{10,12}/)?.[0] || null)

      if (phoneCandidate) {
        const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
        const normPhone = normalizePhoneE164(phoneCandidate, "+91") || phoneCandidate
        const candidateCalls = await Call.find(applyWorkspaceScope({
          tenantId: user.tenantId,
          agentId: user.id || user._id,
          $or: [
            { phoneNormalized: normPhone },
            { phoneNumber: phoneCandidate },
            { number: phoneCandidate },
          ],
        }, req)).sort({ startTimeMs: -1 }).limit(2)

        if (candidateCalls.length === 1) {
          call = candidateCalls[0]
          if (!call.clientCallId) {
            call.clientCallId = trimmedCallId
            await call.save()
          }
        }
      }
    }

    if (!call) {
      return res.status(404).json({
        success: false,
        error: "Call record not found",
      })
    }

    // 2. Tenant Boundary & Agent Assignment Verification
    if (user.role !== "super_admin" && call.tenantId !== user.tenantId) {
      return res.status(403).json({
        success: false,
        error: "Access denied: Cross-tenant recording upload is prohibited.",
      })
    }

    const isTenantAdmin = user.role === "account_admin" || user.role === "super_admin"
    const currentUserId = (user._id || user.id || "").toString()
    const isCallAgent = call.agentId && currentUserId && (call.agentId.toString() === currentUserId)
    if (!isTenantAdmin && !isCallAgent) {
      return res.status(403).json({
        success: false,
        error: "Access denied: Recording upload is restricted to the assigned agent or admin.",
      })
    }

    // 3. Lead Verification & DNR Gate
    if (call.leadId) {
      const lead = await Lead.findById(call.leadId)
      if (!lead) {
        return res.status(404).json({
          success: false,
          error: "Associated lead not found",
        })
      }

      const isDnr = Boolean(lead.metadata?.isDoNotRecord || lead.isDoNotRecord)
      if (isDnr) {
        return res.status(403).json({
          success: false,
          error: "Recording upload prohibited: Lead is designated Do-Not-Record (DNR).",
        })
      }
    } else {
      // Unlinked incoming call: check phone against tenant DNR list
      const dnrMatch = await Lead.findOne({
        tenantId: call.tenantId,
        $or: [{ phone: call.phoneNumber }, { "metadata.normalizedPhone": call.phoneNumber }],
        "metadata.isDoNotRecord": true,
      }).lean()
      if (dnrMatch) {
        return res.status(403).json({
          success: false,
          error: "Recording upload prohibited: Phone number is designated Do-Not-Record (DNR).",
        })
      }
    }

    // 4. Validate Content-Type (MIME)
    const rawContentType = req.headers["content-type"] || ""
    const mimeType = rawContentType.split(";")[0].trim().toLowerCase()
    const validMimeTypes = [
      "audio/m4a",
      "audio/mp4",
      "audio/aac",
      "audio/mpeg",
      "audio/mp3",
      "audio/amr",
      "audio/3gpp",
      "audio/wav",
      "audio/ogg",
      "audio/x-m4a",
      "application/octet-stream"
    ]
    const markPreStreamUploadFailure = async (reason) => {
      if (
        !["stored", "ready", "skipped_dnr", "expired", "purged"].includes(call.recording?.status) &&
        (call.recording?.status === "uploading" || req.headers["x-upload-task-id"])
      ) {
        await Call.updateOne(
          { _id: call._id, "recording.status": { $nin: ["stored", "ready", "skipped_dnr", "expired", "purged"] } },
          {
            $set: {
              hasRecording: false,
              "recording.status": "failed",
              "recording.uploadState": "failed",
              "recording.failureReason": reason,
              "recording.isPermanentFailure": true,
              "recording.uploadUpdatedAt": new Date(),
            },
          },
        )
          .setOptions({ skipTenantFilter: true })
          .catch(() => {})
      }
    }

    if (!validMimeTypes.includes(mimeType)) {
      await markPreStreamUploadFailure(`Unsupported Media Type: ${mimeType}`)
      return res.status(415).json({
        success: false,
        error: `Unsupported Media Type: ${mimeType}. Permitted audio formats: m4a, mp3, aac, amr, wav, 3gpp.`,
      })
    }

    // 5. Check Content-Length against configured limit (default 200MB)
    const maxMb = Math.max(1, parseInt(process.env.MAX_RECORDING_UPLOAD_MB, 10) || 200)
    const MAX_FILE_SIZE = maxMb * 1024 * 1024
    const contentLength = parseInt(req.headers["content-length"], 10)
    if (contentLength && contentLength > MAX_FILE_SIZE) {
      await markPreStreamUploadFailure(`File size exceeded ${maxMb}MB limit (${contentLength} bytes)`)
      return res.status(413).json({
        success: false,
        error: `File size exceeds the ${maxMb}MB maximum permitted limit (Content-Length: ${contentLength} bytes).`,
      })
    }

    // 6. Idempotency Check: if call already has confirmed recording with matching SHA-256 (checks original, MP3 & metadata hashes)
    const clientProvidedSha = (
      req.headers["x-content-sha256"] ||
      req.headers["x-audio-sha256"] ||
      req.headers["x-sha256"] ||
      ""
    ).trim().toLowerCase()
    const allowOverwrite = String(req.headers["x-allow-overwrite"] || "").trim().toLowerCase() === "true"
    const knownRecordingShas = [
      call.recording?.sha256,
      call.recording?.mp3Sha256,
      call.metadata?.recordingSha256,
    ]
      .filter(Boolean)
      .map((s) => String(s).trim().toLowerCase())

    if (!allowOverwrite && call.hasRecording && clientProvidedSha && knownRecordingShas.includes(clientProvidedSha)) {
      const canonicalRecordingUrl = call.metadata?.recordingUrl || `/api/calls/${call._id}/recording`
      return res.status(200).json({
        success: true,
        message: "Recording already uploaded (idempotent)",
        callId: call.clientCallId || call._id.toString(),
        recordingUrl: canonicalRecordingUrl,
        remoteRecordingUrl: canonicalRecordingUrl,
        checksum: call.recording?.sha256 || call.metadata?.recordingSha256 || clientProvidedSha,
        alreadyUploaded: true,
        data: {
          recordingUrl: canonicalRecordingUrl,
          remoteRecordingUrl: canonicalRecordingUrl,
          sha256: call.recording?.sha256 || call.metadata?.recordingSha256 || clientProvidedSha,
          status: call.recording?.status || "stored",
          isDuplicate: true,
        },
      })
    }

    // 7. Persistent Streaming Storage to MongoDB GridFS with SHA-256 verification
    const recordingStorage = require("../services/recordingStorage")
    const extMap = {
      "audio/m4a": "m4a",
      "audio/x-m4a": "m4a",
      "audio/mp4": "m4a",
      "audio/aac": "aac",
      "audio/mpeg": "mp3",
      "audio/mp3": "mp3",
      "audio/amr": "amr",
      "audio/3gpp": "3gp",
      "audio/wav": "wav",
      "audio/ogg": "ogg",
      "application/octet-stream": "m4a"
    }
    const ext = extMap[mimeType] || "m4a"
    const rawHeaderFilename = String(req.headers["x-file-name"] || req.headers["x-filename"] || "").trim()
    const safeBaseHeaderName = rawHeaderFilename ? path.basename(rawHeaderFilename).replace(/[^a-zA-Z0-9._-]/g, "_") : ""
    const safeFilename = safeBaseHeaderName || `${call.clientCallId || call._id}_${Date.now()}.${ext}`

    const result = await recordingStorage.streamUpload({
      callId: call._id.toString(),
      tenantId: call.tenantId,
      workspaceId: call.workspaceId || null,
      user,
      readStream: req,
      mimeType,
      filename: safeFilename,
      contentLength,
      expectedSha256: clientProvidedSha,
      retentionDays: 30,
      allowOverwrite,
      allowUnmatchedReview: Boolean(!call.leadId || call.isUnlinked),
      uploadTaskId: req.headers["x-upload-task-id"] || null,
    })

    try {
      const refreshedCall = await Call.findById(call._id).setOptions({ skipTenantFilter: true })
      if (refreshedCall && refreshedCall.leadId) {
        const leadInteractionService = require("../services/leadInteractionService")
        await leadInteractionService.recordSuccessfulCallInteraction({
          tenantId: refreshedCall.tenantId || call.tenantId,
          call: refreshedCall,
        })
      }
    } catch (_) {}

    const resolvedRecordingUrl = result.recordingUrl || `/api/calls/${call._id}/recording`
    const resolvedRemoteUrl = result.remoteRecordingUrl || resolvedRecordingUrl

    return res.status(result.isDuplicate ? 200 : 201).json({
      success: true,
      message: result.message || "Recording uploaded successfully",
      callId: call.clientCallId || call._id.toString(),
      recordingUrl: resolvedRecordingUrl,
      remoteRecordingUrl: resolvedRemoteUrl,
      checksum: result.sha256,
      sizeBytes: result.sizeBytes,
      status: result.status,
      alreadyUploaded: Boolean(result.isDuplicate),
      data: {
        ...result,
        recordingUrl: resolvedRecordingUrl,
        remoteRecordingUrl: resolvedRemoteUrl,
      },
    })
  } catch (error) {
    const maxMb = Math.max(1, parseInt(process.env.MAX_RECORDING_UPLOAD_MB, 10) || 200)
    if (error.message === "FILE_TOO_LARGE" || error.statusCode === 413) {
      return res.status(413).json({
        success: false,
        error: error.message || `File size exceeded the ${maxMb}MB maximum permitted limit during streaming.`,
      })
    }
    console.error("Error in uploadMobileRecording:", error.message)
    return res.status(error.statusCode || 500).json({
      success: false,
      error: (error.statusCode && error.statusCode < 500) ? error.message : "Internal server error during recording upload: " + error.message,
      code: error.code || undefined,
    })
  }
}

/**
 * GET /api/mobile/v1/policy
 * Retrieve agency privacy policy, consent requirements, and DNR configuration.
 */
const getMobilePolicy = async (req, res) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to retrieve agency policy.",
      })
    }

    let agencyName = "Leads365 Agency"
    let recordingSyncPaused = false
    let requireConsentReminder = true
    let consentNoticeText =
      "In compliance with telecom regulations and agency policy, calls with assigned leads may be recorded for quality and training purposes. Calls with non-lead contacts and Do-Not-Record (DNR) designated leads are never recorded or uploaded."
    let allowRecordingPause = true
    let enforceStrictDnr = true
    let autoLeadCaptureEnabled = true
    let autoLeadCaptureOutgoingEnabled = true
    let autoLeadMinDurationSeconds = 10
    let activeWorkspaceId = null
    let workspacesList = []

    if (user.tenantId) {
      const account = await Account.findOne({ accountId: user.tenantId }).lean()
      if (account) {
        const wsResolved = await resolveTenantWorkspacesForUser(
          { ...user, _id: user._id || user.id },
          account,
        )
        activeWorkspaceId = wsResolved.activeWorkspaceId
        workspacesList = wsResolved.workspacesList
        agencyName = account.displayName || account.companyName || agencyName
        if (account.metadata?.recordingSyncPaused !== undefined) {
          recordingSyncPaused = Boolean(account.metadata.recordingSyncPaused)
        }
        if (account.metadata?.requireConsentReminder !== undefined) {
          requireConsentReminder = Boolean(account.metadata.requireConsentReminder)
        }
        if (account.metadata?.consentNoticeText) {
          consentNoticeText = account.metadata.consentNoticeText
        }
        if (account.metadata?.autoLeadCaptureEnabled !== undefined) {
          autoLeadCaptureEnabled = Boolean(account.metadata.autoLeadCaptureEnabled)
        }
        if (account.metadata?.autoLeadCaptureOutgoingEnabled !== undefined) {
          autoLeadCaptureOutgoingEnabled = Boolean(account.metadata.autoLeadCaptureOutgoingEnabled)
        } else {
          autoLeadCaptureOutgoingEnabled = autoLeadCaptureEnabled
        }
        if (account.metadata?.autoLeadMinDurationSeconds !== undefined) {
          const val = Number(account.metadata.autoLeadMinDurationSeconds)
          if ([0, 5, 10, 15, 30].includes(val)) {
            autoLeadMinDurationSeconds = val
          }
        }
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        agency_id: user.tenantId || "default_agency",
        agency_name: agencyName,
        active_workspace_id: activeWorkspaceId,
        workspaces: workspacesList,
        require_consent_reminder: requireConsentReminder,
        consent_notice_text: consentNoticeText,
        allow_recording_pause: allowRecordingPause,
        recording_sync_paused: recordingSyncPaused,
        enforce_strict_dnr: enforceStrictDnr,
        auto_lead_capture_enabled: autoLeadCaptureEnabled,
        auto_lead_capture_outgoing_enabled: autoLeadCaptureOutgoingEnabled,
        auto_lead_min_duration_seconds: autoLeadMinDurationSeconds,
        server_time: Date.now(),
      },
    })
  } catch (error) {
    console.error("Error in getMobilePolicy:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error retrieving agency policy: " + error.message,
    })
  }
}

/**
 * POST /api/mobile/v1/policy/pause
 * Toggle recording sync pause state for the authenticated agency/user.
 */
const setMobileRecordingSyncPause = async (req, res) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({
        success: false,
        error: "Authentication required.",
      })
    }

    const { paused } = req.body
    if (typeof paused !== "boolean") {
      return res.status(400).json({
        success: false,
        error: "Missing or invalid 'paused' boolean parameter.",
      })
    }

    if (user.tenantId) {
      const account = await Account.findOne({ accountId: user.tenantId })
      if (account) {
        if (!account.metadata) account.metadata = {}
        account.metadata.recordingSyncPaused = paused
        account.markModified("metadata")
        await account.save()
      }
    }

    return res.status(200).json({
      success: true,
      message: paused ? "Recording synchronization paused." : "Recording synchronization resumed.",
      recording_sync_paused: paused,
    })
  } catch (error) {
    console.error("Error in setMobileRecordingSyncPause:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error setting pause state: " + error.message,
    })
  }
}

/**
 * POST /api/mobile/v1/policy/auto-lead
 * Configure automatic lead creation toggle and minimum duration threshold for the tenant.
 * Stored in Account.metadata: autoLeadCaptureEnabled (Boolean, default false), autoLeadMinDurationSeconds (Number, default 10).
 */
const setMobileAutoLeadPolicy = async (req, res) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({
        success: false,
        error: "Authentication required.",
      })
    }

    const tenantId = user.tenantId
    if (!tenantId) {
      return res.status(400).json({
        success: false,
        error: "Tenant context is required to configure auto-lead policy.",
      })
    }

    const { enabled, outgoing_enabled, min_duration_seconds } = req.body

    if (enabled !== undefined && typeof enabled !== "boolean") {
      return res.status(400).json({
        success: false,
        error: "Invalid 'enabled' parameter: must be a boolean.",
      })
    }

    if (outgoing_enabled !== undefined && typeof outgoing_enabled !== "boolean") {
      return res.status(400).json({
        success: false,
        error: "Invalid 'outgoing_enabled' parameter: must be a boolean.",
      })
    }

    const validDurations = [0, 5, 10, 15, 30]
    if (min_duration_seconds !== undefined) {
      const dur = Number(min_duration_seconds)
      if (!validDurations.includes(dur)) {
        return res.status(400).json({
          success: false,
          error: "Invalid 'min_duration_seconds' parameter: must be one of [0, 5, 10, 15, 30].",
        })
      }
    }

    let account = await Account.findOne({ accountId: tenantId })
    if (!account && mongoose.Types.ObjectId.isValid(tenantId)) {
      account = await Account.findById(tenantId)
    }

    if (!account) {
      return res.status(404).json({
        success: false,
        error: `Tenant account '${tenantId}' not found.`,
      })
    }

    if (!account.metadata) account.metadata = {}

    if (enabled !== undefined) {
      account.metadata.autoLeadCaptureEnabled = Boolean(enabled)
    }
    if (outgoing_enabled !== undefined) {
      account.metadata.autoLeadCaptureOutgoingEnabled = Boolean(outgoing_enabled)
    }
    if (min_duration_seconds !== undefined) {
      account.metadata.autoLeadMinDurationSeconds = Number(min_duration_seconds)
    }

    account.markModified("metadata")
    await account.save()

    const resolvedAutoEnabled =
      account.metadata.autoLeadCaptureEnabled !== undefined
        ? Boolean(account.metadata.autoLeadCaptureEnabled)
        : true
    const resolvedOutgoingEnabled =
      account.metadata.autoLeadCaptureOutgoingEnabled !== undefined
        ? Boolean(account.metadata.autoLeadCaptureOutgoingEnabled)
        : resolvedAutoEnabled

    return res.status(200).json({
      success: true,
      message: "Auto-lead capture policy updated successfully.",
      data: {
        auto_lead_capture_enabled: resolvedAutoEnabled,
        auto_lead_capture_outgoing_enabled: resolvedOutgoingEnabled,
        auto_lead_min_duration_seconds: account.metadata.autoLeadMinDurationSeconds ?? 10,
      },
    })
  } catch (error) {
    console.error("Error in setMobileAutoLeadPolicy:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error configuring auto-lead policy: " + error.message,
    })
  }
}

/**
 * Streams an audio file with HTTP 206 Partial Content (Range) support for seeking
 */
const streamAudioFile = (req, res, filePath, mimeType) => {
  const stat = fs.statSync(filePath)
  const fileSize = stat.size
  const range = req.headers.range

  const ext = path.extname(filePath).toLowerCase()
  const mime = mimeType || (ext === ".m4a" ? "audio/m4a" : ext === ".mp3" ? "audio/mpeg" : ext === ".wav" ? "audio/wav" : "audio/m4a")

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-")
    const start = parseInt(parts[0], 10)
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1
    if (isNaN(start) || start >= fileSize || (parts[1] && end >= fileSize) || start > end) {
      res.status(416).set("Content-Range", `bytes */${fileSize}`)
      return res.end()
    }
    const chunkSize = end - start + 1
    const fileStream = fs.createReadStream(filePath, { start, end })

    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": mime,
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": "private, no-cache, no-store, must-revalidate",
    })
    fileStream.pipe(res)
  } else {
    res.writeHead(200, {
      "Content-Length": fileSize,
      "Content-Type": mime,
      "Accept-Ranges": "bytes",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": "private, no-cache, no-store, must-revalidate",
    })
    fs.createReadStream(filePath).pipe(res)
  }
}

/**
 * GET /api/calls/:callId/recording & GET /api/mobile/v1/calls/:callId/recording
 * Secure playback of a call recording with tenant and agent ownership checks.
 */
const streamCallRecording = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to stream recordings.",
      })
    }

    const callId = req.params.callId || req.params.id
    if (!callId || !callId.trim()) {
      return res.status(400).json({
        success: false,
        error: "callId parameter is required",
      })
    }

    const recordingStorage = require("../services/recordingStorage")
    const trimmedCallId = callId.trim()
    const isObjectId = mongoose.Types.ObjectId.isValid(trimmedCallId)
    const callQuery = {
      $or: [
        { clientCallId: trimmedCallId },
        ...(isObjectId ? [{ _id: trimmedCallId }] : [])
      ]
    }
    if (user.role !== "super_admin") {
      callQuery.tenantId = user.tenantId
    }
    applyWorkspaceScope(callQuery, req)
    const call = await Call.findOne(callQuery)
    if (!call) {
      return res.status(404).json({
        success: false,
        error: "Call record not found",
        code: "CALL_NOT_FOUND",
      })
    }

    const tenantId = user.role === "super_admin" ? call.tenantId : user.tenantId
    return await recordingStorage.streamPlayback({
      callId: trimmedCallId,
      tenantId,
      user,
      rangeHeader: req.headers.range,
      res,
      query: req.query,
    })
  } catch (error) {
    console.error("Error in streamCallRecording:", error.message)
    if (!res.headersSent) {
      return res.status(error.statusCode || 500).json({
        success: false,
        error: error.message || "Internal server error while streaming recording",
      })
    }
  }
}

/**
 * GET /uploads/recordings/:tenantId/:fileName
 * Authenticated handler for storage URLs ensuring no unauthenticated public access.
 */
const streamRecordingByPath = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({
        success: false,
        error: "Authentication required to stream recordings.",
      })
    }

    const { tenantId, fileName } = req.params
    const rawFileName = String(fileName || "")
    if (!rawFileName || /[\/\\\0]/.test(rawFileName) || rawFileName.includes("..")) {
      return res.status(400).json({
        success: false,
        error: "Invalid recording filename.",
      })
    }
    const safeTenantId = (tenantId || "").replace(/[^a-zA-Z0-9_-]/g, "")
    const safeFileName = path.basename(rawFileName)

    if (!safeTenantId || !safeFileName || safeFileName === "." || safeFileName === "..") {
      return res.status(400).json({
        success: false,
        error: "Invalid recording path parameters.",
      })
    }

    if (user.role !== "super_admin" && user.tenantId !== safeTenantId) {
      return res.status(403).json({
        success: false,
        error: "Access denied. Cross-tenant recording access is prohibited.",
      })
    }

    // Fail closed: require matching call record scoped by tenant & workspace
    const recordingUrlPattern = `/uploads/recordings/${safeTenantId}/${safeFileName}`
    const call = await Call.findOne(
      applyWorkspaceScope(
        {
          tenantId: safeTenantId,
          "metadata.recordingUrl": recordingUrlPattern,
        },
        req
      )
    )

    if (!call) {
      return res.status(404).json({
        success: false,
        error: "Call recording record not found",
        code: "RECORDING_NOT_FOUND",
      })
    }

    const { checkDirectObjectAccess } = require("../utils/rbacScope")
    const access = await checkDirectObjectAccess(user, call, "calls", "view")
    if (!access.allowed) {
      const lead = call.leadId ? await Lead.findById(call.leadId).lean() : null
      const userIdStr = (user.id || user._id)?.toString()
      const isLeadAgent = Boolean(
        lead && (
          (lead.ownerId && userIdStr && lead.ownerId.toString() === userIdStr) ||
          (lead.assignedStaffId && userIdStr && lead.assignedStaffId.toString() === userIdStr)
        )
      )
      if (!isLeadAgent) {
        return res.status(403).json({
          success: false,
          error: "Access denied. Recording playback is restricted to assigned agents or administrators.",
        })
      }
    }

    if (call.leadId) {
      const leadDnr = await Lead.findOne({ _id: call.leadId, tenantId: safeTenantId })
        .setOptions({ skipTenantFilter: true })
        .select("metadata.isDoNotRecord")
        .lean()
      if (leadDnr?.metadata?.isDoNotRecord === true) {
        return res.status(403).json({
          success: false,
          error: "Recording playback prohibited: Lead is designated Do-Not-Record (DNR).",
          code: "RECORDING_FORBIDDEN_DNR",
        })
      }
    }

    const baseUploadDir = path.resolve(__dirname, "../uploads/recordings")
    const tenantUploadDir = path.resolve(baseUploadDir, safeTenantId)
    const filePath = path.resolve(tenantUploadDir, safeFileName)
    if (
      !filePath.startsWith(tenantUploadDir + path.sep) ||
      !fs.existsSync(filePath) ||
      !fs.statSync(filePath).isFile()
    ) {
      return res.status(404).json({
        success: false,
        error: "Audio recording is no longer available (legacy storage expired)",
        code: "LEGACY_FILE_EXPIRED",
      })
    }

    return streamAudioFile(req, res, filePath, call?.metadata?.recordingMimeType)
  } catch (error) {
    console.error("Error in streamRecordingByPath:", error.message)
    return res.status(500).json({
      success: false,
      error: "Internal server error streaming recording by path",
    })
  }
}

/**
 * PATCH /api/mobile/v1/calls/:callId/link-lead
 * Link an unlinked incoming call to an existing CRM lead without losing recording or call history.
 */
const linkCallToLead = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({ success: false, error: "Authentication required" })
    }
    const { callId } = req.params
    const { lead_id } = req.body

    if (!lead_id || !mongoose.Types.ObjectId.isValid(lead_id)) {
      return res.status(400).json({ success: false, error: "Valid lead_id is required" })
    }

    const trimmedCallId = (callId || "").trim()
    const callQuery = applyWorkspaceScope(
      {
        $or: [
          { clientCallId: trimmedCallId },
          ...(mongoose.Types.ObjectId.isValid(trimmedCallId) ? [{ _id: trimmedCallId }] : [])
        ],
        ...(user.role !== "super_admin" ? { tenantId: user.tenantId } : {}),
      },
      req
    )
    const call = await Call.findOne(callQuery)
    if (!call) {
      return res.status(404).json({ success: false, error: "Call not found" })
    }

    if (user.role !== "super_admin" && call.tenantId !== user.tenantId) {
      return res.status(403).json({ success: false, error: "Access denied. Cross-tenant operation prohibited." })
    }

    const lead = await Lead.findOne(
      applyWorkspaceScope(
        {
          _id: lead_id,
          ...(user.role !== "super_admin" ? { tenantId: user.tenantId } : { tenantId: call.tenantId }),
        },
        req
      )
    )
    if (!lead || (user.role !== "super_admin" && lead.tenantId !== user.tenantId)) {
      return res.status(404).json({ success: false, error: "Target lead not found in this tenant" })
    }

    const { checkDirectObjectAccess } = require("../utils/rbacScope")
    const callAccess = await checkDirectObjectAccess(user, call, "calls", "edit")
    if (!callAccess.allowed) {
      return res.status(403).json({ success: false, error: callAccess.reason || "Forbidden: Cannot link this call" })
    }
    const leadAccess = await checkDirectObjectAccess(user, lead, "leads", "view")
    if (!leadAccess.allowed) {
      return res.status(403).json({ success: false, error: leadAccess.reason || "Forbidden: Cannot access target lead" })
    }

    const callHasRecording = Boolean(
      call.hasRecording ||
      ["stored", "ready", "uploading", "processing"].includes(call.recording?.status) ||
      call.recording?.fileId ||
      call.recording?.imagekitUrl
    )
    if (callHasRecording && lead.metadata?.isDoNotRecord === true) {
      return res.status(403).json({
        success: false,
        code: "RECORDING_FORBIDDEN_DNR",
        error: "Cannot link a recorded call to a Do-Not-Record (DNR) lead.",
      })
    }

    call.leadId = lead._id
    call.isUnlinked = false
    call.metadata = call.metadata || {}
    call.metadata.linkedAt = Date.now()
    call.metadata.linkedBy = user.id
    call.markModified("metadata")
    await call.save()

    try {
      const leadInteractionService = require("../services/leadInteractionService")
      await leadInteractionService.recordSuccessfulCallInteraction({
        tenantId: call.tenantId || user.tenantId,
        call,
        lead,
      })
    } catch (_) {}

    return res.status(200).json({
      success: true,
      message: "Call successfully linked to lead",
      call_id: call._id.toString(),
      lead_id: lead._id.toString(),
    })
  } catch (error) {
    console.error("Error in linkCallToLead:", error.message)
    return res.status(500).json({ success: false, error: "Internal server error linking call to lead" })
  }
}

/**
 * POST /api/mobile/v1/heartbeat
 * Device health ingestion endpoint reporting permissions, sync health, pending uploads, and missing recordings.
 */
const mobileHeartbeat = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({ success: false, error: "Authentication required for heartbeat" })
    }

    const {
      device_id,
      app_version,
      battery_optimization_ignored,
      permissions_all_granted,
      storage_access_granted,
      auto_record_verified,
      missing_recordings_count,
      pending_uploads_count,
      last_sync_epoch_ms,
      last_successful_upload_epoch_ms,
      health_state,
    } = req.body

    let device = null
    if (device_id) {
      device = await Device.findOne({
        deviceId: device_id.trim(),
        tenantId: user.tenantId,
      })
    } else {
      device = await Device.findOne({
        userId: user.id,
        tenantId: user.tenantId,
        status: "ACTIVE",
      }).sort({ updatedAt: -1 })
    }

    if (device) {
      // Validate device ownership if device has assigned agent
      if (device.userId && device.userId.toString() !== user.id.toString() && user.role !== "super_admin") {
        return res.status(403).json({ success: false, error: "Device is registered to a different agent" })
      }

      device.lastSeenAt = new Date()
      device.lastHeartbeatAt = new Date()
      if (app_version) device.appVersionName = app_version

      device.healthSummary = {
        batteryOptimizationIgnored: typeof battery_optimization_ignored === "boolean" ? battery_optimization_ignored : device.healthSummary?.batteryOptimizationIgnored,
        permissionsAllGranted: typeof permissions_all_granted === "boolean" ? permissions_all_granted : device.healthSummary?.permissionsAllGranted,
        storageAccessGranted: typeof storage_access_granted === "boolean" ? storage_access_granted : device.healthSummary?.storageAccessGranted,
        autoRecordVerified: typeof auto_record_verified === "boolean" ? auto_record_verified : device.healthSummary?.autoRecordVerified,
        missingRecordingsCount: typeof missing_recordings_count === "number" ? missing_recordings_count : (device.healthSummary?.missingRecordingsCount || 0),
        pendingUploadsCount: typeof pending_uploads_count === "number" ? pending_uploads_count : (device.healthSummary?.pendingUploadsCount || 0),
        lastSyncEpochMs: last_sync_epoch_ms || device.healthSummary?.lastSyncEpochMs,
        lastSuccessfulUploadEpochMs: last_successful_upload_epoch_ms || device.healthSummary?.lastSuccessfulUploadEpochMs,
        healthState: health_state || device.healthSummary?.healthState || "HEALTHY",
      }

      if (typeof device.markModified === "function") device.markModified("healthSummary")
      if (typeof device.save === "function") await device.save()
    }

    return res.status(200).json({
      success: true,
      message: "Heartbeat ingested successfully",
      device_status: device ? device.status : "ACTIVE",
      revoked: device ? device.status === "REVOKED" : false,
      timestamp: Date.now(),
    })
  } catch (error) {
    console.error("Error in mobileHeartbeat:", error.message)
    return res.status(500).json({ success: false, error: "Internal server error ingesting heartbeat" })
  }
}

/**
 * POST /api/mobile/v1/diagnostics
 * Ingest sanitized diagnostics payload with no PII, tokens, or audio contents.
 */
const mobileDiagnostics = async (req, res) => {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({ success: false, error: "Authentication required for diagnostics ingestion" })
    }

    const { device_id, report_timestamp, diagnostics } = req.body

    // Basic sanitization audit: ensure no sensitive keys are passed
    if (diagnostics && typeof diagnostics === "object") {
      delete diagnostics.token
      delete diagnostics.accessToken
      delete diagnostics.refreshToken
      delete diagnostics.password
      delete diagnostics.audio
      delete diagnostics.audioBytes
    }

    // Touch device last seen
    if (device_id) {
      await Device.updateOne(
        { deviceId: device_id.trim(), tenantId: user.tenantId },
        { $set: { lastSeenAt: new Date() } }
      ).catch(() => {})
    }

    return res.status(200).json({
      success: true,
      message: "Diagnostics report ingested successfully",
      report_id: `diag_${Date.now()}`,
    })
  } catch (error) {
    console.error("Error in mobileDiagnostics:", error.message)
    return res.status(500).json({ success: false, error: "Internal server error ingesting diagnostics" })
  }
}


// --- Phase 15 Services & Controller Functions ---
let deviceAuthService;
let mobileSyncService;
try {
  deviceAuthService = require("../services/deviceAuthService");
  mobileSyncService = require("../services/mobileSyncService");
} catch (_) {}

async function login(req, res) {
  try {
    const { email, password, deviceUuid, deviceModel, osVersion, appVersion, pushToken } = req.body || {}

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        error: "Email and password are required",
        code: "CREDENTIALS_REQUIRED",
      })
    }

    if (!deviceUuid) {
      return res.status(400).json({
        success: false,
        error: "Device UUID is required for mobile authentication",
        code: "DEVICE_UUID_REQUIRED",
      })
    }

    const result = await deviceAuthService.loginDevice({
      email,
      password,
      deviceUuid,
      deviceModel,
      osVersion,
      appVersion: appVersion || req.headers["x-app-version"],
      pushToken,
      ipAddress: req.ip || req.connection?.remoteAddress,
    })

    return res.status(200).json({
      success: true,
      ...result,
    })
  } catch (err) {
    const status = err.statusCode || err.status || 500
    return res.status(status).json({
      success: false,
      error: err.message,
      ...(err.feature ? { feature: err.feature, message: err.message } : {}),
      code: err.code || "AUTH_FAILED",
    })
  }
}

/**
 * Device token rotation and refresh
 * POST /api/mobile/auth/refresh
 */
async function refresh(req, res) {
  try {
    const { refreshToken, deviceUuid } = req.body || {}

    if (!refreshToken) {
      return res.status(400).json({
        success: false,
        error: "Refresh token is required",
        code: "REFRESH_TOKEN_REQUIRED",
      })
    }

    const result = await deviceAuthService.refreshDeviceToken({
      refreshToken,
      deviceUuid,
    })

    return res.status(200).json({
      success: true,
      ...result,
    })
  } catch (err) {
    const status = err.statusCode || err.status || 401
    return res.status(status).json({
      success: false,
      error: err.message,
      ...(err.feature ? { feature: err.feature, message: err.message } : {}),
      code: err.code || "REFRESH_FAILED",
    })
  }
}

/**
 * Device logout (clears active refresh token)
 * POST /api/mobile/auth/logout
 */
async function logout(req, res) {
  try {
    const deviceId = req.device?._id || req.device?.id
    const tenantId = req.tenantId

    if (!deviceId || !tenantId) {
      return res.status(400).json({
        success: false,
        error: "Authenticated device context required for logout",
        code: "INVALID_DEVICE_CONTEXT",
      })
    }

    await deviceAuthService.logoutDevice(deviceId, tenantId)

    return res.status(200).json({
      success: true,
      message: "Device logged out successfully",
    })
  } catch (err) {
    const status = err.status || 500
    return res.status(status).json({
      success: false,
      error: err.message,
      code: err.code || "LOGOUT_FAILED",
    })
  }
}

/**
 * Update FCM / APNS push token for authenticated device
 * POST /api/mobile/push-token
 */
async function updatePushToken(req, res) {
  try {
    const { pushToken } = req.body || {}
    const deviceId = req.device?._id || req.device?.id
    const tenantId = req.tenantId

    if (!pushToken) {
      return res.status(400).json({
        success: false,
        error: "pushToken is required",
        code: "PUSH_TOKEN_REQUIRED",
      })
    }

    const updatedDevice = await deviceAuthService.updateDevicePushToken(deviceId, pushToken, tenantId)

    return res.status(200).json({
      success: true,
      message: "Push token updated successfully",
      deviceId: updatedDevice._id,
    })
  } catch (err) {
    const status = err.status || 500
    return res.status(status).json({
      success: false,
      error: err.message,
      code: err.code || "UPDATE_FAILED",
    })
  }
}

/**
 * Incremental agent-scoped lead synchronization
 * GET /api/mobile/leads
 */
async function syncLeads(req, res) {
  try {
    const tenantId = req.tenantId
    const agentId = req.user?._id || req.user?.id
    const { since, limit, cursor } = req.query

    const result = await mobileSyncService.syncAgentLeads({
      tenantId,
      agentId,
      since,
      limit,
      cursor,
    })

    return res.status(200).json({
      success: true,
      ...result,
    })
  } catch (err) {
    const status = err.status || 500
    return res.status(status).json({
      success: false,
      error: err.message,
      code: err.code || "SYNC_FAILED",
    })
  }
}

/**
 * Report mobile call log with clientCallId idempotency
 * POST /api/mobile/calls
 */
async function reportCall(req, res) {
  if (req.body && (req.body.client_call_id || req.body.phone_number || req.body.auto_create_lead)) {
    return reportMobileCall(req, res)
  }
  try {
    if (!(await ensureMobileCallRecordingEnabled(req, res))) return
    const tenantId = req.tenantId || req.user?.tenantId
    const agentId = req.user?._id || req.user?.id
    const deviceId = req.device?._id || req.device?.id

    const result = await mobileSyncService.reportMobileCall({
      tenantId,
      agentId,
      deviceId,
      callData: req.body || {},
    })

    const httpStatus = result.isDuplicate ? 200 : 201
    return res.status(httpStatus).json({
      success: true,
      ...result,
    })
  } catch (err) {
    const status = err.status || 500
    return res.status(status).json({
      success: false,
      error: err.message,
      code: err.code || "REPORT_CALL_FAILED",
    })
  }
}

/**
 * Issue pre-flight recording upload ticket
 * POST /api/mobile/calls/:id/recording-ticket
 */
async function getRecordingTicket(req, res) {
  try {
    if (!(await ensureMobileCallRecordingEnabled(req, res))) return
    const tenantId = req.tenantId || req.user?.tenantId || req.device?.tenantId
    const agentId = req.user?._id || req.user?.id || req.device?.userId
    const callId = req.params.id
    const workspaceId = req.tenantContext?.mode === "single_workspace" ? req.tenantContext.workspaceId : null

    const result = await mobileSyncService.issueRecordingTicket({
      tenantId,
      agentId,
      callId,
      deviceId: req.device?._id || null,
      tokenVersion: req.user?.tokenVersion,
      workspaceId,
      sourceAvailable: Boolean(
        req.body?.sourceAvailable ?? req.body?.recording_available ?? req.body?.recordingAvailable,
      ),
      uploadTaskId: req.body?.uploadTaskId || req.body?.upload_task_id || null,
      uploadState: req.body?.uploadState || req.body?.recording_upload_status || null,
    })

    return res.status(200).json({
      success: true,
      ...result,
    })
  } catch (err) {
    const status = err.status || 500
    return res.status(status).json({
      success: false,
      error: err.message,
      code: err.code || "TICKET_DENIED",
    })
  }
}

/**
 * Get authenticated device and agent profile status
 * GET /api/mobile/status
 */
async function getDeviceStatus(req, res) {
  try {
    return res.status(200).json({
      success: true,
      device: {
        id: req.device?._id,
        deviceUuid: req.device?.deviceUuid,
        deviceModel: req.device?.deviceModel,
        osVersion: req.device?.osVersion,
        appVersion: req.device?.appVersion,
        status: req.device?.status,
        lastSyncAt: req.device?.lastSyncAt,
      },
      user: {
        id: req.user?._id,
        name: req.user?.name,
        email: req.user?.email,
        role: req.user?.role,
      },
      tenantId: req.tenantId,
    })
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    })
  }
}


/**
 * Updates active upload / failure status for an existing call recording without
 * altering call direction, duration, disposition, or completion status.
 * POST /api/mobile/v1/calls/:callId/recording-status
 */
async function updateMobileRecordingStatus(req, res) {
  try {
    const user = req.user
    if (!user || (!user.tenantId && user.role !== "super_admin")) {
      return res.status(401).json({ success: false, error: "Authentication required." })
    }
    if (!(await ensureMobileCallRecordingEnabled(req, res))) return

    const callId = (req.params.callId || "").trim()
    if (!callId) {
      return res.status(400).json({ success: false, error: "callId parameter is required" })
    }

    const isObjectId = mongoose.Types.ObjectId.isValid(callId)
    const callQuery = {
      $or: [{ clientCallId: callId }, ...(isObjectId ? [{ _id: callId }] : [])],
    }
    if (user.role !== "super_admin") {
      callQuery.tenantId = user.tenantId
    }
    applyWorkspaceScope(callQuery, req)

    const call = await Call.findOne(callQuery).setOptions({ skipTenantFilter: true })
    if (!call) {
      return res.status(404).json({ success: false, error: "Call record not found" })
    }

    const isTenantAdmin = user.role === "account_admin" || user.role === "super_admin"
    const currentUserId = (user._id || user.id || "").toString()
    const isCallAgent = call.agentId && currentUserId && call.agentId.toString() === currentUserId
    if (!isTenantAdmin && !isCallAgent) {
      return res.status(403).json({
        success: false,
        error: "Access denied: Only the assigned agent or admin can update recording status.",
      })
    }

    const normalizedPayload = {
      ...(req.body || {}),
      recording_upload_status:
        req.body?.recording_upload_status ?? req.body?.recordingUploadStatus ?? req.body?.status,
    }
    const updated = applyMobileRecordingUpdateToDoc(call, normalizedPayload)
    if (updated) {
      await call.save()
    }

    const [enrichedCall] = await enrichCallsWithRecordingStatus([call])
    return res.status(200).json({
      success: true,
      updated,
      call: enrichedCall,
      recording: enrichedCall?.recording,
      recordingDisplayStatus: enrichedCall?.recordingDisplayStatus,
    })
  } catch (err) {
    console.error("Error in updateMobileRecordingStatus:", err.message)
    return res.status(500).json({
      success: false,
      error: "Failed to update recording status: " + err.message,
    })
  }
}

module.exports = {
  // Mobile v1 / Android Client API
  syncMobileLeads,
  reportMobileCall,
  linkCallToLead,
  getMobileCalls,
  uploadMobileRecording,
  updateMobileRecordingStatus,
  streamCallRecording,
  streamRecordingByPath,
  streamAudioFile,
  getMobilePolicy,
  setMobileRecordingSyncPause,
  setMobileAutoLeadPolicy,
  mobileLogin,
  mobileRefreshToken,
  mobileRegisterDevice,
  updateMobilePushToken,
  mobileLogout,
  mobileRevokeDevice,
  mobileHeartbeat,
  mobileDiagnostics,
  maskPhone,
  // Phase 15 DeviceAuth & MobileSync Methods
  login,
  refresh,
  logout,
  updatePushToken,
  syncLeads,
  reportCall,
  getRecordingTicket,
  getDeviceStatus,
};
