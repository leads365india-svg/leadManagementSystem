const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const vendorAddressSchema = new mongoose.Schema(
  {
    line1: { type: String, trim: true, default: "" },
    city: { type: String, trim: true, default: "" },
    state: { type: String, trim: true, default: "" },
    pincode: { type: String, trim: true, default: "" },
    country: { type: String, trim: true, default: "India" },
  },
  { _id: false },
)

const vendorSchema = new mongoose.Schema(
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
    vendorCode: {
      type: String,
      required: [true, "Vendor code is required"],
      trim: true,
      uppercase: true,
    },
    name: {
      type: String,
      required: [true, "Vendor name is required"],
      trim: true,
      maxlength: [160, "Vendor name cannot exceed 160 characters"],
    },
    contactPerson: {
      type: String,
      trim: true,
      default: "",
    },
    phone: {
      type: String,
      trim: true,
      default: "",
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    gstin: {
      type: String,
      trim: true,
      uppercase: true,
      default: "",
    },
    pan: {
      type: String,
      trim: true,
      uppercase: true,
      default: "",
    },
    address: {
      type: vendorAddressSchema,
      default: () => ({}),
    },
    paymentTerms: {
      type: String,
      trim: true,
      default: "Net 30",
    },
    notes: {
      type: String,
      default: "",
    },
    isActive: {
      type: Boolean,
      default: true,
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

vendorSchema.index({ tenantId: 1, vendorCode: 1 }, { unique: true })
vendorSchema.index(
  { tenantId: 1, gstin: 1 },
  {
    unique: true,
    partialFilterExpression: { gstin: { $type: "string", $gt: "" } },
  },
)
vendorSchema.index({ tenantId: 1, isActive: 1, name: 1 })

vendorSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const Vendor = mongoose.models.Vendor || mongoose.model("Vendor", vendorSchema)

module.exports = Vendor
module.exports.Vendor = Vendor
