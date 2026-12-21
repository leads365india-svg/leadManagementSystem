const crypto = require("crypto")
const mongoose = require("mongoose")
const xlsx = require("xlsx")
const Lead = require("../models/Lead")
const Workspace = require("../models/Workspace")
const { CustomField, ALLOWED_FIELD_TYPES } = require("../models/CustomField")
const leadService = require("./leadService")
const audit = require("./auditService")
const { normalizePhoneE164, isValidE164 } = require("../utils/phoneNormalizer")
const { getEffectiveTenant, runWithTenantContext } = require("../middleware/tenantContext")

const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024 // 10 MB
const MAX_IMPORT_ROWS = 5000
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/
const PHONE_SYNTAX_REGEX = /^[+\d\s().-]{5,30}$/

const STATUS_ALIASES = {
  new: "New",
  "new lead": "New",
  "new leads": "New",
  "new-leads": "New",
  engaged: "Engaged",
  active: "Engaged",
  "active lead": "Engaged",
  "active leads": "Engaged",
  "active-leads": "Engaged",
  contacted: "Engaged",
  "proposal sent": "Proposal Sent",
  "proposal-sent": "Proposal Sent",
  proposal: "Proposal Sent",
  "closed-won": "Closed-Won",
  "closed won": "Closed-Won",
  won: "Closed-Won",
  "order placed": "Closed-Won",
  "order-placed": "Closed-Won",
  "closed-lost": "Closed-Lost",
  "closed lost": "Closed-Lost",
  lost: "Closed-Lost",
  "lost lead": "Closed-Lost",
  "lost leads": "Closed-Lost",
  "lost-leads": "Closed-Lost",
}

const SUPPORTED_LEAD_FIELDS = [
  {
    key: "name",
    label: "Lead Name",
    required: true,
    description: "Full name of prospect (2-100 characters)",
  },
  {
    key: "email",
    label: "Email",
    required: false,
    contactIdentity: true,
    description: "Prospect email address (Email or Phone required)",
  },
  {
    key: "phone",
    label: "Phone",
    required: false,
    contactIdentity: true,
    description: "Mobile or landline phone number (Email or Phone required)",
  },
  {
    key: "company",
    label: "Company Name",
    required: false,
    description: "Organization or business name",
  },
  {
    key: "source",
    label: "Lead Source",
    required: false,
    description: "Acquisition channel (defaults to Bulk Import)",
  },
  {
    key: "status",
    label: "Pipeline Status",
    required: false,
    description: "New, Engaged, Proposal Sent, Closed-Won, or Closed-Lost",
  },
  {
    key: "city",
    label: "City",
    required: false,
    description: "City or location",
  },
  {
    key: "alternatePhone",
    label: "Alternate Phone",
    required: false,
    description: "Secondary contact phone number",
  },
  {
    key: "expectedDealAmount",
    label: "Expected Deal Amount",
    required: false,
    description: "Estimated pipeline value (non-negative number)",
  },
  {
    key: "closedWonAmount",
    label: "Closed Won Amount",
    required: false,
    description: "Required when status is Closed-Won",
  },
  {
    key: "tags",
    label: "Tags",
    required: false,
    description: "Comma-separated tags",
  },
  {
    key: "message",
    label: "Notes / Inquiry",
    required: false,
    description: "Prospect requirements or notes (up to 2000 characters)",
  },
]

const HEADER_ALIAS_MAP = {
  name: [
    "name",
    "full name",
    "fullname",
    "lead name",
    "contact name",
    "customer name",
    "client name",
    "prospect",
    "prospect name",
    "first and last name",
  ],
  email: [
    "email",
    "email address",
    "e-mail",
    "e mail",
    "mail",
    "work email",
    "contact email",
    "primary email",
    "email id",
    "e mail id",
  ],
  phone: [
    "phone",
    "phone number",
    "phone no",
    "mobile",
    "mobile number",
    "mobile no",
    "contact",
    "contact number",
    "contact no",
    "cell",
    "telephone",
    "tel",
    "whatsapp",
    "whatsapp number",
    "whatsapp no",
    "ph",
    "ph no",
  ],
  company: [
    "company",
    "company name",
    "organization",
    "organisation",
    "org",
    "business",
    "business name",
    "firm",
    "hospital",
    "clinic",
    "account name",
  ],
  source: [
    "source",
    "lead source",
    "channel",
    "origin",
    "campaign source",
    "acquisition channel",
  ],
  status: [
    "status",
    "lead status",
    "stage",
    "pipeline status",
    "pipeline stage",
  ],
  city: [
    "city",
    "location",
    "town",
    "city name",
    "your city",
    "city town",
  ],
  alternatePhone: [
    "alternate phone",
    "alt phone",
    "secondary phone",
    "phone 2",
    "mobile 2",
    "alternate mobile",
  ],
  expectedDealAmount: [
    "expected deal amount",
    "deal amount",
    "deal value",
    "expected amount",
    "estimated value",
    "amount",
  ],
  closedWonAmount: [
    "closed won amount",
    "closed amount",
    "won amount",
    "closing amount",
  ],
  tags: [
    "tags",
    "tag",
    "labels",
  ],
  message: [
    "message",
    "notes",
    "note",
    "comment",
    "comments",
    "description",
    "requirements",
    "requirement",
    "inquiry",
    "enquiry",
    "remarks",
  ],
}

function stripBom(str) {
  if (typeof str !== "string") return ""
  return str.charCodeAt(0) === 0xfeff ? str.slice(1) : str
}

const MONTH_NAME_MAP = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

function getDaysInCalendarMonth(year, month) {
  if (month === 2) {
    const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    return isLeap ? 29 : 28
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30
  return 31
}

function validateCalendarParts(year, month, day, hour = 0, minute = 0, second = 0, tzOffset = null) {
  if (!Number.isInteger(year) || year < 1900 || year > 2199) return false
  if (!Number.isInteger(month) || month < 1 || month > 12) return false
  if (!Number.isInteger(day) || day < 1 || day > getDaysInCalendarMonth(year, month)) return false
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return false
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return false
  if (!Number.isInteger(second) || second < 0 || second > 59) return false
  if (tzOffset && !/^z$/i.test(tzOffset)) {
    const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tzOffset)
    if (!m) return false
    const tzH = Number(m[2])
    const tzM = Number(m[3])
    if (tzH > 14 || tzM > 59 || (tzH === 14 && tzM > 0)) return false
  }
  return true
}

/**
 * Safely validates date / ISO 8601 datetime strings (including explicit offsets like +05:30)
 * WITHOUT performing silent calendar rollovers or converting the value into another timezone.
 * Returns the exact original trimmed string on success.
 */
function parseAndValidateImportDate(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return { valid: false, error: "Date value is empty" }
  }
  const str = String(rawValue).trim()
  if (!str) {
    return { valid: false, error: "Date value is empty" }
  }

  // 1. Strict ISO 8601 date or timestamp with optional timezone offset (e.g. 2026-12-21T10:00:28+05:30)
  const isoMatch =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(
      str,
    )
  if (isoMatch) {
    const year = Number(isoMatch[1])
    const month = Number(isoMatch[2])
    const day = Number(isoMatch[3])
    const hour = isoMatch[4] !== undefined ? Number(isoMatch[4]) : 0
    const minute = isoMatch[5] !== undefined ? Number(isoMatch[5]) : 0
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0
    const tz = isoMatch[8] || null
    if (!validateCalendarParts(year, month, day, hour, minute, second, tz)) {
      return { valid: false, error: `Invalid calendar date or timestamp '${str}'` }
    }
    return { valid: true, value: str }
  }

  // 2. Numeric DD/MM/YYYY, DD-MM-YYYY, or MM/DD/YYYY with optional time
  const slashMatch =
    /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*(Z|[+-]\d{2}:?\d{2}))?)?$/i.exec(
      str,
    )
  if (slashMatch) {
    const p1 = Number(slashMatch[1])
    const p2 = Number(slashMatch[3])
    const year = Number(slashMatch[4])
    const ampm = slashMatch[8] ? slashMatch[8].toUpperCase() : ""
    let hour = slashMatch[5] !== undefined ? Number(slashMatch[5]) : 0
    const minute = slashMatch[6] !== undefined ? Number(slashMatch[6]) : 0
    const second = slashMatch[7] !== undefined ? Number(slashMatch[7]) : 0
    const tz = slashMatch[9] || null

    if (ampm) {
      if (hour < 1 || hour > 12) return { valid: false, error: `Invalid 12-hour clock value '${str}'` }
      if (ampm === "PM" && hour < 12) hour += 12
      if (ampm === "AM" && hour === 12) hour = 0
    }

    let day = null
    let month = null
    if (p1 > 12 && p2 >= 1 && p2 <= 12) {
      day = p1
      month = p2
    } else if (p2 > 12 && p1 >= 1 && p1 <= 12) {
      month = p1
      day = p2
    } else if (p1 >= 1 && p1 <= 12 && p2 >= 1 && p2 <= 12) {
      day = p1
      month = p2
    } else {
      return { valid: false, error: `Invalid calendar date '${str}'` }
    }

    if (!validateCalendarParts(year, month, day, hour, minute, second, tz)) {
      return { valid: false, error: `Invalid calendar date '${str}'` }
    }
    return { valid: true, value: str }
  }

  // 3. Explicit named-month date ("21 Dec 2026", "Dec 21, 2026", optionally with HH:mm[:ss] + offset)
  const dmyTextMatch =
    /^(\d{1,2})[ -]([A-Za-z]{3,9})[ -,]+\s*(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*(Z|[+-]\d{2}:?\d{2}))?)?$/i.exec(
      str,
    )
  const mdyTextMatch =
    /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*(Z|[+-]\d{2}:?\d{2}))?)?$/i.exec(
      str,
    )
  const textMatch = dmyTextMatch || mdyTextMatch
  if (textMatch) {
    const day = Number(dmyTextMatch ? textMatch[1] : textMatch[2])
    const monthToken = String(dmyTextMatch ? textMatch[2] : textMatch[1]).toLowerCase()
    const month = MONTH_NAME_MAP[monthToken]
    const year = Number(textMatch[3])
    const ampm = textMatch[7] ? textMatch[7].toUpperCase() : ""
    let hour = textMatch[4] !== undefined ? Number(textMatch[4]) : 0
    const minute = textMatch[5] !== undefined ? Number(textMatch[5]) : 0
    const second = textMatch[6] !== undefined ? Number(textMatch[6]) : 0
    const tz = textMatch[8] || null

    if (!month) return { valid: false, error: `Unrecognized month '${monthToken}'` }
    if (ampm) {
      if (hour < 1 || hour > 12) return { valid: false, error: `Invalid 12-hour clock value '${str}'` }
      if (ampm === "PM" && hour < 12) hour += 12
      if (ampm === "AM" && hour === 12) hour = 0
    }
    if (!validateCalendarParts(year, month, day, hour, minute, second, tz)) {
      return { valid: false, error: `Invalid calendar date '${str}'` }
    }
    return { valid: true, value: str }
  }

  return { valid: false, error: `Invalid date or ISO 8601 timestamp '${str}'` }
}

function normalizeMetaPhoneInput(rawPhone) {
  const str = rawPhone !== undefined && rawPhone !== null ? String(rawPhone).trim() : ""
  if (!str) return ""
  // Meta Ads exported CSVs frequently prefix phone numbers with "p:" to avoid scientific notation
  return str.replace(/^p:(?=[+\d(])/i, "").trim()
}

function hasExcessiveBinaryControlChars(text) {
  if (!text) return false
  if (text.includes("\u0000")) return true
  let ctrlCount = 0
  let replacementCount = 0
  const sampleLen = Math.min(text.length, 20000)
  for (let i = 0; i < sampleLen; i++) {
    const code = text.charCodeAt(i)
    if (code === 0xfffd) {
      replacementCount++
    } else if ((code >= 0x01 && code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f)) {
      ctrlCount++
    }
  }
  if (ctrlCount > 0 && (ctrlCount >= 8 || ctrlCount / sampleLen > 0.02)) {
    return true
  }
  if (replacementCount > 0 && replacementCount / sampleLen > 0.15) {
    return true
  }
  return false
}

function looksLikeBinaryMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 2) return false
  // %PDF-
  if (buffer.length >= 4 && buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    return "PDF"
  }
  // PNG
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "PNG"
  }
  // JPEG
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "JPEG"
  }
  // GIF
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return "GIF"
  }
  // ZIP / OOXML (.xlsx/.docx/.zip)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06)
  ) {
    return "ZIP"
  }
  // GZIP
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) {
    return "GZIP"
  }
  // RAR
  if (buffer.length >= 4 && buffer[0] === 0x52 && buffer[1] === 0x61 && buffer[2] === 0x72 && buffer[3] === 0x21) {
    return "RAR"
  }
  // 7z
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x37 &&
    buffer[1] === 0x7a &&
    buffer[2] === 0xbc &&
    buffer[3] === 0xaf &&
    buffer[4] === 0x27 &&
    buffer[5] === 0x1c
  ) {
    return "7Z"
  }
  // OLE2 binary (.xls / .doc)
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  ) {
    return "OLE2"
  }
  // ELF
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return "ELF"
  }
  return false
}

