const crypto = require("crypto")
const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { normalizeSource } = require("../models/LeadSource")
const Lead = require("../models/Lead")
const User = require("../models/User")
const Team = require("../models/Team")
const Workspace = require("../models/Workspace")
const Account = require("../models/Account")
const { runWithTenantContext } = require("../middleware/tenantContext")
const leadService = require("./leadService")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
const { hashApiKey, maskSecret } = require("../utils/cryptoUtils")
const {
  isUtmOrTrackingKey,
  buildNonWebsiteLeadAttribution,
} = require("../utils/leadAttribution")

/**
 * Leads-365 CRM - Directory & Portal Lead Feeds Service
 *
 * Unified multi-tenant ingestion engine for Indian lead portals:
 * - Justdial (`justdial`)
 * - 99acres (`99acres`)
 * - Housing.com (`housing`)
 * - Yellow Pages (`yellowpages`)
 */

const DIRECTORY_PROVIDER_CONFIGS = {
  justdial: {
    type: "justdial",
    displayName: "Justdial",
    defaultName: "Justdial Lead Feed",
    defaultSource: "Justdial",
    keyPrefix: "jd_sec_",
    utmSource: "justdial",
    utmMedium: "directory",
    credentialHints: {
      apiKeyLabel: "Justdial API Key (Optional)",
      identifierField: "parentId",
      identifierLabel: "Justdial Parent / Account ID (Optional)",
    },
  },
  "99acres": {
    type: "99acres",
    displayName: "99acres",
    defaultName: "99acres Lead Feed",
    defaultSource: "99acres",
    keyPrefix: "acres99_sec_",
    utmSource: "99acres",
    utmMedium: "real_estate_portal",
    credentialHints: {
      apiKeyLabel: "99acres API Key / Password (Optional)",
      identifierField: "username",
      identifierLabel: "99acres Account Username / Email (Optional)",
    },
  },
  housing: {
    type: "housing",
    displayName: "Housing.com",
    defaultName: "Housing.com Lead Feed",
    defaultSource: "Housing.com",
    keyPrefix: "hsg_sec_",
    utmSource: "housing",
    utmMedium: "real_estate_portal",
    credentialHints: {
      apiKeyLabel: "Housing.com CRM API Key (Optional)",
      identifierField: "profileId",
      identifierLabel: "Housing.com Developer / Broker Profile ID (Optional)",
    },
  },
  yellowpages: {
    type: "yellowpages",
    displayName: "Yellow Pages",
    defaultName: "Yellow Pages Lead Feed",
    defaultSource: "Yellow Pages",
    keyPrefix: "yp_sec_",
    utmSource: "yellowpages",
    utmMedium: "business_directory",
    credentialHints: {
      apiKeyLabel: "Yellow Pages API Key (Optional)",
      identifierField: "listingId",
      identifierLabel: "Yellow Pages Listing / Account ID (Optional)",
    },
  },
}

const DIRECTORY_PROVIDER_KEYS = Object.keys(DIRECTORY_PROVIDER_CONFIGS)

const SECRET_OR_INTERNAL_KEYS = new Set([
  "secret",
  "webhooksecret",
  "webhook_secret",
  "token",
  "apikey",
  "api_key",
  "x_api_key",
  "x_webhook_secret",
  "authorization",
  "password",
  "istest",
  "is_test",
  "createreallead",
  "create_real_lead",
  "tenantid",
  "tenant_id",
])

function isDirectoryProvider(provider) {
  return Boolean(provider && Object.prototype.hasOwnProperty.call(DIRECTORY_PROVIDER_CONFIGS, provider))
}

function getDirectoryProviderConfig(provider) {
  return isDirectoryProvider(provider) ? DIRECTORY_PROVIDER_CONFIGS[provider] : null
}

/**
 * Generates a high-entropy webhook secret token for a directory provider.
 */
function generateDirectorySecret(provider) {
  const cfg = getDirectoryProviderConfig(provider)
  const prefix = cfg ? cfg.keyPrefix : "dir_sec_"
  const rawSecret = `${prefix}${crypto.randomBytes(24).toString("hex")}`
  const keyHash = hashApiKey(rawSecret)
  const maskedSecret = maskSecret(rawSecret)
  return { rawSecret, keyHash, maskedSecret }
}

/**
 * Constant-time string comparison.
 */
function verifySecretConstantTime(incoming, expected) {
  if (!incoming || !expected) return false
  if (typeof incoming !== "string" || typeof expected !== "string") return false

  const inBuf = Buffer.from(incoming.trim(), "utf8")
  const expBuf = Buffer.from(expected.trim(), "utf8")

  if (inBuf.length !== expBuf.length) {
    crypto.timingSafeEqual(inBuf, inBuf)
    return false
  }
  return crypto.timingSafeEqual(inBuf, expBuf)
}

/**
 * Verifies an incoming webhook token/secret against the tenant's Integration document.
 */
function verifyWebhookRequestSecret(incomingSecret, integration) {
  if (!incomingSecret || typeof incomingSecret !== "string" || !incomingSecret.trim() || !integration) {
    return false
  }
  const cleanSecret = incomingSecret.trim()

  let decrypted = null
  try {
    decrypted = integration.getDecryptedCredentials ? integration.getDecryptedCredentials() : null
  } catch (_e) {
    decrypted = null
  }

  if (decrypted?.webhookSecret) {
    if (verifySecretConstantTime(cleanSecret, decrypted.webhookSecret)) {
      return true
    }
  } else if (integration.apiKeyHash) {
    const incomingHash = hashApiKey(cleanSecret)
    if (verifySecretConstantTime(incomingHash, integration.apiKeyHash)) {
      return true
    }
  }

  if (decrypted?.providerApiKey && String(decrypted.providerApiKey).trim().length >= 6) {
    if (verifySecretConstantTime(cleanSecret, String(decrypted.providerApiKey).trim())) {
      return true
    }
  }

  return false
}

/**
 * Case-insensitive and separator-tolerant field reader for incoming portal payloads.
 */
