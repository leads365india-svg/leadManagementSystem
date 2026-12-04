import { NextResponse } from "next/server"
import fs from "fs/promises"
import path from "path"
import { isWhiteLabelDomain, normalizeHostname } from "@/lib/domain"
import { isDefaultFaviconUrl, sanitizeFaviconUrl } from "@/lib/favicon"
import { fetchDomainBrandingServer, getServerApiBaseUrl } from "@/lib/server-branding"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_FAVICON_BYTES = 5 * 1024 * 1024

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
    const pngPath = path.join(process.cwd(), "public", "default-favicon.png")
    const buffer = await fs.readFile(pngPath)
    return buildImageResponse(buffer, "image/png", "public, max-age=300")
  } catch (_) {
    try {
      const icoPath = path.join(process.cwd(), "public", "favicon.ico")
      const buffer = await fs.readFile(icoPath)
      return buildImageResponse(buffer, "image/x-icon", "public, max-age=300")
    } catch (_err) {
      return new NextResponse(null, { status: 404 })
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
    if (
      lowerPath === "/favicon.ico" ||
      lowerPath === "/api/tenant-favicon" ||
      isDefaultFaviconUrl(lowerPath)
    ) {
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
