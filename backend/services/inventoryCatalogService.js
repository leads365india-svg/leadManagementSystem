const mongoose = require("mongoose")
const BusinessProduct = require("../models/BusinessProduct")
const Vendor = require("../models/Vendor")
const StockLedger = require("../models/StockLedger")
const PurchaseOrder = require("../models/PurchaseOrder")
const SalesOrder = require("../models/SalesOrder")
const Invoice = require("../models/Invoice")
const { getNextInventoryNumber } = require("../models/InventoryCounter")
const { adjustProductStock, createInventoryError } = require("./inventoryStockHelper")
const audit = require("./auditService")

const MANUAL_MOVEMENT_TYPES = [
  "manual_adjustment",
  "damage_writeoff",
  "return_inward",
  "opening_stock",
]

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function toObjectId(value, fieldLabel = "ID") {
  if (value === null || value === undefined || value === "") return null
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw createInventoryError(`Invalid ${fieldLabel} format`, 400, "INVALID_OBJECT_ID")
  }
  return new mongoose.Types.ObjectId(value)
}

function extractActorObjectId(user) {
  const raw = user?._id || user?.id || null
  if (!raw || !mongoose.Types.ObjectId.isValid(raw)) return null
  return new mongoose.Types.ObjectId(raw)
}

function roundMoney(num) {
  return Math.round((Number(num) || 0) * 100) / 100
}

function parsePagination(query = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1)
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20))
  const skip = (page - 1) * limit
  return { page, limit, skip }
}

function formatProduct(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    preferredVendorId:
      plain.preferredVendorId &&
      typeof plain.preferredVendorId === "object" &&
      plain.preferredVendorId._id
        ? {
            _id: plain.preferredVendorId._id.toString(),
            id: plain.preferredVendorId._id.toString(),
            name: plain.preferredVendorId.name || "",
            vendorCode: plain.preferredVendorId.vendorCode || "",
          }
        : plain.preferredVendorId
          ? plain.preferredVendorId.toString()
          : null,
  }
}

function formatVendor(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
  }
}

function formatLedgerEntry(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    productId: plain.productId ? plain.productId.toString() : null,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    referenceId: plain.referenceId ? plain.referenceId.toString() : null,
    performedBy:
      plain.performedBy && typeof plain.performedBy === "object" && plain.performedBy._id
        ? {
            _id: plain.performedBy._id.toString(),
            id: plain.performedBy._id.toString(),
            name: plain.performedBy.name || "",
            email: plain.performedBy.email || "",
          }
        : plain.performedBy
          ? plain.performedBy.toString()
          : null,
  }
}

