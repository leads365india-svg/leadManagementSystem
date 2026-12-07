const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const dotenv = require("dotenv")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const BusinessProduct = require("../models/BusinessProduct")
const Vendor = require("../models/Vendor")
const StockLedger = require("../models/StockLedger")
const InventoryCounter = require("../models/InventoryCounter")
const { getNextInventoryNumber } = InventoryCounter
const { adjustProductStock } = require("../services/inventoryStockHelper")
const Role = require("../models/Role")
const { SYSTEM_ROLES } = Role
const RolePermission = require("../models/RolePermission")
const { PERMISSION_MODULES, DEFAULT_ACCOUNT_ADMIN_PERMISSIONS, ALLOWED_PERMISSIONS } = RolePermission
const { hasPermission, INVENTORY_PERMISSIONS } = require("../utils/rbacScope")
const { runWithTenantContext } = require("../middleware/tenantContext")
const { backfillInventoryRolePermissions } = require("../scripts/backfillInventoryRolePermissions")

const TS = Date.now()
const TENANT_A = `TEST_INV_P1_A_${TS}`
const TENANT_B = `TEST_INV_P1_B_${TS}`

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
  const filter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  await Promise.all([
    StockLedger.deleteMany(filter).setOptions({ skipTenantFilter: true }),
    InventoryCounter.deleteMany(filter).setOptions({ skipTenantFilter: true }),
    Vendor.deleteMany(filter).setOptions({ skipTenantFilter: true }),
    BusinessProduct.deleteMany(filter).setOptions({ skipTenantFilter: true }),
    Role.deleteMany(filter).setOptions({ skipTenantFilter: true }),
  ])
}

