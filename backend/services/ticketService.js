const mongoose = require("mongoose")
const SupportTicket = require("../models/SupportTicket")
const {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_SOURCES,
} = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const { TICKET_MESSAGE_CHANNELS } = require("../models/TicketMessage")
const { getNextTicketNumber } = require("../models/TicketCounter")
const Lead = require("../models/Lead")
const Call = require("../models/Call")
const User = require("../models/User")
const Team = require("../models/Team")
const MediaFile = require("../models/MediaFile")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const Account = require("../models/Account")
const Workspace = require("../models/Workspace")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")
const { Integration } = require("../models/Integration")
const { hasPermission, scopeFilter, checkDirectObjectAccess } = require("../utils/rbacScope")
const { runWithTenantContext } = require("../middleware/tenantContext")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
const {
  getAccountByCustomDomainCached,
  sanitizeHostname,
  isPlatformDomain,
} = require("../utils/customDomainCache")
const { activity } = require("./activityService")
const audit = require("./auditService")
const assignmentService = require("./assignmentService")
const pushNotificationService = require("./pushNotificationService")
const emailProvider = require("./emailProvider.service")
const whatsappService = require("./whatsappService")
const whatsappQrService = require("./whatsappQrService")

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
const ALLOWED_DISPATCH_CHANNELS = ["none", "email", "whatsapp"]

const SLA_HOURS_BY_PRIORITY = {
  urgent: 2,
  high: 6,
  medium: 24,
  low: 48,
}

function createServiceError(message, statusCode = 400, code = null) {
  const err = new Error(message)
  err.status = statusCode
  err.statusCode = statusCode
  if (code) err.code = code
  return err
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function toObjectId(value, fieldLabel = "ID") {
  if (value === null || value === undefined || value === "") return null
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw createServiceError(`Invalid ${fieldLabel} format`, 400)
  }
  return new mongoose.Types.ObjectId(value)
}

function extractCallerObjectId(user) {
  const raw = user?._id || user?.id || null
  if (!raw || !mongoose.Types.ObjectId.isValid(raw)) return null
  return new mongoose.Types.ObjectId(raw)
}

function computeInitialSlaDueAt(priority = "medium", baseDate = new Date()) {
  const hours = SLA_HOURS_BY_PRIORITY[priority] || SLA_HOURS_BY_PRIORITY.medium
  return new Date(baseDate.getTime() + hours * 60 * 60 * 1000)
}

function isValidEmailAddress(value) {
  return typeof value === "string" && EMAIL_REGEX.test(value.trim())
}

async function notifyTicketAssigned({ ticket, assigneeId, tenantId, assignedBy = null }) {
  try {
    if (!ticket || !assigneeId || assigneeId === "unassigned") {
      return { sent: false, reason: "no_assignee" }
    }
    const agentId = assigneeId.toString()
    const record = await pushNotificationService.sendTicketAssignedNotification({
      ticket,
      agentId,
      tenantId,
      assignedBy: assignedBy?.name || assignedBy?.email || null,
    })
    return { sent: Boolean(record), record }
  } catch (err) {
    console.warn("Non-fatal ticket assignment notification failed:", err.message)
    return { sent: false, error: err.message }
  }
}

async function sendTenantSmtpEmailIfConfigured({ tenantId, to, subject, body }) {
  try {
    if (!tenantId || !isValidEmailAddress(to) || !subject || !body) {
      return { sent: false, reason: "missing_params" }
    }

    const cleanTenantId = String(tenantId).trim()
    const activeConfig = await TenantEmailConfig.findOne({
      tenantId: cleanTenantId,
      isActive: true,
      smtpHost: { $exists: true, $nin: ["", null] },
      senderEmail: { $exists: true, $nin: ["", null] },
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id")
      .lean()

    if (!activeConfig) {
      return { sent: false, reason: "smtp_not_configured" }
    }

    const result = await emailProvider.sendEmail({
      tenantId: cleanTenantId,
      to: to.trim().toLowerCase(),
      subject,
      body,
      requireLiveSmtp: false,
    })

    return { sent: Boolean(result?.success), ...result }
  } catch (err) {
    console.warn("Non-fatal ticket email notification failed:", err.message)
    return { sent: false, error: err.message }
  }
}

async function sendTenantWhatsAppIfConfigured({ tenantId, ticket, phone, text, user = null }) {
  try {
    if (!tenantId || !phone || !text) {
      return { status: "skipped_unconfigured", reason: "missing_params" }
    }

    const cleanTenantId = String(tenantId).trim()
    const normalizedPhone = normalizePhoneE164(String(phone), "+91") || String(phone).trim()
    const recipientDigits = normalizedPhone.replace(/\D/g, "")
    if (recipientDigits.length < 8) {
      return { status: "skipped_unconfigured", reason: "invalid_phone" }
    }

    const formattedText = `[#${ticket.ticketNumber}] ${ticket.subject}\n\n${text}`

    // 1. Prefer WhatsApp Cloud API if active integration + linked lead exist
    const waIntegration = await Integration.findOne({
      tenantId: cleanTenantId,
      type: "whatsapp",
      status: "active",
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id phoneNumberId")
      .lean()

    if (waIntegration && ticket?.leadId) {
      try {
        await whatsappService.sendOutboundMessage({
          tenantId: cleanTenantId,
          leadId: ticket.leadId,
          text: formattedText,
          userId: extractCallerObjectId(user),
          userName: user?.name || "Support Agent",
          userEmail: user?.email || "",
        })
        return { status: "sent", provider: "whatsapp_cloud" }
      } catch (cloudErr) {
        console.warn("Non-fatal WhatsApp Cloud ticket dispatch failed:", cloudErr.message)
        return { status: "failed", provider: "whatsapp_cloud", error: cloudErr.message }
      }
    }

    // 2. Try connected WhatsApp QR Baileys socket if active in memory
    const qrSessionEntry = whatsappQrService.activeSessions?.get(cleanTenantId)
    if (qrSessionEntry?.sock && typeof qrSessionEntry.sock.sendMessage === "function") {
      try {
        const jid = `${recipientDigits}@s.whatsapp.net`
        await qrSessionEntry.sock.sendMessage(jid, { text: formattedText })
        return { status: "sent", provider: "whatsapp_qr" }
      } catch (qrErr) {
        console.warn("Non-fatal WhatsApp QR ticket dispatch failed:", qrErr.message)
        return { status: "failed", provider: "whatsapp_qr", error: qrErr.message }
      }
    }

    return { status: "skipped_unconfigured" }
  } catch (err) {
    console.warn("Non-fatal WhatsApp ticket dispatch error:", err.message)
    return { status: "failed", error: err.message }
  }
}

function getTenantDayStart(timeZone = "Asia/Kolkata") {
  const now = new Date()
  try {
    const dateStr = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now)
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset",
    }).formatToParts(now)
    const tzPart = parts.find((p) => p.type === "timeZoneName")?.value || "+05:30"
    const match = tzPart.match(/GMT([+-]\d{1,2}(?::\d{2})?)/)
    let offsetStr = "+05:30"
    if (match) {
      let raw = match[1]
      if (!raw.includes(":")) raw += ":00"
      if (raw.length === 5) raw = raw[0] + "0" + raw.slice(1)
      offsetStr = raw
    }
    return new Date(`${dateStr}T00:00:00.000${offsetStr}`)
  } catch (_) {
    const fallback = new Date(now)
    fallback.setUTCHours(0, 0, 0, 0)
    return fallback
  }
}

function formatTicket(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    assignedTo:
      plain.assignedTo && typeof plain.assignedTo === "object" && plain.assignedTo._id
        ? {
            _id: plain.assignedTo._id.toString(),
            id: plain.assignedTo._id.toString(),
            name: plain.assignedTo.name || "",
            email: plain.assignedTo.email || "",
          }
        : plain.assignedTo
          ? plain.assignedTo.toString()
          : null,
    createdBy:
      plain.createdBy && typeof plain.createdBy === "object" && plain.createdBy._id
        ? {
            _id: plain.createdBy._id.toString(),
            id: plain.createdBy._id.toString(),
            name: plain.createdBy.name || "",
            email: plain.createdBy.email || "",
          }
        : plain.createdBy
          ? plain.createdBy.toString()
          : null,
    leadId:
      plain.leadId && typeof plain.leadId === "object" && plain.leadId._id
        ? {
            _id: plain.leadId._id.toString(),
            id: plain.leadId._id.toString(),
            name: plain.leadId.name || "",
            phone: plain.leadId.phone || "",
            email: plain.leadId.email || "",
          }
        : plain.leadId
          ? plain.leadId.toString()
          : null,
    teamId:
      plain.teamId && typeof plain.teamId === "object" && plain.teamId._id
        ? {
            _id: plain.teamId._id.toString(),
            id: plain.teamId._id.toString(),
            name: plain.teamId.name || "",
          }
        : plain.teamId
          ? plain.teamId.toString()
          : null,
  }
}

