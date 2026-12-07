const { Router } = require("express")
const {
  getInventoryStats,
  listProducts,
  createProduct,
  updateProduct,
  adjustProductStock,
  getProductLedger,
  listVendors,
  createVendor,
  updateVendor,
  deleteVendor,
  listPurchaseOrders,
  createPurchaseOrder,
  getPurchaseOrderById,
  updatePurchaseOrder,
  receivePurchaseOrder,
  listSalesOrders,
  createSalesOrder,
  convertQuotationToSalesOrder,
  getSalesOrderById,
  updateSalesOrder,
  listInvoices,
  createInvoice,
  createInvoiceFromSalesOrder,
  getInvoiceById,
  downloadInvoicePdf,
  recordInvoicePayment,
  voidInvoice,
  sendInvoice,
} = require("../controllers/inventoryController")
const { authenticate, checkPermission, requireTenantFeature } = require("../middleware/authMiddleware")

const router = Router()

router.use(authenticate)
router.use(requireTenantFeature("inventoryManagement"))

// Stats summary
router.get("/stats", checkPermission("inventory.view"), getInventoryStats)

// Products & Stock Ledger
router.get("/products", checkPermission("inventory.view"), listProducts)
router.post("/products", checkPermission("inventory.products.manage"), createProduct)
router.patch("/products/:id", checkPermission("inventory.products.manage"), updateProduct)
router.post("/products/:id/adjust-stock", checkPermission("inventory.stock.adjust"), adjustProductStock)
router.get("/products/:id/ledger", checkPermission("inventory.view"), getProductLedger)

// Vendors
router.get("/vendors", checkPermission("inventory.view"), listVendors)
router.post("/vendors", checkPermission("inventory.vendors.manage"), createVendor)
router.patch("/vendors/:id", checkPermission("inventory.vendors.manage"), updateVendor)
router.delete("/vendors/:id", checkPermission("inventory.delete"), deleteVendor)

// Purchase Orders & Stock Inward
router.get("/purchase-orders", checkPermission("inventory.view"), listPurchaseOrders)
router.post("/purchase-orders", checkPermission("inventory.purchase_orders.manage"), createPurchaseOrder)
router.get("/purchase-orders/:id", checkPermission("inventory.view"), getPurchaseOrderById)
router.patch("/purchase-orders/:id", checkPermission("inventory.purchase_orders.manage"), updatePurchaseOrder)
router.post("/purchase-orders/:id/receive", checkPermission("inventory.purchase_orders.manage"), receivePurchaseOrder)

// Sales Orders & Quotation Conversion
router.get("/sales-orders", checkPermission("inventory.view"), listSalesOrders)
router.post("/sales-orders", checkPermission("inventory.sales_orders.manage"), createSalesOrder)
router.post(
  "/sales-orders/from-quotation/:quotationId",
  checkPermission("inventory.sales_orders.manage"),
  convertQuotationToSalesOrder,
)
router.get("/sales-orders/:id", checkPermission("inventory.view"), getSalesOrderById)
router.patch("/sales-orders/:id", checkPermission("inventory.sales_orders.manage"), updateSalesOrder)

// GST Tax Invoices, Payments, PDF & Dispatch
router.get("/invoices", checkPermission("inventory.view"), listInvoices)
router.post("/invoices", checkPermission("inventory.invoices.manage"), createInvoice)
router.post(
  "/invoices/from-sales-order/:salesOrderId",
  checkPermission("inventory.invoices.manage"),
  createInvoiceFromSalesOrder,
)
router.get("/invoices/:id", checkPermission("inventory.view"), getInvoiceById)
router.get("/invoices/:id/pdf", checkPermission("inventory.view"), downloadInvoicePdf)
router.post("/invoices/:id/payments", checkPermission("inventory.invoices.manage"), recordInvoicePayment)
router.post("/invoices/:id/void", checkPermission("inventory.invoices.manage"), voidInvoice)
router.post("/invoices/:id/send", checkPermission("inventory.invoices.manage"), sendInvoice)

module.exports = router
