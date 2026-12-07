const BusinessProduct = require("../models/BusinessProduct")
const SalesOrder = require("../models/SalesOrder")
const { SO_STATUSES } = require("../models/SalesOrder")
const Lead = require("../models/Lead")
const Quotation = require("../models/Quotation")
const { getNextInventoryNumber } = require("../models/InventoryCounter")
const { adjustProductStock, createInventoryError } = require("./inventoryStockHelper")
const {
  toObjectId,
  extractActorObjectId,
  escapeRegex,
  roundMoney,
  parsePagination,
} = require("./inventoryCatalogService")
const { activity } = require("./activityService")
const audit = require("./auditService")

const FORWARD_TRANSITIONS = {
  draft: ["confirmed", "cancelled"],
  confirmed: ["processing", "shipped", "delivered", "cancelled"],
  processing: ["shipped", "delivered", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
}

function formatSalesOrder(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    quotationId:
      plain.quotationId && typeof plain.quotationId === "object" && plain.quotationId._id
        ? {
            _id: plain.quotationId._id.toString(),
            id: plain.quotationId._id.toString(),
            fileName: plain.quotationId.fileName || "",
            originalName: plain.quotationId.originalName || "",
            status: plain.quotationId.status || "",
          }
        : plain.quotationId
          ? plain.quotationId.toString()
          : null,
    invoiceId: plain.invoiceId ? plain.invoiceId.toString() : null,
    leadId:
      plain.leadId && typeof plain.leadId === "object" && plain.leadId._id
        ? {
            _id: plain.leadId._id.toString(),
            id: plain.leadId._id.toString(),
            name: plain.leadId.name || "",
            phone: plain.leadId.phone || "",
            email: plain.leadId.email || "",
          }
        : plain.leadId
          ? plain.leadId.toString()
          : null,
    createdBy:
      plain.createdBy && typeof plain.createdBy === "object" && plain.createdBy._id
        ? {
            _id: plain.createdBy._id.toString(),
            id: plain.createdBy._id.toString(),
            name: plain.createdBy.name || "",
            email: plain.createdBy.email || "",
          }
        : plain.createdBy
          ? plain.createdBy.toString()
          : null,
    confirmedBy:
      plain.confirmedBy && typeof plain.confirmedBy === "object" && plain.confirmedBy._id
        ? {
            _id: plain.confirmedBy._id.toString(),
            id: plain.confirmedBy._id.toString(),
            name: plain.confirmedBy.name || "",
            email: plain.confirmedBy.email || "",
          }
        : plain.confirmedBy
          ? plain.confirmedBy.toString()
          : null,
    items: Array.isArray(plain.items)
      ? plain.items.map((item) => ({
          ...item,
          _id: item._id ? item._id.toString() : undefined,
          id: item._id ? item._id.toString() : undefined,
          productId:
            item.productId && typeof item.productId === "object" && item.productId._id
              ? {
                  _id: item.productId._id.toString(),
                  id: item.productId._id.toString(),
                  name: item.productId.name || item.productName || "",
                  sku: item.productId.sku || item.sku || "",
                  stockQty: item.productId.stockQty ?? 0,
                  unit: item.productId.unit || item.unit || "pcs",
                  trackInventory: item.productId.trackInventory !== false,
                }
              : item.productId
                ? item.productId.toString()
                : null,
        }))
      : [],
  }
}