function formatMessage(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    ticketId: plain.ticketId ? plain.ticketId.toString() : null,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    senderId:
      plain.senderId && typeof plain.senderId === "object" && plain.senderId._id
        ? {
            _id: plain.senderId._id.toString(),
            id: plain.senderId._id.toString(),
            name: plain.senderId.name || "",
            email: plain.senderId.email || "",
          }
        : plain.senderId
          ? plain.senderId.toString()
          : null,
  }
}

async function sanitizeAttachments(attachments, tenantId) {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return []
  }

  const sanitized = []
  const mediaIdsToVerify = []

  for (const item of attachments) {
    if (!item || typeof item !== "object") continue
    let mediaFileId = null
    if (item.mediaFileId !== undefined && item.mediaFileId !== null && item.mediaFileId !== "") {
      mediaFileId = toObjectId(item.mediaFileId, "mediaFileId")
      mediaIdsToVerify.push(mediaFileId)
    }

    const fileId = typeof item.fileId === "string" ? item.fileId.trim() : ""
    const url = typeof item.url === "string" ? item.url.trim() : ""
    const filename = typeof item.filename === "string" ? item.filename.trim() : ""
    const mimeType =
      typeof item.mimeType === "string" && item.mimeType.trim()
        ? item.mimeType.trim()
        : "application/octet-stream"
    const sizeNum = Number(item.size)
    const size = Number.isFinite(sizeNum) && sizeNum >= 0 ? sizeNum : 0

    if (!mediaFileId && !fileId && !url) continue

    sanitized.push({
      mediaFileId,
      fileId,
      url,
      filename,
      mimeType,
      size,
    })
  }

  if (mediaIdsToVerify.length > 0) {
    const mediaDocs = await MediaFile.find({ _id: { $in: mediaIdsToVerify } })
      .setOptions({ skipTenantFilter: true })
      .select("_id tenantId")
      .lean()
    for (const mDoc of mediaDocs) {
      if (mDoc.tenantId !== tenantId) {
        throw createServiceError("Attachment references a media file from another tenant", 403)
      }
    }
  }

  return sanitized
}

async function buildScopedFilter({ tenantId, workspaceId = null, user, action = "view" }) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw createServiceError("Tenant context is required", 401)
  }

  const andConditions = [{ tenantId: tenantId.trim() }, { isDeleted: { $ne: true } }]

  if (workspaceId) {
    andConditions.push({ workspaceId: toObjectId(workspaceId, "workspaceId") })
  }

  const rbacQuery = await scopeFilter(user, "tickets", action)
  if (rbacQuery._id !== undefined) {
    andConditions.push({ _id: rbacQuery._id })
  } else if (rbacQuery.$or) {
    andConditions.push({ $or: rbacQuery.$or })
  }

  return andConditions
}

function combineConditions(conditions = []) {
  if (!conditions || conditions.length === 0) return {}
  if (conditions.length === 1) return conditions[0]
  return { $and: conditions }
}

