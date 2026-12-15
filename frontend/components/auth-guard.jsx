"use client"

import React, { useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { useAuth } from "@/lib/auth-context"
import { isPublicCompliancePath, isWhiteLabelDomain, buildPortalLoginRedirectUrl } from "@/lib/domain"
import TrialExpiredWall from "@/components/trial-expired-wall"

const PUBLIC_EXACT_ROUTES = new Set([
  "/",
  "/portal/login",
  "/super-admin/login",
  "/login",
  "/trial-welcome",
  "/support",
  "/privacy",
  "/data-deletion",
])

function isExemptRoute(pathname) {
  if (!pathname) return true

  // Public compliance pages (/privacy, /data-deletion, including trailing slashes)
  if (isPublicCompliancePath(pathname)) return true

  // Root platform router handles its own redirection flow
  if (pathname === "/") return true

  // Public login & customer support portal routes
  if (PUBLIC_EXACT_ROUTES.has(pathname)) return true
  if (pathname.startsWith("/trial-welcome")) return true
  if (pathname.startsWith("/support/")) return true
  if (pathname.startsWith("/portal/login")) return true
  if (pathname.startsWith("/super-admin/login")) return true

  // Delegated layout guards
  if (pathname.startsWith("/super-admin")) return true
  if (pathname.startsWith("/portal")) return true

  return false
}

export default function AuthGuard({ children }) {
  const pathname = usePathname()
  const router = useRouter()
  const { user, accountEntitlements, status, loading, activeTenant } = useAuth()
  const [urlTenant, setUrlTenant] = useState(null)

  useEffect(() => {
    if (typeof window !== "undefined") {
      setUrlTenant(new URLSearchParams(window.location.search).get("tenant"))
    }
  }, [pathname])

  const isExempt = isExemptRoute(pathname)

  useEffect(() => {
    // If route has its own guard or is public, do nothing here
    if (isExempt) return

    // On white-label domains, super-admin routes are strictly forbidden
    if (typeof window !== "undefined" && isWhiteLabelDomain(window.location.hostname)) {
      if (pathname.startsWith("/super-admin")) {
        router.replace(buildPortalLoginRedirectUrl())
        return
      }
    }

    // If session check finished and user is not authenticated, redirect to portal login
    if (status === "unauthenticated") {
      router.replace(buildPortalLoginRedirectUrl())
      return
    }

    // Role-specific enforcement: Super Admin sessions without active tenant should be guided to Super Admin console
    if (status === "authenticated" && user?.role === "super_admin") {
      const activeTenant = typeof window !== "undefined" ? localStorage.getItem("leadflow_active_tenant") : null
      const urlTenant = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tenant") : null
      const effectiveTenant = activeTenant || urlTenant || user?.tenantId

      if (urlTenant && typeof window !== "undefined") {
        localStorage.setItem("leadflow_active_tenant", urlTenant)
      }

      if (!effectiveTenant) {
        if (typeof window !== "undefined" && isWhiteLabelDomain(window.location.hostname)) {
          router.replace(buildPortalLoginRedirectUrl())
        } else {
          router.replace("/super-admin")
        }
        return
      }

      if (user?.account && user.account.status === "suspended") {
        if (typeof window !== "undefined") {
          localStorage.removeItem("leadflow_active_tenant")
        }
        router.replace("/super-admin")
        return
      }
    }
  }, [isExempt, pathname, status, user, router])

  // Public routes or delegated layouts render immediately
  if (isExempt) {
    return <>{children}</>
  }

  // Loading state while verifying authentication for protected CRM routes
  if (loading || status === "idle") {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center bg-slate-50 text-slate-600">
        <div className="flex flex-col items-center space-y-3.5">
          <div className="w-9 h-9 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Verifying session...
          </p>
        </div>
      </div>
    )
  }

  // If unauthenticated or Super Admin without active tenant redirecting, hold rendering to prevent UI flash
  const hasSuperAdminTenant = Boolean(
    (activeTenant || urlTenant || user?.tenantId) &&
    (!user?.account || user.account.status !== "suspended")
  )
  if (status === "unauthenticated" || (status === "authenticated" && user?.role === "super_admin" && !hasSuperAdminTenant)) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center bg-slate-50 text-slate-600">
        <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (status === "authenticated" && user?.role !== "super_admin" && accountEntitlements?.isTrialExpired) {
    return <TrialExpiredWall />
  }

  // Authenticated Client CRM user (e.g. account_admin)
  return <>{children}</>
}
