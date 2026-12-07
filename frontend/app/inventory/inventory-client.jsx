"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  Package,
  AlertTriangle,
  Truck,
  Receipt,
  Plus,
  Search,
  RefreshCw,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Building2,
  ShoppingBag,
  ArrowUpDown,
  Pencil,
  Trash2,
  History,
  ShieldAlert,
  X,
  Lock,
  Sparkles,
  ArrowUpRight,
} from "lucide-react"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import { toast } from "react-hot-toast"
import TrialUpgradeModal from "@/components/trial-upgrade-modal"
import {
  getEntityId,
  formatINR,
  formatInventoryDate,
  PO_STATUS_OPTIONS,
  PO_STATUS_META,
  SO_STATUS_OPTIONS,
  SO_STATUS_META,
  INVOICE_STATUS_OPTIONS,
  INVOICE_STATUS_META,
  INVOICE_TAX_MODE_LABELS,
  getStockStatusMeta,
} from "@/lib/inventory-ui"
import ProductModal from "@/components/inventory/product-modal"
import StockAdjustDrawer from "@/components/inventory/stock-adjust-drawer"
import VendorModal from "@/components/inventory/vendor-modal"
import PurchaseOrderDrawer from "@/components/inventory/purchase-order-drawer"
import SalesOrderDrawer from "@/components/inventory/sales-order-drawer"
import InvoiceDrawer from "@/components/inventory/invoice-drawer"

const TABS = [
  { id: "products", label: "Products & Stock", icon: Package },
  { id: "vendors", label: "Vendors", icon: Building2 },
  { id: "purchase_orders", label: "Purchase Orders", icon: Truck },
  { id: "sales_orders", label: "Sales Orders", icon: ShoppingBag },
  { id: "invoices", label: "GST Invoices", icon: Receipt },
]

const DEFAULT_LIMIT = 20