function createPayloadReader(payload = {}) {
  const safePayload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}
  const normalizedMap = new Map()

  for (const [k, v] of Object.entries(safePayload)) {
    if (v === undefined || v === null) continue
    const normKey = String(k).toLowerCase().replace(/[\s_-]+/g, "")
    if (!normalizedMap.has(normKey)) {
      normalizedMap.set(normKey, v)
    }
  }

  const read = (...keys) => {
    for (const k of keys) {
      const val = safePayload[k]
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return String(val).trim()
      }
    }
    for (const k of keys) {
      const normKey = String(k).toLowerCase().replace(/[\s_-]+/g, "")
      const val = normalizedMap.get(normKey)
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return String(val).trim()
      }
    }
    return ""
  }

  return { read, raw: safePayload }
}

function collectExtraMetadata(payload = {}, consumedNormalizedKeys = new Set()) {
  const extraFields = {}
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return extraFields
  }

  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined || v === null || v === "") continue
    const normKey = String(k).toLowerCase().replace(/[\s_-]+/g, "")
    if (SECRET_OR_INTERNAL_KEYS.has(normKey) || consumedNormalizedKeys.has(normKey) || isUtmOrTrackingKey(k)) {
      continue
    }
    extraFields[k] = v
  }
  return extraFields
}

function buildNormalizedKeySet(keys = []) {
  return new Set(keys.map((k) => String(k).toLowerCase().replace(/[\s_-]+/g, "")))
}

function isTruthyFlag(val) {
  if (val === undefined || val === null) return false
  const s = String(val).trim().toLowerCase()
  return s === "1" || s === "true" || s === "yes" || s === "y"
}

/**
 * Portal-specific real-world field normalizers.
 */
