const mongoose = require("mongoose")
const Lead = require("../models/Lead")
const User = require("../models/User")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
const assignmentService = require("./assignmentService")

/**
 * Shared Lead Service - Phase 6: Lead Model v2 & Shared Lead Service
 * 
 * Centralizes lead creation, phone normalization, attribution tracking,
 * and duplicate detection across all ingestion channels (Manual, Webhooks,
 * Meta Ads, Google Ads, IndiaMART, and integrations).
 */

/**
 * Extracts and normalizes marketing attribution touch parameters
 */
function extractAttributionPayload(payload = {}, defaultSource = "Direct") {
  const source = payload.utm_source || payload.utmSource || payload.source || defaultSource || "Direct"
  const medium = payload.utm_medium || payload.utmMedium || payload.medium || ""
  const campaign = payload.utm_campaign || payload.utmCampaign || payload.campaign || ""
  const term = payload.utm_term || payload.utmTerm || payload.term || ""
  const content = payload.utm_content || payload.utmContent || payload.content || ""
  const utmId = payload.utm_id || payload.utmId || ""
  const gclid = payload.gclid || ""
  const fbclid = payload.fbclid || ""
  const adId = payload.adId || payload.ad_id || ""
  const adSetId = payload.adSetId || payload.adset_id || payload.adsetId || ""
  const campaignId = payload.campaignId || payload.campaign_id || ""
  const landingPage = payload.landingPage || payload.landing_page || payload.pageUrl || ""
  const referrer = payload.referrer || payload.referrerUrl || ""

  return {
    source: typeof source === "string" ? source.trim() : "Direct",
    medium: typeof medium === "string" ? medium.trim() : "",
    campaign: typeof campaign === "string" ? campaign.trim() : "",
    term: typeof term === "string" ? term.trim() : "",
    content: typeof content === "string" ? content.trim() : "",
    utmId: typeof utmId === "string" ? utmId.trim() : "",
    gclid: typeof gclid === "string" ? gclid.trim() : "",
    fbclid: typeof fbclid === "string" ? fbclid.trim() : "",
    adId: typeof adId === "string" ? adId.trim() : "",
    adSetId: typeof adSetId === "string" ? adSetId.trim() : "",
    campaignId: typeof campaignId === "string" ? campaignId.trim() : "",
    landingPage: typeof landingPage === "string" ? landingPage.trim() : "",
    referrer: typeof referrer === "string" ? referrer.trim() : "",
    timestamp: new Date(),
  }
}

/**
 * Core unified method to create or merge a lead across any channel.
 * 
 * @param {Object} params
 * @param {string} params.tenantId - Tenant account ID (mandatory)
 * @param {string} [params.source="Website"] - Lead acquisition channel
 * @param {Object} params.payload - Incoming lead data
 * @param {Object} [params.options] - Configuration options:
 *   - duplicateHandling: "reject" | "update" | "merge" | "allow" (default: "reject")
 *   - defaultCountry: Default country calling code for phone normalizer (default: "+91")
 *   - overwriteName: boolean (default: false)
 * @param {Object} [params.actor] - Current authenticated user / worker context
 * @returns {Promise<{ action: "created" | "merged" | "duplicate_rejected", lead: Object, reason?: string }>}
 */
