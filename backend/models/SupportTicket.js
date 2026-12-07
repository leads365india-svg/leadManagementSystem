const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const TICKET_PRIORITIES = ["low", "medium", "high", "urgent"]
const TICKET_STATUSES = ["open", "in_progress", "waiting_customer", "resolved", "closed"]
const TICKET_SOURCES = ["manual", "lead_drawer", "whatsapp", "call", "email", "public_form"]

const supportTicketSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      trim: true,
      index: true,
    },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      default: null,
      index: true,
    },
    ticketNumber: {
      type: String,
      required: [true, "Ticket number is required"],
      trim: true,
      uppercase: true,
    },
    subject: {
      type: String,
      required: [true, "Subject is required"],
      trim: true,
      maxlength: [200, "Subject cannot exceed 200 characters"],
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    category: {
      type: String,
      default: "general",
      trim: true,
    },
    priority: {
      type: String,
      enum: {
        values: TICKET_PRIORITIES,
        message: "Invalid priority: `{VALUE}`",
      },
      default: "medium",
    },
    status: {
      type: String,
      enum: {
        values: TICKET_STATUSES,
        message: "Invalid status: `{VALUE}`",
      },
      default: "open",
    },
    source: {
      type: String,
      enum: {
        values: TICKET_SOURCES,
        message: "Invalid source: `{VALUE}`",
      },
      default: "manual",
    },
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      default: null,
    },
    callId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Call",
      default: null,
    },
    customerName: {
      type: String,
      trim: true,
      default: "",
    },
    customerPhone: {
      type: String,
      trim: true,
      default: "",
    },
    customerEmail: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Team",
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    firstResponseAt: {
      type: Date,
      default: null,
    },
    slaDueAt: {
      type: Date,
      default: null,
    },
    slaPausedAt: {
      type: Date,
      default: null,
    },
    slaBreachedAt: {
      type: Date,
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    closedAt: {
      type: Date,
      default: null,
    },
    slaBreachedNotified: {
      type: Boolean,
      default: false,
    },
    tags: {
      type: [String],
      default: [],
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    deletedAt: {
      type: Date,
      default: null,
      index: true,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id
        delete ret._id
        delete ret.__v
        return ret
      },
    },
  },
)

// Compound indexes for tenant-isolated queries, routing, and SLA scheduling
supportTicketSchema.index({ tenantId: 1, ticketNumber: 1 }, { unique: true })
supportTicketSchema.index({ tenantId: 1, workspaceId: 1, status: 1, updatedAt: -1 })
supportTicketSchema.index({ tenantId: 1, assignedTo: 1, status: 1 })
supportTicketSchema.index({ tenantId: 1, leadId: 1 })
supportTicketSchema.index({ tenantId: 1, status: 1, slaDueAt: 1, slaBreachedNotified: 1 })

supportTicketSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const SupportTicket =
  mongoose.models.SupportTicket || mongoose.model("SupportTicket", supportTicketSchema)

module.exports = SupportTicket
module.exports.SupportTicket = SupportTicket
module.exports.TICKET_PRIORITIES = TICKET_PRIORITIES
module.exports.TICKET_STATUSES = TICKET_STATUSES
module.exports.TICKET_SOURCES = TICKET_SOURCES
