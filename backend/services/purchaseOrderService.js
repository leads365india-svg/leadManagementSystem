const BusinessProduct = require("../models/BusinessProduct")
const PurchaseOrder = require("../models/PurchaseOrder")
const { PO_STATUSES } = require("../models/PurchaseOrder")
const MediaFile = require("../models/MediaFile")
const { getNextInventoryNumber } = require("../models/InventoryCounter")
const { adjustProductStock, createInventoryError } = require("./inventoryStockHelper")
const {
  toObjectId,
  extractActorObjectId,
  escapeRegex,
  roundMoney,
  parsePagination,
  resolveValidTenantVendor,
} = require("./inventoryCatalogService")
const audit = require("./auditService")

function formatPurchaseOrder(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    vendorId:
      plain.vendorId && typeof plain.vendorId === "object" && plain.vendorId._id
        ? {
            _id: plain.vendorId._id.toString(),
            id: plain.vendorId._id.toString(),
            name: plain.vendorId.name || "",
            vendorCode: plain.vendorId.vendorCode || "",
            phone: plain.vendorId.phone || "",
            email: plain.vendorId.email || "",
            gstin: plain.vendorId.gstin || "",
          }
        : plain.vendorId
          ? plain.vendorId.toString()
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
    receivedBy:
      plain.receivedBy && typeof plain.receivedBy === "object" && plain.receivedBy._id
        ? {
            _id: plain.receivedBy._id.toString(),
            id: plain.receivedBy._id.toString(),
            name: plain.receivedBy.name || "",
            email: plain.receivedBy.email || "",
          }
        : plain.receivedBy
          ? plain.receivedBy.toString()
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
                }
              : item.productId
                ? item.productId.toString()
                : null,
        }))
      : [],
  }
}

async function sanitizePoAttachments(attachments, tenantId) {
  if (!Array.isArray(attachments) || attachments.length === 0) return []

  const sanitized = []
  const mediaIdsToVerify = []

  for (const item of attachments) {
    if (!item || typeof item !== "object") continue
    let mediaFileId = null
    if (item.mediaFileId !== undefined && item.mediaFileId !== null && item.mediaFileId !== "") {
      mediaFileId = toObjectId(item.mediaFileId, "mediaFileId")
      mediaIdsToVerify.push(mediaFileId)
    }

    const fileId = typeof item.fileId === "string" ? item.fileId.trim() : ""
    const url = typeof item.url === "string" ? item.url.trim() : ""
    const filename = typeof item.filename === "string" ? item.filename.trim() : ""
    const mimeType =
      typeof item.mimeType === "string" && item.mimeType.trim()
        ? item.mimeType.trim()
        : "application/octet-stream"
    const sizeNum = Number(item.size)
    const size = Number.isFinite(sizeNum) && sizeNum >= 0 ? sizeNum : 0

    if (!mediaFileId && !fileId && !url) continue
    sanitized.push({ mediaFileId, fileId, url, filename, mimeType, size })
  }

  if (mediaIdsToVerify.length > 0) {
    const mediaDocs = await MediaFile.find({ _id: { $in: mediaIdsToVerify } })
      .setOptions({ skipTenantFilter: true })
      .select("_id tenantId")
      .lean()
    for (const mDoc of mediaDocs) {
      if (mDoc.tenantId !== tenantId) {
        throw createInventoryError("Attachment references a media file from another tenant", 403)
      }
    }
  }

  return sanitized
}

