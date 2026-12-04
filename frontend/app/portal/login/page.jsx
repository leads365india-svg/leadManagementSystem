import { headers } from "next/headers"
import { Suspense, cache } from "react"
import { normalizeHostname, isWhiteLabelDomain } from "@/lib/domain"
import { buildMetadataIcons, fetchDomainBrandingServer } from "@/lib/server-branding"
import PortalLoginClient from "./portal-login-client"

/**
 * Server-side memoized branding retriever for white-label domains.
 * Allows SSR to fetch and embed tenant branding in initial HTML before first paint,
 * eliminating any flash of generic "Client CRM Portal Login" or "Tenant Account ID".
 */
const fetchServerBrandingResult = cache(async (queryHost) => {
  return fetchDomainBrandingServer(queryHost, 2000)
})

export async function generateMetadata({ searchParams }) {
  const headerList = await headers()
  const rawHost =
    headerList.get("x-forwarded-host") ||
    headerList.get("host") ||
    ""
  const host = normalizeHostname(rawHost)

  const resolvedParams = searchParams ? await searchParams : {}
  const testDomain = resolvedParams.domain || resolvedParams.test_domain || ""
  const queryHost = testDomain ? normalizeHostname(testDomain) : host

  const { branding } = await fetchServerBrandingResult(queryHost)
  const icons = buildMetadataIcons(branding)

  if (branding?.isWhiteLabel) {
    const brandTitle =
      branding.browserPageTitle ||
      branding.displayName ||
      branding.companyName ||
      "Client CRM"
    return {
      title: `${brandTitle} - Sign In`,
      description: `Sign in to access ${brandTitle}'s CRM workspace`,
      icons,
    }
  }

  return {
    title: "Client CRM Portal Login - Leads365",
    description: "Sign in with your Leads Account Administrator credentials",
    icons,
  }
}

export default async function PortalLoginPage({ searchParams }) {
  const headerList = await headers()
  const rawHost =
    headerList.get("x-forwarded-host") ||
    headerList.get("host") ||
    ""
  const host = normalizeHostname(rawHost)

  const resolvedParams = searchParams ? await searchParams : {}
  const testDomain = resolvedParams.domain || resolvedParams.test_domain || ""
  const queryHost = testDomain ? normalizeHostname(testDomain) : host

  const { branding: initialBranding, confirmedNonWhiteLabel } = await fetchServerBrandingResult(queryHost)
  const initialIsWhiteLabel = Boolean(initialBranding?.isWhiteLabel)
  const initialIsWhiteLabelCandidate =
    (isWhiteLabelDomain(queryHost) || Boolean(testDomain)) && !confirmedNonWhiteLabel

  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50">
          <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
        </div>
      }
    >
      <PortalLoginClient
        initialBranding={initialBranding}
        initialHost={queryHost || host}
        initialIsWhiteLabelCandidate={initialIsWhiteLabelCandidate}
        initialIsWhiteLabel={initialIsWhiteLabel}
        initialSearchParams={resolvedParams}
      />
    </Suspense>
  )
}