const PROVIDER_NORMALIZERS = {
  justdial(payload) {
    const { read } = createPayloadReader(payload)
    const name =
      read("name", "sender_name", "senderName", "leadname", "customer_name", "full_name", "fullName") ||
      "Justdial Lead"
    const prefix = read("prefix", "salutation")
    const phone = read("mobile", "phone", "sender_mobile", "senderMobile", "phone_number", "contact_number", "tel")
    const email = read("email", "sender_email", "senderEmail", "email_id").toLowerCase()
    const company = read("company", "company_name", "companyName", "business_name", "dname")
    const area = read("area")
    const brancharea = read("brancharea", "branch_area")
    const city = read("city", "brancharea", "area", "location")
    const pincode = read("pincode", "branchpin", "branch_pin", "pin")
    const category = read("category", "parent_category", "catname")
    const keyword = read("keyword", "search_keyword", "product")
    const date = read("date", "lead_date")
    const time = read("time", "lead_time")
    const leadtype = read("leadtype", "lead_type")
    const parentid = read("parentid", "parent_id")
    const dncmobileRaw = read("dncmobile", "dnc_mobile")
    const dncphoneRaw = read("dncphone", "dnc_phone")
    const dncMobileFlag = isTruthyFlag(dncmobileRaw)
    const dncPhoneFlag = isTruthyFlag(dncphoneRaw)
    const dncFlagged = dncMobileFlag || dncPhoneFlag
    const baseMessage = read("message", "query", "requirement", "enquiry", "comments")
    const externalRefId = read("leadid", "lead_id", "leadId", "unique_id", "idempotency_key", "idempotencyKey", "id")

    const messageLines = []
    if (baseMessage) messageLines.push(baseMessage)
    if (category) messageLines.push(`Category: ${category}`)
    if (keyword) messageLines.push(`Keyword: ${keyword}`)
    if (leadtype) messageLines.push(`Lead Type: ${leadtype}`)
    if (area) messageLines.push(`Area: ${area}`)
    if (brancharea && brancharea !== area) messageLines.push(`Branch Area: ${brancharea}`)
    if (pincode) messageLines.push(`Pincode: ${pincode}`)
    if (date || time) messageLines.push(`Lead Time: ${[date, time].filter(Boolean).join(" ")}`)
    if (parentid) messageLines.push(`Parent ID: ${parentid}`)
    if (dncFlagged) {
      const flaggedChannels = [dncMobileFlag ? "Mobile" : "", dncPhoneFlag ? "Phone" : ""].filter(Boolean).join("/")
      messageLines.push(`DNC Status: DNC Flagged (${flaggedChannels || "1"})`)
    }
    if (externalRefId) messageLines.push(`Justdial Lead ID: ${externalRefId}`)

    const consumed = buildNormalizedKeySet([
      "prefix", "salutation",
      "name", "sender_name", "leadname", "customer_name", "full_name",
      "mobile", "phone", "sender_mobile", "phone_number", "contact_number", "tel",
      "email", "sender_email", "email_id",
      "company", "company_name", "business_name", "dname",
      "city", "area", "brancharea", "branch_area", "location",
      "pincode", "branchpin", "branch_pin", "pin",
      "category", "parent_category", "catname", "keyword", "search_keyword", "product",
      "date", "lead_date", "time", "lead_time", "leadtype", "lead_type",
      "parentid", "parent_id", "dncmobile", "dnc_mobile", "dncphone", "dnc_phone",
      "message", "query", "requirement", "enquiry", "comments",
      "leadid", "lead_id", "unique_id", "idempotency_key", "id",
    ])

    return {
      name,
      phone,
      email,
      company,
      city,
      externalRefId,
      parentid,
      utmCampaign: category || keyword || company || "Justdial Enquiry",
      utmContent: leadtype || category || "",
      utmTerm: [city, area].filter(Boolean).join(" - ") || city || area || "",
      messageLines,
      providerMetadata: {
        prefix: prefix || undefined,
        category: category || undefined,
        keyword: keyword || undefined,
        leadtype: leadtype || undefined,
        area: area || undefined,
        brancharea: brancharea || undefined,
        pincode: pincode || undefined,
        leadDate: date || undefined,
        leadTime: time || undefined,
        parentid: parentid || undefined,
        dncmobile: dncmobileRaw || undefined,
        dncphone: dncphoneRaw || undefined,
        dncFlagged,
        dncStatus: dncFlagged ? "DNC Flagged" : "Clear",
        extraFields: collectExtraMetadata(payload, consumed),
      },
    }
  },

  "99acres"(payload) {
    const { read } = createPayloadReader(payload)
    const name =
      read("name", "sender_name", "senderName", "buyer_name", "buyerName", "user_name", "contact_name", "full_name") ||
      "99acres Lead"
    const phone = read("mobile", "phone", "buyer_mobile", "buyer_phone", "phone_number", "contact_no", "contact_number")
    const email = read("email", "buyer_email", "buyerEmail", "user_email", "sender_email").toLowerCase()
    const company = read("company", "company_name", "companyName")
    const locality = read("locality", "sub_locality", "location")
    const city = read("city", "locality", "location")
    const propertyId = read("property_id", "propertyId", "listing_id", "prop_id")
    const projectName = read("project_name", "projectName", "property_name", "propertyName", "society_name")
    const bhk = read("bhk", "configuration", "bedrooms")
    const propertyType = read("property_type", "propertyType", "unit_type")
    const budget = read("budget", "price", "budget_range", "max_budget")
    const responseType = read("response_type", "responseType", "enquiry_type")
    const verifiedPhone = read("verified_phone", "verifiedPhone")
    const verifiedEmail = read("verified_email", "verifiedEmail")
    const date = read("date", "lead_date")
    const time = read("time", "lead_time")
    const baseMessage = read("message", "remarks", "requirement", "comments", "enquiry")
    const externalRefId = read("query_id", "queryId", "inquiry_id", "inquiryId", "lead_id", "leadId", "enquiry_id", "idempotency_key", "id")

    const bhkTypeSummary = [bhk, propertyType].filter(Boolean).join(" / ")

    const messageLines = []
    if (baseMessage) messageLines.push(baseMessage)
    if (projectName) messageLines.push(`Project/Property Name: ${projectName}`)
    if (propertyId) messageLines.push(`Property ID: ${propertyId}`)
    if (bhkTypeSummary) messageLines.push(`BHK/Type: ${bhkTypeSummary}`)
    if (budget) messageLines.push(`Budget: ${budget}`)
    if (locality) messageLines.push(`Locality: ${locality}`)
    if (responseType) messageLines.push(`Response Type: ${responseType}`)
    if (verifiedPhone) messageLines.push(`Verified Phone: ${verifiedPhone}`)
    if (verifiedEmail) messageLines.push(`Verified Email: ${verifiedEmail}`)
    if (date || time) messageLines.push(`Inquiry Time: ${[date, time].filter(Boolean).join(" ")}`)
    if (externalRefId) messageLines.push(`99acres Query ID: ${externalRefId}`)

    const consumed = buildNormalizedKeySet([
      "name", "sender_name", "buyer_name", "user_name", "contact_name", "full_name",
      "mobile", "phone", "buyer_mobile", "buyer_phone", "phone_number", "contact_no", "contact_number",
      "email", "buyer_email", "user_email", "sender_email",
      "company", "company_name", "city", "locality", "sub_locality", "location",
      "property_id", "listing_id", "prop_id", "project_name", "property_name", "society_name",
      "bhk", "configuration", "bedrooms", "property_type", "unit_type",
      "budget", "price", "budget_range", "max_budget",
      "response_type", "enquiry_type", "verified_phone", "verified_email",
      "date", "lead_date", "time", "lead_time",
      "message", "remarks", "requirement", "comments", "enquiry",
      "query_id", "inquiry_id", "lead_id", "enquiry_id", "idempotency_key", "id",
    ])

    return {
      name,
      phone,
      email,
      company,
      city,
      externalRefId,
      utmCampaign: projectName || propertyType || "99acres Property Enquiry",
      utmContent: propertyId || responseType || propertyType || "",
      utmTerm: [city, locality].filter(Boolean).join(" - ") || city || locality || "",
      messageLines,
      providerMetadata: {
        propertyId: propertyId || undefined,
        projectName: projectName || undefined,
        locality: locality || undefined,
        bhk: bhk || undefined,
        propertyType: propertyType || undefined,
        budget: budget || undefined,
        responseType: responseType || undefined,
        verifiedPhone: verifiedPhone ? isTruthyFlag(verifiedPhone) : undefined,
        verifiedEmail: verifiedEmail ? isTruthyFlag(verifiedEmail) : undefined,
        leadDate: date || undefined,
        leadTime: time || undefined,
        extraFields: collectExtraMetadata(payload, consumed),
      },
    }
  },

  housing(payload) {
    const { read } = createPayloadReader(payload)
    const name = read("name", "lead_name", "leadName", "buyer_name", "sender_name", "full_name") || "Housing.com Lead"
    const phone = read("mobile", "phone", "phone_number", "contact_number", "buyer_mobile")
    const email = read("email", "lead_email", "buyer_email", "sender_email").toLowerCase()
    const company = read("company", "company_name", "companyName")
    const projectName = read("project_name", "projectName", "listing_title", "listingTitle", "property_name")
    const listingId = read("project_id", "projectId", "listing_id", "listingId", "property_id")
    const locality = read("locality", "micro_market", "microMarket", "location", "sub_locality")
    const city = read("city", "locality", "micro_market", "location")
    const bhk = read("bhk", "configuration", "config")
    const propertyType = read("property_type", "propertyType", "unit_type")
    const explicitBudget = read("budget", "price")
    const minPrice = read("min_price", "minPrice")
    const maxPrice = read("max_price", "maxPrice")
    const budget =
      explicitBudget ||
      (minPrice && maxPrice
        ? `${minPrice} - ${maxPrice}`
        : minPrice || maxPrice || "")
    const sourceMedium = read("source_medium", "sourceMedium", "medium")
    const createdAt = read("created_at", "createdAt", "lead_date")
    const baseMessage = read("message", "requirement", "remarks", "comments", "enquiry")
    const externalRefId = read("lead_id", "leadId", "enquiry_id", "enquiryId", "query_id", "idempotency_key", "id")

    const configSummary = [bhk, propertyType].filter(Boolean).join(" / ")

    const messageLines = []
    if (baseMessage) messageLines.push(baseMessage)
    if (projectName) messageLines.push(`Project/Listing Name: ${projectName}`)
    if (listingId) messageLines.push(`Listing ID: ${listingId}`)
    if (configSummary) messageLines.push(`Configuration/BHK: ${configSummary}`)
    if (budget) messageLines.push(`Budget: ${budget}`)
    if (locality) messageLines.push(`Micro-Market/Locality: ${locality}`)
    if (sourceMedium) messageLines.push(`Source Medium: ${sourceMedium}`)
    if (createdAt) messageLines.push(`Created At: ${createdAt}`)
    if (externalRefId) messageLines.push(`Housing.com Lead ID: ${externalRefId}`)

    const consumed = buildNormalizedKeySet([
      "name", "lead_name", "buyer_name", "sender_name", "full_name",
      "mobile", "phone", "phone_number", "contact_number", "buyer_mobile",
      "email", "lead_email", "buyer_email", "sender_email",
      "company", "company_name", "project_name", "listing_title", "property_name",
      "project_id", "listing_id", "property_id",
      "city", "locality", "micro_market", "location", "sub_locality",
      "bhk", "configuration", "config", "property_type", "unit_type",
      "budget", "price", "min_price", "max_price",
      "source_medium", "medium", "created_at", "lead_date",
      "message", "requirement", "remarks", "comments", "enquiry",
      "lead_id", "enquiry_id", "query_id", "idempotency_key", "id",
    ])

    return {
      name,
      phone,
      email,
      company,
      city,
      externalRefId,
      utmCampaign: projectName || propertyType || "Housing.com Property Enquiry",
      utmContent: listingId || bhk || propertyType || "",
      utmTerm: [city, locality].filter(Boolean).join(" - ") || city || locality || "",
      messageLines,
      providerMetadata: {
        projectName: projectName || undefined,
        listingId: listingId || undefined,
        locality: locality || undefined,
        bhk: bhk || undefined,
        propertyType: propertyType || undefined,
        budget: budget || undefined,
        minPrice: minPrice || undefined,
        maxPrice: maxPrice || undefined,
        sourceMedium: sourceMedium || undefined,
        portalCreatedAt: createdAt || undefined,
        extraFields: collectExtraMetadata(payload, consumed),
      },
    }
  },

  yellowpages(payload) {
    const { read } = createPayloadReader(payload)
    const name =
      read("name", "sender_name", "senderName", "contact_name", "customer_name", "full_name") ||
      "Yellow Pages Lead"
    const phone = read("mobile", "phone", "phone_number", "telephone", "tel", "contact_no")
    const email = read("email", "sender_email", "senderEmail", "contact_email").toLowerCase()
    const company = read("company", "business_name", "company_name", "companyName")
    const locality = read("locality", "area", "location", "suburb")
    const city = read("city", "locality", "area", "location", "suburb")
    const pincode = read("pincode", "postcode", "zip")
    const category = read("category", "business_category", "businessCategory")
    const service = read("service", "service_requested", "product")
    const date = read("date", "lead_date")
    const time = read("time", "lead_time")
    const baseMessage = read("requirement", "message", "enquiry", "inquiry", "comments", "description")
    const externalRefId = read("lead_id", "leadId", "enquiry_id", "enquiryId", "listing_id", "idempotency_key", "id")

    const messageLines = []
    if (baseMessage) messageLines.push(baseMessage)
    if (category) messageLines.push(`Category: ${category}`)
    if (service) messageLines.push(`Service: ${service}`)
    if (locality && locality !== city) messageLines.push(`Locality/Area: ${locality}`)
    if (pincode) messageLines.push(`Pincode: ${pincode}`)
    if (date || time) messageLines.push(`Inquiry Time: ${[date, time].filter(Boolean).join(" ")}`)
    if (externalRefId) messageLines.push(`Yellow Pages Lead ID: ${externalRefId}`)

    const consumed = buildNormalizedKeySet([
      "name", "sender_name", "sendername", "contact_name", "customer_name", "full_name",
      "mobile", "phone", "phone_number", "telephone", "tel", "contact_no",
      "email", "sender_email", "contact_email",
      "company", "business_name", "company_name",
      "city", "locality", "area", "location", "suburb", "pincode", "postcode", "zip",
      "category", "business_category", "service", "service_requested", "product",
      "date", "lead_date", "time", "lead_time",
      "requirement", "message", "enquiry", "inquiry", "comments", "description",
      "lead_id", "enquiry_id", "listing_id", "idempotency_key", "id",
    ])

    return {
      name,
      phone,
      email,
      company,
      city,
      externalRefId,
      utmCampaign: category || service || company || "Yellow Pages Directory Enquiry",
      utmContent: service || category || company || "",
      utmTerm: [city, locality].filter(Boolean).join(" - ") || city || locality || "",
      messageLines,
      providerMetadata: {
        category: category || undefined,
        service: service || undefined,
        locality: locality || undefined,
        pincode: pincode || undefined,
        leadDate: date || undefined,
        leadTime: time || undefined,
        extraFields: collectExtraMetadata(payload, consumed),
      },
    }
  },
}