async function validateTenantAssignee(assignedToId, tenantId) {
  const assigneeObjId = toObjectId(assignedToId, "assignedTo")
  if (!assigneeObjId) return null

  const targetUser = await User.findOne({
    _id: assigneeObjId,
    tenantId,
    isActive: { $ne: false },
    status: "active",
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id name email teamId")
    .lean()

  if (!targetUser) {
    throw createServiceError("Target assignee not found or inactive in this account", 400)
  }
  return targetUser
}

async function validateTenantTeam(teamId, tenantId) {
  const teamObjId = toObjectId(teamId, "teamId")
  if (!teamObjId) return null

  const teamDoc = await Team.findOne({
    _id: teamObjId,
    tenantId,
    isActive: { $ne: false },
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id name")
    .lean()

  if (!teamDoc) {
    throw createServiceError("Target team not found or inactive in this account", 400)
  }
  return teamDoc
}

async function populateTicketById(ticketId, tenantId) {
  return SupportTicket.findOne({ _id: ticketId, tenantId })
    .populate("assignedTo", "name email")
    .populate("createdBy", "name email")
    .populate("leadId", "name phone email")
    .populate("teamId", "name")
    .lean()
}

async function createTicket({ tenantId, workspaceId = null, user, payload = {}, req = null }) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw createServiceError("Tenant context is required to create a ticket", 401)
  }
  const cleanTenantId = tenantId.trim()

  const rawDescription = typeof payload.description === "string" ? payload.description.trim() : ""
  const category =
    typeof payload.category === "string" && payload.category.trim()
      ? payload.category.trim()
      : "general"

  const priority =
    typeof payload.priority === "string" && payload.priority.trim()
      ? payload.priority.trim().toLowerCase()
      : "medium"
  if (!TICKET_PRIORITIES.includes(priority)) {
    throw createServiceError(`Invalid priority. Must be one of: ${TICKET_PRIORITIES.join(", ")}`, 400)
  }

  const hasExplicitSource = typeof payload.source === "string" && Boolean(payload.source.trim())
  let source = hasExplicitSource ? payload.source.trim().toLowerCase() : "manual"
  if (!TICKET_SOURCES.includes(source)) {
    throw createServiceError(`Invalid source. Must be one of: ${TICKET_SOURCES.join(", ")}`, 400)
  }

  const callerObjId = extractCallerObjectId(user)
  const callerIdStr = callerObjId ? callerObjId.toString() : ""
  const effectiveWorkspaceId = toObjectId(workspaceId, "workspaceId")

  // Validate optional Call reference & extract conversion context
  let linkedCall = null
  let callPhone = ""
  let callContextSummary = ""
  const callObjId = toObjectId(payload.callId, "callId")
  if (callObjId) {
    linkedCall = await Call.findOne({ _id: callObjId, tenantId: cleanTenantId })
      .setOptions({ skipTenantFilter: true })
      .lean()
    if (!linkedCall) {
      throw createServiceError("Linked call not found in this tenant", 404)
    }

    if (!hasExplicitSource) {
      source = "call"
    }
    callPhone = linkedCall.phoneNormalized || linkedCall.number || linkedCall.phoneNumber || ""
    const callDirection = linkedCall.callDirection || linkedCall.direction || ""
    const callDurationSec = Number(linkedCall.durationSeconds ?? linkedCall.duration ?? 0)
    const callSummaryLines = [
      `Converted from ${callDirection ? `${String(callDirection).toLowerCase()} ` : ""}call${callPhone ? ` (${callPhone})` : ""}${callDurationSec ? ` · Duration: ${callDurationSec}s` : ""}`,
    ]
    if (linkedCall.callOutcome || linkedCall.disposition) {
      callSummaryLines.push(`Outcome: ${linkedCall.callOutcome || linkedCall.disposition}`)
    }
    if (linkedCall.notes && linkedCall.notes.trim()) {
      callSummaryLines.push(`Call notes: ${linkedCall.notes.trim()}`)
    }
    callContextSummary = callSummaryLines.join("\n")
  }

  // Validate optional WhatsAppMessage reference & extract conversion context
  let linkedWaMessage = null
  let waPhone = ""
  let waBody = ""
  const waMsgObjId = toObjectId(payload.whatsappMessageId, "whatsappMessageId")
  if (waMsgObjId) {
    linkedWaMessage = await WhatsAppMessage.findOne({
      _id: waMsgObjId,
      tenantId: cleanTenantId,
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    if (!linkedWaMessage) {
      throw createServiceError("Linked WhatsApp message not found in this tenant", 404)
    }

    if (!hasExplicitSource && !callObjId) {
      source = "whatsapp"
    }
    waPhone =
      linkedWaMessage.normalizedPhone ||
      (linkedWaMessage.direction === "outbound"
        ? linkedWaMessage.recipientPhone || linkedWaMessage.senderPhone
        : linkedWaMessage.senderPhone || linkedWaMessage.recipientPhone) ||
      ""
    waBody = typeof linkedWaMessage.body === "string" ? linkedWaMessage.body.trim() : ""
  }

  // Derive default subject when converting from Call or WhatsApp if subject was omitted
  let rawSubject = typeof payload.subject === "string" ? payload.subject.trim() : ""
  if (!rawSubject && linkedCall) {
    rawSubject = `Call follow-up support (${callPhone || "Customer"})`
  } else if (!rawSubject && linkedWaMessage) {
    const compactWa = waBody.replace(/\s+/g, " ").trim()
    rawSubject = compactWa
      ? compactWa.length > 120
        ? `${compactWa.slice(0, 117)}...`
        : compactWa
      : `WhatsApp support (${waPhone || "Customer"})`
  }

  if (!rawSubject) {
    throw createServiceError("Ticket subject is required", 400)
  }
  if (rawSubject.length > 200) {
    throw createServiceError("Ticket subject cannot exceed 200 characters", 400)
  }

  // Inherit Lead reference from explicit payload, Call, or WhatsApp message
  let leadObjId = toObjectId(payload.leadId, "leadId")
  if (!leadObjId && linkedCall?.leadId) {
    leadObjId = toObjectId(linkedCall.leadId, "leadId")
  }
  if (!leadObjId && linkedWaMessage?.leadId) {
    leadObjId = toObjectId(linkedWaMessage.leadId, "leadId")
  }

  let linkedLead = null
  if (leadObjId) {
    const leadQuery = {
      _id: leadObjId,
      tenantId: cleanTenantId,
      deletedAt: null,
    }
    if (effectiveWorkspaceId) {
      leadQuery.workspaceId = effectiveWorkspaceId
    }
    linkedLead = await Lead.findOne(leadQuery).lean()
    if (!linkedLead) {
      throw createServiceError("Linked lead not found in this tenant/workspace", 404)
    }
  }

  const customerName =
    typeof payload.customerName === "string" && payload.customerName.trim()
      ? payload.customerName.trim()
      : linkedLead?.name || ""
  const customerPhone =
    typeof payload.customerPhone === "string" && payload.customerPhone.trim()
      ? payload.customerPhone.trim()
      : linkedLead?.phone || linkedLead?.phoneNormalized || callPhone || waPhone || ""
  const customerEmail =
    typeof payload.customerEmail === "string" && payload.customerEmail.trim()
      ? payload.customerEmail.trim().toLowerCase()
      : (linkedLead?.email || "").toLowerCase()

  const descriptionParts = []
  if (rawDescription) descriptionParts.push(rawDescription)
  if (!rawDescription && callContextSummary) descriptionParts.push(callContextSummary)
  if (!rawDescription && waBody) descriptionParts.push(waBody)
  const description = descriptionParts.join("\n\n").trim()

  const initialMessageParts = []
  if (rawDescription) initialMessageParts.push(rawDescription)
  if (callContextSummary && (!rawDescription || !rawDescription.includes(callContextSummary))) {
    initialMessageParts.push(callContextSummary)
  }
  if (waBody && (!rawDescription || !rawDescription.includes(waBody))) {
    initialMessageParts.push(waBody)
  }
  const initialMessageBody = initialMessageParts.join("\n\n---\n").trim()

  const enrichedMetadata =
    payload.metadata && typeof payload.metadata === "object" ? { ...payload.metadata } : {}
  if (linkedCall) {
    const callDirection = linkedCall.callDirection || linkedCall.direction || ""
    const callDurationSec = Number(linkedCall.durationSeconds ?? linkedCall.duration ?? 0)
    const recordingUrl =
      linkedCall.recording?.imagekitMp3Url ||
      linkedCall.recording?.imagekitUrl ||
      (linkedCall.recording?.fileId ? `/api/calls/${linkedCall._id}/recording` : "")
    enrichedMetadata.callId = linkedCall._id.toString()
    enrichedMetadata.callDirection = callDirection
    enrichedMetadata.callDurationSec = callDurationSec
    enrichedMetadata.recordingUrl = recordingUrl
  }
  if (linkedWaMessage) {
    enrichedMetadata.whatsappMessageId = linkedWaMessage._id.toString()
  }

  const tags = Array.isArray(payload.tags)
    ? Array.from(new Set(payload.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())))
    : []

  // Resolve assignee & team
  let assignedToObjId = null
  let teamObjId = toObjectId(payload.teamId, "teamId")

  if (teamObjId) {
    await validateTenantTeam(teamObjId, cleanTenantId)
  }

  if (payload.assignedTo) {
    const targetUser = await validateTenantAssignee(payload.assignedTo, cleanTenantId)
    if (targetUser._id.toString() !== callerIdStr && !hasPermission(user, "tickets.assign")) {
      throw createServiceError("Permission denied. Missing required permission: 'tickets.assign'", 403)
    }
    assignedToObjId = targetUser._id
    if (!teamObjId && targetUser.teamId) {
      teamObjId = targetUser.teamId
    }
  } else if (payload.autoAssign === true) {
    try {
      const resolved = await assignmentService.resolveLeadAssignment({ source, tags }, cleanTenantId)
      if (resolved?.ownerId) {
        assignedToObjId = resolved.ownerId
        if (!teamObjId && resolved.teamId) {
          teamObjId = resolved.teamId
        }
      }
    } catch (assignErr) {
      console.warn("Ticket auto-assignment skipped:", assignErr.message)
    }
  }

  const sanitizedAttachments = await sanitizeAttachments(payload.attachments, cleanTenantId)
  const ticketNumber = await getNextTicketNumber(cleanTenantId)
  const now = new Date()
  const slaDueAt = computeInitialSlaDueAt(priority, now)

  const ticket = await SupportTicket.create({
    tenantId: cleanTenantId,
    workspaceId:
      effectiveWorkspaceId ||
      linkedLead?.workspaceId ||
      linkedCall?.workspaceId ||
      linkedWaMessage?.workspaceId ||
      null,
    ticketNumber,
    subject: rawSubject,
    description,
    category,
    priority,
    status: "open",
    source,
    leadId: linkedLead ? linkedLead._id : null,
    callId: callObjId,
    customerName,
    customerPhone,
    customerEmail,
    assignedTo: assignedToObjId,
    teamId: teamObjId,
    createdBy: callerObjId,
    slaDueAt,
    tags,
    metadata: enrichedMetadata,
  })

  if (initialMessageBody || sanitizedAttachments.length > 0) {
    const isCustomerOriginated = source === "public_form" || !callerObjId
    await TicketMessage.create({
      tenantId: cleanTenantId,
      workspaceId: ticket.workspaceId,
      ticketId: ticket._id,
      senderType: isCustomerOriginated ? "customer" : "agent",
      senderId: callerObjId,
      senderName: isCustomerOriginated ? customerName || "Customer" : user?.name || "Agent",
      body: initialMessageBody || "[Attachment]",
      isInternalNote: false,
      channel: source === "whatsapp" ? "whatsapp" : "crm",
      attachments: sanitizedAttachments,
    })
  }

  // Non-fatal CRM timeline & audit hooks
  if (ticket.leadId) {
    try {
      await activity.record({
        tenantId: cleanTenantId,
        workspaceId: ticket.workspaceId,
        leadId: ticket.leadId,
        type: "ticket.created",
        actor: user
          ? {
              id: callerObjId,
              name: user.name || "User",
              email: user.email || "",
              role: user.role || "user",
            }
          : { name: customerName || "Customer", role: "customer" },
        payload: {
          ticketId: ticket._id.toString(),
          ticketNumber: ticket.ticketNumber,
          subject: ticket.subject,
          priority: ticket.priority,
          status: ticket.status,
          summary: `Ticket #${ticket.ticketNumber} created: ${ticket.subject}`,
        },
        req,
      })
    } catch (actErr) {
      console.warn("Non-fatal ticket.created activity hook failed:", actErr.message)
    }
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user || { id: null, name: customerName || "Public Support Portal", role: "system" },
      action: audit.AUDIT_ACTIONS.TICKET_CREATE,
      entity: "ticket",
      entityId: ticket._id,
      summary: `Created ticket ${ticket.ticketNumber}: ${ticket.subject}`,
      details: {
        ticketNumber: ticket.ticketNumber,
        priority: ticket.priority,
        category: ticket.category,
        source: ticket.source,
        leadId: ticket.leadId ? ticket.leadId.toString() : null,
        callId: ticket.callId ? ticket.callId.toString() : null,
        assignedTo: ticket.assignedTo ? ticket.assignedTo.toString() : null,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal ticket audit log failed:", auditErr.message)
  }

  const populated = await populateTicketById(ticket._id, cleanTenantId)
  const formatted = formatTicket(populated || ticket)

  // Non-fatal assignment & optional customer confirmation notifications
  if (ticket.assignedTo) {
    await notifyTicketAssigned({
      ticket,
      assigneeId: ticket.assignedTo,
      tenantId: cleanTenantId,
      assignedBy: user,
    })
  }

  const shouldNotifyCustomerOnCreate =
    payload.notifyCustomer === true ||
    (payload.notifyCustomer !== false && source !== "manual")

  if (shouldNotifyCustomerOnCreate && isValidEmailAddress(ticket.customerEmail)) {
    const customerGreeting = ticket.customerName || "Customer"
    await sendTenantSmtpEmailIfConfigured({
      tenantId: cleanTenantId,
      to: ticket.customerEmail,
      subject: `[Ticket #${ticket.ticketNumber}] Support Request Received: ${ticket.subject}`,
      body: [
        `Hi ${customerGreeting},`,
        "",
        `Thank you for reaching out. We have created support ticket #${ticket.ticketNumber} for your request:`,
        `Subject: ${ticket.subject}`,
        `Priority: ${ticket.priority}`,
        "",
        "Our support team will review your request and respond shortly.",
      ].join("\n"),
    })
  }

  return formatted
}

async function listTickets({ tenantId, workspaceId = null, user, query = {} }) {
  const andConditions = await buildScopedFilter({ tenantId, workspaceId, user, action: "view" })

  // Status filter (single or comma-separated)
  if (typeof query.status === "string" && query.status.trim() && query.status.trim().toLowerCase() !== "all") {
    const statuses = query.status
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    if (statuses.length > 0) {
      andConditions.push({ status: statuses.length === 1 ? statuses[0] : { $in: statuses } })
    }
  }

  // Priority filter
  if (typeof query.priority === "string" && query.priority.trim() && query.priority.trim().toLowerCase() !== "all") {
    const priorities = query.priority
      .split(",")
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean)
    if (priorities.length > 0) {
      andConditions.push({ priority: priorities.length === 1 ? priorities[0] : { $in: priorities } })
    }
  }

  // Category filter
  if (typeof query.category === "string" && query.category.trim() && query.category.trim().toLowerCase() !== "all") {
    andConditions.push({ category: query.category.trim() })
  }

  // AssignedTo filter ("me", "unassigned", or ObjectId)
  if (typeof query.assignedTo === "string" && query.assignedTo.trim() && query.assignedTo.trim().toLowerCase() !== "all") {
    const rawAssigned = query.assignedTo.trim()
    const normalized = rawAssigned.toLowerCase()
    if (normalized === "me") {
      const callerObjId = extractCallerObjectId(user)
      andConditions.push(callerObjId ? { assignedTo: callerObjId } : { _id: null })
    } else if (normalized === "unassigned" || normalized === "null") {
      andConditions.push({ assignedTo: null })
    } else {
      andConditions.push({ assignedTo: toObjectId(rawAssigned, "assignedTo") })
    }
  }

  // LeadId filter
  if (typeof query.leadId === "string" && query.leadId.trim() && query.leadId.trim().toLowerCase() !== "all") {
    andConditions.push({ leadId: toObjectId(query.leadId.trim(), "leadId") })
  }

  // Overdue SLA filter
  if (query.overdueOnly === true || String(query.overdueOnly).toLowerCase() === "true") {
    andConditions.push({
      status: { $in: ["open", "in_progress"] },
      slaDueAt: { $ne: null, $lt: new Date() },
    })
  }

  // Search filter
  if (typeof query.search === "string" && query.search.trim()) {
    const safeRegex = new RegExp(escapeRegex(query.search.trim()), "i")
    andConditions.push({
      $or: [
        { ticketNumber: safeRegex },
        { subject: safeRegex },
        { customerName: safeRegex },
        { customerPhone: safeRegex },
        { customerEmail: safeRegex },
      ],
    })
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1)
  const limit = Math.max(1, Math.min(100, parseInt(query.limit, 10) || 20))
  const skip = (page - 1) * limit

  const mongoFilter = combineConditions(andConditions)

  const [rows, total] = await Promise.all([
    SupportTicket.find(mongoFilter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate("assignedTo", "name email")
      .populate("createdBy", "name email")
      .populate("leadId", "name phone email")
      .populate("teamId", "name")
      .lean(),
    SupportTicket.countDocuments(mongoFilter),
  ])

  const totalPages = total > 0 ? Math.ceil(total / limit) : 0

  return {
    tickets: rows.map(formatTicket),
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
  }
}

async function getTicketStats({ tenantId, workspaceId = null, user }) {
  const baseConditions = await buildScopedFilter({ tenantId, workspaceId, user, action: "view" })
  const now = new Date()
  const startOfToday = getTenantDayStart("Asia/Kolkata")

  const makeFilter = (extra) => combineConditions(extra ? [...baseConditions, extra] : baseConditions)

  const [total, open, in_progress, waiting_customer, resolved, closed, overdue, resolvedToday] =
    await Promise.all([
      SupportTicket.countDocuments(makeFilter()),
      SupportTicket.countDocuments(makeFilter({ status: "open" })),
      SupportTicket.countDocuments(makeFilter({ status: "in_progress" })),
      SupportTicket.countDocuments(makeFilter({ status: "waiting_customer" })),
      SupportTicket.countDocuments(makeFilter({ status: "resolved" })),
      SupportTicket.countDocuments(makeFilter({ status: "closed" })),
      SupportTicket.countDocuments(
        makeFilter({
          status: { $in: ["open", "in_progress"] },
          slaDueAt: { $ne: null, $lt: now },
        }),
      ),
      SupportTicket.countDocuments(makeFilter({ resolvedAt: { $gte: startOfToday } })),
    ])

  return {
    total,
    open,
    in_progress,
    waiting_customer,
    resolved,
    closed,
    overdue,
    resolvedToday,
  }
}

async function findTicketInScopeOrThrow({ tenantId, workspaceId = null, ticketId }) {
  const ticketObjId = toObjectId(ticketId, "ticketId")
  const query = {
    _id: ticketObjId,
    tenantId: tenantId.trim(),
    isDeleted: { $ne: true },
  }
  if (workspaceId) {
    query.workspaceId = toObjectId(workspaceId, "workspaceId")
  }
  const ticket = await SupportTicket.findOne(query)
  if (!ticket) {
    throw createServiceError("Support ticket not found", 404)
  }
  return ticket
}

async function getTicketById({ tenantId, workspaceId = null, user, ticketId }) {
  const ticketObjId = toObjectId(ticketId, "ticketId")
  const query = {
    _id: ticketObjId,
    tenantId: tenantId.trim(),
    isDeleted: { $ne: true },
  }
  if (workspaceId) {
    query.workspaceId = toObjectId(workspaceId, "workspaceId")
  }

  const ticket = await SupportTicket.findOne(query)
    .populate("assignedTo", "name email")
    .populate("createdBy", "name email")
    .populate("leadId", "name phone email")
    .populate("teamId", "name")
    .lean()

  if (!ticket) {
    throw createServiceError("Support ticket not found", 404)
  }

  const access = await checkDirectObjectAccess(user, ticket, "tickets", "view")
  if (!access.allowed) {
    throw createServiceError(access.reason || "Access denied", 403)
  }

  const messages = await TicketMessage.find({
    tenantId: tenantId.trim(),
    ticketId: ticket._id,
  })
    .sort({ createdAt: 1, _id: 1 })
    .populate("senderId", "name email")
    .lean()

  return {
    ticket: formatTicket(ticket),
    messages: messages.map(formatMessage),
  }
}

async function updateTicket({ tenantId, workspaceId = null, user, ticketId, updates = {}, req = null }) {
  const cleanTenantId = tenantId.trim()
  const ticket = await findTicketInScopeOrThrow({ tenantId: cleanTenantId, workspaceId, ticketId })

  const access = await checkDirectObjectAccess(user, ticket, "tickets", "edit")
  if (!access.allowed) {
    throw createServiceError(access.reason || "Access denied", 403)
  }

  const prevSnapshot = {
    subject: ticket.subject,
    description: ticket.description,
    category: ticket.category,
    priority: ticket.priority,
    status: ticket.status,
    assignedTo: ticket.assignedTo ? ticket.assignedTo.toString() : null,
    teamId: ticket.teamId ? ticket.teamId.toString() : null,
    tags: [...(ticket.tags || [])],
  }

  let nextAssignedToId = ticket.assignedTo ? ticket.assignedTo.toString() : null
  let nextTeamId = ticket.teamId ? ticket.teamId.toString() : null
  let assignedToChanged = false
  let teamIdChanged = false
  let assignedUserName = null

  if (Object.prototype.hasOwnProperty.call(updates, "assignedTo")) {
    const rawAssigned = updates.assignedTo
    const candidateStr =
      rawAssigned === null || rawAssigned === "" || rawAssigned === "unassigned"
        ? null
        : toObjectId(rawAssigned, "assignedTo").toString()
    if (candidateStr !== prevSnapshot.assignedTo) {
      assignedToChanged = true
      nextAssignedToId = candidateStr
    }
  }

  if (Object.prototype.hasOwnProperty.call(updates, "teamId")) {
    const rawTeam = updates.teamId
    const candidateTeamStr =
      rawTeam === null || rawTeam === ""
        ? null
        : toObjectId(rawTeam, "teamId").toString()
    if (candidateTeamStr !== prevSnapshot.teamId) {
      teamIdChanged = true
      nextTeamId = candidateTeamStr
    }
  }

  if (assignedToChanged || teamIdChanged) {
    if (!hasPermission(user, "tickets.assign")) {
      throw createServiceError("Permission denied. Missing required permission: 'tickets.assign'", 403)
    }
    if (assignedToChanged) {
      if (nextAssignedToId) {
        const targetUser = await validateTenantAssignee(nextAssignedToId, cleanTenantId)
        ticket.assignedTo = targetUser._id
        assignedUserName = targetUser.name
      } else {
        ticket.assignedTo = null
        assignedUserName = "Unassigned"
      }
    }
    if (teamIdChanged) {
      if (nextTeamId) {
        await validateTenantTeam(nextTeamId, cleanTenantId)
        ticket.teamId = new mongoose.Types.ObjectId(nextTeamId)
      } else {
        ticket.teamId = null
      }
    }
  }

  const changeDescriptions = []

  if (Object.prototype.hasOwnProperty.call(updates, "subject")) {
    const subject = typeof updates.subject === "string" ? updates.subject.trim() : ""
    if (!subject) {
      throw createServiceError("Ticket subject cannot be empty", 400)
    }
    if (subject.length > 200) {
      throw createServiceError("Ticket subject cannot exceed 200 characters", 400)
    }
    if (subject !== ticket.subject) {
      ticket.subject = subject
      changeDescriptions.push("subject updated")
    }
  }

  if (Object.prototype.hasOwnProperty.call(updates, "description")) {
    const desc = typeof updates.description === "string" ? updates.description.trim() : ""
    if (desc !== ticket.description) {
      ticket.description = desc
      changeDescriptions.push("description updated")
    }
  }

  if (Object.prototype.hasOwnProperty.call(updates, "category")) {
    const category = typeof updates.category === "string" ? updates.category.trim() : ""
    if (!category) {
      throw createServiceError("Category cannot be empty", 400)
    }
    if (category !== ticket.category) {
      changeDescriptions.push(`category changed from '${ticket.category}' to '${category}'`)
      ticket.category = category
    }
  }

  let priorityChanged = false
  if (Object.prototype.hasOwnProperty.call(updates, "priority")) {
    const priority = typeof updates.priority === "string" ? updates.priority.trim().toLowerCase() : ""
    if (!TICKET_PRIORITIES.includes(priority)) {
      throw createServiceError(`Invalid priority. Must be one of: ${TICKET_PRIORITIES.join(", ")}`, 400)
    }
    if (priority !== ticket.priority) {
      changeDescriptions.push(`priority changed from '${ticket.priority}' to '${priority}'`)
      ticket.priority = priority
      priorityChanged = true
    }
  }

  let statusChanged = false
  if (Object.prototype.hasOwnProperty.call(updates, "status")) {
    const nextStatus = typeof updates.status === "string" ? updates.status.trim().toLowerCase() : ""
    if (!TICKET_STATUSES.includes(nextStatus)) {
      throw createServiceError(`Invalid status. Must be one of: ${TICKET_STATUSES.join(", ")}`, 400)
    }
    if (nextStatus !== prevSnapshot.status) {
      statusChanged = true
      ticket.status = nextStatus
      changeDescriptions.push(`status changed from '${prevSnapshot.status}' to '${nextStatus}'`)

      const transitionNow = new Date()

      // SLA Pause / Resume lifecycle
      if (
        (prevSnapshot.status === "open" || prevSnapshot.status === "in_progress") &&
        nextStatus === "waiting_customer"
      ) {
        if (!ticket.slaPausedAt) {
          ticket.slaPausedAt = transitionNow
        }
      } else if (
        prevSnapshot.status === "waiting_customer" &&
        (nextStatus === "open" || nextStatus === "in_progress")
      ) {
        if (ticket.slaPausedAt) {
          const pausedMs = Math.max(0, transitionNow.getTime() - new Date(ticket.slaPausedAt).getTime())
          if (ticket.slaDueAt) {
            ticket.slaDueAt = new Date(new Date(ticket.slaDueAt).getTime() + pausedMs)
          }
          ticket.slaPausedAt = null
        }
      } else if (nextStatus === "resolved" || nextStatus === "closed") {
        ticket.slaPausedAt = null
      }

      if (nextStatus === "resolved") {
        if (!ticket.resolvedAt) {
          ticket.resolvedAt = transitionNow
        }
      } else if (nextStatus === "closed") {
        ticket.closedAt = transitionNow
      } else if (
        (nextStatus === "open" || nextStatus === "in_progress") &&
        (prevSnapshot.status === "resolved" || prevSnapshot.status === "closed")
      ) {
        ticket.resolvedAt = null
        ticket.closedAt = null
        ticket.slaPausedAt = null
      }
    }
  }

  // Recalculate SLA deadline when priority changes on an active ticket
  if (priorityChanged && (ticket.status === "open" || ticket.status === "in_progress")) {
    const now = new Date()
    const baseCreatedAt = ticket.createdAt ? new Date(ticket.createdAt) : now
    const recalculatedDueAt = computeInitialSlaDueAt(ticket.priority, baseCreatedAt)
    ticket.slaDueAt = recalculatedDueAt
    if (recalculatedDueAt.getTime() > now.getTime()) {
      ticket.slaBreachedNotified = false
      ticket.slaBreachedAt = null
    }
  }

  if (Object.prototype.hasOwnProperty.call(updates, "tags")) {
    if (!Array.isArray(updates.tags)) {
      throw createServiceError("Tags must be an array of strings", 400)
    }
    const nextTags = Array.from(
      new Set(updates.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim())),
    )
    if (JSON.stringify(nextTags) !== JSON.stringify(prevSnapshot.tags)) {
      ticket.tags = nextTags
      changeDescriptions.push("tags updated")
    }
  }

  if (assignedToChanged) {
    changeDescriptions.push(`assigned to ${assignedUserName}`)
  }
  if (teamIdChanged) {
    changeDescriptions.push(nextTeamId ? "team updated" : "team cleared")
  }

  await ticket.save()

  const callerObjId = extractCallerObjectId(user)
  if (changeDescriptions.length > 0) {
    await TicketMessage.create({
      tenantId: cleanTenantId,
      workspaceId: ticket.workspaceId,
      ticketId: ticket._id,
      senderType: "system",
      senderId: callerObjId,
      senderName: user?.name || "System",
      body: `${user?.name || "System"} updated ticket: ${changeDescriptions.join("; ")}.`,
      isInternalNote: false,
      channel: "system",
    })
  }

  // Non-fatal activity & audit hooks
  if (ticket.leadId && statusChanged && (ticket.status === "resolved" || ticket.status === "closed")) {
    try {
      await activity.record({
        tenantId: cleanTenantId,
        workspaceId: ticket.workspaceId,
        leadId: ticket.leadId,
        type: ticket.status === "closed" ? "ticket.closed" : "ticket.resolved",
        actor: user
          ? {
              id: callerObjId,
              name: user.name || "User",
              email: user.email || "",
              role: user.role || "user",
            }
          : { name: "System", role: "system" },
        payload: {
          ticketId: ticket._id.toString(),
          ticketNumber: ticket.ticketNumber,
          subject: ticket.subject,
          fromStatus: prevSnapshot.status,
          toStatus: ticket.status,
        },
        req,
      })
    } catch (actErr) {
      console.warn("Non-fatal ticket lifecycle activity hook failed:", actErr.message)
    }
  }

  try {
    const afterSnapshot = {
      subject: ticket.subject,
      description: ticket.description,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      assignedTo: ticket.assignedTo ? ticket.assignedTo.toString() : null,
      teamId: ticket.teamId ? ticket.teamId.toString() : null,
      tags: [...(ticket.tags || [])],
    }
    const diff = audit.computeAuditDiff(prevSnapshot, afterSnapshot)
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: assignedToChanged ? audit.AUDIT_ACTIONS.TICKET_ASSIGN : audit.AUDIT_ACTIONS.TICKET_UPDATE,
      entity: "ticket",
      entityId: ticket._id,
      summary: `Updated ticket ${ticket.ticketNumber}${changeDescriptions.length ? `: ${changeDescriptions.join(", ")}` : ""}`,
      details: diff || afterSnapshot,
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal ticket update audit log failed:", auditErr.message)
  }

  const populated = await populateTicketById(ticket._id, cleanTenantId)
  if (assignedToChanged && ticket.assignedTo) {
    await notifyTicketAssigned({
      ticket,
      assigneeId: ticket.assignedTo,
      tenantId: cleanTenantId,
      assignedBy: user,
    })
  }
  return formatTicket(populated || ticket)
}

async function addTicketMessage({ tenantId, workspaceId = null, user, ticketId, payload = {}, req = null }) {
  const cleanTenantId = tenantId.trim()
  const ticket = await findTicketInScopeOrThrow({ tenantId: cleanTenantId, workspaceId, ticketId })

  const access = await checkDirectObjectAccess(user, ticket, "tickets", "edit")
  if (!access.allowed) {
    throw createServiceError(access.reason || "Access denied", 403)
  }

  const rawBody = typeof payload.body === "string" ? payload.body.trim() : ""
  const sanitizedAttachments = await sanitizeAttachments(payload.attachments, cleanTenantId)

  if (!rawBody && sanitizedAttachments.length === 0) {
    throw createServiceError("Message body or at least one attachment is required", 400)
  }

  const isInternalNote = Boolean(payload.isInternalNote)
  const rawDispatch =
    typeof payload.dispatchChannel === "string" && payload.dispatchChannel.trim()
      ? payload.dispatchChannel.trim().toLowerCase()
      : payload.notifyCustomer === true
        ? "email"
        : "none"
  if (!ALLOWED_DISPATCH_CHANNELS.includes(rawDispatch)) {
    throw createServiceError(
      `Invalid dispatchChannel. Must be one of: ${ALLOWED_DISPATCH_CHANNELS.join(", ")}`,
      400,
    )
  }
  const effectiveDispatch = isInternalNote ? "none" : rawDispatch

  const requestedChannel =
    typeof payload.channel === "string" && payload.channel.trim()
      ? payload.channel.trim().toLowerCase()
      : effectiveDispatch === "email"
        ? "email"
        : effectiveDispatch === "whatsapp"
          ? "whatsapp"
          : "crm"
  if (!TICKET_MESSAGE_CHANNELS.includes(requestedChannel)) {
    throw createServiceError(`Invalid channel. Must be one of: ${TICKET_MESSAGE_CHANNELS.join(", ")}`, 400)
  }
  const channel = requestedChannel

  const callerObjId = extractCallerObjectId(user)
  const baseMetadata = payload.metadata && typeof payload.metadata === "object" ? { ...payload.metadata } : {}

  const message = await TicketMessage.create({
    tenantId: cleanTenantId,
    workspaceId: ticket.workspaceId,
    ticketId: ticket._id,
    senderType: "agent",
    senderId: callerObjId,
    senderName: user?.name || "Agent",
    body: rawBody || "[Attachment]",
    isInternalNote,
    channel,
    attachments: sanitizedAttachments,
    metadata: baseMetadata,
  })

  if (!isInternalNote && !ticket.firstResponseAt) {
    ticket.firstResponseAt = new Date()
  }
  ticket.updatedAt = new Date()
  await ticket.save()

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.TICKET_REPLY,
      entity: "ticket",
      entityId: ticket._id,
      summary: `${isInternalNote ? "Added internal note" : "Replied"} on ticket ${ticket.ticketNumber}`,
      details: {
        messageId: message._id.toString(),
        isInternalNote,
        channel,
        dispatchChannel: effectiveDispatch,
        attachmentsCount: sanitizedAttachments.length,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal ticket message audit log failed:", auditErr.message)
  }

  let deliveryMeta = null
  if (!isInternalNote && effectiveDispatch === "email") {
    const dispatchedAt = new Date()
    if (!isValidEmailAddress(ticket.customerEmail)) {
      deliveryMeta = { channel: "email", status: "skipped_unconfigured", at: dispatchedAt }
    } else {
      const customerGreeting = ticket.customerName || "Customer"
      const emailRes = await sendTenantSmtpEmailIfConfigured({
        tenantId: cleanTenantId,
        to: ticket.customerEmail,
        subject: `[#${ticket.ticketNumber}] ${ticket.subject}`,
        body: [
          `Hi ${customerGreeting},`,
          "",
          rawBody || "A new attachment has been added to your support ticket.",
          "",
          `Ticket: #${ticket.ticketNumber} — ${ticket.subject}`,
        ].join("\n"),
      })
      deliveryMeta = {
        channel: "email",
        status: emailRes.sent
          ? "sent"
          : emailRes.reason === "smtp_not_configured" || emailRes.reason === "missing_params"
            ? "skipped_unconfigured"
            : "failed",
        at: dispatchedAt,
      }
    }
  } else if (!isInternalNote && effectiveDispatch === "whatsapp") {
    const dispatchedAt = new Date()
    if (!ticket.customerPhone) {
      deliveryMeta = { channel: "whatsapp", status: "skipped_unconfigured", at: dispatchedAt }
    } else {
      const waRes = await sendTenantWhatsAppIfConfigured({
        tenantId: cleanTenantId,
        ticket,
        phone: ticket.customerPhone,
        text: rawBody || "A new attachment has been added to your support ticket.",
        user,
      })
      deliveryMeta = {
        channel: "whatsapp",
        status: ["sent", "skipped_unconfigured", "failed"].includes(waRes.status)
          ? waRes.status
          : "skipped_unconfigured",
        at: dispatchedAt,
      }
    }
  }

  if (deliveryMeta) {
    try {
      await TicketMessage.updateOne(
        { _id: message._id, tenantId: cleanTenantId },
        { $set: { "metadata.delivery": deliveryMeta } },
      ).setOptions({ skipTenantFilter: true })
    } catch (metaErr) {
      console.warn("Non-fatal ticket delivery metadata save error:", metaErr.message)
    }
  }

  const populatedMsg = await TicketMessage.findOne({ _id: message._id, tenantId: cleanTenantId })
    .populate("senderId", "name email")
    .lean()
  if (deliveryMeta && populatedMsg) {
    populatedMsg.metadata = { ...(populatedMsg.metadata || {}), delivery: deliveryMeta }
  }
  const populatedTicket = await populateTicketById(ticket._id, cleanTenantId)

  return {
    message: formatMessage(populatedMsg || message),
    ticket: formatTicket(populatedTicket || ticket),
  }
}

async function deleteTicket({ tenantId, workspaceId = null, user, ticketId, req = null }) {
  const cleanTenantId = tenantId.trim()
  const ticket = await findTicketInScopeOrThrow({ tenantId: cleanTenantId, workspaceId, ticketId })

  const access = await checkDirectObjectAccess(user, ticket, "tickets", "delete")
  if (!access.allowed) {
    throw createServiceError(access.reason || "Access denied", 403)
  }

  const callerObjId = extractCallerObjectId(user)
  const now = new Date()
  ticket.isDeleted = true
  ticket.deletedAt = now
  ticket.deletedBy = callerObjId
  await ticket.save()

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.TICKET_DELETE,
      entity: "ticket",
      entityId: ticket._id,
      summary: `Soft-deleted support ticket ${ticket.ticketNumber}: ${ticket.subject}`,
      details: {
        ticketNumber: ticket.ticketNumber,
        subject: ticket.subject,
        deletedAt: now.toISOString(),
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal ticket delete audit log failed:", auditErr.message)
  }

  return {
    id: ticket._id.toString(),
    ticketNumber: ticket.ticketNumber,
    isDeleted: true,
    deletedAt: now,
  }
}

/**
 * Resolves tenantId (and optional workspaceId) strictly from custom domain or active Account slug.
 * Never trusts raw tenantId supplied in public payloads.
 */
async function resolvePublicSupportTenant({
  host = "",
  forwardedHost = "",
  origin = "",
  tenantSlug = "",
  workspaceSlug = "",
} = {}) {
  const hostCandidates = [forwardedHost, host, origin]
  for (const rawCandidate of hostCandidates) {
    const cleanHost = sanitizeHostname(rawCandidate)
    if (!cleanHost || isPlatformDomain(cleanHost)) continue

    const domainAccount = await getAccountByCustomDomainCached(cleanHost)
    if (domainAccount && domainAccount.status === "active") {
      return {
        tenantId: domainAccount.accountId,
        workspaceId: domainAccount.boundWorkspace?._id || null,
        resolvedBy: "custom_domain",
        host: cleanHost,
        branding: {
          displayName:
            domainAccount.boundWorkspace?.branding?.displayName ||
            domainAccount.boundWorkspace?.name ||
            domainAccount.displayName ||
            domainAccount.companyName ||
            "Support",
          companyName: domainAccount.companyName || domainAccount.displayName || "Support",
          logoUrl: domainAccount.boundWorkspace?.branding?.logoUrl || domainAccount.logoUrl || "",
          primaryColor:
            domainAccount.boundWorkspace?.branding?.primaryColor ||
            domainAccount.primaryColor ||
            "#4f46e5",
          slug: domainAccount.boundWorkspace?.slug || domainAccount.slug || "",
        },
      }
    }
  }

  const cleanSlug = typeof tenantSlug === "string" ? tenantSlug.trim().toLowerCase() : ""
  if (!cleanSlug) return null

  const slugAccount = await Account.findOne({
    slug: cleanSlug,
    status: "active",
  }).lean()
  if (!slugAccount) return null

  let boundWorkspace = null
  const cleanWsSlug = typeof workspaceSlug === "string" ? workspaceSlug.trim().toLowerCase() : ""
  if (cleanWsSlug) {
    boundWorkspace = await Workspace.findOne({
      tenantId: slugAccount.accountId,
      slug: cleanWsSlug,
      status: "active",
      isSystemManaged: { $ne: true },
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
  }

  return {
    tenantId: slugAccount.accountId,
    workspaceId: boundWorkspace?._id || null,
    resolvedBy: "slug",
    host: "",
    branding: {
      displayName:
        boundWorkspace?.branding?.displayName ||
        boundWorkspace?.name ||
        slugAccount.displayName ||
        slugAccount.companyName ||
        "Support",
      companyName: slugAccount.companyName || slugAccount.displayName || "Support",
      logoUrl: boundWorkspace?.branding?.logoUrl || slugAccount.logoUrl || "",
      primaryColor:
        boundWorkspace?.branding?.primaryColor ||
        slugAccount.primaryColor ||
        "#4f46e5",
      slug: boundWorkspace?.slug || slugAccount.slug || cleanSlug,
    },
  }
}

async function createPublicSupportTicket({
  host = "",
  forwardedHost = "",
  origin = "",
  body = {},
  req = null,
} = {}) {
  const honeypotValue = body?.website || body?.honeypot || ""
  if (typeof honeypotValue === "string" && honeypotValue.trim().length > 0) {
    return {
      honeypotTriggered: true,
      success: true,
      message: "Thank you for contacting support.",
    }
  }

  const resolved = await resolvePublicSupportTenant({
    host,
    forwardedHost,
    origin,
    tenantSlug: body?.tenantSlug || body?.slug || req?.query?.tenantSlug || req?.query?.slug || req?.query?.tenant || "",
    workspaceSlug: body?.workspaceSlug || req?.query?.workspace || req?.query?.ws || "",
  })

  if (!resolved || !resolved.tenantId) {
    throw createServiceError("Support portal not found", 404, "SUPPORT_PORTAL_NOT_FOUND")
  }

  const customerName = typeof body?.customerName === "string" ? body.customerName.trim() : ""
  if (!customerName || customerName.length > 120) {
    throw createServiceError("Your name is required (max 120 characters)", 400)
  }

  const customerPhone = typeof body?.customerPhone === "string" ? body.customerPhone.trim() : ""
  const customerEmail =
    typeof body?.customerEmail === "string" ? body.customerEmail.trim().toLowerCase() : ""

  const phoneDigits = customerPhone.replace(/\D/g, "")
  const hasPhone = phoneDigits.length >= 5
  const hasEmail = Boolean(customerEmail && isValidEmailAddress(customerEmail))

  if (customerEmail && !isValidEmailAddress(customerEmail)) {
    throw createServiceError("Please provide a valid email address", 400)
  }
  if (!hasPhone && !hasEmail) {
    throw createServiceError("Please provide at least a valid phone number or email address", 400)
  }

  const subject = typeof body?.subject === "string" ? body.subject.trim() : ""
  if (subject.length < 3 || subject.length > 200) {
    throw createServiceError("Subject must be between 3 and 200 characters", 400)
  }

  const description = typeof body?.description === "string" ? body.description.trim() : ""
  if (!description || description.length > 5000) {
    throw createServiceError("Description is required (max 5000 characters)", 400)
  }

  const category =
    typeof body?.category === "string" && body.category.trim() ? body.category.trim() : "general"

  const normalizedPhone = hasPhone ? normalizePhoneE164(customerPhone, "+91") : ""

  return runWithTenantContext(
    {
      tenantId: resolved.tenantId,
      workspaceId: resolved.workspaceId || null,
      mode: resolved.workspaceId ? "single_workspace" : "standalone",
      isSuperAdmin: false,
    },
    async () => {
      const orMatches = []
      if (normalizedPhone) {
        orMatches.push({ phoneNormalized: normalizedPhone })
      }
      if (hasPhone) {
        orMatches.push({ phone: customerPhone })
      }
      if (hasEmail) {
        orMatches.push({ email: customerEmail })
      }

      let matchedLead = null
      if (orMatches.length > 0) {
        const leadQuery = {
          tenantId: resolved.tenantId,
          deletedAt: null,
          $or: orMatches,
        }
        if (resolved.workspaceId) {
          leadQuery.workspaceId = resolved.workspaceId
        }
        matchedLead = await Lead.findOne(leadQuery).select("_id").lean()
      }

      const createdTicket = await createTicket({
        tenantId: resolved.tenantId,
        workspaceId: resolved.workspaceId || null,
        user: null,
        payload: {
          subject,
          description,
          category,
          priority: "medium",
          source: "public_form",
          leadId: matchedLead ? matchedLead._id.toString() : null,
          customerName,
          customerPhone: normalizedPhone || customerPhone,
          customerEmail,
          autoAssign: true,
          metadata: {
            publicSubmission: true,
            resolvedBy: resolved.resolvedBy,
          },
        },
        req,
      })

      return {
        success: true,
        ticketNumber: createdTicket.ticketNumber,
        message: "Your support request has been submitted.",
      }
    },
  )
}

module.exports = {
  SLA_HOURS_BY_PRIORITY,
  createTicket,
  listTickets,
  getTicketStats,
  getTicketById,
  updateTicket,
  addTicketMessage,
  deleteTicket,
  notifyTicketAssigned,
  sendTenantSmtpEmailIfConfigured,
  sendTenantWhatsAppIfConfigured,
  resolvePublicSupportTenant,
  createPublicSupportTicket,
}
