const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")

/**
 * Attribution Sub-schema - Phase 6: Lead Model v2
 * Captures marketing attribution touches (first-touch write-once, last-touch updated)
 */
const attributionSubSchema = new mongoose.Schema(
  {
    source: { type: String, default: "", trim: true },
    medium: { type: String, default: "", trim: true },
    campaign: { type: String, default: "", trim: true },
    term: { type: String, default: "", trim: true },
    content: { type: String, default: "", trim: true },
    utmId: { type: String, default: "", trim: true },
    gclid: { type: String, default: "", trim: true },
    fbclid: { type: String, default: "", trim: true },
    adId: { type: String, default: "", trim: true },
    adSetId: { type: String, default: "", trim: true },
    campaignId: { type: String, default: "", trim: true },
    landingPage: { type: String, default: "", trim: true },
    referrer: { type: String, default: "", trim: true },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false },
)

/**
 * Assignment History Sub-schema - Phase 7: Lead Ownership & Assignment
 * Tracks accountable ownership trajectory (from, to, by, at, reason)
 */
const assignmentHistorySubSchema = new mongoose.Schema(
  {
    fromOwnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    fromOwnerName: {
      type: String,
      default: "Unassigned",
      trim: true,
    },
    toOwnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    toOwnerName: {
      type: String,
      default: "Unassigned",
      trim: true,
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Team",
      default: null,
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    assignedByName: {
      type: String,
      default: "System",
      trim: true,
    },
    assignedAt: {
      type: Date,
      default: Date.now,
    },
    reason: {
      type: String,
      default: "Manual assignment",
      trim: true,
    },
  },
  { _id: false },
)

const leadSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
      minlength: [2, "Name must be at least 2 characters long"],
      maxlength: [100, "Name cannot exceed 100 characters"],
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    phone: {
      type: String,
      trim: true,
      default: "",
    },
    // Normalized E.164 phone representation (e.g. +919876543210) for dialer & telephony deduplication
    phoneNormalized: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },
    alternatePhone: {
      type: String,
      trim: true,
      default: "",
    },
    company: {
      type: String,
      trim: true,
      default: "",
    },
    city: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"],
      default: "New",
      required: [true, "Status is required"],
    },
    nextFollowUpDate: {
      type: Date,
      default: null,
      index: true,
    },
    followUpStatus: {
      type: String,
      default: null,
      trim: true,
    },
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      index: true,
    },
    // Optional workspace scoping (null = Standalone mode or unassigned)
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      default: null,
      index: true,
    },
    source: {
      type: String,
      default: "Website",
      trim: true,
    },
    sourceId: {
      type: String,
      default: "",
      trim: true,
    },
    assignedTo: {
      type: String,
      default: "Unassigned",
      trim: true,
    },
    assignedStaffId: {
      type: String,
      default: "unassigned",
    },
    // Primary ownership field referencing User (replaces assignedStaffId in v2 while preserving backward-compatibility)
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Team",
      default: null,
      index: true,
    },
    tags: {
      type: [String],
      default: [],
    },
    // Multi-touch attribution
    attribution: {
      firstTouch: {
        type: attributionSubSchema,
        default: () => ({}),
      },
      lastTouch: {
        type: attributionSubSchema,
        default: () => ({}),
      },
    },
    // Accountable ownership assignment history - Phase 7
    assignmentHistory: {
      type: [assignmentHistorySubSchema],
      default: [],
    },
    lastContactedAt: {
      type: Date,
      default: null,
    },
    lastInteractionAt: {
      type: Date,
      default: null,
      index: true,
    },
    lastInteractionChannel: {
      type: String,
      enum: ["", "phone", "whatsapp_voice", "ai_phone"],
      default: "",
    },
    lastInteractionDirection: {
      type: String,
      enum: ["", "inbound", "outbound"],
      default: "",
    },
    lastInteractionCallId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Call",
      default: null,
    },
    // Effective latest activity timestamp for sorting: max(lastInteractionAt, createdAt)
    lastActivityAt: {
      type: Date,
      default: null,
      index: true,
    },
    deletedAt: {
      type: Date,
      default: null,
      index: true,
    },
    message: {
      type: String,
      default: "",
      maxlength: [2000, "Message cannot exceed 2000 characters"],
    },
    formId: {
      type: String,
      default: "",
      trim: true,
    },
    formName: {
      type: String,
      default: undefined,
      trim: true,
    },
    externalLeadId: {
      type: String,
      default: undefined,
      trim: true,
      set: (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
    },
    externalSource: {
      type: String,
      default: undefined,
      trim: true,
      set: (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
    },
    sheetConfigId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SheetSyncConfig",
      default: undefined,
      index: true,
    },
    // Multi-tenant Meta (Facebook & Instagram) Lead Ads attribution fields
    metaLeadId: {
      type: String,
      default: undefined,
      trim: true,
    },
    metaPageId: {
      type: String,
      default: "",
      trim: true,
    },
    metaFormId: {
      type: String,
      default: "",
      trim: true,
    },
    campaignId: {
      type: String,
      default: "",
      trim: true,
    },
    campaignName: {
      type: String,
      default: "",
      trim: true,
    },
    adsetId: {
      type: String,
      default: "",
      trim: true,
    },
    adsetName: {
      type: String,
      default: "",
      trim: true,
    },
    adId: {
      type: String,
      default: "",
      trim: true,
    },
    adName: {
      type: String,
      default: "",
      trim: true,
    },
    platform: {
      type: String,
      enum: ["", "fb", "ig"],
      default: "",
      trim: true,
    },
    raw: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    landingPage: {
      type: String,
      default: "",
      trim: true,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    verificationStatus: {
      type: String,
      enum: ["unverified", "pending_confirmation", "verified", "trusted"],
      default: "unverified",
    },
    isTest: {
      type: Boolean,
      default: false,
    },
    // Deal & Closing Amount Tracking - Phase 5
    expectedDealAmount: {
      type: Number,
      default: 0,
      min: [0, "Expected deal amount cannot be negative"],
    },
    closedWonAmount: {
      type: Number,
      default: null,
      min: [0, "Closed won amount cannot be negative"],
    },
    currency: {
      type: String,
      default: "INR",
      trim: true,
      uppercase: true,
    },
    dealStatus: {
      type: String,
      enum: ["Open", "Won", "Lost"],
      default: "Open",
      trim: true,
      index: true,
    },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    closedByName: {
      type: String,
      default: "",
      trim: true,
    },
    closedAt: {
      type: Date,
      default: null,
    },
    closingNotes: {
      type: String,
      default: "",
      trim: true,
    },
    amountHistory: {
      type: [
        {
          _id: false,
          type: { type: String, enum: ["expected", "closed_won"] },
          amount: { type: Number, required: true },
          currency: { type: String, default: "INR" },
          changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
          changedByName: { type: String, default: "System" },
          changedAt: { type: Date, default: Date.now },
          notes: { type: String, default: "" },
        },
      ],
      default: [],
    },
    // Quotation Tracking - Phase 1 & 7
    quotationRequested: {
      type: Boolean,
      default: false,
      index: true,
    },
    quotationRequestedAt: {
      type: Date,
      default: null,
    },
    quotationRequestedEvidence: {
      type: String,
      default: "",
      trim: true,
    },
    quotationStatus: {
      type: String,
      enum: ["None", "Requested", "Uploaded", "Sent"],
      default: "None",
      index: true,
    },
    // Universal Dynamic Custom Fields (structured array preserving submission order, labels, types)
    customFields: {
      type: [
        {
          _id: false,
          key: { type: String, trim: true },
          label: { type: String, trim: true },
          value: { type: mongoose.Schema.Types.Mixed },
          type: { type: String, default: "text" },
          order: { type: Number, default: 0 },
        },
      ],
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
      transform: (doc, ret) => {
        ret.id = ret._id
        delete ret._id
        delete ret.__v
        return ret
      },
    },
  },
)

