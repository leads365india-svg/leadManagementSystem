/**
 * AI Callback Intent & Natural Language Date-Time Extraction Utility
 * 
 * Extracts and calculates exact callback dates and times from natural-language
 * expressions in Hindi, English, and Hinglish relative to the call timestamp
 * and customer/tenant timezone (default: Asia/Kolkata).
 */

const DEFAULT_TIMEZONE = "Asia/Kolkata"

// Hindi and Hinglish number words
const HINDI_NUMBER_WORDS = {
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  paanch: 5,
  panch: 5,
  paach: 5,
  che: 6,
  chhe: 6,
  chhah: 6,
  saat: 7,
  sat: 7,
  aath: 8,
  ath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  gyara: 11,
  barah: 12,
  bara: 12,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  एक: 1,
  दो: 2,
  तीन: 3,
  चार: 4,
  पांच: 5,
  पाँच: 5,
  छह: 6,
  सात: 7,
  आठ: 8,
  नौ: 9,
  दस: 10,
  ग्यारह: 11,
  बारह: 12,
}

// Day of week mapping
const DAYS_OF_WEEK = {
  sunday: 0,
  sun: 0,
  ravivar: 0,
  itwar: 0,
  रविवार: 0,
  इतवार: 0,
  monday: 1,
  mon: 1,
  somvar: 1,
  somwar: 1,
  सोमवार: 1,
  tuesday: 2,
  tue: 2,
  mangalvar: 2,
  mangalwar: 2,
  मंगलवार: 2,
  wednesday: 3,
  wed: 3,
  budhvar: 3,
  budhwar: 3,
  बुधवार: 3,
  thursday: 4,
  thu: 4,
  guruvar: 4,
  guruwar: 4,
  veervar: 4,
  गुरुवार: 4,
  वीरवार: 4,
  friday: 5,
  fri: 5,
  shukravar: 5,
  shukrawar: 5,
  शुक्रवार: 5,
  saturday: 6,
  sat: 6,
  shanivar: 6,
  shaniwar: 6,
  शनिवार: 6,
}

// Regex patterns indicating callback desire
const CALLBACK_INTENT_PATTERNS = [
  /call\s*(?:me\s*)?(?:back|again)/i,
  /callback/i,
  /phone\s*karna/i,
  /call\s*karna/i,
  /baat\s*karna/i,
  /baat\s*karte\s*hain/i,
  /contact\s*(?:me\s*)?(?:later|tomorrow)/i,
  /reach\s*out/i,
  /connect\s*later/i,
  /phir\s*se\s*call/i,
  /baad\s*mein\s*call/i,
  /baad\s*me\s*call/i,
  /wapis\s*call/i,
  /call\s*(?:karunga|karta\s*hu|karenge)/i,
  /कॉल\s*(?:करता|करूंगा|करूंगी|करेंगे|करना|कर\s*लेना)/i,
  /वापस\s*कॉल/i,
  /फोन\s*करना/i,
  /बात\s*(?:करते\s*हैं|करना|करेंगे)/i,
  /कल.*?कॉल/i,
]

/**
 * Gets date components in a specific IANA timezone
 */
function getZonedDateParts(dateObj, timezone = DEFAULT_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hour12: false,
    weekday: "long",
  })

  const parts = formatter.formatToParts(dateObj)
  const map = {}
  for (const p of parts) {
    map[p.type] = p.value
  }

  return {
    year: Number(map.year),
    month: Number(map.month), // 1-12
    day: Number(map.day),
    hour: Number(map.hour === "24" ? 0 : map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: map.weekday.toLowerCase(),
  }
}

/**
 * Constructs a UTC Date object representing a specific local date/time in the specified timezone
 */
