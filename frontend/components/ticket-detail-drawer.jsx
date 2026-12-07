"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import {
  X,
  RefreshCw,
  Trash2,
  Clock,
  Lock,
  Send,
  Paperclip,
  User,
  Phone,
  Mail,
  Link2,
  Pencil,
  Check,
  AlertCircle,
  Loader2,
  FileText,
  ExternalLink,
  MessageSquare,
  MessageCircle,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import {
  TICKET_STATUS_TABS,
  TICKET_STATUS_META,
  TICKET_PRIORITY_OPTIONS,
  TICKET_ATTACHMENT_ACCEPT,
  TICKET_ATTACHMENT_MAX_BYTES,
  getEntityId,
  getTicketCategoryLabel,
  getSlaStatusInfo,
  formatTicketDateTime,
  formatFileSize,
} from "@/lib/ticket-ui"

const EDITABLE_STATUSES = TICKET_STATUS_TABS.filter((t) => t.value !== "all")

export default function TicketDetailDrawer({
  isOpen,
  ticketId,
  initialTicket = null,
  onClose,
  onTicketUpdated,
  onTicketDeleted,
  onOpenLead = null,
  staffList = [],
}) {
  const { hasPermission } = useAuth()
  const canEditTicket =
    typeof hasPermission === "function" ? hasPermission("tickets.edit") : false
  const canAssignTicket =
    typeof hasPermission === "function" ? hasPermission("tickets.assign") : false
  const canDeleteTicket =
    typeof hasPermission === "function" ? hasPermission("tickets.delete") : false
  const canViewStaff =
    typeof hasPermission === "function" ? hasPermission("staff.view") : false

  const [ticket, setTicket] = useState(initialTicket)
  const [messages, setMessages] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")

  const [localStaffList, setLocalStaffList] = useState([])
  const [editingSubject, setEditingSubject] = useState(false)
  const [subjectDraft, setSubjectDraft] = useState("")
  const [savingMeta, setSavingMeta] = useState(false)

  const [composerMode, setComposerMode] = useState("public") // "public" | "internal"
  const [dispatchChannel, setDispatchChannel] = useState("none") // "none" | "email" | "whatsapp"
  const [replyBody, setReplyBody] = useState("")
  const [pendingAttachments, setPendingAttachments] = useState([])
  const [uploadingAttachment, setUploadingAttachment] = useState(false)
  const [sendingReply, setSendingReply] = useState(false)
  const [composerError, setComposerError] = useState("")
  const [openingAttachmentKey, setOpeningAttachmentKey] = useState("")

  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const abortRef = useRef(null)
  const fileInputRef = useRef(null)
  const messagesEndRef = useRef(null)

  const effectiveStaff = staffList.length > 0 ? staffList : localStaffList

  const loadTicketDetail = useCallback(
    async ({ silent = false } = {}) => {
      if (!ticketId) return

      if (abortRef.current) {
        abortRef.current.abort()
      }
      const controller = new AbortController()
      abortRef.current = controller

      if (!silent) setLoading(true)
      setError("")

      try {
        const res = await apiClient.getTicketById(ticketId, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        const payload = res?.data || res
        const fetchedTicket = payload?.ticket || null
        const fetchedMessages = Array.isArray(payload?.messages)
          ? payload.messages
          : []
        if (fetchedTicket) {
          setTicket(fetchedTicket)
          setSubjectDraft(fetchedTicket.subject || "")
        }
        setMessages(fetchedMessages)
      } catch (err) {
        if (err?.name === "AbortError" || controller.signal.aborted) return
        setError(err?.message || "Failed to load ticket details.")
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    },
    [ticketId]
  )

  useEffect(() => {
    if (!isOpen || !ticketId) {
      if (abortRef.current) abortRef.current.abort()
      return
    }

    setTicket(initialTicket || null)
    setSubjectDraft(initialTicket?.subject || "")
    setMessages([])
    setEditingSubject(false)
    setConfirmDelete(false)
    setComposerError("")
    setPendingAttachments([])
    setReplyBody("")
    setComposerMode("public")
    setDispatchChannel("none")

    loadTicketDetail({ silent: false })

    return () => {
      if (abortRef.current) abortRef.current.abort()
    }
  }, [isOpen, ticketId, initialTicket, loadTicketDetail])

  useEffect(() => {
    if (!isOpen) return
    if (staffList.length > 0 || !canAssignTicket || !canViewStaff) return

    let cancelled = false
    apiClient
      .getStaff({ limit: 100, status: "active" })
      .then((res) => {
        if (cancelled) return
        const rows = res?.staff || res?.data?.staff || res?.data || []
        if (Array.isArray(rows)) setLocalStaffList(rows)
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [isOpen, staffList.length, canAssignTicket, canViewStaff])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        if (confirmDelete && !deleting) {
          setConfirmDelete(false)
          return
        }
        if (!deleting && !savingMeta) {
          onClose?.()
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isOpen, confirmDelete, deleting, savingMeta, onClose])

  if (!isOpen) return null

  const slaInfo = getSlaStatusInfo(ticket)
  const currentStatusMeta =
    TICKET_STATUS_META[ticket?.status] || TICKET_STATUS_META.open
  const currentAssigneeId = getEntityId(ticket?.assignedTo)
  const linkedLead =
    ticket?.leadId && typeof ticket.leadId === "object" ? ticket.leadId : null
  const linkedLeadId = getEntityId(ticket?.leadId)

  const handleMetaUpdate = async (patch) => {
    if (!ticketId || savingMeta) return
    try {
      setSavingMeta(true)
      setError("")
      const res = await apiClient.updateTicket(ticketId, patch)
      const updated = res?.data || res?.ticket || res
      if (updated) {
        setTicket(updated)
        setSubjectDraft(updated.subject || "")
        onTicketUpdated?.(updated)
      }
      await loadTicketDetail({ silent: true })
    } catch (err) {
      setError(err?.message || "Failed to update ticket.")
    } finally {
      setSavingMeta(false)
    }
  }

  const handleSaveSubject = async () => {
    const trimmed = subjectDraft.trim()
    if (!trimmed) {
      setError("Subject cannot be empty.")
      return
    }
    if (trimmed === ticket?.subject) {
      setEditingSubject(false)
      return
    }
    await handleMetaUpdate({ subject: trimmed })
    setEditingSubject(false)
  }

  const handleUploadFiles = async (e) => {
    const files = Array.from(e.target.files || [])
    if (e.target) e.target.value = ""
    if (files.length === 0) return

    setComposerError("")

    for (const file of files) {
      if (file.size > TICKET_ATTACHMENT_MAX_BYTES) {
        setComposerError(`"${file.name}" exceeds the 25MB attachment limit.`)
        return
      }
    }

    try {
      setUploadingAttachment(true)
      const uploaded = []
      for (const file of files) {
        const res = await apiClient.uploadMediaFile(file, {
          category: "attachments",
          relatedEntityType: linkedLeadId ? "Lead" : "None",
          relatedEntityId: linkedLeadId || undefined,
        })
        const media = res?.media || res?.data || res
        uploaded.push({
          mediaFileId: media?.id || media?._id || undefined,
          fileId: media?.fileId || undefined,
          url: media?.url || "",
          filename: media?.originalName || media?.fileName || file.name,
          mimeType: media?.mimeType || file.type || "application/octet-stream",
          size: media?.sizeBytes || file.size || 0,
        })
      }
      setPendingAttachments((prev) => [...prev, ...uploaded])
    } catch (err) {
      setComposerError(err?.message || "Failed to upload attachment.")
    } finally {
      setUploadingAttachment(false)
    }
  }

  const handleSendReply = async (e) => {
    e?.preventDefault()
    if (!canEditTicket || sendingReply || uploadingAttachment) return

    const trimmed = replyBody.trim()
    if (!trimmed && pendingAttachments.length === 0) {
      setComposerError("Enter a reply message or attach a file.")
      return
    }

    try {
      setSendingReply(true)
      setComposerError("")
      const bodyToSend =
        trimmed || `Attached ${pendingAttachments.length} file(s)`

      const activeDispatch =
        composerMode === "internal" ? "none" : dispatchChannel
      const messageChannel =
        activeDispatch === "email"
          ? "email"
          : activeDispatch === "whatsapp"
          ? "whatsapp"
          : "crm"

      const res = await apiClient.addTicketMessage(ticketId, {
        body: bodyToSend,
        isInternalNote: composerMode === "internal",
        channel: messageChannel,
        dispatchChannel: activeDispatch,
        attachments: pendingAttachments,
      })

      const resData = res?.data || res
      if (resData?.ticket) {
        setTicket(resData.ticket)
        onTicketUpdated?.(resData.ticket)
      }
      if (resData?.message) {
        setMessages((prev) => [...prev, resData.message])
      } else {
        await loadTicketDetail({ silent: true })
      }

      setReplyBody("")
      setPendingAttachments([])
      setDispatchChannel("none")
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
      }, 60)
    } catch (err) {
      setComposerError(err?.message || "Failed to post message.")
    } finally {
      setSendingReply(false)
    }
  }

  const handleOpenAttachment = async (att, idx) => {
    const mediaKey = att?.mediaFileId || att?.fileId
    if (!mediaKey) {
      if (att?.url) {
        window.open(att.url, "_blank", "noopener,noreferrer")
      }
      return
    }

    const opKey = `${mediaKey}-${idx}`
    const popup = window.open("about:blank", "_blank")
    if (popup) popup.opener = null

    try {
      setOpeningAttachmentKey(opKey)
      const res = await apiClient.getMediaSignedUrl(mediaKey)
      const signedUrl = res?.url || att?.url
      if (signedUrl) {
        if (popup) {
          popup.location.href = signedUrl
        } else {
          window.open(signedUrl, "_blank", "noopener,noreferrer")
        }
      } else if (popup) {
        popup.close()
      }
    } catch {
      if (att?.url && popup) {
        popup.location.href = att.url
      } else if (popup) {
        popup.close()
      }
    } finally {
      setOpeningAttachmentKey("")
    }
  }

  const handleDelete = async () => {
    if (!canDeleteTicket || deleting || !ticketId) return
    try {
      setDeleting(true)
      await apiClient.deleteTicket(ticketId)
      onTicketDeleted?.(ticketId)
      onClose?.()
    } catch (err) {
      setError(err?.message || "Failed to delete ticket.")
      setConfirmDelete(false)
    } finally {
      setDeleting(false)
    }
  }

  const hasCurrentAssigneeInStaff =
    !currentAssigneeId ||
    effectiveStaff.some((m) => getEntityId(m) === currentAssigneeId)

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex justify-end"
      onClick={(e) => {
        if (e.target === e.currentTarget && !deleting) onClose?.()
      }}
    >
      <div className="relative w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        {/* Top Header */}
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/80 shrink-0 space-y-3">
          {/* Top Bar */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center flex-wrap gap-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-900 text-white text-[11px] font-bold tracking-wide font-mono">
                  #{ticket?.ticketNumber || "..."}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${slaInfo.pillClass}`}
                >
                  <Clock className="w-3 h-3" />
                  <span>{slaInfo.label}</span>
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                  {getTicketCategoryLabel(ticket?.category)}
                </span>
              </div>

              {editingSubject ? (
                <div className="flex items-center gap-1.5 pt-0.5">
                  <input
                    type="text"
                    value={subjectDraft}
                    onChange={(e) => setSubjectDraft(e.target.value)}
                    maxLength={200}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSaveSubject()
                      if (e.key === "Escape") {
                        setEditingSubject(false)
                        setSubjectDraft(ticket?.subject || "")
                      }
                    }}
                    className="flex-1 h-8 px-2.5 rounded-lg border border-indigo-300 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <button
                    type="button"
                    onClick={handleSaveSubject}
                    disabled={savingMeta}
                    className="p-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                    title="Save subject"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSubject(false)
                      setSubjectDraft(ticket?.subject || "")
                    }}
                    disabled={savingMeta}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 cursor-pointer"
                    title="Cancel"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-start gap-2 group">
                  <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-snug">
                    {ticket?.subject || (loading ? "Loading ticket..." : "Support Ticket")}
                  </h2>
                  {canEditTicket && ticket && (
                    <button
                      type="button"
                      onClick={() => setEditingSubject(true)}
                      className="p-1 rounded text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer shrink-0 mt-0.5"
                      title="Edit subject"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Header Actions */}
            <div className="flex items-center gap-1 shrink-0">
              {canDeleteTicket && ticket && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                  title="Delete ticket"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => loadTicketDetail({ silent: false })}
                disabled={loading}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Refresh ticket"
              >
                <RefreshCw
                  className={`w-4 h-4 ${loading ? "animate-spin text-indigo-600" : ""}`}
                />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Close drawer (Esc)"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Quick Controls Grid: Status / Priority / Assignee */}
          {ticket && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Status
                </label>
                {canEditTicket ? (
                  <select
                    value={ticket.status || "open"}
                    disabled={savingMeta}
                    onChange={(e) => handleMetaUpdate({ status: e.target.value })}
                    className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60"
                  >
                    {EDITABLE_STATUSES.map((st) => (
                      <option key={st.value} value={st.value}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold ${currentStatusMeta.badgeClass}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${currentStatusMeta.dotClass}`} />
                    <span>{currentStatusMeta.label}</span>
                  </span>
                )}
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Priority
                </label>
                <select
                  value={ticket.priority || "medium"}
                  disabled={!canEditTicket || savingMeta}
                  onChange={(e) => handleMetaUpdate({ priority: e.target.value })}
                  className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100 disabled:text-slate-500"
                >
                  {TICKET_PRIORITY_OPTIONS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Assignee
                </label>
                {canAssignTicket ? (
                  <select
                    value={currentAssigneeId || ""}
                    disabled={savingMeta}
                    onChange={(e) =>
                      handleMetaUpdate({ assignedTo: e.target.value || null })
                    }
                    className="w-full h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60"
                  >
                    <option value="">Unassigned</option>
                    {!hasCurrentAssigneeInStaff && currentAssigneeId && (
                      <option value={currentAssigneeId}>
                        {ticket.assignedTo?.name || ticket.assignedTo?.email || "Assigned Agent"}
                      </option>
                    )}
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
                ) : (
                  <div className="h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-100 text-xs font-medium text-slate-700 flex items-center truncate">
                    {ticket.assignedTo?.name || ticket.assignedTo?.email || "Unassigned"}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Customer & Linked Lead Metadata Bar */}
          {ticket && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs text-slate-600">
              {(ticket.customerName || linkedLead?.name) && (
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                  <User className="w-3.5 h-3.5 text-slate-400" />
                  <span>{ticket.customerName || linkedLead?.name}</span>
                </span>
              )}
              {(ticket.customerPhone || linkedLead?.phone) && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  <span>{ticket.customerPhone || linkedLead?.phone}</span>
                </span>
              )}
              {(ticket.customerEmail || linkedLead?.email) && (
                <span className="inline-flex items-center gap-1 truncate max-w-[220px]">
                  <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{ticket.customerEmail || linkedLead?.email}</span>
                </span>
              )}
              {linkedLeadId && (
                onOpenLead ? (
                  <button
                    type="button"
                    onClick={() => onOpenLead(linkedLeadId, linkedLead)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 font-semibold text-[11px] cursor-pointer transition-colors"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>Lead: {linkedLead?.name || "Open Lead"}</span>
                  </button>
                ) : (
                  <Link
                    href={`/leads?search=${encodeURIComponent(
                      linkedLead?.phone || linkedLead?.name || ""
                    )}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 font-semibold text-[11px] transition-colors"
                  >
                    <Link2 className="w-3 h-3" />
                    <span>Lead: {linkedLead?.name || "View Lead"}</span>
                  </Link>
                )
              )}
            </div>
          )}
        </div>

        {/* Scrollable Conversation Thread */}
        <div className="flex-1 overflow-y-auto px-5 py-4 bg-slate-50/50 space-y-3">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {loading && messages.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center text-slate-400 gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
              <span className="text-xs font-medium">Loading conversation thread...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center text-center text-slate-400 gap-2">
              <MessageSquare className="w-7 h-7 text-slate-300" />
              <p className="text-xs font-medium text-slate-500">
                No messages or activity notes yet.
              </p>
              {ticket?.description && (
                <div className="mt-2 w-full text-left bg-white border border-slate-200 rounded-xl p-3.5 text-xs text-slate-700 whitespace-pre-wrap">
                  {ticket.description}
                </div>
              )}
            </div>
          ) : (
            messages.map((msg, idx) => {
              const msgId = getEntityId(msg) || `msg-${idx}`

              if (msg.senderType === "system") {
                return (
                  <div key={msgId} className="flex justify-center my-1.5">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-slate-100 border border-slate-200/80 text-[11px] text-slate-600">
                      <span>{msg.body}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-400 whitespace-nowrap">
                        {formatTicketDateTime(msg.createdAt)}
                      </span>
                    </div>
                  </div>
                )
              }

              const isInternal = Boolean(msg.isInternalNote)
              const isCustomer = msg.senderType === "customer"
              const senderDisplay =
                msg.senderName ||
                msg.senderId?.name ||
                msg.senderId?.email ||
                (isCustomer ? "Customer" : "Support Agent")

              return (
                <div
                  key={msgId}
                  className={`rounded-xl border p-3.5 shadow-2xs ${
                    isInternal
                      ? "bg-amber-50/90 border-amber-200"
                      : isCustomer
                      ? "bg-white border-emerald-200"
                      : "bg-white border-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center flex-wrap gap-2 min-w-0">
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {senderDisplay}
                      </span>
                      {isInternal ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold">
                          <Lock className="w-2.5 h-2.5" />
                          <span>Internal Note (Staff Only)</span>
                        </span>
                      ) : (
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                            isCustomer
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-indigo-50 text-indigo-700 border-indigo-200"
                          }`}
                        >
                          {isCustomer ? "Customer" : "Agent Reply"}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {formatTicketDateTime(msg.createdAt)}
                    </span>
                  </div>

                  <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-wrap break-words">
                    {msg.body}
                  </p>

                  {msg.metadata?.delivery && msg.metadata.delivery.channel !== "none" && (
                    <div className="mt-2 flex items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          msg.metadata.delivery.status === "sent"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : msg.metadata.delivery.status === "failed"
                            ? "bg-rose-50 text-rose-700 border-rose-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        {msg.metadata.delivery.status === "sent"
                          ? `${msg.metadata.delivery.channel === "whatsapp" ? "WhatsApp" : "Email"} sent`
                          : msg.metadata.delivery.status === "failed"
                          ? `${msg.metadata.delivery.channel === "whatsapp" ? "WhatsApp" : "Email"} failed`
                          : "Channel not configured"}
                      </span>
                    </div>
                  )}

                  {Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                    <div className="mt-2.5 pt-2 border-t border-slate-200/70 flex flex-wrap gap-2">
                      {msg.attachments.map((att, attIdx) => {
                        const mediaKey = att.mediaFileId || att.fileId || `${attIdx}`
                        const isOpening = openingAttachmentKey === `${mediaKey}-${attIdx}`
                        return (
                          <button
                            key={`${mediaKey}-${attIdx}`}
                            type="button"
                            onClick={() => handleOpenAttachment(att, attIdx)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-200 text-[11px] font-medium text-slate-700 transition-colors cursor-pointer"
                          >
                            {isOpening ? (
                              <Loader2 className="w-3 h-3 animate-spin text-indigo-600" />
                            ) : (
                              <FileText className="w-3 h-3 text-indigo-600" />
                            )}
                            <span className="max-w-[180px] truncate">
                              {att.filename || "Attachment"}
                            </span>
                            {att.size ? (
                              <span className="text-slate-400">
                                ({formatFileSize(att.size)})
                              </span>
                            ) : null}
                            <ExternalLink className="w-3 h-3 text-slate-400" />
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Sticky Composer Footer */}
        <div className="border-t border-slate-200 bg-white px-5 py-3.5 shrink-0">
          {canEditTicket ? (
            <form onSubmit={handleSendReply} className="space-y-2.5">
              {/* Public vs Internal Switch */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setComposerMode("public")}
                    className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                      composerMode === "public"
                        ? "bg-indigo-600 text-white shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Public Reply
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setComposerMode("internal")
                      setDispatchChannel("none")
                    }}
                    className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
                      composerMode === "internal"
                        ? "bg-amber-500 text-white shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <Lock className="w-3 h-3" />
                    <span>Internal Note</span>
                  </button>
                </div>

                {composerMode === "internal" ? (
                  <span className="text-[11px] font-medium text-amber-700">
                    Hidden from customer — internal staff only
                  </span>
                ) : (
                  <div className="inline-flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setDispatchChannel("none")}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                        dispatchChannel === "none"
                          ? "bg-slate-800 text-white border-slate-800"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      CRM Note Only
                    </button>
                    <button
                      type="button"
                      disabled={!ticket?.customerEmail && !linkedLead?.email}
                      onClick={() => setDispatchChannel("email")}
                      title={
                        ticket?.customerEmail || linkedLead?.email
                          ? `Dispatch reply to ${ticket?.customerEmail || linkedLead?.email}`
                          : "Customer email missing"
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors ${
                        dispatchChannel === "email"
                          ? "bg-indigo-50 text-indigo-700 border-indigo-300"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      } disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer`}
                    >
                      <Mail className="w-3 h-3" />
                      <span>Send Email</span>
                    </button>
                    <button
                      type="button"
                      disabled={!ticket?.customerPhone && !linkedLead?.phone}
                      onClick={() => setDispatchChannel("whatsapp")}
                      title={
                        ticket?.customerPhone || linkedLead?.phone
                          ? `Dispatch reply to ${ticket?.customerPhone || linkedLead?.phone}`
                          : "Customer phone missing"
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors ${
                        dispatchChannel === "whatsapp"
                          ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      } disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer`}
                    >
                      <MessageCircle className="w-3 h-3" />
                      <span>Send WhatsApp</span>
                    </button>
                  </div>
                )}
              </div>

              {composerError && (
                <div className="text-xs text-rose-600 font-medium flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{composerError}</span>
                </div>
              )}

              {pendingAttachments.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {pendingAttachments.map((att, idx) => (
                    <span
                      key={`${att.mediaFileId || att.filename}-${idx}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-700"
                    >
                      <FileText className="w-3 h-3 text-indigo-600" />
                      <span className="max-w-[160px] truncate">{att.filename}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingAttachments((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        title="Remove attachment"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault()
                    handleSendReply()
                  }
                }}
                rows={3}
                placeholder={
                  composerMode === "internal"
                    ? "Write an internal note for your team..."
                    : "Write a reply to this ticket... (Ctrl+Enter to send)"
                }
                className={`w-full p-2.5 rounded-xl border text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 resize-none ${
                  composerMode === "internal"
                    ? "bg-amber-50/50 border-amber-300 focus:ring-amber-500/20 focus:border-amber-500"
                    : "bg-white border-slate-200 focus:ring-indigo-500/20 focus:border-indigo-500"
                }`}
              />

              <div className="flex items-center justify-between gap-2">
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={TICKET_ATTACHMENT_ACCEPT}
                    onChange={handleUploadFiles}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingAttachment || sendingReply}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {uploadingAttachment ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                    ) : (
                      <Paperclip className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    <span>{uploadingAttachment ? "Uploading..." : "Attach File"}</span>
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={
                    sendingReply ||
                    uploadingAttachment ||
                    (!replyBody.trim() && pendingAttachments.length === 0)
                  }
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white shadow-2xs transition-colors cursor-pointer disabled:opacity-50 ${
                    composerMode === "internal"
                      ? "bg-amber-600 hover:bg-amber-700"
                      : "bg-indigo-600 hover:bg-indigo-700"
                  }`}
                >
                  {sendingReply ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {sendingReply
                      ? "Posting..."
                      : composerMode === "internal"
                      ? "Add Internal Note"
                      : "Send Reply"}
                  </span>
                </button>
              </div>
            </form>
          ) : (
            <div className="text-xs text-slate-500 text-center py-1">
              You have view-only access to support tickets.
            </div>
          )}
        </div>

        {/* Delete Confirmation Modal Overlay */}
        {confirmDelete && (
          <div className="absolute inset-0 z-30 bg-slate-900/50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-sm w-full p-5 space-y-4">
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900">
                  Delete Support Ticket?
                </h3>
                <p className="text-xs text-slate-600">
                  Ticket <span className="font-semibold">#{ticket?.ticketNumber}</span> will be archived and removed from active ticket queues.
                </p>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(false)}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDelete}
                  className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{deleting ? "Deleting..." : "Delete Ticket"}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
