const inventoryCatalogService = require("../services/inventoryCatalogService")
const purchaseOrderService = require("../services/purchaseOrderService")
const salesOrderService = require("../services/salesOrderService")
const invoiceService = require("../services/invoiceService")
const { getEffectiveTenant } = require("../middleware/tenantContext")

function resolveRequestScope(req, { allowEmptySuperAdmin = false } = {}) {
  const { tenantId: effectiveTenantId, isSuperAdmin } = getEffectiveTenant(req)

  if (!req.user || (!effectiveTenantId && !isSuperAdmin)) {
    return { errorStatus: 401, errorMessage: "Authentication required to access inventory." }
  }

  const requestedTenantId =
    (typeof req.query?.tenantId === "string" && req.query.tenantId.trim()) ||
    (typeof req.body?.tenantId === "string" && req.body.tenantId.trim()) ||
    null

  if (!isSuperAdmin && requestedTenantId && requestedTenantId !== effectiveTenantId) {
    return { errorStatus: 403, errorMessage: "Access denied. Cross-tenant access is prohibited." }
  }

  if (isSuperAdmin && !effectiveTenantId) {
    if (allowEmptySuperAdmin) {
      return { emptySuperAdmin: true, tenantId: null, workspaceId: null, isSuperAdmin: true }
    }
    return { errorStatus: 400, errorMessage: "Tenant context is required." }
  }

  return {
    tenantId: effectiveTenantId,
    workspaceId: req.tenantContext?.workspaceId || null,
    isSuperAdmin,
  }
}

function handleControllerError(res, error, fallbackMessage) {
  const statusCode = error?.statusCode || error?.status || 500
  if (statusCode >= 500) {
    console.error(`${fallbackMessage}:`, error)
  }
  return res.status(statusCode).json({
    success: false,
    error: statusCode >= 500 ? fallbackMessage : error.message,
    ...(error?.code ? { code: error.code } : {}),
    ...(error?.soNumber ? { soNumber: error.soNumber } : {}),
    ...(error?.invoiceNumber ? { invoiceNumber: error.invoiceNumber } : {}),
    ...(error?.invoiceId ? { invoiceId: error.invoiceId } : {}),
  })
}

async function executeScoped(
  req,
  res,
  fallbackMessage,
  handler,
  { allowEmptySuperAdmin = false, buildEmptyResponse = null, successStatus = 200 } = {},
) {
  try {
    const scope = resolveRequestScope(req, { allowEmptySuperAdmin })
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }
    if (scope.emptySuperAdmin && typeof buildEmptyResponse === "function") {
      return res.status(200).json(buildEmptyResponse(req))
    }

    const body = await handler(scope)
    return res.status(successStatus).json(body)
  } catch (error) {
    return handleControllerError(res, error, fallbackMessage)
  }
}

function buildEmptyListPayload(req, collectionKey) {
  const page = Math.max(1, parseInt(req.query?.page, 10) || 1)
  const limit = Math.max(1, Math.min(100, parseInt(req.query?.limit, 10) || 20))
  const pagination = { page, limit, total: 0, totalPages: 1 }
  return {
    success: true,
    data: { items: [], [collectionKey]: [], pagination },
    items: [],
    [collectionKey]: [],
    pagination,
  }
}

const getInventoryStats = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error fetching inventory stats",
    async (scope) => {
      const stats = await inventoryCatalogService.getInventoryStats({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
      })
      return { success: true, data: stats }
    },
    {
      allowEmptySuperAdmin: true,
      buildEmptyResponse: () => ({
        success: true,
        data: {
          totalProducts: 0,
          lowStockCount: 0,
          outOfStockCount: 0,
          totalStockValue: 0,
          activeVendors: 0,
          openPurchaseOrders: 0,
          openSalesOrders: 0,
          unpaidInvoicesCount: 0,
          unpaidInvoicesAmount: 0,
        },
      }),
    },
  )

const listProducts = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error listing inventory products",
    async (scope) => {
      const result = await inventoryCatalogService.listProducts({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        query: req.query || {},
      })
      return {
        success: true,
        data: result,
        items: result.items,
        products: result.products,
        pagination: result.pagination,
      }
    },
    {
      allowEmptySuperAdmin: true,
      buildEmptyResponse: (r) => buildEmptyListPayload(r, "products"),
    },
  )

const createProduct = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error creating inventory product",
    async (scope) => {
      const product = await inventoryCatalogService.createProduct({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: product,
        message: "Product created successfully",
      }
    },
    { successStatus: 201 },
  )