// Compute effective latest activity timestamp: max(lastInteractionAt, createdAt)
function computeEffectiveActivityAt(doc = {}) {
  const created = doc.createdAt ? new Date(doc.createdAt) : null
  const interaction = doc.lastInteractionAt ? new Date(doc.lastInteractionAt) : null
  const validCreated = created && Number.isFinite(created.getTime()) ? created : null
  const validInteraction = interaction && Number.isFinite(interaction.getTime()) ? interaction : null

  if (validInteraction && validCreated) {
    return validInteraction.getTime() >= validCreated.getTime() ? validInteraction : validCreated
  }
  return validInteraction || validCreated || new Date()
}

// Synchronize legacy and v2 fields prior to persistence
leadSchema.pre("save", function (next) {
  if (this.isNew && !this.createdAt) {
    this.createdAt = new Date()
  }

  const effectiveActivityAt = computeEffectiveActivityAt(this)
  const existingActivity = this.lastActivityAt ? new Date(this.lastActivityAt) : null
  if (
    !existingActivity ||
    !Number.isFinite(existingActivity.getTime()) ||
    existingActivity.getTime() < effectiveActivityAt.getTime()
  ) {
    this.lastActivityAt = effectiveActivityAt
  }

  // Normalize phone to E.164 if phone is present and phoneNormalized is empty
  if (this.phone && !this.phoneNormalized) {
    this.phoneNormalized = normalizePhoneE164(this.phone)
  }

  // Synchronize company between top-level and metadata
  if (this.company) {
    if (!this.metadata) this.metadata = {}
    this.metadata.company = this.company
  } else if (this.metadata?.company) {
    this.company = this.metadata.company
  }

  // Synchronize customFields between top-level and metadata
  if (Array.isArray(this.customFields) && this.customFields.length > 0) {
    if (!this.metadata) this.metadata = {}
    this.metadata.customFields = this.customFields
  } else if (Array.isArray(this.metadata?.customFields) && this.metadata.customFields.length > 0 && (!this.customFields || this.customFields.length === 0)) {
    this.customFields = this.metadata.customFields
  }

  // Synchronize ownerId and legacy assignedStaffId
  if (
    this.assignedStaffId &&
    this.assignedStaffId !== "unassigned" &&
    mongoose.Types.ObjectId.isValid(this.assignedStaffId) &&
    !this.ownerId
  ) {
    this.ownerId = new mongoose.Types.ObjectId(this.assignedStaffId)
  } else if (this.ownerId) {
    this.assignedStaffId = this.ownerId.toString()
  } else if (!this.ownerId && (!this.assignedStaffId || this.assignedStaffId === "unassigned")) {
    this.assignedStaffId = "unassigned"
    if (!this.assignedTo) this.assignedTo = "Unassigned"
  }

  next()
})

