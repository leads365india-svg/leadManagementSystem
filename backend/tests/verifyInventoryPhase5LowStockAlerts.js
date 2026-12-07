const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const dotenv = require("dotenv")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const Account = require("../models/Account")
const Role = require("../models/Role")
const User = require("../models/User")
const BusinessProduct = require("../models/BusinessProduct")
const StockLedger = require("../models/StockLedger")
const InventoryCounter = require("../models/InventoryCounter")
const { adjustProductStock } = require("../services/inventoryStockHelper")
const { scanAndNotifyLowStockProducts } = require("../services/inventoryStockAlert.service")
const schedulerService = require("../services/schedulerService")
const pushNotificationService = require("../services/pushNotificationService")

const TS = Date.now()
const TEST_TAG = `inv_p5_${TS}`
const TENANT_A = `TEST_INV_P5_A_${TS}`
const TENANT_B = `TEST_INV_P5_B_${TS}`

let passed = 0
let failed = 0

async function checkAsync(name, fn) {
  try {
    await fn()
    console.log(`  ✅ PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  ❌ FAIL: ${name} -> ${err.stack || err.message}`)
    failed++
  }
}

async function cleanupSyntheticTestData() {
  const tf = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  await Promise.all([
    StockLedger.deleteMany(tf).setOptions({ skipTenantFilter: true }),
    BusinessProduct.deleteMany(tf).setOptions({ skipTenantFilter: true }),
    InventoryCounter.deleteMany(tf).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(tf).setOptions({ skipTenantFilter: true }),
    User.deleteMany({ $or: [tf, { email: { $regex: TEST_TAG } }] }),
    Account.deleteMany({ accountId: { $in: [TENANT_A, TENANT_B] } }),
  ])
  pushNotificationService.clearDispatchedHistory()
}

