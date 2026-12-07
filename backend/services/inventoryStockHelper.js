const mongoose = require("mongoose")
const BusinessProduct = require("../models/BusinessProduct")
const StockLedger = require("../models/StockLedger")
const {
  STOCK_MOVEMENT_TYPES,
  STOCK_REFERENCE_TYPES,
} = require("../models/StockLedger")

function createInventoryError(message, statusCode = 400, code = null) {
  const err = new Error(message)
  err.status = statusCode
  err.statusCode = statusCode
  if (code) err.code = code
  return err
}

function toOptionalObjectId(value, fieldName) {
  if (value === null || value === undefined || value === "") return null
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw createInventoryError(`Invalid ${fieldName} format`, 400, "INVALID_OBJECT_ID")
  }
  return new mongoose.Types.ObjectId(value)
}

/**
 * Concurrency-safe atomic stock adjuster + immutable StockLedger writer.
 * Prevents concurrent deductions from overselling below 0 unless allowNegative=true.
 */
async function adjustProductStock({
  tenantId,
  workspaceId = null,
  productId,
  quantityDelta,
  movementType,
  unitCost = 0,
  referenceType = "manual",
  referenceId = null,
  referenceNumber = "",
  notes = "",
  performedBy = null,
  allowNegative = false,
}) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw createInventoryError("Tenant ID is required for stock adjustment", 400, "MISSING_TENANT_ID")
  }
  const cleanTenantId = tenantId.trim()

  if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
    throw createInventoryError("Valid productId is required for stock adjustment", 400, "INVALID_PRODUCT_ID")
  }
  const productObjId = new mongoose.Types.ObjectId(productId)

  const delta = Number(quantityDelta)
  if (!Number.isFinite(delta) || delta === 0) {
    throw createInventoryError("quantityDelta must be a non-zero finite number", 400, "INVALID_QUANTITY_DELTA")
  }

  const cleanMovementType =
    typeof movementType === "string" ? movementType.trim() : ""
  if (!STOCK_MOVEMENT_TYPES.includes(cleanMovementType)) {
    throw createInventoryError(
      `Invalid movementType '${movementType}'. Must be one of: ${STOCK_MOVEMENT_TYPES.join(", ")}`,
      400,
      "INVALID_MOVEMENT_TYPE",
    )
  }

  const cleanRefType =
    typeof referenceType === "string" && referenceType.trim()
      ? referenceType.trim()
      : "manual"
  if (!STOCK_REFERENCE_TYPES.includes(cleanRefType)) {
    throw createInventoryError(
      `Invalid referenceType '${referenceType}'. Must be one of: ${STOCK_REFERENCE_TYPES.join(", ")}`,
      400,
      "INVALID_REFERENCE_TYPE",
    )
  }

  const cleanUnitCost = Number(unitCost) || 0
  if (cleanUnitCost < 0) {
    throw createInventoryError("unitCost cannot be negative", 400, "INVALID_UNIT_COST")
  }

  const effectiveWorkspaceId = toOptionalObjectId(workspaceId, "workspaceId")
  const referenceObjId = toOptionalObjectId(referenceId, "referenceId")
  const performedByObjId = toOptionalObjectId(performedBy, "performedBy")

  const atomicFilter = {
    _id: productObjId,
    tenantId: cleanTenantId,
    isDeleted: { $ne: true },
  }

  if (delta < 0 && !allowNegative) {
    atomicFilter.stockQty = { $gte: Math.abs(delta) }
  }

  const updatedProduct = await BusinessProduct.findOneAndUpdate(
    atomicFilter,
    { $inc: { stockQty: delta } },
    { new: true },
  ).setOptions({ skipTenantFilter: true })

  if (!updatedProduct) {
    const existing = await BusinessProduct.findOne({
      _id: productObjId,
      tenantId: cleanTenantId,
      isDeleted: { $ne: true },
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id name stockQty")
      .lean()

    if (!existing) {
      throw createInventoryError("Product not found in this tenant", 404, "PRODUCT_NOT_FOUND")
    }

    throw createInventoryError(
      `Insufficient stock for product '${existing.name || existing._id}': available ${existing.stockQty ?? 0}, requested ${Math.abs(delta)}`,
      400,
      "INSUFFICIENT_STOCK",
    )
  }

  const balanceAfter = Number(updatedProduct.stockQty)
  const balanceBefore = balanceAfter - delta
  const reorderLevel = Number(updatedProduct.reorderLevel ?? 5)

  if (
    updatedProduct.trackInventory !== false &&
    balanceAfter > reorderLevel &&
    updatedProduct.lastLowStockAlertAt
  ) {
    await BusinessProduct.updateOne(
      { _id: updatedProduct._id, tenantId: cleanTenantId },
      { $set: { lastLowStockAlertAt: null } },
    ).setOptions({ skipTenantFilter: true })
    updatedProduct.lastLowStockAlertAt = null
  }

  const ledgerEntry = await new StockLedger({
    tenantId: cleanTenantId,
    workspaceId: effectiveWorkspaceId ?? updatedProduct.workspaceId ?? null,
    productId: updatedProduct._id,
    movementType: cleanMovementType,
    quantityDelta: delta,
    balanceBefore,
    balanceAfter,
    unitCost: cleanUnitCost,
    referenceType: cleanRefType,
    referenceId: referenceObjId,
    referenceNumber: typeof referenceNumber === "string" ? referenceNumber.trim() : "",
    notes: typeof notes === "string" ? notes.trim() : "",
    performedBy: performedByObjId,
  }).save({ skipTenantFilter: true })

  return {
    product: updatedProduct,
    ledgerEntry,
  }
}

module.exports = {
  adjustProductStock,
  createInventoryError,
}
