const crypto = require("crypto")
const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

/**
 * InboundWebhookConfig Model — Multi-Tenant Inbound Webhook (Zapier / Pabbly / Make / Website)
 *
 * One unique cryptographically random 48-char hex `webhookKey` per tenant (`tenantId`).
 */

function generateWebhookKey() {
  return crypto.randomBytes(24).toString("hex") // 48 hex chars
}

const inboundWebhookConfigSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      trim: true,
      unique: true,
    },
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      default: null,
      index: true,
    },
    webhookKey: {
      type: String,
      required: true,
      unique: true,
      default: generateWebhookKey,
      trim: true,
    },
    enabled: {
      type: Boolean,
      default: true,
    },
    lastReceivedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id ? ret._id.toString() : undefined
        delete ret.__v
        return ret
      },
    },
  }
)

inboundWebhookConfigSchema.statics.generateWebhookKey = generateWebhookKey

inboundWebhookConfigSchema.plugin(tenantIsolationPlugin)

module.exports =
  mongoose.models.InboundWebhookConfig ||
  mongoose.model("InboundWebhookConfig", inboundWebhookConfigSchema)
