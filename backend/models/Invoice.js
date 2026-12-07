const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const INVOICE_STATUSES = [
  "draft",
  "issued",
  "partially_paid",
  "paid",
  "overdue",
  "void",
]

const INVOICE_TAX_MODES = ["cgst_sgst", "igst", "none"]

const PAYMENT_METHODS = [
  "cash",
  "upi",
  "bank_transfer",
  "card",
  "cheque",
  "other",
]

const sellerSnapshotSubSchema = new mongoose.Schema(
  {
    businessName: { type: String, trim: true, default: "" },
    gstin: { type: String, trim: true, uppercase: true, default: "" },
    pan: { type: String, trim: true, uppercase: true, default: "" },
    state: { type: String, trim: true, default: "" },
    address: { type: String, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
    bankDetails: { type: String, trim: true, default: "" },
  },
  { _id: false },
)

const customerSnapshotSubSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },
    email: { type: String, trim: true, lowercase: true, default: "" },
    company: { type: String, trim: true, default: "" },
    gstin: { type: String, trim: true, uppercase: true, default: "" },
    state: { type: String, trim: true, default: "" },
  },
  { _id: false },
)

const invoiceItemSubSchema = new mongoose.Schema(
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
    taxableAmount: {
      type: Number,
      default: 0,
      min: [0, "Taxable amount cannot be negative"],
    },
    gstRate: {
      type: Number,
      default: 18,
      min: [0, "GST rate cannot be negative"],
      max: [100, "GST rate cannot exceed 100"],
    },
    cgstRate: {
      type: Number,
      default: 0,
      min: [0, "CGST rate cannot be negative"],
    },
    sgstRate: {
      type: Number,
      default: 0,
      min: [0, "SGST rate cannot be negative"],
    },
    igstRate: {
      type: Number,
      default: 0,
      min: [0, "IGST rate cannot be negative"],
    },
    cgstAmount: {
      type: Number,
      default: 0,
      min: [0, "CGST amount cannot be negative"],
    },
    sgstAmount: {
      type: Number,
      default: 0,
      min: [0, "SGST amount cannot be negative"],
    },
    igstAmount: {
      type: Number,
      default: 0,
      min: [0, "IGST amount cannot be negative"],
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

const invoicePaymentSubSchema = new mongoose.Schema(
  {
    amount: {
      type: Number,
      required: [true, "Payment amount is required"],
      min: [0.01, "Payment amount must be at least 0.01"],
    },
    method: {
      type: String,
      enum: {
        values: PAYMENT_METHODS,
        message: "Invalid payment method: `{VALUE}`",
      },
      default: "upi",
    },
    reference: {
      type: String,
      trim: true,
      default: "",
    },
    notes: {
      type: String,
      trim: true,
      default: "",
    },
    paidAt: {
      type: Date,
      default: Date.now,
    },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { _id: true },
)

const invoiceSchema = new mongoose.Schema(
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
    invoiceNumber: {
      type: String,
      required: [true, "Invoice number is required"],
      trim: true,
      uppercase: true,
    },
    salesOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesOrder",
      default: null,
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
    sellerSnapshot: {
      type: sellerSnapshotSubSchema,
      default: () => ({}),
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
    placeOfSupply: {
      type: String,
      default: "",
      trim: true,
    },
    taxMode: {
      type: String,
      enum: {
        values: INVOICE_TAX_MODES,
        message: "Invalid tax mode: `{VALUE}`",
      },
      default: "cgst_sgst",
    },
    status: {
      type: String,
      enum: {
        values: INVOICE_STATUSES,
        message: "Invalid invoice status: `{VALUE}`",
      },
      default: "issued",
    },
    stockDeducted: {
      type: Boolean,
      default: false,
    },
    invoiceDate: {
      type: Date,
      default: Date.now,
    },
    dueDate: {
      type: Date,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    voidedAt: {
      type: Date,
      default: null,
    },
    voidReason: {
      type: String,
      default: "",
      trim: true,
    },
    items: {
      type: [invoiceItemSubSchema],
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
    cgstTotal: {
      type: Number,
      default: 0,
      min: [0, "CGST total cannot be negative"],
    },
    sgstTotal: {
      type: Number,
      default: 0,
      min: [0, "SGST total cannot be negative"],
    },
    igstTotal: {
      type: Number,
      default: 0,
      min: [0, "IGST total cannot be negative"],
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
    roundOff: {
      type: Number,
      default: 0,
    },
    grandTotal: {
      type: Number,
      default: 0,
      min: [0, "Grand total cannot be negative"],
    },
    amountPaid: {
      type: Number,
      default: 0,
      min: [0, "Amount paid cannot be negative"],
    },
    balanceDue: {
      type: Number,
      default: 0,
      min: [0, "Balance due cannot be negative"],
    },
    payments: {
      type: [invoicePaymentSubSchema],
      default: [],
    },
    notes: {
      type: String,
      default: "",
    },
    termsAndConditions: {
      type: String,
      default: "",
    },
    createdBy: {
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

invoiceSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true })
invoiceSchema.index(
  { tenantId: 1, salesOrderId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      salesOrderId: { $type: "objectId" },
      status: { $in: ["draft", "issued", "partially_paid", "paid", "overdue"] },
      isDeleted: false,
    },
  },
)
invoiceSchema.index({ tenantId: 1, status: 1, dueDate: 1 })
invoiceSchema.index({ tenantId: 1, leadId: 1, createdAt: -1 })

invoiceSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const Invoice =
  mongoose.models.Invoice || mongoose.model("Invoice", invoiceSchema)

module.exports = Invoice
module.exports.Invoice = Invoice
module.exports.INVOICE_STATUSES = INVOICE_STATUSES
module.exports.INVOICE_TAX_MODES = INVOICE_TAX_MODES
module.exports.PAYMENT_METHODS = PAYMENT_METHODS
