import { isWhiteLabelDomain, normalizeHostname } from "./domain.js"
import {
  DEFAULT_APPLE_ICON_URL,
  DEFAULT_FAVICON_URL,
  isDefaultFaviconUrl,
  isSvgFaviconUrl,
  sanitizeFaviconUrl,
} from "./favicon.js"

const DEFAULT_SERVER_API_BASE_URL =
  process.env.NODE_ENV === "production"
    ? "https://leadmanagementsystem-ji6g.onrender.com/api"
    : "http://localhost:5000/api"

/**
 * Resolves the backend API base URL (guaranteed to include the /api suffix).
 */
export function getServerApiBaseUrl() {
  const raw = (
    process.env.INTERNAL_BACKEND_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    DEFAULT_SERVER_API_BASE_URL
  )
    .trim()
    .replace(/\/+$/, "")
  return raw.endsWith("/api") ? raw : `${raw}/api`
}

/**
 * Builds Next.js metadata `icons` configuration from resolved server branding.
 * Uses the tenant's custom logoUrl when non-empty on white-label domains,
 * and falls back cleanly to /default-favicon.png otherwise.
 */
export function buildMetadataIcons(branding) {
  const sanitized = sanitizeFaviconUrl(branding?.isWhiteLabel ? branding?.logoUrl : "")
  const customLogoUrl = sanitized && !isDefaultFaviconUrl(sanitized) ? sanitized : ""

  if (customLogoUrl) {
    const iconEntry = isSvgFaviconUrl(customLogoUrl)
      ? { url: customLogoUrl, type: "image/svg+xml" }
      : { url: customLogoUrl }

    return {
      icon: [iconEntry],
      shortcut: [iconEntry],
      apple: [{ url: customLogoUrl }],
    }
  }

  return {
    icon: [{ url: DEFAULT_FAVICON_URL, type: "image/png" }],
    shortcut: [{ url: DEFAULT_FAVICON_URL, type: "image/png" }],
    apple: [{ url: DEFAULT_APPLE_ICON_URL, sizes: "180x180", type: "image/png" }],
  }
}

/**
 * Fetches tenant white-label branding from the backend for a given host.
 * Returns { branding, confirmedNonWhiteLabel } and never throws.
 */
export async function fetchDomainBrandingServer(rawHost, timeoutMs = 2000) {
  const queryHost = normalizeHostname(rawHost)
  if (!queryHost || !isWhiteLabelDomain(queryHost) || queryHost === "crm.leads365.in") {
    return { branding: null, confirmedNonWhiteLabel: true }
  }

  try {
    const cleanBase = getServerApiBaseUrl()
    const url = `${cleanBase}/auth/branding?domain=${encodeURIComponent(queryHost)}`

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    const res = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    })
    clearTimeout(timeoutId)

    if (res.ok) {
      const json = await res.json()
      if (json?.success && json?.data?.isWhiteLabel) {
        return { branding: json.data, confirmedNonWhiteLabel: false }
      }
      if (
        json?.success &&
        json?.data &&
        json.data.isWhiteLabel === false &&
        queryHost === "crm.leads365.in"
      ) {
        return { branding: null, confirmedNonWhiteLabel: true }
      }
    }
  } catch (_e) {
    // Graceful fallback when backend is temporarily unreachable during SSR
  }

  return { branding: null, confirmedNonWhiteLabel: false }
}
