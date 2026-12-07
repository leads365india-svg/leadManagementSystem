const mongoose = require("mongoose")
const Device = require("../models/Device")

/**
 * Phase 10: Push Notification Service for Lead Assignment and Reassignment
 */

// In-memory record of dispatched notifications for audit and testing
const dispatchedHistory = []

let firebaseAdmin = null
let isFirebaseInitialized = false

// Try to safely load firebase-admin if configured
try {
  const admin = require("firebase-admin")
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    })
    firebaseAdmin = admin
    isFirebaseInitialized = true
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    admin.initializeApp()
    firebaseAdmin = admin
    isFirebaseInitialized = true
  }
} catch (e) {
  // Graceful fallback when firebase-admin package or credentials are not yet configured
  firebaseAdmin = null
  isFirebaseInitialized = false
}

/**
 * Send lead assigned push notification to the assigned agent's active devices
 */
const sendLeadAssignedNotification = async ({ lead, agentId, tenantId }) => {
  try {
    if (!lead || !agentId || agentId === "unassigned") return null

    let tokens = []
    if (mongoose.Types.ObjectId.isValid(agentId)) {
      const query = {
        userId: agentId,
        status: "ACTIVE",
        fcmToken: { $ne: null, $exists: true },
      }
      if (tenantId) query.tenantId = tenantId

      const devices = await Device.find(query).lean()
      tokens = devices.map((d) => d.fcmToken).filter(Boolean)
    }

    const payload = {
      notification: {
        title: "New Lead Assigned",
        body: `${lead.name || "New Lead"} - ${lead.status || "New"}`,
      },
      data: {
        eventType: "LEAD_ASSIGNED",
        leadId: lead._id ? lead._id.toString() : String(lead.id || ""),
        name: lead.name || "",
        phone: lead.phone || "",
        status: lead.status || "New",
        notes: lead.message || (lead.metadata && lead.metadata.notes) || "",
        assignedAt: String(Date.now()),
      },
    }

    const record = {
      type: "LEAD_ASSIGNED",
      agentId,
      tenantId,
      leadId: payload.data.leadId,
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error("Error sending lead assigned push:", error.message)
    return null
  }
}

/**
 * Send lead reassigned-away push notification to the previous agent's devices
 */
const sendLeadReassignedAwayNotification = async ({ leadId, previousAgentId, tenantId }) => {
  try {
    if (!leadId || !previousAgentId || previousAgentId === "unassigned") return null

    const query = {
      userId: previousAgentId,
      status: "ACTIVE",
      fcmToken: { $ne: null, $exists: true },
    }
    if (tenantId) query.tenantId = tenantId

    const devices = await Device.find(query).lean()
    const tokens = devices.map((d) => d.fcmToken).filter(Boolean)

    const payload = {
      notification: {
        title: "Lead Reassigned",
        body: "A lead was reassigned away from your queue",
      },
      data: {
        eventType: "LEAD_REASSIGNED_AWAY",
        leadId: String(leadId),
        timestamp: String(Date.now()),
      },
    }

    const record = {
      type: "LEAD_REASSIGNED_AWAY",
      agentId: previousAgentId,
      tenantId,
      leadId: String(leadId),
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error("Error sending lead reassigned away push:", error.message)
    return null
  }
}

/**
 * Send AI callback scheduled push notification to the assigned agent's devices
 */
const sendCallbackScheduledNotification = async ({ followUp, lead, agentId, tenantId }) => {
  try {
    if (!followUp || !agentId || agentId === "unassigned") return null

    let tokens = []
    if (mongoose.Types.ObjectId.isValid(agentId)) {
      const query = {
        userId: agentId,
        status: "ACTIVE",
        fcmToken: { $ne: null, $exists: true },
      }
      if (tenantId) query.tenantId = tenantId

      const devices = await Device.find(query).lean()
      tokens = devices.map((d) => d.fcmToken).filter(Boolean)
    }

    const customerName = (lead && lead.name) || followUp.customerName || "Customer"
    const customerPhone = (lead && lead.phone) || followUp.customerPhone || ""
    const scheduledTimeStr = followUp.scheduledAt ? new Date(followUp.scheduledAt).toISOString() : ""

    const isAgentCall = followUp.callbackDirection === "AGENT_CALLBACK" || followUp.direction === "OUTBOUND"
    const actionText = isAgentCall ? `Call ${customerName}` : (followUp.taskAction || `Follow up with ${customerName}`)
    const notifTitle = isAgentCall ? `Call ${customerName}` : `AI Callback: ${customerName}`
    const notifBody = `${actionText} at ${followUp.scheduledAt ? new Date(followUp.scheduledAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "agreed time"}${followUp.callbackReason ? ` • ${followUp.callbackReason}` : ""}`

    const payload = {
      notification: {
        title: notifTitle,
        body: notifBody,
      },
      data: {
        eventType: "EVENT_CALLBACK_SCHEDULED",
        type: "EVENT_CALLBACK_SCHEDULED",
        followUpId: followUp._id ? followUp._id.toString() : String(followUp.id || ""),
        leadId: lead && (lead._id || lead.id) ? (lead._id || lead.id).toString() : "",
        leadName: customerName,
        name: customerName,
        phone: customerPhone,
        leadPhone: customerPhone,
        status: (lead && lead.status) || "Engaged",
        notes: followUp.notes || followUp.callbackReason || "",
        title: followUp.title || `Call ${customerName}`,
        callbackDirection: followUp.callbackDirection || (isAgentCall ? "AGENT_CALLBACK" : "EXPECTED_CUSTOMER_CALLBACK"),
        direction: followUp.direction || (isAgentCall ? "OUTBOUND" : "INBOUND"),
        taskAction: followUp.taskAction || (isAgentCall ? "Call customer" : "Check whether the customer called"),
        scheduledAt: scheduledTimeStr,
        callbackAt: scheduledTimeStr,
        callbackTimezone: followUp.callbackTimezone || "Asia/Kolkata",
        productContext: followUp.productContext || "",
        scheduledTimestamp: String(Date.now()),
      },
    }

    const record = {
      type: "EVENT_CALLBACK_SCHEDULED",
      agentId,
      tenantId,
      followUpId: payload.data.followUpId,
      leadId: payload.data.leadId,
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error("Error sending callback scheduled push:", error.message)
    return null
  }
}

/**
 * Send callback reminder (5 minutes before or due now) push notification
 */
const sendCallbackReminderNotification = async ({ followUp, lead, agentId, tenantId, reminderType = "5_MINUTES_BEFORE" }) => {
  try {
    if (!followUp || !agentId || agentId === "unassigned") return null

    let tokens = []
    if (mongoose.Types.ObjectId.isValid(agentId)) {
      const query = {
        userId: agentId,
        status: "ACTIVE",
        fcmToken: { $ne: null, $exists: true },
      }
      if (tenantId) query.tenantId = tenantId

      const devices = await Device.find(query).lean()
      tokens = devices.map((d) => d.fcmToken).filter(Boolean)
    }

    const customerName = (lead && lead.name) || followUp.customerName || "Customer"
    const customerPhone = (lead && lead.phone) || followUp.customerPhone || ""
    const isDueNow = reminderType === "DUE_NOW"
    const isOverdue = reminderType === "OVERDUE"
    let eventType = "EVENT_CALLBACK_REMINDER"
    let notificationTitle = `Upcoming Callback in 5 mins: ${customerName}`

    if (isDueNow) {
      eventType = "EVENT_CALLBACK_DUE"
      notificationTitle = `Callback Due Now: ${customerName}`
    } else if (isOverdue) {
      eventType = "EVENT_CALLBACK_OVERDUE"
      notificationTitle = `Overdue Follow-up: ${customerName}`
    }

    const isAgentCall = followUp.callbackDirection === "AGENT_CALLBACK" || followUp.direction === "OUTBOUND"
    const taskAction = followUp.taskAction || (isAgentCall ? "Call customer" : "Follow up with customer")
    const notificationBody = `${customerPhone ? customerPhone + " • " : ""}${followUp.callbackReason || followUp.title || "Scheduled Follow-up"}`

    const payload = {
      notification: {
        title: notificationTitle,
        body: notificationBody,
      },
      data: {
        eventType,
        type: eventType,
        reminderType,
        followUpId: followUp._id ? followUp._id.toString() : String(followUp.id || ""),
        leadId: lead && (lead._id || lead.id) ? (lead._id || lead.id).toString() : "",
        leadName: customerName,
        name: customerName,
        phone: customerPhone,
        leadPhone: customerPhone,
        title: followUp.title || `Callback: ${customerName}`,
        notes: followUp.notes || followUp.callbackReason || "",
        callbackDirection: followUp.callbackDirection || (isAgentCall ? "AGENT_CALLBACK" : "EXPECTED_CUSTOMER_CALLBACK"),
        direction: followUp.direction || (isAgentCall ? "OUTBOUND" : "INBOUND"),
        taskAction,
        directionDescription: followUp.directionDescription || "",
        scheduledAt: followUp.scheduledAt ? new Date(followUp.scheduledAt).toISOString() : "",
        callbackAt: followUp.callbackAt ? new Date(followUp.callbackAt).toISOString() : "",
        callbackTimezone: followUp.callbackTimezone || "Asia/Kolkata",
        productContext: followUp.productContext || "",
        timestamp: String(Date.now()),
      },
    }

    const record = {
      type: eventType,
      agentId,
      tenantId,
      followUpId: payload.data.followUpId,
      leadId: payload.data.leadId,
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error("Error sending callback reminder push:", error.message)
    return null
  }
}

/**
 * Send callback rescheduled push notification
 */
const sendCallbackRescheduledNotification = async ({ followUp, lead, agentId, tenantId }) => {
  try {
    if (!followUp || !agentId || agentId === "unassigned") return null

    let tokens = []
    if (mongoose.Types.ObjectId.isValid(agentId)) {
      const query = {
        userId: agentId,
        status: "ACTIVE",
        fcmToken: { $ne: null, $exists: true },
      }
      if (tenantId) query.tenantId = tenantId

      const devices = await Device.find(query).lean()
      tokens = devices.map((d) => d.fcmToken).filter(Boolean)
    }

    const customerName = (lead && lead.name) || followUp.customerName || "Customer"
    const customerPhone = (lead && lead.phone) || followUp.customerPhone || ""

    const payload = {
      notification: {
        title: `Callback Rescheduled: ${customerName}`,
        body: `Updated to ${followUp.scheduledAt ? new Date(followUp.scheduledAt).toLocaleString() : "new time"}`,
      },
      data: {
        eventType: "EVENT_CALLBACK_RESCHEDULED",
        type: "EVENT_CALLBACK_RESCHEDULED",
        followUpId: followUp._id ? followUp._id.toString() : String(followUp.id || ""),
        leadId: lead && (lead._id || lead.id) ? (lead._id || lead.id).toString() : "",
        leadName: customerName,
        name: customerName,
        phone: customerPhone,
        leadPhone: customerPhone,
        title: followUp.title || `AI Callback: ${customerName}`,
        notes: followUp.notes || followUp.callbackReason || "",
        scheduledAt: followUp.scheduledAt ? new Date(followUp.scheduledAt).toISOString() : "",
        timestamp: String(Date.now()),
      },
    }

    const record = {
      type: "EVENT_CALLBACK_RESCHEDULED",
      agentId,
      tenantId,
      followUpId: payload.data.followUpId,
      leadId: payload.data.leadId,
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error("Error sending callback rescheduled push:", error.message)
    return null
  }
}

const getDispatchedHistory = () => [...dispatchedHistory]
const clearDispatchedHistory = () => {
  dispatchedHistory.length = 0
}

const isConfigured = () => isFirebaseInitialized

async function dispatchTicketNotification({
  eventType,
  title,
  body,
  data = {},
  ticket,
  agentId,
  tenantId,
}) {
  try {
    if (!ticket || !agentId || agentId === "unassigned") return null

    let tokens = []
    if (mongoose.Types.ObjectId.isValid(agentId)) {
      const query = {
        userId: agentId,
        status: "ACTIVE",
        fcmToken: { $ne: null, $exists: true },
      }
      if (tenantId) query.tenantId = tenantId

      const devices = await Device.find(query)
        .setOptions({ skipTenantFilter: true })
        .lean()
      tokens = devices.map((d) => d.fcmToken).filter(Boolean)
    }

    const ticketIdStr = ticket._id ? ticket._id.toString() : String(ticket.id || "")
    const payload = {
      notification: {
        title,
        body,
      },
      data: {
        eventType,
        type: eventType,
        ticketId: ticketIdStr,
        ticketNumber: String(ticket.ticketNumber || ""),
        subject: String(ticket.subject || ""),
        priority: String(ticket.priority || "medium"),
        status: String(ticket.status || "open"),
        timestamp: String(Date.now()),
        ...data,
      },
    }

    const record = {
      type: eventType,
      agentId: String(agentId),
      tenantId: tenantId || ticket.tenantId || null,
      ticketId: ticketIdStr,
      ticketNumber: ticket.ticketNumber || "",
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error(`Error sending ticket notification (${eventType}):`, error.message)
    return null
  }
}

const sendTicketAssignedNotification = async ({ ticket, agentId, tenantId, assignedBy = null }) => {
  if (!ticket) return null
  const ticketNum = ticket.ticketNumber || ""
  return dispatchTicketNotification({
    eventType: "TICKET_ASSIGNED",
    title: `Ticket #${ticketNum} assigned to you`,
    body: `${ticket.subject || "Support Ticket"} (${ticket.priority || "medium"})`,
    data: {
      assignedBy: assignedBy ? String(assignedBy) : "",
    },
    ticket,
    agentId,
    tenantId,
  })
}

const sendTicketSlaBreachedNotification = async ({ ticket, agentId, tenantId }) => {
  if (!ticket) return null
  const ticketNum = ticket.ticketNumber || ""
  return dispatchTicketNotification({
    eventType: "TICKET_SLA_BREACHED",
    title: `SLA Breached: Ticket #${ticketNum}`,
    body: `Overdue ${ticket.priority || "medium"} ticket: ${ticket.subject || "Support Ticket"}`,
    data: {
      slaDueAt: ticket.slaDueAt ? new Date(ticket.slaDueAt).toISOString() : "",
    },
    ticket,
    agentId,
    tenantId,
  })
}

const sendLowStockAlertNotification = async ({ products = [], agentId, tenantId }) => {
  try {
    if (!Array.isArray(products) || products.length === 0 || !agentId) return null

    let tokens = []
    if (mongoose.Types.ObjectId.isValid(agentId)) {
      const query = {
        userId: agentId,
        status: "ACTIVE",
        fcmToken: { $ne: null, $exists: true },
      }
      if (tenantId) query.tenantId = tenantId

      const devices = await Device.find(query)
        .setOptions({ skipTenantFilter: true })
        .lean()
      tokens = devices.map((d) => d.fcmToken).filter(Boolean)
    }

    const count = products.length
    const sampleNames = products
      .slice(0, 3)
      .map((p) => `${p.name || "Product"} (${p.stockQty ?? 0})`)
      .join(", ")

    const title = `Low Stock Alert: ${count} product(s) at or below reorder level`
    const body =
      count > 3 ? `${sampleNames} and ${count - 3} more` : sampleNames

    const payload = {
      notification: {
        title,
        body,
      },
      data: {
        eventType: "INVENTORY_LOW_STOCK",
        type: "INVENTORY_LOW_STOCK",
        count: String(count),
        productIds: products.map((p) => String(p._id || p.id || "")).filter(Boolean).join(","),
        timestamp: String(Date.now()),
      },
    }

    const record = {
      type: "INVENTORY_LOW_STOCK",
      agentId: String(agentId),
      tenantId: tenantId || null,
      count,
      deviceCount: tokens.length,
      tokens,
      payload,
      timestamp: Date.now(),
      sentViaFirebase: false,
    }

    if (isFirebaseInitialized && firebaseAdmin && tokens.length > 0) {
      try {
        await firebaseAdmin.messaging().sendEachForMulticast({
          tokens,
          notification: payload.notification,
          data: payload.data,
        })
        record.sentViaFirebase = true
      } catch (err) {
        record.firebaseError = err.message
      }
    }

    dispatchedHistory.push(record)
    if (dispatchedHistory.length > 100) dispatchedHistory.shift()
    return record
  } catch (error) {
    console.error("Error sending low-stock push notification:", error.message)
    return null
  }
}

module.exports = {
  sendLeadAssignedNotification,
  sendLeadReassignedAwayNotification,
  sendCallbackScheduledNotification,
  sendCallbackReminderNotification,
  sendCallbackRescheduledNotification,
  sendTicketAssignedNotification,
  sendTicketSlaBreachedNotification,
  sendLowStockAlertNotification,
  getDispatchedHistory,
  clearDispatchedHistory,
  isConfigured,
}
