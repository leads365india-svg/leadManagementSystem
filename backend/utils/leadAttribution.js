/**
 * Shared Non-Website Lead Attribution & UTM Normalization Utility
 *
 * Normalizes explicit UTM parameters (snake_case & camelCase, case-insensitive)
 * from query params, request bodies, Meta field_data / tracking_parameters,
 * Google user_column_data, and landing URLs, then merges them cleanly over
 * channel/per-ad fallbacks and strips raw UTM keys from customer notes.
 */

const RAW_UTM_KEYS = [
  "utm_source",
  "utmsource",
  "utm_medium",
  "utmmedium",
  "utm_campaign",
  "utmcampaign",
  "utm_content",
  "utmcontent",
  "utm_term",
  "utmterm",
  "utm_id",
  "utmid",
]

const UTM_KEY_SET = new Set(RAW_UTM_KEYS)

function normalizeKey(key) {
  return String(key || "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .trim()
}

function normalizeCompactKey(key) {
  return String(key || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "")
    .trim()
}

function isUtmOrTrackingKey(key) {
  const compact = normalizeCompactKey(key)
  return UTM_KEY_SET.has(compact)
}

function cleanStr(val) {
  if (val === undefined || val === null) return ""
  return String(val).trim()
}

function pickFirst(obj, candidates) {
  if (!obj || typeof obj !== "object") return ""
  const entries = new Map()
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    const norm = normalizeKey(k)
    const compact = normalizeCompactKey(k)
    if (!entries.has(norm)) entries.set(norm, v)
    if (!entries.has(compact)) entries.set(compact, v)
  }

  for (const cand of candidates) {
    const val = entries.get(normalizeKey(cand)) ?? entries.get(normalizeCompactKey(cand))
    if (val !== undefined && val !== null) {
      const s = cleanStr(val)
      if (s) return s
    }
  }
  return ""
}

/**
 * Extracts explicit UTM & ad/campaign tracking parameters from a plain object.
 */
function extractExplicitUtmsFromObject(obj = {}) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {}
  }

  return {
    utmSource: pickFirst(obj, ["utm_source", "utmSource"]),
    utmMedium: pickFirst(obj, ["utm_medium", "utmMedium"]),
    utmCampaign: pickFirst(obj, ["utm_campaign", "utmCampaign"]),
    utmContent: pickFirst(obj, ["utm_content", "utmContent"]),
    utmTerm: pickFirst(obj, ["utm_term", "utmTerm"]),
    utmId: pickFirst(obj, ["utm_id", "utmId"]),
    gclid: pickFirst(obj, ["gclid", "gcl_id", "gclId"]),
    fbclid: pickFirst(obj, ["fbclid", "fbcl_id", "fbclId", "ctwa_clid"]),
    adId: pickFirst(obj, ["ad_id", "adId", "creative_id", "creativeId", "asset_id", "assetId"]),
    adName: pickFirst(obj, ["ad_name", "adName", "creative_name", "creativeName"]),
    adSetId: pickFirst(obj, ["adset_id", "adSetId", "adsetId", "adgroup_id", "adgroupId"]),
    adsetName: pickFirst(obj, ["adset_name", "adsetName", "adSetName", "adgroup_name", "adgroupName"]),
    campaignId: pickFirst(obj, ["campaign_id", "campaignId"]),
    campaignName: pickFirst(obj, ["campaign_name", "campaignName"]),
    formId: pickFirst(obj, ["form_id", "formId"]),
    sourceTag: pickFirst(obj, ["source_tag", "sourceTag"]),
  }
}

/**
 * Converts Meta field_data ([{ name, values }]) or Google user_column_data ([{ column_id, column_name, string_value }])
 * into a flat object for explicit UTM extraction.
 */
function flattenStructuredFieldEntries(entries) {
  if (!Array.isArray(entries)) return {}
  const flat = {}
  for (const item of entries) {
    if (!item || typeof item !== "object") continue
    if (item.name !== undefined) {
      const val = Array.isArray(item.values) && item.values.length > 0 ? item.values[0] : item.value
      if (val !== undefined && val !== null) flat[String(item.name)] = val
    }
    if (item.column_id !== undefined || item.column_name !== undefined) {
      const val = item.string_value ?? item.value
      if (val !== undefined && val !== null) {
        if (item.column_id) flat[String(item.column_id)] = val
        if (item.column_name) flat[String(item.column_name)] = val
      }
    }
  }
  return flat
}

/**
 * Parses UTM & click-ID query parameters out of a full or relative landing URL.
 */
function extractUtmsFromUrl(urlStr) {
  const raw = cleanStr(urlStr)
  if (!raw || !raw.includes("?")) return {}

  try {
    const parsed = raw.startsWith("http://") || raw.startsWith("https://")
      ? new URL(raw)
      : new URL(raw.startsWith("/") ? `https://example.local${raw}` : `https://example.local/${raw}`)

    const obj = {}
    for (const [k, v] of parsed.searchParams.entries()) {
      if (v) obj[k] = v
    }
    return extractExplicitUtmsFromObject(obj)
  } catch (_err) {
    return {}
  }
}

/**
 * Filters out raw UTM keys from arrays or plain objects so UTMs never leak into notes/extraFields.
 */
function stripUtmKeysFromNotes(entries) {
  if (Array.isArray(entries)) {
    return entries.filter((item) => {
      if (!item || typeof item !== "object") return true
      const key = item.key || item.name || item.id || item.question || ""
      return !isUtmOrTrackingKey(key)
    })
  }
  if (entries && typeof entries === "object") {
    const cleaned = {}
    for (const [k, v] of Object.entries(entries)) {
      if (!isUtmOrTrackingKey(k)) {
        cleaned[k] = v
      }
    }
    return cleaned
  }
  return entries
}

