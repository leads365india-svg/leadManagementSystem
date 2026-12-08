const mongoose = require("mongoose")

const subscriptionPlanSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Plan name is required"],
      trim: true,
    },
    slug: {
      type: String,
      required: [true, "Plan slug is required"],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    priceMonthly: {
      type: Number,
      default: 0,
      min: [0, "Monthly price cannot be negative"],
    },
    billingNote: {
      type: String,
      trim: true,
      default: "",
    },
    features: {
      callRecording: {
        type: Boolean,
        default: false,
      },
      aiCallSummary: {
        type: Boolean,
        default: false,
      },
      subProjects: {
        type: Boolean,
        default: false,
      },
      inventoryManagement: {
        type: Boolean,
        default: false,
      },
      smtpIntegration: {
        type: Boolean,
        default: false,
      },
      rolesEditable: {
        type: Boolean,
        default: false,
      },
      supportTickets: {
        type: Boolean,
        default: true,
      },
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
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

subscriptionPlanSchema.index({ isActive: 1, sortOrder: 1 })

module.exports = mongoose.model("SubscriptionPlan", subscriptionPlanSchema)