/**
 * Normalizes a directory provider payload into a standard CRM lead object + provider metadata.
 */
function normalizeDirectoryPayload(provider, payload = {}, integration = {}) {
  const cfg = getDirectoryProviderConfig(provider)
  if (!cfg) {
    throw new Error(`Unsupported directory lead feed provider: ${provider}`)
  }

  const normalizer = PROVIDER_NORMALIZERS[provider]
  const extracted = normalizer(payload)

  let name = String(extracted.name || `${cfg.displayName} Lead`).trim().slice(0, 100)
  if (name.length < 2) {
    name = `${cfg.displayName} Lead`
  }

  const phone = String(extracted.phone || "").trim()
  const email = String(extracted.email || "").toLowerCase().trim()
  const company = String(extracted.company || "").trim().slice(0, 150)
  const city = String(extracted.city || "").trim().slice(0, 100)
  const externalRefId = String(extracted.externalRefId || "").trim()
  const configuredSource =
    typeof integration?.settings?.leadSource === "string" && integration.settings.leadSource.trim()
      ? integration.settings.leadSource.trim()
      : cfg.defaultSource

  const message = extracted.messageLines.filter(Boolean).join("\n").slice(0, 2000)
  const attr = buildNonWebsiteLeadAttribution(
    { body: payload },
    {
      source: cfg.utmSource || provider,
      medium: cfg.utmMedium || "directory",
      campaign: extracted.utmCampaign,
      content: extracted.utmContent || "",
      term: extracted.utmTerm || "",
      campaignName: extracted.utmCampaign,
      landingPage: `${cfg.displayName} Lead Feed`,
    }
  )

  return {
    provider,
    name,
    phone,
    phoneNormalized: phone ? normalizePhoneE164(phone, "+91") : "",
    email,
    company,
    city,
    message,
    externalRefId,
    parentid: extracted.parentid || "",
    source: configuredSource,
    ...attr.payloadFields,
    metadata: {
      integrationType: provider,
      receivedVia: `${provider}_webhook`,
      providerLeadId: externalRefId || null,
      externalRefId: externalRefId || null,
      ...extracted.providerMetadata,
      ...attr.metadataFields,
    },
  }
}