const updateProduct = (req, res) =>
  executeScoped(req, res, "Internal server error updating inventory product", async (scope) => {
    const product = await inventoryCatalogService.updateProduct({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      productId: req.params.id,
      updates: req.body || {},
      req,
    })
    return {
      success: true,
      data: product,
      message: "Product updated successfully",
    }
  })

const adjustProductStock = (req, res) =>
  executeScoped(req, res, "Internal server error adjusting product stock", async (scope) => {
    const result = await inventoryCatalogService.manualAdjustStock({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      productId: req.params.id,
      payload: req.body || {},
      req,
    })
    return {
      success: true,
      data: result,
      message: "Stock adjusted successfully",
    }
  })

const getProductLedger = (req, res) =>
  executeScoped(req, res, "Internal server error fetching stock ledger", async (scope) => {
    const result = await inventoryCatalogService.getProductStockLedger({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      productId: req.params.id,
      query: req.query || {},
    })
    return {
      success: true,
      data: result,
      items: result.items,
      ledger: result.ledger,
      pagination: result.pagination,
    }
  })

const listVendors = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error listing vendors",
    async (scope) => {
      const result = await inventoryCatalogService.listVendors({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        query: req.query || {},
      })
      return {
        success: true,
        data: result,
        items: result.items,
        vendors: result.vendors,
        pagination: result.pagination,
      }
    },
    {
      allowEmptySuperAdmin: true,
      buildEmptyResponse: (r) => buildEmptyListPayload(r, "vendors"),
    },
  )

const createVendor = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error creating vendor",
    async (scope) => {
      const vendor = await inventoryCatalogService.createVendor({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: vendor,
        message: `Vendor ${vendor.vendorCode} created successfully`,
      }
    },
    { successStatus: 201 },
  )

const updateVendor = (req, res) =>
  executeScoped(req, res, "Internal server error updating vendor", async (scope) => {
    const vendor = await inventoryCatalogService.updateVendor({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      vendorId: req.params.id,
      updates: req.body || {},
      req,
    })
    return {
      success: true,
      data: vendor,
      message: "Vendor updated successfully",
    }
  })

const deleteVendor = (req, res) =>
  executeScoped(req, res, "Internal server error deleting vendor", async (scope) => {
    const result = await inventoryCatalogService.deleteVendor({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      vendorId: req.params.id,
      req,
    })
    return {
      success: true,
      data: result,
      message: `Vendor ${result.vendorCode} deleted successfully`,
    }
  })

const listPurchaseOrders = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error listing purchase orders",
    async (scope) => {
      const result = await purchaseOrderService.listPurchaseOrders({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        query: req.query || {},
      })
      return {
        success: true,
        data: result,
        items: result.items,
        purchaseOrders: result.purchaseOrders,
        pagination: result.pagination,
      }
    },
    {
      allowEmptySuperAdmin: true,
      buildEmptyResponse: (r) => buildEmptyListPayload(r, "purchaseOrders"),
    },
  )

const createPurchaseOrder = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error creating purchase order",
    async (scope) => {
      const po = await purchaseOrderService.createPurchaseOrder({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: po,
        message: `Purchase order ${po.poNumber} created successfully`,
      }
    },
    { successStatus: 201 },
  )

const getPurchaseOrderById = (req, res) =>
  executeScoped(req, res, "Internal server error fetching purchase order", async (scope) => {
    const po = await purchaseOrderService.getPurchaseOrderById({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      poId: req.params.id,
    })
    return {
      success: true,
      data: po,
    }
  })

const updatePurchaseOrder = (req, res) =>
  executeScoped(req, res, "Internal server error updating purchase order", async (scope) => {
    const po = await purchaseOrderService.updatePurchaseOrder({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      poId: req.params.id,
      updates: req.body || {},
      req,
    })
    return {
      success: true,
      data: po,
      message: "Purchase order updated successfully",
    }
  })

const receivePurchaseOrder = (req, res) =>
  executeScoped(req, res, "Internal server error receiving purchase order items", async (scope) => {
    const result = await purchaseOrderService.receivePurchaseOrderItems({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      poId: req.params.id,
      payload: req.body || {},
      req,
    })
    return {
      success: true,
      data: result,
      message: `Stock received against ${result.purchaseOrder.poNumber}`,
    }
  })

const listSalesOrders = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error listing sales orders",
    async (scope) => {
      const result = await salesOrderService.listSalesOrders({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        query: req.query || {},
      })
      return {
        success: true,
        data: result,
        items: result.items,
        salesOrders: result.salesOrders,
        pagination: result.pagination,
      }
    },
    {
      allowEmptySuperAdmin: true,
      buildEmptyResponse: (r) => buildEmptyListPayload(r, "salesOrders"),
    },
  )