leadSchema.pre("insertMany", function (next, docs) {
  if (Array.isArray(docs)) {
    const now = new Date()
    for (const doc of docs) {
      if (!doc || typeof doc !== "object") continue
      if (!doc.createdAt) {
        doc.createdAt = now
      }
      const effectiveActivityAt = computeEffectiveActivityAt(doc)
      const existingActivity = doc.lastActivityAt ? new Date(doc.lastActivityAt) : null
      if (
        !existingActivity ||
        !Number.isFinite(existingActivity.getTime()) ||
        existingActivity.getTime() < effectiveActivityAt.getTime()
      ) {
        doc.lastActivityAt = effectiveActivityAt
      }
    }
  }
  next()
})

// Query performance and tenant-scoped lookups
leadSchema.index({ tenantId: 1, createdAt: -1 })
leadSchema.index({ tenantId: 1, email: 1 })
leadSchema.index({ tenantId: 1, phone: 1 })
leadSchema.index({ status: 1 })
leadSchema.index({ createdAt: -1 })
leadSchema.index({ name: "text", email: "text" })
leadSchema.index({ tenantId: 1, "metadata.idempotencyKey": 1 }, { unique: true, partialFilterExpression: { "metadata.idempotencyKey": { $type: "string" } } })
leadSchema.index({ tenantId: 1, metaLeadId: 1 }, { unique: true, partialFilterExpression: { metaLeadId: { $type: "string" } } })
leadSchema.index({ tenantId: 1, externalLeadId: 1 }, { unique: true, partialFilterExpression: { externalLeadId: { $type: "string" } } })
leadSchema.index({ tenantId: 1, "metadata.verificationTokenHash": 1 }, { sparse: true })

// Phase 6 Required Compound Indexes
leadSchema.index({ tenantId: 1, phoneNormalized: 1 })
leadSchema.index({ tenantId: 1, ownerId: 1, status: 1 })
leadSchema.index({ tenantId: 1, sourceId: 1, createdAt: -1 })
leadSchema.index({ tenantId: 1, lastInteractionAt: -1, createdAt: -1 })
leadSchema.index({ tenantId: 1, workspaceId: 1, lastInteractionAt: -1, createdAt: -1 })
leadSchema.index({ tenantId: 1, lastActivityAt: -1, createdAt: -1 })
leadSchema.index({ tenantId: 1, workspaceId: 1, lastActivityAt: -1, createdAt: -1 })

leadSchema.plugin(tenantIsolationPlugin)

leadSchema.statics.computeEffectiveActivityAt = computeEffectiveActivityAt

module.exports = mongoose.model("Lead", leadSchema)
