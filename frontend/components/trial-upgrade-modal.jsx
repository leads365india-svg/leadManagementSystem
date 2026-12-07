"use client"

import React, { useState } from "react"
import { toast } from "react-hot-toast"
import {
  X,
  Phone,
  Mail,
  MessageCircle,
  Copy,
  Check,
  Sparkles,
  ShieldCheck,
  Users,
} from "lucide-react"
import { useAuth } from "@/lib/auth-context"

export const TRIAL_ACTIVATION_CONTACT = {
  phoneDisplay: "+91 96105 65551",
  phoneHref: "tel:+919610565551",
  whatsappNumber: "919610565551",
  email: "teamleads365@gmail.com",
}

export function buildActivationContactLinks({ tenantId = "", companyName = "", reason = "", targetPlan = "" } = {}) {
  const cleanCompany = companyName || "My CRM Workspace"
  const cleanTenant = tenantId || "N/A"
  const planLine = targetPlan ? ` -> ${targetPlan}` : ""
  const contextLine = reason ? ` (${reason})` : ""

  const waMessage = `Hi Leads365 Team, please activate/upgrade our CRM account${planLine}${contextLine}.\nCompany: ${cleanCompany}\nAccount ID: ${cleanTenant}`
  const whatsappHref = `https://wa.me/${TRIAL_ACTIVATION_CONTACT.whatsappNumber}?text=${encodeURIComponent(waMessage)}`

  const mailSubject = `Upgrade / Activate Leads365 Account${planLine} - ${cleanCompany} (${cleanTenant})`
  const mailBody = `Hello Leads365 Team,\n\nWe would like to upgrade/activate our Leads365 workspace${planLine}${contextLine}.\n\nCompany Name: ${cleanCompany}\nAccount ID: ${cleanTenant}\n\nPlease share the activation / payment steps.\n`
  const emailHref = `mailto:${TRIAL_ACTIVATION_CONTACT.email}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`

  return {
    phoneDisplay: TRIAL_ACTIVATION_CONTACT.phoneDisplay,
    phoneHref: TRIAL_ACTIVATION_CONTACT.phoneHref,
    whatsappHref,
    email: TRIAL_ACTIVATION_CONTACT.email,
    emailHref,
  }
}

export default function TrialUpgradeModal({
  open,
  onClose,
  title = "Activate Your Full Leads365 Account",
  subtitle = "Unlock unlimited team members, AI call summaries, sub-projects, and uninterrupted CRM access.",
  reason = "",
  targetPlan = "",
}) {
  const { user, accountEntitlements } = useAuth()
  const [copiedId, setCopiedId] = useState(false)

  if (!open) return null

  const tenantId = user?.tenantId || user?.account?.accountId || "—"
  const companyName =
    user?.account?.companyName || user?.account?.displayName || "Your Organization"
  const currentPlanLabel =
    accountEntitlements?.planName ||
    (accountEntitlements?.isTrial ? "15-Day Free Trial" : "Standard Plan")
  const contacts = buildActivationContactLinks({ tenantId, companyName, reason, targetPlan })

  const handleCopyAccountId = async () => {
    if (!tenantId || tenantId === "—") return
    try {
      await navigator.clipboard.writeText(tenantId)
      setCopiedId(true)
      toast.success("Account ID copied to clipboard")
      setTimeout(() => setCopiedId(false), 2000)
    } catch (_) {
      toast.error("Unable to copy Account ID")
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trial-upgrade-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 bg-gradient-to-r from-indigo-50 via-white to-violet-50 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 id="trial-upgrade-modal-title" className="text-sm font-bold text-slate-900">
                {title}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close activation modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* Account Reference Card */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/90 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 font-medium">Company Name</span>
              <span className="font-bold text-slate-900 truncate max-w-[220px]">{companyName}</span>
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
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition-colors cursor-pointer"
                    title="Copy Account ID"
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
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
              <span className="text-slate-500 font-medium">Current Plan</span>
              <span className="font-semibold text-slate-900">{currentPlanLabel}</span>
            </div>
            {targetPlan && (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                <span className="text-slate-500 font-medium">Requested Upgrade</span>
                <span className="font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded">
                  {targetPlan}
                </span>
              </div>
            )}
            {accountEntitlements?.isTrial && (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                <span className="text-slate-500 font-medium">Trial Status</span>
                <span className="font-semibold text-amber-700">
                  {accountEntitlements.isTrialExpired
                    ? "15-Day Trial Expired"
                    : `Free Trial (${accountEntitlements.daysRemaining ?? 0} day(s) remaining)`}
                </span>
              </div>
            )}
          </div>

          {/* What Unlocks */}
          <div className="grid grid-cols-2 gap-2">
            <div className="p-2.5 rounded-xl bg-indigo-50/60 border border-indigo-100 flex items-center gap-2 text-indigo-950 font-medium">
              <Users className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Admin &amp; Staff Seats</span>
            </div>
            <div className="p-2.5 rounded-xl bg-indigo-50/60 border border-indigo-100 flex items-center gap-2 text-indigo-950 font-medium">
              <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>AI, Recording &amp; Modules</span>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed flex items-start gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>
              Share your Account ID (<strong className="font-mono text-slate-700">{tenantId}</strong>) with our team via WhatsApp, phone, or email for instant full activation.
            </span>
          </p>

          {/* Direct Contact Actions */}
          <div className="space-y-2 pt-1">
            <a
              href={contacts.whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-sm transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>WhatsApp Support ({contacts.phoneDisplay})</span>
            </a>

            <div className="grid grid-cols-2 gap-2">
              <a
                href={contacts.phoneHref}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold transition-colors"
              >
                <Phone className="w-3.5 h-3.5" />
                <span>Call Sales</span>
              </a>
              <a
                href={contacts.emailHref}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold border border-slate-200 transition-colors"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Email Us</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
