export const DEFAULT_FAVICON_PATH = "/default-favicon.png"
export const DEFAULT_FAVICON_URL = "/default-favicon.png?v=2"
export const DEFAULT_APPLE_ICON_URL = "/apple-icon.png"
export const DEFAULT_PLATFORM_LOGO_URL = "https://www.leads365.in/assets/images/LEADS365_Logo.png"

const ICON_RELS = new Set(["icon", "shortcut icon", "apple-touch-icon"])

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon)[;,]/i

/**
 * Checks whether a pathname belongs to the Super Admin portal.
 */
export function isSuperAdminPathname(pathname) {
  if (!pathname || typeof pathname !== "string") return false
  return pathname === "/super-admin" || pathname.startsWith("/super-admin/")
}

/**
 * Validates and normalizes a tenant logo URL for use as a browser favicon.
 * Rejects unsafe schemes (javascript:, vbscript:, non-image data:, etc.).
 */
export function sanitizeFaviconUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return ""
  const trimmed = rawUrl.trim()
  if (!trimmed) return ""

  if (SAFE_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed
  }

  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href
      }
    } catch (_) {
      return ""
    }
    return ""
  }

  // Allow safe same-origin relative paths (starting with single '/')
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed
  }

  return ""
}

/**
 * Determines whether a sanitized icon URL points to an SVG asset.
 */
export function isSvgFaviconUrl(url) {
  if (!url || typeof url !== "string") return false
  const lower = url.toLowerCase()
  if (lower.startsWith("data:image/svg+xml")) return true
  const pathWithoutQuery = lower.split("?")[0].split("#")[0]
  return pathWithoutQuery.endsWith(".svg")
}

/**
 * Determines whether a sanitized URL points to the built-in default favicon asset.
 */
export function isDefaultFaviconUrl(url) {
  if (!url || typeof url !== "string") return false
  const pathWithoutQuery = url.toLowerCase().split("?")[0].split("#")[0]
  return (
    pathWithoutQuery === DEFAULT_FAVICON_PATH ||
    pathWithoutQuery === "/apple-icon.png" ||
    pathWithoutQuery === "/icon.png"
  )
}

/**
 * Resolves the effective custom tenant favicon URL for the active route and branding data.
 * Super Admin routes always return "" so the default Leads365 favicon is used.
 */
export function resolveTenantFaviconUrl(brandData, pathname = "") {
  if (isSuperAdminPathname(pathname)) {
    return ""
  }
  const sanitized = sanitizeFaviconUrl(brandData?.logoUrl || "")
  if (!sanitized || isDefaultFaviconUrl(sanitized)) {
    return ""
  }
  return sanitized
}

function collectIconLinks(head) {
  const links = head.querySelectorAll("link")
  const matched = []
  for (let i = 0; i < links.length; i += 1) {
    const link = links[i]
    const rel = (link.getAttribute("rel") || "").toLowerCase().trim()
    if (ICON_RELS.has(rel)) {
      matched.push(link)
    }
  }
  return matched
}

function createManagedIconLink(doc, { rel, href, srcTag, type = "" }) {
  const link = doc.createElement("link")
  link.rel = rel
  if (type) {
    link.type = type
  }
  link.href = href
  link.setAttribute("data-tenant-favicon", "true")
  link.setAttribute("data-favicon-src", srcTag)
  return link
}

/**
 * Synchronizes browser tab favicon <link> elements in <head>.
 * Replaces any competing icon links so Chromium/Firefox/Safari switch icons reliably.
 */
export function applyFaviconToDocument(rawLogoUrl, doc = typeof document !== "undefined" ? document : null) {
  if (!doc || !doc.head) return ""

  const sanitizedUrl = sanitizeFaviconUrl(rawLogoUrl)
  const resolvedUrl = sanitizedUrl && !isDefaultFaviconUrl(sanitizedUrl) ? sanitizedUrl : ""
  const desiredPrimarySrc = resolvedUrl || DEFAULT_FAVICON_URL

  const existingIcons = collectIconLinks(doc.head)
  const managedPrimary = existingIcons.find(
    (el) =>
      el.getAttribute("data-tenant-favicon") === "true" &&
      (el.getAttribute("rel") || "").toLowerCase().trim() === "icon"
  )
  const hasStrayIcons = existingIcons.some(
    (el) => el.getAttribute("data-tenant-favicon") !== "true"
  )

  if (
    managedPrimary &&
    managedPrimary.getAttribute("data-favicon-src") === desiredPrimarySrc &&
    !hasStrayIcons
  ) {
    return desiredPrimarySrc
  }

  for (const el of existingIcons) {
    if (el.parentNode) {
      el.parentNode.removeChild(el)
    }
  }

  if (resolvedUrl) {
    const svgType = isSvgFaviconUrl(resolvedUrl) ? "image/svg+xml" : ""
    doc.head.appendChild(
      createManagedIconLink(doc, {
        rel: "icon",
        href: resolvedUrl,
        srcTag: resolvedUrl,
        type: svgType,
      })
    )
    doc.head.appendChild(
      createManagedIconLink(doc, {
        rel: "shortcut icon",
        href: resolvedUrl,
        srcTag: resolvedUrl,
        type: svgType,
      })
    )
    doc.head.appendChild(
      createManagedIconLink(doc, {
        rel: "apple-touch-icon",
        href: resolvedUrl,
        srcTag: resolvedUrl,
      })
    )

    // Gracefully fall back to default Leads365 favicon if custom logo URL fails to load
    if (
      typeof window !== "undefined" &&
      typeof window.Image === "function" &&
      !resolvedUrl.startsWith("data:")
    ) {
      try {
        const probe = new window.Image()
        probe.onerror = () => {
          const active = collectIconLinks(doc.head).find(
            (el) =>
              el.getAttribute("data-tenant-favicon") === "true" &&
              (el.getAttribute("rel") || "").toLowerCase().trim() === "icon"
          )
          if (active && active.getAttribute("data-favicon-src") === resolvedUrl) {
            applyFaviconToDocument("", doc)
          }
        }
        probe.src = resolvedUrl
      } catch (_) {}
    }

    return resolvedUrl
  }

  doc.head.appendChild(
    createManagedIconLink(doc, {
      rel: "icon",
      href: DEFAULT_FAVICON_URL,
      srcTag: DEFAULT_FAVICON_URL,
      type: "image/png",
    })
  )
  doc.head.appendChild(
    createManagedIconLink(doc, {
      rel: "shortcut icon",
      href: DEFAULT_FAVICON_URL,
      srcTag: DEFAULT_FAVICON_URL,
      type: "image/png",
    })
  )
  doc.head.appendChild(
    createManagedIconLink(doc, {
      rel: "apple-touch-icon",
      href: DEFAULT_FAVICON_URL,
      srcTag: DEFAULT_FAVICON_URL,
    })
  )

  return DEFAULT_FAVICON_URL
}