async function buildNormalizedSoItemsAndTotals({ tenantId, rawItems, shippingCharges = 0 }) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw createInventoryError("Sales order must contain at least one line item", 400)
  }

  const productIds = []
  for (const row of rawItems) {
    if (!row || typeof row !== "object") {
      throw createInventoryError("Invalid line item format", 400)
    }
    const pId = toObjectId(row.productId, "items.productId")
    if (!pId) {
      throw createInventoryError("Every sales order line item requires productId", 400)
    }
    productIds.push(pId)
  }

  const productDocs = await BusinessProduct.find({
    _id: { $in: productIds },
    tenantId,
    isDeleted: { $ne: true },
    isArchived: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .lean()

  const productMap = new Map(productDocs.map((p) => [p._id.toString(), p]))

  const normalizedItems = []
  let subtotal = 0
  let discountTotal = 0
  let taxTotal = 0

  for (const row of rawItems) {
    const prodIdStr = toObjectId(row.productId, "items.productId").toString()
    const prod = productMap.get(prodIdStr)
    if (!prod) {
      throw createInventoryError(`Product '${prodIdStr}' not found in this tenant`, 404, "PRODUCT_NOT_FOUND")
    }

    const qty = Number(row.qty ?? row.quantity)
    if (!Number.isFinite(qty) || qty < 1) {
      throw createInventoryError(`qty must be at least 1 for product '${prod.name}'`, 400)
    }

    const unitPrice =
      row.unitPrice !== undefined && row.unitPrice !== null
        ? Number(row.unitPrice)
        : Number(prod.price?.amount || 0)
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw createInventoryError(`unitPrice cannot be negative for product '${prod.name}'`, 400)
    }

    const rawDiscount = row.discountAmount !== undefined ? row.discountAmount : row.discount
    const discountAmount = rawDiscount !== undefined && rawDiscount !== null ? Number(rawDiscount) : 0
    if (!Number.isFinite(discountAmount) || discountAmount < 0) {
      throw createInventoryError(`discountAmount cannot be negative for product '${prod.name}'`, 400)
    }

    const gross = roundMoney(qty * unitPrice)
    if (discountAmount > gross) {
      throw createInventoryError(`discountAmount cannot exceed line amount for product '${prod.name}'`, 400)
    }

    const gstRate =
      row.gstRate !== undefined && row.gstRate !== null
        ? Number(row.gstRate)
        : Number(prod.gstRate ?? 18)
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
      throw createInventoryError(`gstRate must be 0..100 for product '${prod.name}'`, 400)
    }

    const taxableAmount = roundMoney(gross - discountAmount)
    const taxAmount = roundMoney((taxableAmount * gstRate) / 100)
    const lineTotal = roundMoney(taxableAmount + taxAmount)

    subtotal = roundMoney(subtotal + gross)
    discountTotal = roundMoney(discountTotal + discountAmount)
    taxTotal = roundMoney(taxTotal + taxAmount)

    normalizedItems.push({
      productId: prod._id,
      productName: prod.name,
      sku: prod.sku || "",
      hsnCode: prod.hsnCode || "",
      unit:
        typeof row.unit === "string" && row.unit.trim()
          ? row.unit.trim()
          : prod.unit || "pcs",
      qty,
      unitPrice: roundMoney(unitPrice),
      discountAmount: roundMoney(discountAmount),
      gstRate,
      taxAmount,
      lineTotal,
    })
  }

  const shippingNum = Number(shippingCharges) || 0
  if (!Number.isFinite(shippingNum) || shippingNum < 0) {
    throw createInventoryError("Shipping charges cannot be negative", 400)
  }
  const cleanShipping = roundMoney(shippingNum)
  const grandTotal = roundMoney(subtotal - discountTotal + taxTotal + cleanShipping)

  return {
    items: normalizedItems,
    subtotal,
    discountTotal,
    taxTotal,
    shippingCharges: cleanShipping,
    grandTotal,
  }
}

