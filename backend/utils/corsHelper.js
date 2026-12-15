/**
 * Leads-365 CORS & Origin Verification Utilities
 * Robust multi-environment origin parsing, dynamic base-domain subdomain matching, and security enforcement
 */

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const WILDCARD_LABEL_RE = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i

/**
 * Validates that a dot-separated subdomain prefix contains only legal DNS labels.
 * @param {string} prefix
 * @param {boolean} allowUnderscore
 * @returns {boolean}
 */
const isValidSubdomainPrefix = (prefix, allowUnderscore = false) => {
  if (!prefix || typeof prefix !== "string") return false
  const labelRe = allowUnderscore ? WILDCARD_LABEL_RE : DNS_LABEL_RE
  const labels = prefix.split(".")
  return labels.length > 0 && labels.every((label) => labelRe.test(label))
}

/**
 * Checks whether a hostname is a local loopback host.
 * @param {string} hostname
 * @returns {boolean}
 */
const isLoopbackHost = (hostname) => {
  const h = (hostname || "").toLowerCase()
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]"
}

/**
 * Parses a comma-separated list of allowed frontend URLs from environment variables.
 * Handles surrounding quotes, trailing slashes, whitespace, and missing protocols.
 * @param {string} envUrlString Comma-separated URL string from env (FRONTEND_URL / CORS_ORIGIN / ALLOWED_ORIGINS)
 * @returns {string[]} Array of normalized allowed origin strings/patterns
 */
const parseAllowedOrigins = (envUrlString = "") => {
  const rawList = (envUrlString || "")
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, "").replace(/\/+$/, ""))
    .filter(Boolean)

  const origins = new Set()
  for (const raw of rawList) {
    if (raw && raw !== "*") {
      origins.add(raw)
      // If entered without protocol, e.g. "my-app.example.com" or "*.example.com"
      if (!/^https?:\/\//i.test(raw)) {
        origins.add(`https://${raw}`)
      }
    }
  }
  return Array.from(origins)
}

/**
 * Dynamically collects configured origins from FRONTEND_URL, CORS_ORIGIN, and ALLOWED_ORIGINS.
 * Zero hardcoded domain names.
 * @param {object} env
 * @returns {string[]}
 */
const parseEnvAllowedOrigins = (env = process.env) => {
  const combined = [
    env?.FRONTEND_URL || "",
    env?.CORS_ORIGIN || "",
    env?.ALLOWED_ORIGINS || "",
  ]
    .filter(Boolean)
    .join(",")

  return parseAllowedOrigins(combined)
}

/**
 * Extracts normalized base domains from configured origin patterns so both
 * apex (`https://<baseDomain>`) and subdomains (`https://*.<baseDomain>`) are permitted.
 * @param {string[]} allowedOrigins
 * @returns {string[]}
 */
const extractBaseDomainsFromOrigins = (allowedOrigins = []) => {
  const baseDomains = new Set()

  for (const rawEntry of allowedOrigins || []) {
    if (!rawEntry || typeof rawEntry !== "string") continue
    const cleaned = rawEntry.trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "").toLowerCase()
    if (!cleaned || cleaned === "*") continue

    // Wildcard pattern like "https://*.example.com" or "*.example.com"
    if (cleaned.includes("*")) {
      const stripped = cleaned
        .replace(/^https?:\/\//i, "")
        .replace(/^\*\./, "")
        .split("/")[0]
        .split(":")[0]
        .trim()
      if (stripped && !stripped.includes("*") && stripped.includes(".") && !isLoopbackHost(stripped)) {
        baseDomains.add(stripped)
      }
      continue
    }

    // Standard URL or bare hostname (e.g. "https://example.com" or "example.com")
    try {
      const withProto = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
      const parsed = new URL(withProto)
      const hostname = parsed.hostname.toLowerCase()
      // Only treat portless HTTPS/protocol-less non-loopback domains as base domains
      if (
        parsed.protocol === "https:" &&
        !parsed.port &&
        hostname &&
        hostname.includes(".") &&
        !isLoopbackHost(hostname) &&
        !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)
      ) {
        baseDomains.add(hostname)
      }
    } catch (_) {}
  }

  return Array.from(baseDomains)
}

/**
 * Extracts parent domains for 3+ label configured hosts (e.g. "admin.example.com" -> "example.com")
 * strictly for matching active tenant/workspace slugs in MongoDB without wildcarding arbitrary hosts.
 * @param {string[]} allowedOrigins
 * @returns {string[]}
 */
const extractParentDomainsFromOrigins = (allowedOrigins = []) => {
  const parents = new Set()
  for (const baseDomain of extractBaseDomainsFromOrigins(allowedOrigins)) {
    parents.add(baseDomain)
    const parts = baseDomain.split(".")
    if (parts.length >= 3) {
      const parent = parts.slice(1).join(".")
      if (parent.includes(".")) {
        parents.add(parent)
      }
    }
  }
  return Array.from(parents)
}

