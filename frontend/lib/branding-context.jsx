"use client"

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from "react"
import { usePathname } from "next/navigation"
import { apiClient } from "@/lib/api"
import { isPublicCompliancePath, isWhiteLabelDomain, normalizeHostname } from "@/lib/domain"
import {
  applyFaviconToDocument,
  isSuperAdminPathname,
  resolveTenantFaviconUrl,
} from "@/lib/favicon"
import { useAuth } from "@/lib/auth-context"

const DEFAULT_BRANDING = {
  displayName: "LeadFlow",
  companyName: "LeadFlow CRM",
  pageTitle: "LeadFlow - Lead Management System",
  logoUrl: "",
  primaryColor: "#4f46e5",
  customDomain: "",
  accountId: "",
  status: "active",
  isWhiteLabel: false,
}

const BrandingContext = createContext({
  branding: DEFAULT_BRANDING,
  isWhiteLabel: false,
  loading: false,
  refreshBranding: async () => {},
})

function readBrandingCache(cacheKey) {
  if (typeof window === "undefined" || !cacheKey) return null
  try {
    const raw = sessionStorage.getItem(cacheKey) || localStorage.getItem(cacheKey)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && (parsed.displayName || parsed.companyName || parsed.logoUrl)) {
      return parsed
    }
  } catch (_e) {}
  return null
}

function writeBrandingCache(cacheKey, resolved) {
  if (typeof window === "undefined" || !cacheKey) return
  try {
    const serialized = JSON.stringify(resolved)
    sessionStorage.setItem(cacheKey, serialized)
    localStorage.setItem(cacheKey, serialized)
  } catch (_e) {}
}

function clearBrandingCache(cacheKey) {
  if (typeof window === "undefined" || !cacheKey) return
  try {
    sessionStorage.removeItem(cacheKey)
    localStorage.removeItem(cacheKey)
  } catch (_e) {}
}

function hasExplicitBrandingQueryParam() {
  if (typeof window === "undefined") return false
  const urlParams = new URLSearchParams(window.location.search)
  return Boolean(
    urlParams.get("domain") ||
      urlParams.get("test_domain") ||
      urlParams.get("tenant") ||
      urlParams.get("organization") ||
      urlParams.get("org")
  )
}

