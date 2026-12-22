const leadService = require("./leadService")
const { buildNonWebsiteLeadAttribution } = require("../utils/leadAttribution")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { runWithTenantContext } = require("../middleware/tenantContext")

/**
 * Meta Lead Mapping & Ingestion Service
 *
 * Maps Meta Graph `field_data` arrays, enforces per-connection form & ad filters,
 * routes leads through the tenant's canonical `leadService.createOrMergeLead` pipeline
 * (default stage + auto-assignment + call reconciliation), and cleanly ignores duplicate
 * `metaLeadId` collisions (`11000`).
 */

const STANDARD_FIELD_KEYS = new Set([
  "full_name",
  "fullname",
  "name",
  "first_name",
  "firstname",
  "last_name",
  "lastname",
  "email",
  "email_address",
  "phone_number",
  "phone",
  "mobile",
  "mobile_number",
  "city",
  "town",
])

/**
 * Maps Meta Lead Ads `field_data: [{ name, values }]` into normalized fields + customFields map.
 */
function mapFieldData(fieldData = []) {
  const entries = Array.isArray(fieldData) ? fieldData : []
  let fullName = ""
  let firstName = ""
  let lastName = ""
  let email = ""
  let phone = ""
  let city = ""
  const customFields = {}

  for (const item of entries) {
    if (!item || typeof item !== "object") continue
    const rawKey = String(item.name || "").trim()
    if (!rawKey) continue
    const key = rawKey.toLowerCase()
    const rawVal = Array.isArray(item.values) ? item.values[0] : item.value
    const value = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : ""
    if (!value) continue

    if (key === "full_name" || key === "fullname" || key === "name") {
      if (!fullName) fullName = value
    } else if (key === "first_name" || key === "firstname") {
      if (!firstName) firstName = value
    } else if (key === "last_name" || key === "lastname") {
      if (!lastName) lastName = value
    } else if (key === "email" || key === "email_address") {
      if (!email) email = value.toLowerCase()
    } else if (key === "phone_number" || key === "phone" || key === "mobile" || key === "mobile_number") {
      if (!phone) phone = value
    } else if (key === "city" || key === "town") {
      if (!city) city = value
    } else if (!STANDARD_FIELD_KEYS.has(key)) {
      customFields[rawKey] = value
    }
  }

  const combinedName = fullName || [firstName, lastName].filter(Boolean).join(" ").trim()

  return {
    name: combinedName,
    email,
    phone,
    city,
    customFields,
  }
}

/**
 * Converts a plain customFields key/value map into the structured array schema used by Lead.customFields.
 */
function toStructuredCustomFields(customFieldsMap = {}) {
  if (!customFieldsMap || typeof customFieldsMap !== "object") return []
  return Object.entries(customFieldsMap)
    .filter(([k, v]) => k && v !== undefined && v !== null && String(v).trim() !== "")
    .map(([key, value], idx) => ({
      key: String(key).trim(),
      label: String(key)
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim(),
      value,
      type: "text",
      order: idx + 1,
    }))
}

/**
 * Evaluates connection-level form & ad filters and persists a Meta lead strictly under `conn.tenantId`.
 */