async function buildNormalizedPoItemsAndTotals({ tenantId, rawItems, shippingCharges = 0 }) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw createInventoryError("Purchase order must contain at least one line item", 400)
  }

  const productIds = []
  for (const row of rawItems) {
    if (!row || typeof row !== "object") {
      throw createInventoryError("Invalid line item format", 400)
    }
    const pId = toObjectId(row.productId, "items.productId")
    if (!pId) {
      throw createInventoryError("Every purchase order line item requires productId", 400)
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
  let taxTotal = 0

  for (const row of rawItems) {
    const prodIdStr = toObjectId(row.productId, "items.productId").toString()
    const prod = productMap.get(prodIdStr)
    if (!prod) {
      throw createInventoryError(`Product '${prodIdStr}' not found in this tenant`, 404, "PRODUCT_NOT_FOUND")
    }

    const orderedQty = Number(row.orderedQty)
    if (!Number.isFinite(orderedQty) || orderedQty < 1) {
      throw createInventoryError(`orderedQty must be at least 1 for product '${prod.name}'`, 400)
    }

    const unitCost =
      row.unitCost !== undefined && row.unitCost !== null
        ? Number(row.unitCost)
        : Number(prod.purchasePrice || 0)
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      throw createInventoryError(`unitCost cannot be negative for product '${prod.name}'`, 400)
    }

    const gstRate =
      row.gstRate !== undefined && row.gstRate !== null
        ? Number(row.gstRate)
        : Number(prod.gstRate ?? 18)
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
      throw createInventoryError(`gstRate must be 0..100 for product '${prod.name}'`, 400)
    }

    const baseAmount = roundMoney(orderedQty * unitCost)
    const taxAmount = roundMoney((baseAmount * gstRate) / 100)
    const lineTotal = roundMoney(baseAmount + taxAmount)

    subtotal = roundMoney(subtotal + baseAmount)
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
      orderedQty,
      receivedQty: 0,
      unitCost: roundMoney(unitCost),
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
  const grandTotal = roundMoney(subtotal + taxTotal + cleanShipping)

  return {
    items: normalizedItems,
    subtotal,
    taxTotal,
    shippingCharges: cleanShipping,
    grandTotal,
  }
}

async function populatePoById(poId, tenantId) {
  return PurchaseOrder.findOne({ _id: poId, tenantId, isDeleted: { $ne: true } })
    .populate("vendorId", "name vendorCode phone email gstin")
    .populate("items.productId", "name sku stockQty unit")
    .populate("createdBy", "name email")
    .populate("receivedBy", "name email")
    .lean()
}

async function listPurchaseOrders({ tenantId, workspaceId = null, query = {} }) {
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
      .filter((s) => PO_STATUSES.includes(s))
    if (statuses.length > 0) {
      andConditions.push({ status: { $in: statuses } })
    }
  }

  if (query.vendorId) {
    andConditions.push({ vendorId: toObjectId(query.vendorId, "vendorId") })
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i")
    andConditions.push({
      $or: [
        { poNumber: rx },
        { "vendorSnapshot.name": rx },
        { vendorBillNumber: rx },
      ],
    })
  }

  const filter = { $and: andConditions }

  const [rows, total] = await Promise.all([
    PurchaseOrder.find(filter)
      .populate("vendorId", "name vendorCode phone email gstin")
      .populate("createdBy", "name email")
      .populate("receivedBy", "name email")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    PurchaseOrder.countDocuments(filter),
  ])

  const items = rows.map(formatPurchaseOrder)
  const totalPages = Math.ceil(total / limit) || 1
  return {
    items,
    purchaseOrders: items,
    pagination: { page, limit, total, totalPages },
  }
}