async function resolveValidTenantVendor(vendorId, tenantId) {
  const vendorObjId = toObjectId(vendorId, "vendorId")
  if (!vendorObjId) return null

  const vendor = await Vendor.findOne({
    _id: vendorObjId,
    tenantId,
    isDeleted: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .lean()

  if (!vendor) {
    throw createInventoryError("Vendor not found in this tenant", 404, "VENDOR_NOT_FOUND")
  }
  return vendor
}

function buildProductPrice(payloadPrice, existingPrice = {}) {
  if (typeof payloadPrice === "number" && Number.isFinite(payloadPrice)) {
    if (payloadPrice < 0) {
      throw createInventoryError("Product selling price cannot be negative", 400)
    }
    return {
      amount: roundMoney(payloadPrice),
      currency: existingPrice?.currency || "INR",
      billingCycle: existingPrice?.billingCycle || "one-time",
    }
  }

  if (payloadPrice && typeof payloadPrice === "object") {
    const rawAmount =
      payloadPrice.amount !== undefined
        ? Number(payloadPrice.amount)
        : Number(existingPrice?.amount || 0)
    if (!Number.isFinite(rawAmount) || rawAmount < 0) {
      throw createInventoryError("Product selling price cannot be negative", 400)
    }
    return {
      amount: roundMoney(rawAmount),
      currency:
        typeof payloadPrice.currency === "string" && payloadPrice.currency.trim()
          ? payloadPrice.currency.trim().toUpperCase().slice(0, 5)
          : existingPrice?.currency || "INR",
      billingCycle:
        typeof payloadPrice.billingCycle === "string"
          ? payloadPrice.billingCycle
          : existingPrice?.billingCycle || "one-time",
    }
  }

  return {
    amount: Number(existingPrice?.amount || 0),
    currency: existingPrice?.currency || "INR",
    billingCycle: existingPrice?.billingCycle || "one-time",
  }
}

async function getInventoryStats({ tenantId, workspaceId = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  if (!cleanTenantId) {
    throw createInventoryError("Tenant context required", 401)
  }

  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  const baseProductMatch = {
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    isArchived: { $ne: true },
  }
  const baseVendorFilter = {
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    isActive: true,
  }
  const basePoFilter = {
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    status: { $in: ["draft", "ordered", "partially_received"] },
  }
  const baseSoFilter = {
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    status: { $in: ["draft", "confirmed", "processing", "shipped"] },
  }
  const baseInvoiceFilter = {
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    status: { $in: ["issued", "partially_paid", "overdue"] },
  }

  if (workspaceObjId) {
    baseProductMatch.workspaceId = workspaceObjId
    baseVendorFilter.workspaceId = workspaceObjId
    basePoFilter.workspaceId = workspaceObjId
    baseSoFilter.workspaceId = workspaceObjId
    baseInvoiceFilter.workspaceId = workspaceObjId
  }

  const [aggRows, activeVendors, openPurchaseOrders, openSalesOrders, invoiceAggRows] = await Promise.all([
    BusinessProduct.aggregate([
      { $match: baseProductMatch },
      {
        $project: {
          trackInventory: { $ifNull: ["$trackInventory", true] },
          stockQty: { $ifNull: ["$stockQty", 0] },
          reorderLevel: { $ifNull: ["$reorderLevel", 5] },
          purchasePrice: { $ifNull: ["$purchasePrice", 0] },
        },
      },
      {
        $group: {
          _id: null,
          totalProducts: { $sum: 1 },
          lowStockCount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$trackInventory", true] },
                    { $gt: ["$stockQty", 0] },
                    { $lte: ["$stockQty", "$reorderLevel"] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          outOfStockCount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$trackInventory", true] },
                    { $lte: ["$stockQty", 0] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          totalStockValue: {
            $sum: { $multiply: ["$stockQty", "$purchasePrice"] },
          },
        },
      },
    ]),
    Vendor.countDocuments(baseVendorFilter),
    PurchaseOrder.countDocuments(basePoFilter),
    SalesOrder.countDocuments(baseSoFilter),
    Invoice.aggregate([
      { $match: baseInvoiceFilter },
      {
        $group: {
          _id: null,
          unpaidInvoicesCount: { $sum: 1 },
          unpaidInvoicesAmount: { $sum: { $ifNull: ["$balanceDue", 0] } },
        },
      },
    ]),
  ])

  const metrics = aggRows[0] || {}
  const invMetrics = invoiceAggRows[0] || {}
  return {
    totalProducts: Number(metrics.totalProducts || 0),
    lowStockCount: Number(metrics.lowStockCount || 0),
    outOfStockCount: Number(metrics.outOfStockCount || 0),
    totalStockValue: roundMoney(metrics.totalStockValue || 0),
    activeVendors: Number(activeVendors || 0),
    openPurchaseOrders: Number(openPurchaseOrders || 0),
    openSalesOrders: Number(openSalesOrders || 0),
    unpaidInvoicesCount: Number(invMetrics.unpaidInvoicesCount || 0),
    unpaidInvoicesAmount: roundMoney(invMetrics.unpaidInvoicesAmount || 0),
  }
}

async function listProducts({ tenantId, workspaceId = null, query = {} }) {
  const cleanTenantId = String(tenantId || "").trim()
  const { page, limit, skip } = parsePagination(query)
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const andConditions = [
    { tenantId: cleanTenantId },
    { isDeleted: { $ne: true } },
    { isArchived: { $ne: true } },
  ]
  if (workspaceObjId) {
    andConditions.push({ workspaceId: workspaceObjId })
  }

  if (typeof query.category === "string" && query.category.trim() && query.category.trim().toLowerCase() !== "all") {
    andConditions.push({
      category: new RegExp(`^${escapeRegex(query.category.trim())}$`, "i"),
    })
  }

  if (typeof query.type === "string" && ["PRODUCT", "SERVICE"].includes(query.type.trim().toUpperCase())) {
    andConditions.push({ type: query.type.trim().toUpperCase() })
  }

  if (query.trackInventory === "true" || query.trackInventory === true) {
    andConditions.push({ trackInventory: true })
  } else if (query.trackInventory === "false" || query.trackInventory === false) {
    andConditions.push({ trackInventory: false })
  }

  if (query.lowStockOnly === "true" || query.lowStockOnly === true) {
    andConditions.push({ trackInventory: true })
    andConditions.push({ stockQty: { $gt: 0 } })
    andConditions.push({ $expr: { $lte: ["$stockQty", "$reorderLevel"] } })
  }

  if (query.outOfStockOnly === "true" || query.outOfStockOnly === true) {
    andConditions.push({ trackInventory: { $ne: false } })
    andConditions.push({ stockQty: { $lte: 0 } })
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i")
    andConditions.push({
      $or: [
        { name: rx },
        { sku: rx },
        { hsnCode: rx },
        { category: rx },
      ],
    })
  }

  const filter = { $and: andConditions }

  const [rows, total] = await Promise.all([
    BusinessProduct.find(filter)
      .populate("preferredVendorId", "name vendorCode")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    BusinessProduct.countDocuments(filter),
  ])

  const items = rows.map(formatProduct)
  const totalPages = Math.ceil(total / limit) || 1
  return {
    items,
    products: items,
    pagination: { page, limit, total, totalPages },
  }
}

async function createProduct({ tenantId, workspaceId = null, user = null, payload = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  if (!cleanTenantId) {
    throw createInventoryError("Tenant context is required", 401)
  }

  const name = typeof payload.name === "string" ? payload.name.trim() : ""
  if (name.length < 2 || name.length > 150) {
    throw createInventoryError("Product name is required (2–150 characters)", 400)
  }

  const productType =
    typeof payload.type === "string" && payload.type.trim()
      ? payload.type.trim().toUpperCase()
      : "PRODUCT"
  if (!["PRODUCT", "SERVICE"].includes(productType)) {
    throw createInventoryError("Type must be PRODUCT or SERVICE", 400)
  }

  const gstRate = payload.gstRate !== undefined ? Number(payload.gstRate) : 18
  if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
    throw createInventoryError("GST rate must be between 0 and 100", 400)
  }

  const purchasePrice = payload.purchasePrice !== undefined ? Number(payload.purchasePrice) : 0
  if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
    throw createInventoryError("Purchase price cannot be negative", 400)
  }

  const reorderLevel = payload.reorderLevel !== undefined ? Number(payload.reorderLevel) : 5
  if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
    throw createInventoryError("Reorder level cannot be negative", 400)
  }

  const openingStock = payload.openingStock !== undefined ? Number(payload.openingStock) : 0
  if (!Number.isFinite(openingStock) || openingStock < 0) {
    throw createInventoryError("Opening stock cannot be negative", 400)
  }

  const trackInventory =
    payload.trackInventory !== undefined ? Boolean(payload.trackInventory) : true

  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  let preferredVendorObjId = null
  if (payload.preferredVendorId) {
    const v = await resolveValidTenantVendor(payload.preferredVendorId, cleanTenantId)
    preferredVendorObjId = v._id
  }

  const sellingInput =
    payload.price !== undefined
      ? payload.price
      : payload.sellingPrice !== undefined
        ? Number(payload.sellingPrice)
        : undefined
  const normalizedPrice = buildProductPrice(sellingInput)

  let createdProduct
  try {
    createdProduct = await BusinessProduct.create({
      tenantId: cleanTenantId,
      workspaceId: workspaceObjId,
      name,
      type: productType,
      category: typeof payload.category === "string" ? payload.category.trim() : "",
      description: typeof payload.description === "string" ? payload.description.trim() : "",
      price: normalizedPrice,
      notes: typeof payload.notes === "string" ? payload.notes.trim() : "",
      status: payload.status === "inactive" ? "inactive" : "active",
      isArchived: false,
      isDeleted: false,
      sku: typeof payload.sku === "string" ? payload.sku.trim().toUpperCase() : "",
      hsnCode: typeof payload.hsnCode === "string" ? payload.hsnCode.trim() : "",
      gstRate,
      unit: typeof payload.unit === "string" && payload.unit.trim() ? payload.unit.trim() : "pcs",
      purchasePrice: roundMoney(purchasePrice),
      trackInventory,
      stockQty: 0,
      reservedQty: 0,
      reorderLevel,
      preferredVendorId: preferredVendorObjId,
    })
  } catch (err) {
    if (err?.code === 11000) {
      throw createInventoryError("A product with this SKU already exists in your account", 409, "DUPLICATE_SKU")
    }
    throw err
  }

  const actorId = extractActorObjectId(user)
  if (openingStock > 0 && trackInventory) {
    const adj = await adjustProductStock({
      tenantId: cleanTenantId,
      workspaceId: workspaceObjId,
      productId: createdProduct._id,
      quantityDelta: openingStock,
      movementType: "opening_stock",
      unitCost: roundMoney(purchasePrice),
      referenceType: "manual",
      notes:
        typeof payload.openingNotes === "string" && payload.openingNotes.trim()
          ? payload.openingNotes.trim()
          : "Opening stock on product creation",
      performedBy: actorId,
    })
    createdProduct = adj.product
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_PRODUCT_CREATE,
      entity: "BusinessProduct",
      entityId: createdProduct._id,
      summary: `Created inventory product ${createdProduct.name}${createdProduct.sku ? ` (${createdProduct.sku})` : ""}`,
      details: {
        sku: createdProduct.sku,
        openingStock,
        purchasePrice: createdProduct.purchasePrice,
        gstRate: createdProduct.gstRate,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal product create audit log error:", auditErr.message)
  }

  const populated = await BusinessProduct.findOne({ _id: createdProduct._id, tenantId: cleanTenantId })
    .populate("preferredVendorId", "name vendorCode")
    .lean()
  return formatProduct(populated || createdProduct)
}

async function updateProduct({ tenantId, workspaceId = null, user = null, productId, updates = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const productObjId = toObjectId(productId, "productId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = {
    _id: productObjId,
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    isArchived: { $ne: true },
  }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const product = await BusinessProduct.findOne(findFilter)
  if (!product) {
    throw createInventoryError("Product not found in this tenant", 404, "PRODUCT_NOT_FOUND")
  }

  if (Object.prototype.hasOwnProperty.call(updates, "name")) {
    const name = typeof updates.name === "string" ? updates.name.trim() : ""
    if (name.length < 2 || name.length > 150) {
      throw createInventoryError("Product name must be between 2 and 150 characters", 400)
    }
    product.name = name
  }
  if (Object.prototype.hasOwnProperty.call(updates, "category")) {
    product.category = typeof updates.category === "string" ? updates.category.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "description")) {
    product.description = typeof updates.description === "string" ? updates.description.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "notes")) {
    product.notes = typeof updates.notes === "string" ? updates.notes.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "status")) {
    if (!["active", "inactive"].includes(updates.status)) {
      throw createInventoryError("Status must be active or inactive", 400)
    }
    product.status = updates.status
  }
  if (Object.prototype.hasOwnProperty.call(updates, "price") || Object.prototype.hasOwnProperty.call(updates, "sellingPrice")) {
    const sellingInput = updates.price !== undefined ? updates.price : Number(updates.sellingPrice)
    product.price = buildProductPrice(sellingInput, product.price)
  }
  if (Object.prototype.hasOwnProperty.call(updates, "sku")) {
    product.sku = typeof updates.sku === "string" ? updates.sku.trim().toUpperCase() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "hsnCode")) {
    product.hsnCode = typeof updates.hsnCode === "string" ? updates.hsnCode.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "gstRate")) {
    const gstRate = Number(updates.gstRate)
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
      throw createInventoryError("GST rate must be between 0 and 100", 400)
    }
    product.gstRate = gstRate
  }
  if (Object.prototype.hasOwnProperty.call(updates, "unit")) {
    const unit = typeof updates.unit === "string" ? updates.unit.trim() : ""
    if (!unit) throw createInventoryError("Unit cannot be empty", 400)
    product.unit = unit
  }
  if (Object.prototype.hasOwnProperty.call(updates, "purchasePrice")) {
    const purchasePrice = Number(updates.purchasePrice)
    if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
      throw createInventoryError("Purchase price cannot be negative", 400)
    }
    product.purchasePrice = roundMoney(purchasePrice)
  }
  if (Object.prototype.hasOwnProperty.call(updates, "trackInventory")) {
    product.trackInventory = Boolean(updates.trackInventory)
  }
  if (Object.prototype.hasOwnProperty.call(updates, "reorderLevel")) {
    const reorderLevel = Number(updates.reorderLevel)
    if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
      throw createInventoryError("Reorder level cannot be negative", 400)
    }
    product.reorderLevel = reorderLevel
  }
  if (Object.prototype.hasOwnProperty.call(updates, "preferredVendorId")) {
    if (!updates.preferredVendorId) {
      product.preferredVendorId = null
    } else {
      const v = await resolveValidTenantVendor(updates.preferredVendorId, cleanTenantId)
      product.preferredVendorId = v._id
    }
  }
  // Never overwrite stockQty or reservedQty directly through metadata update

  try {
    await product.save()
  } catch (err) {
    if (err?.code === 11000) {
      throw createInventoryError("A product with this SKU already exists in your account", 409, "DUPLICATE_SKU")
    }
    throw err
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_PRODUCT_UPDATE,
      entity: "BusinessProduct",
      entityId: product._id,
      summary: `Updated inventory product ${product.name}`,
      details: { sku: product.sku, purchasePrice: product.purchasePrice, gstRate: product.gstRate },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal product update audit log error:", auditErr.message)
  }

  const populated = await BusinessProduct.findOne({ _id: product._id, tenantId: cleanTenantId })
    .populate("preferredVendorId", "name vendorCode")
    .lean()
  return formatProduct(populated || product)
}

