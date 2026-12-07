"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  X,
  Plus,
  Trash2,
  Loader2,
  Truck,
  PackageCheck,
  Ban,
  CheckCircle2,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import {
  getEntityId,
  formatINR,
  formatInventoryDate,
  PO_STATUS_META,
} from "@/lib/inventory-ui"
import { toast } from "react-hot-toast"

function createEmptyLine(products = []) {
  const first = products[0]
  return {
    productId: first ? getEntityId(first) : "",
    orderedQty: 1,
    unitCost: first ? Number(first.purchasePrice || 0) : 0,
    gstRate: first ? Number(first.gstRate ?? 18) : 18,
  }
}

export default function PurchaseOrderDrawer({
  isOpen,
  poId = null,
  initialPo = null,
  mode = "view", // "create" | "view"
  canManage = false,
  products: propProducts = [],
  vendors: propVendors = [],
  onClose,
  onSaved,
}) {
  const isCreate = mode === "create"
  const [po, setPo] = useState(initialPo)
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")

  const [products, setProducts] = useState(propProducts)
  const [vendors, setVendors] = useState(propVendors)

  // Create form state
  const [vendorId, setVendorId] = useState("")
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState("")
  const [vendorBillNumber, setVendorBillNumber] = useState("")
  const [shippingCharges, setShippingCharges] = useState("0")
  const [notes, setNotes] = useState("")
  const [lines, setLines] = useState([])

  // Receive Stock inline form state
  const [showReceivePanel, setShowReceivePanel] = useState(false)
  const [receiveQtyMap, setReceiveQtyMap] = useState({})
  const [receiveNotes, setReceiveNotes] = useState("")
  const [showCancelPrompt, setShowCancelPrompt] = useState(false)
  const [cancelReason, setCancelReason] = useState("")

  const abortRef = useRef(null)

  useEffect(() => {
    setProducts(propProducts)
  }, [propProducts])

  useEffect(() => {
    setVendors(propVendors)
  }, [propVendors])

  const loadPoDetail = useCallback(async () => {
    if (!isOpen || isCreate || !poId) return
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller

    try {
      setLoading(true)
      setError("")
      const res = await apiClient.getPurchaseOrderById(poId, {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      const fetched = res?.data || res
      setPo(fetched)
      const initRecv = {}
      ;(fetched?.items || []).forEach((it) => {
        const rem = Math.max(0, Number(it.orderedQty || 0) - Number(it.receivedQty || 0))
        initRecv[getEntityId(it)] = rem > 0 ? String(rem) : "0"
      })
      setReceiveQtyMap(initRecv)
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return
      setError(err?.message || "Failed to load purchase order.")
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [isOpen, isCreate, poId])

  useEffect(() => {
    if (!isOpen) return
    setError("")
    setShowReceivePanel(false)
    setShowCancelPrompt(false)
    setCancelReason("")
    setReceiveNotes("")

    if (isCreate) {
      setPo(null)
      setVendorId(propVendors[0] ? getEntityId(propVendors[0]) : "")
      setExpectedDeliveryDate("")
      setVendorBillNumber("")
      setShippingCharges("0")
      setNotes("")
      setLines([createEmptyLine(propProducts)])

      // Lazy load products / vendors if missing
      const controller = new AbortController()
      if (propProducts.length === 0) {
        apiClient
          .getInventoryProducts({ limit: 100 }, { signal: controller.signal })
          .then((res) => {
            const rows = res?.data?.products || res?.products || []
            if (Array.isArray(rows) && rows.length > 0) {
              setProducts(rows)
              setLines((prev) =>
                prev.length === 1 && !prev[0].productId ? [createEmptyLine(rows)] : prev
              )
            }
          })
          .catch(() => {})
      }
      if (propVendors.length === 0) {
        apiClient
          .getInventoryVendors({ limit: 100, isActive: true }, { signal: controller.signal })
          .then((res) => {
            const rows = res?.data?.vendors || res?.vendors || []
            if (Array.isArray(rows) && rows.length > 0) {
              setVendors(rows)
              setVendorId((v) => v || getEntityId(rows[0]))
            }
          })
          .catch(() => {})
      }
      return () => controller.abort()
    } else {
      setPo(initialPo)
      loadPoDetail()
      return () => {
        if (abortRef.current) abortRef.current.abort()
      }
    }
  }, [isOpen, isCreate, poId, initialPo, propProducts, propVendors, loadPoDetail])

  const liveCreateTotals = useMemo(() => {
    let subtotal = 0
    let taxTotal = 0
    lines.forEach((line) => {
      const qty = Math.max(0, Number(line.orderedQty || 0))
      const cost = Math.max(0, Number(line.unitCost || 0))
      const gst = Math.max(0, Number(line.gstRate || 0))
      const base = qty * cost
      subtotal += base
      taxTotal += (base * gst) / 100
    })
    const ship = Math.max(0, Number(shippingCharges || 0))
    return {
      subtotal,
      taxTotal,
      grandTotal: subtotal + taxTotal + ship,
    }
  }, [lines, shippingCharges])

  if (!isOpen) return null

  const handleProductPick = (idx, nextProdId) => {
    const matched = products.find((p) => getEntityId(p) === nextProdId)
    setLines((prev) =>
      prev.map((row, i) =>
        i === idx
          ? {
              ...row,
              productId: nextProdId,
              unitCost: matched ? Number(matched.purchasePrice || 0) : row.unitCost,
              gstRate: matched ? Number(matched.gstRate ?? 18) : row.gstRate,
            }
          : row
      )
    )
  }

  const handleCreatePo = async (initialStatus) => {
    if (submitting) return
    if (!vendorId) {
      setError("Please select a vendor.")
      return
    }
    const validItems = lines.filter((l) => l.productId && Number(l.orderedQty) >= 1)
    if (validItems.length === 0) {
      setError("Add at least one valid product line with quantity >= 1.")
      return
    }

    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.createPurchaseOrder({
        vendorId,
        status: initialStatus,
        expectedDeliveryDate: expectedDeliveryDate || null,
        vendorBillNumber: vendorBillNumber.trim(),
        shippingCharges: Number(shippingCharges || 0),
        notes: notes.trim(),
        items: validItems.map((l) => ({
          productId: l.productId,
          orderedQty: Number(l.orderedQty),
          unitCost: Number(l.unitCost || 0),
          gstRate: Number(l.gstRate || 0),
        })),
      })
      const created = res?.data || res
      toast.success(`Purchase Order ${created?.poNumber || ""} created`)
      onSaved?.(created)
      onClose?.()
    } catch (err) {
      setError(err?.message || "Failed to create purchase order.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleStatusUpdate = async (targetStatus, extra = {}) => {
    if (submitting || !po) return
    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.updatePurchaseOrder(getEntityId(po), {
        status: targetStatus,
        ...extra,
      })
      const updated = res?.data || res
      setPo(updated)
      setShowCancelPrompt(false)
      toast.success(`PO updated to ${PO_STATUS_META[targetStatus]?.label || targetStatus}`)
      onSaved?.(updated)
    } catch (err) {
      setError(err?.message || "Failed to update purchase order.")
    } finally {
      setSubmitting(false)
    }
  }

  const handleReceiveStock = async ({ receiveAll = false } = {}) => {
    if (submitting || !po) return
    let payload
    if (receiveAll) {
      payload = {
        receiveAll: true,
        notes: receiveNotes.trim() || "Full inward stock receipt",
      }
    } else {
      const itemsToReceive = (po.items || [])
        .map((it) => {
          const itemId = getEntityId(it)
          const qtyNum = Number(receiveQtyMap[itemId] || 0)
          return { itemId, receiveQty: qtyNum }
        })
        .filter((x) => x.itemId && x.receiveQty > 0)

      if (itemsToReceive.length === 0) {
        setError("Enter a positive receive quantity for at least one line item.")
        return
      }
      payload = {
        items: itemsToReceive,
        notes: receiveNotes.trim() || "Partial/batch inward receipt",
      }
    }

    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.receivePurchaseOrder(getEntityId(po), payload)
      const updated = res?.data || res
      setPo(updated)
      setShowReceivePanel(false)
      setReceiveNotes("")
      toast.success(`Stock inward posted for ${updated?.poNumber || "PO"}`)
      onSaved?.(updated)
    } catch (err) {
      setError(err?.message || "Failed to receive stock.")
    } finally {
      setSubmitting(false)
    }
  }

  const poStatusMeta = PO_STATUS_META[po?.status] || PO_STATUS_META.draft
  const canReceive =
    canManage && ["ordered", "partially_received"].includes(po?.status)
  const canCancel =
    canManage && ["draft", "ordered", "partially_received"].includes(po?.status)

  return (
    <div className="fixed inset-0 z-[80] flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Truck className="w-4 h-4" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-slate-900">
                  {isCreate ? "New Purchase Order" : po?.poNumber || "Purchase Order"}
                </h3>
                {!isCreate && po && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${poStatusMeta.badgeClass}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${poStatusMeta.dotClass}`} />
                    {poStatusMeta.label}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                {isCreate
                  ? "Order stock from vendor with GST & expected delivery"
                  : `${po?.vendorSnapshot?.name || po?.vendorId?.name || "Vendor"} · Ordered ${formatInventoryDate(po?.orderDate)}`}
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
              <span>Loading purchase order details...</span>
            </div>
          ) : isCreate ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    Select Vendor <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={vendorId}
                    onChange={(e) => setVendorId(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  >
                    <option value="">Choose a vendor...</option>
                    {vendors.map((v) => (
                      <option key={getEntityId(v)} value={getEntityId(v)}>
                        {v.vendorCode ? `${v.vendorCode} — ` : ""}
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Expected Delivery Date
                  </label>
                  <input
                    type="date"
                    value={expectedDeliveryDate}
                    onChange={(e) => setExpectedDeliveryDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Vendor Ref / Bill No.
                  </label>
                  <input
                    type="text"
                    value={vendorBillNumber}
                    onChange={(e) => setVendorBillNumber(e.target.value)}
                    placeholder="Optional supplier bill #"
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Order Line Items</span>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => [...prev, createEmptyLine(products)])}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-semibold hover:bg-indigo-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Item</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {lines.map((line, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                    >
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Product
                        </label>
                        <select
                          value={line.productId}
                          onChange={(e) => handleProductPick(idx, e.target.value)}
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        >
                          <option value="">Select product...</option>
                          {products.map((p) => (
                            <option key={getEntityId(p)} value={getEntityId(p)}>
                              {p.name} {p.sku ? `(${p.sku})` : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Qty
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={line.orderedQty}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, orderedQty: e.target.value } : r
                              )
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Unit Cost
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.unitCost}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, unitCost: e.target.value } : r
                              )
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg border border-slate-200 bg-white"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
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
                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={lines.length <= 1}
                          onClick={() =>
                            setLines((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Shipping / Freight (₹)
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
                    placeholder="Supplier delivery instructions"
                    className="w-full h-9 px-3 rounded-xl border border-slate-200"
                  />
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span>{formatINR(liveCreateTotals.subtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Estimated GST</span>
                  <span>{formatINR(liveCreateTotals.taxTotal)}</span>
                </div>
                <div className="flex justify-between font-bold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Grand Total</span>
                  <span>{formatINR(liveCreateTotals.grandTotal)}</span>
                </div>
              </div>
            </div>
          ) : po ? (
            <div className="space-y-5">
              {/* Summary Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div>
                  <div className="text-[11px] text-slate-500">Vendor</div>
                  <div className="font-bold text-slate-900">
                    {po.vendorSnapshot?.name || po.vendorId?.name || "—"}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {po.vendorSnapshot?.gstin || po.vendorId?.gstin || ""}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Expected Delivery</div>
                  <div className="font-semibold text-slate-800">
                    {formatInventoryDate(po.expectedDeliveryDate)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Bill: {po.vendorBillNumber || "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Grand Total</div>
                  <div className="text-sm font-bold text-slate-900">
                    {formatINR(po.grandTotal)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Tax: {formatINR(po.taxTotal)}
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  {po.status === "draft" && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleStatusUpdate("ordered")}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Mark as Ordered</span>
                    </button>
                  )}

                  {canReceive && (
                    <button
                      type="button"
                      onClick={() => setShowReceivePanel((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                    >
                      <PackageCheck className="w-3.5 h-3.5" />
                      <span>{showReceivePanel ? "Hide Receipt Form" : "Receive Stock"}</span>
                    </button>
                  )}

                  {canCancel && (
                    <button
                      type="button"
                      onClick={() => setShowCancelPrompt((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold cursor-pointer"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>Cancel PO</span>
                    </button>
                  )}
                </div>
              )}

              {showCancelPrompt && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 space-y-2.5">
                  <div className="font-bold text-rose-800">Cancel this Purchase Order?</div>
                  <input
                    type="text"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Reason for cancellation (optional)"
                    className="w-full h-9 px-3 rounded-xl border border-rose-200 bg-white"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCancelPrompt(false)}
                      className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-semibold cursor-pointer"
                    >
                      Keep PO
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

              {showReceivePanel && canReceive && (
                <div className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/40 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-900">
                      Record Inward Stock Receipt
                    </span>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleReceiveStock({ receiveAll: true })}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Receive All Remaining
                    </button>
                  </div>

                  <div className="space-y-2">
                    {(po.items || []).map((item) => {
                      const itemId = getEntityId(item)
                      const remaining = Math.max(
                        0,
                        Number(item.orderedQty || 0) - Number(item.receivedQty || 0)
                      )
                      if (remaining <= 0) return null
                      return (
                        <div
                          key={itemId}
                          className="flex items-center justify-between gap-3 bg-white p-2.5 rounded-xl border border-emerald-100"
                        >
                          <div>
                            <div className="font-semibold text-slate-800">
                              {item.productName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Remaining: {remaining} of {item.orderedQty} {item.unit || "pcs"}
                            </div>
                          </div>
                          <input
                            type="number"
                            min="0"
                            max={remaining}
                            value={receiveQtyMap[itemId] ?? ""}
                            onChange={(e) =>
                              setReceiveQtyMap((prev) => ({
                                ...prev,
                                [itemId]: e.target.value,
                              }))
                            }
                            className="w-24 h-8 px-2.5 rounded-lg border border-slate-200 text-right font-semibold"
                          />
                        </div>
                      )
                    })}
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={receiveNotes}
                      onChange={(e) => setReceiveNotes(e.target.value)}
                      placeholder="GRN / Challan / Delivery note..."
                      className="flex-1 h-9 px-3 rounded-xl border border-slate-200 bg-white"
                    />
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleReceiveStock({ receiveAll: false })}
                      className="px-4 h-9 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Receive Entered Qty
                    </button>
                  </div>
                </div>
              )}

              {/* Items Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Product</th>
                      <th className="py-2.5 px-3 text-right">Ordered / Recv</th>
                      <th className="py-2.5 px-3 text-right">Unit Cost</th>
                      <th className="py-2.5 px-3 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(po.items || []).map((item) => (
                      <tr key={getEntityId(item)}>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-800">
                            {item.productName}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {item.sku || "—"} · GST {item.gstRate ?? 0}%
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <span className="font-bold text-slate-900">
                            {item.receivedQty ?? 0} / {item.orderedQty}
                          </span>{" "}
                          <span className="text-slate-400">{item.unit || "pcs"}</span>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700">
                          {formatINR(item.unitCost)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900">
                          {formatINR(item.lineTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {po.notes && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-600">
                  <span className="font-semibold text-slate-800">Notes: </span>
                  {po.notes}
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
              onClick={() => handleCreatePo("draft")}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              Save Draft
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleCreatePo("ordered")}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Create & Mark Ordered</span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