export default function InventoryClient() {
  const { user, activeWorkspace, hasPermission, accountEntitlements } = useAuth()
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false)
  const [planLockedError, setPlanLockedError] = useState(false)

  const isInventoryPlanLocked = Boolean(
    (user?.role !== "super_admin" && accountEntitlements?.features?.inventoryManagement === false) ||
      planLockedError
  )
  const currentPlanLabel =
    accountEntitlements?.planName ||
    (accountEntitlements?.isTrial ? "15-Day Free Trial" : "Standard Plan")

  const canView =
    typeof hasPermission === "function" ? hasPermission("inventory.view") : false
  const canManageProducts =
    typeof hasPermission === "function"
      ? hasPermission("inventory.products.manage")
      : false
  const canAdjustStock =
    typeof hasPermission === "function"
      ? hasPermission("inventory.stock.adjust")
      : false
  const canManageVendors =
    typeof hasPermission === "function"
      ? hasPermission("inventory.vendors.manage")
      : false
  const canDelete =
    typeof hasPermission === "function" ? hasPermission("inventory.delete") : false
  const canManagePOs =
    typeof hasPermission === "function"
      ? hasPermission("inventory.purchase_orders.manage")
      : false
  const canManageSOs =
    typeof hasPermission === "function"
      ? hasPermission("inventory.sales_orders.manage")
      : false
  const canManageInvoices =
    typeof hasPermission === "function"
      ? hasPermission("inventory.invoices.manage")
      : false

  const activeWorkspaceId = getEntityId(activeWorkspace)
  const [workspaceTick, setWorkspaceTick] = useState(0)

  const [activeTab, setActiveTab] = useState("products")
  const [stats, setStats] = useState({
    totalProducts: 0,
    lowStockCount: 0,
    outOfStockCount: 0,
    totalStockValue: 0,
    activeVendors: 0,
    openPurchaseOrders: 0,
    openSalesOrders: 0,
    unpaidInvoicesCount: 0,
    unpaidInvoicesAmount: 0,
  })

  // Shared lookup caches for drawer creation dropdowns
  const [cachedVendors, setCachedVendors] = useState([])
  const [cachedProducts, setCachedProducts] = useState([])

  // Active tab list state
  const [rows, setRows] = useState([])
  const [pagination, setPagination] = useState({
    page: 1,
    limit: DEFAULT_LIMIT,
    total: 0,
    totalPages: 1,
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")

  // Filters
  const [searchInput, setSearchInput] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [stockFilter, setStockFilter] = useState("all") // "all" | "low" | "out"
  const [categoryFilter, setCategoryFilter] = useState("")
  const [statusFilter, setStatusFilter] = useState("all")
  const [page, setPage] = useState(1)

  // Modal & Drawer state
  const [productModalOpen, setProductModalOpen] = useState(false)
  const [editingProduct, setEditingProduct] = useState(null)
  const [stockDrawerProduct, setStockDrawerProduct] = useState(null)

  const [vendorModalOpen, setVendorModalOpen] = useState(false)
  const [editingVendor, setEditingVendor] = useState(null)

  const [poDrawerState, setPoDrawerState] = useState({
    isOpen: false,
    mode: "view",
    poId: null,
    initialPo: null,
  })
  const [soDrawerState, setSoDrawerState] = useState({
    isOpen: false,
    mode: "view",
    soId: null,
    initialSo: null,
  })
  const [invDrawerState, setInvDrawerState] = useState({
    isOpen: false,
    mode: "view",
    invoiceId: null,
    initialInvoice: null,
  })

  const statsAbortRef = useRef(null)
  const listAbortRef = useRef(null)
  const listReqIdRef = useRef(0)

  useEffect(() => {
    const handleWorkspaceChanged = () => {
      setPage(1)
      setWorkspaceTick((n) => n + 1)
    }
    window.addEventListener("leadflow_workspace_changed", handleWorkspaceChanged)
    return () => {
      window.removeEventListener("leadflow_workspace_changed", handleWorkspaceChanged)
    }
  }, [])

  // Debounce search by 350ms
  useEffect(() => {
    const timer = setTimeout(() => {
      const trimmed = searchInput.trim()
      setDebouncedSearch((prev) => {
        if (prev !== trimmed) setPage(1)
        return trimmed
      })
    }, 350)
    return () => clearTimeout(timer)
  }, [searchInput])

  const fetchStats = useCallback(async () => {
    if (!canView || isInventoryPlanLocked) return
    if (statsAbortRef.current) statsAbortRef.current.abort()
    const controller = new AbortController()
    statsAbortRef.current = controller

    try {
      const res = await apiClient.getInventoryStats({ signal: controller.signal })
      if (controller.signal.aborted) return
      const data = res?.data || res || {}
      setStats({
        totalProducts: Number(data.totalProducts || 0),
        lowStockCount: Number(data.lowStockCount || 0),
        outOfStockCount: Number(data.outOfStockCount || 0),
        totalStockValue: Number(data.totalStockValue || 0),
        activeVendors: Number(data.activeVendors || 0),
        openPurchaseOrders: Number(data.openPurchaseOrders || 0),
        openSalesOrders: Number(data.openSalesOrders || 0),
        unpaidInvoicesCount: Number(data.unpaidInvoicesCount || 0),
        unpaidInvoicesAmount: Number(data.unpaidInvoicesAmount || 0),
      })
    } catch (err) {
      if (err?.code === "FEATURE_LOCKED_PLAN") {
        setPlanLockedError(true)
      }
    }
  }, [canView, isInventoryPlanLocked])

  const fetchTabRows = useCallback(async () => {
    if (!canView || isInventoryPlanLocked) return
    if (listAbortRef.current) listAbortRef.current.abort()
    const controller = new AbortController()
    listAbortRef.current = controller
    const reqId = ++listReqIdRef.current

    try {
      setLoading(true)
      setError("")
      const baseParams = {
        page,
        limit: DEFAULT_LIMIT,
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
      }

      let res
      if (activeTab === "products") {
        res = await apiClient.getInventoryProducts(
          {
            ...baseParams,
            ...(categoryFilter.trim() ? { category: categoryFilter.trim() } : {}),
            ...(stockFilter === "low" ? { lowStockOnly: "true" } : {}),
            ...(stockFilter === "out" ? { outOfStockOnly: "true" } : {}),
          },
          { signal: controller.signal }
        )
      } else if (activeTab === "vendors") {
        res = await apiClient.getInventoryVendors(baseParams, {
          signal: controller.signal,
        })
      } else if (activeTab === "purchase_orders") {
        res = await apiClient.getPurchaseOrders(
          {
            ...baseParams,
            ...(statusFilter !== "all" ? { status: statusFilter } : {}),
          },
          { signal: controller.signal }
        )
      } else if (activeTab === "sales_orders") {
        res = await apiClient.getSalesOrders(
          {
            ...baseParams,
            ...(statusFilter !== "all" ? { status: statusFilter } : {}),
          },
          { signal: controller.signal }
        )
      } else {
        res = await apiClient.getInvoices(
          {
            ...baseParams,
            ...(statusFilter !== "all" ? { status: statusFilter } : {}),
          },
          { signal: controller.signal }
        )
      }

      if (controller.signal.aborted || reqId !== listReqIdRef.current) return

      const payload = res?.data || res || {}
      const list = Array.isArray(payload.items)
        ? payload.items
        : Array.isArray(res?.items)
        ? res.items
        : []
      setRows(list)
      if (activeTab === "products" && list.length > 0 && page === 1 && !debouncedSearch) {
        setCachedProducts(list)
      }
      if (activeTab === "vendors" && list.length > 0 && page === 1 && !debouncedSearch) {
        setCachedVendors(list)
      }
      setPagination(
        payload.pagination || {
          page,
          limit: DEFAULT_LIMIT,
          total: list.length,
          totalPages: 1,
        }
      )
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return
      if (err?.code === "FEATURE_LOCKED_PLAN") {
        setPlanLockedError(true)
        return
      }
      setError(err?.message || "Failed to load inventory data.")
    } finally {
      if (!controller.signal.aborted && reqId === listReqIdRef.current) {
        setLoading(false)
      }
    }
  }, [
    canView,
    isInventoryPlanLocked,
    activeTab,
    page,
    debouncedSearch,
    categoryFilter,
    stockFilter,
    statusFilter,
  ])

  useEffect(() => {
    if (!canView || isInventoryPlanLocked) return
    fetchStats()
    return () => {
      if (statsAbortRef.current) statsAbortRef.current.abort()
    }
  }, [canView, isInventoryPlanLocked, activeWorkspaceId, workspaceTick, fetchStats])

  useEffect(() => {
    if (!canView || isInventoryPlanLocked) return
    fetchTabRows()
    return () => {
      if (listAbortRef.current) listAbortRef.current.abort()
    }
  }, [canView, isInventoryPlanLocked, activeWorkspaceId, workspaceTick, fetchTabRows])

  const handleRefreshAll = () => {
    fetchStats()
    fetchTabRows()
  }

  const switchTab = (tabId) => {
    setActiveTab(tabId)
    setPage(1)
    setStatusFilter("all")
    setSearchInput("")
    setDebouncedSearch("")
    setStockFilter("all")
  }

  const handleDeleteVendor = async (vendor) => {
    if (!canDelete) return
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Delete vendor '${vendor.name}' (${vendor.vendorCode})?`)
    ) {
      return
    }
    try {
      await apiClient.deleteInventoryVendor(getEntityId(vendor))
      toast.success(`Vendor ${vendor.name} deleted`)
      handleRefreshAll()
    } catch (err) {
      toast.error(err?.message || "Failed to delete vendor.")
      if (err?.code === "FEATURE_LOCKED_PLAN") {
        setPlanLockedError(true)
      }
    }
  }

  if (!canView) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3 shadow-2xs">
          <div className="w-11 h-11 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-slate-900">
            Inventory Access Restricted
          </h2>
          <p className="text-xs text-slate-500">
            You need the <code className="font-mono">inventory.view</code> permission
            to view products, stock ledgers, purchase orders, sales orders, or invoices.
          </p>
        </div>
      </div>
    )
  }

  if (isInventoryPlanLocked) {
    return (
      <div className="min-h-[75vh] flex items-center justify-center p-6 bg-[#f8fafc]">
        <div className="max-w-lg w-full bg-white border border-indigo-200/90 rounded-2xl p-8 text-center space-y-5 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mx-auto shadow-sm">
            <Lock className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-indigo-50 text-indigo-700 border border-indigo-200">
              Professional Plan Feature
            </span>
            <h1 className="text-lg font-bold text-slate-900">
              Inventory &amp; GST Billing is Available on the Professional Plan
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Your current <strong>{currentPlanLabel}</strong> does not include multi-tab stock ledgers, vendor management, purchase orders, sales orders, or GST tax invoicing. Upgrade to the <strong>Professional Plan</strong> to unlock the complete Inventory module.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setUpgradeModalOpen(true)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Upgrade to Professional</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <TrialUpgradeModal
          open={upgradeModalOpen}
          onClose={() => setUpgradeModalOpen(false)}
          title="Unlock Inventory & GST Billing"
          subtitle="Stock ledgers, vendor purchasing, sales orders, and GST invoices are included in the Professional Plan."
          reason="Unlock Inventory & GST Billing"
          targetPlan="Professional Plan"
        />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] p-4 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            Inventory & GST Billing
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Single-warehouse stock ledger, vendors, purchase orders, sales orders & tax invoices
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-indigo-600" : ""}`} />
            <span>Refresh</span>
          </button>

          {activeTab === "products" && canManageProducts && (
            <button
              type="button"
              onClick={() => {
                setEditingProduct(null)
                setProductModalOpen(true)
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Product</span>
            </button>
          )}

          {activeTab === "vendors" && canManageVendors && (
            <button
              type="button"
              onClick={() => {
                setEditingVendor(null)
                setVendorModalOpen(true)
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Vendor</span>
            </button>
          )}

          {activeTab === "purchase_orders" && canManagePOs && (
            <button
              type="button"
              onClick={() =>
                setPoDrawerState({
                  isOpen: true,
                  mode: "create",
                  poId: null,
                  initialPo: null,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Purchase Order</span>
            </button>
          )}

          {activeTab === "sales_orders" && canManageSOs && (
            <button
              type="button"
              onClick={() =>
                setSoDrawerState({
                  isOpen: true,
                  mode: "create",
                  soId: null,
                  initialSo: null,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Sales Order</span>
            </button>
          )}

          {activeTab === "invoices" && canManageInvoices && (
            <button
              type="button"
              onClick={() =>
                setInvDrawerState({
                  isOpen: true,
                  mode: "create",
                  invoiceId: null,
                  initialInvoice: null,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Invoice</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => switchTab("products")}
          className="text-left p-4 rounded-2xl border border-slate-200/90 bg-white shadow-2xs hover:border-slate-300 transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">
              Products & Stock Value
            </span>
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Package className="w-4 h-4" />
            </span>
          </div>
          <div className="text-xl font-bold text-slate-900">
            {stats.totalProducts}{" "}
            <span className="text-xs font-medium text-slate-500">items</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Valuation: <strong className="text-slate-800">{formatINR(stats.totalStockValue)}</strong>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("products")
            setStockFilter("low")
            setPage(1)
          }}
          className={`text-left p-4 rounded-2xl border bg-white shadow-2xs transition-all cursor-pointer ${
            stats.lowStockCount + stats.outOfStockCount > 0
              ? "border-amber-300 hover:border-amber-400"
              : "border-slate-200/90 hover:border-slate-300"
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">
              Low / Out of Stock
            </span>
            <span
              className={`w-8 h-8 rounded-xl flex items-center justify-center ${
                stats.outOfStockCount > 0
                  ? "bg-rose-50 text-rose-600"
                  : stats.lowStockCount > 0
                  ? "bg-amber-50 text-amber-600"
                  : "bg-emerald-50 text-emerald-600"
              }`}
            >
              <AlertTriangle className="w-4 h-4" />
            </span>
          </div>
          <div
            className={`text-xl font-bold ${
              stats.outOfStockCount > 0
                ? "text-rose-700"
                : stats.lowStockCount > 0
                ? "text-amber-700"
                : "text-slate-900"
            }`}
          >
            {stats.lowStockCount + stats.outOfStockCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats.lowStockCount} low · {stats.outOfStockCount} out of stock
          </div>
        </button>

        <button
          type="button"
          onClick={() => switchTab("sales_orders")}
          className="text-left p-4 rounded-2xl border border-slate-200/90 bg-white shadow-2xs hover:border-slate-300 transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">Open Orders</span>
            <span className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
              <Truck className="w-4 h-4" />
            </span>
          </div>
          <div className="text-xl font-bold text-slate-900">
            {stats.openPurchaseOrders + stats.openSalesOrders}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats.openPurchaseOrders} open POs · {stats.openSalesOrders} open SOs
          </div>
        </button>

        <button
          type="button"
          onClick={() => switchTab("invoices")}
          className="text-left p-4 rounded-2xl border border-slate-200/90 bg-white shadow-2xs hover:border-slate-300 transition-all cursor-pointer"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-500">
              Unpaid Receivables
            </span>
            <span className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Receipt className="w-4 h-4" />
            </span>
          </div>
          <div className="text-xl font-bold text-slate-900">
            {formatINR(stats.unpaidInvoicesAmount)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {stats.unpaidInvoicesCount} unpaid invoice(s)
          </div>
        </button>
      </div>

      {/* Main Content Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {/* Sub-Navigation Tabs */}
        <div className="px-4 pt-3 border-b border-slate-100 flex items-center gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const Icon = tab.icon
            const isActive = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => switchTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                  isActive
                    ? "border-indigo-600 text-indigo-600"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        {/* Search & Filter Toolbar */}
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center gap-3 bg-slate-50/50">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={
                activeTab === "products"
                  ? "Search product name, SKU, HSN..."
                  : activeTab === "vendors"
                  ? "Search vendor code, name, GSTIN, phone..."
                  : activeTab === "purchase_orders"
                  ? "Search PO number or vendor..."
                  : activeTab === "sales_orders"
                  ? "Search SO number or customer..."
                  : "Search INV number or customer..."
              }
              className="w-full h-9 pl-9 pr-8 rounded-xl border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput("")
                  setDebouncedSearch("")
                  setPage(1)
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {activeTab === "products" && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value)
                  setPage(1)
                }}
                placeholder="Category..."
                className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs w-36 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <select
                value={stockFilter}
                onChange={(e) => {
                  setStockFilter(e.target.value)
                  setPage(1)
                }}
                className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700"
              >
                <option value="all">All Stock Levels</option>
                <option value="low">Low Stock Only</option>
                <option value="out">Out of Stock Only</option>
              </select>
            </div>
          )}

          {activeTab === "purchase_orders" && (
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700"
            >
              {PO_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}

          {activeTab === "sales_orders" && (
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700"
            >
              {SO_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}

          {activeTab === "invoices" && (
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value)
                setPage(1)
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700"
            >
              {INVOICE_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {error && (
          <div className="m-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center justify-between">
            <span>{error}</span>
            <button
              type="button"
              onClick={fetchTabRows}
              className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Table Body */}
        <div className="overflow-x-auto">
          {loading && rows.length === 0 ? (
            <div className="py-16 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
              <span>Loading records...</span>
            </div>
          ) : rows.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              No matching records found.
            </div>
          ) : activeTab === "products" ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="py-3 px-4">Product / SKU</th>
                  <th className="py-3 px-4">HSN / GST</th>
                  <th className="py-3 px-4 text-right">Purchase / Sell</th>
                  <th className="py-3 px-4 text-right">Available Stock</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((p) => {
                  const stockMeta = getStockStatusMeta(p)
                  return (
                    <tr key={getEntityId(p)} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{p.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {p.sku ? `SKU: ${p.sku}` : "No SKU"}
                          {p.category ? ` · ${p.category}` : ""}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <div>HSN: {p.hsnCode || "—"}</div>
                        <div className="text-[11px] text-slate-400">
                          GST {p.gstRate ?? 18}%
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="font-semibold text-slate-900">
                          {formatINR(p.price?.amount ?? 0)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Cost: {formatINR(p.purchasePrice ?? 0)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="font-bold text-slate-900">
                          {p.trackInventory === false ? "—" : `${p.stockQty ?? 0} ${p.unit || "pcs"}`}
                        </div>
                        {p.trackInventory !== false && (
                          <div className="text-[11px] text-slate-400">
                            Reorder ≤ {p.reorderLevel ?? 5}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${stockMeta.badgeClass}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${stockMeta.dotClass}`} />
                          {stockMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setStockDrawerProduct(p)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                            title="Stock Ledger & Adjustment"
                          >
                            {canAdjustStock ? (
                              <ArrowUpDown className="w-3 h-3 text-indigo-600" />
                            ) : (
                              <History className="w-3 h-3 text-slate-500" />
                            )}
                            <span>{canAdjustStock ? "Adjust / Ledger" : "Ledger"}</span>
                          </button>
                          {canManageProducts && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingProduct(p)
                                setProductModalOpen(true)
                              }}
                              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                              title="Edit Product"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : activeTab === "vendors" ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="py-3 px-4">Vendor Code</th>
                  <th className="py-3 px-4">Name & Contact</th>
                  <th className="py-3 px-4">GSTIN</th>
                  <th className="py-3 px-4">Terms</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((v) => (
                  <tr key={getEntityId(v)} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono font-bold text-indigo-700">
                      {v.vendorCode || "—"}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900">{v.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {[v.contactPerson, v.phone, v.email].filter(Boolean).join(" · ") || "—"}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700">
                      {v.gstin || "—"}
                    </td>
                    <td className="py-3 px-4 text-slate-600">{v.paymentTerms || "Net 30"}</td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {canManageVendors && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingVendor(v)
                              setVendorModalOpen(true)
                            }}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                            title="Edit Vendor"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDeleteVendor(v)}
                            className="p-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer"
                            title="Delete Vendor"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : activeTab === "purchase_orders" ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="py-3 px-4">PO #</th>
                  <th className="py-3 px-4">Vendor</th>
                  <th className="py-3 px-4">Order Date</th>
                  <th className="py-3 px-4 text-right">Grand Total</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((po) => {
                  const meta = PO_STATUS_META[po.status] || PO_STATUS_META.draft
                  return (
                    <tr
                      key={getEntityId(po)}
                      onClick={() =>
                        setPoDrawerState({
                          isOpen: true,
                          mode: "view",
                          poId: getEntityId(po),
                          initialPo: po,
                        })
                      }
                      className="hover:bg-indigo-50/40 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-indigo-700">
                        {po.poNumber}
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {po.vendorSnapshot?.name || po.vendorId?.name || "—"}
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        {formatInventoryDate(po.orderDate)}
                      </td>
                      <td className="py-3 px-4 text-right font-bold text-slate-900">
                        {formatINR(po.grandTotal)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.badgeClass}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                          {meta.label}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : activeTab === "sales_orders" ? (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="py-3 px-4">SO #</th>
                  <th className="py-3 px-4">Customer / Lead</th>
                  <th className="py-3 px-4">Stock</th>
                  <th className="py-3 px-4 text-right">Grand Total</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((so) => {
                  const meta = SO_STATUS_META[so.status] || SO_STATUS_META.draft
                  return (
                    <tr
                      key={getEntityId(so)}
                      onClick={() =>
                        setSoDrawerState({
                          isOpen: true,
                          mode: "view",
                          soId: getEntityId(so),
                          initialSo: so,
                        })
                      }
                      className="hover:bg-indigo-50/40 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-indigo-700">
                        {so.soNumber}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">
                          {so.customerSnapshot?.name || so.leadId?.name || "—"}
                        </div>
                        {so.leadId?.name && (
                          <span className="inline-block text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">
                            Lead Linked
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            so.stockDeducted
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {so.stockDeducted ? "Deducted" : "Pending"}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-bold text-slate-900">
                        {formatINR(so.grandTotal)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.badgeClass}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                          {meta.label}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <tr>
                  <th className="py-3 px-4">Invoice #</th>
                  <th className="py-3 px-4">Customer / Links</th>
                  <th className="py-3 px-4">Tax Mode</th>
                  <th className="py-3 px-4 text-right">Total / Paid / Due</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((inv) => {
                  const meta =
                    INVOICE_STATUS_META[inv.status] || INVOICE_STATUS_META.issued
                  return (
                    <tr
                      key={getEntityId(inv)}
                      onClick={() =>
                        setInvDrawerState({
                          isOpen: true,
                          mode: "view",
                          invoiceId: getEntityId(inv),
                          initialInvoice: inv,
                        })
                      }
                      className="hover:bg-indigo-50/40 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-indigo-700">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">
                          {inv.customerSnapshot?.name || inv.leadId?.name || "—"}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {inv.salesOrderId?.soNumber ? `${inv.salesOrderId.soNumber} · ` : ""}
                          {formatInventoryDate(inv.invoiceDate)}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700 font-medium">
                        {INVOICE_TAX_MODE_LABELS[inv.taxMode] || inv.taxMode}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="font-bold text-slate-900">
                          {formatINR(inv.grandTotal)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Paid: {formatINR(inv.amountPaid)} ·{" "}
                          <span className={inv.balanceDue > 0 ? "text-rose-600 font-semibold" : "text-emerald-600"}>
                            Due: {formatINR(inv.balanceDue)}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.badgeClass}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                          {meta.label}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
          <span>
            Showing page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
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
      </div>

      {/* Modular Modals & Drawers */}
      <ProductModal
        isOpen={productModalOpen}
        product={editingProduct}
        vendors={cachedVendors}
        onClose={() => setProductModalOpen(false)}
        onSaved={handleRefreshAll}
      />

      <StockAdjustDrawer
        isOpen={Boolean(stockDrawerProduct)}
        product={stockDrawerProduct}
        canAdjustStock={canAdjustStock}
        onClose={() => setStockDrawerProduct(null)}
        onAdjusted={handleRefreshAll}
      />

      <VendorModal
        isOpen={vendorModalOpen}
        vendor={editingVendor}
        onClose={() => setVendorModalOpen(false)}
        onSaved={handleRefreshAll}
      />

      <PurchaseOrderDrawer
        isOpen={poDrawerState.isOpen}
        mode={poDrawerState.mode}
        poId={poDrawerState.poId}
        initialPo={poDrawerState.initialPo}
        canManage={canManagePOs}
        products={cachedProducts}
        vendors={cachedVendors}
        onClose={() =>
          setPoDrawerState((s) => ({ ...s, isOpen: false }))
        }
        onSaved={handleRefreshAll}
      />

      <SalesOrderDrawer
        isOpen={soDrawerState.isOpen}
        mode={soDrawerState.mode}
        soId={soDrawerState.soId}
        initialSo={soDrawerState.initialSo}
        canManage={canManageSOs}
        canManageInvoices={canManageInvoices}
        products={cachedProducts}
        onClose={() =>
          setSoDrawerState((s) => ({ ...s, isOpen: false }))
        }
        onSaved={handleRefreshAll}
        onInvoiceGenerated={(generatedInv) => {
          setSoDrawerState((s) => ({ ...s, isOpen: false }))
          if (generatedInv) {
            setActiveTab("invoices")
            setInvDrawerState({
              isOpen: true,
              mode: "view",
              invoiceId: getEntityId(generatedInv),
              initialInvoice: generatedInv,
            })
          }
          handleRefreshAll()
        }}
      />

      <InvoiceDrawer
        isOpen={invDrawerState.isOpen}
        mode={invDrawerState.mode}
        invoiceId={invDrawerState.invoiceId}
        initialInvoice={invDrawerState.initialInvoice}
        canManage={canManageInvoices}
        products={cachedProducts}
        onClose={() =>
          setInvDrawerState((s) => ({ ...s, isOpen: false }))
        }
        onSaved={handleRefreshAll}
      />
    </div>
  )
}