function createZonedDate({ year, month, day, hour = 10, minute = 0, second = 0 }, timezone = DEFAULT_TIMEZONE) {
  // ISO format string for local time
  const pad = (n) => String(n).padStart(2, "0")
  const localIso = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`

  // Use Intl to compute offset
  // We approximate using UTC then adjust by timezone offset
  const testUtc = new Date(`${localIso}Z`)
  const zonedParts = getZonedDateParts(testUtc, timezone)

  // Difference between target local time and the zoned parts computed from testUtc
  const targetEpoch = Date.UTC(year, month - 1, day, hour, minute, second)
  const computedZonedEpoch = Date.UTC(
    zonedParts.year,
    zonedParts.month - 1,
    zonedParts.day,
    zonedParts.hour,
    zonedParts.minute,
    zonedParts.second
  )

  const diffMs = targetEpoch - computedZonedEpoch
  return new Date(testUtc.getTime() + diffMs)
}

/**
 * Formats a Date/timestamp as an IST ISO-8601 string (`YYYY-MM-DDTHH:mm:ss+05:30`).
 */
function formatDateToISTIso(dateInput, timezone = DEFAULT_TIMEZONE) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput)
  if (isNaN(d.getTime())) return null
  const p = getZonedDateParts(d, timezone)
  const pad = (n) => String(n).padStart(2, "0")
  const offset = timezone === "Asia/Kolkata" ? "+05:30" : "+05:30"
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${offset}`
}

/**
 * Formats the exact call timestamp in IST with day-of-week for LLM prompt anchoring.
 * Example: "Monday, 14 December 2026, 05:36 PM (2026-12-14T17:36:00+05:30)"
 */
function formatCallDateTimeIST(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date()
  const safeDate = isNaN(d.getTime()) ? new Date() : d
  const isoIST = formatDateToISTIso(safeDate, DEFAULT_TIMEZONE)
  try {
    const weekday = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIMEZONE, weekday: "long" }).format(safeDate)
    const day = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIMEZONE, day: "2-digit" }).format(safeDate)
    const month = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIMEZONE, month: "long" }).format(safeDate)
    const year = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIMEZONE, year: "numeric" }).format(safeDate)
    const time12 = new Intl.DateTimeFormat("en-US", {
      timeZone: DEFAULT_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(safeDate)
    return {
      formatted: `${weekday}, ${day} ${month} ${year}, ${time12} (${isoIST})`,
      isoIST,
      date: safeDate,
    }
  } catch (_) {
    return {
      formatted: isoIST || safeDate.toISOString(),
      isoIST: isoIST || safeDate.toISOString(),
      date: safeDate,
    }
  }
}

/**
 * Safely parses a follow-up ISO-8601 date/time string preserving its `+05:30` IST offset.
 * If a naive ISO string without timezone suffix is supplied (e.g. "2026-12-15T16:00:00"),
 * appends "+05:30" so it is NEVER misinterpreted as UTC on Render/Linux servers.
 */
function parseFollowUpISOString(input) {
  if (!input) return null
  if (input instanceof Date) {
    if (isNaN(input.getTime())) return null
    return { date: input, isoIST: formatDateToISTIso(input, DEFAULT_TIMEZONE) }
  }
  const raw = String(input).trim()
  if (!raw) return null

  let normalized = raw
  // Normalize space separator "YYYY-MM-DD HH:mm(:ss)?" -> "YYYY-MM-DDTHH:mm:ss"
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(normalized)) {
    normalized = normalized.replace(/\s+/, "T")
  }
  // Date-only "YYYY-MM-DD" -> default 11:00:00+05:30
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    normalized = `${normalized}T11:00:00+05:30`
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)) {
    normalized = `${normalized}:00+05:30`
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(normalized)) {
    normalized = `${normalized}+05:30`
  }

  const parsed = new Date(normalized)
  if (isNaN(parsed.getTime())) return null
  return {
    date: parsed,
    isoIST: formatDateToISTIso(parsed, DEFAULT_TIMEZONE),
  }
}

/**
 * Resolves the best reference call timestamp from a Call document or object.
 * Prioritizes mobile epoch startTimeMs over startTime/startedAt/createdAt.
 */
function resolveCallReferenceTimestamp(call) {
  if (!call || typeof call !== "object") return new Date()
  const candidates = [call.startTimeMs, call.startTime, call.startedAt, call.createdAt]
  for (const c of candidates) {
    if (c === null || c === undefined || c === "") continue
    const d = new Date(c)
    if (!isNaN(d.getTime())) return d
  }
  return new Date()
}