export function BrandingProvider({ children }) {
  const pathname = usePathname()
  const { user, activeWorkspace, workspaces } = useAuth()
  const [branding, setBranding] = useState(DEFAULT_BRANDING)
  const [isWhiteLabel, setIsWhiteLabel] = useState(false)
  const [loading, setLoading] = useState(false)

  const appliedTenantTitleRef = useRef(false)
  const pathnameRef = useRef(pathname)
  pathnameRef.current = pathname
  const userAccountRef = useRef(user?.account || null)
  useEffect(() => {
    userAccountRef.current = user?.account || null
  }, [user?.account])

  // Apply visual branding to document (title, CSS theme variables, and tab favicon)
  const applyBrandingToDOM = useCallback((brandData) => {
    if (typeof window === "undefined" || !brandData) return

    const activePath = pathnameRef.current || window.location.pathname || ""
    if (isPublicCompliancePath(activePath)) {
      return
    }
    if (isSuperAdminPathname(activePath)) {
      if (appliedTenantTitleRef.current) {
        document.title = DEFAULT_BRANDING.pageTitle
        appliedTenantTitleRef.current = false
      }
      document.documentElement.style.setProperty("--brand-primary", DEFAULT_BRANDING.primaryColor)
      applyFaviconToDocument("")
      return
    }

    const hasTenantBranding = Boolean(
      brandData.accountId || brandData.isWhiteLabel || brandData.logoUrl
    )

    // 1. Update document title when tenant/white-label branding is active,
    //    or reset if transitioning back to unbranded platform view.
    if (hasTenantBranding) {
      const isLoginPage = activePath.startsWith("/portal/login")
      const brandName = brandData.displayName || brandData.companyName
      let title = brandData.pageTitle || (brandName ? `${brandName} CRM` : null)
      if (isLoginPage && brandName) {
        title = `${brandName} - Sign In`
      }
      if (title) {
        document.title = title
        appliedTenantTitleRef.current = true
      }
    } else if (appliedTenantTitleRef.current) {
      document.title = DEFAULT_BRANDING.pageTitle
      appliedTenantTitleRef.current = false
    }

    // 2. Set dynamic brand primary CSS custom property
    if (brandData.primaryColor) {
      document.documentElement.style.setProperty("--brand-primary", brandData.primaryColor)
    }

    // 3. Always sync browser tab favicon with tenant logo (or default Leads365 favicon)
    applyFaviconToDocument(resolveTenantFaviconUrl(brandData, activePath))
  }, [])

  // Resolve branding on initial mount based on current hostname or query params
  const resolveDomainBranding = useCallback(async () => {
    if (typeof window === "undefined") return

    const activePath = pathnameRef.current || window.location.pathname || ""
    if (isPublicCompliancePath(activePath)) {
      setIsWhiteLabel(false)
      setBranding(DEFAULT_BRANDING)
      return
    }
    if (isSuperAdminPathname(activePath)) {
      setIsWhiteLabel(false)
      setBranding(DEFAULT_BRANDING)
      applyBrandingToDOM(DEFAULT_BRANDING)
      return
    }

    const host = normalizeHostname(window.location.hostname)
    const urlParams = new URLSearchParams(window.location.search)
    const testDomain = urlParams.get("domain") || urlParams.get("test_domain") || ""
    const queryTenant = urlParams.get("tenant") || urlParams.get("organization") || urlParams.get("org") || ""
    const queryWorkspace = urlParams.get("workspace") || urlParams.get("ws") || ""

    const effectiveHost = testDomain ? normalizeHostname(testDomain) : host
    const isSharedLeadsHost = effectiveHost === "crm.leads365.in" && !testDomain
    const domainIsWhiteLabel = !isSharedLeadsHost && (isWhiteLabelDomain(effectiveHost) || Boolean(testDomain))

    setIsWhiteLabel(domainIsWhiteLabel)

    // Lookup identifier: domain host or test domain or query tenant/organization
    const lookupIdentifier = testDomain || (domainIsWhiteLabel ? effectiveHost : queryTenant)
    if (!lookupIdentifier) {
      setIsWhiteLabel(false)
      if (!userAccountRef.current) {
        setBranding(DEFAULT_BRANDING)
        applyBrandingToDOM(DEFAULT_BRANDING)
      }
      return
    }

    try {
      setLoading(true)
      const cacheKey = `__branding_${lookupIdentifier}${queryWorkspace ? `:${queryWorkspace}` : ""}`
      const cached = readBrandingCache(cacheKey)
      if (cached) {
        const resolved = {
          ...DEFAULT_BRANDING,
          ...cached,
          isWhiteLabel: Boolean(cached.isWhiteLabel),
        }
        setBranding(resolved)
        setIsWhiteLabel(Boolean(resolved.isWhiteLabel))
        applyBrandingToDOM(resolved)
      }

      const shouldQueryDomainBranding = Boolean(domainIsWhiteLabel || testDomain)
      let res = shouldQueryDomainBranding ? await apiClient.getBranding(lookupIdentifier) : null
      if (res && res.success && res.data && res.data.isWhiteLabel) {
        const data = res.data
        const resolved = {
          displayName: data.displayName || data.companyName || "Client CRM",
          companyName: data.companyName || data.displayName || "Client CRM",
          pageTitle: data.browserPageTitle || data.displayName || data.companyName || "Client CRM Portal",
          browserPageTitle: data.browserPageTitle || data.displayName || data.companyName || "Client CRM Portal",
          logoUrl: data.logoUrl || "",
          primaryColor: data.brandPrimaryColor || "#4f46e5",
          brandPrimaryColor: data.brandPrimaryColor || "#4f46e5",
          customDomain: effectiveHost,
          tenantId: data.tenantId || data.accountId || "",
          accountId: data.accountId || data.tenantId || "",
          isWorkspaceDomain: Boolean(data.isWorkspaceDomain),
          status: "active",
          isWhiteLabel: true,
        }
        setBranding(resolved)
        setIsWhiteLabel(true)
        applyBrandingToDOM(resolved)
        writeBrandingCache(cacheKey, resolved)
      } else if (queryTenant || (!domainIsWhiteLabel && lookupIdentifier)) {
        res = await apiClient.getTenantInfo(queryTenant || lookupIdentifier, queryWorkspace)
        if (res && res.success && res.data) {
          const data = res.data
          const resolved = {
            displayName: data.displayName || data.companyName || "Client CRM",
            companyName: data.companyName || data.displayName || "Client CRM",
            pageTitle: data.pageTitle || data.displayName || data.companyName || "Client CRM Portal",
            browserPageTitle: data.pageTitle || data.displayName || data.companyName || "Client CRM Portal",
            logoUrl: data.logoUrl || "",
            primaryColor: data.primaryColor || "#4f46e5",
            brandPrimaryColor: data.primaryColor || "#4f46e5",
            customDomain: data.customDomain || effectiveHost,
            tenantId: data.accountId || "",
            accountId: data.accountId || "",
            isWorkspaceDomain: Boolean(data.isWorkspaceDomain),
            status: data.status || "active",
            isWhiteLabel: Boolean((domainIsWhiteLabel && effectiveHost !== "crm.leads365.in") || data.customDomain),
          }
          setBranding(resolved)
          setIsWhiteLabel(resolved.isWhiteLabel)
          applyBrandingToDOM(resolved)
          writeBrandingCache(cacheKey, resolved)
        } else {
          setIsWhiteLabel(false)
          if (!userAccountRef.current) {
            setBranding(DEFAULT_BRANDING)
          }
          clearBrandingCache(cacheKey)
        }
      } else {
        setIsWhiteLabel(false)
        if (!userAccountRef.current) {
          setBranding(DEFAULT_BRANDING)
        }
        clearBrandingCache(cacheKey)
      }
    } catch (err) {
      console.warn("Could not fetch domain branding for:", lookupIdentifier, err)
    } finally {
      setLoading(false)
    }
  }, [applyBrandingToDOM])

  // Initial domain branding check and re-check across route transitions
  useEffect(() => {
    resolveDomainBranding()
  }, [resolveDomainBranding, pathname])

  // Synchronize branding with authenticated user account metadata
  // Strictly prohibits cross-tenant contamination: user session from Tenant A cannot override Tenant B domain branding
  // Also strictly isolates Super Admin routes (/super-admin/*) to default Leads365 branding
  useEffect(() => {
    if (isPublicCompliancePath(pathname) || isSuperAdminPathname(pathname)) {
      setIsWhiteLabel(false)
      setBranding(DEFAULT_BRANDING)
      return
    }

    if (user && user.account) {
      if (isWhiteLabel && branding?.accountId) {
        if (user.tenantId && user.tenantId !== branding.accountId) {
          console.warn("Blocked cross-tenant branding contamination from user session:", {
            sessionTenant: user.tenantId,
            domainTenant: branding.accountId,
          })
          return
        }
      }

      const acc = user.account
      setBranding((prev) => {
        // Double-check inside state updater as well
        if (isWhiteLabel && prev.accountId && acc.accountId && acc.accountId !== prev.accountId) {
          return prev
        }
        const isDifferentAccount = Boolean(acc.accountId && prev.accountId !== acc.accountId)
        const base = !isWhiteLabel && isDifferentAccount ? DEFAULT_BRANDING : prev
        const resolvedLogoUrl = base.isWorkspaceDomain
          ? base.logoUrl || acc.logoUrl || ""
          : acc.logoUrl !== undefined
          ? acc.logoUrl || ""
          : isDifferentAccount
          ? ""
          : base.logoUrl
        return {
          ...base,
          displayName: acc.displayName || acc.companyName || base.displayName,
          companyName: acc.companyName || acc.displayName || base.companyName,
          pageTitle: acc.pageTitle || acc.displayName || acc.companyName || base.pageTitle,
          logoUrl: resolvedLogoUrl,
          primaryColor: acc.primaryColor || base.primaryColor,
          customDomain: acc.customDomain || base.customDomain,
          accountId: acc.accountId || base.accountId,
          status: acc.status || base.status,
          isWhiteLabel: base.isWhiteLabel || Boolean(acc.customDomain),
        }
      })
    } else if (!isWhiteLabel && !hasExplicitBrandingQueryParam()) {
      setBranding(DEFAULT_BRANDING)
    }
  }, [user, isWhiteLabel, branding?.accountId, pathname])

  // Apply active workspace logo override when workspace has its own custom logoUrl
  const effectiveBranding = useMemo(() => {
    if (isPublicCompliancePath(pathname) || isSuperAdminPathname(pathname)) {
      return DEFAULT_BRANDING
    }
    if (activeWorkspace && activeWorkspace !== "all" && Array.isArray(workspaces)) {
      const activeWsObj = workspaces.find(
        (w) => (w._id || w.id)?.toString() === activeWorkspace
      )
      if (
        activeWsObj?.branding?.logoUrl &&
        (!branding.accountId || !activeWsObj.tenantId || String(activeWsObj.tenantId) === String(branding.accountId))
      ) {
        return {
          ...branding,
          logoUrl: activeWsObj.branding.logoUrl,
        }
      }
    }
    return branding
  }, [branding, activeWorkspace, workspaces, pathname])

  const effectiveBrandingRef = useRef(effectiveBranding)
  effectiveBrandingRef.current = effectiveBranding

  // Apply resolved branding side-effects cleanly after commit and across route transitions
  useEffect(() => {
    applyBrandingToDOM(effectiveBranding)
  }, [effectiveBranding, pathname, applyBrandingToDOM])

  // Keep asynchronously mounted Next.js metadata icon links synced in-place after navigation
  useEffect(() => {
    if (typeof window === "undefined" || typeof MutationObserver === "undefined" || !document.head) return
    const observer = new MutationObserver((mutations) => {
      const hasAddedIconLink = mutations.some((m) =>
        Array.from(m.addedNodes).some(
          (node) =>
            node?.nodeType === 1 &&
            node.tagName === "LINK" &&
            node.getAttribute("data-tenant-favicon") !== "true" &&
            ["icon", "shortcut icon", "apple-touch-icon"].includes(
              (node.getAttribute("rel") || "").toLowerCase().trim()
            )
        )
      )
      if (hasAddedIconLink) {
        applyFaviconToDocument(
          resolveTenantFaviconUrl(
            effectiveBrandingRef.current,
            pathnameRef.current || window.location.pathname || ""
          )
        )
      }
    })
    observer.observe(document.head, { childList: true })
    return () => observer.disconnect()
  }, [])

  const value = {
    branding: effectiveBranding,
    isWhiteLabel,
    loading,
    refreshBranding: resolveDomainBranding,
  }

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>
}

export function useBranding() {
  const context = useContext(BrandingContext)
  if (!context) {
    throw new Error("useBranding must be used within a BrandingProvider")
  }
  return context
}
