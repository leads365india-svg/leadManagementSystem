const SupportTicket = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const User = require("../models/User")
const pushNotificationService = require("./pushNotificationService")
const { sendTenantSmtpEmailIfConfigured } = require("./ticketService")

let isRunning = false

async function resolveBreachRecipient(ticket, tenantAdminCache) {
  const cleanTenantId = String(ticket.tenantId || "").trim()

  if (ticket.assignedTo) {
    try {
      const assignedUser = await User.findOne({
        _id: ticket.assignedTo,
        tenantId: cleanTenantId,
      })
        .select("_id name email status isActive")
        .lean()

      if (assignedUser && assignedUser.status !== "suspended" && assignedUser.isActive !== false) {
        return assignedUser
      }
      // Still return bare ID so device push lookup is attempted if user record is minimal
      return { _id: ticket.assignedTo, name: "Assigned Agent", email: "" }
    } catch (err) {
      return { _id: ticket.assignedTo, name: "Assigned Agent", email: "" }
    }
  }

  if (!cleanTenantId) return null

  if (tenantAdminCache.has(cleanTenantId)) {
    return tenantAdminCache.get(cleanTenantId)
  }

  let adminUser = null
  try {
    adminUser = await User.findOne({
      tenantId: cleanTenantId,
      role: "account_admin",
      status: "active",
      isActive: { $ne: false },
    })
      .sort({ createdAt: 1 })
      .select("_id name email")
      .lean()
  } catch (err) {
    adminUser = null
  }

  tenantAdminCache.set(cleanTenantId, adminUser)
  return adminUser
}

async function dispatchBreachAlerts(ticket, tenantAdminCache) {
  try {
    const recipient = await resolveBreachRecipient(ticket, tenantAdminCache)
    if (!recipient || !recipient._id) return

    const agentId = recipient._id.toString()

    await pushNotificationService.sendTicketSlaBreachedNotification({
      ticket,
      agentId,
      tenantId: ticket.tenantId,
    })

    if (recipient.email) {
      const slaDueStr = ticket.slaDueAt ? new Date(ticket.slaDueAt).toISOString() : "N/A"
      await sendTenantSmtpEmailIfConfigured({
        tenantId: ticket.tenantId,
        to: recipient.email,
        subject: `[SLA Breached] Ticket #${ticket.ticketNumber}: ${ticket.subject}`,
        body: [
          `Hello ${recipient.name || "Team"},`,
          "",
          `Support ticket #${ticket.ticketNumber} has breached its SLA deadline.`,
          `Subject: ${ticket.subject}`,
          `Priority: ${ticket.priority}`,
          `Status: ${ticket.status}`,
          `SLA Due At: ${slaDueStr}`,
          "",
          "Please review and follow up immediately in Leads-365 CRM.",
        ].join("\n"),
      })
    }
  } catch (err) {
    console.warn(
      `[TicketSlaMonitor] Non-fatal breach alert failure for ticket ${ticket?._id}:`,
      err.message,
    )
  }
}

/**
 * Bounded batch scanner for overdue support tickets.
 * Safe for Render 512MB instances and multi-worker deployments via atomic claims.
 */
async function scanAndNotifyBreachedTickets({ now = new Date(), batchSize = 100 } = {}) {
  if (isRunning) {
    return {
      skipped: true,
      reason: "SLA scan already in progress",
      scanned: 0,
      breachedCount: 0,
      ticketIds: [],
    }
  }

  isRunning = true
  const scanNow = now instanceof Date ? now : new Date(now)
  const effectiveBatchSize = Math.min(Math.max(1, Number(batchSize) || 100), 200)
  const breachedTicketIds = []
  let scannedCount = 0

  try {
    const candidates = await SupportTicket.find({
      isDeleted: { $ne: true },
      status: { $in: ["open", "in_progress"] },
      slaPausedAt: null,
      slaDueAt: { $ne: null, $lte: scanNow },
      slaBreachedNotified: { $ne: true },
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id")
      .sort({ slaDueAt: 1 })
      .limit(effectiveBatchSize)
      .lean()

    scannedCount = candidates.length
    if (candidates.length === 0) {
      return {
        scanned: 0,
        breachedCount: 0,
        ticketIds: [],
      }
    }

    const tenantAdminCache = new Map()

    for (const candidate of candidates) {
      const claimed = await SupportTicket.findOneAndUpdate(
        {
          _id: candidate._id,
          isDeleted: { $ne: true },
          status: { $in: ["open", "in_progress"] },
          slaPausedAt: null,
          slaDueAt: { $ne: null, $lte: scanNow },
          slaBreachedNotified: { $ne: true },
        },
        {
          $set: {
            slaBreachedNotified: true,
            slaBreachedAt: scanNow,
          },
        },
        { new: true },
      )
        .setOptions({ skipTenantFilter: true })
        .lean()

      if (!claimed) {
        continue
      }

      breachedTicketIds.push(claimed._id.toString())

      try {
        await new TicketMessage({
          tenantId: claimed.tenantId,
          workspaceId: claimed.workspaceId || null,
          ticketId: claimed._id,
          senderType: "system",
          senderId: null,
          senderName: "SLA Monitor",
          body: "SLA breached — ticket is overdue",
          isInternalNote: false,
          channel: "system",
        }).save({ skipTenantFilter: true })
      } catch (msgErr) {
        console.warn(
          `[TicketSlaMonitor] Non-fatal system message error for ticket ${claimed._id}:`,
          msgErr.message,
        )
      }

      await dispatchBreachAlerts(claimed, tenantAdminCache)
    }

    return {
      scanned: scannedCount,
      breachedCount: breachedTicketIds.length,
      ticketIds: breachedTicketIds,
    }
  } catch (err) {
    console.error("[TicketSlaMonitor] Error scanning SLA breaches:", err.message)
    return {
      scanned: scannedCount,
      breachedCount: breachedTicketIds.length,
      ticketIds: breachedTicketIds,
      error: err.message,
    }
  } finally {
    isRunning = false
  }
}

module.exports = {
  scanAndNotifyBreachedTickets,
}
