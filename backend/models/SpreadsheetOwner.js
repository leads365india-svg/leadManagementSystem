const mongoose = require("mongoose")

/**
 * SpreadsheetOwner Model — Global Anti-Hijack Lock (Intentionally NO tenantIsolationPlugin)
 *
 * Ensures a single Google Spreadsheet ID can only be claimed by one CRM tenant (`tenantId`)
 * at a time, while permitting multiple sheet tabs within that same tenant.
 */
const spreadsheetOwnerSchema = new mongoose.Schema(
  {
    spreadsheetId: {
      type: String,
      required: [true, "Spreadsheet ID is required"],
      unique: true,
      trim: true,
    },
    tenantId: {
      type: String,
      required: [true, "Tenant ID is required"],
      trim: true,
      index: true,
    },
    activeConfigs: {
      type: Number,
      default: 1,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
)

module.exports =
  mongoose.models.SpreadsheetOwner || mongoose.model("SpreadsheetOwner", spreadsheetOwnerSchema)