async function getPurchaseOrderById({ tenantId, workspaceId = null, poId }) {
  const cleanTenantId = String(tenantId || "").trim()
  const poObjId = toObjectId(poId, "poId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: poObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const doc = await PurchaseOrder.findOne(findFilter)
    .populate("vendorId", "name vendorCode phone email gstin")
    .populate("items.productId", "name sku stockQty unit")
    .populate("createdBy", "name email")
    .populate("receivedBy", "name email")
    .lean()

  if (!doc) {
    throw createInventoryError("Purchase order not found in this tenant", 404, "PO_NOT_FOUND")
  }

  return formatPurchaseOrder(doc)
}

async function createPurchaseOrder({ tenantId, workspaceId = null, user = null, payload = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  if (!payload.vendorId) {
    throw createInventoryError("vendorId is required to create a purchase order", 400)
  }
  const vendor = await resolveValidTenantVendor(payload.vendorId, cleanTenantId)

  const initialStatus =
    typeof payload.status === "string" && payload.status.trim()
      ? payload.status.trim().toLowerCase()
      : "draft"
  if (!["draft", "ordered"].includes(initialStatus)) {
    throw createInventoryError("Initial PO status must be 'draft' or 'ordered'", 400)
  }

  const computed = await buildNormalizedPoItemsAndTotals({
    tenantId: cleanTenantId,
    rawItems: payload.items,
    shippingCharges: payload.shippingCharges,
  })
  const sanitizedAttachments = await sanitizePoAttachments(payload.attachments, cleanTenantId)
  const poNumber = await getNextInventoryNumber(cleanTenantId, "PO")
  const actorId = extractActorObjectId(user)

  const po = await PurchaseOrder.create({
    tenantId: cleanTenantId,
    workspaceId: workspaceObjId,
    poNumber,
    vendorId: vendor._id,
    vendorSnapshot: {
      name: vendor.name || "",
      vendorCode: vendor.vendorCode || "",
      gstin: vendor.gstin || "",
      phone: vendor.phone || "",
      email: vendor.email || "",
    },
    status: initialStatus,
    orderDate: payload.orderDate ? new Date(payload.orderDate) : new Date(),
    expectedDeliveryDate: payload.expectedDeliveryDate ? new Date(payload.expectedDeliveryDate) : null,
    items: computed.items,
    subtotal: computed.subtotal,
    taxTotal: computed.taxTotal,
    shippingCharges: computed.shippingCharges,
    grandTotal: computed.grandTotal,
    vendorBillNumber: typeof payload.vendorBillNumber === "string" ? payload.vendorBillNumber.trim() : "",
    attachments: sanitizedAttachments,
    notes: typeof payload.notes === "string" ? payload.notes.trim() : "",
    createdBy: actorId,
  })

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_PO_CREATE,
      entity: "PurchaseOrder",
      entityId: po._id,
      summary: `Created purchase order ${po.poNumber} for ${vendor.name} (total ${po.grandTotal})`,
      details: {
        poNumber: po.poNumber,
        vendorId: vendor._id.toString(),
        status: po.status,
        itemCount: po.items.length,
        grandTotal: po.grandTotal,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal PO create audit log error:", auditErr.message)
  }

  const populated = await populatePoById(po._id, cleanTenantId)
  return formatPurchaseOrder(populated || po)
}

async function updatePurchaseOrder({ tenantId, workspaceId = null, user = null, poId, updates = {}, req = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const poObjId = toObjectId(poId, "poId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: poObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const po = await PurchaseOrder.findOne(findFilter)
  if (!po) {
    throw createInventoryError("Purchase order not found in this tenant", 404, "PO_NOT_FOUND")
  }

  if (["received", "cancelled"].includes(po.status)) {
    throw createInventoryError(`Cannot modify a purchase order with status '${po.status}'`, 400)
  }

  const isStructuralEditRequested =
    Object.prototype.hasOwnProperty.call(updates, "vendorId") ||
    Object.prototype.hasOwnProperty.call(updates, "items") ||
    Object.prototype.hasOwnProperty.call(updates, "shippingCharges") ||
    Object.prototype.hasOwnProperty.call(updates, "orderDate")

  if (isStructuralEditRequested && po.status !== "draft") {
    throw createInventoryError("Vendor, items, and shipping can only be edited while PO is in 'draft' status", 400)
  }

  if (po.status === "draft") {
    if (Object.prototype.hasOwnProperty.call(updates, "vendorId") && updates.vendorId) {
      const vendor = await resolveValidTenantVendor(updates.vendorId, cleanTenantId)
      po.vendorId = vendor._id
      po.vendorSnapshot = {
        name: vendor.name || "",
        vendorCode: vendor.vendorCode || "",
        gstin: vendor.gstin || "",
        phone: vendor.phone || "",
        email: vendor.email || "",
      }
    }

    if (Object.prototype.hasOwnProperty.call(updates, "orderDate") && updates.orderDate) {
      po.orderDate = new Date(updates.orderDate)
    }

    if (
      Object.prototype.hasOwnProperty.call(updates, "items") ||
      Object.prototype.hasOwnProperty.call(updates, "shippingCharges")
    ) {
      const nextItemsRaw = Object.prototype.hasOwnProperty.call(updates, "items")
        ? updates.items
        : po.items
      const nextShipping = Object.prototype.hasOwnProperty.call(updates, "shippingCharges")
        ? updates.shippingCharges
        : po.shippingCharges

      const computed = await buildNormalizedPoItemsAndTotals({
        tenantId: cleanTenantId,
        rawItems: nextItemsRaw,
        shippingCharges: nextShipping,
      })
      po.items = computed.items
      po.subtotal = computed.subtotal
      po.taxTotal = computed.taxTotal
      po.shippingCharges = computed.shippingCharges
      po.grandTotal = computed.grandTotal
    }
  }

  if (Object.prototype.hasOwnProperty.call(updates, "expectedDeliveryDate")) {
    po.expectedDeliveryDate = updates.expectedDeliveryDate ? new Date(updates.expectedDeliveryDate) : null
  }
  if (Object.prototype.hasOwnProperty.call(updates, "vendorBillNumber")) {
    po.vendorBillNumber = typeof updates.vendorBillNumber === "string" ? updates.vendorBillNumber.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "notes")) {
    po.notes = typeof updates.notes === "string" ? updates.notes.trim() : ""
  }
  if (Object.prototype.hasOwnProperty.call(updates, "attachments")) {
    po.attachments = await sanitizePoAttachments(updates.attachments, cleanTenantId)
  }

  if (Object.prototype.hasOwnProperty.call(updates, "status") && updates.status !== po.status) {
    const nextStatus = typeof updates.status === "string" ? updates.status.trim().toLowerCase() : ""
    if (!PO_STATUSES.includes(nextStatus)) {
      throw createInventoryError(`Invalid PO status '${updates.status}'`, 400)
    }

    if (nextStatus === "ordered") {
      if (po.status !== "draft") {
        throw createInventoryError("Only draft purchase orders can transition to 'ordered'", 400)
      }
      po.status = "ordered"
    } else if (nextStatus === "cancelled") {
      const anyReceived = po.items.some((item) => Number(item.receivedQty || 0) > 0)
      if (anyReceived || po.status === "partially_received") {
        throw createInventoryError("Cannot cancel a purchase order with received stock", 400)
      }
      po.status = "cancelled"
    } else {
      throw createInventoryError(
        `Status cannot be changed directly to '${nextStatus}'; use /receive to record inward stock`,
        400,
      )
    }
  }

  await po.save()

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_PO_UPDATE,
      entity: "PurchaseOrder",
      entityId: po._id,
      summary: `Updated purchase order ${po.poNumber} (status: ${po.status})`,
      details: { poNumber: po.poNumber, status: po.status, grandTotal: po.grandTotal },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal PO update audit log error:", auditErr.message)
  }

  const populated = await populatePoById(po._id, cleanTenantId)
  return formatPurchaseOrder(populated || po)
}

/**
 * Concurrency-safe PO stock inward receipt.
 * Uses $elemMatch + positional $ update to guarantee parallel duplicate receipts cannot over-receive.
 */
async function receivePurchaseOrderItems({
  tenantId,
  workspaceId = null,
  user = null,
  poId,
  payload = {},
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const poObjId = toObjectId(poId, "poId")
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")

  const findFilter = { _id: poObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const po = await PurchaseOrder.findOne(findFilter).lean()
  if (!po) {
    throw createInventoryError("Purchase order not found in this tenant", 404, "PO_NOT_FOUND")
  }

  if (!["ordered", "partially_received"].includes(po.status)) {
    throw createInventoryError(
      `Cannot receive items for purchase order in '${po.status}' status`,
      400,
      "INVALID_PO_STATUS_FOR_RECEIPT",
    )
  }

  const itemMap = new Map(po.items.map((item) => [item._id.toString(), item]))
  const receiptRequests = []

  if (payload.receiveAll === true || payload.items === undefined) {
    for (const item of po.items) {
      const remaining = Number(item.orderedQty) - Number(item.receivedQty || 0)
      if (remaining > 0) {
        receiptRequests.push({ poItem: item, receiveQty: remaining })
      }
    }
  } else {
    if (!Array.isArray(payload.items) || payload.items.length === 0) {
      throw createInventoryError("Provide non-empty items array or set receiveAll: true", 400)
    }

    const seenItemIds = new Set()
    for (const reqLine of payload.items) {
      if (!reqLine || typeof reqLine !== "object") {
        throw createInventoryError("Invalid receipt line item format", 400)
      }
      const itemObjId = toObjectId(reqLine.itemId, "items.itemId")
      const itemIdStr = itemObjId ? itemObjId.toString() : ""
      if (!itemIdStr || seenItemIds.has(itemIdStr)) {
        throw createInventoryError("Duplicate or missing itemId in receipt payload", 400)
      }
      seenItemIds.add(itemIdStr)

      const poItem = itemMap.get(itemIdStr)
      if (!poItem) {
        throw createInventoryError(`PO line item '${itemIdStr}' not found on ${po.poNumber}`, 404)
      }

      const receiveQty = Number(reqLine.receiveQty)
      if (!Number.isFinite(receiveQty) || receiveQty <= 0) {
        throw createInventoryError(`receiveQty must be greater than 0 for '${poItem.productName}'`, 400)
      }

      const remaining = Number(poItem.orderedQty) - Number(poItem.receivedQty || 0)
      if (receiveQty > remaining) {
        throw createInventoryError(
          `Cannot receive ${receiveQty} of '${poItem.productName}'; only ${remaining} remaining`,
          400,
          "PO_OVER_RECEIPT",
        )
      }

      receiptRequests.push({ poItem, receiveQty })
    }
  }

  if (receiptRequests.length === 0) {
    throw createInventoryError("No remaining quantities left to receive on this purchase order", 400)
  }

  const actorId = extractActorObjectId(user)
  const receiptNotes =
    typeof payload.notes === "string" && payload.notes.trim()
      ? payload.notes.trim()
      : `Inward receipt against ${po.poNumber}`
  const shouldUpdatePurchasePrice = payload.updatePurchasePrice !== false
  const receivedDetails = []

  for (const { poItem, receiveQty } of receiptRequests) {
    const maxPrevReceived = Number(poItem.orderedQty) - receiveQty

    const claimedPo = await PurchaseOrder.findOneAndUpdate(
      {
        _id: po._id,
        tenantId: cleanTenantId,
        isDeleted: { $ne: true },
        status: { $in: ["ordered", "partially_received"] },
        items: {
          $elemMatch: {
            _id: poItem._id,
            receivedQty: { $lte: maxPrevReceived },
          },
        },
      },
      {
        $inc: { "items.$.receivedQty": receiveQty },
      },
      { new: true },
    ).setOptions({ skipTenantFilter: true })

    if (!claimedPo) {
      throw createInventoryError(
        `Receipt conflict for '${poItem.productName}': quantity already received by a concurrent request`,
        409,
        "PO_OVER_RECEIPT",
      )
    }

    const stockAdj = await adjustProductStock({
      tenantId: cleanTenantId,
      workspaceId: workspaceObjId ?? po.workspaceId ?? null,
      productId: poItem.productId,
      quantityDelta: receiveQty,
      movementType: "purchase_inward",
      unitCost: Number(poItem.unitCost || 0),
      referenceType: "purchase_order",
      referenceId: po._id,
      referenceNumber: po.poNumber,
      notes: receiptNotes,
      performedBy: actorId,
    })

    if (shouldUpdatePurchasePrice && Number(poItem.unitCost || 0) > 0) {
      await BusinessProduct.updateOne(
        { _id: poItem.productId, tenantId: cleanTenantId },
        { $set: { purchasePrice: roundMoney(poItem.unitCost) } },
      ).setOptions({ skipTenantFilter: true })
    }

    receivedDetails.push({
      itemId: poItem._id.toString(),
      productId: poItem.productId.toString(),
      receiveQty,
      newStockQty: stockAdj.product.stockQty,
      ledgerId: stockAdj.ledgerEntry._id.toString(),
    })
  }

  // Recompute final PO status safely from authoritative DB item quantities
  const latestPo = await PurchaseOrder.findOne({ _id: po._id, tenantId: cleanTenantId })
    .setOptions({ skipTenantFilter: true })
    .lean()

  const allReceived =
    latestPo &&
    Array.isArray(latestPo.items) &&
    latestPo.items.every((it) => Number(it.receivedQty || 0) >= Number(it.orderedQty))

  const statusSet = {}
  if (typeof payload.vendorBillNumber === "string" && payload.vendorBillNumber.trim()) {
    statusSet.vendorBillNumber = payload.vendorBillNumber.trim()
  }

  if (allReceived) {
    statusSet.status = "received"
    statusSet.receivedAt = new Date()
    statusSet.receivedBy = actorId
    await PurchaseOrder.updateOne(
      { _id: po._id, tenantId: cleanTenantId },
      { $set: statusSet },
    ).setOptions({ skipTenantFilter: true })
  } else {
    statusSet.status = "partially_received"
    await PurchaseOrder.updateOne(
      { _id: po._id, tenantId: cleanTenantId, status: { $ne: "received" } },
      { $set: statusSet },
    ).setOptions({ skipTenantFilter: true })
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_PO_RECEIVE,
      entity: "PurchaseOrder",
      entityId: po._id,
      summary: `Received ${receivedDetails.length} line item(s) against ${po.poNumber}`,
      details: {
        poNumber: po.poNumber,
        status: allReceived ? "received" : "partially_received",
        receivedDetails,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal PO receive audit log error:", auditErr.message)
  }

  const populated = await populatePoById(po._id, cleanTenantId)
  return {
    purchaseOrder: formatPurchaseOrder(populated),
    receivedLines: receivedDetails,
  }
}

module.exports = {
  listPurchaseOrders,
  getPurchaseOrderById,
  createPurchaseOrder,
  updatePurchaseOrder,
  receivePurchaseOrderItems,
}