async function manualAdjustStock({ tenantId, workspaceId = null, user = null, productId, payload = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const productObjId = toObjectId(productId, "productId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const movementType =
    typeof payload.movementType === "string" && payload.movementType.trim()
      ? payload.movementType.trim()
      : "manual_adjustment"
  if (!MANUAL_MOVEMENT_TYPES.includes(movementType)) {
    throw createInventoryError(
      `Invalid manual movementType '${movementType}'. Allowed: ${MANUAL_MOVEMENT_TYPES.join(", ")}`,
      400,
    )
  }

  const existingFilter = {
    _id: productObjId,
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
    isArchived: { $ne: true },
  }
  if (workspaceObjId) existingFilter.workspaceId = workspaceObjId

  const existing = await BusinessProduct.findOne(existingFilter)
    .select("_id purchasePrice workspaceId")
    .lean()
  if (!existing) {
    throw createInventoryError("Product not found in this tenant", 404, "PRODUCT_NOT_FOUND")
  }

  const unitCost =
    payload.unitCost !== undefined && payload.unitCost !== null
      ? Number(payload.unitCost)
      : Number(existing.purchasePrice || 0)

  const result = await adjustProductStock({
    tenantId: cleanTenantId,
    workspaceId: workspaceObjId ?? existing.workspaceId ?? null,
    productId: productObjId,
    quantityDelta: payload.quantityDelta,
    movementType,
    unitCost,
    referenceType: "manual",
    referenceNumber: typeof payload.referenceNumber === "string" ? payload.referenceNumber.trim() : "",
    notes: typeof payload.notes === "string" ? payload.notes.trim() : "",
    performedBy: extractActorObjectId(user),
    allowNegative: Boolean(payload.allowNegative),
  })

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_STOCK_ADJUST,
      entity: "BusinessProduct",
      entityId: productObjId,
      summary: `Adjusted stock (${movementType}) by ${result.ledgerEntry.quantityDelta}`,
      details: {
        movementType,
        quantityDelta: result.ledgerEntry.quantityDelta,
        balanceBefore: result.ledgerEntry.balanceBefore,
        balanceAfter: result.ledgerEntry.balanceAfter,
        notes: result.ledgerEntry.notes,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal stock adjustment audit log error:", auditErr.message)
  }

  const populatedProd = await BusinessProduct.findOne({ _id: productObjId, tenantId: cleanTenantId })
    .populate("preferredVendorId", "name vendorCode")
    .lean()

  return {
    product: formatProduct(populatedProd || result.product),
    ledgerEntry: formatLedgerEntry(result.ledgerEntry),
  }
}

async function getProductStockLedger({ tenantId, workspaceId = null, productId, query = {} }) {
  const cleanTenantId = String(tenantId || "").trim()
  const productObjId = toObjectId(productId, "productId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  const { page, limit, skip } = parsePagination(query)

  const productFilter = {
    _id: productObjId,
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
  }
  if (workspaceObjId) productFilter.workspaceId = workspaceObjId

  const prod = await BusinessProduct.findOne(productFilter).select("_id").lean()
  if (!prod) {
    throw createInventoryError("Product not found in this tenant", 404, "PRODUCT_NOT_FOUND")
  }

  const ledgerFilter = {
    tenantId: cleanTenantId,
    productId: productObjId,
  }

  const [rows, total] = await Promise.all([
    StockLedger.find(ledgerFilter)
      .populate("performedBy", "name email")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    StockLedger.countDocuments(ledgerFilter),
  ])

  const items = rows.map(formatLedgerEntry)
  const totalPages = Math.ceil(total / limit) || 1
  return {
    items,
    ledger: items,
    pagination: { page, limit, total, totalPages },
  }
}

async function listVendors({ tenantId, workspaceId = null, query = {} }) {
  const cleanTenantId = String(tenantId || "").trim()
  const { page, limit, skip } = parsePagination(query)
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const andConditions = [
    { tenantId: cleanTenantId },
    { isDeleted: { $ne: true } },
  ]
  if (workspaceObjId) {
    andConditions.push({ workspaceId: workspaceObjId })
  }

  if (query.isActive === "true" || query.isActive === true) {
    andConditions.push({ isActive: true })
  } else if (query.isActive === "false" || query.isActive === false) {
    andConditions.push({ isActive: false })
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i")
    andConditions.push({
      $or: [
        { name: rx },
        { vendorCode: rx },
        { contactPerson: rx },
        { phone: rx },
        { email: rx },
        { gstin: rx },
      ],
    })
  }

  const filter = { $and: andConditions }

  const [rows, total] = await Promise.all([
    Vendor.find(filter)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Vendor.countDocuments(filter),
  ])

  const items = rows.map(formatVendor)
  const totalPages = Math.ceil(total / limit) || 1
  return {
    items,
    vendors: items,
    pagination: { page, limit, total, totalPages },
  }
}

async function createVendor({ tenantId, workspaceId = null, user = null, payload = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const name = typeof payload.name === "string" ? payload.name.trim() : ""
  if (!name) {
    throw createInventoryError("Vendor name is required", 400)
  }
  if (name.length > 160) {
    throw createInventoryError("Vendor name cannot exceed 160 characters", 400)
  }

  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  const vendorCode = await getNextInventoryNumber(cleanTenantId, "VND")
  const rawAddress = payload.address && typeof payload.address === "object" ? payload.address : {}

  let vendor
  try {
    vendor = await Vendor.create({
      tenantId: cleanTenantId,
      workspaceId: workspaceObjId,
      vendorCode,
      name,
      contactPerson: typeof payload.contactPerson === "string" ? payload.contactPerson.trim() : "",
      phone: typeof payload.phone === "string" ? payload.phone.trim() : "",
      email: typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "",
      gstin: typeof payload.gstin === "string" ? payload.gstin.trim().toUpperCase() : "",
      pan: typeof payload.pan === "string" ? payload.pan.trim().toUpperCase() : "",
      address: {
        line1: typeof rawAddress.line1 === "string" ? rawAddress.line1.trim() : "",
        city: typeof rawAddress.city === "string" ? rawAddress.city.trim() : "",
        state: typeof rawAddress.state === "string" ? rawAddress.state.trim() : "",
        pincode: typeof rawAddress.pincode === "string" ? rawAddress.pincode.trim() : "",
        country:
          typeof rawAddress.country === "string" && rawAddress.country.trim()
            ? rawAddress.country.trim()
            : "India",
      },
      paymentTerms:
        typeof payload.paymentTerms === "string" && payload.paymentTerms.trim()
          ? payload.paymentTerms.trim()
          : "Net 30",
      notes: typeof payload.notes === "string" ? payload.notes.trim() : "",
      isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    })
  } catch (err) {
    if (err?.code === 11000) {
      throw createInventoryError("A vendor with this GSTIN already exists in your account", 409, "DUPLICATE_GSTIN")
    }
    throw err
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_VENDOR_CREATE,
      entity: "Vendor",
      entityId: vendor._id,
      summary: `Created vendor ${vendor.vendorCode}: ${vendor.name}`,
      details: { vendorCode: vendor.vendorCode, gstin: vendor.gstin },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal vendor create audit log error:", auditErr.message)
  }

  return formatVendor(vendor)
}

async function updateVendor({ tenantId, workspaceId = null, user = null, vendorId, updates = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const vendorObjId = toObjectId(vendorId, "vendorId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: vendorObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const vendor = await Vendor.findOne(findFilter)
  if (!vendor) {
    throw createInventoryError("Vendor not found in this tenant", 404, "VENDOR_NOT_FOUND")
  }

  if (Object.prototype.hasOwnProperty.call(updates, "name")) {
    const name = typeof updates.name === "string" ? updates.name.trim() : ""
    if (!name || name.length > 160) {
      throw createInventoryError("Vendor name is required (max 160 characters)", 400)
    }
    vendor.name = name
  }
  if (Object.prototype.hasOwnProperty.call(updates, "contactPerson")) {
    vendor.contactPerson = typeof updates.contactPerson === "string" ? updates.contactPerson.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "phone")) {
    vendor.phone = typeof updates.phone === "string" ? updates.phone.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "email")) {
    vendor.email = typeof updates.email === "string" ? updates.email.trim().toLowerCase() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "gstin")) {
    vendor.gstin = typeof updates.gstin === "string" ? updates.gstin.trim().toUpperCase() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "pan")) {
    vendor.pan = typeof updates.pan === "string" ? updates.pan.trim().toUpperCase() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "address") && updates.address && typeof updates.address === "object") {
    const addr = updates.address
    vendor.address = {
      line1: addr.line1 !== undefined ? String(addr.line1).trim() : vendor.address?.line1 || "",
      city: addr.city !== undefined ? String(addr.city).trim() : vendor.address?.city || "",
      state: addr.state !== undefined ? String(addr.state).trim() : vendor.address?.state || "",
      pincode: addr.pincode !== undefined ? String(addr.pincode).trim() : vendor.address?.pincode || "",
      country:
        addr.country !== undefined && String(addr.country).trim()
          ? String(addr.country).trim()
          : vendor.address?.country || "India",
    }
  }
  if (Object.prototype.hasOwnProperty.call(updates, "paymentTerms")) {
    vendor.paymentTerms = typeof updates.paymentTerms === "string" ? updates.paymentTerms.trim() : "Net 30"
  }
  if (Object.prototype.hasOwnProperty.call(updates, "notes")) {
    vendor.notes = typeof updates.notes === "string" ? updates.notes.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "isActive")) {
    vendor.isActive = Boolean(updates.isActive)
  }

  try {
    await vendor.save()
  } catch (err) {
    if (err?.code === 11000) {
      throw createInventoryError("A vendor with this GSTIN already exists in your account", 409, "DUPLICATE_GSTIN")
    }
    throw err
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_VENDOR_UPDATE,
      entity: "Vendor",
      entityId: vendor._id,
      summary: `Updated vendor ${vendor.vendorCode}: ${vendor.name}`,
      details: { vendorCode: vendor.vendorCode, isActive: vendor.isActive },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal vendor update audit log error:", auditErr.message)
  }

  return formatVendor(vendor)
}