async function aggregateTrackedOrderQuantities(soItems, tenantId) {
  const qtyByProduct = new Map()
  const orderedIds = []

  for (const item of soItems || []) {
    const pIdStr = (item.productId?._id || item.productId || "").toString()
    if (!pIdStr) continue
    if (!qtyByProduct.has(pIdStr)) {
      qtyByProduct.set(pIdStr, 0)
      orderedIds.push(pIdStr)
    }
    qtyByProduct.set(pIdStr, qtyByProduct.get(pIdStr) + Number(item.qty || 0))
  }

  const products = await BusinessProduct.find({
    _id: { $in: orderedIds },
    tenantId,
    isDeleted: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id trackInventory purchasePrice")
    .lean()

  const productMap = new Map(products.map((p) => [p._id.toString(), p]))
  const trackedEntries = []

  for (const pIdStr of orderedIds) {
    const totalQty = qtyByProduct.get(pIdStr)
    if (totalQty <= 0) continue
    const prod = productMap.get(pIdStr)
    if (!prod || prod.trackInventory === false) continue

    trackedEntries.push({
      productId: prod._id,
      totalQty,
      purchasePrice: Number(prod.purchasePrice || 0),
    })
  }

  return trackedEntries
}

/**
 * Atomic multi-item stock deduction helper with all-or-nothing rollback.
 * Guarantees concurrent confirm attempts never double-deduct stock and partial failures compensate cleanly.
 */
async function deductSalesOrderStockAtomically({ tenantId, workspaceId = null, so, user = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)

  const claimedSo = await SalesOrder.findOneAndUpdate(
    {
      _id: so._id,
      tenantId: cleanTenantId,
      isDeleted: { $ne: true },
      stockDeducted: { $ne: true },
      status: { $in: ["draft", "confirmed"] },
    },
    { $set: { stockDeducted: true } },
    { new: true },
  ).setOptions({ skipTenantFilter: true })

  if (!claimedSo) {
    throw createInventoryError(
      `Sales order '${so.soNumber}' stock has already been deducted or cannot be confirmed`,
      409,
      "SO_ALREADY_CONFIRMED",
    )
  }

  const trackedEntries = await aggregateTrackedOrderQuantities(claimedSo.items, cleanTenantId)
  const deductedLog = []

  try {
    for (const entry of trackedEntries) {
      await adjustProductStock({
        tenantId: cleanTenantId,
        workspaceId: workspaceId ?? claimedSo.workspaceId ?? null,
        productId: entry.productId,
        quantityDelta: -entry.totalQty,
        movementType: "sales_order_out",
        unitCost: entry.purchasePrice,
        referenceType: "sales_order",
        referenceId: claimedSo._id,
        referenceNumber: claimedSo.soNumber,
        notes: `Stock deducted on confirmation of ${claimedSo.soNumber}`,
        performedBy: actorId,
      })
      deductedLog.push({
        productId: entry.productId,
        qty: entry.totalQty,
        unitCost: entry.purchasePrice,
      })
    }
  } catch (deductErr) {
    // Roll back every previously deducted item in reverse order
    for (let i = deductedLog.length - 1; i >= 0; i--) {
      const prev = deductedLog[i]
      try {
        await adjustProductStock({
          tenantId: cleanTenantId,
          workspaceId: workspaceId ?? claimedSo.workspaceId ?? null,
          productId: prev.productId,
          quantityDelta: prev.qty,
          movementType: "sales_order_cancel",
          unitCost: prev.unitCost,
          referenceType: "sales_order",
          referenceId: claimedSo._id,
          referenceNumber: claimedSo.soNumber,
          notes: "Rollback failed SO confirmation",
          performedBy: actorId,
        })
      } catch (rollbackErr) {
        console.error(
          `[SalesOrder] Rollback error for product ${prev.productId} on ${claimedSo.soNumber}:`,
          rollbackErr.message,
        )
      }
    }

    await SalesOrder.updateOne(
      { _id: claimedSo._id, tenantId: cleanTenantId },
      {
        $set: {
          stockDeducted: false,
          status: "draft",
          confirmedAt: null,
          confirmedBy: null,
        },
      },
    ).setOptions({ skipTenantFilter: true })

    throw deductErr
  }

  const now = new Date()
  await SalesOrder.updateOne(
    { _id: claimedSo._id, tenantId: cleanTenantId },
    {
      $set: {
        status: "confirmed",
        stockDeducted: true,
        confirmedAt: claimedSo.confirmedAt || now,
        confirmedBy: claimedSo.confirmedBy || actorId,
      },
    },
  ).setOptions({ skipTenantFilter: true })

  return claimedSo
}

async function restoreSalesOrderStockOnCancel({ tenantId, workspaceId = null, so, user = null, cancelReason = "" }) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)
  const trackedEntries = await aggregateTrackedOrderQuantities(so.items, cleanTenantId)

  for (const entry of trackedEntries) {
    await adjustProductStock({
      tenantId: cleanTenantId,
      workspaceId: workspaceId ?? so.workspaceId ?? null,
      productId: entry.productId,
      quantityDelta: entry.totalQty,
      movementType: "sales_order_cancel",
      unitCost: entry.purchasePrice,
      referenceType: "sales_order",
      referenceId: so._id,
      referenceNumber: so.soNumber,
      notes: cancelReason ? `Cancelled ${so.soNumber}: ${cancelReason}` : `Cancelled sales order ${so.soNumber}`,
      performedBy: actorId,
    })
  }
}

