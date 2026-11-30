const mongoose = require("mongoose")

const accountSchema = new mongoose.Schema(
  {
    accountId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    companyName: {
      type: String,
      required: [true, "Company name is required"],
      trim: true,
      minlength: [2, "Company name must be at least 2 characters"],
      maxlength: [120, "Company name cannot exceed 120 characters"],
    },
    displayName: {
      type: String,
      required: [true, "Display name is required"],
      trim: true,
      minlength: [2, "Display name must be at least 2 characters"],
      maxlength: [100, "Display name cannot exceed 100 characters"],
    },
    adminUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    adminName: {
      type: String,
      required: true,
      trim: true,
    },
    adminEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    contactNumber: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["active", "suspended"],
      default: "active",
      required: true,
      index: true,
    },
    slug: {
      type: String,
      trim: true,
      lowercase: true,
      index: true,
      default: "",
    },
    // Multi-Workspace SaaS Mode (Default: false for standalone clients)
    workspaceModeEnabled: {
      type: Boolean,
      default: false,
      index: true,
    },
    // White-Label Settings
    customDomain: {
      type: String,
      trim: true,
      default: "",
      lowercase: true,
      validate: {
        validator: function (v) {
          if (!v) return true
          const clean = v.toLowerCase().trim().replace(/^https?:\/\//i, "").split("/")[0].split(":")[0]
          if (
            clean === "leads365.in" ||
            (clean.endsWith(".leads365.in") && clean !== "crm.leads365.in") ||
            clean === "localhost" ||
            clean.endsWith(".localhost") ||
            clean.endsWith(".vercel.app") ||
            clean.endsWith(".onrender.com")
          ) {
            return false
          }
          return true
        },
        message: (props) => `${props.value} is a core platform domain and cannot be configured as a custom domain.`,
      },
    },
    domainStatus: {
      type: String,
      enum: ["unconfigured", "pending", "pending_verification", "verified", "active"],
      default: "unconfigured",
    },
    logoUrl: {
      type: String,
      trim: true,
      default: "",
    },
    primaryColor: {
      type: String,
      trim: true,
      default: "#4f46e5",
    },
    pageTitle: {
      type: String,
      trim: true,
      default: "",
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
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

accountSchema.index({ status: 1, createdAt: -1 })
accountSchema.index({ adminUserId: 1 })

module.exports = mongoose.model("Account", accountSchema)
