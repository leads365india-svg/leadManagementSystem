const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

/**
 * MetaConnection Model — Multi-Tenant Facebook & Instagram Lead Ads
 *
 * Stores one encrypted Page connection per Facebook Page (unique across the platform)
 * strictly scoped to a single tenant (`tenantId`).
 *
 * Security invariants:
 * - `pageTokenEnc` is AES-256-GCM encrypted via `utils/metaVault.js` and never returned to clients.
 * - `pageId` has a platform-wide unique index preventing two tenants from claiming the same Page.
 */

const encryptedTokenSchema = new mongoose.Schema(
  {
    iv: { type: String, required: true },
    tag: { type: String, required: true },
    data: { type: String, required: true },
  },
  { _id: false }
)

const metaFormSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    name: { type: String, default: "", trim: true },
    status: { type: String, default: "ACTIVE", trim: true },
    enabled: { type: Boolean, default: true },
  },
  { _id: false }
)

const metaConnectionSchema = new mongoose.Schema(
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
    pageId: {
      type: String,
      required: [true, "Facebook Page ID is required"],
      trim: true,
      unique: true,
    },
    pageName: {
      type: String,
      default: "",
      trim: true,
    },
    method: {
      type: String,
      enum: ["partner", "oauth", "byo"],
      required: true,
      default: "oauth",
    },
    pageTokenEnc: {
      type: encryptedTokenSchema,
      required: true,
      select: true,
    },
    forms: {
      type: [metaFormSchema],
      default: [],
    },
    allowedAdIds: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: ["active", "needs_reconnect", "paused"],
      default: "active",
      index: true,
    },
    subscribedAt: {
      type: Date,
      default: null,
    },
    lastWebhookAt: {
      type: Date,
      default: null,
    },
    lastPollAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
      trim: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id ? ret._id.toString() : undefined
        delete ret.pageTokenEnc
        delete ret.__v
        return ret
      },
    },
  }
)

metaConnectionSchema.index({ tenantId: 1, pageId: 1 })
metaConnectionSchema.index({ status: 1, method: 1 })

metaConnectionSchema.plugin(tenantIsolationPlugin)

module.exports = mongoose.models.MetaConnection || mongoose.model("MetaConnection", metaConnectionSchema)
