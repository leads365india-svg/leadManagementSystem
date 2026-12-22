const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

/**
 * SheetSyncConfig Model — Tenant-Scoped Google Sheet Tab Sync Cursor & Mapping
 */
const sheetSyncConfigSchema = new mongoose.Schema(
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
    displayName: {
      type: String,
      required: [true, "Display name is required"],
      trim: true,
      maxlength: [140, "Display name cannot exceed 140 characters"],
    },
    spreadsheetId: {
      type: String,
      required: [true, "Spreadsheet ID is required"],
      trim: true,
    },
    spreadsheetTitle: {
      type: String,
      default: "",
      trim: true,
    },
    sheetId: {
      type: Number,
      default: 0,
    },
    sheetName: {
      type: String,
      required: [true, "Sheet tab name is required"],
      trim: true,
    },
    headerRowNumber: {
      type: Number,
      default: 1,
      min: 1,
      max: 20,
    },
    sourceTag: {
      type: String,
      default: "meta_google_sheet",
      trim: true,
    },
    externalIdHeader: {
      type: String,
      default: "id",
      trim: true,
    },
    columnMapping: {
      name: { type: String, default: "", trim: true },
      phone: { type: String, default: "", trim: true },
      email: { type: String, default: "", trim: true },
      city: { type: String, default: "", trim: true },
      campaign: { type: String, default: "", trim: true },
      adset: { type: String, default: "", trim: true },
      adName: { type: String, default: "", trim: true },
      formName: { type: String, default: "", trim: true },
      createdAtSource: { type: String, default: "", trim: true },
      notes: { type: String, default: "", trim: true },
    },
    saveUnmappedAsCustomFields: {
      type: Boolean,
      default: true,
    },
    defaultAssigneeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    lastSyncedRow: {
      type: Number,
      default: 1,
      min: 0,
    },
    lastHeaderHash: {
      type: String,
      default: "",
      trim: true,
    },
    headerDriftDetected: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ["active", "paused", "auth_revoked", "not_found", "error"],
      default: "active",
      index: true,
    },
    syncLockUntil: {
      type: Date,
      default: null,
    },
    nextRunAfter: {
      type: Date,
      default: Date.now,
    },
    consecutiveFailures: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastSyncedAt: {
      type: Date,
      default: null,
    },
    lastSuccessAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
      trim: true,
    },
    lastErrorCode: {
      type: String,
      default: null,
      trim: true,
    },
    stats: {
      totalFetched: { type: Number, default: 0, min: 0 },
      totalInserted: { type: Number, default: 0, min: 0 },
      totalDuplicates: { type: Number, default: 0, min: 0 },
      totalSkipped: { type: Number, default: 0, min: 0 },
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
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

sheetSyncConfigSchema.index({ tenantId: 1, spreadsheetId: 1, sheetName: 1 }, { unique: true })
sheetSyncConfigSchema.index({ status: 1, nextRunAfter: 1, syncLockUntil: 1 })

sheetSyncConfigSchema.plugin(tenantIsolationPlugin)

module.exports =
  mongoose.models.SheetSyncConfig || mongoose.model("SheetSyncConfig", sheetSyncConfigSchema)