function decodeUtf16BeBuffer(slice) {
  const swapped = Buffer.allocUnsafe(slice.length)
  for (let i = 0; i < slice.length; i += 2) {
    swapped[i] = slice[i + 1]
    swapped[i + 1] = slice[i]
  }
  return swapped.toString("utf16le")
}

/**
 * Safely detects UTF-8, UTF-8 BOM, UTF-16LE (BOM or Excel export), and UTF-16BE CSV encodings
 * while rejecting binary files (PDF, PNG, ZIP, arbitrary null-byte or binary payloads).
 */
function decodeCsvBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createImportError("Uploaded CSV file is empty.", 400, "EMPTY_FILE")
  }

  const binaryKind = looksLikeBinaryMagicBytes(buffer)
  if (binaryKind) {
    throw createImportError(
      `Uploaded file appears to be binary (${binaryKind}) content rather than a valid CSV file.`,
      400,
      "MALFORMED_CSV",
    )
  }

  // Reject UTF-32 BOMs explicitly before checking UTF-16LE BOM (FF FE 00 00)
  if (
    buffer.length >= 4 &&
    ((buffer[0] === 0xff && buffer[1] === 0xfe && buffer[2] === 0x00 && buffer[3] === 0x00) ||
      (buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0xfe && buffer[3] === 0xff))
  ) {
    throw createImportError(
      "Unsupported UTF-32 CSV encoding. Please save the CSV as UTF-8 or UTF-16.",
      400,
      "MALFORMED_CSV",
    )
  }

  // 1. UTF-8 BOM (EF BB BF)
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    const slice = buffer.subarray(3)
    if (slice.includes(0x00)) {
      throw createImportError("CSV file contains invalid binary null bytes.", 400, "MALFORMED_CSV")
    }
    const text = stripBom(slice.toString("utf8"))
    if (hasExcessiveBinaryControlChars(text)) {
      throw createImportError("CSV file contains invalid binary characters.", 400, "MALFORMED_CSV")
    }
    return { text, encoding: "utf-8-bom" }
  }

  // 2. UTF-16LE BOM (FF FE)
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    const slice = buffer.subarray(2)
    if (slice.length < 2 || slice.length % 2 !== 0) {
      throw createImportError("CSV file contains malformed UTF-16LE encoding.", 400, "MALFORMED_CSV")
    }
    const text = stripBom(slice.toString("utf16le"))
    if (!text.trim()) {
      throw createImportError("Uploaded CSV file is empty.", 400, "EMPTY_FILE")
    }
    if (hasExcessiveBinaryControlChars(text)) {
      throw createImportError("CSV file contains invalid binary null bytes.", 400, "MALFORMED_CSV")
    }
    return { text, encoding: "utf-16le-bom" }
  }

  // 3. UTF-16BE BOM (FE FF)
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const slice = buffer.subarray(2)
    if (slice.length < 2 || slice.length % 2 !== 0) {
      throw createImportError("CSV file contains malformed UTF-16BE encoding.", 400, "MALFORMED_CSV")
    }
    const text = stripBom(decodeUtf16BeBuffer(slice))
    if (!text.trim()) {
      throw createImportError("Uploaded CSV file is empty.", 400, "EMPTY_FILE")
    }
    if (hasExcessiveBinaryControlChars(text)) {
      throw createImportError("CSV file contains invalid binary null bytes.", 400, "MALFORMED_CSV")
    }
    return { text, encoding: "utf-16be-bom" }
  }

  // 4. BOM-less buffer with 0x00 bytes: accept ONLY if provably valid UTF-16LE/BE delimited text
  if (buffer.includes(0x00)) {
    if (buffer.length >= 6 && buffer.length % 2 === 0) {
      const sampleBytes = Math.min(buffer.length, 4096)
      const pairCount = Math.floor(sampleBytes / 2)
      let oddNulls = 0
      let evenNulls = 0
      for (let i = 0; i < pairCount * 2; i += 2) {
        if (buffer[i] === 0x00) evenNulls++
        if (buffer[i + 1] === 0x00) oddNulls++
      }

      if (oddNulls / pairCount >= 0.5 && evenNulls === 0) {
        const text = stripBom(buffer.toString("utf16le"))
        if (
          !hasExcessiveBinaryControlChars(text) &&
          (text.includes("\n") || text.includes(",") || text.includes("\t"))
        ) {
          return { text, encoding: "utf-16le" }
        }
      }

      if (evenNulls / pairCount >= 0.5 && oddNulls === 0) {
        const text = stripBom(decodeUtf16BeBuffer(buffer))
        if (
          !hasExcessiveBinaryControlChars(text) &&
          (text.includes("\n") || text.includes(",") || text.includes("\t"))
        ) {
          return { text, encoding: "utf-16be" }
        }
      }
    }

    throw createImportError("CSV file contains invalid binary null bytes.", 400, "MALFORMED_CSV")
  }

  // 5. Standard UTF-8 CSV
  const text = stripBom(buffer.toString("utf8"))
  if (hasExcessiveBinaryControlChars(text)) {
    throw createImportError("CSV file contains invalid binary characters.", 400, "MALFORMED_CSV")
  }
  return { text, encoding: "utf-8" }
}

const RESERVED_CUSTOM_FIELD_KEYS = new Set([
  "_id",
  "id",
  "tenantid",
  "name",
  "email",
  "phone",
  "phonenormalized",
  "alternatephone",
  "company",
  "city",
  "status",
  "source",
  "message",
  "formid",
  "landingpage",
  "ownerid",
  "assignedto",
  "metadata",
  "attribution",
  "createdat",
  "updatedat",
  "__proto__",
  "constructor",
  "prototype",
])

const META_CUSTOM_FIELD_PRESETS = {
  id: { key: "meta_lead_id", label: "Meta Lead ID" },
  "created time": { key: "meta_created_time", label: "Meta Created Time" },
  "ad id": { key: "meta_ad_id", label: "Meta Ad ID" },
  "ad name": { key: "meta_ad_name", label: "Meta Ad Name" },
  "adset id": { key: "meta_adset_id", label: "Meta Ad Set ID" },
  "adset name": { key: "meta_adset_name", label: "Meta Ad Set Name" },
  "campaign id": { key: "meta_campaign_id", label: "Meta Campaign ID" },
  "campaign name": { key: "meta_campaign_name", label: "Meta Campaign Name" },
  "form id": { key: "meta_form_id", label: "Meta Form ID" },
  "form name": { key: "meta_form_name", label: "Meta Form Name" },
  "is organic": { key: "is_organic", label: "Is Organic" },
  platform: { key: "meta_platform", label: "Meta Platform" },
  "what best describes you": { key: "what_best_describes_you", label: "What Best Describes You" },
  "what is the current stage of your project": {
    key: "current_project_stage",
    label: "Current Project Stage",
  },
  "what is the approximate construction area of your project": {
    key: "construction_area",
    label: "Construction Area",
  },
}

const UPPERCASE_LABEL_TOKENS = new Set(["id", "url", "api", "gst", "pan", "sku", "crm", "utm", "otp", "sq", "ft"])