function normalizeLangCode(lang) {
  if (!lang) return "en"
  const l = String(lang).toLowerCase()
  if (l === "hi" || l.includes("hindi")) return "hi"
  if (l.includes("hing")) return "hinglish"
  return "en"
}

/**
 * Parses natural language callback expressions from transcript text
 * 
 * @param {string} text - Transcript or customer message text
 * @param {Object} options
 * @param {Date|number} [options.referenceTimestamp] - Call start time (defaults to Date.now())
 * @param {string} [options.timezone] - IANA timezone (defaults to Asia/Kolkata)
 * @returns {Object} Extracted callback details
 */
function extractCallbackIntent(text = "", options = {}) {
  if (!text || typeof text !== "string") {
    return { callbackRequested: false }
  }

  const referenceDate = options.referenceTimestamp ? new Date(options.referenceTimestamp) : new Date()
  const timezone = options.timezone || DEFAULT_TIMEZONE
  const lower = text.toLowerCase().trim()

  // 1. Check if callback intent exists
  const hasCallbackIntent = CALLBACK_INTENT_PATTERNS.some((p) => p.test(lower))
  const mentionsTime = /(?:kal|parso|parson|aaj|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|somvar|mangalwar|budhwar|guruwar|veervar|shukrawar|shaniwar|ravivar|baje|am|pm|subah|shaam|sham|dopahar|dophar|raat|after\s*lunch|minutes?|mins?|ghante?|ghanta|hours?|hrs?|कल|परसों|परसो|आज|बजे|सुबह|दोपहर|शाम|रात|\d{1,2}:\d{2})/i.test(lower)
  const hasFutureAction = /(?:call|phone|baat|connect|ring|speak|talk|reach|schedule|follow\s*up|followup|demo|meeting|कॉल|फोन|बात|कनेक्ट|फ्री|मिलते|आऊंगा|करूंगा|करूंगी|करेंगे|करना)/i.test(lower)

  if (!hasCallbackIntent && !(mentionsTime && hasFutureAction)) {
    return {
      callbackRequested: false,
      followUpRequired: false,
      followUpDateTimeISO: null,
      followUpTimeExplicit: false,
      followUpRawPhrase: "",
    }
  }

  // 2. Detect language
  let language = "English"
  if (/[\u0900-\u097F]/.test(text)) {
    language = "Hindi"
  } else if (/(?:karna|karein|baat|subah|shaam|sham|dopahar|dophar|raat|baje|parso|aaj|kal|hum|aap|mera|meri|hai|nahi|thik|theek|baad)/i.test(lower)) {
    language = "Hinglish"
  }

  // Current components in target timezone
  const refParts = getZonedDateParts(referenceDate, timezone)

  let targetDayOffset = 0 // 0 = today, 1 = tomorrow, 2 = day after tomorrow
  let hasExplicitDayReference = false
  let targetWeekday = null
  let relativeMinutes = null
  let isRelativeOffset = false
  let rawPhraseMatch = ""

  // Determine target date offset
  if (/\b(?:parso|parson|day\s*after\s*tomorrow)\b/i.test(lower) || /परसों|परसो/.test(lower)) {
    targetDayOffset = 2
    hasExplicitDayReference = true
  } else if (/\b(?:kal|tomorrow)\b/i.test(lower) || /कल/.test(lower)) {
    targetDayOffset = 1
    hasExplicitDayReference = true
  } else if (/\b(?:aaj|today)\b/i.test(lower) || /आज/.test(lower)) {
    targetDayOffset = 0
    hasExplicitDayReference = true
  } else {
    // Check for days of week
    for (const [dayName, dayIndex] of Object.entries(DAYS_OF_WEEK)) {
      const regex = new RegExp(`\\b(?:next\\s+)?${dayName}\\b`, "i")
      if (regex.test(lower)) {
        targetWeekday = dayIndex
        hasExplicitDayReference = true
        break
      }
    }
  }

  // Check for relative time like "30 minutes baad", "after 1 hour", "in 2 hours", "2 ghante baad", "aadhe ghante baad"
  const relUnitPattern = "(?:minute|minutes|min|mins|ghanta|ghante|ghanto|hour|hours|hr|hrs|मिनट|घंटा|घंटे)"
  const relAfterMatch = lower.match(new RegExp(`(\\d+|aadhe|adhe|aadha|adha|half|ek|do|teen|char|paanch|panch|che|chhe|one|two|three|four|five|six)\\s*${relUnitPattern}\\s*(?:baad|ke\\s*baad|me|mein|after|later|बाद|में)\\b`, "i"))
  const relBeforeMatch = lower.match(new RegExp(`\\b(?:after|in)\\s+(\\d+|half\\s+an?|a|an|one|two|three|four|five|six)\\s*${relUnitPattern}\\b`, "i"))
  const relMinMatch = relAfterMatch || relBeforeMatch
  if (relMinMatch) {
    rawPhraseMatch = relMinMatch[0].trim()
    const rawVal = relMinMatch[1].toLowerCase().trim()
    const isHours = /(?:ghanta|ghante|ghanto|hour|hours|hr|hrs|घंटा|घंटे)/i.test(relMinMatch[0])
    if (rawVal.startsWith("aadh") || rawVal.startsWith("half")) {
      relativeMinutes = isHours ? 30 : 30
      isRelativeOffset = true
    } else if (rawVal === "a" || rawVal === "an") {
      relativeMinutes = isHours ? 60 : 1
      isRelativeOffset = true
    } else {
      const qty = HINDI_NUMBER_WORDS[rawVal] || Number(rawVal) || 1
      relativeMinutes = isHours ? qty * 60 : qty
      isRelativeOffset = true
    }
  }

  // Default ONLY when a day/date is mentioned with NO clock time and NO time-of-day: 11:00:00+05:30
  let targetHour = 11
  let targetMinute = 0
  let precision = "APPROXIMATE"
  let followUpTimeExplicit = false

  if (isRelativeOffset && relativeMinutes !== null) {
    // Relative calculation from referenceDate
    const exactTarget = new Date(referenceDate.getTime() + relativeMinutes * 60 * 1000)
    const exactIsoIST = formatDateToISTIso(exactTarget, timezone)
    precision = "EXACT"
    followUpTimeExplicit = true

    const voiceConfirmation = generateVoiceConfirmation({
      dateObj: exactTarget,
      language,
      timezone,
      isRelative: true,
      relativeMinutes,
    })

    const directionInfo = extractCallbackDirection(text, options.segments)

    return {
      callbackRequested: true,
      requestedCallbackDateTime: exactIsoIST,
      followUpRequired: true,
      followUpDateTimeISO: exactIsoIST,
      followUpTimeExplicit: true,
      followUpRawPhrase: rawPhraseMatch,
      callbackTimezone: timezone,
      callbackTimePrecision: precision,
      callbackReason: extractCallbackReason(lower),
      callbackLanguage: normalizeLangCode(language),
      voiceConfirmation,
      callbackDirection: directionInfo.direction,
      taskAction: directionInfo.taskAction,
      directionDescription: directionInfo.description,
    }
  }

  // Parse hour and minute with local context window so AM/PM / time-of-day modifiers apply to the right phrase
  // 1. Check patterns like "10:30", "11:15", "11:00 बजे", "11:00 baje"
  const colonTimeMatch = lower.match(/\b(\d{1,2}):(\d{2})\s*(am|pm|baje|बजे)?/i)
  // 2. Check patterns like "4 baje", "11 बजे", "11 am", "5 pm", "11 o'clock", "kal 3 baje", "aaj 7 baje"
  const bajeMatch =
    lower.match(/\b(\d{1,2}|ek|do|teen|char|paanch|panch|paach|che|chhe|chhah|saat|sat|aath|ath|nau|das|gyarah|gyara|barah|bara|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|ग्यारह|बारह)\s*(?:baje|बजे|am|pm|o'clock)\b/i) ||
    lower.match(/(?:at|around|kal|parso|parson|aaj|subah|shaam|sham|dopahar|dophar|raat|कल|परसों|आज|सुबह|शाम|दोपहर|रात)\s*(\d{1,2})\s*(?:बजे|baje|am|pm)?\b/i) ||
    lower.match(/(\d{1,2})\s*बजे/)

  const getLocalContext = (matchObj) => {
    if (!matchObj || typeof matchObj.index !== "number") return lower
    const start = Math.max(0, matchObj.index - 28)
    const end = Math.min(lower.length, matchObj.index + matchObj[0].length + 20)
    return lower.slice(start, end)
  }

  const hasMorning = (str) => /\b(?:am|subah|morning)\b/i.test(str) || /सुबह/.test(str)
  const hasAfternoon = (str) => /\b(?:dopahar|dophar|afternoon|after\s*lunch)\b/i.test(str) || /दोपहर/.test(str)
  const hasEvening = (str) => /\b(?:shaam|sham|evening)\b/i.test(str) || /शाम/.test(str)
  const hasNight = (str) => /\b(?:raat|night)\b/i.test(str) || /रात/.test(str)
  const hasExplicitPm = (str) => /\bpm\b/i.test(str) || hasAfternoon(str) || hasEvening(str) || hasNight(str)

  if (colonTimeMatch) {
    const localCtx = getLocalContext(colonTimeMatch)
    rawPhraseMatch = localCtx.trim()
    let h = Number(colonTimeMatch[1])
    const m = Number(colonTimeMatch[2])
    const meridiem = (colonTimeMatch[3] || "").toLowerCase()

    if (meridiem === "pm" && h < 12) h += 12
    else if (meridiem === "am" && h === 12) h = 0
    else if (!meridiem || meridiem === "baje" || meridiem === "बजे") {
      if (hasExplicitPm(localCtx) && h < 12) h += 12
      else if (hasMorning(localCtx) && h === 12) h = 0
      else if (!hasMorning(localCtx) && h >= 1 && h <= 7) h += 12
    }

    targetHour = h
    targetMinute = m
    precision = "EXACT"
    followUpTimeExplicit = true
  } else if (bajeMatch) {
    const localCtx = getLocalContext(bajeMatch)
    rawPhraseMatch = localCtx.trim()
    const rawNum = bajeMatch[1].toLowerCase()
    let h = HINDI_NUMBER_WORDS[rawNum] !== undefined ? HINDI_NUMBER_WORDS[rawNum] : Number(rawNum)
    if (!isNaN(h) && h >= 1 && h <= 24) {
      if (h <= 12) {
        if (hasExplicitPm(localCtx) && h < 12) {
          h += 12
        } else if (hasMorning(localCtx)) {
          if (h === 12) h = 0
        } else {
          // Indian business hours rule when AM/PM is omitted: 1..7 -> PM (13:00..19:00), 8..11 -> AM, 12 -> noon
          if (h >= 1 && h <= 7) h += 12
        }
      }
      targetHour = h
      targetMinute = 0
      precision = "EXACT"
      followUpTimeExplicit = true
    }
  } else if (hasAfternoon(lower)) {
    rawPhraseMatch = (lower.match(/(?:kal|parso|aaj|tomorrow|today)?\s*(?:dopahar|dophar|afternoon|after\s*lunch|दोपहर)/i) || ["dopahar"])[0].trim()
    targetHour = 14
    targetMinute = 0
    precision = "APPROXIMATE"
    followUpTimeExplicit = true
  } else if (hasNight(lower)) {
    rawPhraseMatch = (lower.match(/(?:kal|parso|aaj|tomorrow|today)?\s*(?:raat|night|रात)/i) || ["raat"])[0].trim()
    targetHour = 20
    targetMinute = 0
    precision = "APPROXIMATE"
    followUpTimeExplicit = true
  } else if (hasEvening(lower)) {
    rawPhraseMatch = (lower.match(/(?:kal|parso|aaj|tomorrow|today)?\s*(?:shaam|sham|evening|शाम)/i) || ["shaam"])[0].trim()
    targetHour = 17
    targetMinute = 0
    precision = "APPROXIMATE"
    followUpTimeExplicit = true
  } else if (hasMorning(lower)) {
    rawPhraseMatch = (lower.match(/(?:kal|parso|aaj|tomorrow|today)?\s*(?:subah|morning|सुबह)/i) || ["subah"])[0].trim()
    targetHour = 10
    targetMinute = 0
    precision = "APPROXIMATE"
    followUpTimeExplicit = true
  } else {
    // Only day/date mentioned with NO time at all -> default 11:00:00+05:30 and followUpTimeExplicit = false
    rawPhraseMatch = (lower.match(/(?:kal|parso|parson|aaj|tomorrow|today|day\s*after\s*tomorrow|कल|परसों|आज)[^.,;!?]{0,30}/i) || [""])[0].trim()
    targetHour = 11
    targetMinute = 0
    precision = "APPROXIMATE"
    followUpTimeExplicit = false
  }

  // Calculate target calendar date in target timezone
  let targetYear = refParts.year
  let targetMonth = refParts.month
  let targetDay = refParts.day

  if (targetWeekday !== null) {
    // Current weekday in target timezone
    const currentWeekdayIndex = DAYS_OF_WEEK[refParts.weekday] !== undefined ? DAYS_OF_WEEK[refParts.weekday] : referenceDate.getUTCDay()
    let daysToAdd = (targetWeekday - currentWeekdayIndex + 7) % 7
    if (daysToAdd === 0) daysToAdd = 7 // Next week if same day specified
    targetDayOffset = daysToAdd
  }

  // If time specified for today has already passed, bump to tomorrow
  if (targetDayOffset === 0 && targetWeekday === null) {
    if (targetHour < refParts.hour || (targetHour === refParts.hour && targetMinute <= refParts.minute)) {
      // If user says "call at 11 AM" but it's already 3 PM today, they mean tomorrow
      if (!/\b(?:aaj|today)\b/i.test(lower)) {
        targetDayOffset = 1
      }
    }
  }

  // Advance by targetDayOffset days
  const baseLocal = new Date(Date.UTC(targetYear, targetMonth - 1, targetDay + targetDayOffset))
  targetYear = baseLocal.getUTCFullYear()
  targetMonth = baseLocal.getUTCMonth() + 1
  targetDay = baseLocal.getUTCDate()

  const finalZonedDate = createZonedDate(
    {
      year: targetYear,
      month: targetMonth,
      day: targetDay,
      hour: targetHour,
      minute: targetMinute,
      second: 0,
    },
    timezone
  )

  const voiceConfirmation = generateVoiceConfirmation({
    dateObj: finalZonedDate,
    language,
    timezone,
    isRelative: false,
    targetHour,
    targetMinute,
    dayOffset: targetDayOffset,
  })

  const directionInfo = extractCallbackDirection(text, options.segments)

  const finalIsoIST = formatDateToISTIso(finalZonedDate, timezone)

  return {
    callbackRequested: true,
    requestedCallbackDateTime: finalIsoIST,
    followUpRequired: true,
    followUpDateTimeISO: finalIsoIST,
    followUpTimeExplicit,
    followUpRawPhrase: rawPhraseMatch,
    callbackTimezone: timezone,
    callbackTimePrecision: precision,
    callbackReason: extractCallbackReason(lower),
    callbackLanguage: normalizeLangCode(language),
    voiceConfirmation,
    callbackDirection: directionInfo.direction,
    taskAction: directionInfo.taskAction,
    directionDescription: directionInfo.description,
  }
}

/**
 * Detects the direction of the callback/reconnection:
 * - AGENT_CALLBACK: Agent promises or is requested to call customer (OUTBOUND)
 * - EXPECTED_CUSTOMER_CALLBACK: Customer promises to call company (INBOUND)
 * - RECONNECT: Both agree to reconnect or direction is mutual/uncertain
 */
function extractCallbackDirection(text = "", segments = []) {
  const lower = (text || "").toLowerCase()

  // 1. Customer asking/instructing the Agent to call
  // Examples: "Aap mujhe kal 11 baje call karo", "Mujhe kal call kar lena", "Please call me tomorrow", "Kal 11 baje mujhe phone karna"
  const customerRequestsAgentRegex = /(?:aap\s+mujhe|mujhe|humko|humein).*?(?:call\s*(?:karo|karna|kar\s*lena|kijiye)|phone\s*(?:karna|karo|kijiye))|(?:call|phone)\s*(?:me|us)|please\s+call\s+me|(?:आप\s+मुझे|मुझे|हमे|हमें).*?(?:कॉल\s*(?:करो|करना|कर\s*लेना|कीजिए)|फोन\s*(?:करना|करो|कीजिए))|आप\s*(?:कॉल|फोन)\s*(?:कर\s*लेना|कर\s*लो|करना|करो|कीजिए)|mujhe\s+kal\s+call|\bcall\s+karo\b|\bphone\s+karna\b/i

  // 2. Agent promising to call customer
  // Examples: "Main aapko kal call karunga", "I will call you tomorrow", "We will call you"
  const agentPromisesCallRegex = /(?:main|hum|mera).*?(?:aapko|unhe|customer).*?(?:call|phone)\s*(?:karunga|karta\s*hu|karta\s*hoon|karenge)|i(?:'ll|\s+will)\s+(?:call\s+you|call\s+back)|(?:मैं|हम).*?(?:आपको|कॉल)\s*(?:करता\s*हूं|करूंगा|करूंगी|करेंगे)|कॉल\s*करता\s*हूं\s*सर/i

  // 3. Customer offering to call company
  // Examples: "Main aapko kal call karunga", "I will call you tomorrow"
  const customerOffersCallRegex = /(?:main|hum|mera).*?(?:aapko|team|sir).*?(?:call|phone)\s*(?:karunga|karta\s*hu|karta\s*hoon)|i(?:'ll|\s+will)\s+(?:call\s+you|call\s+the\s+team)|(?:मैं|हम).*?(?:कॉल|फोन)\s*(?:करता\s*हूं|करूंगा|करूंगी|करेंगे)|वापस\s*कॉल\s*करता\s*हूं|कॉल\s*करूंगा/i

  if (Array.isArray(segments) && segments.length > 0) {
    const customerSegments = segments.filter((s) => (s.speaker || "").toLowerCase().includes("customer"))
    const agentSegments = segments.filter((s) => (s.speaker || "").toLowerCase().includes("agent"))

    const customerText = customerSegments.map((s) => s.text || "").join(" ").toLowerCase()
    const agentText = agentSegments.map((s) => s.text || "").join(" ").toLowerCase()

    const customerRequestsAgent = customerRequestsAgentRegex.test(customerText) || customerRequestsAgentRegex.test(lower)
    const agentOffersCall = agentPromisesCallRegex.test(agentText)
    const customerOffersCall = customerOffersCallRegex.test(customerText)

    // Specific check for customer requesting agent or sales follow-up on quotation
    const isQuotationFollowup = (lower.includes("quotation") || lower.includes("कोटेशन") || lower.includes("pdf")) && (lower.includes("11") || lower.includes("kal") || lower.includes("कल"))

    // Case 1: Customer explicitly asks Agent to call -> Outbound AGENT_CALLBACK
    if (customerRequestsAgent || isQuotationFollowup) {
      return {
        direction: "AGENT_CALLBACK",
        callDirection: "OUTBOUND",
        taskAction: "Call customer",
        description: "Customer requested agent to call back at agreed time",
      }
    }

    // Case 2: Agent promises to call customer -> Outbound AGENT_CALLBACK
    if (agentOffersCall) {
      return {
        direction: "AGENT_CALLBACK",
        callDirection: "OUTBOUND",
        taskAction: "Call customer",
        description: "Agent promised to call customer at agreed time",
      }
    }

    // Case 3: Customer promises to call company and did not ask agent to call -> Inbound EXPECTED_CUSTOMER_CALLBACK
    if (customerOffersCall && !customerRequestsAgent) {
      return {
        direction: "EXPECTED_CUSTOMER_CALLBACK",
        callDirection: "INBOUND",
        taskAction: "Check whether the customer called; follow up if they did not.",
        description: "Customer promised to call at agreed time",
      }
    }
  }

  // Fallback on full text if segments unavailable
  if (customerRequestsAgentRegex.test(lower) || agentPromisesCallRegex.test(lower) || lower.includes("quotation") || lower.includes("कोटेशन")) {
    return {
      direction: "AGENT_CALLBACK",
      callDirection: "OUTBOUND",
      taskAction: "Call customer",
      description: "Agent outbound callback to call customer at agreed time",
    }
  }

  if (customerOffersCallRegex.test(lower) && !lower.includes("call karo") && !lower.includes("phone karna")) {
    return {
      direction: "EXPECTED_CUSTOMER_CALLBACK",
      callDirection: "INBOUND",
      taskAction: "Check whether the customer called; follow up if they did not.",
      description: "Customer promised to call at agreed time",
    }
  }

  return {
    direction: "AGENT_CALLBACK",
    callDirection: "OUTBOUND",
    taskAction: "Call customer",
    description: "Scheduled agent callback at agreed time",
  }
}

/**
 * Extracts reason for callback if provided
 */
function extractCallbackReason(lowerText) {
  if (lowerText.includes("busy") || lowerText.includes("driving") || lowerText.includes("meeting")) {
    return "Customer is currently busy / in meeting"
  }
  if (lowerText.includes("demo") || lowerText.includes("walkthrough") || lowerText.includes("presentation")) {
    return "Product walkthrough and demo request"
  }
  if (lowerText.includes("pricing") || lowerText.includes("quote") || lowerText.includes("cost") || lowerText.includes("commercials")) {
    return "Pricing and commercial terms discussion"
  }
  if (lowerText.includes("proposal") || lowerText.includes("details") || lowerText.includes("brochure")) {
    return "Detailed proposal and feature review"
  }
  return "Customer requested future callback"
}

/**
 * Generates natural verbal AI voice confirmation
 */
function generateVoiceConfirmation({ dateObj, language, timezone, isRelative, relativeMinutes, targetHour, targetMinute, dayOffset }) {
  const parts = getZonedDateParts(dateObj, timezone)
  const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12
  const ampm = parts.hour >= 12 ? "PM" : "AM"
  const minStr = parts.minute > 0 ? `:${String(parts.minute).padStart(2, "0")}` : ""
  const timeFormatted = `${hour12}${minStr} ${ampm}`

  if (language === "Hindi" || language === "Hinglish") {
    if (isRelative) {
      const minText = relativeMinutes >= 60 ? `${Math.round(relativeMinutes / 60)} ghante` : `${relativeMinutes} minute`
      return `Bilkul sir. Main aapko ${minText} baad call karta hoon.`
    }

    let dayWord = "aaj"
    if (dayOffset === 1) dayWord = "kal"
    else if (dayOffset === 2) dayWord = "parso"
    else if (dayOffset > 2) dayWord = `${parts.weekday}`

    let timePeriod = "baje"
    if (parts.hour < 12) timePeriod = "subah"
    else if (parts.hour < 16) timePeriod = "dophar"
    else timePeriod = "shaam"

    return `Bilkul sir. Main aapka callback ${dayWord} ${timePeriod} ${hour12}${minStr} baje schedule kar raha hoon.`
  }

  // English
  if (isRelative) {
    const minText = relativeMinutes >= 60 ? `${Math.round(relativeMinutes / 60)} hour(s)` : `${relativeMinutes} minutes`
    return `Certainly sir. I am scheduling a callback in ${minText} at ${timeFormatted}.`
  }

  let dayWord = "today"
  if (dayOffset === 1) dayWord = "tomorrow"
  else if (dayOffset === 2) dayWord = "the day after tomorrow"
  else if (dayOffset > 2) dayWord = `on ${parts.weekday}`

  return `Certainly sir. A callback has been scheduled for ${dayWord} at ${timeFormatted}.`
}

module.exports = {
  DEFAULT_TIMEZONE,
  extractCallbackIntent,
  extractCallbackDirection,
  createZonedDate,
  getZonedDateParts,
  formatDateToISTIso,
  formatCallDateTimeIST,
  parseFollowUpISOString,
  resolveCallReferenceTimestamp,
  generateVoiceConfirmation,
}