async function createOrMergeLead({
  tenantId,
  source = "Website",
  payload = {},
  options = {},
  actor = null,
}) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw new Error("Tenant context is required for lead creation")
  }

  const cleanTenantId = tenantId.trim()
  const name = typeof payload.name === "string" ? payload.name.trim() : ""
  if (!name || name.length < 2) {
    throw new Error("Valid lead name is required (minimum 2 characters)")
  }

  const rawEmail = typeof payload.email === "string" ? payload.email.toLowerCase().trim() : ""
  const rawPhone = typeof payload.phone === "string" ? payload.phone.trim() : ""
  const defaultCountry = options.defaultCountry || "+91"
  const phoneNormalized = rawPhone ? normalizePhoneE164(rawPhone, defaultCountry) : ""

  const duplicateHandling = options.duplicateHandling || "reject"

  const { acquireLeadIdentityLock } = require("./leadConcurrencyService")
  const lock = await acquireLeadIdentityLock({
    tenantId: cleanTenantId,
    email: rawEmail,
    phone: phoneNormalized || rawPhone,
    duplicateHandling,
  })

  try {
    // 1. Check for duplicates within caller's tenant partition and workspace scope
    const incomingWorkspaceId = payload.workspaceId || null
    const duplicateConditions = []
    if (rawEmail) {
      duplicateConditions.push({ email: rawEmail })
    }
    if (phoneNormalized) {
      duplicateConditions.push({ phoneNormalized })
    } else if (rawPhone) {
      duplicateConditions.push({ phone: rawPhone })
    }

    let existingLead = null
    let crossWorkspaceMatch = null

    if (duplicateConditions.length > 0) {
      if (incomingWorkspaceId) {
        // Workspace-scoped duplicate query
        existingLead = await Lead.findOne({
          tenantId: cleanTenantId,
          workspaceId: incomingWorkspaceId,
          $or: duplicateConditions,
          deletedAt: null,
        })

        // Cross-workspace match detection: if phone/email exists in another workspace, detect without merging across boundaries
        if (!existingLead) {
          crossWorkspaceMatch = await Lead.findOne({
            tenantId: cleanTenantId,
            workspaceId: { $ne: incomingWorkspaceId },
            $or: duplicateConditions,
            deletedAt: null,
          })
            .setOptions({ skipTenantFilter: true })
            .select("_id workspaceId name phone email")
            .lean()
        }
      } else {
        // Standalone or unassigned account-level scope
        existingLead = await Lead.findOne({
          tenantId: cleanTenantId,
          $or: duplicateConditions.map((cond) => ({
            ...cond,
            $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }],
          })),
          deletedAt: null,
        })
      }
    }

    const attributionTouch = extractAttributionPayload(payload, source)

    // 2. Handle duplicate scenarios
    if (existingLead) {
      if (duplicateHandling === "reject") {
        return {
          action: "duplicate_rejected",
          lead: existingLead,
          reason: "A lead with this email or phone number already exists in this account",
        }
      }

    if (duplicateHandling === "update" || duplicateHandling === "merge") {
      if (incomingWorkspaceId && !existingLead.workspaceId) {
        existingLead.workspaceId = incomingWorkspaceId
      }
      // Merge new data into existing lead
      if (options.overwriteName && name) {
        existingLead.name = name
      }
      if (payload.company && typeof payload.company === "string") {
        existingLead.company = payload.company.trim()
      }
      if (payload.city && typeof payload.city === "string") {
        existingLead.city = payload.city.trim()
      }
      if (payload.alternatePhone && typeof payload.alternatePhone === "string") {
        existingLead.alternatePhone = payload.alternatePhone.trim()
      }

      // Merge tags
      if (Array.isArray(payload.tags) && payload.tags.length > 0) {
        const cleanTags = payload.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
        const currentTags = Array.isArray(existingLead.tags) ? existingLead.tags : []
        existingLead.tags = Array.from(new Set([...currentTags, ...cleanTags]))
      }

      // Append message notes if provided
      if (payload.message && typeof payload.message === "string" && payload.message.trim()) {
        const timestampStr = new Date().toLocaleDateString()
        existingLead.message = existingLead.message
          ? `${existingLead.message}\n[Note ${timestampStr} via ${source}]: ${payload.message.trim()}`
          : payload.message.trim()
      }

      if (payload.landingPage) {
        existingLead.landingPage = String(payload.landingPage).trim()
      }
      if (payload.formId) {
        existingLead.formId = String(payload.formId).trim()
      }

      // First-touch attribution is write-once (preserve existing firstTouch); lastTouch is updated
      if (!existingLead.attribution) {
        existingLead.attribution = {
          firstTouch: attributionTouch,
          lastTouch: attributionTouch,
        }
      } else {
        if (!existingLead.attribution.firstTouch || !existingLead.attribution.firstTouch.source) {
          existingLead.attribution.firstTouch = attributionTouch
        }
        existingLead.attribution.lastTouch = attributionTouch
      }

      // Mirror non-empty UTM / Ad / Campaign / Form attribution fields into existingLead.metadata
      if (payload.metadata && typeof payload.metadata === "object") {
        if (!existingLead.metadata) existingLead.metadata = {}
        const mirrorKeys = [
          "utmSource",
          "utmMedium",
          "utmCampaign",
          "utmContent",
          "utmTerm",
          "utmId",
          "adId",
          "adName",
          "adsetId",
          "adsetName",
          "campaignId",
          "campaignName",
          "formId",
          "adHeadline",
          "ctwaClid",
          "ctwaReferral",
        ]
        let metaChanged = false
        for (const mk of mirrorKeys) {
          const val = payload.metadata[mk]
          if (val !== undefined && val !== null && val !== "") {
            existingLead.metadata[mk] = val
            metaChanged = true
          }
        }
        if (metaChanged && typeof existingLead.markModified === "function") {
          existingLead.markModified("metadata")
        }
      }

      // Update verification if verified proof supplied
      if (payload.isEmailVerified) {
        existingLead.isEmailVerified = true
        existingLead.verificationStatus = payload.verificationStatus || "verified"
      }

      // Update company if not set
      if (payload.company && !existingLead.company) {
        existingLead.company = String(payload.company).trim()
        if (!existingLead.metadata) existingLead.metadata = {}
        existingLead.metadata.company = existingLead.company
      }

      // Merge custom fields
      const incomingCustomFields = Array.isArray(payload.customFields) && payload.customFields.length > 0
        ? payload.customFields
        : (Array.isArray(payload.metadata?.customFields) ? payload.metadata.customFields : null)

      if (incomingCustomFields && incomingCustomFields.length > 0) {
        const existingCustomFields = Array.isArray(existingLead.customFields)
          ? [...existingLead.customFields]
          : (Array.isArray(existingLead.metadata?.customFields) ? [...existingLead.metadata.customFields] : [])

        const keyIndexMap = new Map()
        existingCustomFields.forEach((cf, idx) => {
          if (cf && cf.key) keyIndexMap.set(cf.key, idx)
        })

        for (const inc of incomingCustomFields) {
          if (!inc || !inc.key) continue
          if (keyIndexMap.has(inc.key)) {
            const idx = keyIndexMap.get(inc.key)
            existingCustomFields[idx] = {
              ...existingCustomFields[idx],
              value: inc.value,
              label: inc.label || existingCustomFields[idx].label,
              type: inc.type || existingCustomFields[idx].type,
            }
          } else {
            existingCustomFields.push({
              key: inc.key,
              label: inc.label,
              value: inc.value,
              type: inc.type || "text",
              order: existingCustomFields.length + 1,
            })
            keyIndexMap.set(inc.key, existingCustomFields.length - 1)
          }
        }

        existingLead.customFields = existingCustomFields
        if (!existingLead.metadata) existingLead.metadata = {}
        existingLead.metadata.customFields = existingCustomFields
      }

      existingLead.lastContactedAt = new Date()

      // Track transition history if status changed
      if (payload.status && payload.status !== existingLead.status) {
        const existingHistory = Array.isArray(existingLead.metadata?.statusHistory)
          ? existingLead.metadata.statusHistory
          : []
        const transitionRecord = {
          fromStatus: existingLead.status,
          toStatus: payload.status,
          transitionedAt: new Date(),
          transitionedBy: actor?.name || actor?.email || source,
        }
        if (!existingLead.metadata) existingLead.metadata = {}
        existingLead.metadata.statusHistory = [...existingHistory, transitionRecord]
        existingLead.status = payload.status
      }

      await existingLead.save()

      // Automatically reconcile historical calls matching this merged lead
      let mergedReconciledCalls = null
      try {
        const callService = require("./callService")
        mergedReconciledCalls = await callService.reconcileHistoricalCallsForLead({
          lead: existingLead,
          tenantId: cleanTenantId,
          user: actor,
        })
      } catch (reconcileErr) {
        console.warn("[LeadService] Call reconciliation notice on lead merge:", reconcileErr.message)
      }

      return {
        action: "merged",
        lead: existingLead,
        reconciledCalls: mergedReconciledCalls,
      }
    }
  }

  // 3. Resolve Ownership and Assignment
  let ownerId = null
  let assignedStaffId = "unassigned"
  let assignedTo = "Unassigned"

  if (payload.ownerId && mongoose.Types.ObjectId.isValid(payload.ownerId)) {
    ownerId = new mongoose.Types.ObjectId(payload.ownerId)
    assignedStaffId = ownerId.toString()
  } else if (payload.assignedStaffId && mongoose.Types.ObjectId.isValid(payload.assignedStaffId)) {
    ownerId = new mongoose.Types.ObjectId(payload.assignedStaffId)
    assignedStaffId = ownerId.toString()
  }

  let teamId = payload.teamId && mongoose.Types.ObjectId.isValid(payload.teamId)
    ? new mongoose.Types.ObjectId(payload.teamId)
    : null

  let routingReason = "Direct creation"
  if (ownerId) {
    const ownerDoc = await User.findOne({ _id: ownerId, tenantId: cleanTenantId, isActive: { $ne: false } })
    if (ownerDoc) {
      assignedTo = ownerDoc.name
    } else {
      assignedTo = payload.assignedTo || "Unassigned"
    }
    routingReason = "Directly assigned"
  } else if (payload.assignedTo && typeof payload.assignedTo === "string" && payload.assignedTo !== "Unassigned") {
    assignedTo = payload.assignedTo.trim()
    routingReason = `Directly assigned to ${assignedTo}`
  } else if (actor?.role === "agent" && actor?.name) {
    assignedTo = actor.name
    if (actor.id && mongoose.Types.ObjectId.isValid(actor.id)) {
      ownerId = new mongoose.Types.ObjectId(actor.id)
      assignedStaffId = actor.id
    }
    routingReason = "Created by agent"
  } else {
    // Phase 7: Evaluate automated assignment rules for tenant
    const routing = await assignmentService.resolveLeadAssignment(
      { source, tags: payload.tags, city: payload.city },
      cleanTenantId,
    )
    if (routing.ownerId) {
      ownerId = routing.ownerId
      assignedTo = routing.assignedTo
      assignedStaffId = routing.assignedStaffId
      if (!teamId && routing.teamId) {
        teamId = routing.teamId
      }
      routingReason = routing.reason
    } else {
      routingReason = routing.reason || "Unassigned pool"
    }
  }

  const tags = Array.isArray(payload.tags)
    ? payload.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean)
    : []

  const leadMetadata = typeof payload.metadata === "object" && payload.metadata !== null
    ? { ...payload.metadata }
    : {}

  if (payload.company && typeof payload.company === "string") {
    leadMetadata.company = payload.company.trim()
  }

  if (crossWorkspaceMatch) {
    leadMetadata.crossWorkspaceMatch = {
      matchedLeadId: crossWorkspaceMatch._id,
      matchedWorkspaceId: crossWorkspaceMatch.workspaceId,
      detectedAt: new Date(),
    }
  }

  const initialAssignmentHistory = [
    {
      fromOwnerId: null,
      fromOwnerName: "Unassigned Pool",
      toOwnerId: ownerId,
      toOwnerName: assignedTo,
      teamId,
      assignedBy: actor?.id && mongoose.Types.ObjectId.isValid(actor.id) ? new mongoose.Types.ObjectId(actor.id) : null,
      assignedByName: actor?.name || "System",
      assignedAt: new Date(),
      reason: routingReason,
    },
  ]

  // 4. Instantiate and Save Lead Model v2 Document
  const newLead = new Lead({
    workspaceId: incomingWorkspaceId || null,
    name,
    email: rawEmail,
    phone: rawPhone,
    phoneNormalized,
    alternatePhone: typeof payload.alternatePhone === "string" ? payload.alternatePhone.trim() : "",
    company: typeof payload.company === "string" ? payload.company.trim() : "",
    city: typeof payload.city === "string" ? payload.city.trim() : "",
    status: payload.status || "New",
    tenantId: cleanTenantId,
    source: typeof source === "string" ? source.trim() : "Website",
    sourceId: typeof payload.sourceId === "string" ? payload.sourceId.trim() : "",
    assignedTo,
    assignedStaffId,
    ownerId,
    teamId,
    tags,
    customFields: Array.isArray(payload.customFields)
      ? payload.customFields
      : (Array.isArray(leadMetadata.customFields) ? leadMetadata.customFields : []),
    attribution: {
      firstTouch: attributionTouch,
      lastTouch: attributionTouch,
    },
    assignmentHistory: initialAssignmentHistory,
    lastContactedAt: payload.lastContactedAt ? new Date(payload.lastContactedAt) : null,
    deletedAt: null,
    message: typeof payload.message === "string" ? payload.message.trim() : "",
    formId: typeof payload.formId === "string" ? payload.formId.trim() : "",
    ...(typeof payload.metaLeadId === "string" && payload.metaLeadId.trim()
      ? { metaLeadId: payload.metaLeadId.trim() }
      : {}),
    metaPageId: typeof payload.metaPageId === "string" ? payload.metaPageId.trim() : "",
    metaFormId: typeof payload.metaFormId === "string" ? payload.metaFormId.trim() : "",
    campaignId: typeof payload.campaignId === "string" ? payload.campaignId.trim() : "",
    campaignName: typeof payload.campaignName === "string" ? payload.campaignName.trim() : "",
    adsetId: typeof payload.adsetId === "string" ? payload.adsetId.trim() : "",
    adsetName: typeof payload.adsetName === "string" ? payload.adsetName.trim() : "",
    adId: typeof payload.adId === "string" ? payload.adId.trim() : "",
    adName: typeof payload.adName === "string" ? payload.adName.trim() : "",
    platform: payload.platform === "fb" || payload.platform === "ig" ? payload.platform : "",
    raw: payload.raw !== undefined ? payload.raw : null,
    ...(payload.createdAt ? { createdAt: new Date(payload.createdAt) } : {}),
    landingPage: typeof payload.landingPage === "string" ? payload.landingPage.trim() : "",
    isEmailVerified: Boolean(payload.isEmailVerified),
    verificationStatus: payload.verificationStatus || "unverified",
    isTest: Boolean(payload.isTest),
    metadata: leadMetadata,
  })

  const savedLead = await newLead.save()

  const isReplay = Boolean(options.isReplay)

  // Automatically reconcile historical unassigned calls matching this new lead (skip on replay)
  let reconciledCalls = null
  if (!isReplay) {
    try {
      const callService = require("./callService")
      reconciledCalls = await callService.reconcileHistoricalCallsForLead({
        lead: savedLead,
        tenantId: cleanTenantId,
        user: actor,
      })
    } catch (reconcileErr) {
      console.warn("[LeadService] Call reconciliation notice on lead creation:", reconcileErr.message)
    }
  }

  // Phase 10: Record lead.created activity event (skip on replay to avoid duplicate audit log)
  if (!isReplay) {
    try {
      const { activity } = require("./activityService")
      await activity.record({
        tenantId: cleanTenantId,
        leadId: savedLead._id,
        type: "lead.created",
        actor: actor
          ? {
              id: actor._id || actor.id,
              name: actor.name || "System",
              email: actor.email || "",
              role: actor.role || "user",
            }
          : { name: source || "System", role: "system" },
        payload: {
          source: savedLead.source,
          assignedTo: savedLead.assignedTo,
          status: savedLead.status,
          company: savedLead.company || "",
          landingPage: savedLead.landingPage || "",
        },
      })
    } catch (actErr) {
      console.error("Failed to record lead.created activity:", actErr.message)
    }
  }

  // Phase 15: Mobile lead assignment push notification (skip on replay to prevent duplicate notifications)
  if (savedLead.ownerId && !isReplay) {
    try {
      const pushService = require("./pushService")
      await pushService.sendLeadAssignedPush({
        tenantId: cleanTenantId,
        agentId: savedLead.ownerId,
        lead: savedLead,
      })
    } catch (pushErr) {
      console.error("Failed to trigger mobile push notification for new lead:", pushErr.message)
    }
  }

  return {
    action: "created",
    lead: savedLead,
    reconciledCalls,
  }
  } finally {
    await lock.release()
  }
}

