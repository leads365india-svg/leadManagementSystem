const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")
const { getTenantContext } = require("../middleware/tenantContext")

const DEFAULT_INVENTORY_START_SEQ = 1000
const INVENTORY_COUNTER_TYPES = ["VND", "PO", "SO", "INV"]

const inventoryCounterSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      trim: true,
    },
    counterType: {
      type: String,
      required: [true, "Counter type is required"],
      enum: {
        values: INVENTORY_COUNTER_TYPES,
        message: "Invalid inventory counter type: `{VALUE}`",
      },
      uppercase: true,
      trim: true,
    },
    seq: {
      type: Number,
      default: DEFAULT_INVENTORY_START_SEQ,
      min: 0,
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

inventoryCounterSchema.index({ tenantId: 1, counterType: 1 }, { unique: true })

inventoryCounterSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const InventoryCounter =
  mongoose.models.InventoryCounter ||
  mongoose.model("InventoryCounter", inventoryCounterSchema)

/**
 * Atomically generates the next sequential inventory code for a tenant & counter type
 * (e.g. VND-1001, PO-1001, SO-1001, INV-1001). Safe under parallel cold-start concurrency.
 *
 * @param {string} tenantId
 * @param {"VND" | "PO" | "SO" | "INV"} counterType
 * @returns {Promise<string>}
 */
async function getNextInventoryNumber(tenantId, counterType) {
  const context = getTenantContext()
  const rawTenantId =
    typeof tenantId === "string" && tenantId.trim()
      ? tenantId.trim()
      : typeof context?.tenantId === "string" && context.tenantId.trim()
        ? context.tenantId.trim()
        : ""

  if (!rawTenantId) {
    throw new Error("Tenant ID is required to generate next inventory number")
  }

  const cleanType =
    typeof counterType === "string" ? counterType.trim().toUpperCase() : ""
  if (!INVENTORY_COUNTER_TYPES.includes(cleanType)) {
    throw new Error(
      `Invalid inventory counter type '${counterType}'. Must be one of: ${INVENTORY_COUNTER_TYPES.join(", ")}`,
    )
  }

  const maxAttempts = 5
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await InventoryCounter.updateOne(
        { tenantId: rawTenantId, counterType: cleanType },
        {
          $setOnInsert: {
            tenantId: rawTenantId,
            counterType: cleanType,
            seq: DEFAULT_INVENTORY_START_SEQ,
          },
        },
        { upsert: true },
      )
    } catch (err) {
      if (err?.code !== 11000) {
        throw err
      }
    }

    const counter = await InventoryCounter.findOneAndUpdate(
      { tenantId: rawTenantId, counterType: cleanType },
      { $inc: { seq: 1 } },
      { new: true },
    )

    if (counter && typeof counter.seq === "number") {
      return `${cleanType}-${counter.seq}`
    }
  }

  throw new Error(
    `Failed to allocate sequential ${cleanType} number for tenant '${rawTenantId}'`,
  )
}

InventoryCounter.getNextInventoryNumber = getNextInventoryNumber

module.exports = InventoryCounter
module.exports.InventoryCounter = InventoryCounter
module.exports.getNextInventoryNumber = getNextInventoryNumber
module.exports.INVENTORY_COUNTER_TYPES = INVENTORY_COUNTER_TYPES
module.exports.DEFAULT_INVENTORY_START_SEQ = DEFAULT_INVENTORY_START_SEQ
