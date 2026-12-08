"use client"

import React, { useEffect, useMemo, useState } from "react"
import {
  X,
  Sparkles,
  CheckCircle2,
  Lock,
  Shield,
  Users,
  Clock,
  Calendar,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  RefreshCw,
} from "lucide-react"
import { toast } from "react-hot-toast"
import { apiClient } from "@/lib/api"

export const FEATURE_META = [
  { key: "callRecording", label: "Call Recording & APK Sync" },
  { key: "aiCallSummary", label: "AI Call Summary & STT" },
  { key: "subProjects", label: "Sub-Projects / Workspaces" },
  { key: "inventoryManagement", label: "Inventory & GST Billing" },
  { key: "smtpIntegration", label: "Custom Email & SMTP" },
  { key: "rolesEditable", label: "Custom Roles & Permissions" },
  { key: "supportTickets", label: "Support Tickets" },
]

export const FALLBACK_PLANS = [
  {
    slug: "standard",
    name: "Standard",
    priceMonthly: 500,
    billingNote: "per user / month",
    features: {
      callRecording: false,
      aiCallSummary: false,
      subProjects: false,
      inventoryManagement: false,
      smtpIntegration: true,
      rolesEditable: true,
      supportTickets: true,
    },
  },
  {
    slug: "professional",
    name: "Professional",
    priceMonthly: 1000,
    billingNote: "per user / month",
    features: {
      callRecording: true,
      aiCallSummary: true,
      subProjects: true,
      inventoryManagement: true,
      smtpIntegration: true,
      rolesEditable: true,
      supportTickets: true,
    },
  },
  {
    slug: "custom",
    name: "Custom",
    priceMonthly: null,
    billingNote: "Flexible enterprise pricing",
    features: {
      callRecording: true,
      aiCallSummary: true,
      subProjects: true,
      inventoryManagement: true,
      smtpIntegration: true,
      rolesEditable: true,
      supportTickets: true,
    },
  },
]

function normalizePlansList(plans) {
  return Array.isArray(plans) && plans.length > 0 ? plans : FALLBACK_PLANS
}