async function deleteVendor({ tenantId, workspaceId = null, user = null, vendorId, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const vendorObjId = toObjectId(vendorId, "vendorId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: vendorObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const vendor = await Vendor.findOne(findFilter)
  if (!vendor) {
    throw createInventoryError("Vendor not found in this tenant", 404, "VENDOR_NOT_FOUND")
  }

  const now = new Date()
  vendor.isDeleted = true
  vendor.isActive = false
  vendor.deletedAt = now
  vendor.deletedBy = extractActorObjectId(user)
  await vendor.save()

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_VENDOR_DELETE,
      entity: "Vendor",
      entityId: vendor._id,
      summary: `Soft-deleted vendor ${vendor.vendorCode}: ${vendor.name}`,
      details: { vendorCode: vendor.vendorCode, deletedAt: now.toISOString() },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal vendor delete audit log error:", auditErr.message)
  }

  return {
    id: vendor._id.toString(),
    vendorCode: vendor.vendorCode,
    isDeleted: true,
    deletedAt: now,
  }
}

module.exports = {
  getInventoryStats,
  listProducts,
  createProduct,
  updateProduct,
  manualAdjustStock,
  getProductStockLedger,
  listVendors,
  createVendor,
  updateVendor,
  deleteVendor,
  // Shared utilities for inventory domain services
  toObjectId,
  extractActorObjectId,
  escapeRegex,
  roundMoney,
  parsePagination,
  resolveValidTenantVendor,
}
