import { NextResponse } from "next/server"
import fs from "fs/promises"
import path from "path"
import { isWhiteLabelDomain, normalizeHostname } from "@/lib/domain"
import { sanitizeFaviconUrl } from "@/lib/favicon"
import { fetchDomainBrandingServer, getServerApiBaseUrl } from "@/lib/server-branding"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_FAVICON_BYTES = 5 * 1024 * 1024

const FALLBACK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48"><path fill="#11945a" d="M16.599,41.42L1.58,26.401c-0.774-0.774-0.774-2.028,0-2.802l4.019-4.019c0.774-0.774,2.028-0.774,2.802,0L23.42,34.599c0.774,0.774,0.774,2.028,0,2.802l-4.019,4.019C18.627,42.193,17.373,42.193,16.599,41.42z"/><path fill="#2ac782" d="M12.58,34.599L39.599,7.58c0.774-0.774,2.028-0.774,2.802,0l4.019,4.019c0.774,0.774,0.774,2.028,0,2.802L19.401,41.42c-0.774,0.774-2.028,0.774-2.802,0l-4.019-4.019C11.807,36.627,11.807,35.373,12.58,34.599z"/></svg>'

function buildImageResponse(body, contentType, cacheControl) {
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  }
  if (contentType.includes("svg")) {
    headers["Content-Security-Policy"] = "sandbox"
  }
  return new NextResponse(body, { status: 200, headers })
}

async function serveDefaultFavicon() {
  try {
    const icoPath = path.join(process.cwd(), "public", "favicon.ico")
    const buffer = await fs.readFile(icoPath)
    return buildImageResponse(buffer, "image/x-icon", "public, max-age=60")
  } catch (_) {
    try {
      const svgPath = path.join(process.cwd(), "public", "favicon.svg")
      const buffer = await fs.readFile(svgPath)
      return buildImageResponse(buffer, "image/svg+xml", "public, max-age=60")
    } catch (_err) {
      return buildImageResponse(FALLBACK_SVG, "image/svg+xml", "public, max-age=60")
    }
  }
}

function decodeDataImageUri(dataUri) {
  const match = dataUri.match(
    /^data:(image\/(?:png|jpe?g|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon))(;base64)?,(.*)$/i
  )
  if (!match) return null
  const mimeType = match[1].toLowerCase()
  const isBase64 = Boolean(match[2])
  const payload = match[3] || ""
  try {
    const buffer = isBase64
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8")
    if (buffer.length === 0 || buffer.length > MAX_FAVICON_BYTES) return null
    return { buffer, mimeType }
  } catch (_) {
    return null
  }
}

function resolveFetchableLogoUrl(sanitizedUrl, requestUrl) {
  if (!sanitizedUrl) return null
  if (/^https?:\/\//i.test(sanitizedUrl)) {
    return sanitizedUrl
  }
  if (sanitizedUrl.startsWith("/")) {
    const lowerPath = sanitizedUrl.split("?")[0].toLowerCase()
    if (lowerPath === "/favicon.ico" || lowerPath === "/api/tenant-favicon") {
      return null
    }
    if (lowerPath.startsWith("/api/") || lowerPath.startsWith("/uploads/")) {
      const backendOrigin = getServerApiBaseUrl().replace(/\/api$/, "")
      return `${backendOrigin}${sanitizedUrl}`
    }
    return new URL(sanitizedUrl, requestUrl).href
  }
  return null
}

function isBlockedMetadataHost(hostname) {
  const host = (hostname || "").toLowerCase()
  return (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host.endsWith(".internal")
  )
}

export async function GET(request) {
  const rawDomain =
    request.nextUrl.searchParams.get("domain") ||
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    ""

  const queryHost = normalizeHostname(rawDomain)
  if (!queryHost || !isWhiteLabelDomain(queryHost)) {
    return serveDefaultFavicon()
  }

  const { branding } = await fetchDomainBrandingServer(queryHost, 2500)
  const sanitizedLogo = sanitizeFaviconUrl(branding?.isWhiteLabel ? branding?.logoUrl : "")
  if (!sanitizedLogo) {
    return serveDefaultFavicon()
  }

  if (sanitizedLogo.toLowerCase().startsWith("data:image/")) {
    const decoded = decodeDataImageUri(sanitizedLogo)
    if (!decoded) {
      return serveDefaultFavicon()
    }
    return buildImageResponse(
      decoded.buffer,
      decoded.mimeType,
      "public, max-age=300, s-maxage=300, stale-while-revalidate=600"
    )
  }

  const targetUrl = resolveFetchableLogoUrl(sanitizedLogo, request.url)
  if (!targetUrl) {
    return serveDefaultFavicon()
  }

  try {
    const parsed = new URL(targetUrl)
    if (isBlockedMetadataHost(parsed.hostname)) {
      return serveDefaultFavicon()
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 3000)

    const upstream = await fetch(targetUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        Accept: "image/*,*/*;q=0.8",
      },
    })
    clearTimeout(timeoutId)

    if (!upstream.ok) {
      return serveDefaultFavicon()
    }

    const contentType = (upstream.headers.get("content-type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase()

    const pathLower = parsed.pathname.toLowerCase()
    const isImageContentType = contentType.startsWith("image/")
    const isOctetWithImageExt =
      contentType === "application/octet-stream" &&
      /\.(png|jpe?g|webp|gif|svg|ico)$/.test(pathLower)

    if (!isImageContentType && !isOctetWithImageExt) {
      return serveDefaultFavicon()
    }

    const arrayBuffer = await upstream.arrayBuffer()
    if (!arrayBuffer || arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_FAVICON_BYTES) {
      return serveDefaultFavicon()
    }

    const finalContentType = isImageContentType
      ? contentType
      : pathLower.endsWith(".svg")
      ? "image/svg+xml"
      : pathLower.endsWith(".ico")
      ? "image/x-icon"
      : "image/png"

    return buildImageResponse(
      arrayBuffer,
      finalContentType,
      "public, max-age=300, s-maxage=300, stale-while-revalidate=600"
    )
  } catch (_) {
    return serveDefaultFavicon()
  }
}