/**
 * Returns a realistic sample webhook payload for testing and documentation.
 */
function buildRealisticSamplePayload(provider, suffix = Date.now(), integration = null) {
  switch (provider) {
    case "justdial":
      return {
        leadid: `JD-SAMPLE-${suffix}`,
        leadtype: "category",
        prefix: "Mr.",
        name: "Aarav Mehta",
        mobile: "+91 98201 44510",
        email: `aarav.mehta.${suffix}@justdial-demo.in`,
        company: "Mehta Precision Works",
        category: "Industrial Machinery",
        keyword: "CNC Milling Machine",
        city: "Pune",
        area: "Bhosari MIDC",
        brancharea: "Pimpri-Chinchwad",
        pincode: "411026",
        date: new Date().toISOString().slice(0, 10),
        time: "14:25:00",
        ...(integration?.settings?.parentId ? { parentid: integration.settings.parentId } : {}),
        dncmobile: "0",
        dncphone: "0",
        is_test: true,
      }
    case "99acres":
      return {
        query_id: `99A-SAMPLE-${suffix}`,
        name: "Priya Nair",
        mobile: "+91 98450 77821",
        email: `priya.nair.${suffix}@99acres-demo.in`,
        property_id: "PROP-BLR-8841",
        project_name: "Prestige Lakeside Residency",
        city: "Bengaluru",
        locality: "Whitefield",
        budget: "1.45 Cr",
        bhk: "3 BHK",
        property_type: "Apartment",
        response_type: "Direct Call/Enquiry",
        verified_phone: "1",
        verified_email: "1",
        date: new Date().toISOString().slice(0, 10),
        time: "16:10:00",
        is_test: true,
      }
    case "housing":
      return {
        lead_id: `HSG-SAMPLE-${suffix}`,
        lead_name: "Rohan Deshpande",
        mobile: "+91 98112 66340",
        email: `rohan.deshpande.${suffix}@housing-demo.in`,
        project_id: "HSG-PRJ-4410",
        project_name: "Lodha Belmondo",
        city: "Pune",
        locality: "Gahunje",
        bhk: "3 BHK",
        configuration: "3 BHK Luxury",
        property_type: "Apartment",
        min_price: "1.60 Cr",
        max_price: "1.95 Cr",
        source_medium: "Housing Prime",
        created_at: new Date().toISOString(),
        is_test: true,
      }
    case "yellowpages":
      return {
        lead_id: `YP-SAMPLE-${suffix}`,
        sender_name: "Neha Kulkarni",
        mobile: "+91 97654 33219",
        email: `neha.kulkarni.${suffix}@yellowpages-demo.in`,
        company: "Kulkarni Design Studio",
        category: "Interior Designers & Architects",
        service: "Commercial Office Turnkey Fitout",
        city: "Mumbai",
        locality: "Andheri East",
        pincode: "400069",
        requirement: "Need turnkey interior design quote for 4,500 sq ft corporate office.",
        date: new Date().toISOString().slice(0, 10),
        time: "12:05:00",
        is_test: true,
      }
    default:
      throw new Error(`Unsupported directory provider: ${provider}`)
  }
}

/**
 * Safely creates or updates an IntegrationEvent entry for directory webhooks.
 */
async function persistEventLedger({
  existingEvent = null,
  tenantId,
  integrationId,
  workspaceId = null,
  provider,
  idempotencyKey = null,
  headers = {},
  rawPayload = {},
  normalizedPayload = {},
  source,
  status,
  httpStatus,
  result = {},
  errorMessage = "",
}) {
  if (existingEvent) {
    existingEvent.status = status
    existingEvent.httpStatus = httpStatus
    existingEvent.normalizedPayload = normalizedPayload
    existingEvent.source = source
    existingEvent.workspaceId = workspaceId || null
    existingEvent.result = result
    existingEvent.errorMessage = errorMessage || ""
    await existingEvent.save()
    return existingEvent
  }

  const evt = new IntegrationEvent({
    tenantId,
    integrationId: integrationId || null,
    workspaceId: workspaceId || null,
    integrationType: provider,
    idempotencyKey: idempotencyKey || null,
    headers,
    rawPayload,
    normalizedPayload,
    source,
    status,
    httpStatus,
    result,
    errorMessage: errorMessage || "",
  })
  await evt.save()
  return evt
}

/**
 * Resolves verified tenant workspace, staff assignee, and team references.
 */
async function resolveDirectoryRouting(integration, tenantId) {
  let targetWorkspaceId = null
  if (integration?.workspaceId) {
    const ws = await Workspace.findOne({
      _id: integration.workspaceId,
      tenantId,
      status: { $ne: "archived" },
    })
      .select("_id")
      .lean()
    if (ws) targetWorkspaceId = ws._id
  }

  let assignedStaffId = "unassigned"
  let assignedTo = "Unassigned"
  if (integration?.assignedStaffId && integration.assignedStaffId !== "unassigned") {
    const staffUser = await User.findOne({
      _id: integration.assignedStaffId,
      tenantId,
      status: "active",
    })
      .select("_id name")
      .lean()
    if (staffUser) {
      assignedStaffId = staffUser._id.toString()
      assignedTo = staffUser.name
    }
  }

  let defaultTeamId = null
  if (integration?.settings?.defaultTeamId) {
    const teamDoc = await Team.findOne({
      _id: integration.settings.defaultTeamId,
      tenantId,
      isActive: { $ne: false },
    })
      .select("_id")
      .lean()
    if (teamDoc) defaultTeamId = teamDoc._id
  }

  const allowedStages = new Set(["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"])
  const defaultStatus = allowedStages.has(integration?.settings?.defaultStatus)
    ? integration.settings.defaultStatus
    : "New"

  return { targetWorkspaceId, assignedStaffId, assignedTo, defaultTeamId, defaultStatus }
}