function toTitleCaseLabel(str) {
  return str
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const lower = word.toLowerCase()
      if (UPPERCASE_LABEL_TOKENS.has(lower) && (lower === "id" || lower === "url" || lower === "api" || lower === "gst" || lower === "pan" || lower === "sku" || lower === "crm" || lower === "utm" || lower === "otp")) {
        return lower.toUpperCase()
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(" ")
}

function getMetaCustomFieldPreset(header, fallbackLeaf = null) {
  const candidates = [normalizeHeaderToken(header)]
  if (fallbackLeaf && fallbackLeaf !== header) {
    candidates.push(normalizeHeaderToken(fallbackLeaf))
  }
  for (const tok of candidates) {
    if (!tok) continue
    if (META_CUSTOM_FIELD_PRESETS[tok]) {
      return META_CUSTOM_FIELD_PRESETS[tok]
    }
    if (tok.includes("budget for wooden doors") || (tok.includes("wooden doors") && tok.includes("budget"))) {
      return { key: "meta_wooden_doors_budget", label: "Wooden Doors Budget" }
    }
  }
  return null
}

function normalizeCsvHeaderLabel(rawHeader) {
  const raw = String(rawHeader || "").normalize("NFKC").trim()
  if (!raw) return "Custom Field"

  const preset = getMetaCustomFieldPreset(raw)
  if (preset) return preset.label

  // Split secondary helper copy after "?" when question prefix already carries the field concept
  let working = raw
  const qIdx = working.indexOf("?")
  if (qIdx > 0) {
    const beforeQ = working.slice(0, qIdx).trim()
    if (beforeQ.replace(/[_-]+/g, " ").trim().split(/\s+/).filter(Boolean).length >= 2) {
      working = beforeQ
    }
  }

  working = working
    .replace(/[_-]+/g, " ")
    .replace(/[?!:;"'`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  const strippedPrefix = working
    .replace(
      /^(?:what is (?:the |your )?(?:approximate )?(?:total )?|please (?:select|enter|specify|provide) (?:your )?|tell us (?:about )?(?:your )?|could you (?:share|tell us) (?:the |your )?)/i,
      "",
    )
    .trim()

  if (
    strippedPrefix &&
    strippedPrefix.split(/\s+/).filter(Boolean).length >= 2 &&
    !/^(?:best|good|name)\b/i.test(strippedPrefix)
  ) {
    working = strippedPrefix
  }

  let formatted = toTitleCaseLabel(working)
  if (!formatted || formatted.length < 2) {
    formatted = raw.replace(/\s+/g, " ").trim()
  }
  if (formatted.length > 100) {
    const clipped = formatted.slice(0, 100)
    const lastSpace = clipped.lastIndexOf(" ")
    formatted = (lastSpace >= 40 ? clipped.slice(0, lastSpace) : clipped).trim()
  }
  if (formatted.length < 2) {
    formatted = "Custom Field"
  }
  return formatted
}

function clampKeyToMax50(candidateKey, seedForHash = "") {
  let cleaned = String(candidateKey || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")

  if (cleaned.length < 2 || RESERVED_CUSTOM_FIELD_KEYS.has(cleaned)) {
    cleaned = `cf_${cleaned}`.replace(/_+/g, "_").replace(/^_+|_+$/g, "")
  }
  if (cleaned.length < 2) {
    const hash = crypto
      .createHash("sha256")
      .update(String(seedForHash || candidateKey || Math.random()))
      .digest("hex")
      .slice(0, 8)
    cleaned = `cf_${hash}`
  }

  if (cleaned.length <= 50) {
    return cleaned
  }

  const hashSuffix = crypto
    .createHash("sha256")
    .update(String(seedForHash || cleaned))
    .digest("hex")
    .slice(0, 6)
  const rawPrefix = cleaned.slice(0, 43).replace(/_+$/g, "")
  const lastUnderscore = rawPrefix.lastIndexOf("_")
  const trimmedPrefix = lastUnderscore >= 20 ? rawPrefix.slice(0, lastUnderscore) : rawPrefix || "cf"
  return `${trimmedPrefix}_${hashSuffix}`
}

function normalizeCsvHeaderKey(rawHeader, condensedLabel = null) {
  const preset = getMetaCustomFieldPreset(rawHeader)
  if (preset) return preset.key

  const rawAscii = String(rawHeader || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")

  const labelAscii = condensedLabel
    ? String(condensedLabel)
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .replace(/_+/g, "_")
    : ""

  if (rawAscii.length >= 2 && rawAscii.length <= 50 && !RESERVED_CUSTOM_FIELD_KEYS.has(rawAscii)) {
    return rawAscii
  }

  if (labelAscii.length >= 2 && labelAscii.length <= 50 && !RESERVED_CUSTOM_FIELD_KEYS.has(labelAscii)) {
    return labelAscii
  }

  const baseSource = labelAscii.length >= 2 ? labelAscii : rawAscii
  return clampKeyToMax50(baseSource, String(rawHeader || ""))
}

function resolveUniqueCustomFieldKey(baseKey, occupiedKeysSet = new Set(), seedForHash = "") {
  const safeBase = clampKeyToMax50(baseKey, seedForHash)
  if (!occupiedKeysSet.has(safeBase)) {
    return safeBase
  }
  for (let i = 2; i <= 9999; i++) {
    const suffix = `_${i}`
    const maxBaseLen = 50 - suffix.length
    const prefix = safeBase.slice(0, maxBaseLen).replace(/_+$/g, "") || "cf"
    const candidate = `${prefix}${suffix}`
    if (!occupiedKeysSet.has(candidate)) {
      return candidate
    }
  }
  const fallbackHash = crypto
    .createHash("sha256")
    .update(`${safeBase}:${Date.now()}:${Math.random()}`)
    .digest("hex")
    .slice(0, 6)
  return `${safeBase.slice(0, 43).replace(/_+$/g, "") || "cf"}_${fallbackHash}`
}

function suggestCustomFieldDefinition(rawHeader, existingCustomFields = [], batchOccupiedKeys = null) {
  const label = normalizeCsvHeaderLabel(rawHeader)
  const baseKey = normalizeCsvHeaderKey(rawHeader, label)
  const occupied = new Set(
    (Array.isArray(existingCustomFields) ? existingCustomFields : [])
      .map((cf) => String(cf?.name || "").toLowerCase().trim())
      .filter(Boolean),
  )
  if (batchOccupiedKeys instanceof Set) {
    batchOccupiedKeys.forEach((k) => occupied.add(String(k).toLowerCase()))
  }
  const uniqueKey = resolveUniqueCustomFieldKey(baseKey, occupied, String(rawHeader || ""))
  return {
    key: uniqueKey,
    label,
    type: "text",
  }
}

function suggestColumnSuggestions(headers = [], customFields = [], autoMapping = {}, nestedColumnMeta = {}) {
  const suggestions = {}
  const activeFieldKeys = new Set(
    (Array.isArray(customFields) ? customFields : [])
      .map((cf) => String(cf?.name || "").toLowerCase().trim())
      .filter(Boolean),
  )
  const plannedBatchKeys = new Set(activeFieldKeys)

  for (const header of headers) {
    if (!header || RESERVED_OBJECT_KEYS.has(header)) continue
    const parts = getNestedHeaderParts(header, nestedColumnMeta)
    if (parts.isContainer) continue
    const leafOrHeader = parts.isNested ? parts.leaf : header
    const label = normalizeCsvHeaderLabel(leafOrHeader)
    const preferredKey = normalizeCsvHeaderKey(leafOrHeader, label)
    const rawAssigned = autoMapping && Object.hasOwn(autoMapping, header) ? autoMapping[header] : ""
    const existingTarget =
      typeof rawAssigned === "string" && rawAssigned.startsWith("customField:")
        ? rawAssigned
        : null

    let key = preferredKey
    if (!existingTarget) {
      key = resolveUniqueCustomFieldKey(preferredKey, plannedBatchKeys, leafOrHeader)
      plannedBatchKeys.add(key)
    } else {
      key = existingTarget.slice("customField:".length)
    }

    suggestions[header] = {
      header,
      suggestedKey: key,
      suggestedLabel: label,
      type: "text",
      existingCustomFieldKey: existingTarget,
    }
  }
  return suggestions
}

function normalizeHeaderToken(header) {
  return String(header || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

const NESTED_JSON_COLUMN_TOKENS = new Set([
  "data",
  "payload",
  "lead data",
  "form data",
  "raw data",
  "submission",
  "submission data",
  "webhook data",
  "lead payload",
  "json",
  "json data",
  "lead info",
  "meta data",
  "metadata",
  "details",
  "fields",
  "attributes",
  "extra data",
  "custom data",
])

const IGNORED_METADATA_TOKENS = new Set([
  "id",
  "lead id",
  "row id",
  "record id",
  "entry id",
  "submission id",
  "external id",
  "form",
  "form id",
  "form name",
  "form title",
  "contact form",
  "campaign",
  "campaign id",
  "campaign name",
  "ad",
  "ad id",
  "ad name",
  "adset",
  "adset id",
  "adset name",
  "otp",
  "otp verified",
  "verified",
  "is verified",
  "email verified",
  "phone verified",
  "verification",
  "verification status",
  "date",
  "created",
  "created at",
  "created date",
  "created time",
  "updated at",
  "submitted at",
  "timestamp",
  "time",
  "ip",
  "ip address",
  "client ip",
  "remote ip",
  "user agent",
  "browser",
  "device",
  "referrer",
  "referer",
  "url",
  "page url",
  "page title",
  "landing page",
  "source url",
  "utm source",
  "utm medium",
  "utm campaign",
  "utm term",
  "utm content",
  "gclid",
  "fbclid",
  "token",
  "checksum",
  "hash",
])

const UNSAFE_FUZZY_ALIAS_TOKENS = new Set(["name", "status", "stage", "contact", "mail"])
const RESERVED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"])

function isPlainObject(val) {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date)
}

/**
 * Safely parses a potential JSON object stored inside a table cell or JSON property.
 */
function parseNestedJsonCell(rawVal) {
  if (rawVal === undefined || rawVal === null) {
    return { status: "empty", obj: null }
  }
  if (isPlainObject(rawVal)) {
    return { status: "valid", obj: rawVal }
  }
  if (Array.isArray(rawVal)) {
    return { status: "non_object", obj: null, error: "Expected JSON object ({...}), got array" }
  }

  let text = String(rawVal).trim()
  if (!text) {
    return { status: "empty", obj: null }
  }

  // Unwrap doubly JSON-encoded string literals (up to 2 passes)
  for (let pass = 0; pass < 2; pass++) {
    if (text.startsWith("\"") && text.endsWith("\"")) {
      try {
        const unwrapped = JSON.parse(text)
        if (typeof unwrapped === "string") {
          text = unwrapped.trim()
          continue
        }
      } catch (_) {
        break
      }
    }
    break
  }

  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text)
      if (isPlainObject(parsed)) {
        return { status: "valid", obj: parsed }
      }
      return { status: "non_object", obj: null, error: "Expected JSON object ({...})" }
    } catch (err) {
      return { status: "malformed", obj: null, error: err.message }
    }
  }

  if (text.startsWith("[")) {
    return { status: "non_object", obj: null, error: "Expected JSON object ({...}), got array" }
  }

  return { status: "scalar", obj: null }
}

function formatNestedScalar(val) {
  if (val === undefined || val === null) return ""
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return ""
    return Number.isInteger(val) ? val.toFixed(0) : String(val)
  }
  if (typeof val === "boolean") {
    return val ? "true" : "false"
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val.toISOString().split("T")[0]
  }
  if (Array.isArray(val)) {
    const allPrimitive = val.every((item) => item === null || item === undefined || typeof item !== "object")
    return allPrimitive
      ? val.map((v) => String(v ?? "").trim()).filter(Boolean).join(", ")
      : JSON.stringify(val)
  }
  if (typeof val === "object") {
    return JSON.stringify(val)
  }
  return String(val).trim()
}

function flattenNestedObject(obj, parentPrefix, depth = 0, out = {}) {
  if (!isPlainObject(obj) || depth > 4) return out

  for (const [rawKey, value] of Object.entries(obj)) {
    const cleanKey = String(rawKey || "").trim()
    if (!cleanKey || RESERVED_OBJECT_KEYS.has(cleanKey)) continue
    const pathKey = parentPrefix ? `${parentPrefix}.${cleanKey}` : cleanKey

    if (isPlainObject(value) && depth < 4 && Object.keys(value).length > 0) {
      flattenNestedObject(value, pathKey, depth + 1, out)
    } else {
      out[pathKey] = formatNestedScalar(value)
    }
  }

  return out
}

function isMessageColumnToken(token) {
  return HEADER_ALIAS_MAP.message.includes(token)
}

/**
 * Detects nested JSON object columns (`Data`, `Payload`, `Lead Data`, or plain object fields),
 * extracts flattened dot-path fields onto rows, and returns column metadata safely without crashing on bad cells.
 */
function expandNestedJsonColumns(headers = [], rows = [], rawObjects = null) {
  const containerColumns = []
  const extractedByContainer = new Map()
  const nestedColumnMeta = {}
  const malformedByContainer = new Map()
  const topLevelSet = new Set(headers)

  for (let colIdx = 0; colIdx < headers.length; colIdx++) {
    const header = headers[colIdx]
    const token = normalizeHeaderToken(header)
    const isNamedContainer = NESTED_JSON_COLUMN_TOKENS.has(token)

    let hasValidObjectCell = false
    if (Array.isArray(rawObjects)) {
      hasValidObjectCell = rawObjects.some((item) => {
        if (!item) return false
        const parsed = parseNestedJsonCell(item[header])
        return parsed.status === "valid"
      })
    } else if (!isMessageColumnToken(token)) {
      hasValidObjectCell = rows.some((row) => parseNestedJsonCell(row[header]).status === "valid")
    }

    if (!isNamedContainer && !hasValidObjectCell) {
      continue
    }

    const childKeysOrder = []
    const canonicalKeyByLowerPath = new Map()
    const malformedRows = []
    let validCount = 0
    let emptyCount = 0

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx]
      const rawCell = Array.isArray(rawObjects) && isPlainObject(rawObjects[rIdx]?.[header])
        ? rawObjects[rIdx][header]
        : row[header]
      const parsed = parseNestedJsonCell(rawCell)

      if (parsed.status === "empty") {
        emptyCount++
        continue
      }
      if (parsed.status === "malformed" || parsed.status === "non_object") {
        malformedRows.push({
          rowNumber: row.__rowNumber || rIdx + 1,
          error: parsed.error || "Invalid JSON value",
        })
        continue
      }
      if (parsed.status !== "valid") {
        continue
      }

      validCount++
      const flat = flattenNestedObject(parsed.obj, header)
      for (const [childKey, flatVal] of Object.entries(flat)) {
        if (topLevelSet.has(childKey)) continue
        const pathOnly = childKey.slice(header.length + 1)
        const lowerPathKey = pathOnly.toLowerCase().trim()
        let canonicalChildKey = canonicalKeyByLowerPath.get(lowerPathKey)
        if (!canonicalChildKey) {
          canonicalChildKey = childKey
          canonicalKeyByLowerPath.set(lowerPathKey, canonicalChildKey)
          childKeysOrder.push(canonicalChildKey)
          nestedColumnMeta[canonicalChildKey] = {
            isNested: true,
            container: header,
            path: pathOnly,
          }
        }
        if (flatVal !== "" || row[canonicalChildKey] === undefined) {
          row[canonicalChildKey] = flatVal
        }
      }
    }

    if (childKeysOrder.length > 0 || (isNamedContainer && malformedRows.length > 0)) {
      for (const row of rows) {
        for (const ck of childKeysOrder) {
          if (row[ck] === undefined) row[ck] = ""
        }
      }
      containerColumns.push({
        column: header,
        extractedFields: childKeysOrder,
        validRowCount: validCount,
        emptyRowCount: emptyCount,
        malformedRowCount: malformedRows.length,
        sampleMalformedRows: malformedRows.slice(0, 5),
      })
      extractedByContainer.set(header, childKeysOrder)
      nestedColumnMeta[header] = {
        isContainer: true,
        children: childKeysOrder,
      }
      if (malformedRows.length > 0) {
        malformedByContainer.set(header, malformedRows)
      }
    }
  }

  if (containerColumns.length === 0) {
    return {
      headers,
      rows,
      nestedColumnMeta: {},
      nestedJson: {
        containers: [],
        extractedHeaders: [],
        hasNestedJson: false,
      },
    }
  }

  const expandedHeaders = []
  const extractedHeaders = []
  for (const header of headers) {
    expandedHeaders.push(header)
    const children = extractedByContainer.get(header)
    if (children && children.length > 0) {
      expandedHeaders.push(...children)
      extractedHeaders.push(...children)
    }
  }

  return {
    headers: expandedHeaders,
    rows,
    nestedColumnMeta,
    nestedJson: {
      hasNestedJson: true,
      containers: containerColumns,
      extractedHeaders,
    },
  }
}

