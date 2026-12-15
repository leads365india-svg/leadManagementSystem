"use client"

import React, { useEffect, useState, Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { toast } from "react-hot-toast"
import { Share2, CheckCircle2, AlertTriangle, ArrowLeft, Loader2 } from "lucide-react"
import { apiClient } from "@/lib/api"

function MetaOAuthCallbackInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [pages, setPages] = useState([])
  const [connectingPageId, setConnectingPageId] = useState(null)

  const code = searchParams.get("code") || ""
  const state = searchParams.get("state") || ""
  const oauthError = searchParams.get("error_description") || searchParams.get("error") || ""

  useEffect(() => {
    let cancelled = false

    async function runExchange() {
      if (oauthError) {
        setError(`Facebook authorization cancelled or failed: ${oauthError}`)
        setLoading(false)
        return
      }
      if (!code || !state) {
        setError("Missing OAuth code or state parameter. Please restart the Facebook connection flow from Settings.")
        setLoading(false)
        return
      }

      try {
        setLoading(true)
        const res = await apiClient.exchangeMetaOAuth(code, state)
        if (cancelled) return
        if (res?.success) {
          setPages(Array.isArray(res.pages) ? res.pages : [])
        } else {
          setError(res?.error || "Failed to exchange Facebook OAuth authorization code.")
        }
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || "Failed to verify Meta OAuth state or fetch Facebook Pages.")
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    runExchange()
    return () => {
      cancelled = true
    }
  }, [code, state, oauthError])

  const handleSelectPage = async (page) => {
    try {
      setConnectingPageId(page.pageId)
      const res = await apiClient.selectMetaOAuthPage({
        state,
        pageId: page.pageId,
        accessToken: page.accessToken,
      })
      if (res?.success) {
        toast.success(res.message || `Connected "${page.pageName}" to Leads 365`)
        router.replace("/settings/integrations?tab=meta")
      } else {
        toast.error(res?.error || "Failed to connect selected Page")
      }
    } catch (err) {
      toast.error(err?.message || "Failed to connect selected Page")
    } finally {
      setConnectingPageId(null)
    }
  }

  return (
    <div className="max-w-2xl mx-auto py-10 px-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-6 bg-blue-50/40 border-b border-blue-100 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Share2 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-slate-900">Select Facebook Page to Connect</h1>
            <p className="text-xs text-slate-600">
              Choose the Facebook Page whose Lead Ads (Facebook &amp; Instagram Instant Forms) should flow into this workspace.
            </p>
          </div>
        </div>

        <div className="p-6 space-y-4">
          {loading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-slate-600">
              <Loader2 className="w-7 h-7 text-blue-600 animate-spin" />
              <p className="text-xs font-semibold">Verifying Meta OAuth session and loading your Pages...</p>
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold">Connection Failed</div>
                <div>{error}</div>
              </div>
            </div>
          ) : pages.length === 0 ? (
            <div className="p-5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-2">
              <div className="font-bold">No Manageable Facebook Pages Found</div>
              <p>
                Ensure your Facebook account has Admin / Full Control access to at least one Facebook Page and granted
                the requested Lead Ads permissions during login.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {pages.map((page) => (
                <div
                  key={page.pageId}
                  className="p-4 rounded-xl border border-slate-200 hover:border-blue-300 bg-slate-50/50 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">
                      {page.pageName || "Unnamed Page"}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      Page ID: {page.pageId}
                      {page.category ? ` • ${page.category}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={connectingPageId === page.pageId}
                    onClick={() => handleSelectPage(page)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    {connectingPageId === page.pageId ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Connecting...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Connect Page
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="pt-4 border-t border-slate-100">
            <Link
              href="/settings/integrations?tab=meta"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Lead Feeds &amp; Integrations
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function MetaOAuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[60vh] flex items-center justify-center text-xs text-slate-500">
          Loading Facebook Page selection...
        </div>
      }
    >
      <MetaOAuthCallbackInner />
    </Suspense>
  )
}
