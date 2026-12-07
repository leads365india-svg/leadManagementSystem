const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const PO_STATUSES = [
  "draft",
  "ordered",
  "partially_received",
  "received",
  "cancelled",
]

const poAttachmentSubSchema = new mongoose.Schema(
  {
    mediaFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MediaFile",
      default: null,
    },
    fileId: { type: String, trim: true, default: "" },
    url: { type: String, trim: true, default: "" },
    filename: { type: String, trim: true, default: "" },
    mimeType: { type: String, trim: true, default: "application/octet-stream" },
    size: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
)

const poItemSubSchema = new mongoose.Schema(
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
    orderedQty: {
      type: Number,
      required: [true, "Ordered quantity is required"],
      min: [1, "Ordered quantity must be at least 1"],
    },
    receivedQty: {
      type: Number,
      default: 0,
      min: [0, "Received quantity cannot be negative"],
    },
    unitCost: {
      type: Number,
      required: [true, "Unit cost is required"],
      min: [0, "Unit cost cannot be negative"],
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

const vendorSnapshotSubSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: "" },
    vendorCode: { type: String, trim: true, default: "" },
    gstin: { type: String, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
  },
  { _id: false },
)

const purchaseOrderSchema = new mongoose.Schema(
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
    poNumber: {
      type: String,
      required: [true, "PO number is required"],
      trim: true,
      uppercase: true,
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: [true, "Vendor ID is required"],
    },
    vendorSnapshot: {
      type: vendorSnapshotSubSchema,
      default: () => ({}),
    },
    status: {
      type: String,
      enum: {
        values: PO_STATUSES,
        message: "Invalid PO status: `{VALUE}`",
      },
      default: "draft",
    },
    orderDate: {
      type: Date,
      default: Date.now,
    },
    expectedDeliveryDate: {
      type: Date,
      default: null,
    },
    receivedAt: {
      type: Date,
      default: null,
    },
    items: {
      type: [poItemSubSchema],
      default: [],
    },
    subtotal: {
      type: Number,
      default: 0,
      min: [0, "Subtotal cannot be negative"],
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
    vendorBillNumber: {
      type: String,
      trim: true,
      default: "",
    },
    attachments: {
      type: [poAttachmentSubSchema],
      default: [],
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
    receivedBy: {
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

purchaseOrderSchema.index({ tenantId: 1, poNumber: 1 }, { unique: true })
purchaseOrderSchema.index({ tenantId: 1, status: 1, updatedAt: -1 })
purchaseOrderSchema.index({ tenantId: 1, vendorId: 1, createdAt: -1 })

purchaseOrderSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const PurchaseOrder =
  mongoose.models.PurchaseOrder ||
  mongoose.model("PurchaseOrder", purchaseOrderSchema)

module.exports = PurchaseOrder
module.exports.PurchaseOrder = PurchaseOrder
module.exports.PO_STATUSES = PO_STATUSES
