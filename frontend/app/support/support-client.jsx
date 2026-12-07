"use client"

import { useEffect, useState } from "react"
import { useSearchParams } from "next/navigation"
import {
  Ticket,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Send,
  ShieldAlert,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import { useBranding } from "@/lib/branding-context"
import { TICKET_CATEGORY_OPTIONS } from "@/lib/ticket-ui"

export default function SupportClient() {
  const searchParams = useSearchParams()
  const { branding } = useBranding()

  const tenantSlug =
    searchParams.get("tenant") ||
    searchParams.get("slug") ||
    searchParams.get("tenantSlug") ||
    ""
  const workspaceSlug =
    searchParams.get("workspace") || searchParams.get("ws") || ""

  const [portalConfig, setPortalConfig] = useState(null)
  const [configLoading, setConfigLoading] = useState(true)
  const [portalNotFound, setPortalNotFound] = useState(false)

  const [customerName, setCustomerName] = useState("")
  const [customerPhone, setCustomerPhone] = useState("")
  const [customerEmail, setCustomerEmail] = useState("")
  const [category, setCategory] = useState("general")
  const [subject, setSubject] = useState("")
  const [description, setDescription] = useState("")
  const [website, setWebsite] = useState("") // Honeypot

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const [submittedTicketNumber, setSubmittedTicketNumber] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    async function loadConfig() {
      try {
        setConfigLoading(true)
        setPortalNotFound(false)
        const res = await apiClient.getPublicTicketPortalConfig(
          { tenantSlug, workspaceSlug },
          { signal: controller.signal }
        )
        if (!active) return
        setPortalConfig(res?.data || null)
      } catch (err) {
        if (!active || err?.name === "AbortError") return
        setPortalConfig(null)
        if (err?.status === 404) {
          setPortalNotFound(true)
        }
      } finally {
        if (active) setConfigLoading(false)
      }
    }

    loadConfig()

    return () => {
      active = false
      controller.abort()
    }
  }, [tenantSlug, workspaceSlug])

  const brandName =
    portalConfig?.displayName ||
    portalConfig?.companyName ||
    (branding?.isWhiteLabel ? branding.displayName || branding.companyName : "") ||
    "Support Center"
  const brandLogo =
    portalConfig?.logoUrl || (branding?.isWhiteLabel ? branding.logoUrl : "") || ""
  const brandColor =
    portalConfig?.primaryColor ||
    (branding?.isWhiteLabel && branding.primaryColor) ||
    "#4f46e5"

  const handleReset = () => {
    setSubmittedTicketNumber("")
    setSubject("")
    setDescription("")
    setCategory("general")
    setError("")
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return

    const trimmedName = customerName.trim()
    const trimmedPhone = customerPhone.trim()
    const trimmedEmail = customerEmail.trim()
    const trimmedSubject = subject.trim()
    const trimmedDescription = description.trim()

    if (!trimmedName) {
      setError("Please enter your full name.")
      return
    }
    if (!trimmedPhone && !trimmedEmail) {
      setError("Please provide a phone number or email address so we can reach you.")
      return
    }
    if (trimmedSubject.length < 3 || trimmedSubject.length > 200) {
      setError("Subject must be between 3 and 200 characters.")
      return
    }
    if (!trimmedDescription) {
      setError("Please describe your issue.")
      return
    }

    try {
      setSubmitting(true)
      setError("")

      const payload = {
        customerName: trimmedName,
        customerPhone: trimmedPhone,
        customerEmail: trimmedEmail,
        category,
        subject: trimmedSubject,
        description: trimmedDescription,
        website,
      }
      if (tenantSlug) payload.tenantSlug = tenantSlug
      if (workspaceSlug) payload.workspaceSlug = workspaceSlug

      const res = await apiClient.submitPublicTicket(payload)
      if (res?.isRateLimit || res?.status === 429) {
        const retryNote = res.retryAfter ? ` (try again in ~${res.retryAfter}s)` : ""
        setError(`${res.error}${retryNote}`)
        return
      }

      setSubmittedTicketNumber(res?.ticketNumber || "SUBMITTED")
    } catch (err) {
      setError(err?.message || "Failed to submit support request.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6">
      <div className="max-w-xl w-full mx-auto space-y-6">
        {/* Branded Header */}
        <div className="text-center space-y-2.5">
          {brandLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={brandLogo}
              alt={brandName}
              className="h-12 w-auto mx-auto object-contain rounded-lg"
            />
          ) : (
            <div
              className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center text-white shadow-sm"
              style={{ backgroundColor: brandColor }}
            >
              <Ticket className="w-6 h-6" />
            </div>
          )}
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              {brandName} Support
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              Submit a ticket and our support team will follow up with you shortly.
            </p>
          </div>
        </div>

        {/* Main Card */}
        {configLoading ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 shadow-sm flex flex-col items-center justify-center gap-2.5 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            <span className="text-xs font-medium">Loading support portal...</span>
          </div>
        ) : portalNotFound ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-sm text-center space-y-3">
            <div className="w-11 h-11 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <h2 className="text-base font-bold text-slate-900">
              Support Portal Not Found
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed max-w-sm mx-auto">
              We could not identify an active support portal for this address. Please access this page via your company&apos;s custom support URL or include a valid <code className="bg-slate-100 px-1 py-0.5 rounded">?tenant=&lt;slug&gt;</code> parameter.
            </p>
          </div>
        ) : submittedTicketNumber ? (
          <div className="bg-white rounded-2xl border border-emerald-200 p-8 shadow-sm text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto border border-emerald-200">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-slate-900">
                Support Request Submitted
              </h2>
              <p className="text-xs text-slate-600">
                Your ticket reference number is:
              </p>
              <div className="inline-flex items-center px-3.5 py-1.5 rounded-xl bg-slate-900 text-white font-mono text-sm font-bold tracking-wide mt-1">
                #{submittedTicketNumber}
              </div>
              <p className="text-xs text-slate-500 pt-1">
                Please keep this ticket number for future reference. Our support team will reach out soon.
              </p>
            </div>
            <div className="pt-2">
              <button
                type="button"
                onClick={handleReset}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white shadow-2xs transition-opacity hover:opacity-95 cursor-pointer"
                style={{ backgroundColor: brandColor }}
              >
                Submit Another Request
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-7 shadow-sm space-y-4"
          >
            {error && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {/* Honeypot anti-spam field */}
            <div className="hidden" aria-hidden="true">
              <label htmlFor="support-website">Website</label>
              <input
                id="support-website"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Your Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Enter your full name"
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Phone Number
                </label>
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                >
                  {TICKET_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Subject <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[11px] text-slate-400">
                    {subject.length}/200
                  </span>
                </div>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Brief summary of your issue"
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Description <span className="text-rose-500">*</span>
              </label>
              <textarea
                required
                rows={5}
                maxLength={5000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Provide full details so our team can assist you faster..."
                className="w-full p-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-y"
              />
            </div>

            <div className="pt-1 flex items-center justify-between gap-3">
              <span className="text-[11px] text-slate-400">
                Provide at least phone or email for updates.
              </span>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 px-5 rounded-xl text-white text-xs font-semibold shadow-sm transition-opacity hover:opacity-95 flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: brandColor }}
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{submitting ? "Submitting..." : "Submit Request"}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