async function recordSoLeadActivity({ tenantId, workspaceId, leadId, type, user, so, req }) {
  if (!leadId) return
  const actorId = extractActorObjectId(user)
  try {
    await activity.record({
      tenantId,
      workspaceId,
      leadId,
      type,
      actor: user
        ? {
            id: actorId,
            name: user.name || "User",
            email: user.email || "",
            role: user.role || "user",
          }
        : { name: "System", role: "system" },
      payload: {
        salesOrderId: so._id.toString(),
        soNumber: so.soNumber,
        status: so.status,
        grandTotal: so.grandTotal,
      },
      req,
    })
  } catch (actErr) {
    console.warn(`Non-fatal ${type} activity hook failed:`, actErr.message)
  }
}

async function populateSoById(soId, tenantId) {
  return SalesOrder.findOne({ _id: soId, tenantId, isDeleted: { $ne: true } })
    .populate("leadId", "name phone email")
    .populate("quotationId", "fileName originalName status")
    .populate("items.productId", "name sku stockQty unit trackInventory")
    .populate("createdBy", "name email")
    .populate("confirmedBy", "name email")
    .lean()
}

function normalizeCustomerSnapshot(rawSnap = {}, linkedLead = null) {
  const snap = rawSnap && typeof rawSnap === "object" ? rawSnap : {}
  return {
    name:
      typeof snap.name === "string" && snap.name.trim()
        ? snap.name.trim()
        : linkedLead?.name || "",
    phone:
      typeof snap.phone === "string" && snap.phone.trim()
        ? snap.phone.trim()
        : linkedLead?.phone || linkedLead?.phoneNormalized || "",
    email:
      typeof snap.email === "string" && snap.email.trim()
        ? snap.email.trim().toLowerCase()
        : (linkedLead?.email || "").toLowerCase(),
    company:
      typeof snap.company === "string" && snap.company.trim()
        ? snap.company.trim()
        : linkedLead?.company || "",
    gstin:
      typeof snap.gstin === "string" && snap.gstin.trim()
        ? snap.gstin.trim().toUpperCase()
        : "",
  }
}

async function listSalesOrders({ tenantId, workspaceId = null, query = {} }) {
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

  if (typeof query.status === "string" && query.status.trim() && query.status.trim().toLowerCase() !== "all") {
    const statuses = query.status
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => SO_STATUSES.includes(s))
    if (statuses.length > 0) {
      andConditions.push({ status: { $in: statuses } })
    }
  }

  if (query.leadId) {
    andConditions.push({ leadId: toObjectId(query.leadId, "leadId") })
  }
  if (query.quotationId) {
    andConditions.push({ quotationId: toObjectId(query.quotationId, "quotationId") })
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i")
    andConditions.push({
      $or: [
        { soNumber: rx },
        { "customerSnapshot.name": rx },
        { "customerSnapshot.phone": rx },
        { "customerSnapshot.email": rx },
      ],
    })
  }

  const filter = { $and: andConditions }

  const [rows, total] = await Promise.all([
    SalesOrder.find(filter)
      .populate("leadId", "name phone email")
      .populate("createdBy", "name email")
      .populate("confirmedBy", "name email")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SalesOrder.countDocuments(filter),
  ])

  const items = rows.map(formatSalesOrder)
  const totalPages = Math.ceil(total / limit) || 1
  return {
    items,
    salesOrders: items,
    pagination: { page, limit, total, totalPages },
  }
}

