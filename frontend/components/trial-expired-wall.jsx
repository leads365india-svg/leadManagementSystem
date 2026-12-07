"use client"

import React, { useState } from "react"
import { toast } from "react-hot-toast"
import {
  Lock,
  ShieldCheck,
  MessageCircle,
  Phone,
  Mail,
  LogOut,
  Copy,
  Check,
} from "lucide-react"
import { useAuth } from "@/lib/auth-context"
import { buildActivationContactLinks } from "@/components/trial-upgrade-modal"

export default function TrialExpiredWall() {
  const { user, accountEntitlements, logout } = useAuth()
  const [copiedId, setCopiedId] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)

  const tenantId = user?.tenantId || user?.account?.accountId || "—"
  const companyName =
    user?.account?.companyName || user?.account?.displayName || "Your CRM Account"
  const contacts = buildActivationContactLinks({
    tenantId,
    companyName,
    reason: "15-Day Free Trial Expired",
  })

  const endedDateText = accountEntitlements?.trialEndsAt
    ? new Date(accountEntitlements.trialEndsAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : null

  const handleCopyAccountId = async () => {
    if (!tenantId || tenantId === "—") return
    try {
      await navigator.clipboard.writeText(tenantId)
      setCopiedId(true)
      toast.success("Account ID copied")
      setTimeout(() => setCopiedId(false), 2000)
    } catch (_) {
      toast.error("Unable to copy Account ID")
    }
  }

  const handleLogout = async () => {
    if (loggingOut) return
    setLoggingOut(true)
    await logout("/portal/login")
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/80 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trial-expired-heading"
    >
      <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden my-auto">
        <div className="px-6 py-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-violet-950 text-white flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-amber-400/20 border border-amber-300/40 text-amber-300 flex items-center justify-center shrink-0">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h1 id="trial-expired-heading" className="text-lg font-bold leading-snug">
              Your 15-Day Free Trial Has Ended
            </h1>
            <p className="text-xs text-indigo-200 mt-0.5">
              {endedDateText
                ? `Trial ended on ${endedDateText}`
                : "Contact Leads365 to activate full CRM access"}
            </p>
          </div>
        </div>

        <div className="p-6 space-y-5 text-sm">
          <div className="p-3.5 rounded-xl bg-emerald-50/80 border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-950">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong>Your CRM data is safe.</strong> All leads, call logs, recordings, notes, and settings remain securely preserved. Activate your subscription to resume full access right where you left off.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 font-medium">Business Name</span>
              <span className="font-bold text-slate-900 truncate max-w-[260px]">{companyName}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 font-medium">Account ID</span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded">
                  {tenantId}
                </span>
                {tenantId !== "—" && (
                  <button
                    type="button"
                    onClick={handleCopyAccountId}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                  >
                    {copiedId ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span className="text-emerald-700">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2.5 text-xs">
            <a
              href={contacts.whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-sm transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>Request Activation on WhatsApp ({contacts.phoneDisplay})</span>
            </a>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <a
                href={contacts.phoneHref}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold transition-colors"
              >
                <Phone className="w-3.5 h-3.5" />
                <span>Call {contacts.phoneDisplay}</span>
              </a>
              <a
                href={contacts.emailHref}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold border border-slate-200 transition-colors"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Email Support</span>
              </a>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-400">Signed in as {user?.email || "Account User"}</span>
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 border border-rose-200 font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{loggingOut ? "Signing out..." : "Logout"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