async function saveMetaLead(conn, metaLead, { leadServiceImpl = leadService } = {}) {
  if (!conn || !conn.tenantId) {
    throw new Error("Valid MetaConnection with tenantId is required to save a Meta lead.")
  }
  if (!metaLead || !metaLead.id) {
    return { saved: false, skipped: true, reason: "missing_meta_lead_id" }
  }

  const formId = metaLead.form_id ? String(metaLead.form_id).trim() : ""
  const adId = metaLead.ad_id ? String(metaLead.ad_id).trim() : ""

  // 1. Form filter check: if conn.forms contains formId with enabled === false, skip cleanly
  if (formId && Array.isArray(conn.forms) && conn.forms.length > 0) {
    const matchedForm = conn.forms.find((f) => String(f.id) === formId)
    if (matchedForm && matchedForm.enabled === false) {
      return {
        saved: false,
        skipped: true,
        reason: "form_disabled",
        formId,
      }
    }
  }

  // 2. Allowed Ad IDs filter: if non-empty, only leads whose ad_id is in the list are saved
  const allowedAdIds = Array.isArray(conn.allowedAdIds)
    ? conn.allowedAdIds.map((id) => String(id).trim()).filter(Boolean)
    : []
  if (allowedAdIds.length > 0 && !allowedAdIds.includes(adId)) {
    return {
      saved: false,
      skipped: true,
      reason: "ad_filtered_out",
      adId,
    }
  }

  // 3. Map field_data into canonical Lead payload
  const mapped = mapFieldData(metaLead.field_data)
  const rawPlatform = String(metaLead.platform || "").toLowerCase().trim()
  const platform = rawPlatform === "ig" || rawPlatform === "instagram" ? "ig" : "fb"
  const createdAt = metaLead.created_time ? new Date(metaLead.created_time) : new Date()
  const safeCreatedAt = isNaN(createdAt.getTime()) ? new Date() : createdAt

  const safeName = mapped.name && mapped.name.length >= 2
    ? mapped.name
    : (mapped.phone ? `Meta Lead (${mapped.phone})` : "Meta Lead")

  const structuredCustomFields = toStructuredCustomFields(mapped.customFields)
  const notesFromCustomFields = Object.entries(mapped.customFields)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" | ")

  const attribution = buildNonWebsiteLeadAttribution(
    {
      fieldData: metaLead.field_data,
      trackingParameters: metaLead.tracking_parameters || metaLead.custom_disclaimer_responses || {},
      body: {
        campaign_name: metaLead.campaign_name,
        campaign_id: metaLead.campaign_id,
        ad_name: metaLead.ad_name,
        ad_id: adId,
        adset_name: metaLead.adset_name,
        adset_id: metaLead.adset_id,
        form_id: formId,
        platform,
      },
    },
    {
      source: platform === "ig" ? "instagram" : "facebook",
      medium: "paid_social",
      campaign: metaLead.campaign_name || metaLead.campaign_id || "",
      content: metaLead.ad_name || adId || "",
      term: metaLead.adset_name || metaLead.adset_id || "",
      adId,
      adName: metaLead.ad_name || "",
      adSetId: metaLead.adset_id ? String(metaLead.adset_id) : "",
      adsetName: metaLead.adset_name || "",
      campaignId: metaLead.campaign_id ? String(metaLead.campaign_id) : "",
      campaignName: metaLead.campaign_name || "",
      formId,
    }
  )

  const leadPayload = {
    name: safeName,
    email: mapped.email,
    phone: mapped.phone,
    city: mapped.city,
    status: "New",
    workspaceId: conn.workspaceId || null,
    formId,
    formName: metaLead.form_name ? String(metaLead.form_name).trim() : undefined,
    metaLeadId: String(metaLead.id).trim(),
    externalLeadId: `meta:${String(metaLead.id).trim()}`,
    metaPageId: String(conn.pageId || "").trim(),
    metaFormId: formId,
    campaignId: metaLead.campaign_id ? String(metaLead.campaign_id).trim() : "",
    campaignName: metaLead.campaign_name ? String(metaLead.campaign_name).trim() : "",
    adsetId: metaLead.adset_id ? String(metaLead.adset_id).trim() : "",
    adsetName: metaLead.adset_name ? String(metaLead.adset_name).trim() : "",
    adId,
    adName: metaLead.ad_name ? String(metaLead.ad_name).trim() : "",
    platform,
    customFields: structuredCustomFields,
    raw: metaLead,
    createdAt: safeCreatedAt,
    message: notesFromCustomFields ? notesFromCustomFields.slice(0, 1900) : "",
    ...(attribution.payloadFields || {}),
    metadata: {
      ...(attribution.metadataFields || {}),
      metaLeadId: String(metaLead.id).trim(),
      metaPageId: String(conn.pageId || "").trim(),
      metaFormId: formId,
      platform,
      isOrganic: Boolean(metaLead.is_organic),
      customFieldsMap: mapped.customFields,
    },
  }

  try {
    const result = await runWithTenantContext(
      {
        tenantId: conn.tenantId,
        workspaceId: conn.workspaceId || null,
        mode: conn.workspaceId ? "single_workspace" : "standalone",
        isSuperAdmin: false,
      },
      async () => {
        const res = await leadServiceImpl.createOrMergeLead({
          tenantId: conn.tenantId,
          source: "meta",
          payload: leadPayload,
          options: {
            duplicateHandling: "allow",
            defaultCountry: "+91",
          },
          actor: {
            role: "system",
            name: "Meta Lead Ads",
          },
        })

        // Non-blocking Event Ledger audit record inside the same tenant context
        IntegrationEvent.create({
          tenantId: conn.tenantId,
          workspaceId: conn.workspaceId || null,
          integrationType: "meta",
          source: "meta",
          idempotencyKey: `meta_lead_${conn.tenantId}_${metaLead.id}`,
          status: "processed",
          leadId: res.lead?._id || null,
          rawPayload: metaLead,
          normalizedPayload: {
            name: safeName,
            email: mapped.email,
            phone: mapped.phone,
            city: mapped.city,
            metaLeadId: String(metaLead.id),
            metaPageId: conn.pageId,
            metaFormId: formId,
            campaignName: leadPayload.campaignName,
            adName: leadPayload.adName,
            platform,
          },
          processedAt: new Date(),
        }).catch(() => {})

        return res
      }
    )

    return {
      saved: true,
      duplicate: false,
      lead: result.lead,
      action: result.action,
    }
  } catch (err) {
    // MongoDB duplicate key (11000) on partial unique index { tenantId, metaLeadId } -> ignore cleanly
    if (err && (err.code === 11000 || String(err.message || "").includes("E11000"))) {
      return {
        saved: false,
        duplicate: true,
        reason: "duplicate_meta_lead_id",
      }
    }
    throw err
  }
}

module.exports = {
  mapFieldData,
  toStructuredCustomFields,
  saveMetaLead,
}