const inFlightLastActivityBackfills = new Map()

/**
 * Idempotently backfills Lead.lastActivityAt = max(lastInteractionAt, createdAt)
 * for any leads where lastActivityAt is missing or null.
 */
async function backfillLeadLastActivityAt({ tenantId = null } = {}) {
  const scopeKey = tenantId ? String(tenantId) : "__all__"
  if (inFlightLastActivityBackfills.has(scopeKey)) {
    return inFlightLastActivityBackfills.get(scopeKey)
  }

  const run = (async () => {
    const missingFilter = {
      ...(tenantId ? { tenantId: String(tenantId) } : {}),
      $or: [
        { lastActivityAt: null },
        { lastActivityAt: { $exists: false } },
      ],
    }

    const hasMissing = await Lead.exists(missingFilter).setOptions({ skipTenantFilter: true })
    if (!hasMissing) {
      return { matched: 0, modified: 0 }
    }

    try {
      const res = await Lead.collection.updateMany(missingFilter, [
        {
          $set: {
            lastActivityAt: {
              $cond: [
                {
                  $and: [
                    { $ne: ["$lastInteractionAt", null] },
                    { $ne: [{ $type: "$lastInteractionAt" }, "missing"] },
                    {
                      $or: [
                        { $eq: [{ $ifNull: ["$createdAt", null] }, null] },
                        { $gt: ["$lastInteractionAt", "$createdAt"] },
                      ],
                    },
                  ],
                },
                "$lastInteractionAt",
                { $ifNull: ["$createdAt", "$$NOW"] },
              ],
            },
          },
        },
      ])

      return {
        matched: res?.matchedCount ?? 0,
        modified: res?.modifiedCount ?? 0,
      }
    } catch (_pipelineErr) {
      // Fallback for older MongoDB servers without update aggregation pipeline support
      const docs = await Lead.find(missingFilter)
        .select("_id createdAt lastInteractionAt")
        .setOptions({ skipTenantFilter: true })
        .lean()

      if (docs.length === 0) {
        return { matched: 0, modified: 0 }
      }

      const ops = docs.map((doc) => ({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: { lastActivityAt: Lead.computeEffectiveActivityAt(doc) } },
        },
      }))
      const bulkRes = await Lead.collection.bulkWrite(ops, { ordered: false })
      return {
        matched: docs.length,
        modified: bulkRes?.modifiedCount ?? 0,
      }
    }
  })().finally(() => {
    inFlightLastActivityBackfills.delete(scopeKey)
  })

  inFlightLastActivityBackfills.set(scopeKey, run)
  return run
}

/**
 * Soft delete a lead by stamping deletedAt
 */
async function softDeleteLead(leadId, tenantId) {
  if (!leadId || !tenantId) return null
  return Lead.findOneAndUpdate(
    { _id: leadId, tenantId },
    { deletedAt: new Date() },
    { new: true },
  )
}

module.exports = {
  createOrMergeLead,
  extractAttributionPayload,
  backfillLeadLastActivityAt,
  softDeleteLead,
}