async function runTests() {
  console.log("\n=====================================================================")
  console.log("🚀 VERIFYING INVENTORY PHASE 5: LOW-STOCK MONITOR & SCHEDULER")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  try {
    await connectDB()
    await Promise.all([BusinessProduct.init(), StockLedger.init(), InventoryCounter.init()])
    pushNotificationService.clearDispatchedHistory()

    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    await Account.create([
      {
        accountId: TENANT_A,
        companyName: `Alert Tenant A ${TEST_TAG}`,
        displayName: "Alert Tenant A",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: `Alert Tenant B ${TEST_TAG}`,
        displayName: "Alert Tenant B",
        adminName: "Admin B",
        adminEmail: `admin_b_${TEST_TAG}@test.local`,
        adminUserId: adminBId,
        status: "active",
      },
    ])

    const [roleAdminA, roleMgrA, roleAdminB] = await Role.create([
      {
        tenantId: TENANT_A,
        name: `AdminRole_${TEST_TAG}`,
        slug: `admin_${TEST_TAG}`,
        permissions: ["inventory.view"],
      },
      {
        tenantId: TENANT_A,
        name: `ManagerRole_${TEST_TAG}`,
        slug: `manager_${TEST_TAG}`,
        permissions: ["inventory.view"],
      },
      {
        tenantId: TENANT_B,
        name: `AdminRoleB_${TEST_TAG}`,
        slug: `admin_b_${TEST_TAG}`,
        permissions: ["inventory.view"],
      },
    ])

    const [adminA, managerA, agentA, adminB] = await User.create([
      {
        _id: adminAId,
        name: "Admin A",
        email: `admin_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: roleAdminA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        name: "Manager A",
        email: `manager_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "manager",
        roleId: roleMgrA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        name: "Agent A",
        email: `agent_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "agent",
        roleId: roleMgrA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        _id: adminBId,
        name: "Admin B",
        email: `admin_b_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: roleAdminB._id,
        tenantId: TENANT_B,
        status: "active",
      },
    ])

    const [prodLow, prodAtReorder, prodHealthy, prodUntracked, prodLowB] =
      await BusinessProduct.insertMany([
        {
          tenantId: TENANT_A,
          name: `Scanner Low ${TEST_TAG}`,
          sku: `P5-LOW-${TS}`,
          trackInventory: true,
          stockQty: 2,
          reorderLevel: 5,
          purchasePrice: 500,
        },
        {
          tenantId: TENANT_A,
          name: `Printer Equal Reorder ${TEST_TAG}`,
          sku: `P5-EQ-${TS}`,
          trackInventory: true,
          stockQty: 5,
          reorderLevel: 5,
          purchasePrice: 900,
        },
        {
          tenantId: TENANT_A,
          name: `Cable Healthy ${TEST_TAG}`,
          sku: `P5-OK-${TS}`,
          trackInventory: true,
          stockQty: 20,
          reorderLevel: 5,
          purchasePrice: 100,
        },
        {
          tenantId: TENANT_A,
          name: `Install Untracked ${TEST_TAG}`,
          sku: `P5-UT-${TS}`,
          trackInventory: false,
          stockQty: 0,
          reorderLevel: 5,
          purchasePrice: 0,
        },
        {
          tenantId: TENANT_B,
          name: `Tenant B Low ${TEST_TAG}`,
          sku: `P5-BLOW-${TS}`,
          trackInventory: true,
          stockQty: 0,
          reorderLevel: 3,
          purchasePrice: 400,
        },
      ])

    await checkAsync(
      "scanAndNotifyLowStockProducts detects stockQty <= reorderLevel, skips healthy/untracked, notifies admin/manager only, sets lastLowStockAlertAt",
      async () => {
        const now = new Date()
        const res = await scanAndNotifyLowStockProducts({
          now,
          batchSize: 100,
          cooldownHours: 24,
          tenantId: [TENANT_A, TENANT_B],
        })

        assert.strictEqual(res.scanned, 3)
        assert.strictEqual(res.alertedCount, 3)
        assert.ok(res.productIds.includes(prodLow._id.toString()))
        assert.ok(res.productIds.includes(prodAtReorder._id.toString()))
        assert.ok(res.productIds.includes(prodLowB._id.toString()))
        assert.ok(!res.productIds.includes(prodHealthy._id.toString()))
        assert.ok(!res.productIds.includes(prodUntracked._id.toString()))

        const [freshLow, freshHealthy, freshUntracked] = await Promise.all([
          BusinessProduct.findById(prodLow._id).setOptions({ skipTenantFilter: true }).lean(),
          BusinessProduct.findById(prodHealthy._id).setOptions({ skipTenantFilter: true }).lean(),
          BusinessProduct.findById(prodUntracked._id).setOptions({ skipTenantFilter: true }).lean(),
        ])
        assert.ok(freshLow.lastLowStockAlertAt instanceof Date, "lastLowStockAlertAt must be set")
        assert.strictEqual(freshHealthy.lastLowStockAlertAt || null, null)
        assert.strictEqual(freshUntracked.lastLowStockAlertAt || null, null)

        const history = pushNotificationService.getDispatchedHistory()
        const adminANotif = history.find(
          (h) => h.type === "INVENTORY_LOW_STOCK" && h.agentId === adminA._id.toString(),
        )
        const managerANotif = history.find(
          (h) => h.type === "INVENTORY_LOW_STOCK" && h.agentId === managerA._id.toString(),
        )
        const agentANotif = history.find(
          (h) => h.type === "INVENTORY_LOW_STOCK" && h.agentId === agentA._id.toString(),
        )
        const adminBNotif = history.find(
          (h) => h.type === "INVENTORY_LOW_STOCK" && h.agentId === adminB._id.toString(),
        )

        assert.ok(adminANotif, "Account Admin A should receive low-stock notification")
        assert.ok(managerANotif, "Manager A should receive low-stock notification")
        assert.strictEqual(agentANotif, undefined, "Regular agent should not receive admin low-stock alert")
        assert.ok(adminBNotif, "Tenant B Admin should receive isolated Tenant B alert")
        assert.strictEqual(adminANotif.count, 2)
        assert.strictEqual(adminBNotif.count, 1)
        assert.ok(
          adminANotif.payload.notification.title.includes(
            "Low Stock Alert: 2 product(s) at or below reorder level",
          ),
        )
      },
    )

    await checkAsync(
      "Immediate second scan within 24h cooldown is 100% idempotent (alertedCount: 0)",
      async () => {
        pushNotificationService.clearDispatchedHistory()
        const res2 = await scanAndNotifyLowStockProducts({
          now: new Date(),
          batchSize: 100,
          cooldownHours: 24,
          tenantId: [TENANT_A, TENANT_B],
        })
        assert.strictEqual(res2.scanned, 0)
        assert.strictEqual(res2.alertedCount, 0)
        assert.strictEqual(res2.productIds.length, 0)
        assert.strictEqual(pushNotificationService.getDispatchedHistory().length, 0)
      },
    )

    await checkAsync(
      "Restocking above reorderLevel via adjustProductStock resets lastLowStockAlertAt = null, re-enabling alerts on future dip",
      async () => {
        // Restock prodLow from 2 -> 10 (> reorderLevel 5)
        const restock = await adjustProductStock({
          tenantId: TENANT_A,
          productId: prodLow._id,
          quantityDelta: 8,
          movementType: "purchase_inward",
          unitCost: 500,
          referenceType: "manual",
          notes: "Restock above reorder level",
        })
        assert.strictEqual(restock.product.stockQty, 10)
        assert.strictEqual(restock.product.lastLowStockAlertAt, null)

        // Dip prodLow back down 10 -> 1 (<= reorderLevel 5)
        await adjustProductStock({
          tenantId: TENANT_A,
          productId: prodLow._id,
          quantityDelta: -9,
          movementType: "sales_order_out",
          unitCost: 500,
          referenceType: "manual",
          notes: "Sold down below reorder level again",
        })

        pushNotificationService.clearDispatchedHistory()
        const res3 = await scanAndNotifyLowStockProducts({
          now: new Date(),
          batchSize: 100,
          cooldownHours: 24,
          tenantId: [TENANT_A],
        })
        assert.strictEqual(res3.alertedCount, 1)
        assert.deepStrictEqual(res3.productIds, [prodLow._id.toString()])
      },
    )

    await checkAsync(
      "Scheduler registers hourly 'inventory-low-stock-scan' ('inventory.low_stock_scan')",
      async () => {
        const schedules = schedulerService.getSchedules()
        const invSchedule = schedules.find((s) => s.id === "inventory-low-stock-scan")
        assert.ok(invSchedule, "Expected inventory-low-stock-scan registered in schedulerService")
        assert.strictEqual(invSchedule.name, "inventory.low_stock_scan")
        assert.strictEqual(invSchedule.intervalMs, 60 * 60 * 1000)
        assert.strictEqual(invSchedule.payload?.batchSize, 100)
      },
    )
  } finally {
    await cleanupSyntheticTestData().catch((err) => {
      console.error("Cleanup warning:", err.message)
    })

    const tf = { tenantId: { $in: [TENANT_A, TENANT_B] } }
    const leftover = await Promise.all([
      BusinessProduct.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      StockLedger.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      InventoryCounter.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      Role.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ $or: [tf, { email: { $regex: TEST_TAG } }] }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: BusinessProduct=${leftover[0]}, StockLedger=${leftover[1]}, InventoryCounter=${leftover[2]}, Role=${leftover[3]}, User=${leftover[4]}, Account=${leftover[5]}`,
    )

    if (leftover.some((n) => n !== 0)) {
      console.error("❌ Leftover synthetic documents detected!")
      failed++
    }

    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }
  }

  console.log("\n=====================================================================")
  console.log(`INVENTORY PHASE 5 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
  console.log("=====================================================================\n")
  process.exit(failed > 0 ? 1 : 0)
}

runTests()
