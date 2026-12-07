"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  X,
  ArrowUpDown,
  Loader2,
  History,
  ChevronLeft,
  ChevronRight,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import {
  getEntityId,
  formatINR,
  formatInventoryDateTime,
  STOCK_MOVEMENT_OPTIONS,
  STOCK_MOVEMENT_LABELS,
  getStockStatusMeta,
} from "@/lib/inventory-ui"
import { toast } from "react-hot-toast"

export default function StockAdjustDrawer({
  isOpen,
  product,
  canAdjustStock = false,
  onClose,
  onAdjusted,
}) {
  const productId = getEntityId(product)
  const [liveProduct, setLiveProduct] = useState(product)
  const [entries, setEntries] = useState([])
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 })
  const [loadingLedger, setLoadingLedger] = useState(false)

  const [movementType, setMovementType] = useState("manual_adjustment")
  const [quantityDelta, setQuantityDelta] = useState("")
  const [unitCost, setUnitCost] = useState("")
  const [notes, setNotes] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")

  const abortRef = useRef(null)

  useEffect(() => {
    setLiveProduct(product)
    setPage(1)
    setError("")
    setQuantityDelta("")
    setNotes("")
    setUnitCost(
      product?.purchasePrice !== undefined && product?.purchasePrice !== null
        ? String(product.purchasePrice)
        : "0"
    )
  }, [isOpen, product])

  const loadLedger = useCallback(
    async (targetPage = page) => {
      if (!isOpen || !productId) return
      if (abortRef.current) abortRef.current.abort()
      const controller = new AbortController()
      abortRef.current = controller

      try {
        setLoadingLedger(true)
        const res = await apiClient.getInventoryProductLedger(
          productId,
          { page: targetPage, limit: 15 },
          { signal: controller.signal }
        )
        if (controller.signal.aborted) return
        const payload = res?.data || res || {}
        const list = Array.isArray(payload.ledger)
          ? payload.ledger
          : Array.isArray(payload.items)
          ? payload.items
          : []
        setEntries(list)
        if (payload.pagination) {
          setPagination(payload.pagination)
        }
      } catch (err) {
        if (err?.name === "AbortError" || controller.signal.aborted) return
        setError(err?.message || "Failed to load stock ledger.")
      } finally {
        if (!controller.signal.aborted) setLoadingLedger(false)
      }
    },
    [isOpen, productId, page]
  )

  useEffect(() => {
    if (!isOpen || !productId) return
    loadLedger(page)
    return () => {
      if (abortRef.current) abortRef.current.abort()
    }
  }, [isOpen, productId, page, loadLedger])

  if (!isOpen || !product) return null

  const stockMeta = getStockStatusMeta(liveProduct)

  const handleAdjustSubmit = async (e) => {
    e.preventDefault()
    if (!canAdjustStock || submitting) return

    let deltaNum = Number(quantityDelta)
    if (!Number.isFinite(deltaNum) || deltaNum === 0) {
      setError("Enter a non-zero quantity change (positive to add, negative to deduct).")
      return
    }
    if (movementType === "damage_writeoff" && deltaNum > 0) {
      deltaNum = -Math.abs(deltaNum)
    }

    try {
      setSubmitting(true)
      setError("")
      const res = await apiClient.adjustInventoryProductStock(productId, {
        movementType,
        quantityDelta: deltaNum,
        unitCost: Number(unitCost || 0),
        notes: notes.trim(),
      })
      const updated = res?.data?.product || res?.product
      if (updated) {
        setLiveProduct(updated)
        onAdjusted?.(updated)
      }
      setQuantityDelta("")
      setNotes("")
      toast.success("Stock adjusted & recorded in ledger")
      setPage(1)
      loadLedger(1)
    } catch (err) {
      setError(err?.message || "Failed to adjust stock.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">
                {liveProduct?.name}
              </h3>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${stockMeta.badgeClass}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${stockMeta.dotClass}`} />
                {stockMeta.label}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              SKU: {liveProduct?.sku || "—"} · Available Stock:{" "}
              <strong className="text-slate-900">
                {liveProduct?.stockQty ?? 0} {liveProduct?.unit || "pcs"}
              </strong>{" "}
              (Reorder at {liveProduct?.reorderLevel ?? 5})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
              {error}
            </div>
          )}

          {canAdjustStock && (
            <form
              onSubmit={handleAdjustSubmit}
              className="p-4 rounded-2xl border border-indigo-100 bg-indigo-50/40 space-y-3 text-xs"
            >
              <div className="flex items-center gap-2 font-bold text-slate-900">
                <ArrowUpDown className="w-4 h-4 text-indigo-600" />
                <span>Adjust Stock Balance</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Movement Type
                  </label>
                  <select
                    value={movementType}
                    onChange={(e) => setMovementType(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  >
                    {STOCK_MOVEMENT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Qty Change (+/-)
                  </label>
                  <input
                    type="number"
                    required
                    value={quantityDelta}
                    onChange={(e) => setQuantityDelta(e.target.value)}
                    placeholder={movementType === "damage_writeoff" ? "-2" : "+10 or -5"}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Unit Cost (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={unitCost}
                    onChange={(e) => setUnitCost(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Reason / physical audit note..."
                  className="flex-1 h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-1.5 px-4 h-9 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Apply Adjustment</span>
                </button>
              </div>
            </form>
          )}

          {/* Chronological Immutable Stock Ledger */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <History className="w-4 h-4 text-slate-500" />
                <span>Immutable Stock Ledger ({pagination.total || entries.length})</span>
              </div>
              {loadingLedger && <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />}
            </div>

            {entries.length === 0 && !loadingLedger ? (
              <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-2xl">
                No stock movements recorded yet for this product.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Movement</th>
                      <th className="py-2.5 px-3 text-right">Delta</th>
                      <th className="py-2.5 px-3 text-right">Balance</th>
                      <th className="py-2.5 px-3">Reference / Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {entries.map((row) => {
                      const delta = Number(row.quantityDelta || 0)
                      const isPositive = delta >= 0
                      return (
                        <tr key={getEntityId(row)} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                            {formatInventoryDateTime(row.createdAt)}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-semibold text-slate-800">
                              {STOCK_MOVEMENT_LABELS[row.movementType] || row.movementType}
                            </span>
                            <div className="text-[11px] text-slate-400">
                              Cost: {formatINR(row.unitCost)}
                            </div>
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-bold ${
                              isPositive ? "text-emerald-700" : "text-rose-700"
                            }`}
                          >
                            {isPositive ? `+${delta}` : delta}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-700">
                            <span className="text-slate-400">{row.balanceBefore} →</span>{" "}
                            <strong className="text-slate-900">{row.balanceAfter}</strong>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 max-w-[200px]">
                            {row.referenceNumber && (
                              <span className="inline-block font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 mr-1">
                                {row.referenceNumber}
                              </span>
                            )}
                            <span className="text-[11px]">{row.notes || "—"}</span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-xs text-slate-600">
                <span>
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={page >= pagination.totalPages}
                    onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                    className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
