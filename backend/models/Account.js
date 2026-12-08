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
    // SaaS Subscription Plan, Free Trial & Entitlement Fields
    // Existing Atlas accounts intentionally default to unrestricted active mode.
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubscriptionPlan",
      default: null,
    },
    planSlug: {
      type: String,
      trim: true,
      lowercase: true,
      default: null,
      index: true,
    },
    planType: {
      type: String,
      enum: ["trial", "active"],
      default: "active",
      index: true,
    },
    subscriptionStatus: {
      type: String,
      enum: ["trialing", "active", "expired", "suspended"],
      default: "active",
      index: true,
    },
    trialStartsAt: {
      type: Date,
      default: null,
    },
    trialEndsAt: {
      type: Date,
      default: null,
    },
    planLimits: {
      maxUsers: {
        type: Number,
        default: 0, // Legacy overall limit (0 = unlimited for active accounts; 1 for free trial accounts)
      },
      maxAdmins: {
        type: Number,
        default: null, // null = unlimited; integer >= 0 = strict admin seat limit
      },
      maxStaff: {
        type: Number,
        default: null, // null = unlimited; 0 = no staff allowed; integer > 0 = strict staff seat limit
      },
    },
    planFeatures: {
      callRecording: {
        type: Boolean,
        default: true,
      },
      aiCallSummary: {
        type: Boolean,
        default: true, // Enabled by default for existing active accounts; false for trial & Standard accounts
      },
      subProjects: {
        type: Boolean,
        default: true,
      },
      inventoryManagement: {
        type: Boolean,
        default: true,
      },
      smtpIntegration: {
        type: Boolean,
        default: true,
      },
      rolesEditable: {
        type: Boolean,
        default: true,
      },
      supportTickets: {
        type: Boolean,
        default: true,
      },
    },
    planFeatureOverrides: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    activatedAt: {
      type: Date,
      default: null,
    },
    activatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    trialNotes: {
      type: String,
      trim: true,
      default: "",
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
accountSchema.index({ planType: 1, subscriptionStatus: 1, trialEndsAt: 1 })

module.exports = mongoose.model("Account", accountSchema)