const createSalesOrder = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error creating sales order",
    async (scope) => {
      const so = await salesOrderService.createSalesOrder({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: so,
        message: `Sales order ${so.soNumber} created successfully`,
      }
    },
    { successStatus: 201 },
  )

const convertQuotationToSalesOrder = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error converting quotation to sales order",
    async (scope) => {
      const so = await salesOrderService.convertQuotationToSalesOrder({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        quotationId: req.params.quotationId,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: so,
        message: `Sales order ${so.soNumber} converted from quotation`,
      }
    },
    { successStatus: 201 },
  )

const getSalesOrderById = (req, res) =>
  executeScoped(req, res, "Internal server error fetching sales order", async (scope) => {
    const so = await salesOrderService.getSalesOrderById({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      soId: req.params.id,
    })
    return {
      success: true,
      data: so,
    }
  })

const updateSalesOrder = (req, res) =>
  executeScoped(req, res, "Internal server error updating sales order", async (scope) => {
    const so = await salesOrderService.updateSalesOrder({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      soId: req.params.id,
      updates: req.body || {},
      req,
    })
    return {
      success: true,
      data: so,
      message: "Sales order updated successfully",
    }
  })

const listInvoices = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error listing invoices",
    async (scope) => {
      const result = await invoiceService.listInvoices({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        query: req.query || {},
      })
      return {
        success: true,
        data: result,
        items: result.items,
        invoices: result.invoices,
        pagination: result.pagination,
      }
    },
    {
      allowEmptySuperAdmin: true,
      buildEmptyResponse: (r) => buildEmptyListPayload(r, "invoices"),
    },
  )

const createInvoice = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error creating invoice",
    async (scope) => {
      const invoice = await invoiceService.createStandaloneInvoice({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: invoice,
        message: `Invoice ${invoice.invoiceNumber} created successfully`,
      }
    },
    { successStatus: 201 },
  )

const createInvoiceFromSalesOrder = (req, res) =>
  executeScoped(
    req,
    res,
    "Internal server error generating invoice from sales order",
    async (scope) => {
      const invoice = await invoiceService.createInvoiceFromSalesOrder({
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        user: req.user,
        salesOrderId: req.params.salesOrderId,
        payload: req.body || {},
        req,
      })
      return {
        success: true,
        data: invoice,
        message: `Invoice ${invoice.invoiceNumber} generated from sales order`,
      }
    },
    { successStatus: 201 },
  )

const getInvoiceById = (req, res) =>
  executeScoped(req, res, "Internal server error fetching invoice", async (scope) => {
    const invoice = await invoiceService.getInvoiceById({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      invoiceId: req.params.id,
    })
    return {
      success: true,
      data: invoice,
    }
  })

const downloadInvoicePdf = async (req, res) => {
  try {
    const scope = resolveRequestScope(req)
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, error: scope.errorMessage })
    }

    const { buffer, filename } = await invoiceService.generateInvoicePdfBuffer({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      invoiceId: req.params.id,
    })

    const safeFilename = String(filename || "Invoice.pdf").replace(/["\r\n]/g, "")
    res.setHeader("Content-Type", "application/pdf")
    res.setHeader("Content-Disposition", `inline; filename="${safeFilename}"`)
    res.setHeader("Content-Length", buffer.length)
    return res.status(200).send(buffer)
  } catch (error) {
    return handleControllerError(res, error, "Internal server error generating invoice PDF")
  }
}

const recordInvoicePayment = (req, res) =>
  executeScoped(req, res, "Internal server error recording invoice payment", async (scope) => {
    const invoice = await invoiceService.recordInvoicePayment({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      invoiceId: req.params.id,
      payload: req.body || {},
      req,
    })
    return {
      success: true,
      data: invoice,
      message: `Payment recorded on invoice ${invoice.invoiceNumber}`,
    }
  })

const voidInvoice = (req, res) =>
  executeScoped(req, res, "Internal server error voiding invoice", async (scope) => {
    const invoice = await invoiceService.voidInvoice({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      invoiceId: req.params.id,
      reason: req.body?.reason || req.body?.voidReason || "",
      req,
    })
    return {
      success: true,
      data: invoice,
      message: `Invoice ${invoice.invoiceNumber} voided successfully`,
    }
  })

const sendInvoice = (req, res) =>
  executeScoped(req, res, "Internal server error sending invoice", async (scope) => {
    const result = await invoiceService.sendInvoiceToCustomer({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      user: req.user,
      invoiceId: req.params.id,
      channel: req.body?.channel || "email",
      payload: req.body || {},
      req,
    })
    return {
      success: true,
      data: result,
    }
  })

module.exports = {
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
}