async function getSalesOrderById({ tenantId, workspaceId = null, soId }) {
  const cleanTenantId = String(tenantId || "").trim()
  const soObjId = toObjectId(soId, "soId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: soObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const doc = await SalesOrder.findOne(findFilter)
    .populate("leadId", "name phone email")
    .populate("quotationId", "fileName originalName status")
    .populate("items.productId", "name sku stockQty unit trackInventory")
    .populate("createdBy", "name email")
    .populate("confirmedBy", "name email")
    .lean()

  if (!doc) {
    throw createInventoryError("Sales order not found in this tenant", 404, "SO_NOT_FOUND")
  }
  return formatSalesOrder(doc)
}

async function createSalesOrder({ tenantId, workspaceId = null, user = null, payload = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const leadObjId = toObjectId(payload.leadId, "leadId")
  let linkedLead = null
  if (leadObjId) {
    const leadQuery = { _id: leadObjId, tenantId: cleanTenantId, deletedAt: null }
    if (workspaceObjId) leadQuery.workspaceId = workspaceObjId
    linkedLead = await Lead.findOne(leadQuery).lean()
    if (!linkedLead) {
      throw createInventoryError("Linked lead not found in this tenant", 404, "LEAD_NOT_FOUND")
    }
  }

  const quotationObjId = toObjectId(payload.quotationId, "quotationId")
  if (quotationObjId) {
    const linkedQuot = await Quotation.findOne({ _id: quotationObjId, tenantId: cleanTenantId })
      .select("_id")
      .lean()
    if (!linkedQuot) {
      throw createInventoryError("Linked quotation not found in this tenant", 404, "QUOTATION_NOT_FOUND")
    }
  }

  const requestedStatus =
    typeof payload.status === "string" && payload.status.trim()
      ? payload.status.trim().toLowerCase()
      : "draft"
  if (!["draft", "confirmed"].includes(requestedStatus)) {
    throw createInventoryError("Initial sales order status must be 'draft' or 'confirmed'", 400)
  }

  const computed = await buildNormalizedSoItemsAndTotals({
    tenantId: cleanTenantId,
    rawItems: payload.items,
    shippingCharges: payload.shippingCharges,
  })

  const soNumber = await getNextInventoryNumber(cleanTenantId, "SO")
  const actorId = extractActorObjectId(user)
  const customerSnapshot = normalizeCustomerSnapshot(payload.customerSnapshot, linkedLead)

  // Always create initially in draft before atomic deduction so failed deduction resets cleanly to draft
  let so = await SalesOrder.create({
    tenantId: cleanTenantId,
    workspaceId: workspaceObjId || linkedLead?.workspaceId || null,
    soNumber,
    leadId: linkedLead ? linkedLead._id : null,
    quotationId: quotationObjId,
    customerSnapshot,
    billingAddress: typeof payload.billingAddress === "string" ? payload.billingAddress.trim() : "",
    shippingAddress: typeof payload.shippingAddress === "string" ? payload.shippingAddress.trim() : "",
    status: "draft",
    stockDeducted: false,
    orderDate: payload.orderDate ? new Date(payload.orderDate) : new Date(),
    items: computed.items,
    subtotal: computed.subtotal,
    discountTotal: computed.discountTotal,
    taxTotal: computed.taxTotal,
    shippingCharges: computed.shippingCharges,
    grandTotal: computed.grandTotal,
    notes: typeof payload.notes === "string" ? payload.notes.trim() : "",
    createdBy: actorId,
  })

  if (requestedStatus === "confirmed") {
    await deductSalesOrderStockAtomically({
      tenantId: cleanTenantId,
      workspaceId: so.workspaceId,
      so,
      user,
    })
    so.status = "confirmed"
    so.stockDeducted = true
  }

  await recordSoLeadActivity({
    tenantId: cleanTenantId,
    workspaceId: so.workspaceId,
    leadId: so.leadId,
    type: "sales_order.created",
    user,
    so,
    req,
  })

  if (requestedStatus === "confirmed") {
    await recordSoLeadActivity({
      tenantId: cleanTenantId,
      workspaceId: so.workspaceId,
      leadId: so.leadId,
      type: "sales_order.confirmed",
      user,
      so,
      req,
    })
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_SO_CREATE,
      entity: "SalesOrder",
      entityId: so._id,
      summary: `Created sales order ${so.soNumber} (status: ${so.status}, total: ${so.grandTotal})`,
      details: {
        soNumber: so.soNumber,
        status: so.status,
        leadId: so.leadId ? so.leadId.toString() : null,
        quotationId: so.quotationId ? so.quotationId.toString() : null,
        grandTotal: so.grandTotal,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal SO create audit log error:", auditErr.message)
  }

  const populated = await populateSoById(so._id, cleanTenantId)
  return formatSalesOrder(populated || so)
}

async function convertQuotationToSalesOrder({
  tenantId,
  workspaceId = null,
  user = null,
  quotationId,
  payload = {},
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const quotObjId = toObjectId(quotationId, "quotationId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const quotFilter = { _id: quotObjId, tenantId: cleanTenantId }
  if (workspaceObjId) quotFilter.workspaceId = workspaceObjId

  const quotation = await Quotation.findOne(quotFilter).lean()
  if (!quotation) {
    throw createInventoryError("Quotation not found in this tenant", 404, "QUOTATION_NOT_FOUND")
  }

  if (["voided", "archived"].includes(quotation.status)) {
    throw createInventoryError(`Cannot convert quotation with status '${quotation.status}'`, 400)
  }

  // Prevent duplicate active conversion
  const existingActiveSo = await SalesOrder.findOne({
    tenantId: cleanTenantId,
    quotationId: quotObjId,
    isDeleted: { $ne: true },
    status: { $ne: "cancelled" },
  })
    .select("_id soNumber status")
    .lean()

  if (existingActiveSo) {
    const dupErr = createInventoryError(
      `Quotation already converted to active sales order ${existingActiveSo.soNumber}`,
      409,
      "ALREADY_CONVERTED",
    )
    dupErr.soNumber = existingActiveSo.soNumber
    dupErr.salesOrderId = existingActiveSo._id.toString()
    throw dupErr
  }

  const rawItems =
    Array.isArray(payload.items) && payload.items.length > 0
      ? payload.items
      : Array.isArray(quotation.items)
        ? quotation.items
        : []

  if (rawItems.length === 0) {
    throw createInventoryError(
      "At least one line item is required to convert this quotation to a sales order",
      400,
    )
  }

  const mappedItems = rawItems.map((it) => ({
    productId: it.productId,
    qty: it.qty ?? it.quantity ?? 1,
    unitPrice: it.unitPrice ?? it.price,
    discountAmount: it.discountAmount ?? it.discount ?? 0,
    gstRate: it.gstRate,
    unit: it.unit,
  }))

  let leadDoc = null
  if (quotation.leadId) {
    leadDoc = await Lead.findOne({ _id: quotation.leadId, tenantId: cleanTenantId, deletedAt: null }).lean()
  }

  const customerSnapshot = normalizeCustomerSnapshot(
    {
      name: payload.customerSnapshot?.name || quotation.customerName || "",
      phone: payload.customerSnapshot?.phone || quotation.customerPhone || "",
      email: payload.customerSnapshot?.email || quotation.customerEmail || "",
      company: payload.customerSnapshot?.company || "",
      gstin: payload.customerSnapshot?.gstin || "",
    },
    leadDoc,
  )

  const createdSo = await createSalesOrder({
    tenantId: cleanTenantId,
    workspaceId: workspaceObjId ?? quotation.workspaceId ?? null,
    user,
    payload: {
      leadId: quotation.leadId ? quotation.leadId.toString() : payload.leadId,
      quotationId: quotation._id.toString(),
      customerSnapshot,
      billingAddress: payload.billingAddress || "",
      shippingAddress: payload.shippingAddress || "",
      shippingCharges: payload.shippingCharges || 0,
      notes:
        typeof payload.notes === "string" && payload.notes.trim()
          ? payload.notes.trim()
          : quotation.notes || `Converted from quotation ${quotation.originalName || quotation._id}`,
      items: mappedItems,
      status: payload.confirmImmediately ? "confirmed" : payload.status || "draft",
    },
    req,
  })

  // Mark Quotation status "accepted" only when supported by Quotation schema enum
  const allowedQuotationStatuses = Quotation.schema?.path("status")?.enumValues || []
  if (
    payload.markAccepted !== false &&
    allowedQuotationStatuses.includes("accepted") &&
    quotation.status !== "accepted"
  ) {
    await Quotation.updateOne(
      { _id: quotation._id, tenantId: cleanTenantId },
      { $set: { status: "accepted" } },
    ).catch(() => {})
  }

  return createdSo
}

async function updateSalesOrder({ tenantId, workspaceId = null, user = null, soId, updates = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const soObjId = toObjectId(soId, "soId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: soObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const so = await SalesOrder.findOne(findFilter)
  if (!so) {
    throw createInventoryError("Sales order not found in this tenant", 404, "SO_NOT_FOUND")
  }

  if (so.status === "cancelled" || so.status === "delivered") {
    throw createInventoryError(`Cannot modify a sales order in '${so.status}' status`, 400)
  }

  const prevStatus = so.status
  const requestedStatus =
    Object.prototype.hasOwnProperty.call(updates, "status") && typeof updates.status === "string"
      ? updates.status.trim().toLowerCase()
      : prevStatus

  if (Object.prototype.hasOwnProperty.call(updates, "status") && !SO_STATUSES.includes(requestedStatus)) {
    throw createInventoryError(`Invalid sales order status '${updates.status}'`, 400)
  }

  // Structural item/customer edits only allowed while draft (before stock deduction)
  const hasDraftFieldEdits =
    Object.prototype.hasOwnProperty.call(updates, "items") ||
    Object.prototype.hasOwnProperty.call(updates, "customerSnapshot") ||
    Object.prototype.hasOwnProperty.call(updates, "billingAddress") ||
    Object.prototype.hasOwnProperty.call(updates, "shippingAddress") ||
    Object.prototype.hasOwnProperty.call(updates, "shippingCharges")

  if (hasDraftFieldEdits && prevStatus !== "draft") {
    throw createInventoryError("Items, customer info, and addresses can only be edited while SO is in 'draft' status", 400)
  }

  if (prevStatus === "draft") {
    if (Object.prototype.hasOwnProperty.call(updates, "customerSnapshot") && updates.customerSnapshot) {
      so.customerSnapshot = normalizeCustomerSnapshot(updates.customerSnapshot, null)
    }
    if (Object.prototype.hasOwnProperty.call(updates, "billingAddress")) {
      so.billingAddress = typeof updates.billingAddress === "string" ? updates.billingAddress.trim() : ""
    }
    if (Object.prototype.hasOwnProperty.call(updates, "shippingAddress")) {
      so.shippingAddress = typeof updates.shippingAddress === "string" ? updates.shippingAddress.trim() : ""
    }

    if (
      Object.prototype.hasOwnProperty.call(updates, "items") ||
      Object.prototype.hasOwnProperty.call(updates, "shippingCharges")
    ) {
      const nextRawItems = Object.prototype.hasOwnProperty.call(updates, "items") ? updates.items : so.items
      const nextShipping = Object.prototype.hasOwnProperty.call(updates, "shippingCharges")
        ? updates.shippingCharges
        : so.shippingCharges

      const computed = await buildNormalizedSoItemsAndTotals({
        tenantId: cleanTenantId,
        rawItems: nextRawItems,
        shippingCharges: nextShipping,
      })
      so.items = computed.items
      so.subtotal = computed.subtotal
      so.discountTotal = computed.discountTotal
      so.taxTotal = computed.taxTotal
      so.shippingCharges = computed.shippingCharges
      so.grandTotal = computed.grandTotal
    }
  }

  if (Object.prototype.hasOwnProperty.call(updates, "notes")) {
    so.notes = typeof updates.notes === "string" ? updates.notes.trim() : ""
  }

  // Persist draft edits prior to atomic status transition
  await so.save()

  if (requestedStatus !== prevStatus) {
    const allowedTargets = FORWARD_TRANSITIONS[prevStatus] || []
    if (!allowedTargets.includes(requestedStatus)) {
      throw createInventoryError(
        `Invalid status transition from '${prevStatus}' to '${requestedStatus}'`,
        400,
      )
    }

    if (requestedStatus === "confirmed") {
      await deductSalesOrderStockAtomically({
        tenantId: cleanTenantId,
        workspaceId: so.workspaceId,
        so,
        user,
      })
      so.status = "confirmed"
      await recordSoLeadActivity({
        tenantId: cleanTenantId,
        workspaceId: so.workspaceId,
        leadId: so.leadId,
        type: "sales_order.confirmed",
        user,
        so,
        req,
      })
    } else if (requestedStatus === "cancelled") {
      const cleanCancelReason =
        typeof updates.cancelReason === "string" ? updates.cancelReason.trim() : ""

      const claimedBeforeCancel = await SalesOrder.findOneAndUpdate(
        {
          _id: so._id,
          tenantId: cleanTenantId,
          isDeleted: { $ne: true },
          status: { $in: ["draft", "confirmed", "processing"] },
        },
        {
          $set: {
            status: "cancelled",
            stockDeducted: false,
            cancelledAt: new Date(),
            cancelReason: cleanCancelReason,
          },
        },
        { new: false },
      ).setOptions({ skipTenantFilter: true })

      if (!claimedBeforeCancel) {
        throw createInventoryError("Sales order is already cancelled or cannot be cancelled", 400)
      }

      if (claimedBeforeCancel.stockDeducted === true) {
        await restoreSalesOrderStockOnCancel({
          tenantId: cleanTenantId,
          workspaceId: claimedBeforeCancel.workspaceId,
          so: claimedBeforeCancel,
          user,
          cancelReason: cleanCancelReason,
        })
      }

      so.status = "cancelled"
      so.stockDeducted = false
      await recordSoLeadActivity({
        tenantId: cleanTenantId,
        workspaceId: so.workspaceId,
        leadId: so.leadId,
        type: "sales_order.cancelled",
        user,
        so,
        req,
      })
    } else {
      const statusUpdate = { status: requestedStatus }
      if (requestedStatus === "delivered") {
        statusUpdate.deliveredAt = new Date()
      }
      await SalesOrder.updateOne(
        { _id: so._id, tenantId: cleanTenantId, status: prevStatus },
        { $set: statusUpdate },
      ).setOptions({ skipTenantFilter: true })
      so.status = requestedStatus

      if (requestedStatus === "delivered") {
        await recordSoLeadActivity({
          tenantId: cleanTenantId,
          workspaceId: so.workspaceId,
          leadId: so.leadId,
          type: "sales_order.delivered",
          user,
          so,
          req,
        })
      }
    }
  }

  try {
    const auditAction =
      requestedStatus === "confirmed" && prevStatus !== "confirmed"
        ? audit.AUDIT_ACTIONS.INVENTORY_SO_CONFIRM
        : requestedStatus === "cancelled" && prevStatus !== "cancelled"
          ? audit.AUDIT_ACTIONS.INVENTORY_SO_CANCEL
          : requestedStatus === "delivered" && prevStatus !== "delivered"
            ? audit.AUDIT_ACTIONS.INVENTORY_SO_DELIVER
            : audit.AUDIT_ACTIONS.INVENTORY_SO_UPDATE

    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: auditAction,
      entity: "SalesOrder",
      entityId: so._id,
      summary: `Updated sales order ${so.soNumber} (status: ${so.status})`,
      details: { soNumber: so.soNumber, fromStatus: prevStatus, toStatus: so.status },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal SO update audit log error:", auditErr.message)
  }

  const populated = await populateSoById(so._id, cleanTenantId)
  return formatSalesOrder(populated || so)
}

module.exports = {
  listSalesOrders,
  getSalesOrderById,
  createSalesOrder,
  convertQuotationToSalesOrder,
  updateSalesOrder,
}