function mergeNonEmptyLayers(...layers) {
  const merged = {}
  const fields = [
    "utmSource",
    "utmMedium",
    "utmCampaign",
    "utmContent",
    "utmTerm",
    "utmId",
    "gclid",
    "fbclid",
    "adId",
    "adName",
    "adSetId",
    "adsetName",
    "campaignId",
    "campaignName",
    "formId",
    "sourceTag",
  ]
  for (const field of fields) {
    for (const layer of layers) {
      const val = cleanStr(layer?.[field])
      if (val) {
        merged[field] = val
        break
      }
    }
    if (!merged[field]) merged[field] = ""
  }
  return merged
}

/**
 * Builds unified Lead attribution (firstTouch/lastTouch), leadService payload fields,
 * and mirrored Lead.metadata fields for any non-website Lead Feed connector.
 */
function buildNonWebsiteLeadAttribution(rawInputs = {}, channelDefaults = {}) {
  const queryLayer = extractExplicitUtmsFromObject(rawInputs.query || {})
  const bodyLayer = extractExplicitUtmsFromObject(rawInputs.body || {})
  const fieldDataLayer = extractExplicitUtmsFromObject(
    flattenStructuredFieldEntries(rawInputs.fieldData)
  )
  const userColLayer = extractExplicitUtmsFromObject(
    flattenStructuredFieldEntries(rawInputs.userColumnData)
  )
  const trackingParamLayer = extractExplicitUtmsFromObject(
    typeof rawInputs.trackingParameters === "object" ? rawInputs.trackingParameters : {}
  )
  const urlLayer = extractUtmsFromUrl(rawInputs.landingUrl || "")

  const defaultsLayer = {
    utmSource: cleanStr(channelDefaults.source),
    utmMedium: cleanStr(channelDefaults.medium),
    utmCampaign: cleanStr(channelDefaults.campaign),
    utmContent: cleanStr(channelDefaults.content),
    utmTerm: cleanStr(channelDefaults.term),
    utmId: cleanStr(channelDefaults.utmId),
    gclid: cleanStr(channelDefaults.gclid),
    fbclid: cleanStr(channelDefaults.fbclid),
    adId: cleanStr(channelDefaults.adId),
    adName: cleanStr(channelDefaults.adName),
    adSetId: cleanStr(channelDefaults.adSetId),
    adsetName: cleanStr(channelDefaults.adsetName),
    campaignId: cleanStr(channelDefaults.campaignId),
    campaignName: cleanStr(channelDefaults.campaignName),
    formId: cleanStr(channelDefaults.formId),
    sourceTag: cleanStr(channelDefaults.sourceTag),
  }

  // Explicit parameters always win over channel fallbacks
  const resolved = mergeNonEmptyLayers(
    queryLayer,
    bodyLayer,
    fieldDataLayer,
    userColLayer,
    trackingParamLayer,
    urlLayer,
    defaultsLayer
  )

  // Mirror ad/campaign identifiers if explicit campaign/content came without explicit name fields
  const finalCampaignName = resolved.campaignName || resolved.utmCampaign || ""
  const finalAdName = resolved.adName || resolved.utmContent || ""

  const payloadFields = {
    utm_source: resolved.utmSource,
    utm_medium: resolved.utmMedium,
    utm_campaign: resolved.utmCampaign,
    utm_content: resolved.utmContent,
    utm_term: resolved.utmTerm,
    utm_id: resolved.utmId,
    gclid: resolved.gclid,
    fbclid: resolved.fbclid,
    adId: resolved.adId,
    adSetId: resolved.adSetId,
    campaignId: resolved.campaignId,
    ...(resolved.formId ? { formId: resolved.formId } : {}),
  }

  const attributionTouch = {
    source: resolved.utmSource,
    medium: resolved.utmMedium,
    campaign: resolved.utmCampaign,
    term: resolved.utmTerm,
    content: resolved.utmContent,
    utmId: resolved.utmId,
    gclid: resolved.gclid,
    fbclid: resolved.fbclid,
    adId: resolved.adId,
    adSetId: resolved.adSetId,
    campaignId: resolved.campaignId,
    landingPage: cleanStr(channelDefaults.landingPage),
    referrer: cleanStr(channelDefaults.referrer),
    timestamp: new Date(),
  }

  const metadataFields = {}
  const metaMap = {
    utmSource: resolved.utmSource,
    utmMedium: resolved.utmMedium,
    utmCampaign: resolved.utmCampaign,
    utmContent: resolved.utmContent,
    utmTerm: resolved.utmTerm,
    utmId: resolved.utmId,
    adId: resolved.adId,
    adName: finalAdName,
    adsetId: resolved.adSetId,
    adsetName: resolved.adsetName,
    campaignId: resolved.campaignId,
    campaignName: finalCampaignName,
    formId: resolved.formId,
  }
  for (const [k, v] of Object.entries(metaMap)) {
    if (v) metadataFields[k] = v
  }

  return {
    resolved,
    payloadFields,
    attributionTouch,
    metadataFields,
  }
}

module.exports = {
  UTM_KEY_SET,
  isUtmOrTrackingKey,
  extractExplicitUtmsFromObject,
  extractUtmsFromUrl,
  stripUtmKeysFromNotes,
  buildNonWebsiteLeadAttribution,
}
