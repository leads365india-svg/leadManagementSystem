const mongoose = require("mongoose")
const SubscriptionPlan = require("../models/SubscriptionPlan")
const Account = require("../models/Account")

const CANONICAL_SUBSCRIPTION_PLANS = [
  {
    name: "Standard",
    slug: "standard",
    priceMonthly: 500,
    billingNote: "Per user / month (+18% GST)",
    features: {
      callRecording: false,
      aiCallSummary: false,
      subProjects: false,
      inventoryManagement: false,
      smtpIntegration: true,
      rolesEditable: true,
      supportTickets: true,
    },
    isActive: true,
    sortOrder: 1,
  },
  {
    name: "Professional",
    slug: "professional",
    priceMonthly: 1000,
    billingNote: "Per user / month (+18% GST)",
    features: {
      callRecording: true,
      aiCallSummary: true,
      subProjects: true,
      inventoryManagement: true,
      smtpIntegration: true,
      rolesEditable: true,
      supportTickets: true,
    },
    isActive: true,
    sortOrder: 2,
  },
  {
    name: "Custom",
    slug: "custom",
    priceMonthly: 0,
    billingNote: "Tailored proposal • Flexible billing (+18% GST)",
    features: {
      callRecording: true,
      aiCallSummary: true,
      subProjects: true,
      inventoryManagement: true,
      smtpIntegration: true,
      rolesEditable: true,
      supportTickets: true,
    },
    isActive: true,
    sortOrder: 3,
  },
]

/**
 * Idempotently seeds canonical SubscriptionPlan tiers (Standard, Professional, Custom)
 * and migrates legacy active Accounts without a planId onto the Custom plan while preserving
 * unrestricted maxAdmins / maxStaff quotas.
 */
async function ensureDefaultSubscriptionPlansAndMigrateTenants() {
  if (mongoose.connection.readyState !== 1) {
    return { skipped: true, reason: "Database not connected", plansBySlug: {}, migratedCount: 0 }
  }

  const plansBySlug = {}

  for (const planDef of CANONICAL_SUBSCRIPTION_PLANS) {
    let planDoc = await SubscriptionPlan.findOneAndUpdate(
      { slug: planDef.slug },
      { $setOnInsert: planDef },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean()

    // Backfill newly introduced feature keys onto already-seeded plan documents without overwriting customizations
    const missingFeatures = {}
    for (const [featureKey, defaultValue] of Object.entries(planDef.features || {})) {
      if (typeof planDoc?.features?.[featureKey] !== "boolean") {
        missingFeatures[`features.${featureKey}`] = Boolean(defaultValue)
      }
    }
    if (Object.keys(missingFeatures).length > 0) {
      planDoc = await SubscriptionPlan.findByIdAndUpdate(
        planDoc._id,
        { $set: missingFeatures },
        { new: true },
      ).lean()
    }

    plansBySlug[planDef.slug] = planDoc
  }

  const customPlan = plansBySlug.custom
  let migratedCount = 0

  if (customPlan && customPlan._id) {
    const legacyAccounts = await Account.find({
      planType: { $ne: "trial" },
      isDeleted: { $ne: true },
      $or: [
        { planId: null },
        { planId: { $exists: false } },
        { planSlug: null },
        { planSlug: "" },
        { planSlug: { $exists: false } },
      ],
    })
      .select("_id planId planSlug subscriptionStatus planLimits planFeatures")
      .lean()

    if (legacyAccounts.length > 0) {
      const plansById = new Map(
        Object.values(plansBySlug)
          .filter((p) => p && p._id)
          .map((p) => [p._id.toString(), p]),
      )

      const bulkOps = legacyAccounts.map((acc) => {
        const existingPlan = acc.planId ? plansById.get(acc.planId.toString()) : null
        const targetPlan = existingPlan || customPlan
        const defaultFeatures = targetPlan?.features || customPlan.features || {}

        return {
          updateOne: {
            filter: { _id: acc._id },
            update: {
              $set: {
                planId: targetPlan._id,
                planType: "active",
                planSlug: targetPlan.slug,
                subscriptionStatus: acc.subscriptionStatus || "active",
                planFeatures: {
                  callRecording:
                    typeof acc.planFeatures?.callRecording === "boolean"
                      ? acc.planFeatures.callRecording
                      : Boolean(defaultFeatures.callRecording),
                  aiCallSummary:
                    typeof acc.planFeatures?.aiCallSummary === "boolean"
                      ? acc.planFeatures.aiCallSummary
                      : Boolean(defaultFeatures.aiCallSummary),
                  subProjects:
                    typeof acc.planFeatures?.subProjects === "boolean"
                      ? acc.planFeatures.subProjects
                      : Boolean(defaultFeatures.subProjects),
                  inventoryManagement:
                    typeof acc.planFeatures?.inventoryManagement === "boolean"
                      ? acc.planFeatures.inventoryManagement
                      : Boolean(defaultFeatures.inventoryManagement),
                  smtpIntegration:
                    typeof acc.planFeatures?.smtpIntegration === "boolean"
                      ? acc.planFeatures.smtpIntegration
                      : defaultFeatures.smtpIntegration !== false,
                  rolesEditable:
                    typeof acc.planFeatures?.rolesEditable === "boolean"
                      ? acc.planFeatures.rolesEditable
                      : defaultFeatures.rolesEditable !== false,
                  supportTickets:
                    typeof acc.planFeatures?.supportTickets === "boolean"
                      ? acc.planFeatures.supportTickets
                      : defaultFeatures.supportTickets !== false,
                },
                planLimits: {
                  maxUsers: acc.planLimits?.maxUsers ?? 0,
                  maxAdmins: acc.planLimits?.maxAdmins !== undefined ? acc.planLimits.maxAdmins : null,
                  maxStaff: acc.planLimits?.maxStaff !== undefined ? acc.planLimits.maxStaff : null,
                },
              },
            },
          },
        }
      })

      const writeRes = await Account.bulkWrite(bulkOps, { ordered: false })
      migratedCount = Number(writeRes?.modifiedCount || legacyAccounts.length)
    }
  }

  return {
    skipped: false,
    plansCount: Object.keys(plansBySlug).length,
    plansBySlug,
    migratedCount,
  }
}

module.exports = {
  CANONICAL_SUBSCRIPTION_PLANS,
  ensureDefaultSubscriptionPlansAndMigrateTenants,
}