function createImportError(message, status = 400, code = "IMPORT_VALIDATION_ERROR") {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

function formatCellValue(cell) {
  if (!cell || cell.v === undefined || cell.v === null) return ""
  if (cell.t === "s" || cell.t === "str") {
    return String(cell.v).trim()
  }
  if (cell.t === "b") {
    return cell.v ? "true" : "false"
  }
  if (cell.t === "n") {
    // Preserve Excel date/time formatted cells without losing formatted timestamp text,
    // while keeping numeric phones / 15-digit IDs verbatim without scientific notation.
    if (cell.w && cell.z && xlsx?.SSF?.is_date?.(cell.z)) {
      return String(cell.w).trim()
    }
    if (Number.isFinite(cell.v) && Number.isInteger(cell.v)) {
      return cell.v.toFixed(0)
    }
    return cell.w ? String(cell.w).trim() : String(cell.v).trim()
  }
  if (cell.v instanceof Date && !isNaN(cell.v.getTime())) {
    return cell.v.toISOString().split("T")[0]
  }
  return cell.w !== undefined && cell.w !== null
    ? String(cell.w).trim()
    : String(cell.v).trim()
}

function buildUniqueHeaders(rawHeaders = []) {
  const seen = new Map()
  const headers = []
  let hasRealHeader = false

  for (let i = 0; i < rawHeaders.length; i++) {
    const raw = rawHeaders[i] !== undefined && rawHeaders[i] !== null ? String(rawHeaders[i]).trim() : ""
    const isAutoEmpty = !raw || /^__EMPTY/i.test(raw)
    if (!isAutoEmpty) {
      hasRealHeader = true
    }
    const base = isAutoEmpty ? `Column_${i + 1}` : raw
    const count = (seen.get(base) || 0) + 1
    seen.set(base, count)
    headers.push(count === 1 ? base : `${base} (${count})`)
  }

  return { headers, hasRealHeader }
}

/**
 * Parses an uploaded CSV, Excel (.xlsx/.xls), or JSON file buffer into normalized headers + rows.
 */
function parseLeadImportFile({ buffer, originalName = "", mimetype = "" }) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createImportError("Uploaded file is empty. Please choose a valid CSV, Excel, or JSON file.", 400, "EMPTY_FILE")
  }

  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw createImportError("File size exceeds the 10 MB limit. Split the file or upload fewer rows.", 400, "FILE_TOO_LARGE")
  }

  const ext = (originalName.match(/\.[^.]+$/)?.[0] || "").toLowerCase()
  const allowedExts = new Set([".csv", ".xlsx", ".xls", ".json"])
  const mimeLower = String(mimetype || "").toLowerCase()

  let fileType = ""
  if (ext === ".json" || mimeLower === "application/json" || mimeLower === "text/json") {
    fileType = "json"
  } else if (ext === ".csv" || mimeLower === "text/csv" || mimeLower === "application/csv") {
    fileType = "csv"
  } else if (
    ext === ".xlsx" ||
    ext === ".xls" ||
    mimeLower.includes("spreadsheetml") ||
    mimeLower.includes("ms-excel")
  ) {
    fileType = "excel"
  }

  if (!fileType || (ext && !allowedExts.has(ext))) {
    throw createImportError(
      `Unsupported file format${ext ? ` '${ext}'` : ""}. Please upload a .csv, .xlsx, .xls, or .json file.`,
      400,
      "UNSUPPORTED_FORMAT",
    )
  }

  let headers = []
  let rows = []
  let sheetName = null
  let validJsonRawObjects = null

  if (fileType === "json") {
    const rawText = stripBom(buffer.toString("utf8")).trim()
    if (!rawText) {
      throw createImportError("Uploaded JSON file is empty.", 400, "EMPTY_FILE")
    }

    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch (jsonErr) {
      throw createImportError(`Malformed JSON file: ${jsonErr.message}`, 400, "MALFORMED_JSON")
    }

    let items = null
    if (Array.isArray(parsed)) {
      items = parsed
    } else if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.leads)) items = parsed.leads
      else if (Array.isArray(parsed.data)) items = parsed.data
      else if (Array.isArray(parsed.rows)) items = parsed.rows
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw createImportError(
        "JSON file must contain a non-empty array of lead objects (or an object with a 'leads' array).",
        400,
        "EMPTY_OR_INVALID_JSON",
      )
    }

    if (items.length > MAX_IMPORT_ROWS) {
      throw createImportError(
        `File contains ${items.length} records, exceeding the maximum ${MAX_IMPORT_ROWS} rows per import.`,
        400,
        "ROW_LIMIT_EXCEEDED",
      )
    }

    const headerSet = new Set()
    const validObjects = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw createImportError(`JSON entry at index ${i} must be an object of lead fields.`, 400, "INVALID_JSON_ITEM")
      }
      const keys = Object.keys(item)
      keys.forEach((k) => {
        const cleanK = String(k).trim()
        if (cleanK && !RESERVED_OBJECT_KEYS.has(cleanK)) headerSet.add(cleanK)
      })
      validObjects.push(item)
    }

    headers = Array.from(headerSet)
    if (headers.length === 0) {
      throw createImportError("JSON objects do not contain any readable column headers.", 400, "INVALID_HEADERS")
    }

    validJsonRawObjects = validObjects
    rows = validObjects.map((item, idx) => {
      const normalized = { __rowNumber: idx + 1 }
      for (const h of headers) {
        const val = item[h]
        if (val === undefined || val === null) {
          normalized[h] = ""
        } else if (Array.isArray(val)) {
          normalized[h] = val.map((v) => String(v ?? "").trim()).filter(Boolean).join(", ")
        } else if (typeof val === "object") {
          normalized[h] = JSON.stringify(val)
        } else {
          normalized[h] = String(val).trim()
        }
      }
      return normalized
    })
  } else {
    // Reject obvious binary PDF/ZIP/PNG masquerading as CSV, or corrupt buffers for Excel
    let csvText = ""
    let detectedEncoding = null
    if (fileType === "csv") {
      const decoded = decodeCsvBuffer(buffer)
      csvText = decoded.text
      detectedEncoding = decoded.encoding
      if (!csvText.trim()) {
        throw createImportError("Uploaded CSV file is empty.", 400, "EMPTY_FILE")
      }
    }

    let workbook
    try {
      workbook =
        fileType === "csv"
          ? xlsx.read(csvText, { type: "string", raw: true })
          : xlsx.read(buffer, { type: "buffer", cellDates: false })
    } catch (parseErr) {
      throw createImportError(
        `Could not parse ${fileType === "csv" ? "CSV" : "Excel"} file: ${parseErr.message}`,
        400,
        "MALFORMED_SPREADSHEET",
      )
    }

    if (!workbook || !Array.isArray(workbook.SheetNames) || workbook.SheetNames.length === 0) {
      throw createImportError("Spreadsheet contains no worksheets.", 400, "EMPTY_WORKBOOK")
    }

    // Select first non-empty worksheet
    let selectedSheet = null
    for (const sName of workbook.SheetNames) {
      const candidate = workbook.Sheets[sName]
      if (candidate && candidate["!ref"]) {
        selectedSheet = candidate
        sheetName = sName
        break
      }
    }

    if (!selectedSheet) {
      throw createImportError("Uploaded spreadsheet is empty.", 400, "EMPTY_SHEET")
    }

    const range = xlsx.utils.decode_range(selectedSheet["!ref"])
    const colCount = range.e.c - range.s.c + 1
    const rowCount = range.e.r - range.s.r + 1

    if (colCount <= 0 || rowCount <= 1) {
      throw createImportError(
        "File must contain a header row and at least one lead data row.",
        400,
        "NO_DATA_ROWS",
      )
    }

    if (rowCount - 1 > MAX_IMPORT_ROWS) {
      throw createImportError(
        `File contains ${rowCount - 1} rows, exceeding the maximum ${MAX_IMPORT_ROWS} rows per import.`,
        400,
        "ROW_LIMIT_EXCEEDED",
      )
    }

    const rawHeaderCells = []
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = xlsx.utils.encode_cell({ r: range.s.r, c })
      rawHeaderCells.push(formatCellValue(selectedSheet[addr]))
    }

    const headerResult = buildUniqueHeaders(rawHeaderCells)
    if (!headerResult.hasRealHeader) {
      throw createImportError("First row does not contain valid column headers.", 400, "INVALID_HEADERS")
    }
    const rawColIndices = []
    headers = []
    headerResult.headers.forEach((h, idx) => {
      if (!RESERVED_OBJECT_KEYS.has(h)) {
        headers.push(h)
        rawColIndices.push(idx)
      }
    })
    if (headers.length === 0) {
      throw createImportError("First row does not contain safe column headers.", 400, "INVALID_HEADERS")
    }

    for (let r = range.s.r + 1; r <= range.e.r; r++) {
      const rowObj = { __rowNumber: r - range.s.r }
      let hasAnyValue = false
      for (let idxPos = 0; idxPos < rawColIndices.length; idxPos++) {
        const c = range.s.c + rawColIndices[idxPos]
        const addr = xlsx.utils.encode_cell({ r, c })
        const val = formatCellValue(selectedSheet[addr])
        const colName = headers[idxPos]
        rowObj[colName] = val
        if (val !== "") {
          hasAnyValue = true
        }
      }
      if (hasAnyValue) {
        rows.push(rowObj)
      }
    }

    if (rows.length === 0) {
      throw createImportError("No non-empty lead data rows found below the header row.", 400, "NO_DATA_ROWS")
    }
  }

  const nestedExpand = expandNestedJsonColumns(
    headers,
    rows,
    fileType === "json" ? validJsonRawObjects : null,
  )
  headers = nestedExpand.headers
  rows = nestedExpand.rows

  return {
    fileType,
    sheetName,
    headers,
    totalRows: rows.length,
    rows,
    sampleRows: rows.slice(0, 5),
    nestedColumnMeta: nestedExpand.nestedColumnMeta,
    nestedJson: nestedExpand.nestedJson,
  }
}