async function runTests() {
  console.log("\n=====================================================================")
  console.log("🚀 VERIFYING INVENTORY PHASE 1: MODELS, COUNTER, ATOMIC STOCK & RBAC")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  try {
    await connectDB()
    await Promise.all([
      BusinessProduct.init(),
      Vendor.init(),
      StockLedger.init(),
      InventoryCounter.init(),
      Role.init(),
    ])

    // Suite 1: BusinessProduct Inventory Extensions & Partial Unique SKU
    await checkAsync("BusinessProduct applies inventory defaults and enforces partial-unique { tenantId, sku }", async () => {
      const p1 = await BusinessProduct.create({
        tenantId: TENANT_A,
        name: "Legacy Widget A",
        type: "PRODUCT",
      })
      const p2 = await BusinessProduct.create({
        tenantId: TENANT_A,
        name: "Legacy Widget B",
        type: "PRODUCT",
      })

      assert.strictEqual(p1.sku, "")
      assert.strictEqual(p2.sku, "")
      assert.strictEqual(p1.gstRate, 18)
      assert.strictEqual(p1.unit, "pcs")
      assert.strictEqual(p1.purchasePrice, 0)
      assert.strictEqual(p1.trackInventory, true)
      assert.strictEqual(p1.stockQty, 0)
      assert.strictEqual(p1.reservedQty, 0)
      assert.strictEqual(p1.reorderLevel, 5)
      assert.strictEqual(p1.preferredVendorId, null)

      const pSkuA = await BusinessProduct.create({
        tenantId: TENANT_A,
        name: "SKU Product Alpha",
        type: "PRODUCT",
        sku: "  sku-alpha-1 ",
        hsnCode: "8471",
        gstRate: 12,
        purchasePrice: 450,
        stockQty: 20,
      })
      assert.strictEqual(pSkuA.sku, "SKU-ALPHA-1")

      // Duplicate SKU in same tenant must fail with 11000
      await assert.rejects(
        () =>
          BusinessProduct.create({
            tenantId: TENANT_A,
            name: "Duplicate SKU Same Tenant",
            type: "PRODUCT",
            sku: "SKU-ALPHA-1",
          }),
        (err) => err && err.code === 11000,
      )

      // Same SKU in Tenant B must succeed
      const pSkuB = await BusinessProduct.create({
        tenantId: TENANT_B,
        name: "SKU Product Beta",
        type: "PRODUCT",
        sku: "SKU-ALPHA-1",
      })
      assert.strictEqual(pSkuB.sku, "SKU-ALPHA-1")

      const prodIndexes = await BusinessProduct.collection.indexes()
      assert(
        prodIndexes.some(
          (idx) =>
            JSON.stringify(idx.key) === JSON.stringify({ tenantId: 1, sku: 1 }) &&
            idx.unique === true &&
            Boolean(idx.partialFilterExpression),
        ),
        "Partial unique { tenantId, sku } index missing on BusinessProduct",
      )
      assert(
        prodIndexes.some(
          (idx) =>
            JSON.stringify(idx.key) ===
            JSON.stringify({ tenantId: 1, trackInventory: 1, stockQty: 1, reorderLevel: 1 }),
        ),
        "Low-stock index missing on BusinessProduct",
      )
    })

    // Suite 2: Vendor Model, Indexes & tenantIsolationPlugin
    await checkAsync("Vendor enforces unique vendorCode, partial-unique gstin, and tenantIsolationPlugin", async () => {
      const v1 = await Vendor.create({
        tenantId: TENANT_A,
        vendorCode: "VND-1001",
        name: "Vendor Without GST One",
        gstin: "",
        address: { line1: "12 MG Road", city: "Bengaluru", state: "KA", pincode: "560001" },
      })
      const v2 = await Vendor.create({
        tenantId: TENANT_A,
        vendorCode: "VND-1002",
        name: "Vendor Without GST Two",
        gstin: "",
      })
      assert.strictEqual(v1.address.country, "India")
      assert.strictEqual(v1.paymentTerms, "Net 30")
      assert.strictEqual(v1.isActive, true)
      assert.strictEqual(v2.gstin, "")

      const vGstA = await Vendor.create({
        tenantId: TENANT_A,
        vendorCode: "VND-1003",
        name: "Registered Supplier A",
        gstin: "29abcde1234f1z5",
      })
      assert.strictEqual(vGstA.gstin, "29ABCDE1234F1Z5")

      // Duplicate vendorCode in same tenant rejected
      await assert.rejects(
        () =>
          Vendor.create({
            tenantId: TENANT_A,
            vendorCode: "VND-1001",
            name: "Dup Code",
          }),
        (err) => err && err.code === 11000,
      )

      // Duplicate non-empty GSTIN in same tenant rejected
      await assert.rejects(
        () =>
          Vendor.create({
            tenantId: TENANT_A,
            vendorCode: "VND-1004",
            name: "Dup GSTIN",
            gstin: "29ABCDE1234F1Z5",
          }),
        (err) => err && err.code === 11000,
      )

      // Same vendorCode and GSTIN in Tenant B allowed
      const vB = await Vendor.create({
        tenantId: TENANT_B,
        vendorCode: "VND-1001",
        name: "Tenant B Supplier",
        gstin: "29ABCDE1234F1Z5",
      })
      assert.strictEqual(vB.tenantId, TENANT_B)

      // Cross-tenant query enforcement via tenantIsolationPlugin
      await runWithTenantContext(TENANT_A, async () => {
        await assert.rejects(
          () => Vendor.findOne({ tenantId: TENANT_B }),
          /Cross-tenant query violation/i,
        )
        const scopedRows = await Vendor.find({})
        assert(scopedRows.length >= 3)
        assert(scopedRows.every((r) => r.tenantId === TENANT_A))
      })

      await assert.rejects(
        () => Vendor.find({}),
        /Tenant context missing/i,
      )
    })

    // Suite 3: Atomic Per-Tenant Multi-Type Sequence Counter
    await checkAsync("Parallel getNextInventoryNumber generates unique sequential VND, PO, SO, INV IDs per tenant", async () => {
      for (const prefix of ["VND", "PO", "SO", "INV"]) {
        const batch = await Promise.all(
          Array.from({ length: 5 }, () => getNextInventoryNumber(TENANT_A, prefix)),
        )
        const expected = [`${prefix}-1001`, `${prefix}-1002`, `${prefix}-1003`, `${prefix}-1004`, `${prefix}-1005`]
        assert.deepStrictEqual([...batch].sort(), expected, `Expected sequential ${prefix} numbers`)
      }

      const tenantBPo1 = await getNextInventoryNumber(TENANT_B, "po")
      assert.strictEqual(tenantBPo1, "PO-1001", "Counter sequence must isolate per tenant")

      await assert.rejects(
        () => getNextInventoryNumber(TENANT_A, "INVALID"),
        /Invalid inventory counter type/i,
      )
    })

    // Suite 4: Concurrency-Safe Stock Adjustment Helper & StockLedger Audit
    await checkAsync("Parallel adjustProductStock prevents overselling (10 - 4 - 4 - 4 => 2 succeed, 1 INSUFFICIENT_STOCK, qty=2)", async () => {
      const stockProd = await BusinessProduct.create({
        tenantId: TENANT_A,
        name: "Concurrency Thermal Printer",
        type: "PRODUCT",
        sku: "PRN-CONC-1",
        stockQty: 10,
      })

      const results = await Promise.allSettled([
        adjustProductStock({
          tenantId: TENANT_A,
          productId: stockProd._id,
          quantityDelta: -4,
          movementType: "sales_order_out",
          referenceType: "sales_order",
          referenceNumber: "SO-1001",
          notes: "Parallel Order 1",
        }),
        adjustProductStock({
          tenantId: TENANT_A,
          productId: stockProd._id,
          quantityDelta: -4,
          movementType: "sales_order_out",
          referenceType: "sales_order",
          referenceNumber: "SO-1002",
          notes: "Parallel Order 2",
        }),
        adjustProductStock({
          tenantId: TENANT_A,
          productId: stockProd._id,
          quantityDelta: -4,
          movementType: "sales_order_out",
          referenceType: "sales_order",
          referenceNumber: "SO-1003",
          notes: "Parallel Order 3",
        }),
      ])

      const fulfilled = results.filter((r) => r.status === "fulfilled")
      const rejected = results.filter((r) => r.status === "rejected")

      assert.strictEqual(fulfilled.length, 2, `Expected 2 fulfilled deductions, got ${fulfilled.length}`)
      assert.strictEqual(rejected.length, 1, `Expected 1 rejected deduction, got ${rejected.length}`)
      assert.strictEqual(rejected[0].reason?.code, "INSUFFICIENT_STOCK")
      assert.strictEqual(rejected[0].reason?.statusCode, 400)

      const updatedProd = await BusinessProduct.findOne({ _id: stockProd._id, tenantId: TENANT_A }).lean()
      assert.strictEqual(updatedProd.stockQty, 2)

      const ledgerRows = await StockLedger.find({
        tenantId: TENANT_A,
        productId: stockProd._id,
      })
        .sort({ balanceAfter: -1 })
        .lean()

      assert.strictEqual(ledgerRows.length, 2)
      assert.strictEqual(ledgerRows[0].balanceBefore, 10)
      assert.strictEqual(ledgerRows[0].balanceAfter, 6)
      assert.strictEqual(ledgerRows[0].quantityDelta, -4)
      assert.strictEqual(ledgerRows[1].balanceBefore, 6)
      assert.strictEqual(ledgerRows[1].balanceAfter, 2)
      assert.strictEqual(ledgerRows[1].quantityDelta, -4)

      // Positive restock and cross-tenant missing product 404 check
      const restocked = await adjustProductStock({
        tenantId: TENANT_A,
        productId: stockProd._id,
        quantityDelta: 5,
        movementType: "purchase_inward",
        unitCost: 300,
        referenceType: "purchase_order",
        referenceNumber: "PO-1001",
      })
      assert.strictEqual(restocked.product.stockQty, 7)
      assert.strictEqual(restocked.ledgerEntry.balanceBefore, 2)
      assert.strictEqual(restocked.ledgerEntry.balanceAfter, 7)

      await assert.rejects(
        () =>
          adjustProductStock({
            tenantId: TENANT_B,
            productId: stockProd._id,
            quantityDelta: -1,
            movementType: "manual_adjustment",
          }),
        (err) => err && err.code === "PRODUCT_NOT_FOUND" && err.statusCode === 404,
      )
    })

    // Suite 5: RBAC Registry, SYSTEM_ROLES & Idempotent Backfill Script
    await checkAsync("Inventory RBAC registry, SYSTEM_ROLES grants & backfillInventoryRolePermissions (--dry-run + idempotence)", async () => {
      const invModule = PERMISSION_MODULES.find((m) => m.module === "Inventory")
      assert(invModule, "Expected Inventory module in PERMISSION_MODULES")
      const moduleKeys = invModule.permissions.map((p) => p.key)

      for (const permKey of INVENTORY_PERMISSIONS) {
        assert(moduleKeys.includes(permKey), `Missing ${permKey} in Inventory module`)
        assert(DEFAULT_ACCOUNT_ADMIN_PERMISSIONS.includes(permKey), `Missing ${permKey} in DEFAULT_ACCOUNT_ADMIN_PERMISSIONS`)
        assert(ALLOWED_PERMISSIONS.includes(permKey), `Missing ${permKey} in ALLOWED_PERMISSIONS`)
      }

      const roleBySlug = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.slug, r]))
      assert(INVENTORY_PERMISSIONS.every((p) => roleBySlug.account_admin.permissions.includes(p)))
      assert(!roleBySlug.manager.permissions.includes("inventory.delete"), "Manager must NOT have inventory.delete")
      assert(
        INVENTORY_PERMISSIONS.filter((p) => p !== "inventory.delete").every((p) =>
          roleBySlug.manager.permissions.includes(p),
        ),
      )
      for (const salesSlug of ["sales_executive", "agent"]) {
        assert(roleBySlug[salesSlug].permissions.includes("inventory.view"))
        assert(roleBySlug[salesSlug].permissions.includes("inventory.sales_orders.manage"))
        assert(roleBySlug[salesSlug].permissions.includes("inventory.invoices.manage"))
        assert(!roleBySlug[salesSlug].permissions.includes("inventory.stock.adjust"))
      }
      for (const readSlug of ["telecaller", "marketing", "viewer"]) {
        assert(roleBySlug[readSlug].permissions.includes("inventory.view"))
        assert(!roleBySlug[readSlug].permissions.includes("inventory.products.manage"))
      }

      assert.strictEqual(
        hasPermission({ role: "manager", permissions: roleBySlug.manager.permissions }, "inventory.stock.adjust"),
        true,
      )
      assert.strictEqual(
        hasPermission({ role: "manager", permissions: roleBySlug.manager.permissions }, "inventory.delete"),
        false,
      )

      // Seed synthetic roles to test dry-run & idempotent backfill
      const [sysAdmin, sysMgr, customizedAgent, customRole] = await Role.create([
        {
          tenantId: TENANT_A,
          name: "Account Admin",
          slug: "account_admin",
          isSystem: true,
          isCustomized: false,
          permissions: ["leads.view", "tickets.view"],
        },
        {
          tenantId: TENANT_A,
          name: "Manager",
          slug: "manager",
          isSystem: true,
          isCustomized: false,
          permissions: ["leads.view.all"],
        },
        {
          tenantId: TENANT_A,
          name: "Agent",
          slug: "agent",
          isSystem: true,
          isCustomized: true,
          permissions: ["leads.view.own"],
        },
        {
          tenantId: TENANT_A,
          name: "Custom Ops",
          slug: "custom_ops",
          isSystem: false,
          isCustomized: false,
          permissions: ["dashboard.view"],
        },
      ])

      const drySummary = await backfillInventoryRolePermissions({
        dryRun: true,
        tenantIds: [TENANT_A],
        includeCeiling: false,
        ceilingOverride: INVENTORY_PERMISSIONS,
      })
      assert.strictEqual(drySummary.rolesUpdated, 2)
      assert.strictEqual(drySummary.rolesSkippedCustom, 1)
      assert.strictEqual(drySummary.rolesSkippedCustomized, 1)

      const adminAfterDry = await Role.findOne({ _id: sysAdmin._id, tenantId: TENANT_A }).lean()
      assert(!adminAfterDry.permissions.includes("inventory.view"), "Dry-run must not mutate DB")

      const applySummary = await backfillInventoryRolePermissions({
        dryRun: false,
        tenantIds: [TENANT_A],
        includeCeiling: false,
        ceilingOverride: INVENTORY_PERMISSIONS,
      })
      assert.strictEqual(applySummary.rolesUpdated, 2)

      const [adminAfterApply, mgrAfterApply, agentAfterApply, customAfterApply] = await Promise.all([
        Role.findOne({ _id: sysAdmin._id, tenantId: TENANT_A }).lean(),
        Role.findOne({ _id: sysMgr._id, tenantId: TENANT_A }).lean(),
        Role.findOne({ _id: customizedAgent._id, tenantId: TENANT_A }).lean(),
        Role.findOne({ _id: customRole._id, tenantId: TENANT_A }).lean(),
      ])

      assert(INVENTORY_PERMISSIONS.every((p) => adminAfterApply.permissions.includes(p)))
      assert(adminAfterApply.permissions.includes("leads.view"))
      assert(!mgrAfterApply.permissions.includes("inventory.delete"))
      assert(mgrAfterApply.permissions.includes("inventory.purchase_orders.manage"))
      assert(!agentAfterApply.permissions.includes("inventory.view"), "Customized role must be preserved")
      assert(!customAfterApply.permissions.includes("inventory.view"), "Custom role must be preserved")

      const secondApply = await backfillInventoryRolePermissions({
        dryRun: false,
        tenantIds: [TENANT_A],
        includeCeiling: false,
        ceilingOverride: INVENTORY_PERMISSIONS,
      })
      assert.strictEqual(secondApply.rolesUpdated, 0, "Backfill must be 100% idempotent")
      assert.strictEqual(secondApply.rolesAlreadyUpToDate, 2)
    })
  } catch (fatalErr) {
    console.error("FATAL INVENTORY PHASE 1 TEST ERROR:", fatalErr)
    failed++
  } finally {
    await cleanupSyntheticTestData()

    const [leftProducts, leftVendors, leftLedgers, leftCounters, leftRoles] = await Promise.all([
      BusinessProduct.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Vendor.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      StockLedger.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      InventoryCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: BusinessProduct=${leftProducts}, Vendor=${leftVendors}, ` +
        `StockLedger=${leftLedgers}, InventoryCounter=${leftCounters}, Role=${leftRoles}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`INVENTORY PHASE 1 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
