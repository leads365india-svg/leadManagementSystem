const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

/**
 * SheetSyncLog Model — Tenant-Scoped Sync Run Audit History (30-Day TTL, Zero PII)
 */
const sheetSyncLogSchema = new mongoose.Schema(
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
    configId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SheetSyncConfig",
      required: [true, "Config ID is required"],
      index: true,
    },
    trigger: {
      type: String,
      enum: ["cron", "manual", "rescan", "initial"],
      default: "cron",
    },
    status: {
      type: String,
      enum: ["success", "partial", "failed", "skipped"],
      default: "success",
    },
    startRow: {
      type: Number,
      default: 0,
    },
    endRow: {
      type: Number,
      default: 0,
    },
    fetched: {
      type: Number,
      default: 0,
    },
    inserted: {
      type: Number,
      default: 0,
    },
    duplicates: {
      type: Number,
      default: 0,
    },
    skipped: {
      type: Number,
      default: 0,
    },
    durationMs: {
      type: Number,
      default: 0,
    },
    errorCode: {
      type: String,
      default: null,
      trim: true,
    },
    errorMessage: {
      type: String,
      default: null,
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      expires: 60 * 60 * 24 * 30, // 30-day TTL (2,592,000 seconds)
    },
  },
  {
    timestamps: false,
    toJSON: {
      transform: (_doc, ret) => {
        ret.id = ret._id ? ret._id.toString() : undefined
        delete ret.__v
        return ret
      },
    },
  }
)

sheetSyncLogSchema.index({ tenantId: 1, configId: 1, createdAt: -1 })

sheetSyncLogSchema.plugin(tenantIsolationPlugin)

module.exports =
  mongoose.models.SheetSyncLog || mongoose.model("SheetSyncLog", sheetSyncLogSchema)