export default function PlanQuotaModal({
  open,
  account,
  plans = [],
  initialMode = "plan",
  onClose,
  onSuccess,
}) {
  const planOptions = useMemo(() => normalizePlansList(plans), [plans])

  const [mode, setMode] = useState("plan")
  const [selectedPlanSlug, setSelectedPlanSlug] = useState("professional")
  const [maxAdmins, setMaxAdmins] = useState("1")
  const [maxStaff, setMaxStaff] = useState("4")
  const [unlimitedStaff, setUnlimitedStaff] = useState(false)
  const [showOverrides, setShowOverrides] = useState(false)
  const [featureOverrides, setFeatureOverrides] = useState({})
  const [notes, setNotes] = useState("")
  const [extendDays, setExtendDays] = useState(15)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState("")

  const currentAccountId = account?.id || account?.accountId

  useEffect(() => {
    if (!open || !account) return

    const isTrial = account.planType === "trial"
    setMode(initialMode === "extend_trial" && isTrial ? "extend_trial" : "plan")

    const initialSlug =
      !isTrial && account.planSlug && planOptions.some((p) => p.slug === account.planSlug)
        ? account.planSlug
        : isTrial
        ? "professional"
        : account.planSlug || "custom"

    setSelectedPlanSlug(initialSlug)

    const currMaxAdmins = account.planLimits?.maxAdmins
    setMaxAdmins(String(currMaxAdmins !== null && currMaxAdmins !== undefined ? currMaxAdmins : 1))

    const currMaxStaff = account.planLimits?.maxStaff
    if (isTrial && (currMaxStaff === 0 || currMaxStaff === undefined)) {
      setUnlimitedStaff(false)
      setMaxStaff("4")
    } else if (currMaxStaff === null || currMaxStaff === undefined) {
      setUnlimitedStaff(true)
      setMaxStaff("4")
    } else {
      setUnlimitedStaff(false)
      setMaxStaff(String(currMaxStaff))
    }

    const basePlan =
      planOptions.find((p) => p.slug === initialSlug) || planOptions[0]
    const seededOverrides = {}
    if (!isTrial && account.planFeatures && initialSlug === account.planSlug) {
      FEATURE_META.forEach((f) => {
        if (
          typeof account.planFeatures[f.key] === "boolean" &&
          Boolean(account.planFeatures[f.key]) !== Boolean(basePlan?.features?.[f.key])
        ) {
          seededOverrides[f.key] = account.planFeatures[f.key]
        }
      })
    }

    setFeatureOverrides(seededOverrides)
    setShowOverrides(Object.keys(seededOverrides).length > 0)
    setNotes(account.trialNotes || "")
    setExtendDays(15)
    setSubmitError("")
  }, [open, account, initialMode, planOptions])

  if (!open || !account) return null

  const activeAdmins = Number(account.seatUsage?.activeAdmins ?? 0)
  const activeStaff = Number(account.seatUsage?.activeStaff ?? 0)
  const isTrialAccount = account.planType === "trial"

  const selectedPlanObj =
    planOptions.find((p) => p.slug === selectedPlanSlug) || planOptions[0]
  const baseFeatures = selectedPlanObj?.features || {}
  const effectiveFeatures = FEATURE_META.reduce((acc, item) => {
    acc[item.key] =
      featureOverrides[item.key] !== undefined
        ? featureOverrides[item.key]
        : Boolean(baseFeatures[item.key])
    return acc
  }, {})

  const handleSelectPlan = (slug) => {
    setSelectedPlanSlug(slug)
    setFeatureOverrides({})
    setSubmitError("")
    if (slug !== "custom" && unlimitedStaff) {
      setUnlimitedStaff(false)
      setMaxStaff((prev) => (prev === "" ? "4" : prev))
    }
  }

  const toggleOverride = (key) => {
    const currentVal = effectiveFeatures[key]
    const nextVal = !currentVal
    setFeatureOverrides((prev) => ({
      ...prev,
      [key]: nextVal,
    }))
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!account.accountId) return
    setSubmitError("")

    if (mode === "extend_trial") {
      const parsedDays = Number(extendDays)
      if (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 365) {
        setSubmitError("Please enter between 1 and 365 days to extend the trial.")
        return
      }
      setSubmitting(true)
      try {
        const res = await apiClient.updateAccountTrialStatus(account.accountId, {
          action: "extend_trial",
          extendDays: Math.floor(parsedDays),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        })
        if (!res?.success) {
          throw new Error(res?.message || res?.error || "Failed to extend trial.")
        }
        toast.success(
          res?.message || `${account.companyName} trial extended by ${Math.floor(parsedDays)} days.`
        )
        await onSuccess?.(res?.data?.account || null)
      } catch (err) {
        const msg = err?.message || "Failed to extend trial."
        setSubmitError(msg)
        toast.error(msg)
      } finally {
        setSubmitting(false)
      }
      return
    }

    const parsedAdmins = Number(maxAdmins)
    if (!Number.isInteger(parsedAdmins) || parsedAdmins < 1) {
      setSubmitError("Admin Accounts quota must be an integer of at least 1.")
      return
    }

    let parsedStaff = null
    if (!unlimitedStaff) {
      const staffNum = Number(maxStaff)
      if (maxStaff === "" || !Number.isInteger(staffNum) || staffNum < 0) {
        setSubmitError("Staff Accounts quota must be a whole number (0 or more).")
        return
      }
      parsedStaff = staffNum
    }

    const sameActivePlan =
      !isTrialAccount &&
      account.planSlug === selectedPlanSlug &&
      selectedPlanObj?.slug === account.planSlug

    setSubmitting(true)
    try {
      const overridesPayload =
        Object.keys(featureOverrides).length > 0 ? featureOverrides : undefined

      let res
      if (sameActivePlan) {
        res = await apiClient.updateAccountQuotas(account.accountId, {
          maxAdmins: parsedAdmins,
          maxStaff: parsedStaff,
          ...(overridesPayload ? { featureOverrides: overridesPayload } : {}),
          trialNotes: notes.trim(),
        })
      } else {
        res = await apiClient.assignAccountPlan(account.accountId, {
          planSlug: selectedPlanSlug,
          maxAdmins: parsedAdmins,
          maxStaff: parsedStaff,
          ...(overridesPayload ? { featureOverrides: overridesPayload } : {}),
          trialNotes: notes.trim(),
        })
      }

      if (!res?.success) {
        throw new Error(res?.message || res?.error || "Failed to update subscription plan.")
      }

      toast.success(
        res?.message ||
          `Updated ${account.companyName} to ${selectedPlanObj?.name || selectedPlanSlug} plan.`
      )
      await onSuccess?.(res?.data?.account || res?.account || null)
    } catch (err) {
      const msg = err?.message || "Failed to save plan and seat quotas."
      setSubmitError(msg)
      toast.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in overflow-y-auto">
      <div
        key={currentAccountId}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full my-6 overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-slate-900">
                {isTrialAccount ? "Upgrade / Assign Subscription Plan" : "Manage Plan & Seat Quotas"}
              </h3>
              <p className="text-[11px] text-slate-500">
                {account.companyName} ({account.accountId})
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 text-xs max-h-[82vh] overflow-y-auto">
          {/* Current Status & Live Seat Usage */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                Current Plan &amp; Live Usage
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  {account.planName || (isTrialAccount ? "15-Day Free Trial" : "Custom")}
                </span>
                <span className="text-[11px] font-medium text-slate-700">
                  Currently active: <strong>{activeAdmins}</strong> Admin(s),{" "}
                  <strong>{activeStaff}</strong> Staff
                </span>
              </div>
            </div>

            {account.trialEndsAt && (
              <div className="text-right">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">
                  Trial Ends At
                </span>
                <span className="font-medium text-slate-700 inline-flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-slate-400" />
                  {new Date(account.trialEndsAt).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  })}
                </span>
              </div>
            )}
          </div>

          {/* Secondary Mode Switcher for Trial Accounts */}
          {isTrialAccount && (
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100">
              <button
                type="button"
                onClick={() => {
                  setMode("plan")
                  setSubmitError("")
                }}
                className={`py-2 px-3 rounded-lg font-semibold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  mode === "plan"
                    ? "bg-white text-indigo-700 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Assign Paid Plan &amp; Seats</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("extend_trial")
                  setSubmitError("")
                }}
                className={`py-2 px-3 rounded-lg font-semibold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  mode === "extend_trial"
                    ? "bg-white text-indigo-700 shadow-2xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Extend Free Trial (+Days)</span>
              </button>
            </div>
          )}

          {submitError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="leading-relaxed font-medium">{submitError}</span>
            </div>
          )}

          {mode === "extend_trial" ? (
            <div className="space-y-3">
              <label className="block text-[11px] font-semibold text-slate-700">
                Additional Trial Days
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={extendDays}
                  onChange={(e) => setExtendDays(e.target.value)}
                  className="w-28 px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  required
                />
                <div className="flex items-center gap-1.5">
                  {[7, 15, 30].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setExtendDays(preset)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                        Number(extendDays) === preset
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                      }`}
                    >
                      +{preset}d
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Extends from current expiry (or from today if already expired) and keeps trial limits (1 Admin seat, 0 Staff seats).
              </p>
            </div>
          ) : (
            <>
              {/* Plan Selector */}
              <div className="space-y-2">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Target Subscription Plan
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {planOptions.map((plan) => {
                    const isSelected = selectedPlanSlug === plan.slug
                    return (
                      <button
                        key={plan.slug}
                        type="button"
                        onClick={() => handleSelectPlan(plan.slug)}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          isSelected
                            ? "border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600/30"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-bold text-slate-900">{plan.name}</span>
                          {isSelected && <CheckCircle2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />}
                        </div>
                        <div className="text-[11px] font-semibold text-indigo-700 mt-1">
                          {plan.priceMonthly !== null &&
                          plan.priceMonthly !== undefined &&
                          Number(plan.priceMonthly) > 0
                            ? `₹${Number(plan.priceMonthly).toLocaleString("en-IN")}/user/mo`
                            : "Custom Pricing"}
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                          {plan.billingNote || "Configurable seats"}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Instant Plan Feature Preview */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-700">
                    Included Modules ({selectedPlanObj?.name || selectedPlanSlug})
                  </span>
                  {Object.keys(featureOverrides).length > 0 && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                      Custom Overrides Active
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {FEATURE_META.map((feat) => {
                    const enabled = Boolean(effectiveFeatures[feat.key])
                    return (
                      <div
                        key={feat.key}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-medium ${
                          enabled
                            ? "bg-emerald-50/80 border-emerald-200 text-emerald-800"
                            : "bg-slate-100 border-slate-200 text-slate-500"
                        }`}
                      >
                        {enabled ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                        ) : (
                          <Lock className="w-3 h-3 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">{feat.label}</span>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Admin & Staff Seat Quota Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-700 mb-1">
                    <Shield className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Admin Accounts (maxAdmins)</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={maxAdmins}
                    onChange={(e) => setMaxAdmins(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Minimum 1 • Currently active: <strong>{activeAdmins}</strong>
                  </p>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-700">
                      <Users className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Staff Accounts (maxStaff)</span>
                    </label>
                    <label className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={unlimitedStaff}
                        onChange={(e) => setUnlimitedStaff(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>Unlimited</span>
                    </label>
                  </div>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    disabled={unlimitedStaff}
                    required={!unlimitedStaff}
                    value={unlimitedStaff ? "" : maxStaff}
                    placeholder={unlimitedStaff ? "Unlimited staff seats" : "e.g. 4"}
                    onChange={(e) => setMaxStaff(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Minimum 0 (or Unlimited) • Currently active: <strong>{activeStaff}</strong>
                  </p>
                </div>
              </div>

              {/* Collapsible Custom Feature Overrides */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowOverrides((v) => !v)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 hover:bg-slate-100/80 flex items-center justify-between text-[11px] font-semibold text-slate-700 cursor-pointer"
                >
                  <span>Custom Feature Overrides (Optional)</span>
                  {showOverrides ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  )}
                </button>
                {showOverrides && (
                  <div className="p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white border-t border-slate-200">
                    {FEATURE_META.map((feat) => {
                      const checked = Boolean(effectiveFeatures[feat.key])
                      return (
                        <label
                          key={feat.key}
                          className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleOverride(feat.key)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span>{feat.label}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Internal Notes */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold text-slate-700">
              Internal Admin Notes (Optional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Upgraded to Professional (1 Admin + 4 Staff) via bank transfer"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : mode === "extend_trial" ? (
                <>
                  <Clock className="w-3.5 h-3.5" />
                  <span>Extend Trial ({extendDays || 0}d)</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Save Plan &amp; Quotas</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