function escapeRegExp(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function getNestedHeaderParts(header, nestedColumnMeta = {}) {
  const meta = nestedColumnMeta?.[header]
  if (meta?.isContainer) {
    return { isContainer: true, isNested: false, container: header, leaf: header }
  }
  if (meta?.isNested) {
    return { isContainer: false, isNested: true, container: meta.container, leaf: meta.path }
  }
  const str = String(header || "")
  const dotIdx = str.indexOf(".")
  if (dotIdx > 0) {
    const prefix = str.slice(0, dotIdx)
    const leaf = str.slice(dotIdx + 1)
    const prefixToken = normalizeHeaderToken(prefix)
    if (
      nestedColumnMeta?.[prefix]?.isContainer ||
      NESTED_JSON_COLUMN_TOKENS.has(prefixToken)
    ) {
      return { isContainer: false, isNested: true, container: prefix, leaf }
    }
  }
  return { isContainer: false, isNested: false, container: null, leaf: header }
}

function matchExactFieldForHeader(header, customFields = [], nestedColumnMeta = {}) {
  const parts = getNestedHeaderParts(header, nestedColumnMeta)
  if (parts.isContainer) return null

  const fullToken = normalizeHeaderToken(header)
  const leafToken = normalizeHeaderToken(parts.leaf)
  if (!fullToken && !leafToken) return null

  // For nested fields, first check compound fullToken (e.g. "company.name" -> "company name" -> company)
  // before falling back to leafToken (e.g. "Data.Name" -> "name" -> name).
  const candidateTokens = parts.isNested && fullToken !== leafToken ? [fullToken, leafToken] : [fullToken]

  // 1. Check tenant Custom Fields FIRST so explicit tenant-defined Meta/form custom fields
  // (such as meta_lead_id, meta_campaign_id, meta_form_name, meta_wooden_doors_budget) auto-map
  // without bypassing standard IGNORED_METADATA_TOKENS safety for tenants without those custom fields.
  if (Array.isArray(customFields) && customFields.length > 0) {
    const preset = !parts.isNested ? getMetaCustomFieldPreset(header) : null
    const suggestedLabelTok = !parts.isNested ? normalizeHeaderToken(normalizeCsvHeaderLabel(header)) : ""
    for (const tok of candidateTokens) {
      if (!tok) continue
      for (const cf of customFields) {
        const cfNameLower = String(cf.name || "").toLowerCase().trim()
        const cfNameTok = normalizeHeaderToken(cf.name)
        const cfLabelTok = normalizeHeaderToken(cf.label)
        if (
          tok === cfNameTok ||
          tok === cfLabelTok ||
          (preset && (cfNameLower === preset.key || cfLabelTok === normalizeHeaderToken(preset.label))) ||
          (suggestedLabelTok && (cfLabelTok === suggestedLabelTok || cfNameTok === suggestedLabelTok))
        ) {
          return `customField:${cf.name}`
        }
      }
    }
  }

  // 2. Prevent internal/metadata headers from auto-mapping onto standard Lead schema fields
  if (IGNORED_METADATA_TOKENS.has(fullToken) || (parts.isNested && IGNORED_METADATA_TOKENS.has(leafToken))) {
    return null
  }

  // 3. Exact standard lead field alias match
  for (const tok of candidateTokens) {
    if (!tok || IGNORED_METADATA_TOKENS.has(tok)) continue
    for (const [fieldKey, aliases] of Object.entries(HEADER_ALIAS_MAP)) {
      if (aliases.includes(tok)) {
        return fieldKey
      }
    }
  }

  return null
}

function matchFuzzyFieldForHeader(header, nestedColumnMeta = {}) {
  const parts = getNestedHeaderParts(header, nestedColumnMeta)
  if (parts.isContainer) return null

  const fullToken = normalizeHeaderToken(header)
  const leafToken = normalizeHeaderToken(parts.leaf)
  if (IGNORED_METADATA_TOKENS.has(fullToken) || (parts.isNested && IGNORED_METADATA_TOKENS.has(leafToken))) {
    return null
  }

  const targetTok = parts.isNested ? leafToken : fullToken
  if (!targetTok) return null

  for (const [fieldKey, aliases] of Object.entries(HEADER_ALIAS_MAP)) {
    for (const alias of aliases) {
      if (alias.length < 4 || UNSAFE_FUZZY_ALIAS_TOKENS.has(alias)) continue
      const wordRegex = new RegExp(`(?:^| )${escapeRegExp(alias)}(?:$| )`)
      if (wordRegex.test(targetTok)) {
        return fieldKey
      }
    }
  }

  return null
}

/**
 * Generates deterministic 1-to-1 column auto-mapping suggestions from uploaded headers.
 * Always prioritizes top-level columns over extracted nested JSON fields so existing columns
 * retain their mapping and duplicate mapping is prevented.
 */
function suggestColumnMapping(headers = [], customFields = [], options = {}) {
  const mapping = {}
  const usedTargets = new Set()
  const nestedColumnMeta = options?.nestedColumnMeta || {}

  const topLevelHeaders = []
  const nestedHeaders = []

  for (const header of headers) {
    if (!header || RESERVED_OBJECT_KEYS.has(header)) continue
    const parts = getNestedHeaderParts(header, nestedColumnMeta)
    if (parts.isContainer) {
      mapping[header] = ""
      continue
    }
    if (parts.isNested) {
      nestedHeaders.push(header)
    } else {
      topLevelHeaders.push(header)
    }
  }

  const tryAssign = (headerList, matcherFn) => {
    for (const header of headerList) {
      if (Object.hasOwn(mapping, header) && mapping[header]) continue
      const matched = matcherFn(header)
      if (matched && !usedTargets.has(matched)) {
        mapping[header] = matched
        usedTargets.add(matched)
      }
    }
  }

  // Pass 1: Top-level headers (exact first, then safe fuzzy)
  tryAssign(topLevelHeaders, (h) => matchExactFieldForHeader(h, customFields, nestedColumnMeta))
  tryAssign(topLevelHeaders, (h) => matchFuzzyFieldForHeader(h, nestedColumnMeta))

  // Pass 2: Extracted nested JSON fields (exact first, then safe fuzzy)
  tryAssign(nestedHeaders, (h) => matchExactFieldForHeader(h, customFields, nestedColumnMeta))
  tryAssign(nestedHeaders, (h) => matchFuzzyFieldForHeader(h, nestedColumnMeta))

  // Ensure all headers have explicit mapping entries
  for (const header of headers) {
    if (mapping[header] === undefined) {
      mapping[header] = ""
    }
  }

  return mapping
}

function normalizeValueForConflictComparison(targetField, rawVal, defaultCountry = "+91") {
  const str = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : ""
  if (!str) return ""

  if (targetField === "email") {
    return str.toLowerCase()
  }
  if (targetField === "phone" || targetField === "alternatePhone") {
    const cleaned = normalizeMetaPhoneInput(str)
    const norm = normalizePhoneE164(cleaned, defaultCountry)
    if (norm) return norm
    return cleaned.replace(/[\s()-]/g, "").toLowerCase()
  }
  if (targetField === "status") {
    const res = normalizeLeadStatus(str)
    return res.valid ? res.value.toLowerCase() : str.toLowerCase()
  }
  if (targetField === "expectedDealAmount" || targetField === "closedWonAmount") {
    const numStr = str.replace(/[,$\s₹]/g, "")
    const n = Number(numStr)
    return numStr && Number.isFinite(n) ? String(n) : str.toLowerCase()
  }
  return str.replace(/\s+/g, " ").toLowerCase()
}

function getFieldLabel(targetField, customFields = []) {
  const std = SUPPORTED_LEAD_FIELDS.find((f) => f.key === targetField)
  if (std) return std.label
  const cf = (customFields || []).find((c) => `customField:${c.name}` === targetField)
  return cf ? cf.label : targetField
}

/**
 * Detects conflicts across rows where both a mapped column (e.g. top-level Email)
 * and an unmapped sibling column (e.g. Data.Email) target the same Lead field with differing values.
 */
function detectNestedFieldConflicts({
  headers = [],
  rows = [],
  mapping = {},
  customFields = [],
  nestedColumnMeta = {},
} = {}) {
  const conflictsByKey = new Map()

  const candidatePairs = []
  const mappedEntries = Object.entries(mapping || {}).filter(([, target]) => Boolean(target))

  for (const otherHeader of headers) {
    if (mapping?.[otherHeader]) continue
    const parts = getNestedHeaderParts(otherHeader, nestedColumnMeta)
    if (parts.isContainer) continue

    const candidateTarget =
      matchExactFieldForHeader(otherHeader, customFields, nestedColumnMeta) ||
      matchFuzzyFieldForHeader(otherHeader, nestedColumnMeta)
    if (!candidateTarget) continue

    const primaryMatch = mappedEntries.find(([mappedCol, target]) => target === candidateTarget && mappedCol !== otherHeader)
    if (!primaryMatch) continue

    const [primaryCol] = primaryMatch
    const primaryIsNested = getNestedHeaderParts(primaryCol, nestedColumnMeta).isNested
    if (!parts.isNested && !primaryIsNested) continue

    candidatePairs.push({
      primaryCol,
      secondaryCol: otherHeader,
      targetField: candidateTarget,
      targetLabel: getFieldLabel(candidateTarget, customFields),
    })
  }

  if (candidatePairs.length === 0) return []

  for (const pair of candidatePairs) {
    const key = `${pair.primaryCol}::${pair.secondaryCol}::${pair.targetField}`
    const sampleConflicts = []
    let conflictCount = 0

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const v1 = row[pair.primaryCol] !== undefined && row[pair.primaryCol] !== null ? String(row[pair.primaryCol]).trim() : ""
      const v2 = row[pair.secondaryCol] !== undefined && row[pair.secondaryCol] !== null ? String(row[pair.secondaryCol]).trim() : ""
      if (!v1 || !v2) continue

      const n1 = normalizeValueForConflictComparison(pair.targetField, v1)
      const n2 = normalizeValueForConflictComparison(pair.targetField, v2)
      if (n1 && n2 && n1 !== n2) {
        conflictCount++
        if (sampleConflicts.length < 5) {
          sampleConflicts.push({
            rowNumber: row.__rowNumber || i + 1,
            primaryValue: v1,
            secondaryValue: v2,
          })
        }
      }
    }

    if (conflictCount > 0) {
      conflictsByKey.set(key, {
        primaryColumn: pair.primaryCol,
        secondaryColumn: pair.secondaryCol,
        targetField: pair.targetField,
        targetLabel: pair.targetLabel,
        conflictRowCount: conflictCount,
        sampleConflicts,
      })
    }
  }

  return Array.from(conflictsByKey.values())
}

/**
 * Normalizes and validates status string using existing CRM canonical statuses and aliases.
 */
function normalizeLeadStatus(rawStatus) {
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === "") {
    return { valid: true, value: "New" }
  }
  const clean = String(rawStatus).trim()
  const mapped = STATUS_ALIASES[clean.toLowerCase()]
  if (mapped) {
    return { valid: true, value: mapped }
  }
  const allowed = ["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"]
  if (allowed.includes(clean)) {
    return { valid: true, value: clean }
  }
  return {
    valid: false,
    error: `Invalid status '${clean}'. Allowed: ${allowed.join(", ")}`,
  }
}

function sanitizeCustomFieldKeySet(customFields = []) {
  const map = new Map()
  for (const cf of customFields || []) {
    if (cf && cf.name) {
      map.set(`customField:${cf.name}`, cf)
    }
  }
  return map
}

function validateAndSanitizeMapping(mapping = {}, customFields = []) {
  const allowedTargets = new Set(SUPPORTED_LEAD_FIELDS.map((f) => f.key))
  const cfMap = sanitizeCustomFieldKeySet(customFields)
  const cleanMapping = {}
  const usedTargets = new Set()

  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    throw createImportError("Column mapping must be a valid object.", 400, "INVALID_MAPPING")
  }

  for (const [columnName, targetField] of Object.entries(mapping)) {
    const cleanTarget = typeof targetField === "string" ? targetField.trim() : ""
    if (!cleanTarget) continue

    if (!allowedTargets.has(cleanTarget) && !cfMap.has(cleanTarget)) {
      throw createImportError(`Unsupported target field '${cleanTarget}' in mapping.`, 400, "UNSUPPORTED_FIELD")
    }
    if (usedTargets.has(cleanTarget)) {
      throw createImportError(`Multiple columns cannot map to the same field '${cleanTarget}'.`, 400, "DUPLICATE_MAPPING")
    }
    cleanMapping[columnName] = cleanTarget
    usedTargets.add(cleanTarget)
  }

  return {
    cleanMapping,
    mappedFields: Array.from(usedTargets),
  }
}

/**
 * Re-parses raw JSON container columns present on `rawRow` on the server so preview and execute
 * apply identical extraction/validation rules and never trust tampered client-extracted fields.
 */
function resolveRowDataFromContainers(rawRow = {}, cleanMapping = {}, options = {}) {
  const customFields = options.customFields || []
  const containerColumnsPresent = new Map() // containerCol -> { parsed, flat }
  const errors = []
  const warnings = []

  const getContainerResult = (containerCol) => {
    if (containerColumnsPresent.has(containerCol)) {
      return containerColumnsPresent.get(containerCol)
    }
    const parsed = parseNestedJsonCell(rawRow[containerCol])
    const flat = parsed.status === "valid" ? flattenNestedObject(parsed.obj, containerCol) : {}
    const flatLower = {}
    for (const [fk, fv] of Object.entries(flat)) {
      const lowerKey = fk.toLowerCase()
      if (fv !== "" || flatLower[lowerKey] === undefined) {
        flatLower[lowerKey] = fv
      }
    }
    const entry = { parsed, flat, flatLower }
    containerColumnsPresent.set(containerCol, entry)
    return entry
  }

  const findContainerForMappedCol = (col) => {
    let searchFrom = col.length
    while (searchFrom > 0) {
      const dotIdx = col.lastIndexOf(".", searchFrom - 1)
      if (dotIdx <= 0) break
      const prefix = col.slice(0, dotIdx)
      if (Object.prototype.hasOwnProperty.call(rawRow, prefix)) {
        return prefix
      }
      searchFrom = dotIdx
    }
    return null
  }

  const resolvedValues = {}
  const reportedMalformedContainers = new Set()

  for (const col of Object.keys(cleanMapping)) {
    const containerCol = findContainerForMappedCol(col)
    if (containerCol) {
      const { parsed, flat, flatLower } = getContainerResult(containerCol)
      if (parsed.status === "scalar") {
        // Prefix column contains plain scalar text rather than JSON — preserve top-level cell
        resolvedValues[col] = rawRow[col]
        continue
      }
      if (parsed.status === "malformed") {
        if (!reportedMalformedContainers.has(containerCol)) {
          reportedMalformedContainers.add(containerCol)
          errors.push(`Column '${containerCol}' contains malformed JSON (${parsed.error || "invalid syntax"})`)
        }
        resolvedValues[col] = ""
        continue
      }
      if (parsed.status === "non_object") {
        if (!reportedMalformedContainers.has(containerCol)) {
          reportedMalformedContainers.add(containerCol)
          errors.push(`Column '${containerCol}' must contain a valid JSON object ({...})`)
        }
        resolvedValues[col] = ""
        continue
      }
      const lowerCol = col.toLowerCase()
      if (flat[col] !== undefined) {
        resolvedValues[col] = flat[col]
      } else if (flatLower[lowerCol] !== undefined) {
        resolvedValues[col] = flatLower[lowerCol]
      } else {
        resolvedValues[col] = ""
      }
    } else {
      resolvedValues[col] = rawRow[col]
    }
  }

  // Also scan any raw container columns on the row for conflicting sibling values (e.g. Email vs Data.Email)
  const potentialContainers = Object.keys(rawRow).filter((k) => {
    if (k === "__rowNumber" || cleanMapping[k]) return false
    const tok = normalizeHeaderToken(k)
    if (NESTED_JSON_COLUMN_TOKENS.has(tok)) return true
    if (!isMessageColumnToken(tok) && isPlainObject(rawRow[k])) return true
    return false
  })

  for (const containerCol of potentialContainers) {
    const { parsed, flat } = getContainerResult(containerCol)
    if (parsed.status !== "valid") continue

    for (const [childHeader, childVal] of Object.entries(flat)) {
      if (cleanMapping[childHeader]) continue
      const syntheticMeta = {
        [containerCol]: { isContainer: true },
        [childHeader]: { isNested: true, container: containerCol, path: childHeader.slice(containerCol.length + 1) },
      }
      const candidateTarget =
        matchExactFieldForHeader(childHeader, customFields, syntheticMeta) ||
        matchFuzzyFieldForHeader(childHeader, syntheticMeta)
      if (!candidateTarget) continue

      const mappedPair = Object.entries(cleanMapping).find(([, target]) => target === candidateTarget)
      if (!mappedPair) continue
      const [primaryCol] = mappedPair
      const primaryRaw = resolvedValues[primaryCol] !== undefined ? resolvedValues[primaryCol] : rawRow[primaryCol]
      const v1 = primaryRaw !== undefined && primaryRaw !== null ? String(primaryRaw).trim() : ""
      const v2 = childVal !== undefined && childVal !== null ? String(childVal).trim() : ""
      if (!v1 || !v2) continue

      const n1 = normalizeValueForConflictComparison(candidateTarget, v1, options.defaultCountry || "+91")
      const n2 = normalizeValueForConflictComparison(candidateTarget, v2, options.defaultCountry || "+91")
      if (n1 && n2 && n1 !== n2) {
        const label = getFieldLabel(candidateTarget, customFields)
        warnings.push(
          `Value conflict on ${label}: '${primaryCol}' ('${v1}') differs from '${childHeader}' ('${v2}') — using '${primaryCol}'`,
        )
      }
    }
  }

  return { resolvedValues, containerErrors: errors, warnings }
}

/**
 * Validates and transforms a single uploaded row according to Lead model & CRM rules.
 */
