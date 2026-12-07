const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const businessProductSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      trim: true,
      index: true,
    },
    name: {
      type: String,
      required: [true, "Product or service name is required"],
      trim: true,
      minlength: [2, "Name must be at least 2 characters"],
      maxlength: [150, "Name cannot exceed 150 characters"],
      index: true,
    },
    type: {
      type: String,
      enum: ["PRODUCT", "SERVICE"],
      required: [true, "Type must be either PRODUCT or SERVICE"],
      default: "PRODUCT",
      index: true,
    },
    category: {
      type: String,
      trim: true,
      maxlength: [100, "Category cannot exceed 100 characters"],
      default: "",
      index: true,
    },
    description: {
      type: String,
      trim: true,
      maxlength: [3000, "Description cannot exceed 3000 characters"],
      default: "",
    },
    price: {
      amount: {
        type: Number,
        min: [0, "Price cannot be negative"],
        default: 0,
      },
      currency: {
        type: String,
        trim: true,
        uppercase: true,
        default: "INR",
        maxlength: [5, "Currency code cannot exceed 5 characters"],
      },
      billingCycle: {
        type: String,
        enum: ["one-time", "monthly", "quarterly", "yearly", "custom", ""],
        default: "one-time",
      },
    },
    features: {
      type: [{ type: String, trim: true, maxlength: 200 }],
      default: [],
    },
    notes: {
      type: String,
      trim: true,
      maxlength: [2000, "Additional notes cannot exceed 2000 characters"],
      default: "",
    },
    // Optional workspace scoping (null = Organization-wide master product/service)
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      default: null,
      index: true,
    },
    // Optional target workspace for public inquiry routing
    targetWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      default: null,
      index: true,
    },
    // Optional routing code for website form selection (e.g. "SVC_CARDIOLOGY")
    routingCode: {
      type: String,
      trim: true,
      uppercase: true,
      default: null,
    },
    // Flag to expose in public service discovery endpoints
    isPublicService: {
      type: Boolean,
      default: false,
      index: true,
    },
    status: {
      type: String,
      enum: ["active", "inactive", "archived"],
      default: "active",
      index: true,
    },
    isArchived: {
      type: Boolean,
      default: false,
      index: true,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
    archivedBy: {
      type: String,
      default: null,
    },
    // Single-warehouse inventory management fields (Phase 1 Inventory)
    sku: {
      type: String,
      trim: true,
      uppercase: true,
      default: "",
    },
    hsnCode: {
      type: String,
      trim: true,
      default: "",
    },
    gstRate: {
      type: Number,
      default: 18,
      min: [0, "GST rate cannot be negative"],
      max: [100, "GST rate cannot exceed 100"],
    },
    unit: {
      type: String,
      trim: true,
      default: "pcs",
    },
    purchasePrice: {
      type: Number,
      default: 0,
      min: [0, "Purchase price cannot be negative"],
    },
    trackInventory: {
      type: Boolean,
      default: true,
    },
    stockQty: {
      type: Number,
      default: 0,
    },
    reservedQty: {
      type: Number,
      default: 0,
      min: [0, "Reserved quantity cannot be negative"],
    },
    reorderLevel: {
      type: Number,
      default: 5,
      min: [0, "Reorder level cannot be negative"],
    },
    preferredVendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      default: null,
    },
    lastLowStockAlertAt: {
      type: Date,
      default: null,
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  }
)

// Compound index for unique product name per tenant among non-archived items
businessProductSchema.index({ tenantId: 1, name: 1, isArchived: 1 })
// Partial unique SKU per tenant (allows multiple legacy products with empty sku)
businessProductSchema.index(
  { tenantId: 1, sku: 1 },
  {
    unique: true,
    partialFilterExpression: { sku: { $type: "string", $gt: "" } },
  }
)
// Low-stock queries
businessProductSchema.index({ tenantId: 1, trackInventory: 1, stockQty: 1, reorderLevel: 1 })

// Apply multi-tenant isolation plugin
businessProductSchema.plugin(tenantIsolationPlugin)

const BusinessProduct =
  mongoose.models.BusinessProduct || mongoose.model("BusinessProduct", businessProductSchema)

module.exports = BusinessProduct