/**
 * Core ingestion pipeline for Justdial, 99acres, Housing.com, and Yellow Pages.
 */
async function processDirectoryLead({
  provider,
  payload = {},
  integration,
  tenantId,
  headers = {},
  ip = "unknown",
  isSimulatedTest = false,
  createRealLead = false,
  isReplay = false,
  existingEvent = null,
}) {
  const cfg = getDirectoryProviderConfig(provider)
  if (!cfg) {
    return {
      success: false,
      status: "INVALID_PROVIDER",
      httpStatus: 400,
      error: `Unsupported directory provider: ${provider}`,
    }
  }
  if (!tenantId) {
    return {
      success: false,
      status: "MISSING_TENANT",
      httpStatus: 400,
      error: "Missing required tenant context",
    }
  }

  return await runWithTenantContext({ tenantId, isSuperAdmin: false }, async () => {
    const account = await Account.findOne({ accountId: tenantId }).lean()
    if (account && account.status === "suspended") {
      return {
        success: false,
        status: "FORBIDDEN",
        httpStatus: 403,
        error: `${cfg.displayName} integration is currently disabled: Account is suspended.`,
      }
    }

    const normalized = normalizeDirectoryPayload(provider, payload, integration || {})
    const canonicalSource = await normalizeSource(tenantId, normalized.source || cfg.defaultSource)
    const { targetWorkspaceId, assignedStaffId, assignedTo, defaultTeamId, defaultStatus } =
      await resolveDirectoryRouting(integration, tenantId)

    const isTestPayload =
      isSimulatedTest ||
      payload?.isTest === true ||
      payload?.is_test === true ||
      payload?.isTest === "true" ||
      payload?.is_test === "true"

    const scopedIdempotencyKey = normalized.externalRefId
      ? `${provider}:${normalized.externalRefId}`
      : null

    // Reject webhooks when integration is disabled (unless simulated diagnostic check from UI)
    if (integration && integration.status !== "active" && !isSimulatedTest) {
      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastErrorAt = new Date()
      integration.stats.lastErrorMessage = `${cfg.displayName} integration is disabled`
      await integration.save()

      const evt = await persistEventLedger({
        existingEvent,
        tenantId,
        integrationId: integration._id,
        workspaceId: targetWorkspaceId,
        provider,
        idempotencyKey: scopedIdempotencyKey,
        headers,
        rawPayload: payload,
        normalizedPayload: normalized,
        source: canonicalSource,
        status: "failed",
        httpStatus: 403,
        errorMessage: `${cfg.displayName} integration is disabled for this account`,
        result: { action: "rejected_disabled", message: `${cfg.displayName} integration is disabled` },
      })

      return {
        success: false,
        status: "FORBIDDEN",
        httpStatus: 403,
        eventId: evt._id.toString(),
        error: `Forbidden: ${cfg.displayName} integration is currently disabled for this account.`,
      }
    }

    // Justdial configured parentId validation
    const configuredParentId =
      provider === "justdial" && typeof integration?.settings?.parentId === "string"
        ? integration.settings.parentId.trim()
        : ""

    if (configuredParentId && !isSimulatedTest) {
      const incomingParentId = String(normalized.parentid || "").trim()
      if (!incomingParentId || incomingParentId.toLowerCase() !== configuredParentId.toLowerCase()) {
        if (integration) {
          integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
          integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
          integration.stats.lastReceivedAt = new Date()
          integration.stats.lastErrorAt = new Date()
          integration.stats.lastErrorMessage = "Justdial parentid mismatch"
          await integration.save()
        }

        const evt = await persistEventLedger({
          existingEvent,
          tenantId,
          integrationId: integration?._id,
          workspaceId: targetWorkspaceId,
          provider,
          idempotencyKey: scopedIdempotencyKey,
          headers,
          rawPayload: payload,
          normalizedPayload: normalized,
          source: canonicalSource,
          status: "failed",
          httpStatus: 401,
          errorMessage: `Justdial parentid mismatch (expected '${configuredParentId}', received '${incomingParentId || "missing"}')`,
          result: {
            action: "rejected_parentid_mismatch",
            message: "Incoming parentid does not match configured Justdial Parent ID",
          },
        })

        return {
          success: false,
          status: "UNAUTHORIZED",
          httpStatus: 401,
          eventId: evt._id.toString(),
          error: "Unauthorized: Justdial parentid does not match configured Parent ID.",
        }
      }
    }

    // Validate contact information (require phone or email)
    if (!normalized.email && !normalized.phone) {
      if (integration) {
        integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
        integration.stats.totalErrors = (integration.stats.totalErrors || 0) + 1
        integration.stats.lastReceivedAt = new Date()
        integration.stats.lastErrorAt = new Date()
        integration.stats.lastErrorMessage = "Missing contact phone or email"
        await integration.save()
      }

      const evt = await persistEventLedger({
        existingEvent,
        tenantId,
        integrationId: integration?._id,
        workspaceId: targetWorkspaceId,
        provider,
        idempotencyKey: scopedIdempotencyKey,
        headers,
        rawPayload: payload,
        normalizedPayload: normalized,
        source: canonicalSource,
        status: "failed",
        httpStatus: 400,
        errorMessage: "Lead submission must include at least a phone number or email address",
        result: { action: "validation_failed", message: "Missing phone and email" },
      })

      return {
        success: false,
        status: "INVALID_PAYLOAD",
        httpStatus: 400,
        eventId: evt._id.toString(),
        error: `${cfg.displayName} lead must include at least a phone number or email address`,
      }
    }

    if (normalized.email) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
      if (!emailRegex.test(normalized.email) || normalized.email.length > 255) {
        const evt = await persistEventLedger({
          existingEvent,
          tenantId,
          integrationId: integration?._id,
          workspaceId: targetWorkspaceId,
          provider,
          idempotencyKey: scopedIdempotencyKey,
          headers,
          rawPayload: payload,
          normalizedPayload: normalized,
          source: canonicalSource,
          status: "failed",
          httpStatus: 400,
          errorMessage: "Invalid email address format",
          result: { action: "validation_failed", message: "Invalid email format" },
        })
        return {
          success: false,
          status: "INVALID_PAYLOAD",
          httpStatus: 400,
          eventId: evt._id.toString(),
          error: "Invalid email format",
        }
      }
    }

    if (normalized.phone) {
      const digits = normalized.phone.replace(/\D/g, "")
      if (digits.length < 5 || digits.length > 20) {
        const evt = await persistEventLedger({
          existingEvent,
          tenantId,
          integrationId: integration?._id,
          workspaceId: targetWorkspaceId,
          provider,
          idempotencyKey: scopedIdempotencyKey,
          headers,
          rawPayload: payload,
          normalizedPayload: normalized,
          source: canonicalSource,
          status: "failed",
          httpStatus: 400,
          errorMessage: "Invalid phone number format",
          result: { action: "validation_failed", message: "Invalid phone format" },
        })
        return {
          success: false,
          status: "INVALID_PAYLOAD",
          httpStatus: 400,
          eventId: evt._id.toString(),
          error: "Invalid phone number format",
        }
      }
    }

    // Handle diagnostic / test lead simulation without creating CRM lead unless createRealLead=true
    if (isTestPayload && !createRealLead) {
      const testEventKey = scopedIdempotencyKey || `${provider}:test_${Date.now()}`
      const evt = await persistEventLedger({
        existingEvent,
        tenantId,
        integrationId: integration?._id,
        workspaceId: targetWorkspaceId,
        provider,
        idempotencyKey: testEventKey,
        headers,
        rawPayload: payload,
        normalizedPayload: normalized,
        source: canonicalSource,
        status: "test",
        httpStatus: 200,
        result: {
          action: "test_verified",
          message: `${cfg.displayName} test lead verified successfully`,
        },
      })

      if (integration) {
        integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
        integration.stats.lastReceivedAt = new Date()
        integration.stats.lastSuccessAt = new Date()
        await integration.save()
      }

      return {
        success: true,
        status: "RECEIVED",
        httpStatus: 200,
        isTest: true,
        duplicate: false,
        leadId: null,
        action: "test_verified",
        eventId: evt._id.toString(),
        message: `${cfg.displayName} test lead verified and logged in Event Ledger.`,
        leadPreview: {
          name: normalized.name,
          email: normalized.email,
          phone: normalized.phoneNormalized || normalized.phone,
          company: normalized.company,
          city: normalized.city,
          source: canonicalSource,
          status: defaultStatus,
          assignedTo,
          workspaceId: targetWorkspaceId ? targetWorkspaceId.toString() : null,
        },
      }
    }

    // Deduplication enforcement (returns HTTP 200 RECEIVED + duplicate: true so portals mark delivery successful)
    const autoDeduplication = integration?.settings?.autoDeduplication !== false
    const configuredDuplicateHandling = integration?.settings?.duplicateHandling || "reject"
    const effectiveDuplicateHandling = autoDeduplication
      ? configuredDuplicateHandling === "allow"
        ? "reject"
        : configuredDuplicateHandling
      : "allow"

    if (autoDeduplication && !isReplay) {
      // A. External reference ID deduplication
      if (normalized.externalRefId) {
        const refMatchQuery = {
          tenantId,
          deletedAt: null,
          ...(targetWorkspaceId
            ? { workspaceId: targetWorkspaceId }
            : { $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }] }),
          $or: [
            { "metadata.idempotencyKey": scopedIdempotencyKey },
            { "metadata.providerLeadId": normalized.externalRefId, "metadata.integrationType": provider },
          ],
        }
        const existingByRef = await Lead.findOne(refMatchQuery).select("_id").lean()
        if (existingByRef) {
          const evt = await persistEventLedger({
            existingEvent,
            tenantId,
            integrationId: integration?._id,
            workspaceId: targetWorkspaceId,
            provider,
            idempotencyKey: scopedIdempotencyKey,
            headers,
            rawPayload: payload,
            normalizedPayload: normalized,
            source: canonicalSource,
            status: "duplicate",
            httpStatus: 200,
            result: {
              leadId: existingByRef._id,
              action: "duplicate_suppressed",
              message: `Duplicate suppressed: matching ${cfg.displayName} external lead ID (${normalized.externalRefId})`,
            },
          })

          if (integration) {
            integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
            integration.stats.totalDuplicates = (integration.stats.totalDuplicates || 0) + 1
            integration.stats.lastReceivedAt = new Date()
            await integration.save()
          }

          return {
            success: true,
            status: "RECEIVED",
            httpStatus: 200,
            duplicate: true,
            action: "duplicate_suppressed",
            matchedBy: "external_ref",
            leadId: existingByRef._id.toString(),
            eventId: evt._id.toString(),
            message: `Duplicate ${cfg.displayName} lead suppressed (matching external reference)`,
          }
        }
      }

      // B. Phone / Email + Time Window deduplication
      const dedupWindowHours = Math.max(1, Number(integration?.settings?.dedupWindowHours) || 24)
      const windowStart = new Date(Date.now() - dedupWindowHours * 60 * 60 * 1000)
      const contactOr = []
      if (normalized.phoneNormalized) {
        contactOr.push({ phoneNormalized: normalized.phoneNormalized })
      } else if (normalized.phone) {
        contactOr.push({ phone: normalized.phone })
      }
      if (normalized.email) {
        contactOr.push({ email: normalized.email })
      }

      if (contactOr.length > 0 && effectiveDuplicateHandling === "reject") {
        const windowMatch = await Lead.findOne({
          tenantId,
          deletedAt: null,
          ...(targetWorkspaceId
            ? { workspaceId: targetWorkspaceId }
            : { $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }] }),
          createdAt: { $gte: windowStart },
          $or: contactOr,
        })
          .select("_id")
          .lean()

        if (windowMatch) {
          const evt = await persistEventLedger({
            existingEvent,
            tenantId,
            integrationId: integration?._id,
            workspaceId: targetWorkspaceId,
            provider,
            idempotencyKey: scopedIdempotencyKey,
            headers,
            rawPayload: payload,
            normalizedPayload: normalized,
            source: canonicalSource,
            status: "duplicate",
            httpStatus: 200,
            errorMessage: `Duplicate lead suppressed within ${dedupWindowHours}h contact window`,
            result: {
              leadId: windowMatch._id,
              action: "duplicate_suppressed",
              message: `Duplicate suppressed: matching phone/email within ${dedupWindowHours}h window`,
            },
          })

          if (integration) {
            integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
            integration.stats.totalDuplicates = (integration.stats.totalDuplicates || 0) + 1
            integration.stats.lastReceivedAt = new Date()
            await integration.save()
          }

          return {
            success: true,
            status: "RECEIVED",
            httpStatus: 200,
            duplicate: true,
            action: "duplicate_suppressed",
            matchedBy: "contact_window",
            leadId: windowMatch._id.toString(),
            eventId: evt._id.toString(),
            message: `Duplicate lead suppressed: Matching contact already captured within the last ${dedupWindowHours} hours.`,
          }
        }
      }
    }

    // Create initial Event Ledger entry before invoking leadService
    const event = await persistEventLedger({
      existingEvent,
      tenantId,
      integrationId: integration?._id,
      workspaceId: targetWorkspaceId,
      provider,
      idempotencyKey: scopedIdempotencyKey,
      headers,
      rawPayload: payload,
      normalizedPayload: normalized,
      source: canonicalSource,
      status: "received",
      httpStatus: 200,
    })

    const leadMetadata = {
      ...normalized.metadata,
      idempotencyKey: scopedIdempotencyKey || null,
      submittedAt: new Date(),
      ipAddress: ip,
      integrationId: integration?._id || null,
      workspaceId: targetWorkspaceId || undefined,
    }

    const serviceResult = await leadService.createOrMergeLead({
      tenantId,
      source: canonicalSource,
      payload: {
        workspaceId: targetWorkspaceId || undefined,
        name: normalized.name,
        email: normalized.email,
        phone: normalized.phone,
        company: normalized.company || undefined,
        city: normalized.city || undefined,
        status: defaultStatus,
        assignedTo,
        assignedStaffId,
        ownerId: assignedStaffId !== "unassigned" ? assignedStaffId : null,
        teamId: defaultTeamId || undefined,
        tags: [provider],
        message: normalized.message,
        landingPage: `${cfg.displayName} Lead Feed`,
        referrer: headers?.referer || headers?.origin || cfg.displayName,
        utm_source: normalized.utm_source,
        utm_medium: normalized.utm_medium,
        utm_campaign: normalized.utm_campaign,
        utm_content: normalized.utm_content,
        utm_term: normalized.utm_term,
        utm_id: normalized.utm_id,
        sourceId: normalized.externalRefId || "",
        metadata: leadMetadata,
        isTest: false,
      },
      options: {
        duplicateHandling: effectiveDuplicateHandling,
        isReplay: Boolean(isReplay),
      },
      actor: {
        role: "system",
        name: `${cfg.displayName} Webhook`,
      },
    })

    if (serviceResult.action === "duplicate_rejected") {
      await persistEventLedger({
        existingEvent: event,
        tenantId,
        integrationId: integration?._id,
        workspaceId: targetWorkspaceId,
        provider,
        idempotencyKey: scopedIdempotencyKey,
        headers,
        rawPayload: payload,
        normalizedPayload: normalized,
        source: canonicalSource,
        status: "duplicate",
        httpStatus: 200,
        errorMessage: "Duplicate lead suppressed by tenant deduplication policy",
        result: {
          leadId: serviceResult.lead?._id || null,
          action: "duplicate_suppressed",
          message: "Duplicate lead suppressed (matching phone or email)",
        },
      })

      if (integration) {
        integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
        integration.stats.totalDuplicates = (integration.stats.totalDuplicates || 0) + 1
        integration.stats.lastReceivedAt = new Date()
        await integration.save()
      }

      return {
        success: true,
        status: "RECEIVED",
        httpStatus: 200,
        duplicate: true,
        action: "duplicate_suppressed",
        matchedBy: "tenant_contact",
        leadId: serviceResult.lead?._id ? serviceResult.lead._id.toString() : null,
        eventId: event._id.toString(),
        message: "Duplicate lead suppressed (matching contact in tenant).",
      }
    }

    const isMerged = serviceResult.action === "merged"
    const finalStatus = isMerged ? "duplicate" : "success"

    await persistEventLedger({
      existingEvent: event,
      tenantId,
      integrationId: integration?._id,
      workspaceId: targetWorkspaceId,
      provider,
      idempotencyKey: scopedIdempotencyKey,
      headers,
      rawPayload: payload,
      normalizedPayload: normalized,
      source: canonicalSource,
      status: finalStatus,
      httpStatus: 200,
      result: {
        leadId: serviceResult.lead?._id || null,
        action: serviceResult.action,
        message: isMerged
          ? `Duplicate contact merged into existing lead via ${cfg.displayName}`
          : `${cfg.displayName} lead captured successfully`,
      },
    })

    if (integration) {
      integration.stats.totalReceived = (integration.stats.totalReceived || 0) + 1
      if (isMerged) {
        integration.stats.totalDuplicates = (integration.stats.totalDuplicates || 0) + 1
      } else {
        integration.stats.totalSuccess = (integration.stats.totalSuccess || 0) + 1
      }
      integration.stats.lastReceivedAt = new Date()
      integration.stats.lastSuccessAt = new Date()
      await integration.save()
    }

    return {
      success: true,
      status: "RECEIVED",
      httpStatus: 200,
      action: serviceResult.action,
      duplicate: isMerged,
      leadId: serviceResult.lead?._id ? serviceResult.lead._id.toString() : null,
      eventId: event._id.toString(),
      source: canonicalSource,
      workspaceId: serviceResult.lead?.workspaceId ? serviceResult.lead.workspaceId.toString() : null,
      assignedTo: serviceResult.lead?.assignedTo || assignedTo,
      message: isMerged
        ? `Existing lead updated with new ${cfg.displayName} inquiry`
        : `${cfg.displayName} lead ingested successfully`,
    }
  })
}

module.exports = {
  DIRECTORY_PROVIDER_CONFIGS,
  DIRECTORY_PROVIDER_KEYS,
  isDirectoryProvider,
  getDirectoryProviderConfig,
  generateDirectorySecret,
  verifySecretConstantTime,
  verifyWebhookRequestSecret,
  normalizeDirectoryPayload,
  buildRealisticSamplePayload,
  processDirectoryLead,
}
