const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const TICKET_MESSAGE_SENDER_TYPES = ["agent", "customer", "system"]
const TICKET_MESSAGE_CHANNELS = ["crm", "whatsapp", "email", "system"]

const ticketAttachmentSubSchema = new mongoose.Schema(
  {
    mediaFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MediaFile",
      default: null,
    },
    fileId: {
      type: String,
      trim: true,
      default: "",
    },
    url: {
      type: String,
      trim: true,
      default: "",
    },
    filename: {
      type: String,
      trim: true,
      default: "",
    },
    mimeType: {
      type: String,
      trim: true,
      default: "application/octet-stream",
    },
    size: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { _id: false },
)

const ticketMessageSchema = new mongoose.Schema(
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
    ticketId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SupportTicket",
      required: [true, "Ticket ID is required"],
      index: true,
    },
    senderType: {
      type: String,
      enum: {
        values: TICKET_MESSAGE_SENDER_TYPES,
        message: "Invalid sender type: `{VALUE}`",
      },
      required: [true, "Sender type is required"],
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    senderName: {
      type: String,
      trim: true,
      default: "",
    },
    body: {
      type: String,
      required: [true, "Message body is required"],
      trim: true,
    },
    isInternalNote: {
      type: Boolean,
      default: false,
    },
    channel: {
      type: String,
      enum: {
        values: TICKET_MESSAGE_CHANNELS,
        message: "Invalid channel: `{VALUE}`",
      },
      default: "crm",
    },
    attachments: {
      type: [ticketAttachmentSubSchema],
      default: [],
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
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

ticketMessageSchema.index({ tenantId: 1, ticketId: 1, createdAt: 1 })

ticketMessageSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const TicketMessage =
  mongoose.models.TicketMessage || mongoose.model("TicketMessage", ticketMessageSchema)

module.exports = TicketMessage
module.exports.TicketMessage = TicketMessage
module.exports.TICKET_MESSAGE_SENDER_TYPES = TICKET_MESSAGE_SENDER_TYPES
module.exports.TICKET_MESSAGE_CHANNELS = TICKET_MESSAGE_CHANNELS
