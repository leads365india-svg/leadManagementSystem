"use client"

import { useEffect, useState } from "react"
import {
  X,
  Ticket,
  Loader2,
  AlertCircle,
  Search,
  UserCheck,
  Link2,
  PhoneCall,
  MessageCircle,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import {
  TICKET_CATEGORY_OPTIONS,
  TICKET_PRIORITY_OPTIONS,
  getEntityId,
} from "@/lib/ticket-ui"

export default function CreateTicketModal({
  isOpen,
  onClose,
  onCreated,
  defaultLead = null,
  defaultCall = null,
  defaultWhatsAppMessage = null,
  staffList = [],
}) {
  const { hasPermission } = useAuth()
  const canAssign =
    typeof hasPermission === "function" ? hasPermission("tickets.assign") : false
  const canViewStaff =
    typeof hasPermission === "function" ? hasPermission("staff.view") : false
  const canViewLeads =
    typeof hasPermission === "function" ? hasPermission("leads.view") : false

  const [subject, setSubject] = useState("")
  const [category, setCategory] = useState("general")
  const [priority, setPriority] = useState("medium")
  const [description, setDescription] = useState("")
  const [customerName, setCustomerName] = useState("")
  const [customerPhone, setCustomerPhone] = useState("")
  const [customerEmail, setCustomerEmail] = useState("")
  const [assignedTo, setAssignedTo] = useState("")
  const [selectedLead, setSelectedLead] = useState(null)

  const [leadSearchQuery, setLeadSearchQuery] = useState("")
  const [leadResults, setLeadResults] = useState([])
  const [searchingLeads, setSearchingLeads] = useState(false)

  const [localStaffList, setLocalStaffList] = useState([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")

  const effectiveStaff = staffList.length > 0 ? staffList : localStaffList

  useEffect(() => {
    if (!isOpen) return

    const presetSource = defaultCall || defaultWhatsAppMessage || defaultLead
    setSubject(defaultCall?.subject || defaultWhatsAppMessage?.subject || "")
    setCategory("general")
    setPriority("medium")
    setDescription(defaultCall?.description || defaultWhatsAppMessage?.description || "")
    setAssignedTo("")
    setError("")
    setLeadSearchQuery("")
    setLeadResults([])

    if (defaultLead) {
      setSelectedLead(defaultLead)
    } else {
      setSelectedLead(null)
    }

    setCustomerName(
      defaultCall?.customerName ||
        defaultWhatsAppMessage?.customerName ||
        defaultLead?.name ||
        ""
    )
    setCustomerPhone(
      defaultCall?.customerPhone ||
        defaultWhatsAppMessage?.customerPhone ||
        defaultLead?.phone ||
        ""
    )
    setCustomerEmail(
      (presetSource && (defaultLead?.email || "")) || ""
    )
  }, [isOpen, defaultLead, defaultCall, defaultWhatsAppMessage])

  useEffect(() => {
    if (!isOpen) return
    if (staffList.length > 0 || !canAssign || !canViewStaff) return

    let cancelled = false
    apiClient
      .getStaff({ limit: 100, status: "active" })
      .then((res) => {
        if (cancelled) return
        const rows = res?.staff || res?.data?.staff || res?.data || []
        if (Array.isArray(rows)) {
          setLocalStaffList(rows)
        }
      })
      .catch(() => {
        // Non-fatal if staff list cannot be loaded
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, staffList.length, canAssign, canViewStaff])

  useEffect(() => {
    if (!isOpen || defaultLead || !canViewLeads) return
    const q = leadSearchQuery.trim()
    if (q.length < 2) {
      setLeadResults([])
      setSearchingLeads(false)
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        setSearchingLeads(true)
        const res = await apiClient.getLeads(
          { search: q, limit: 6 },
          { signal: controller.signal }
        )
        const list = res?.leads || res?.data?.leads || res?.data || []
        if (!controller.signal.aborted && Array.isArray(list)) {
          setLeadResults(list)
        }
      } catch (err) {
        if (err?.name !== "AbortError" && !controller.signal.aborted) {
          setLeadResults([])
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchingLeads(false)
        }
      }
    }, 300)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [isOpen, defaultLead, canViewLeads, leadSearchQuery])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && !submitting) {
        onClose?.()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, submitting, onClose])

  if (!isOpen) return null

  const handleSelectLead = (lead) => {
    setSelectedLead(lead)
    setLeadSearchQuery("")
    setLeadResults([])
    if (!customerName.trim() && lead.name) setCustomerName(lead.name)
    if (!customerPhone.trim() && lead.phone) setCustomerPhone(lead.phone)
    if (!customerEmail.trim() && lead.email) setCustomerEmail(lead.email)
  }

  const handleClearLead = () => {
    if (defaultLead) return
    setSelectedLead(null)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return

    const trimmedSubject = subject.trim()
    if (!trimmedSubject) {
      setError("Ticket subject is required.")
      return
    }
    if (trimmedSubject.length > 200) {
      setError("Subject must be 200 characters or fewer.")
      return
    }

    try {
      setSubmitting(true)
      setError("")

      const payload = {
        subject: trimmedSubject,
        category,
        priority,
        source: defaultCall
          ? "call"
          : defaultWhatsAppMessage
          ? "whatsapp"
          : defaultLead
          ? "lead_drawer"
          : "manual",
      }

      if (defaultCall?.callId) {
        payload.callId = defaultCall.callId
      }
      if (defaultWhatsAppMessage?.whatsappMessageId) {
        payload.whatsappMessageId = defaultWhatsAppMessage.whatsappMessageId
      }
      if (description.trim()) {
        payload.description = description.trim()
      }
      const linkedLeadId = getEntityId(selectedLead)
      if (linkedLeadId) {
        payload.leadId = linkedLeadId
      }
      if (customerName.trim()) payload.customerName = customerName.trim()
      if (customerPhone.trim()) payload.customerPhone = customerPhone.trim()
      if (customerEmail.trim()) payload.customerEmail = customerEmail.trim()
      if (canAssign && assignedTo) {
        payload.assignedTo = assignedTo
      }

      const res = await apiClient.createTicket(payload)
      const created = res?.data || res?.ticket || res
      onCreated?.(created)
      onClose?.()
    } catch (err) {
      setError(err?.message || "Failed to create support ticket.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose?.()
      }}
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
              <Ticket className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                New Support Ticket
              </h2>
              <p className="text-xs text-slate-500">
                Create a tracked issue with SLA monitoring
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !submitting && onClose?.()}
            disabled={submitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {defaultCall && (
            <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 flex items-center gap-2.5">
              <PhoneCall className="w-4 h-4 text-sky-600 shrink-0" />
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-700">
                  Converting Call Log to Ticket
                </div>
                <div className="text-xs text-slate-700 truncate">
                  {defaultCall.customerPhone || defaultCall.customerName || "Recorded call context attached"}
                </div>
              </div>
            </div>
          )}

          {!defaultCall && defaultWhatsAppMessage && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5">
              <MessageCircle className="w-4 h-4 text-emerald-600 shrink-0" />
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                  Converting WhatsApp Message to Ticket
                </div>
                <div className="text-xs text-slate-700 truncate">
                  {defaultWhatsAppMessage.customerPhone || defaultWhatsAppMessage.customerName || "Message thread attached"}
                </div>
              </div>
            </div>
          )}

          {/* Linked Lead badge or optional search */}
          {selectedLead ? (
            <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Link2 className="w-4 h-4 text-indigo-600 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600">
                    Linked Lead
                  </div>
                  <div className="text-xs font-semibold text-slate-900 truncate">
                    {selectedLead.name || "Unnamed Lead"}
                    {selectedLead.phone ? ` · ${selectedLead.phone}` : ""}
                  </div>
                </div>
              </div>
              {!defaultLead && (
                <button
                  type="button"
                  onClick={handleClearLead}
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 px-2 py-1 rounded hover:bg-indigo-100/70 cursor-pointer shrink-0"
                >
                  Unlink
                </button>
              )}
            </div>
          ) : (
            canViewLeads && (
              <div className="relative">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Link Existing Lead <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={leadSearchQuery}
                    onChange={(e) => setLeadSearchQuery(e.target.value)}
                    placeholder="Search lead by name, phone, or email..."
                    className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                  {searchingLeads && (
                    <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                  )}
                </div>
                {leadResults.length > 0 && (
                  <div className="absolute z-20 left-0 right-0 mt-1 bg-white rounded-xl border border-slate-200 shadow-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
                    {leadResults.map((lead) => {
                      const lid = getEntityId(lead)
                      return (
                        <button
                          key={lid}
                          type="button"
                          onClick={() => handleSelectLead(lead)}
                          className="w-full px-3 py-2 text-left hover:bg-indigo-50/60 transition-colors cursor-pointer flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-800 truncate">
                              {lead.name || "Unnamed Lead"}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {[lead.phone, lead.email].filter(Boolean).join(" · ") || "No contact info"}
                            </div>
                          </div>
                          <span className="text-[11px] font-medium text-indigo-600 shrink-0">
                            Select
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          )}

          {/* Subject */}
          <div>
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
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={200}
              required
              autoFocus
              placeholder="e.g., Invoice discrepancy on order #4021"
              className="w-full h-9 px-3 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>

          {/* Category + Priority (+ Assignee when permitted) */}
          <div className={`grid grid-cols-1 ${canAssign ? "sm:grid-cols-3" : "sm:grid-cols-2"} gap-3`}>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Category
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              >
                {TICKET_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              >
                {TICKET_PRIORITY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {canAssign && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                  <UserCheck className="w-3 h-3 text-slate-400" />
                  <span>Assignee</span>
                </label>
                <select
                  value={assignedTo}
                  onChange={(e) => setAssignedTo(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                >
                  <option value="">Unassigned</option>
                  {effectiveStaff.map((member) => {
                    const id = getEntityId(member)
                    if (!id) return null
                    return (
                      <option key={id} value={id}>
                        {member.name || member.email}
                      </option>
                    )
                  })}
                </select>
              </div>
            )}
          </div>

          {/* Description */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Description & Context
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              placeholder="Describe the customer issue, steps reported, or initial troubleshooting notes..."
              className="w-full p-3 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-y"
            />
          </div>

          {/* Customer Snapshot */}
          <div className="pt-1 border-t border-slate-100">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">
              Customer Details {selectedLead ? "(Pre-filled from Lead)" : "(Optional)"}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Customer name"
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
              <input
                type="text"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="Phone number"
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
              <input
                type="email"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                placeholder="Email address"
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>
          </div>

          {/* Footer inside form */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => !submitting && onClose?.()}
              disabled={submitting}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{submitting ? "Creating..." : "Create Ticket"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
