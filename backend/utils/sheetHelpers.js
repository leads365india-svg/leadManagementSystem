const crypto = require("crypto")
const { normalizePhoneE164 } = require("./phoneNormalizer")

/**
 * Extract Google Spreadsheet ID from either a full Google Sheets URL or a raw ID.
 */
function extractSpreadsheetId(input) {
  if (!input || typeof input !== "string") return null
  const trimmed = input.trim()
  if (!trimmed) return null

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1]
  }

  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) {
    return trimmed
  }

  return null
}

/**
 * Escape a tab name for safe Google Sheets A1 range notation (e.g. `'My ''Tab'''`).
 */
function escapeSheetTab(tabName) {
  const safe = String(tabName || "Sheet1").replace(/'/g, "''")
  return `'${safe}'`
}

/**
 * Normalize a column header string to lowercase snake_case for resilient matching & hashing.
 */
function normalizeHeader(header) {
  return String(header || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

/**
 * Compute deterministic SHA-256 hash over normalized headers for drift detection.
 */
function hashHeaders(headers = []) {
  const normalized = Array.isArray(headers) ? headers.map((h) => normalizeHeader(h)) : []
  return crypto.createHash("sha256").update(JSON.stringify(normalized)).digest("hex")
}

/**
 * Clean phone numbers exported by Meta Instant Forms (strips `p:` prefix) into E.164.
 */
function cleanPhone(raw) {
  if (raw === undefined || raw === null) return ""
  const stripped = String(raw).trim().replace(/^p:\s*/i, "").trim()
  if (!stripped) return ""
  const normalized = normalizePhoneE164(stripped)
  if (normalized) return normalized
  const digits = stripped.replace(/\D/g, "")
  if (digits.length < 5) return ""
  return stripped.startsWith("+") ? `+${digits}` : digits
}

/**
 * Build canonical deduplication `externalLeadId`:
 * - `l:12345` -> `meta:12345` (aligns with Meta Lead Ads webhook dedup)
 * - Other explicit ID -> `gsheet:<id>`
 * - Missing ID -> deterministic 24-char fingerprint `gsheet_fp:<hex>`
 */
function buildExternalLeadId({ rawId, name = "", phone = "", email = "", rowNumber = 0, spreadsheetId = "" } = {}) {
  const cleanId = rawId !== undefined && rawId !== null ? String(rawId).trim() : ""
  if (cleanId) {
    const metaMatch = cleanId.match(/^l:\s*(\d+)$/i)
    if (metaMatch && metaMatch[1]) {
      return `meta:${metaMatch[1]}`
    }
    return `gsheet:${cleanId}`
  }

  const fingerprintSource = [
    String(spreadsheetId || "").trim(),
    String(rowNumber || 0),
    String(name || "").trim().toLowerCase(),
    cleanPhone(phone) || String(phone || "").trim(),
    String(email || "").trim().toLowerCase(),
  ].join("|")

  const digest = crypto.createHash("sha256").update(fingerprintSource).digest("hex").slice(0, 24)
  return `gsheet_fp:${digest}`
}

const SUGGESTION_RULES = {
  externalIdHeader: ["id", "lead_id", "meta_lead_id", "external_id", "leadgen_id"],
  name: ["full_name", "fullname", "name", "lead_name", "contact_name", "customer_name", "client_name", "first_name"],
  phone: ["phone_number", "phone", "mobile", "mobile_number", "contact_number", "whatsapp_number", "whatsapp", "tel"],
  email: ["email", "email_address", "e_mail", "work_email", "mail"],
  city: ["city", "town", "location", "area", "city_name"],
  campaign: ["campaign_name", "campaign", "utm_campaign"],
  adset: ["adset_name", "ad_set_name", "adset", "ad_set", "ad_group_name"],
  adName: ["ad_name", "ad", "creative_name"],
  formName: ["form_name", "form", "lead_form_name"],
  createdAtSource: ["created_time", "created_at", "submitted_at", "timestamp", "date"],
  notes: ["notes", "note", "comments", "comment", "message", "remarks", "description", "query", "requirement"],
}

/**
 * Auto-suggest column mappings (returning exact original header names) from inspected headers.
 */
function suggestMapping(headers = []) {
  const normalizedList = Array.isArray(headers)
    ? headers.map((raw) => ({ raw: String(raw || ""), norm: normalizeHeader(raw) })).filter((h) => h.norm)
    : []

  const result = {}
  const usedRawHeaders = new Set()

  for (const [targetField, aliases] of Object.entries(SUGGESTION_RULES)) {
    let matched = null
    for (const alias of aliases) {
      const hit = normalizedList.find((h) => !usedRawHeaders.has(h.raw) && h.norm === alias)
      if (hit) {
        matched = hit.raw
        break
      }
    }
    result[targetField] = matched || ""
    if (matched) usedRawHeaders.add(matched)
  }

  return result
}

/**
 * Timing-safe string comparison for internal cron secrets.
 */
function safeEqualSecret(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false
  if (!provided || !expected) return false
  const digestA = crypto.createHash("sha256").update(provided).digest()
  const digestB = crypto.createHash("sha256").update(expected).digest()
  return crypto.timingSafeEqual(digestA, digestB)
}

module.exports = {
  extractSpreadsheetId,
  escapeSheetTab,
  normalizeHeader,
  hashHeaders,
  cleanPhone,
  buildExternalLeadId,
  suggestMapping,
  safeEqualSecret,
}