function validateAndNormalizeImportRow(rawRow = {}, cleanMapping = {}, options = {}) {
  const rowNumber = Number(rawRow.__rowNumber) || options.fallbackRowNumber || 1
  const defaultSource =
    typeof options.defaultSource === "string" && options.defaultSource.trim()
      ? options.defaultSource.trim()
      : "Bulk Import"
  const cfMap = sanitizeCustomFieldKeySet(options.customFields || [])

  const { resolvedValues, containerErrors, warnings } = resolveRowDataFromContainers(rawRow, cleanMapping, options)

  const extracted = {}
  const customFieldValues = []

  for (const [col, target] of Object.entries(cleanMapping)) {
    const rawVal = resolvedValues[col]
    const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : ""

    if (target.startsWith("customField:")) {
      const cfDef = cfMap.get(target)
      if (cfDef) {
        customFieldValues.push({ def: cfDef, value: strVal })
      }
    } else if (strVal !== "" || extracted[target] === undefined) {
      extracted[target] = strVal
    }
  }

  const errors = [...containerErrors]

  // 1. Name (Required, 2-100 chars matching Lead.js)
  const name = (extracted.name || "").trim()
  if (!name) {
    errors.push("Lead Name is required")
  } else if (name.length < 2) {
    errors.push("Lead Name must be at least 2 characters long")
  } else if (name.length > 100) {
    errors.push("Lead Name cannot exceed 100 characters")
  }

  // 2. Email validation (if provided)
  const email = (extracted.email || "").toLowerCase().trim()
  if (email && !EMAIL_REGEX.test(email)) {
    errors.push(`Invalid email format '${extracted.email}'`)
  }

  // 3. Phone validation & normalization (using existing phoneNormalizer.js; supports Meta "p:+..." prefix)
  const rawPhoneInput = (extracted.phone || "").trim()
  const phone = normalizeMetaPhoneInput(rawPhoneInput)
  let phoneNormalized = ""
  if (rawPhoneInput) {
    const hasInvalidAlpha = !phone || /[a-zA-Z]/.test(phone) || !PHONE_SYNTAX_REGEX.test(phone)
    phoneNormalized = hasInvalidAlpha ? "" : normalizePhoneE164(phone, options.defaultCountry || "+91")
    if (hasInvalidAlpha || !phoneNormalized || !isValidE164(phoneNormalized)) {
      errors.push(`Invalid phone format '${rawPhoneInput}'`)
    }
  }

  // Require at least one valid contact identity (email or phone)
  if (!email && !phone) {
    errors.push("Either Email or Phone number is required")
  }

  // 4. Alternate phone validation if provided
  const rawAltPhoneInput = (extracted.alternatePhone || "").trim()
  const alternatePhone = normalizeMetaPhoneInput(rawAltPhoneInput)
  if (rawAltPhoneInput) {
    const altHasAlpha = !alternatePhone || /[a-zA-Z]/.test(alternatePhone) || !PHONE_SYNTAX_REGEX.test(alternatePhone)
    const altNorm = altHasAlpha ? "" : normalizePhoneE164(alternatePhone, options.defaultCountry || "+91")
    if (altHasAlpha || !altNorm || !isValidE164(altNorm)) {
      errors.push(`Invalid alternate phone format '${rawAltPhoneInput}'`)
    }
  }

  // 5. Status validation & alias mapping
  const statusCheck = normalizeLeadStatus(extracted.status)
  if (!statusCheck.valid) {
    errors.push(statusCheck.error)
  }
  const status = statusCheck.valid ? statusCheck.value : "New"

  // 6. Deal amount validation
  let expectedDealAmount = 0
  if (extracted.expectedDealAmount !== undefined && extracted.expectedDealAmount !== "") {
    const numStr = extracted.expectedDealAmount.replace(/[,$\s₹]/g, "")
    const parsedAmt = Number(numStr)
    if (!numStr || !Number.isFinite(parsedAmt) || parsedAmt < 0) {
      errors.push(`Expected deal amount must be a non-negative number ('${extracted.expectedDealAmount}')`)
    } else {
      expectedDealAmount = parsedAmt
    }
  }

  let closedWonAmount = null
  if (extracted.closedWonAmount !== undefined && extracted.closedWonAmount !== "") {
    const numStr = extracted.closedWonAmount.replace(/[,$\s₹]/g, "")
    const parsedWon = Number(numStr)
    if (!numStr || !Number.isFinite(parsedWon) || parsedWon < 0) {
      errors.push(`Closed won amount must be a valid non-negative number ('${extracted.closedWonAmount}')`)
    } else {
      closedWonAmount = parsedWon
    }
  }
  if (status === "Closed-Won" && !(closedWonAmount > 0)) {
    errors.push("Closed-Won leads require a positive Closed Won Amount")
  }

  // 7. Message length (matching Lead.js 2000 max)
  const message = (extracted.message || "").trim()
  if (message.length > 2000) {
    errors.push("Notes/Message cannot exceed 2000 characters")
  }

  // 8. Tags normalization
  const tags = extracted.tags
    ? extracted.tags
        .split(/[,;|]/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
    : []

  // 9. Active Custom Fields validation
  const customFields = []
  for (const item of customFieldValues) {
    const { def, value } = item
    if (def.required && !value) {
      errors.push(`Required custom field '${def.label}' is missing`)
      continue
    }
    if (!value) continue

    let coerced = value
    if (def.type === "number") {
      const n = Number(value)
      if (!Number.isFinite(n)) {
        errors.push(`Custom field '${def.label}' must be a number ('${value}')`)
        continue
      }
      coerced = n
    } else if (def.type === "email" && !EMAIL_REGEX.test(value)) {
      errors.push(`Custom field '${def.label}' must be a valid email ('${value}')`)
      continue
    } else if (def.type === "checkbox") {
      const lower = value.toLowerCase()
      coerced = lower === "true" || lower === "yes" || lower === "1"
    } else if (def.type === "date") {
      const dateCheck = parseAndValidateImportDate(value)
      if (!dateCheck.valid) {
        errors.push(`Custom field '${def.label}' must be a valid date or ISO 8601 timestamp ('${value}')`)
        continue
      }
      // Preserve original source timestamp & timezone offset verbatim (e.g. 2026-12-21T10:00:28+05:30)
      coerced = dateCheck.value
    } else if (def.type === "dropdown" && Array.isArray(def.options) && def.options.length > 0) {
      const match = def.options.find((opt) => opt.toLowerCase() === value.toLowerCase())
      if (!match) {
        errors.push(`Custom field '${def.label}' must be one of: ${def.options.join(", ")}`)
        continue
      }
      coerced = match
    } else if ((def.name === "meta_created_time" || def.name === "created_time") && value) {
      const dateCheck = parseAndValidateImportDate(value)
      if (!dateCheck.valid) {
        warnings.push(
          `Custom field '${def.label}' ('${value}') is not a recognized date or ISO 8601 timestamp — preserved as text`,
        )
      }
    }

    customFields.push({
      key: def.name,
      label: def.label,
      value: coerced,
      type: def.type || "text",
      order: def.order || 0,
    })
  }

  // Extract optional Meta Ads attribution values from mapped Custom Fields without mutating customFields or Lead.source
  const cfLookup = new Map()
  for (const cf of customFields) {
    const strVal = cf.value !== undefined && cf.value !== null ? String(cf.value).trim() : ""
    if (strVal !== "") {
      cfLookup.set(String(cf.key || "").toLowerCase(), strVal)
    }
  }
  const pickCf = (...keys) => {
    for (const k of keys) {
      if (cfLookup.has(k)) return cfLookup.get(k)
    }
    return ""
  }

  const metaLeadId = pickCf("meta_lead_id")
  const metaCreatedTime = pickCf("meta_created_time", "created_time")
  const metaAdId = pickCf("meta_ad_id", "ad_id")
  const metaAdName = pickCf("meta_ad_name", "ad_name")
  const metaAdsetId = pickCf("meta_adset_id", "adset_id")
  const metaAdsetName = pickCf("meta_adset_name", "adset_name")
  const metaCampaignId = pickCf("meta_campaign_id", "campaign_id")
  const metaCampaignName = pickCf("meta_campaign_name", "campaign_name")
  const metaFormId = pickCf("meta_form_id", "form_id")
  const metaFormName = pickCf("meta_form_name", "form_name")
  const metaPlatformRaw = pickCf("meta_platform", "platform")
  const metaIsOrganic = pickCf("is_organic", "meta_is_organic")

  const normPlatformLower = metaPlatformRaw.toLowerCase()
  const nativePlatform =
    normPlatformLower === "fb" || normPlatformLower === "facebook"
      ? "fb"
      : normPlatformLower === "ig" || normPlatformLower === "instagram"
      ? "ig"
      : ""

  const finalSource = (extracted.source || "").trim() || defaultSource

  const metaAttributionMetadata = {
    ...(metaLeadId ? { metaLeadId } : {}),
    ...(metaCreatedTime ? { metaCreatedTime } : {}),
    ...(metaAdId ? { adId: metaAdId } : {}),
    ...(metaAdName ? { adName: metaAdName, utmContent: metaAdName } : {}),
    ...(metaAdsetId ? { adsetId: metaAdsetId } : {}),
    ...(metaAdsetName ? { adsetName: metaAdsetName, utmTerm: metaAdsetName } : {}),
    ...(metaCampaignId ? { campaignId: metaCampaignId } : {}),
    ...(metaCampaignName ? { campaignName: metaCampaignName, utmCampaign: metaCampaignName } : {}),
    ...(metaFormId ? { formId: metaFormId, metaFormId } : {}),
    ...(metaFormName ? { formName: metaFormName } : {}),
    ...(metaPlatformRaw ? { platform: metaPlatformRaw } : {}),
    ...(metaIsOrganic ? { isOrganic: metaIsOrganic } : {}),
    ...(metaCampaignName || metaAdName || metaAdsetName || metaLeadId ? { utmSource: finalSource } : {}),
  }

  const normalizedPayload = {
    name,
    email,
    phone,
    phoneNormalized,
    alternatePhone,
    company: (extracted.company || "").trim(),
    city: (extracted.city || "").trim(),
    status,
    source: finalSource,
    expectedDealAmount,
    ...(closedWonAmount !== null ? { closedWonAmount } : {}),
    tags,
    message,
    ...(customFields.length > 0 ? { customFields } : {}),
    ...(metaAdId ? { adId: metaAdId } : {}),
    ...(metaAdName ? { adName: metaAdName, utm_content: metaAdName } : {}),
    ...(metaAdsetId ? { adsetId: metaAdsetId, adSetId: metaAdsetId } : {}),
    ...(metaAdsetName ? { adsetName: metaAdsetName, utm_term: metaAdsetName } : {}),
    ...(metaCampaignId ? { campaignId: metaCampaignId } : {}),
    ...(metaCampaignName ? { campaignName: metaCampaignName, utm_campaign: metaCampaignName } : {}),
    ...(metaFormId ? { metaFormId, formId: metaFormId } : {}),
    ...(nativePlatform ? { platform: nativePlatform } : {}),
    ...(Object.keys(metaAttributionMetadata).length > 0 ? { utm_source: finalSource } : {}),
  }

  return {
    rowNumber,
    valid: errors.length === 0,
    errors,
    warnings,
    payload: normalizedPayload,
    metaAttributionMetadata,
  }
}

/**
 * Strictly resolves tenantId, workspaceId, and mode from server-side authenticated session & tenantContext.
 * Never trusts client-supplied tenantId overrides or unauthorized workspaceIds.
 */
async function resolveImportScope(req, requestedWorkspaceId = null) {
  const { tenantId: effectiveTenantId, isSuperAdmin } = getEffectiveTenant(req)

  if (!req.user || (!effectiveTenantId && !isSuperAdmin)) {
    throw createImportError("Authentication required to import CRM leads.", 401, "AUTH_REQUIRED")
  }

  if (isSuperAdmin) {
    throw createImportError(
      "Access denied: Platform Super Admin is in audited read-only support mode and cannot import leads into tenant accounts.",
      403,
      "SUPERADMIN_READONLY_SUPPORT_MODE",
    )
  }

  // Never trust uploaded/body/header tenantId that disagrees with authenticated user.tenantId
  const userTenantId = req.user.tenantId ? String(req.user.tenantId).trim() : null
  if (!userTenantId) {
    throw createImportError("Authenticated user has no associated tenant account.", 403, "NO_TENANT_CONTEXT")
  }

  const claimedTenant =
    (typeof req.body?.tenantId === "string" && req.body.tenantId.trim()) ||
    (typeof req.query?.tenantId === "string" && req.query.tenantId.trim()) ||
    (typeof req.headers?.["x-tenant-id"] === "string" && req.headers["x-tenant-id"].trim()) ||
    null

  if (claimedTenant && claimedTenant !== userTenantId) {
    throw createImportError("Access denied: Cross-tenant lead import is prohibited.", 403, "CROSS_TENANT_FORBIDDEN")
  }

  const ctx = req.tenantContext || {
    tenantId: userTenantId,
    workspaceId: null,
    mode: "standalone",
    isOrgAdmin: req.user.role === "account_admin",
  }

  if (ctx.mode === "anonymous" || ctx.mode === "unassigned_review") {
    throw createImportError("Invalid tenant/workspace execution context for lead import.", 403, "INVALID_CONTEXT")
  }

  const cleanRequestedWs =
    typeof requestedWorkspaceId === "string" && requestedWorkspaceId.trim() && requestedWorkspaceId.trim() !== "all"
      ? requestedWorkspaceId.trim()
      : null

  // Mode A: Standalone Account — never auto-create or accept foreign workspaces
  if (ctx.mode === "standalone") {
    if (cleanRequestedWs) {
      throw createImportError(
        "Workspace assignment is unavailable in standalone account mode.",
        400,
        "STANDALONE_WORKSPACE_FORBIDDEN",
      )
    }
    return {
      tenantId: userTenantId,
      workspaceId: null,
      workspaceName: null,
      mode: "standalone",
    }
  }

  // Mode B: Single Workspace Context
  if (ctx.mode === "single_workspace") {
    if (ctx.workspaceRole === "viewer") {
      throw createImportError(
        "Access denied: Read-only workspace viewers cannot import leads.",
        403,
        "WORKSPACE_VIEWER_FORBIDDEN",
      )
    }

    const boundWsId = ctx.workspaceId ? ctx.workspaceId.toString() : null
    if (!boundWsId) {
      throw createImportError("Active workspace context is missing.", 403, "WORKSPACE_REQUIRED")
    }

    if (cleanRequestedWs && cleanRequestedWs !== boundWsId) {
      throw createImportError(
        "Cross-workspace import denied: Selected target workspace does not match your active workspace.",
        403,
        "CROSS_WORKSPACE_FORBIDDEN",
      )
    }

    return {
      tenantId: userTenantId,
      workspaceId: ctx.workspaceId,
      workspaceName: ctx.workspaceName || null,
      mode: "single_workspace",
    }
  }

  // Mode B: Organization Admin in "All Projects"
  if (ctx.mode === "authorized_all_workspaces") {
    if (req.user.role !== "account_admin") {
      throw createImportError(
        "Cross-workspace access requires Organization Administrator privileges.",
        403,
        "CROSS_WORKSPACE_DENIED",
      )
    }

    if (cleanRequestedWs) {
      if (!mongoose.Types.ObjectId.isValid(cleanRequestedWs)) {
        throw createImportError("Invalid target workspace identifier.", 400, "INVALID_WORKSPACE_ID")
      }

      const targetWs = await Workspace.findOne({
        _id: cleanRequestedWs,
        tenantId: userTenantId,
        status: "active",
      })
        .setOptions({ skipTenantFilter: true })
        .lean()

      if (!targetWs) {
        throw createImportError(
          "Target workspace not found, archived, or does not belong to your organization.",
          404,
          "WORKSPACE_NOT_FOUND",
        )
      }

      return {
        tenantId: userTenantId,
        workspaceId: targetWs._id,
        workspaceName: targetWs.name,
        mode: "single_workspace",
      }
    }

    // All Projects without specific workspace keeps workspaceId: null (unassigned review pool per existing All Projects rules)
    return {
      tenantId: userTenantId,
      workspaceId: null,
      workspaceName: null,
      mode: "authorized_all_workspaces",
    }
  }

  throw createImportError("Unsupported workspace mode for lead import.", 403, "INVALID_WORKSPACE_MODE")
}

async function fetchExistingDuplicateMaps({ tenantId, workspaceId, mode, emails = [], phones = [] }) {
  const cleanEmails = Array.from(new Set(emails.filter(Boolean)))
  const cleanPhones = Array.from(new Set(phones.filter(Boolean)))

  const existingEmailSet = new Set()
  const existingPhoneSet = new Set()

  if (cleanEmails.length === 0 && cleanPhones.length === 0) {
    return { existingEmailSet, existingPhoneSet }
  }

  const identityOr = []
  if (cleanEmails.length > 0) identityOr.push({ email: { $in: cleanEmails } })
  if (cleanPhones.length > 0) {
    identityOr.push({ phoneNormalized: { $in: cleanPhones } })
    identityOr.push({ phone: { $in: cleanPhones } })
  }

  const query = {
    tenantId,
    deletedAt: null,
    $or: identityOr,
  }

  if (mode === "single_workspace" && workspaceId) {
    query.workspaceId = workspaceId
  } else if (mode === "standalone") {
    query.$and = [{ $or: [{ workspaceId: null }, { workspaceId: { $exists: false } }] }]
  }
  // In authorized_all_workspaces with workspaceId: null, check across all tenant leads to prevent org duplicates

  const matches = await Lead.find(query)
    .setOptions({ skipTenantFilter: true })
    .select("email phone phoneNormalized")
    .lean()

  for (const doc of matches) {
    if (doc.email) existingEmailSet.add(String(doc.email).toLowerCase().trim())
    if (doc.phoneNormalized) existingPhoneSet.add(String(doc.phoneNormalized).trim())
    else if (doc.phone) {
      const norm = normalizePhoneE164(doc.phone)
      if (norm) existingPhoneSet.add(norm)
    }
  }

  return { existingEmailSet, existingPhoneSet }
}

/**
 * Validates rows and detects duplicates WITHOUT persisting anything to MongoDB.
 */
async function previewImportLeads({
  tenantId,
  workspaceId = null,
  mode = "standalone",
  rows = [],
  mapping = {},
  defaultSource = "Bulk Import",
  priorEmails = [],
  priorPhones = [],
}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw createImportError("No rows supplied for preview.", 400, "NO_ROWS")
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw createImportError(`Maximum ${MAX_IMPORT_ROWS} rows supported per preview request.`, 400, "ROW_LIMIT_EXCEEDED")
  }

  const customFields = await CustomField.find({ tenantId, status: "active" })
    .setOptions({ skipTenantFilter: true })
    .sort({ order: 1, createdAt: 1 })
    .lean()

  const { cleanMapping, mappedFields } = validateAndSanitizeMapping(mapping, customFields)

  if (!mappedFields.includes("name")) {
    throw createImportError("Lead Name column mapping is required before previewing.", 400, "MISSING_NAME_MAPPING")
  }
  if (!mappedFields.includes("email") && !mappedFields.includes("phone")) {
    throw createImportError("Map at least Email or Phone column before previewing.", 400, "MISSING_CONTACT_MAPPING")
  }

  const validatedRows = rows.map((row, idx) =>
    validateAndNormalizeImportRow(row, cleanMapping, {
      defaultSource,
      customFields,
      fallbackRowNumber: idx + 1,
    }),
  )

  const emailsToLookup = validatedRows.filter((r) => r.valid && r.payload.email).map((r) => r.payload.email)
  const phonesToLookup = validatedRows
    .filter((r) => r.valid && r.payload.phoneNormalized)
    .map((r) => r.payload.phoneNormalized)

  const { existingEmailSet, existingPhoneSet } = await fetchExistingDuplicateMaps({
    tenantId,
    workspaceId,
    mode,
    emails: emailsToLookup,
    phones: phonesToLookup,
  })

  const seenEmailsInFile = new Map((priorEmails || []).map((e) => [String(e).toLowerCase().trim(), "earlier batch"]))
  const seenPhonesInFile = new Map((priorPhones || []).map((p) => [String(p).trim(), "earlier batch"]))

  let validCount = 0
  let invalidCount = 0
  let duplicateCount = 0
  let warningCount = 0
  const previewRows = []
  const sampleValidLeads = []

  for (const vr of validatedRows) {
    const rowWarnings = Array.isArray(vr.warnings) ? vr.warnings : []
    if (rowWarnings.length > 0) warningCount++

    if (!vr.valid) {
      invalidCount++
      previewRows.push({
        rowNumber: vr.rowNumber,
        status: "invalid",
        reasons: vr.errors,
        reason: vr.errors.join("; "),
        warnings: rowWarnings,
        data: vr.payload,
      })
      continue
    }

    const { email, phoneNormalized } = vr.payload
    const dupReasons = []

    if (email && existingEmailSet.has(email)) {
      dupReasons.push(`Email '${email}' already exists in CRM`)
    } else if (email && seenEmailsInFile.has(email)) {
      dupReasons.push(`Duplicate email '${email}' within uploaded file (row ${seenEmailsInFile.get(email)})`)
    }

    if (phoneNormalized && existingPhoneSet.has(phoneNormalized)) {
      dupReasons.push(`Phone '${phoneNormalized}' already exists in CRM`)
    } else if (phoneNormalized && seenPhonesInFile.has(phoneNormalized)) {
      dupReasons.push(`Duplicate phone '${phoneNormalized}' within uploaded file (row ${seenPhonesInFile.get(phoneNormalized)})`)
    }

    if (dupReasons.length > 0) {
      duplicateCount++
      previewRows.push({
        rowNumber: vr.rowNumber,
        status: "duplicate",
        reasons: dupReasons,
        reason: dupReasons.join("; "),
        warnings: rowWarnings,
        data: vr.payload,
      })
      continue
    }

    if (email) seenEmailsInFile.set(email, vr.rowNumber)
    if (phoneNormalized) seenPhonesInFile.set(phoneNormalized, vr.rowNumber)

    validCount++
    if (sampleValidLeads.length < 10) {
      sampleValidLeads.push({
        rowNumber: vr.rowNumber,
        ...vr.payload,
      })
    }
    previewRows.push({
      rowNumber: vr.rowNumber,
      status: "valid",
      reasons: [],
      reason: "",
      warnings: rowWarnings,
      data: vr.payload,
    })
  }

  return {
    summary: {
      total: validatedRows.length,
      valid: validCount,
      invalid: invalidCount,
      duplicate: duplicateCount,
      skipped: duplicateCount,
      conflicts: warningCount,
    },
    mappedFields,
    rows: previewRows,
    sampleValidLeads,
  }
}

