const mongoose = require("mongoose")
const tenantIsolationPlugin = require("../plugins/tenantIsolationPlugin")
const { getTenantContext } = require("../middleware/tenantContext")

const DEFAULT_TICKET_START_SEQ = 1000
const TICKET_NUMBER_PREFIX = "TKT"

const ticketCounterSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      trim: true,
    },
    seq: {
      type: Number,
      default: DEFAULT_TICKET_START_SEQ,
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

ticketCounterSchema.index({ tenantId: 1 }, { unique: true })

ticketCounterSchema.plugin(tenantIsolationPlugin, { tenantField: "tenantId" })

const TicketCounter =
  mongoose.models.TicketCounter || mongoose.model("TicketCounter", ticketCounterSchema)

/**
 * Atomically generates the next sequential ticket number for a tenant (starting at TKT-1001).
 * Safe under concurrent parallel creation from a cold start.
 *
 * @param {string} [tenantId]
 * @returns {Promise<string>} e.g. "TKT-1001"
 */
async function getNextTicketNumber(tenantId) {
  const context = getTenantContext()
  const rawTenantId =
    typeof tenantId === "string" && tenantId.trim()
      ? tenantId.trim()
      : typeof context?.tenantId === "string" && context.tenantId.trim()
        ? context.tenantId.trim()
        : ""

  if (!rawTenantId) {
    throw new Error("Tenant ID is required to generate next ticket number")
  }

  // Ensure initial seed row (seq: 1000) exists once without conflicting with $inc on the same field,
  // then atomically increment seq so concurrent callers receive strictly unique sequential numbers.
  const maxAttempts = 5
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await TicketCounter.updateOne(
        { tenantId: rawTenantId },
        { $setOnInsert: { tenantId: rawTenantId, seq: DEFAULT_TICKET_START_SEQ } },
        { upsert: true },
      )
    } catch (err) {
      if (err?.code !== 11000) {
        throw err
      }
    }

    const counter = await TicketCounter.findOneAndUpdate(
      { tenantId: rawTenantId },
      { $inc: { seq: 1 } },
      { new: true },
    )

    if (counter && typeof counter.seq === "number") {
      return `${TICKET_NUMBER_PREFIX}-${counter.seq}`
    }
  }

  throw new Error(`Failed to allocate sequential ticket number for tenant '${rawTenantId}'`)
}

TicketCounter.getNextTicketNumber = getNextTicketNumber

module.exports = TicketCounter
module.exports.TicketCounter = TicketCounter
module.exports.getNextTicketNumber = getNextTicketNumber
module.exports.DEFAULT_TICKET_START_SEQ = DEFAULT_TICKET_START_SEQ
