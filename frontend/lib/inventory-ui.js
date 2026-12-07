export function getEntityId(value) {
  if (!value) return ""
  if (typeof value === "string") return value
  return value._id || value.id || ""
}

export function formatINR(value) {
  const num = Number(value || 0)
  if (!Number.isFinite(num)) return "₹0.00"
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num)
}

export function formatInventoryDate(dateVal) {
  if (!dateVal) return "—"
  const d = new Date(dateVal)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })
}

export function formatInventoryDateTime(dateVal) {
  if (!dateVal) return "—"
  const d = new Date(dateVal)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export const PO_STATUS_OPTIONS = [
  { value: "all", label: "All Statuses" },
  { value: "draft", label: "Draft" },
  { value: "ordered", label: "Ordered" },
  { value: "partially_received", label: "Partially Received" },
  { value: "received", label: "Received" },
  { value: "cancelled", label: "Cancelled" },
]

export const PO_STATUS_META = {
  draft: {
    label: "Draft",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-400",
  },
  ordered: {
    label: "Ordered",
    badgeClass: "bg-sky-50 text-sky-700 border-sky-200",
    dotClass: "bg-sky-500",
  },
  partially_received: {
    label: "Partially Received",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    dotClass: "bg-amber-500",
  },
  received: {
    label: "Received",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  cancelled: {
    label: "Cancelled",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
    dotClass: "bg-rose-500",
  },
}

export const SO_STATUS_OPTIONS = [
  { value: "all", label: "All Statuses" },
  { value: "draft", label: "Draft" },
  { value: "confirmed", label: "Confirmed" },
  { value: "processing", label: "Processing" },
  { value: "shipped", label: "Shipped" },
  { value: "delivered", label: "Delivered" },
  { value: "cancelled", label: "Cancelled" },
]

export const SO_STATUS_META = {
  draft: {
    label: "Draft",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-400",
  },
  confirmed: {
    label: "Confirmed",
    badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
    dotClass: "bg-indigo-500",
  },
  processing: {
    label: "Processing",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    dotClass: "bg-amber-500",
  },
  shipped: {
    label: "Shipped",
    badgeClass: "bg-sky-50 text-sky-700 border-sky-200",
    dotClass: "bg-sky-500",
  },
  delivered: {
    label: "Delivered",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  cancelled: {
    label: "Cancelled",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
    dotClass: "bg-rose-500",
  },
}

export const INVOICE_STATUS_OPTIONS = [
  { value: "all", label: "All Statuses" },
  { value: "draft", label: "Draft" },
  { value: "issued", label: "Issued" },
  { value: "partially_paid", label: "Partially Paid" },
  { value: "paid", label: "Paid" },
  { value: "overdue", label: "Overdue" },
  { value: "void", label: "Void" },
]

export const INVOICE_STATUS_META = {
  draft: {
    label: "Draft",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-400",
  },
  issued: {
    label: "Issued",
    badgeClass: "bg-sky-50 text-sky-700 border-sky-200",
    dotClass: "bg-sky-500",
  },
  partially_paid: {
    label: "Partially Paid",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    dotClass: "bg-amber-500",
  },
  paid: {
    label: "Paid",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  overdue: {
    label: "Overdue",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
    dotClass: "bg-rose-500",
  },
  void: {
    label: "Void",
    badgeClass: "bg-slate-100 text-slate-500 border-slate-200 line-through",
    dotClass: "bg-slate-400",
  },
}

export const INVOICE_TAX_MODE_LABELS = {
  cgst_sgst: "CGST + SGST",
  igst: "IGST",
  none: "No GST",
}

export const PAYMENT_METHOD_OPTIONS = [
  { value: "upi", label: "UPI" },
  { value: "bank_transfer", label: "Bank Transfer (NEFT/RTGS)" },
  { value: "cash", label: "Cash" },
  { value: "card", label: "Card" },
  { value: "cheque", label: "Cheque" },
  { value: "other", label: "Other" },
]

export const STOCK_MOVEMENT_OPTIONS = [
  { value: "manual_adjustment", label: "Manual Adjustment (+/-)" },
  { value: "opening_stock", label: "Add Stock / Opening (+)" },
  { value: "return_inward", label: "Customer Return Inward (+)" },
  { value: "damage_writeoff", label: "Damage / Loss Write-off (-)" },
]

export const STOCK_MOVEMENT_LABELS = {
  opening_stock: "Opening Stock",
  purchase_inward: "PO Inward",
  sales_order_out: "Order / Inv Out",
  sales_order_cancel: "Cancel / Void Restore",
  manual_adjustment: "Manual Adjust",
  return_inward: "Return Inward",
  damage_writeoff: "Damage Write-off",
}

export function getStockStatusMeta(product) {
  if (!product || product.trackInventory === false) {
    return {
      label: "Untracked",
      badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
      dotClass: "bg-slate-400",
    }
  }
  const qty = Number(product.stockQty || 0)
  const reorder = Number(product.reorderLevel ?? 5)
  if (qty <= 0) {
    return {
      label: "Out of Stock",
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
      dotClass: "bg-rose-500",
    }
  }
  if (qty <= reorder) {
    return {
      label: "Low Stock",
      badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
      dotClass: "bg-amber-500",
    }
  }
  return {
    label: "In Stock",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dotClass: "bg-emerald-500",
  }
}
