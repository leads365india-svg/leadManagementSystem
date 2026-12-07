"use client"

import { useEffect, useState } from "react"
import { X, Loader2, Package } from "lucide-react"
import { apiClient } from "@/lib/api"
import { getEntityId } from "@/lib/inventory-ui"
import { toast } from "react-hot-toast"

const DEFAULT_FORM = {
  name: "",
  type: "PRODUCT",
  category: "",
  sku: "",
  hsnCode: "",
  unit: "pcs",
  price: "",
  purchasePrice: "",
  gstRate: "18",
  trackInventory: true,
  openingStock: "0",
  reorderLevel: "5",
  preferredVendorId: "",
  description: "",
}

export default function ProductModal({
  isOpen,
  product = null,
  vendors = [],
  onClose,
  onSaved,
}) {
  const isEdit = Boolean(product)
  const [form, setForm] = useState(DEFAULT_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    if (!isOpen) return
    setError("")
    if (product) {
      setForm({
        name: product.name || "",
        type: product.type || "PRODUCT",
        category: product.category || "",
        sku: product.sku || "",
        hsnCode: product.hsnCode || "",
        unit: product.unit || "pcs",
        price:
          product.price?.amount !== undefined && product.price?.amount !== null
            ? String(product.price.amount)
            : "0",
        purchasePrice:
          product.purchasePrice !== undefined && product.purchasePrice !== null
            ? String(product.purchasePrice)
            : "0",
        gstRate:
          product.gstRate !== undefined && product.gstRate !== null
            ? String(product.gstRate)
            : "18",
        trackInventory: product.trackInventory !== false,
        openingStock: String(product.stockQty ?? 0),
        reorderLevel:
          product.reorderLevel !== undefined && product.reorderLevel !== null
            ? String(product.reorderLevel)
            : "5",
        preferredVendorId: getEntityId(product.preferredVendorId),
        description: product.description || "",
      })
    } else {
      setForm(DEFAULT_FORM)
    }
  }, [isOpen, product])

  if (!isOpen) return null

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (saving) return

    const cleanName = form.name.trim()
    if (cleanName.length < 2) {
      setError("Product name must be at least 2 characters.")
      return
    }

    const sellingPriceNum = Number(form.price || 0)
    const purchasePriceNum = Number(form.purchasePrice || 0)
    const gstRateNum = Number(form.gstRate || 0)
    const reorderLevelNum = Number(form.reorderLevel || 0)
    const openingStockNum = Number(form.openingStock || 0)

    if (!Number.isFinite(sellingPriceNum) || sellingPriceNum < 0) {
      setError("Selling price cannot be negative.")
      return
    }
    if (!Number.isFinite(purchasePriceNum) || purchasePriceNum < 0) {
      setError("Purchase price cannot be negative.")
      return
    }
    if (!Number.isFinite(gstRateNum) || gstRateNum < 0 || gstRateNum > 100) {
      setError("GST rate must be between 0 and 100.")
      return
    }

    const payload = {
      name: cleanName,
      type: form.type,
      category: form.category.trim(),
      sku: form.sku.trim().toUpperCase(),
      hsnCode: form.hsnCode.trim(),
      unit: form.unit.trim() || "pcs",
      price: sellingPriceNum,
      purchasePrice: purchasePriceNum,
      gstRate: gstRateNum,
      trackInventory: Boolean(form.trackInventory),
      reorderLevel: Math.max(0, reorderLevelNum || 0),
      preferredVendorId: form.preferredVendorId || null,
      description: form.description.trim(),
    }

    if (!isEdit && form.trackInventory) {
      payload.openingStock = Math.max(0, openingStockNum || 0)
    }

    try {
      setSaving(true)
      setError("")
      const res = isEdit
        ? await apiClient.updateInventoryProduct(getEntityId(product), payload)
        : await apiClient.createInventoryProduct(payload)

      const saved = res?.data || res
      toast.success(
        isEdit
          ? `${saved?.name || "Product"} updated`
          : `${saved?.name || "Product"} added to inventory`
      )
      onSaved?.(saved)
      onClose?.()
    } catch (err) {
      setError(err?.message || "Failed to save product.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Package className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {isEdit ? "Edit Inventory Product" : "Add New Inventory Product"}
              </h3>
              <p className="text-[11px] text-slate-500">
                SKU, HSN/SAC tax details & stock tracking settings
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4 text-xs">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-medium">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">
                Product / Service Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. POS Thermal Printer 80mm"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">SKU</label>
              <input
                type="text"
                value={form.sku}
                onChange={(e) => setForm((f) => ({ ...f, sku: e.target.value }))}
                placeholder="e.g. POS-PRN-80"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 uppercase focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">HSN / SAC Code</label>
              <input
                type="text"
                value={form.hsnCode}
                onChange={(e) => setForm((f) => ({ ...f, hsnCode: e.target.value }))}
                placeholder="e.g. 8471"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Category</label>
              <input
                type="text"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                placeholder="e.g. Hardware"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Type</label>
                <select
                  value={form.type}
                  onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}
                  className="w-full h-9 px-2.5 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="PRODUCT">Product</option>
                  <option value="SERVICE">Service</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Unit</label>
                <input
                  type="text"
                  value={form.unit}
                  onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
                  placeholder="pcs"
                  className="w-full h-9 px-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Selling Price (₹)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.price}
                onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))}
                placeholder="0.00"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Purchase Cost (₹)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.purchasePrice}
                onChange={(e) => setForm((f) => ({ ...f, purchasePrice: e.target.value }))}
                placeholder="0.00"
                className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">GST Rate (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                step="0.5"
                value={form.gstRate}
                onChange={(e) => setForm((f) => ({ ...f, gstRate: e.target.value }))}
                className="w-full h-9 px-3 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Preferred Vendor</label>
              <select
                value={form.preferredVendorId}
                onChange={(e) =>
                  setForm((f) => ({ ...f, preferredVendorId: e.target.value }))
                }
                className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">None</option>
                {vendors.map((v) => (
                  <option key={getEntityId(v)} value={getEntityId(v)}>
                    {v.vendorCode ? `${v.vendorCode} — ` : ""}
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={form.trackInventory}
                onChange={(e) =>
                  setForm((f) => ({ ...f, trackInventory: e.target.checked }))
                }
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>Track Warehouse Stock & Low-Stock Reorder Alerts</span>
            </label>

            {form.trackInventory && (
              <div className="grid grid-cols-2 gap-3">
                {!isEdit && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Opening Stock
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={form.openingStock}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, openingStock: e.target.value }))
                      }
                      className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>
                )}
                <div className={isEdit ? "col-span-2 sm:col-span-1" : ""}>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Reorder Alert Level
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.reorderLevel}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, reorderLevel: e.target.value }))
                    }
                    className="w-full h-9 px-3 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Description</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Optional product notes or specifications..."
              className="w-full p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 resize-none"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isEdit ? "Save Changes" : "Create Product"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
