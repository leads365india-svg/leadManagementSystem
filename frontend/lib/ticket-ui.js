export const TICKET_STATUS_TABS = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In Progress" },
  { value: "waiting_customer", label: "Waiting on Customer" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
]

export const TICKET_STATUS_META = {
  open: {
    label: "Open",
    badgeClass: "bg-sky-50 text-sky-700 border-sky-200",
    dotClass: "bg-sky-500",
  },
  in_progress: {
    label: "In Progress",
    badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
    dotClass: "bg-indigo-500",
  },
  waiting_customer: {
    label: "Waiting on Customer",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    dotClass: "bg-amber-500",
  },
  resolved: {
    label: "Resolved",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  closed: {
    label: "Closed",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
    dotClass: "bg-slate-400",
  },
}

export const TICKET_PRIORITY_OPTIONS = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
]

export const TICKET_PRIORITY_META = {
  low: {
    label: "Low",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
  },
  medium: {
    label: "Medium",
    badgeClass: "bg-blue-50 text-blue-700 border-blue-200",
  },
  high: {
    label: "High",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
  },
  urgent: {
    label: "Urgent",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
  },
}

export const TICKET_CATEGORY_OPTIONS = [
  { value: "general", label: "General" },
  { value: "technical", label: "Technical" },
  { value: "billing", label: "Billing" },
  { value: "delivery", label: "Delivery / Service" },
  { value: "account", label: "Account" },
  { value: "other", label: "Other" },
]

export const TICKET_ATTACHMENT_ACCEPT =
  "image/jpeg,image/png,image/webp,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,audio/mpeg,audio/mp4,audio/m4a"

export const TICKET_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024

export function getEntityId(value) {
  if (!value) return ""
  if (typeof value === "string") return value
  return value._id || value.id || ""
}

export function getTicketCategoryLabel(category) {
  if (!category) return "General"
  const matched = TICKET_CATEGORY_OPTIONS.find((item) => item.value === category)
  if (matched) return matched.label
  return String(category)
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function formatDurationCompact(ms) {
  const totalMinutes = Math.max(1, Math.round(Math.abs(ms) / 60000))
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  }
  return `${totalMinutes}m`
}

export function isTicketOverdue(ticket) {
  if (!ticket) return false
  if (!["open", "in_progress"].includes(ticket.status)) return false
  if (!ticket.slaDueAt) return false
  const dueMs = new Date(ticket.slaDueAt).getTime()
  return Number.isFinite(dueMs) && dueMs < Date.now()
}

export function getSlaStatusInfo(ticket) {
  if (!ticket) {
    return { isOverdue: false, label: "No SLA", tone: "neutral", pillClass: "bg-slate-100 text-slate-600 border-slate-200" }
  }

  if (ticket.status === "resolved") {
    return {
      isOverdue: false,
      label: "Resolved",
      tone: "done",
      pillClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    }
  }

  if (ticket.status === "closed") {
    return {
      isOverdue: false,
      label: "Closed",
      tone: "done",
      pillClass: "bg-slate-100 text-slate-600 border-slate-200",
    }
  }

  if (ticket.status === "waiting_customer") {
    return {
      isOverdue: false,
      label: "SLA Paused",
      tone: "paused",
      pillClass: "bg-amber-50 text-amber-700 border-amber-200",
    }
  }

  if (!ticket.slaDueAt) {
    return {
      isOverdue: false,
      label: "No SLA Target",
      tone: "neutral",
      pillClass: "bg-slate-100 text-slate-600 border-slate-200",
    }
  }

  const dueMs = new Date(ticket.slaDueAt).getTime()
  if (!Number.isFinite(dueMs)) {
    return {
      isOverdue: false,
      label: "No SLA Target",
      tone: "neutral",
      pillClass: "bg-slate-100 text-slate-600 border-slate-200",
    }
  }

  const diffMs = dueMs - Date.now()
  if (diffMs <= 0) {
    return {
      isOverdue: true,
      label: `Overdue by ${formatDurationCompact(diffMs)}`,
      tone: "overdue",
      pillClass: "bg-rose-50 text-rose-700 border-rose-200",
    }
  }

  if (diffMs <= 2 * 60 * 60 * 1000) {
    return {
      isOverdue: false,
      label: `Due in ${formatDurationCompact(diffMs)}`,
      tone: "warning",
      pillClass: "bg-amber-50 text-amber-700 border-amber-200",
    }
  }

  return {
    isOverdue: false,
    label: `Due in ${formatDurationCompact(diffMs)}`,
    tone: "ok",
    pillClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
  }
}

export function formatTicketDateTime(value) {
  if (!value) return "—"
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function formatFileSize(bytes) {
  const num = Number(bytes)
  if (!Number.isFinite(num) || num <= 0) return ""
  if (num < 1024) return `${num} B`
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`
  return `${(num / (1024 * 1024)).toFixed(1)} MB`
}
