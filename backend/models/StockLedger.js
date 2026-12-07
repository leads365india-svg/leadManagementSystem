const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")

const STOCK_MOVEMENT_TYPES = [
  "opening_stock",
  "purchase_inward",
  "sales_order_out",
  "sales_order_cancel",
  "manual_adjustment",
  "return_inward",
  "damage_writeoff",
]

const STOCK_REFERENCE_TYPES = [
  "manual",
  "purchase_order",
  "sales_order",
  "invoice",
  "quotation",
]

const stockLedgerSchema = new mongoose.Schema(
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
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BusinessProduct",
      required: [true, "Product ID is required"],
    },
    movementType: {
      type: String,
      enum: {
        values: STOCK_MOVEMENT_TYPES,
        message: "Invalid movementType: `{VALUE}`",
      },
      required: [true, "Movement type is required"],
    },
    quantityDelta: {
      type: Number,
      required: [true, "quantityDelta is required"],
    },
    balanceBefore: {
      type: Number,
      required: [true, "balanceBefore is required"],
    },
    balanceAfter: {
      type: Number,
      required: [true, "balanceAfter is required"],
    },
    unitCost: {
      type: Number,
      default: 0,
      min: [0, "Unit cost cannot be negative"],
    },
    referenceType: {
      type: String,
      enum: {
        values: STOCK_REFERENCE_TYPES,
        message: "Invalid referenceType: `{VALUE}`",
      },
      default: "manual",
    },
    referenceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    referenceNumber: {
      type: String,
      trim: true,
      default: "",
    },
    notes: {
      type: String,
      trim: true,
      default: "",
    },
    performedBy: {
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

stockLedgerSchema.index({ tenantId: 1, productId: 1, createdAt: -1 })
stockLedgerSchema.index({ tenantId: 1, referenceType: 1, referenceId: 1 })

stockLedgerSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const StockLedger =
  mongoose.models.StockLedger || mongoose.model("StockLedger", stockLedgerSchema)

module.exports = StockLedger
module.exports.StockLedger = StockLedger
module.exports.STOCK_MOVEMENT_TYPES = STOCK_MOVEMENT_TYPES
module.exports.STOCK_REFERENCE_TYPES = STOCK_REFERENCE_TYPES
