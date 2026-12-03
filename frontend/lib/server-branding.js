import { isWhiteLabelDomain, normalizeHostname } from "@/lib/domain"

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
 * Fetches tenant white-label branding from the backend for a given host.
 * Returns { branding, confirmedNonWhiteLabel } and never throws.
 */
export async function fetchDomainBrandingServer(rawHost, timeoutMs = 2000) {
  const queryHost = normalizeHostname(rawHost)
  if (!queryHost || !isWhiteLabelDomain(queryHost)) {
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
