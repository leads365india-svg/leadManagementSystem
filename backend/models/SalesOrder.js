const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const SO_STATUSES = [
  "draft",
  "confirmed",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
]

const customerSnapshotSubSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
    company: { type: String, trim: true, default: "" },
    gstin: { type: String, trim: true, uppercase: true, default: "" },
  },
  { _id: false },
)

const soItemSubSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BusinessProduct",
      required: [true, "Product ID is required"],
    },
    productName: {
      type: String,
      required: [true, "Product name is required"],
      trim: true,
    },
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
    unit: {
      type: String,
      trim: true,
      default: "pcs",
    },
    qty: {
      type: Number,
      required: [true, "Quantity is required"],
      min: [1, "Quantity must be at least 1"],
    },
    unitPrice: {
      type: Number,
      required: [true, "Unit price is required"],
      min: [0, "Unit price cannot be negative"],
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: [0, "Discount amount cannot be negative"],
    },
    gstRate: {
      type: Number,
      default: 18,
      min: [0, "GST rate cannot be negative"],
      max: [100, "GST rate cannot exceed 100"],
    },
    taxAmount: {
      type: Number,
      default: 0,
      min: [0, "Tax amount cannot be negative"],
    },
    lineTotal: {
      type: Number,
      default: 0,
      min: [0, "Line total cannot be negative"],
    },
  },
  { _id: true },
)

const salesOrderSchema = new mongoose.Schema(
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
    soNumber: {
      type: String,
      required: [true, "Sales order number is required"],
      trim: true,
      uppercase: true,
    },
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Lead",
      default: null,
    },
    quotationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Quotation",
      default: null,
    },
    invoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Invoice",
      default: null,
    },
    customerSnapshot: {
      type: customerSnapshotSubSchema,
      default: () => ({}),
    },
    billingAddress: {
      type: String,
      default: "",
      trim: true,
    },
    shippingAddress: {
      type: String,
      default: "",
      trim: true,
    },
    status: {
      type: String,
      enum: {
        values: SO_STATUSES,
        message: "Invalid sales order status: `{VALUE}`",
      },
      default: "draft",
    },
    stockDeducted: {
      type: Boolean,
      default: false,
    },
    orderDate: {
      type: Date,
      default: Date.now,
    },
    confirmedAt: {
      type: Date,
      default: null,
    },
    deliveredAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelReason: {
      type: String,
      default: "",
      trim: true,
    },
    items: {
      type: [soItemSubSchema],
      default: [],
    },
    subtotal: {
      type: Number,
      default: 0,
      min: [0, "Subtotal cannot be negative"],
    },
    discountTotal: {
      type: Number,
      default: 0,
      min: [0, "Discount total cannot be negative"],
    },
    taxTotal: {
      type: Number,
      default: 0,
      min: [0, "Tax total cannot be negative"],
    },
    shippingCharges: {
      type: Number,
      default: 0,
      min: [0, "Shipping charges cannot be negative"],
    },
    grandTotal: {
      type: Number,
      default: 0,
      min: [0, "Grand total cannot be negative"],
    },
    notes: {
      type: String,
      default: "",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    confirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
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

salesOrderSchema.index({ tenantId: 1, soNumber: 1 }, { unique: true })
salesOrderSchema.index({ tenantId: 1, status: 1, updatedAt: -1 })
salesOrderSchema.index({ tenantId: 1, leadId: 1, createdAt: -1 })
salesOrderSchema.index({ tenantId: 1, quotationId: 1 })

salesOrderSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const SalesOrder =
  mongoose.models.SalesOrder || mongoose.model("SalesOrder", salesOrderSchema)

module.exports = SalesOrder
module.exports.SalesOrder = SalesOrder
module.exports.SO_STATUSES = SO_STATUSES
