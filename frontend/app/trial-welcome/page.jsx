"use client"

import React, { Suspense, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { CheckCircle2, AlertTriangle, ArrowRight, Sparkles } from "lucide-react"
import { exchangeTrialHandoff } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"

function clearStaleBrowserSession() {
  if (typeof window === "undefined") return

  const staticKeys = [
    "token",
    "leadflow_token",
    "leadflow_user",
    "leadflow_tenant_id",
    "leadflow_user_role",
    "leadflow_session_tenant",
    "leadflow_active_tenant",
    "leadflow_active_workspace",
    "leadflow_active_workspace_tenant",
    "leadflow_account_entitlements",
  ]

  try {
    staticKeys.forEach((key) => localStorage.removeItem(key))
    Object.keys(localStorage)
      .filter((key) => key.startsWith("leadflow_active_workspace:") || key.startsWith("__branding_"))
      .forEach((key) => localStorage.removeItem(key))
  } catch (_) {}

  try {
    sessionStorage.clear()
  } catch (_) {}

  try {
    const cookieNames = ["token", "client_token", "superadmin_token", "active_tenant_id", "leadflow_token"]
    cookieNames.forEach((name) => {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; path=/`
    })
  } catch (_) {}
}

function TrialWelcomeContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { setSession } = useAuth()
  const code = searchParams.get("code") || ""

  const [state, setState] = useState("verifying") // "verifying" | "success" | "error"
  const [errorMessage, setErrorMessage] = useState("")
  const [companyName, setCompanyName] = useState("")
  const attemptedRef = useRef(false)

  useEffect(() => {
    if (attemptedRef.current) return
    attemptedRef.current = true

    clearStaleBrowserSession()

    const cleanCode = code.trim()
    if (!cleanCode) {
      setState("error")
      setErrorMessage("This trial activation link has expired or was already used.")
      return
    }

    let cancelled = false

    const completeHandoff = async () => {
      try {
        await setSession(null)
        const res = await exchangeTrialHandoff(cleanCode)
        if (cancelled) return

        if (res?.success && res?.data?.user) {
          setCompanyName(res.data.user.account?.companyName || res.data.user.name || "")
          await setSession(
            res.data.user,
            res.data.accountEntitlements || res.data.user.account?.entitlements || null,
            res.data.token || null
          )
          if (cancelled) return
          setState("success")
          router.replace("/dashboard")
        } else {
          setState("error")
          setErrorMessage(
            res?.error || "This trial activation link has expired or was already used."
          )
        }
      } catch (_err) {
        if (cancelled) return
        setState("error")
        setErrorMessage("This trial activation link has expired or was already used.")
      }
    }

    completeHandoff()

    return () => {
      cancelled = true
    }
  }, [code, router, setSession])

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 sm:p-8 text-center space-y-5">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold">
          <Sparkles className="w-3.5 h-3.5" />
          <span>Leads365 15-Day Free Trial</span>
        </div>

        {state === "verifying" && (
          <div className="space-y-3 py-2">
            <div className="w-11 h-11 mx-auto rounded-full border-4 border-indigo-600 border-t-transparent animate-spin" />
            <h1 className="text-xl font-bold text-slate-900">Setting up your CRM workspace...</h1>
            <p className="text-sm text-slate-600">
              Signing you into your new 15-day Leads365 free trial account. Please wait a moment.
            </p>
          </div>
        )}

        {state === "success" && (
          <div className="space-y-3 py-2">
            <div className="w-12 h-12 mx-auto rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Welcome{companyName ? `, ${companyName}` : ""}!
            </h1>
            <p className="text-sm text-slate-600">
              Your 15-day free trial is active. Redirecting you into your CRM workspace...
            </p>
          </div>
        )}

        {state === "error" && (
          <div className="space-y-4 py-1">
            <div className="w-12 h-12 mx-auto rounded-full bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-xl font-bold text-slate-900">Activation Link Unavailable</h1>
              <p className="text-sm text-slate-600">
                {errorMessage || "This trial activation link has expired or was already used."}
              </p>
              <p className="text-xs text-slate-500">
                Your trial account is ready — you can sign in anytime using the work email and password you registered with.
              </p>
            </div>
            <Link
              href="/portal/login"
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition-colors"
            >
              <span>Go to Login</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        )}
      </div>
    </div>
  )
}

export default function TrialWelcomePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50">
          <div className="w-9 h-9 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <TrialWelcomeContent />
    </Suspense>
  )
}