/**
 * Executes confirmed lead import safely through leadService.createOrMergeLead.
 * Re-validates on server, enforces tenant/workspace isolation, prevents duplicate overwrites,
 * supports retry idempotency via importBatchId, and isolates partial row failures.
 */
async function executeImportLeads({
  tenantId,
  workspaceId = null,
  mode = "standalone",
  rows = [],
  mapping = {},
  defaultSource = "Bulk Import",
  importBatchId = "",
  actor = null,
  fileName = "",
  req = null,
}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw createImportError("No rows provided to import.", 400, "NO_ROWS")
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw createImportError(`Maximum ${MAX_IMPORT_ROWS} rows allowed per import batch.`, 400, "ROW_LIMIT_EXCEEDED")
  }

  const cleanBatchId =
    typeof importBatchId === "string" && importBatchId.trim()
      ? importBatchId.trim().slice(0, 64)
      : `imp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

  const customFields = await CustomField.find({ tenantId, status: "active" })
    .setOptions({ skipTenantFilter: true })
    .sort({ order: 1, createdAt: 1 })
    .lean()

  const { cleanMapping, mappedFields } = validateAndSanitizeMapping(mapping, customFields)
  if (!mappedFields.includes("name")) {
    throw createImportError("Lead Name column mapping is required.", 400, "MISSING_NAME_MAPPING")
  }
  if (!mappedFields.includes("email") && !mappedFields.includes("phone")) {
    throw createImportError("Map at least Email or Phone column.", 400, "MISSING_CONTACT_MAPPING")
  }

  const WRITE_CONCURRENCY = 10

  // 1. Validate all rows synchronously & assign deterministic slots
  const validatedEntries = rows.map((rawRow, idx) => {
    const validation = validateAndNormalizeImportRow(rawRow, cleanMapping, {
      defaultSource,
      customFields,
      fallbackRowNumber: idx + 1,
    })
    return {
      idx,
      rowNum: validation.rowNumber,
      idempotencyKey: `import:${cleanBatchId}:row:${validation.rowNumber}`,
      validation,
    }
  })

  // 2. Single batch query for retry idempotency keys & existing tenant duplicates
  const validEntries = validatedEntries.filter((e) => e.validation.valid)
  const validIdempKeys = validEntries.map((e) => e.idempotencyKey)
  const validEmails = validEntries.map((e) => e.validation.payload.email).filter(Boolean)
  const validPhones = validEntries.map((e) => e.validation.payload.phoneNormalized).filter(Boolean)

  const [existingRetryDocs, dupMaps] = await Promise.all([
    validIdempKeys.length > 0
      ? Lead.find({ tenantId, "metadata.idempotencyKey": { $in: validIdempKeys } })
          .setOptions({ skipTenantFilter: true })
          .select("_id metadata.idempotencyKey")
          .lean()
      : [],
    fetchExistingDuplicateMaps({
      tenantId,
      workspaceId,
      mode: mode === "authorized_all_workspaces" && !workspaceId ? "authorized_all_workspaces" : mode,
      emails: validEmails,
      phones: validPhones,
    }),
  ])

  const retryByKey = new Map()
  for (const doc of existingRetryDocs) {
    const k = doc?.metadata?.idempotencyKey
    if (k) retryByKey.set(k, doc._id.toString())
  }
  const { existingEmailSet, existingPhoneSet } = dupMaps

  const results = new Array(rows.length)
  const errors = []
  let importedCount = 0
  let duplicateCount = 0
  let skippedCount = 0
  let failedCount = 0

  // 3. Synchronously resolve invalid, retry-skipped, existing-duplicate, and in-batch duplicate rows
  const seenEmailsInBatch = new Set()
  const seenPhonesInBatch = new Set()
  const readyToInsert = []

  for (const entry of validatedEntries) {
    const { idx, rowNum, idempotencyKey, validation } = entry

    if (!validation.valid) {
      failedCount++
      const reason = validation.errors.join("; ")
      const errItem = {
        rowNumber: rowNum,
        outcome: "failed",
        name: validation.payload.name || "",
        email: validation.payload.email || "",
        phone: validation.payload.phone || "",
        reason,
      }
      errors.push(errItem)
      results[idx] = errItem
      continue
    }

    const existingRetryLeadId = retryByKey.get(idempotencyKey)
    if (existingRetryLeadId) {
      skippedCount++
      results[idx] = {
        rowNumber: rowNum,
        outcome: "skipped",
        name: validation.payload.name,
        email: validation.payload.email,
        phone: validation.payload.phone,
        leadId: existingRetryLeadId,
        reason: "Already imported in previous attempt (retry prevented duplicate)",
      }
      continue
    }

    const { email, phoneNormalized } = validation.payload
    const isDbDup =
      (email && existingEmailSet.has(email)) || (phoneNormalized && existingPhoneSet.has(phoneNormalized))
    const isFileDup =
      (email && seenEmailsInBatch.has(email)) || (phoneNormalized && seenPhonesInBatch.has(phoneNormalized))

    if (isDbDup || isFileDup) {
      duplicateCount++
      skippedCount++
      const dupItem = {
        rowNumber: rowNum,
        outcome: "duplicate",
        name: validation.payload.name,
        email: validation.payload.email,
        phone: validation.payload.phone,
        reason: isDbDup
          ? "A lead with this email or phone number already exists"
          : "Duplicate email or phone within uploaded batch",
      }
      errors.push(dupItem)
      results[idx] = dupItem
      continue
    }

    if (email) seenEmailsInBatch.add(email)
    if (phoneNormalized) seenPhonesInBatch.add(phoneNormalized)
    readyToInsert.push(entry)
  }

  const runContext = {
    tenantId,
    workspaceId: workspaceId || null,
    mode,
    isSuperAdmin: false,
    userId: actor?._id || actor?.id || null,
    userRole: actor?.role || null,
    userEmail: actor?.email || null,
  }

  // 4. Insert distinct valid leads via shared LeadService in bounded concurrent slices
  await runWithTenantContext(runContext, async () => {
    for (let i = 0; i < readyToInsert.length; i += WRITE_CONCURRENCY) {
      const slice = readyToInsert.slice(i, i + WRITE_CONCURRENCY)
      await Promise.all(
        slice.map(async ({ idx, rowNum, idempotencyKey, validation }) => {
          try {
            const createRes = await leadService.createOrMergeLead({
              tenantId,
              source: validation.payload.source,
              payload: {
                ...validation.payload,
                workspaceId: workspaceId || null,
                metadata: {
                  ...(validation.metaAttributionMetadata || {}),
                  importBatchId: cleanBatchId,
                  importFileName: fileName ? String(fileName).slice(0, 120) : "",
                  idempotencyKey,
                  importedBy: actor?.id || actor?._id?.toString() || null,
                  importedAt: new Date().toISOString(),
                },
              },
              options: {
                duplicateHandling: "reject",
              },
              actor,
            })

            if (createRes.action === "duplicate_rejected") {
              duplicateCount++
              skippedCount++
              const dupItem = {
                rowNumber: rowNum,
                outcome: "duplicate",
                name: validation.payload.name,
                email: validation.payload.email,
                phone: validation.payload.phone,
                leadId: createRes.lead?._id ? createRes.lead._id.toString() : null,
                reason: createRes.reason || "Lead with this email or phone already exists",
              }
              errors.push(dupItem)
              results[idx] = dupItem
              return
            }

            const savedLead = createRes.lead
            if (
              savedLead &&
              (validation.payload.expectedDealAmount > 0 ||
                (validation.payload.status === "Closed-Won" && validation.payload.closedWonAmount > 0))
            ) {
              const updateFields = {}
              if (validation.payload.expectedDealAmount > 0) {
                updateFields.expectedDealAmount = validation.payload.expectedDealAmount
              }
              if (validation.payload.status === "Closed-Won" && validation.payload.closedWonAmount > 0) {
                updateFields.closedWonAmount = validation.payload.closedWonAmount
                updateFields.dealStatus = "Won"
                updateFields.closedBy = actor?._id || actor?.id || null
                updateFields.closedByName = actor?.name || actor?.email || "Bulk Import"
                updateFields.closedAt = new Date()
              }
              await Lead.updateOne({ _id: savedLead._id, tenantId }, { $set: updateFields }).setOptions({
                skipTenantFilter: true,
              })
            }

            importedCount++
            results[idx] = {
              rowNumber: rowNum,
              outcome: "imported",
              name: validation.payload.name,
              email: validation.payload.email,
              phone: validation.payload.phone,
              leadId: savedLead?._id ? savedLead._id.toString() : null,
            }
          } catch (rowErr) {
            if (rowErr?.code === 11000 && rowErr?.message?.includes("idempotencyKey")) {
              skippedCount++
              results[idx] = {
                rowNumber: rowNum,
                outcome: "skipped",
                name: validation.payload.name,
                email: validation.payload.email,
                phone: validation.payload.phone,
                reason: "Already imported in previous attempt (retry prevented duplicate)",
              }
              return
            }

            failedCount++
            const errItem = {
              rowNumber: rowNum,
              outcome: "failed",
              name: validation.payload.name,
              email: validation.payload.email,
              phone: validation.payload.phone,
              reason: rowErr?.message || "Unexpected error saving lead record",
            }
            errors.push(errItem)
            results[idx] = errItem
          }
        }),
      )
    }
  })

  try {
    await audit.log({
      tenantId,
      actor,
      action: "lead.import",
      entity: "lead",
      summary: `Bulk imported ${importedCount} lead(s) (${duplicateCount} duplicate, ${failedCount} failed, ${skippedCount} skipped)`,
      details: {
        importBatchId: cleanBatchId,
        fileName: fileName ? String(fileName).slice(0, 120) : "",
        workspaceId: workspaceId ? workspaceId.toString() : null,
        mode,
        totalRows: rows.length,
        importedCount,
        duplicateCount,
        skippedCount,
        failedCount,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("[LeadImportService] Audit log error:", auditErr.message)
  }

  return {
    importBatchId: cleanBatchId,
    summary: {
      total: rows.length,
      imported: importedCount,
      skipped: skippedCount,
      duplicate: duplicateCount,
      failed: failedCount,
    },
    results,
    errors,
  }
}

/**
 * Safely creates one or multiple tenant-scoped CustomField definitions from unmapped CSV headers
 * ONLY on explicit user action. Handles key length (<=50), label length (<=100), Unicode normalization,
 * deterministic key collision suffixing without overwriting/renaming existing fields, and Mongo 11000 races.
 */
async function createImportCustomFields({ tenantId, items = [], actor = null, req = null }) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw createImportError("Tenant context is required to create custom fields.", 403, "NO_TENANT_CONTEXT")
  }
  const cleanTenantId = tenantId.trim()

  if (!Array.isArray(items) || items.length === 0) {
    throw createImportError("At least one column definition is required to create custom fields.", 400, "NO_FIELDS")
  }
  if (items.length > 50) {
    throw createImportError("Cannot create more than 50 custom fields in a single request.", 400, "TOO_MANY_FIELDS")
  }

  const existingAll = await CustomField.find({ tenantId: cleanTenantId })
    .setOptions({ skipTenantFilter: true })
    .sort({ order: 1, createdAt: 1 })
    .lean()

  const occupiedKeys = new Set(
    existingAll.map((cf) => String(cf.name || "").toLowerCase().trim()).filter(Boolean),
  )

  let nextOrder = existingAll.reduce((maxVal, cf) => Math.max(maxVal, Number(cf?.order) || 0), 0)
  const created = []

  for (const item of items) {
    const rawHeader = typeof item?.header === "string" ? item.header.trim() : ""
    const rawLabel = typeof item?.label === "string" && item.label.trim() ? item.label.trim() : rawHeader
    const rawKeyInput = typeof item?.name === "string" && item.name.trim() ? item.name.trim() : ""

    if (!rawLabel && !rawHeader) {
      throw createImportError("Each custom field requires a column header or label.", 400, "INVALID_LABEL")
    }

    // Preserve explicit custom label typed by user ONLY when distinct from raw header (or when no rawHeader exists)
    const explicitLabel = typeof item?.label === "string" ? item.label.trim() : ""
    let cleanLabel = rawHeader
      ? normalizeCsvHeaderLabel(rawHeader)
      : normalizeCsvHeaderLabel(explicitLabel)
    if (explicitLabel.length >= 2 && explicitLabel !== rawHeader) {
      cleanLabel = explicitLabel.replace(/\s+/g, " ")
      if (cleanLabel.length > 100) {
        const clipped = cleanLabel.slice(0, 100)
        const lastSpace = clipped.lastIndexOf(" ")
        cleanLabel = (lastSpace >= 40 ? clipped.slice(0, lastSpace) : clipped).trim()
      }
    }
    if (cleanLabel.length < 2) {
      cleanLabel = "Custom Field"
    }

    const baseKey = rawKeyInput
      ? clampKeyToMax50(rawKeyInput, `${rawHeader}:${cleanLabel}`)
      : normalizeCsvHeaderKey(rawHeader || cleanLabel, cleanLabel)

    const requestedType = typeof item?.type === "string" && ALLOWED_FIELD_TYPES.includes(item.type) ? item.type : "text"
    const type = requestedType === "dropdown" ? "text" : requestedType // Default/safe import type without missing options

    let savedDoc = null
    let lastRaceErr = null
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidateKey = resolveUniqueCustomFieldKey(baseKey, occupiedKeys, `${rawHeader}:${cleanLabel}:${attempt}`)
      occupiedKeys.add(candidateKey)
      nextOrder += 1

      try {
        const doc = new CustomField({
          tenantId: cleanTenantId,
          name: candidateKey,
          label: cleanLabel,
          type,
          options: [],
          required: false,
          placeholder: "",
          defaultValue: "",
          description: rawHeader ? `Created from CSV column '${rawHeader.slice(0, 160)}'` : "Created during lead import",
          order: nextOrder,
          status: "active",
          createdBy: actor?._id || actor?.id || null,
        })
        savedDoc = await doc.save()
        break
      } catch (saveErr) {
        if (saveErr?.code === 11000) {
          lastRaceErr = saveErr
          // Another concurrent request grabbed this key; refresh occupiedKeys from DB and pick next suffix
          const refreshed = await CustomField.find({ tenantId: cleanTenantId })
            .setOptions({ skipTenantFilter: true })
            .select("name")
            .lean()
          refreshed.forEach((cf) => {
            if (cf?.name) occupiedKeys.add(String(cf.name).toLowerCase().trim())
          })
          continue
        }
        throw saveErr
      }
    }

    if (!savedDoc) {
      throw lastRaceErr || createImportError("Failed to allocate unique custom field key after retries.", 409, "KEY_COLLISION")
    }

    created.push({
      _id: savedDoc._id.toString(),
      key: `customField:${savedDoc.name}`,
      name: savedDoc.name,
      label: savedDoc.label,
      type: savedDoc.type,
      options: savedDoc.options || [],
      required: Boolean(savedDoc.required),
      order: savedDoc.order,
      sourceHeader: rawHeader,
    })
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor,
      action: "custom_field.import_create",
      entity: "custom_field",
      summary: `Created ${created.length} custom field(s) during lead import`,
      details: {
        createdKeys: created.map((c) => c.name),
      },
      req,
    })
  } catch (auditErr) {
    console.warn("[LeadImportService] Audit log notice on import custom field creation:", auditErr.message)
  }

  const allActive = await CustomField.find({ tenantId: cleanTenantId, status: "active" })
    .setOptions({ skipTenantFilter: true })
    .sort({ order: 1, createdAt: 1 })
    .select("name label type options required order")
    .lean()

  return {
    created,
    customFields: allActive.map((cf) => ({
      key: `customField:${cf.name}`,
      name: cf.name,
      label: cf.label,
      type: cf.type,
      options: cf.options || [],
      required: Boolean(cf.required),
      order: cf.order || 0,
    })),
  }
}

module.exports = {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  SUPPORTED_LEAD_FIELDS,
  decodeCsvBuffer,
  parseAndValidateImportDate,
  normalizeMetaPhoneInput,
  normalizeCsvHeaderLabel,
  normalizeCsvHeaderKey,
  resolveUniqueCustomFieldKey,
  suggestCustomFieldDefinition,
  suggestColumnSuggestions,
  createImportCustomFields,
  parseLeadImportFile,
  parseNestedJsonCell,
  expandNestedJsonColumns,
  suggestColumnMapping,
  detectNestedFieldConflicts,
  validateAndSanitizeMapping,
  validateAndNormalizeImportRow,
  normalizeLeadStatus,
  resolveImportScope,
  previewImportLeads,
  executeImportLeads,
}
