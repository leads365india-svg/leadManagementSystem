"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  X,
  Plus,
  Trash2,
  Loader2,
  ShoppingBag,
  CheckCircle2,
  Ban,
  Receipt,
  Package,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import {
  getEntityId,
  formatINR,
  formatInventoryDate,
  SO_STATUS_META,
} from "@/lib/inventory-ui"
import { toast } from "react-hot-toast"

function createEmptySoLine(products = []) {
  const first = products[0]
  return {
    productId: first ? getEntityId(first) : "",
    qty: 1,
    unitPrice: first ? Number(first.price?.amount || 0) : 0,
    discountAmount: 0,
    gstRate: first ? Number(first.gstRate ?? 18) : 18,
  }
}

export default function SalesOrderDrawer({
  isOpen,
  soId = null,
  initialSo = null,
  mode = "view", // "create" | "view"
  defaultLead = null,
  canManage = false,
  canManageInvoices = false,
  products: propProducts = [],
  onClose,
  onSaved,
  onInvoiceGenerated = null,
}) {
  const isCreate = mode === "create"
  const [so, setSo] = useState(initialSo)
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const [products, setProducts] = useState(propProducts)

  // Create form state
  const [leadId, setLeadId] = useState("")
  const [leadQuery, setLeadQuery] = useState("")
  const [leadResults, setLeadResults] = useState([])
  const [customerSnapshot, setCustomerSnapshot] = useState({
    name: "",
    phone: "",
    email: "",
    company: "",
    gstin: "",
  })
  const [billingAddress, setBillingAddress] = useState("")
  const [shippingAddress, setShippingAddress] = useState("")
  const [shippingCharges, setShippingCharges] = useState("0")
  const [notes, setNotes] = useState("")
  const [confirmImmediately, setConfirmImmediately] = useState(true)
  const [lines, setLines] = useState([])

  const [showCancelPrompt, setShowCancelPrompt] = useState(false)
  const [cancelReason, setCancelReason] = useState("")

  const abortRef = useRef(null)

  useEffect(() => {
    setProducts(propProducts)
  }, [propProducts])

  const loadSoDetail = useCallback(async () => {
    if (!isOpen || isCreate || !soId) return
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller

    try {
      setLoading(true)
      setError("")
      const res = await apiClient.getSalesOrderById(soId, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      setSo(res?.data || res)
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return
      setError(err?.message || "Failed to load sales order.")
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [isOpen, isCreate, soId])

  useEffect(() => {
    if (!isOpen) return
    setError("")
    setShowCancelPrompt(false)
    setCancelReason("")

    if (isCreate) {
      setSo(null)
      setLeadId(defaultLead ? getEntityId(defaultLead) : "")
      setLeadQuery(defaultLead?.name || "")
      setLeadResults([])
      setCustomerSnapshot({
        name: defaultLead?.name || "",
        phone: defaultLead?.phone || "",
        email: defaultLead?.email || "",
        company: defaultLead?.company || "",
        gstin: "",
      })
      setBillingAddress(defaultLead?.address || "")
      setShippingAddress(defaultLead?.address || "")
      setShippingCharges("0")
      setNotes("")
      setConfirmImmediately(true)
      setLines([createEmptySoLine(propProducts)])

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
                  ? [createEmptySoLine(rows)]
                  : prev
              )
            }
          })
          .catch(() => {})
      }
      return () => controller.abort()
    } else {
      setSo(initialSo)
      loadSoDetail()
      return () => {
        if (abortRef.current) abortRef.current.abort()
      }
    }
  }, [isOpen, isCreate, soId, initialSo, defaultLead, propProducts, loadSoDetail])

  const productMap = useMemo(() => {
    const map = new Map()
    products.forEach((p) => map.set(getEntityId(p), p))
    return map
  }, [products])

  const liveCreateTotals = useMemo(() => {
    let subtotal = 0
    let discountTotal = 0
    let taxTotal = 0
    lines.forEach((line) => {
      const qty = Math.max(0, Number(line.qty || 0))
      const price = Math.max(0, Number(line.unitPrice || 0))
      const disc = Math.max(0, Number(line.discountAmount || 0))
      const gst = Math.max(0, Number(line.gstRate || 0))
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
  }, [lines, shippingCharges])

  if (!isOpen) return null

  const handleSearchLeads = async () => {
    const q = leadQuery.trim()
    if (!q) return
    try {
      const res = await apiClient.getLeads({ search: q, limit: 8 })
      const rows = res?.leads || res?.data?.leads || res?.data || []
      setLeadResults(Array.isArray(rows) ? rows : [])
    } catch {
      setLeadResults([])
    }
  }

  const handlePickLead = (leadDoc) => {
    const lid = getEntityId(leadDoc)
    setLeadId(lid)
    setLeadQuery(leadDoc.name || "")
    setLeadResults([])
    setCustomerSnapshot((prev) => ({
      ...prev,
      name: leadDoc.name || prev.name,
      phone: leadDoc.phone || prev.phone,
      email: leadDoc.email || prev.email,
      company: leadDoc.company || prev.company,
    }))
  }

  const handleProductPick = (idx, nextProdId) => {
    const matched = productMap.get(nextProdId)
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

  const handleCreateSo = async (statusChoice) => {
    if (submitting) return
    const validItems = lines.filter((l) => l.productId && Number(l.qty) >= 1)
    if (validItems.length === 0) {
      setError("Add at least one product line with quantity >= 1.")
      return
    }

    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.createSalesOrder({
        leadId: leadId || null,
        status: statusChoice,
        customerSnapshot,
        billingAddress: billingAddress.trim(),
        shippingAddress: shippingAddress.trim(),
        shippingCharges: Number(shippingCharges || 0),
        notes: notes.trim(),
        items: validItems.map((l) => ({
          productId: l.productId,
          qty: Number(l.qty),
          unitPrice: Number(l.unitPrice || 0),
          discountAmount: Number(l.discountAmount || 0),
          gstRate: Number(l.gstRate || 0),
        })),
      })
      const created = res?.data || res
      toast.success(`Sales Order ${created?.soNumber || ""} created`)
      onSaved?.(created)
      onClose?.()
    } catch (err) {
      setError(err?.message || "Failed to create sales order.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleStatusUpdate = async (targetStatus, extra = {}) => {
    if (submitting || !so) return
    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.updateSalesOrder(getEntityId(so), {
        status: targetStatus,
        ...extra,
      })
      const updated = res?.data || res
      setSo(updated)
      setShowCancelPrompt(false)
      toast.success(
        `Order ${updated?.soNumber || ""} moved to ${SO_STATUS_META[targetStatus]?.label || targetStatus}`
      )
      onSaved?.(updated)
    } catch (err) {
      setError(err?.message || "Failed to update sales order.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleGenerateInvoice = async () => {
    if (submitting || !so) return
    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.createInvoiceFromSalesOrder(getEntityId(so), {})
      const invoice = res?.data || res
      toast.success(`Invoice ${invoice?.invoiceNumber || ""} generated`)
      await loadSoDetail()
      onSaved?.()
      onInvoiceGenerated?.(invoice)
    } catch (err) {
      setError(err?.message || "Failed to generate GST invoice.")
    } finally {
      setSubmitting(false)
    }
  }

  const soStatusMeta = SO_STATUS_META[so?.status] || SO_STATUS_META.draft
  const canCancel =
    canManage && ["draft", "confirmed", "processing"].includes(so?.status)

  return (
    <div className="fixed inset-0 z-[80] flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <ShoppingBag className="w-4 h-4" />
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-slate-900">
                  {isCreate ? "New Sales Order" : so?.soNumber || "Sales Order"}
                </h3>
                {!isCreate && so && (
                  <>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${soStatusMeta.badgeClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${soStatusMeta.dotClass}`} />
                      {soStatusMeta.label}
                    </span>
                    {so.stockDeducted && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <Package className="w-3 h-3" />
                        Stock Deducted
                      </span>
                    )}
                  </>
                )}
              </div>
              <p className="text-xs text-slate-500">
                {isCreate
                  ? "Reserve & deduct stock cleanly with atomic multi-item rollback"
                  : `${so?.customerSnapshot?.name || so?.leadId?.name || "Customer"} · ${formatInventoryDate(so?.orderDate)}`}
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
              <span>Loading sales order...</span>
            </div>
          ) : isCreate ? (
            <div className="space-y-4">
              {!defaultLead && (
                <div className="space-y-1.5">
                  <label className="block font-semibold text-slate-700">
                    Link CRM Lead (Optional)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={leadQuery}
                      onChange={(e) => setLeadQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault()
                          handleSearchLeads()
                        }
                      }}
                      placeholder="Search lead by name or phone..."
                      className="flex-1 h-9 px-3 rounded-xl border border-slate-200"
                    />
                    <button
                      type="button"
                      onClick={handleSearchLeads}
                      className="px-3 h-9 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 font-semibold cursor-pointer"
                    >
                      Find Lead
                    </button>
                  </div>
                  {leadResults.length > 0 && (
                    <div className="border border-slate-200 rounded-xl bg-white divide-y divide-slate-100 max-h-40 overflow-y-auto">
                      {leadResults.map((l) => (
                        <button
                          key={getEntityId(l)}
                          type="button"
                          onClick={() => handlePickLead(l)}
                          className="w-full text-left px-3 py-2 hover:bg-indigo-50/60 flex justify-between cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{l.name}</span>
                          <span className="text-slate-500">{l.phone}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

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
                    Customer Phone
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
                    Customer Email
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
                    Customer GSTIN (Optional)
                  </label>
                  <input
                    type="text"
                    value={customerSnapshot.gstin}
                    onChange={(e) =>
                      setCustomerSnapshot((c) => ({ ...c, gstin: e.target.value }))
                    }
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 uppercase"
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
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Shipping Address
                  </label>
                  <input
                    type="text"
                    value={shippingAddress}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Order Items</span>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, createEmptySoLine(products)])}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-semibold hover:bg-indigo-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Line</span>
                  </button>
                </div>

                {lines.map((line, idx) => {
                  const pickedProd = productMap.get(line.productId)
                  const avail = pickedProd?.stockQty ?? 0
                  return (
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
                              {p.name} ({p.trackInventory === false ? "Untracked" : `Stock: ${p.stockQty ?? 0} ${p.unit || "pcs"}`})
                            </option>
                          ))}
                        </select>
                        {pickedProd && pickedProd.trackInventory !== false && (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              Number(line.qty) > avail
                                ? "bg-rose-100 text-rose-700"
                                : "bg-emerald-100 text-emerald-700"
                            }`}
                          >
                            Avail: {avail}
                          </span>
                        )}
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
                  )
                })}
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
                  <label className="block font-semibold text-slate-700 mb-1">Notes</label>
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
                  checked={confirmImmediately}
                  onChange={(e) => setConfirmImmediately(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Confirm Order & Deduct Warehouse Stock Immediately</span>
              </label>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatINR(liveCreateTotals.subtotal)}</span>
                </div>
                {liveCreateTotals.discountTotal > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Discount</span>
                    <span>- {formatINR(liveCreateTotals.discountTotal)}</span>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>GST</span>
                  <span>{formatINR(liveCreateTotals.taxTotal)}</span>
                </div>
                <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Grand Total</span>
                  <span>{formatINR(liveCreateTotals.grandTotal)}</span>
                </div>
              </div>
            </div>
          ) : so ? (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div>
                  <div className="text-[11px] text-slate-500">Customer</div>
                  <div className="font-bold text-slate-900">
                    {so.customerSnapshot?.name || so.leadId?.name || "—"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {so.customerSnapshot?.phone || so.leadId?.phone || ""}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Order Date</div>
                  <div className="font-semibold text-slate-800">
                    {formatInventoryDate(so.orderDate)}
                  </div>
                  {so.invoiceId && (
                    <div className="text-[11px] text-indigo-700 font-semibold">
                      Invoice Linked
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Grand Total</div>
                  <div className="text-sm font-bold text-slate-900">
                    {formatINR(so.grandTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    GST: {formatINR(so.taxTotal)}
                  </div>
                </div>
              </div>

              {(canManage || canManageInvoices) && (
                <div className="flex flex-wrap items-center gap-2">
                  {canManage && so.status === "draft" && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleStatusUpdate("confirmed")}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Confirm Order (Deduct Stock)</span>
                    </button>
                  )}
                  {canManage && so.status === "confirmed" && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleStatusUpdate("processing")}
                      className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Mark Processing
                    </button>
                  )}
                  {canManage && ["confirmed", "processing"].includes(so.status) && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleStatusUpdate("shipped")}
                      className="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Mark Shipped
                    </button>
                  )}
                  {canManage &&
                    ["confirmed", "processing", "shipped"].includes(so.status) && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleStatusUpdate("delivered")}
                        className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Mark Delivered
                      </button>
                    )}
                  {canManageInvoices && !so.invoiceId && so.status !== "cancelled" && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleGenerateInvoice}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      <span>Generate GST Invoice</span>
                    </button>
                  )}
                  {canCancel && (
                    <button
                      type="button"
                      onClick={() => setShowCancelPrompt((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold cursor-pointer"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>Cancel Order</span>
                    </button>
                  )}
                </div>
              )}

              {showCancelPrompt && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 space-y-2.5">
                  <div className="font-bold text-rose-800">
                    Cancel Order {so.stockDeducted ? "& Restore Deducted Stock" : ""}?
                  </div>
                  <input
                    type="text"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Cancellation reason..."
                    className="w-full h-9 px-3 rounded-xl border border-rose-200 bg-white"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCancelPrompt(false)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold cursor-pointer"
                    >
                      Keep Order
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleStatusUpdate("cancelled", { cancelReason })}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                    >
                      Confirm Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Product</th>
                      <th className="py-2.5 px-3 text-right">Qty</th>
                      <th className="py-2.5 px-3 text-right">Price</th>
                      <th className="py-2.5 px-3 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(so.items || []).map((item) => (
                      <tr key={getEntityId(item)}>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-800">
                            {item.productName}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {item.sku || "—"} · GST {item.gstRate ?? 0}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold">
                          {item.qty} {item.unit || "pcs"}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700">
                          {formatINR(item.unitPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900">
                          {formatINR(item.lineTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
              onClick={() => handleCreateSo(confirmImmediately ? "confirmed" : "draft")}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{confirmImmediately ? "Create & Confirm Order" : "Save Draft"}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
