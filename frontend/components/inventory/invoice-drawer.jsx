"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  X,
  Plus,
  Trash2,
  Loader2,
  Receipt,
  Download,
  Mail,
  MessageCircle,
  IndianRupee,
  Ban,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import {
  getEntityId,
  formatINR,
  formatInventoryDate,
  formatInventoryDateTime,
  INVOICE_STATUS_META,
  INVOICE_TAX_MODE_LABELS,
  PAYMENT_METHOD_OPTIONS,
} from "@/lib/inventory-ui"
import { toast } from "react-hot-toast"

function createEmptyInvLine(products = []) {
  const first = products[0]
  return {
    productId: first ? getEntityId(first) : "",
    qty: 1,
    unitPrice: first ? Number(first.price?.amount || 0) : 0,
    discountAmount: 0,
    gstRate: first ? Number(first.gstRate ?? 18) : 18,
  }
}

export default function InvoiceDrawer({
  isOpen,
  invoiceId = null,
  initialInvoice = null,
  mode = "view", // "create" | "view"
  defaultLead = null,
  canManage = false,
  products: propProducts = [],
  onClose,
  onSaved,
}) {
  const isCreate = mode === "create"
  const [invoice, setInvoice] = useState(initialInvoice)
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [downloadingPdf, setDownloadingPdf] = useState(false)
  const [sendingChannel, setSendingChannel] = useState("")
  const [error, setError] = useState("")
  const [products, setProducts] = useState(propProducts)

  // Create form state
  const [leadId, setLeadId] = useState("")
  const [customerSnapshot, setCustomerSnapshot] = useState({
    name: "",
    phone: "",
    email: "",
    company: "",
    gstin: "",
    state: "",
  })
  const [placeOfSupply, setPlaceOfSupply] = useState("")
  const [taxMode, setTaxMode] = useState("") // "" = auto by GSTIN/State
  const [dueDate, setDueDate] = useState("")
  const [billingAddress, setBillingAddress] = useState("")
  const [shippingCharges, setShippingCharges] = useState("0")
  const [deductStock, setDeductStock] = useState(true)
  const [notes, setNotes] = useState("")
  const [termsAndConditions, setTermsAndConditions] = useState("")
  const [lines, setLines] = useState([])

  // Record Payment form state
  const [showPaymentForm, setShowPaymentForm] = useState(false)
  const [payAmount, setPayAmount] = useState("")
  const [payMethod, setPayMethod] = useState("upi")
  const [payReference, setPayReference] = useState("")
  const [payNotes, setPayNotes] = useState("")

  // Void form state
  const [showVoidPrompt, setShowVoidPrompt] = useState(false)
  const [voidReason, setVoidReason] = useState("")

  const abortRef = useRef(null)

  useEffect(() => {
    setProducts(propProducts)
  }, [propProducts])

  const loadInvoiceDetail = useCallback(async () => {
    if (!isOpen || isCreate || !invoiceId) return
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller

    try {
      setLoading(true)
      setError("")
      const res = await apiClient.getInvoiceById(invoiceId, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      const fetched = res?.data || res
      setInvoice(fetched)
      setPayAmount(
        fetched?.balanceDue > 0 ? String(Number(fetched.balanceDue).toFixed(2)) : ""
      )
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return
      setError(err?.message || "Failed to load invoice.")
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [isOpen, isCreate, invoiceId])

  useEffect(() => {
    if (!isOpen) return
    setError("")
    setShowPaymentForm(false)
    setShowVoidPrompt(false)
    setVoidReason("")
    setPayReference("")
    setPayNotes("")

    if (isCreate) {
      setInvoice(null)
      setLeadId(defaultLead ? getEntityId(defaultLead) : "")
      setCustomerSnapshot({
        name: defaultLead?.name || "",
        phone: defaultLead?.phone || "",
        email: defaultLead?.email || "",
        company: defaultLead?.company || "",
        gstin: "",
        state: defaultLead?.state || defaultLead?.city || "",
      })
      setPlaceOfSupply(defaultLead?.state || defaultLead?.city || "")
      setTaxMode("")
      setDueDate(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10))
      setBillingAddress(defaultLead?.address || "")
      setShippingCharges("0")
      setDeductStock(true)
      setNotes("")
      setTermsAndConditions("")
      setLines([createEmptyInvLine(propProducts)])

      const controller = new AbortController()
      if (propProducts.length === 0) {
        apiClient
          .getInventoryProducts({ limit: 100 }, { signal: controller.signal })
          .then((res) => {
            const rows = res?.data?.products || res?.products || []
            if (Array.isArray(rows) && rows.length > 0) {
              setProducts(rows)
              setLines((prev) =>
                prev.length === 1 && !prev[0].productId
                  ? [createEmptyInvLine(rows)]
                  : prev
              )
            }
          })
          .catch(() => {})
      }
      return () => controller.abort()
    } else {
      setInvoice(initialInvoice)
      setPayAmount(
        initialInvoice?.balanceDue > 0
          ? String(Number(initialInvoice.balanceDue).toFixed(2))
          : ""
      )
      loadInvoiceDetail()
      return () => {
        if (abortRef.current) abortRef.current.abort()
      }
    }
  }, [isOpen, isCreate, invoiceId, initialInvoice, defaultLead, propProducts, loadInvoiceDetail])

  const liveCreateTotals = useMemo(() => {
    let subtotal = 0
    let discountTotal = 0
    let taxTotal = 0
    lines.forEach((line) => {
      const qty = Math.max(0, Number(line.qty || 0))
      const price = Math.max(0, Number(line.unitPrice || 0))
      const disc = Math.max(0, Number(line.discountAmount || 0))
      const gst = taxMode === "none" ? 0 : Math.max(0, Number(line.gstRate || 0))
      const gross = qty * price
      const taxable = Math.max(0, gross - disc)
      subtotal += gross
      discountTotal += disc
      taxTotal += (taxable * gst) / 100
    })
    const ship = Math.max(0, Number(shippingCharges || 0))
    return {
      subtotal,
      discountTotal,
      taxTotal,
      grandTotal: Math.max(0, subtotal - discountTotal + taxTotal + ship),
    }
  }, [lines, shippingCharges, taxMode])

  if (!isOpen) return null

  const handleProductPick = (idx, nextProdId) => {
    const matched = products.find((p) => getEntityId(p) === nextProdId)
    setLines((prev) =>
      prev.map((row, i) =>
        i === idx
          ? {
              ...row,
              productId: nextProdId,
              unitPrice: matched ? Number(matched.price?.amount || 0) : row.unitPrice,
              gstRate: matched ? Number(matched.gstRate ?? 18) : row.gstRate,
            }
          : row
      )
    )
  }

  const handleCreateInvoice = async () => {
    if (submitting) return
    const validItems = lines.filter((l) => l.productId && Number(l.qty) >= 1)
    if (validItems.length === 0) {
      setError("Add at least one line item with quantity >= 1.")
      return
    }

    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.createInvoice({
        leadId: leadId || null,
        customerSnapshot,
        placeOfSupply: placeOfSupply.trim(),
        ...(taxMode ? { taxMode } : {}),
        dueDate: dueDate || null,
        billingAddress: billingAddress.trim(),
        shippingCharges: Number(shippingCharges || 0),
        deductStock,
        notes: notes.trim(),
        termsAndConditions: termsAndConditions.trim(),
        items: validItems.map((l) => ({
          productId: l.productId,
          qty: Number(l.qty),
          unitPrice: Number(l.unitPrice || 0),
          discountAmount: Number(l.discountAmount || 0),
          gstRate: Number(l.gstRate || 0),
        })),
      })
      const created = res?.data || res
      toast.success(`GST Invoice ${created?.invoiceNumber || ""} created`)
      onSaved?.(created)
      onClose?.()
    } catch (err) {
      setError(err?.message || "Failed to create invoice.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleDownloadPdf = async () => {
    if (!invoice || downloadingPdf) return
    try {
      setDownloadingPdf(true)
      await apiClient.downloadInvoicePdf(getEntityId(invoice), {
        triggerDownload: true,
        filename: `${invoice.invoiceNumber || "Invoice"}.pdf`,
      })
      toast.success(`Downloaded ${invoice.invoiceNumber}.pdf`)
    } catch (err) {
      toast.error(err?.message || "Failed to download PDF.")
    } finally {
      setDownloadingPdf(false)
    }
  }

  const handleRecordPayment = async (e) => {
    e.preventDefault()
    if (submitting || !invoice) return
    const amt = Number(payAmount)
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("Payment amount must be greater than 0.")
      return
    }
    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.recordInvoicePayment(getEntityId(invoice), {
        amount: amt,
        method: payMethod,
        reference: payReference.trim(),
        notes: payNotes.trim(),
      })
      const updated = res?.data || res
      setInvoice(updated)
      setShowPaymentForm(false)
      setPayReference("")
      setPayNotes("")
      setPayAmount(
        updated?.balanceDue > 0 ? String(Number(updated.balanceDue).toFixed(2)) : ""
      )
      toast.success(`Payment of ${formatINR(amt)} recorded`)
      onSaved?.(updated)
    } catch (err) {
      setError(err?.message || "Failed to record payment.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleVoid = async () => {
    if (submitting || !invoice) return
    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.voidInvoice(getEntityId(invoice), voidReason.trim())
      const updated = res?.data || res
      setInvoice(updated)
      setShowVoidPrompt(false)
      toast.success(`Invoice ${updated?.invoiceNumber || ""} voided`)
      onSaved?.(updated)
    } catch (err) {
      setError(err?.message || "Failed to void invoice.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleSend = async (channel) => {
    if (!invoice || sendingChannel) return
    try {
      setSendingChannel(channel)
      setError("")
      const res = await apiClient.sendInvoice(getEntityId(invoice), channel)
      const outcome = res?.data || res
      if (outcome?.sent) {
        toast.success(`Invoice sent via ${channel}`)
      } else if (outcome?.status === "skipped_unconfigured") {
        toast(
          channel === "email"
            ? "SMTP email integration is not configured yet in Settings"
            : "WhatsApp integration is not connected for this workspace",
          { icon: "ℹ️" }
        )
      } else {
        toast.error(outcome?.error || `Could not dispatch via ${channel}`)
      }
    } catch (err) {
      setError(err?.message || `Failed to send invoice via ${channel}.`)
    } finally {
      setSendingChannel("")
    }
  }

  const invMeta = INVOICE_STATUS_META[invoice?.status] || INVOICE_STATUS_META.issued
  const canPay =
    canManage &&
    invoice &&
    !["void", "paid"].includes(invoice.status) &&
    Number(invoice.balanceDue || 0) > 0
  const canVoid =
    canManage &&
    invoice &&
    invoice.status !== "void" &&
    Number(invoice.amountPaid || 0) <= 0

  return (
    <div className="fixed inset-0 z-[80] flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Receipt className="w-4 h-4" />
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-slate-900">
                  {isCreate ? "New GST Tax Invoice" : invoice?.invoiceNumber || "Invoice"}
                </h3>
                {!isCreate && invoice && (
                  <>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${invMeta.badgeClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${invMeta.dotClass}`} />
                      {invMeta.label}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                      {INVOICE_TAX_MODE_LABELS[invoice.taxMode] || invoice.taxMode}
                    </span>
                  </>
                )}
              </div>
              <p className="text-xs text-slate-500">
                {isCreate
                  ? "Automatic CGST+SGST vs IGST calculation with PDF & payments"
                  : `${invoice?.customerSnapshot?.name || invoice?.leadId?.name || "Customer"} · Issued ${formatInventoryDate(invoice?.invoiceDate)}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-medium">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-16 flex items-center justify-center text-slate-500 gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Loading invoice...</span>
            </div>
          ) : isCreate ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Customer Name
                  </label>
                  <input
                    type="text"
                    value={customerSnapshot.name}
                    onChange={(e) =>
                      setCustomerSnapshot((c) => ({ ...c, name: e.target.value }))
                    }
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Phone
                  </label>
                  <input
                    type="text"
                    value={customerSnapshot.phone}
                    onChange={(e) =>
                      setCustomerSnapshot((c) => ({ ...c, phone: e.target.value }))
                    }
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Email
                  </label>
                  <input
                    type="email"
                    value={customerSnapshot.email}
                    onChange={(e) =>
                      setCustomerSnapshot((c) => ({ ...c, email: e.target.value }))
                    }
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Customer GSTIN
                  </label>
                  <input
                    type="text"
                    value={customerSnapshot.gstin}
                    onChange={(e) =>
                      setCustomerSnapshot((c) => ({ ...c, gstin: e.target.value }))
                    }
                    placeholder="e.g. 27AABCM..."
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Place of Supply (State)
                  </label>
                  <input
                    type="text"
                    value={placeOfSupply}
                    onChange={(e) => setPlaceOfSupply(e.target.value)}
                    placeholder="e.g. Maharashtra or Karnataka"
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    GST Mode
                  </label>
                  <select
                    value={taxMode}
                    onChange={(e) => setTaxMode(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="">Auto-detect (Seller vs Supply State)</option>
                    <option value="cgst_sgst">CGST + SGST (Intra-State)</option>
                    <option value="igst">IGST (Inter-State)</option>
                    <option value="none">No GST (0%)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Due Date
                  </label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Billing Address
                  </label>
                  <input
                    type="text"
                    value={billingAddress}
                    onChange={(e) => setBillingAddress(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Invoice Items</span>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, createEmptyInvLine(products)])}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-semibold hover:bg-indigo-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Line</span>
                  </button>
                </div>

                {lines.map((line, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <select
                        value={line.productId}
                        onChange={(e) => handleProductPick(idx, e.target.value)}
                        className="flex-1 h-8 px-2 rounded-lg border border-slate-200 bg-white"
                      >
                        <option value="">Select product...</option>
                        {products.map((p) => (
                          <option key={getEntityId(p)} value={getEntityId(p)}>
                            {p.name} {p.sku ? `(${p.sku})` : ""}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={lines.length <= 1}
                        onClick={() =>
                          setLines((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-500">
                          Qty
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={line.qty}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, qty: e.target.value } : r
                              )
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-500">
                          Unit Price
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.unitPrice}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, unitPrice: e.target.value } : r
                              )
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-500">
                          Discount (₹)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.discountAmount}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, discountAmount: e.target.value } : r
                              )
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-500">
                          GST %
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={line.gstRate}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, gstRate: e.target.value } : r
                              )
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Shipping Charges (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={shippingCharges}
                    onChange={(e) => setShippingCharges(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Notes
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deductStock}
                  onChange={(e) => setDeductStock(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Deduct warehouse stock immediately upon issuing invoice</span>
              </label>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatINR(liveCreateTotals.subtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Estimated Tax</span>
                  <span>{formatINR(liveCreateTotals.taxTotal)}</span>
                </div>
                <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Grand Total</span>
                  <span>{formatINR(liveCreateTotals.grandTotal)}</span>
                </div>
              </div>
            </div>
          ) : invoice ? (
            <div className="space-y-5">
              {/* Seller & Buyer GST Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">
                    Seller
                  </div>
                  <div className="font-bold text-slate-900">
                    {invoice.sellerSnapshot?.businessName || "—"}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    GSTIN: {invoice.sellerSnapshot?.gstin || "Not configured"}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 uppercase">
                    Bill To
                  </div>
                  <div className="font-bold text-slate-900">
                    {invoice.customerSnapshot?.name || invoice.leadId?.name || "—"}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {invoice.customerSnapshot?.gstin
                      ? `GSTIN: ${invoice.customerSnapshot.gstin}`
                      : invoice.placeOfSupply
                      ? `Supply: ${invoice.placeOfSupply}`
                      : "Consumer / Unregistered"}
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={handleDownloadPdf}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {downloadingPdf ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>Download PDF</span>
                </button>

                {canManage && invoice.status !== "void" && (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(sendingChannel)}
                      onClick={() => handleSend("email")}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <Mail className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{sendingChannel === "email" ? "Sending..." : "Send Email"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(sendingChannel)}
                      onClick={() => handleSend("whatsapp")}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <MessageCircle className="w-3.5 h-3.5 text-emerald-600" />
                      <span>
                        {sendingChannel === "whatsapp" ? "Sending..." : "Send WhatsApp"}
                      </span>
                    </button>
                  </>
                )}

                {canPay && (
                  <button
                    type="button"
                    onClick={() => setShowPaymentForm((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                  >
                    <IndianRupee className="w-3.5 h-3.5" />
                    <span>Record Payment</span>
                  </button>
                )}

                {canVoid && (
                  <button
                    type="button"
                    onClick={() => setShowVoidPrompt((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold cursor-pointer"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Void Invoice</span>
                  </button>
                )}
              </div>

              {showPaymentForm && canPay && (
                <form
                  onSubmit={handleRecordPayment}
                  className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/40 space-y-3"
                >
                  <div className="font-bold text-emerald-900">
                    Record Customer Payment (Due: {formatINR(invoice.balanceDue)})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Amount (₹)
                      </label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        max={invoice.balanceDue}
                        required
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                        className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Method
                      </label>
                      <select
                        value={payMethod}
                        onChange={(e) => setPayMethod(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-white"
                      >
                        {PAYMENT_METHOD_OPTIONS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Reference / UTR
                      </label>
                      <input
                        type="text"
                        value={payReference}
                        onChange={(e) => setPayReference(e.target.value)}
                        placeholder="UPI/NEFT ref"
                        className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPaymentForm(false)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="inline-flex items-center gap-1 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Save Payment</span>
                    </button>
                  </div>
                </form>
              )}

              {showVoidPrompt && canVoid && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 space-y-2.5">
                  <div className="font-bold text-rose-800">
                    Void Invoice {invoice.stockDeducted ? "& Restore Deducted Stock" : ""}?
                  </div>
                  <input
                    type="text"
                    value={voidReason}
                    onChange={(e) => setVoidReason(e.target.value)}
                    placeholder="Reason for voiding invoice..."
                    className="w-full h-9 px-3 rounded-xl border border-rose-200 bg-white"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowVoidPrompt(false)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold cursor-pointer"
                    >
                      Keep Invoice
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleVoid}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                    >
                      Confirm Void
                    </button>
                  </div>
                </div>
              )}

              {/* Itemized GST Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Item / HSN</th>
                      <th className="py-2.5 px-3 text-right">Qty × Rate</th>
                      <th className="py-2.5 px-3 text-right">Taxable</th>
                      <th className="py-2.5 px-3 text-right">
                        {invoice.taxMode === "igst" ? "IGST" : "CGST + SGST"}
                      </th>
                      <th className="py-2.5 px-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(invoice.items || []).map((item) => (
                      <tr key={getEntityId(item)}>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-800">
                            {item.productName}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            HSN: {item.hsnCode || "—"} · GST {item.gstRate ?? 0}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700">
                          {item.qty} × {formatINR(item.unitPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700">
                          {formatINR(item.taxableAmount)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700">
                          {invoice.taxMode === "igst"
                            ? formatINR(item.igstAmount)
                            : `${formatINR(item.cgstAmount)} + ${formatINR(item.sgstAmount)}`}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900">
                          {formatINR(item.lineTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Totals Summary */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatINR(invoice.subtotal)}</span>
                </div>
                {invoice.discountTotal > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Discount</span>
                    <span>- {formatINR(invoice.discountTotal)}</span>
                  </div>
                )}
                {invoice.taxMode === "cgst_sgst" ? (
                  <>
                    <div className="flex justify-between text-slate-600">
                      <span>CGST</span>
                      <span>{formatINR(invoice.cgstTotal)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>SGST</span>
                      <span>{formatINR(invoice.sgstTotal)}</span>
                    </div>
                  </>
                ) : invoice.taxMode === "igst" ? (
                  <div className="flex justify-between text-slate-600">
                    <span>IGST</span>
                    <span>{formatINR(invoice.igstTotal)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Grand Total</span>
                  <span>{formatINR(invoice.grandTotal)}</span>
                </div>
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>Amount Paid</span>
                  <span>{formatINR(invoice.amountPaid)}</span>
                </div>
                <div className="flex justify-between font-bold text-sm text-slate-900">
                  <span>Balance Due</span>
                  <span className={invoice.balanceDue > 0 ? "text-rose-700" : "text-emerald-700"}>
                    {formatINR(invoice.balanceDue)}
                  </span>
                </div>
              </div>

              {/* Payments History */}
              {(invoice.payments || []).length > 0 && (
                <div className="space-y-2">
                  <div className="font-bold text-slate-800">Payment History</div>
                  <div className="border border-slate-200 rounded-2xl divide-y divide-slate-100">
                    {invoice.payments.map((p) => (
                      <div
                        key={getEntityId(p)}
                        className="px-3.5 py-2.5 flex items-center justify-between"
                      >
                        <div>
                          <div className="font-semibold text-slate-800 uppercase">
                            {p.method} {p.reference ? `· ${p.reference}` : ""}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {formatInventoryDateTime(p.paidAt)}
                          </div>
                        </div>
                        <span className="font-bold text-emerald-700">
                          {formatINR(p.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>

        {isCreate && (
          <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleCreateInvoice}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Issue GST Invoice</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