/**
 * Determines whether a given request origin is allowed based on explicit origins,
 * dynamic env base domains (apex + *.baseDomain), wildcard patterns, and dev localhost ports.
 * Rejects prefix/suffix spoofed domains (e.g. evil-example.com or example.com.attacker.com).
 * @param {string} origin The requesting origin (from req.headers.origin)
 * @param {string[]} allowedOrigins List of allowed origin strings and patterns
 * @param {boolean} isDevelopment Whether the environment is non-production
 * @returns {boolean} True if origin is permitted
 */
const isOriginAllowed = (origin, allowedOrigins = [], isDevelopment = false) => {
  // Allow requests with no origin (curl, mobile apps, server-to-server calls)
  if (!origin) return true

  const normalized = origin.trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "").toLowerCase()

  const normalizedAllowed = (allowedOrigins || []).map((pat) =>
    String(pat || "").trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "").toLowerCase()
  )

  // Direct exact match
  if (normalizedAllowed.includes(normalized)) {
    return true
  }

  // Wildcard pattern matching (e.g. https://*.example.com or *.example.com)
  for (const pattern of normalizedAllowed) {
    if (!pattern || pattern === "*") continue
    let p = pattern
    if (!/^https?:\/\//i.test(p)) {
      p = `https://${p}`
    }

    if (p.includes("*")) {
      const parts = p.split("*")
      const escapedParts = parts.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      // Match single or nested subdomains containing a-z, 0-9, dash, underscore
      const regexPattern = `^${escapedParts.join("(?:[a-z0-9_-]+(?:\\.[a-z0-9_-]+)*)")}(?::\\d+)?$`
      try {
        const regex = new RegExp(regexPattern, "i")
        if (regex.test(normalized)) {
          return true
        }
      } catch (_) {}
    }
  }

  // Dynamic HTTPS base-domain matching: allow both apex (`https://<base>`) and subdomains (`https://*.<base>`)
  let parsed = null
  try {
    parsed = new URL(normalized)
  } catch (_) {
    parsed = null
  }

  if (parsed && !parsed.username && !parsed.password) {
    const protocol = parsed.protocol.toLowerCase()
    const hostname = parsed.hostname.toLowerCase()

    if (protocol === "https:" && !parsed.port) {
      const baseDomains = extractBaseDomainsFromOrigins(normalizedAllowed)
      for (const baseDomain of baseDomains) {
        if (hostname === baseDomain) {
          return true
        }
        if (hostname.endsWith(`.${baseDomain}`)) {
          const prefix = hostname.slice(0, -(baseDomain.length + 1))
          if (isValidSubdomainPrefix(prefix, false)) {
            return true
          }
        }
      }
    }

    // Local development fallback for any localhost or 127.0.0.1 port
    if (isDevelopment && (protocol === "http:" || protocol === "https:") && isLoopbackHost(hostname)) {
      return true
    }
  }

  return false
}

/**
 * Strict env-based origin validator used for both CORS and OAuth returnOrigin validation.
 * Reads FRONTEND_URL, CORS_ORIGIN, and ALLOWED_ORIGINS dynamically.
 * @param {string} rawOrigin
 * @param {{ env?: object, isDevelopment?: boolean }} options
 * @returns {boolean}
 */
const isOriginAllowedByEnv = (rawOrigin, { env = process.env, isDevelopment } = {}) => {
  if (!rawOrigin || typeof rawOrigin !== "string" || !rawOrigin.trim()) return false
  const devMode = typeof isDevelopment === "boolean" ? isDevelopment : env?.NODE_ENV !== "production"

  let parsed
  try {
    parsed = new URL(rawOrigin.trim())
  } catch (_) {
    return false
  }

  if (parsed.username || parsed.password) return false
  const protocol = parsed.protocol.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()

  if (protocol !== "https:" && protocol !== "http:") return false

  // Local development loopback allowance
  if (devMode && isLoopbackHost(hostname)) {
    return true
  }

  // Production / non-loopback requires HTTPS
  if (protocol !== "https:") {
    return false
  }

  const envOrigins = parseEnvAllowedOrigins(env)
  return isOriginAllowed(parsed.origin, envOrigins, devMode)
}

module.exports = {
  parseAllowedOrigins,
  parseEnvAllowedOrigins,
  extractBaseDomainsFromOrigins,
  extractParentDomainsFromOrigins,
  isValidSubdomainPrefix,
  isLoopbackHost,
  isOriginAllowed,
  isOriginAllowedByEnv,
}
