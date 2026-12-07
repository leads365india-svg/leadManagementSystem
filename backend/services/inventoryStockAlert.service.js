const BusinessProduct = require("../models/BusinessProduct")
const User = require("../models/User")
const pushNotificationService = require("./pushNotificationService")

let isRunning = false

function buildLowStockEligibilityFilter(cutoffDate, tenantId = null) {
  const filter = {
    isDeleted: { $ne: true },
    isArchived: { $ne: true },
    status: { $ne: "archived" },
    trackInventory: true,
    stockQty: { $type: "number" },
    reorderLevel: { $gt: 0 },
    $expr: { $lte: ["$stockQty", "$reorderLevel"] },
    $or: [
      { lastLowStockAlertAt: null },
      { lastLowStockAlertAt: { $exists: false } },
      { lastLowStockAlertAt: { $lte: cutoffDate } },
    ],
  }

  if (Array.isArray(tenantId) && tenantId.length > 0) {
    filter.tenantId = { $in: tenantId.map((t) => String(t).trim()).filter(Boolean) }
  } else if (typeof tenantId === "string" && tenantId.trim()) {
    filter.tenantId = tenantId.trim()
  }

  return filter
}

async function dispatchTenantLowStockNotifications(tenantId, products) {
  try {
    if (!tenantId || !Array.isArray(products) || products.length === 0) return

    const recipients = await User.find({
      tenantId,
      role: { $in: ["account_admin", "manager"] },
      status: "active",
      isActive: { $ne: false },
    })
      .select("_id name email role")
      .lean()

    if (!recipients || recipients.length === 0) return

    await Promise.all(
      recipients.map((recipient) =>
        pushNotificationService.sendLowStockAlertNotification({
          products,
          agentId: recipient._id.toString(),
          tenantId,
        }),
      ),
    )
  } catch (err) {
    console.warn(
      `[InventoryStockAlert] Non-fatal notification failure for tenant ${tenantId}:`,
      err.message,
    )
  }
}

/**
 * Bounded batch scanner for products at or below reorderLevel.
 * Atomically claims rows via lastLowStockAlertAt cooldown so concurrent workers never double-notify.
 */
async function scanAndNotifyLowStockProducts({
  now = new Date(),
  batchSize = 100,
  cooldownHours = 24,
  tenantId = null,
} = {}) {
  if (isRunning) {
    return {
      skipped: true,
      reason: "Low-stock scan already in progress",
      scanned: 0,
      alertedCount: 0,
      productIds: [],
    }
  }

  isRunning = true
  const scanNow = now instanceof Date ? now : new Date(now)
  const effectiveBatchSize = Math.min(Math.max(1, Number(batchSize) || 100), 200)
  const effectiveCooldownHours = Math.max(0.01, Number(cooldownHours) || 24)
  const cutoffDate = new Date(scanNow.getTime() - effectiveCooldownHours * 60 * 60 * 1000)

  const alertedProductIds = []
  let scannedCount = 0

  try {
    const eligibilityFilter = buildLowStockEligibilityFilter(cutoffDate, tenantId)

    const candidates = await BusinessProduct.find(eligibilityFilter)
      .setOptions({ skipTenantFilter: true })
      .select("_id")
      .sort({ stockQty: 1, updatedAt: 1 })
      .limit(effectiveBatchSize)
      .lean()

    scannedCount = candidates.length
    if (candidates.length === 0) {
      return {
        scanned: 0,
        alertedCount: 0,
        productIds: [],
      }
    }

    const groupedByTenant = new Map()

    for (const candidate of candidates) {
      const claimed = await BusinessProduct.findOneAndUpdate(
        {
          _id: candidate._id,
          ...buildLowStockEligibilityFilter(cutoffDate, tenantId),
        },
        {
          $set: { lastLowStockAlertAt: scanNow },
        },
        { new: true },
      )
        .setOptions({ skipTenantFilter: true })
        .select("_id tenantId name sku stockQty reorderLevel unit")
        .lean()

      if (!claimed) continue

      alertedProductIds.push(claimed._id.toString())
      const tId = String(claimed.tenantId || "").trim()
      if (!tId) continue
      if (!groupedByTenant.has(tId)) {
        groupedByTenant.set(tId, [])
      }
      groupedByTenant.get(tId).push(claimed)
    }

    for (const [tenantId, products] of groupedByTenant.entries()) {
      await dispatchTenantLowStockNotifications(tenantId, products)
    }

    return {
      scanned: scannedCount,
      alertedCount: alertedProductIds.length,
      productIds: alertedProductIds,
    }
  } finally {
    isRunning = false
  }
}

module.exports = {
  scanAndNotifyLowStockProducts,
}
