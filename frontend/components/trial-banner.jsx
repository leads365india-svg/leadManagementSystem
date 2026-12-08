"use client"

import React, { useState } from "react"
import { Sparkles, ArrowUpRight } from "lucide-react"
import { useAuth } from "@/lib/auth-context"
import TrialUpgradeModal from "@/components/trial-upgrade-modal"

export default function TrialBanner() {
  const { user, status, accountEntitlements } = useAuth()
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false)

  if (status !== "authenticated" || !user || user.role === "super_admin") {
    return null
  }

  if (!accountEntitlements?.isTrial || accountEntitlements?.isTrialExpired) {
    return null
  }

  const days = Math.max(0, Number(accountEntitlements.daysRemaining ?? 0))
  const maxAdminsRaw = accountEntitlements.limits?.maxAdmins
  const callRecordingLocked = accountEntitlements.features?.callRecording === false
  const aiLocked = accountEntitlements.features?.aiCallSummary === false
  const smtpLocked = accountEntitlements.features?.smtpIntegration === false
  const subProjectsLocked = accountEntitlements.features?.subProjects === false

  const seatSummary =
    maxAdminsRaw !== null && maxAdminsRaw !== undefined
      ? `${maxAdminsRaw} Admin ${Number(maxAdminsRaw) === 1 ? "Seat" : "Seats"}`
      : "1 Admin Seat"

  const lockedItems = []
  if (callRecordingLocked) lockedItems.push("Call Recording")
  if (aiLocked) lockedItems.push("AI")
  if (smtpLocked) lockedItems.push("SMTP")
  if (subProjectsLocked) lockedItems.push("Sub-Projects")
  const formatLockedList = (items) => {
    if (items.length <= 1) return items[0] || ""
    if (items.length === 2) return `${items[0]} & ${items[1]}`
    return `${items.slice(0, -1).join(", ")} & ${items[items.length - 1]}`
  }
  const lockSummary =
    lockedItems.length > 0
      ? `${formatLockedList(lockedItems)} Locked`
      : "All Pro Features Enabled"

  return (
    <>
      <div className="bg-gradient-to-r from-indigo-950 via-indigo-900 to-violet-900 text-white border-b border-indigo-800/80 px-3 sm:px-5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-white/15 text-cyan-300 shrink-0">
              <Sparkles className="w-3.5 h-3.5" />
            </span>
            <p className="font-medium text-indigo-50 leading-snug">
              <span className="font-bold text-white">15-Day Free Trial</span>
              <span className="mx-1.5 text-indigo-300">•</span>
              <span className="font-semibold text-cyan-200">
                {days} {days === 1 ? "day" : "days"} left
              </span>
              <span className="mx-1.5 text-indigo-300">•</span>
              <span>{seatSummary}</span>
              <span className="mx-1.5 text-indigo-300">•</span>
              <span>{lockSummary}</span>
            </p>
          </div>

          <button
            type="button"
            onClick={() => setUpgradeModalOpen(true)}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-white text-indigo-950 hover:bg-cyan-50 font-bold text-[11px] shadow-xs transition-colors cursor-pointer shrink-0"
          >
            <span>Upgrade to Professional</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <TrialUpgradeModal
        open={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        reason="Upgrade from 15-Day Free Trial"
        targetPlan="Professional Plan"
      />
    </>
  )
}
