const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const dotenv = require("dotenv")
const request = require("supertest")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const app = require("../start")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const RolePermission = require("../models/RolePermission")
const BusinessProduct = require("../models/BusinessProduct")
const Vendor = require("../models/Vendor")
const PurchaseOrder = require("../models/PurchaseOrder")
const StockLedger = require("../models/StockLedger")
const InventoryCounter = require("../models/InventoryCounter")
const AuditLog = require("../models/AuditLog")
const { INVENTORY_PERMISSIONS } = require("../utils/rbacScope")
const {
  getJwtSecret,
  invalidatePermissionCache,
  invalidateTenantRoleCache,
} = require("../middleware/authMiddleware")

const TS = Date.now()
const TEST_TAG = `inv_p2_${TS}`
const TENANT_A = `TEST_INV_P2_A_${TS}`
const TENANT_B = `TEST_INV_P2_B_${TS}`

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

function signToken(userDoc) {
  return jwt.sign(
    {
      id: userDoc._id.toString(),
      _id: userDoc._id.toString(),
      userId: userDoc._id.toString(),
      tenantId: userDoc.tenantId,
      role: userDoc.role,
      roleId: userDoc.roleId ? userDoc.roleId.toString() : null,
      email: userDoc.email,
      tokenVersion: userDoc.tokenVersion || 1,
    },
    getJwtSecret(),
    { expiresIn: "1h" },
  )
}

async function cleanupSyntheticTestData() {
  const tenantFilter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  await Promise.all([
    StockLedger.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    PurchaseOrder.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    InventoryCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Vendor.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    BusinessProduct.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    AuditLog.collection.deleteMany(tenantFilter),
    Role.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    User.deleteMany({
      $or: [tenantFilter, { email: { $regex: TEST_TAG } }],
    }),
    Account.deleteMany({ accountId: { $in: [TENANT_A, TENANT_B] } }),
  ])
}

async function runTests() {
  console.log("\n=====================================================================")
  console.log("🚀 VERIFYING INVENTORY PHASE 2: CATALOG, VENDORS, PO INWARD & RBAC")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  const origRolePermFindOne = RolePermission.findOne
  let ceilingPatched = false

  try {
    await connectDB()
    await Promise.all([
      BusinessProduct.init(),
      Vendor.init(),
      PurchaseOrder.init(),
      StockLedger.init(),
      InventoryCounter.init(),
    ])

    // Read-only in-memory ceiling augmentation for account_admin in test run
    RolePermission.findOne = function (query, ...rest) {
      const realQuery = origRolePermFindOne.call(this, query, ...rest)
      if (!query || query.targetRole !== "account_admin") {
        return realQuery
      }
      const augment = (doc) => {
        if (!doc) return doc
        const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
        plain.permissions = Array.from(new Set([...(plain.permissions || []), ...INVENTORY_PERMISSIONS]))
        return plain
      }
      return {
        lean: async () => augment(await realQuery.lean()),
        then: (resolve, reject) => realQuery.then((doc) => augment(doc)).then(resolve, reject),
      }
    }
    ceilingPatched = true
    invalidatePermissionCache()
    invalidateTenantRoleCache()

    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    await Account.create([
      {
        accountId: TENANT_A,
        companyName: `Inv Tenant A ${TEST_TAG}`,
        displayName: "Inv Tenant A",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: `Inv Tenant B ${TEST_TAG}`,
        displayName: "Inv Tenant B",
        adminName: "Admin B",
        adminEmail: `admin_b_${TEST_TAG}@test.local`,
        adminUserId: adminBId,
        status: "active",
      },
    ])

    const [adminRoleA, viewerRoleA, adminRoleB] = await Role.create([
      {
        tenantId: TENANT_A,
        name: `AccountAdmin_${TEST_TAG}`,
        slug: "account_admin",
        isSystem: true,
        permissions: [...INVENTORY_PERMISSIONS],
      },
      {
        tenantId: TENANT_A,
        name: `Viewer_${TEST_TAG}`,
        slug: "viewer",
        isSystem: true,
        permissions: ["inventory.view"],
      },
      {
        tenantId: TENANT_B,
        name: `AccountAdminB_${TEST_TAG}`,
        slug: "account_admin",
        isSystem: true,
        permissions: [...INVENTORY_PERMISSIONS],
      },
    ])

    const [adminA, viewerA, adminB] = await User.create([
      {
        _id: adminAId,
        name: "Admin Alpha",
        email: `admin_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: adminRoleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        name: "Viewer Victor",
        email: `viewer_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "viewer",
        roleId: viewerRoleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        _id: adminBId,
        name: "Admin Beta",
        email: `admin_b_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: adminRoleB._id,
        tenantId: TENANT_B,
        status: "active",
      },
    ])

    const tokenAdminA = signToken(adminA)
    const tokenViewerA = signToken(viewerA)
    const tokenAdminB = signToken(adminB)

    let prod1Id = null
    let vendor1Id = null
    let po1Id = null
    let po1Item1Id = null
    let deletableVendorId = null

    await checkAsync("Product create with openingStock=5, PATCH ignores stockQty, adjust-stock -2 => stockQty=3", async () => {
      const createRes = await request(app)
        .post("/api/inventory/products")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          name: "Laser Barcode Scanner",
          sku: "LSR-2026",
          hsnCode: "847160",
          gstRate: 18,
          unit: "pcs",
          purchasePrice: 400,
          price: { amount: 750, currency: "INR", billingCycle: "one-time" },
          reorderLevel: 5,
          openingStock: 5,
        })

      assert.strictEqual(createRes.status, 201, `Expected 201, got ${createRes.status}: ${JSON.stringify(createRes.body)}`)
      assert.strictEqual(createRes.body.data.stockQty, 5)
      assert.strictEqual(createRes.body.data.sku, "LSR-2026")
      prod1Id = createRes.body.data.id

      // Verify initial opening_stock ledger entry
      const ledger1 = await StockLedger.find({ tenantId: TENANT_A, productId: prod1Id }).lean()
      assert.strictEqual(ledger1.length, 1)
      assert.strictEqual(ledger1[0].movementType, "opening_stock")
      assert.strictEqual(ledger1[0].balanceBefore, 0)
      assert.strictEqual(ledger1[0].balanceAfter, 5)

      // PATCH must NOT overwrite stockQty directly
      const patchRes = await request(app)
        .patch(`/api/inventory/products/${prod1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          name: "Laser Barcode Scanner Pro",
          stockQty: 999,
        })
      assert.strictEqual(patchRes.status, 200)
      assert.strictEqual(patchRes.body.data.name, "Laser Barcode Scanner Pro")
      assert.strictEqual(patchRes.body.data.stockQty, 5, "PATCH must not directly mutate stockQty")

      // Manual stock write-off (-2) -> stockQty === 3
      const adjRes = await request(app)
        .post(`/api/inventory/products/${prod1Id}/adjust-stock`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          quantityDelta: -2,
          movementType: "damage_writeoff",
          notes: "Cracked housing in transit",
        })
      assert.strictEqual(adjRes.status, 200)
      assert.strictEqual(adjRes.body.data.product.stockQty, 3)
      assert.strictEqual(adjRes.body.data.ledgerEntry.balanceBefore, 5)
      assert.strictEqual(adjRes.body.data.ledgerEntry.balanceAfter, 3)

      // Oversell / insufficient manual adjustment returns 400
      const failAdj = await request(app)
        .post(`/api/inventory/products/${prod1Id}/adjust-stock`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          quantityDelta: -50,
          movementType: "manual_adjustment",
        })
      assert.strictEqual(failAdj.status, 400)
      assert.strictEqual(failAdj.body.code, "INSUFFICIENT_STOCK")
    })

    await checkAsync("Vendor VND-1001, PO-1001 server totals, partial receipt (+4 -> 7) & parallel duplicate race (+6 => 13)", async () => {
      const vndRes = await request(app)
        .post("/api/inventory/vendors")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          name: "Apex Hardware Distributors",
          contactPerson: "Suresh Mehta",
          phone: "+919820012345",
          email: "orders@apexhw.example.com",
          gstin: "27AABCU9603R1ZM",
          paymentTerms: "Net 15",
        })
      assert.strictEqual(vndRes.status, 201)
      assert.strictEqual(vndRes.body.data.vendorCode, "VND-1001")
      vendor1Id = vndRes.body.data.id

      const vnd2Res = await request(app)
        .post("/api/inventory/vendors")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ name: "Backup Temp Supplier" })
      assert.strictEqual(vnd2Res.status, 201)
      deletableVendorId = vnd2Res.body.data.id

      // Create PO-1001 directly in "ordered" status for 10 units @ 500 + 18% GST => 5900
      const poRes = await request(app)
        .post("/api/inventory/purchase-orders")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          vendorId: vendor1Id,
          status: "ordered",
          subtotal: 1, // Should be ignored by server-side computation
          grandTotal: 1,
          items: [
            {
              productId: prod1Id,
              orderedQty: 10,
              unitCost: 500,
              gstRate: 18,
            },
          ],
        })
      assert.strictEqual(poRes.status, 201, `Expected 201 for PO create, got ${poRes.status}: ${JSON.stringify(poRes.body)}`)
      assert.strictEqual(poRes.body.data.poNumber, "PO-1001")
      assert.strictEqual(poRes.body.data.status, "ordered")
      assert.strictEqual(poRes.body.data.subtotal, 5000)
      assert.strictEqual(poRes.body.data.taxTotal, 900)
      assert.strictEqual(poRes.body.data.grandTotal, 5900)
      assert.strictEqual(poRes.body.data.vendorSnapshot.name, "Apex Hardware Distributors")
      po1Id = poRes.body.data.id
      po1Item1Id = poRes.body.data.items[0].id
      assert(po1Item1Id, "Expected PO line item _id")

      // Partial receipt: 4 units -> partially_received, stockQty: 3 -> 7
      const partialRes = await request(app)
        .post(`/api/inventory/purchase-orders/${po1Id}/receive`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          items: [{ itemId: po1Item1Id, receiveQty: 4 }],
          vendorBillNumber: "BILL-A-101",
        })
      assert.strictEqual(partialRes.status, 200)
      assert.strictEqual(partialRes.body.data.purchaseOrder.status, "partially_received")
      assert.strictEqual(partialRes.body.data.purchaseOrder.items[0].receivedQty, 4)

      const prodAfterPartial = await BusinessProduct.findById(prod1Id).lean()
      assert.strictEqual(prodAfterPartial.stockQty, 7)
      assert.strictEqual(prodAfterPartial.purchasePrice, 500)

      // Cannot cancel partially_received PO
      const cancelFail = await request(app)
        .patch(`/api/inventory/purchase-orders/${po1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ status: "cancelled" })
      assert.strictEqual(cancelFail.status, 400)

      // Two parallel final receipts for remaining 6 units -> ONLY ONE succeeds, stockQty === 13
      const [recA, recB] = await Promise.all([
        request(app)
          .post(`/api/inventory/purchase-orders/${po1Id}/receive`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({ items: [{ itemId: po1Item1Id, receiveQty: 6 }] }),
        request(app)
          .post(`/api/inventory/purchase-orders/${po1Id}/receive`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({ items: [{ itemId: po1Item1Id, receiveQty: 6 }] }),
      ])

      const statuses = [recA.status, recB.status].sort()
      assert.strictEqual(statuses[0], 200, `Expected one parallel receipt 200, got [${recA.status}, ${recB.status}]`)
      assert(
        statuses[1] === 400 || statuses[1] === 409,
        `Expected duplicate parallel receipt rejected (400/409), got ${statuses[1]}`,
      )

      const finalProd = await BusinessProduct.findById(prod1Id).lean()
      assert.strictEqual(finalProd.stockQty, 13, "Final stockQty must equal 13 with zero double-add")

      const finalPo = await PurchaseOrder.findById(po1Id).lean()
      assert.strictEqual(finalPo.status, "received")
      assert.strictEqual(finalPo.items[0].receivedQty, 10)
    })

    await checkAsync("GET /api/inventory/stats & GET /api/inventory/products/:id/ledger return exact counts and timeline", async () => {
      // Seed low-stock (stockQty=2, reorderLevel=5, purchasePrice=100) and out-of-stock (stockQty=0) + 1 draft PO
      await request(app)
        .post("/api/inventory/products")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          name: "USB Thermal Roll",
          sku: "ROLL-LOW",
          purchasePrice: 100,
          reorderLevel: 5,
          openingStock: 2,
        })
      const zeroProdRes = await request(app)
        .post("/api/inventory/products")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          name: "Thermal Printhead",
          sku: "HEAD-ZERO",
          purchasePrice: 50,
          reorderLevel: 5,
          openingStock: 0,
        })
      const draftPoRes = await request(app)
        .post("/api/inventory/purchase-orders")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          vendorId: vendor1Id,
          status: "draft",
          items: [{ productId: zeroProdRes.body.data.id, orderedQty: 5, unitCost: 50 }],
        })
      assert.strictEqual(draftPoRes.status, 201)

      const statsRes = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(statsRes.status, 200)
      assert.strictEqual(statsRes.body.data.totalProducts, 3)
      assert.strictEqual(statsRes.body.data.lowStockCount, 1)
      assert.strictEqual(statsRes.body.data.outOfStockCount, 1)
      assert.strictEqual(statsRes.body.data.totalStockValue, 13 * 500 + 2 * 100 + 0 * 50) // 6700
      assert.strictEqual(statsRes.body.data.activeVendors, 2)
      assert.strictEqual(statsRes.body.data.openPurchaseOrders, 1)

      // Low-stock filter query
      const lowFilterRes = await request(app)
        .get("/api/inventory/products?lowStockOnly=true")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(lowFilterRes.status, 200)
      assert.strictEqual(lowFilterRes.body.items.length, 1)
      assert.strictEqual(lowFilterRes.body.items[0].sku, "ROLL-LOW")

      // Chronological stock ledger
      const ledgerRes = await request(app)
        .get(`/api/inventory/products/${prod1Id}/ledger`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(ledgerRes.status, 200)
      assert.strictEqual(ledgerRes.body.items.length, 4) // +6, +4, -2, +5
      assert.strictEqual(ledgerRes.body.items[0].movementType, "purchase_inward")
      assert.strictEqual(ledgerRes.body.items[0].balanceAfter, 13)
      assert.strictEqual(ledgerRes.body.items[3].movementType, "opening_stock")
      assert.strictEqual(ledgerRes.body.items[3].balanceAfter, 5)
    })

    await checkAsync("RBAC restricts Viewer (403 on mutations), soft-delete hides Vendor, & cross-tenant access is blocked", async () => {
      // Unauthenticated -> 401
      const unauthRes = await request(app).get("/api/inventory/stats")
      assert.strictEqual(unauthRes.status, 401)

      // Viewer read allowed (200)
      const vStats = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tokenViewerA}`)
      assert.strictEqual(vStats.status, 200)

      // Viewer mutations blocked (403)
      const vProdPost = await request(app)
        .post("/api/inventory/products")
        .set("Authorization", `Bearer ${tokenViewerA}`)
        .send({ name: "Forbidden Product" })
      assert.strictEqual(vProdPost.status, 403)

      const vAdjPost = await request(app)
        .post(`/api/inventory/products/${prod1Id}/adjust-stock`)
        .set("Authorization", `Bearer ${tokenViewerA}`)
        .send({ quantityDelta: 1, movementType: "manual_adjustment" })
      assert.strictEqual(vAdjPost.status, 403)

      const vPoRec = await request(app)
        .post(`/api/inventory/purchase-orders/${po1Id}/receive`)
        .set("Authorization", `Bearer ${tokenViewerA}`)
        .send({ receiveAll: true })
      assert.strictEqual(vPoRec.status, 403)

      const vDelVnd = await request(app)
        .delete(`/api/inventory/vendors/${deletableVendorId}`)
        .set("Authorization", `Bearer ${tokenViewerA}`)
      assert.strictEqual(vDelVnd.status, 403)

      // Admin soft-deletes second vendor -> hidden from list
      const adminDelVnd = await request(app)
        .delete(`/api/inventory/vendors/${deletableVendorId}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(adminDelVnd.status, 200)

      const listVndAfterDel = await request(app)
        .get("/api/inventory/vendors")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(listVndAfterDel.status, 200)
      assert(!listVndAfterDel.body.items.some((v) => v.id === deletableVendorId))

      // Cross-tenant isolation: Tenant B blocked from Tenant A products, vendors, POs
      const [bProdGet, bProdPatch, bPoGet, bPoRec, bVndPatch, bProdList] = await Promise.all([
        request(app)
          .get(`/api/inventory/products/${prod1Id}/ledger`)
          .set("Authorization", `Bearer ${tokenAdminB}`),
        request(app)
          .patch(`/api/inventory/products/${prod1Id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
          .send({ name: "Cross Tenant Hack" }),
        request(app)
          .get(`/api/inventory/purchase-orders/${po1Id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`),
        request(app)
          .post(`/api/inventory/purchase-orders/${po1Id}/receive`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
          .send({ receiveAll: true }),
        request(app)
          .patch(`/api/inventory/vendors/${vendor1Id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
          .send({ name: "Cross Tenant Vendor" }),
        request(app)
          .get("/api/inventory/products")
          .set("Authorization", `Bearer ${tokenAdminB}`),
      ])

      assert.strictEqual(bProdGet.status, 404)
      assert.strictEqual(bProdPatch.status, 404)
      assert.strictEqual(bPoGet.status, 404)
      assert.strictEqual(bPoRec.status, 404)
      assert.strictEqual(bVndPatch.status, 404)
      assert.strictEqual(bProdList.status, 200)
      assert.strictEqual(bProdList.body.items.length, 0)
    })
  } catch (fatalErr) {
    console.error("FATAL INVENTORY PHASE 2 TEST ERROR:", fatalErr)
    failed++
  } finally {
    if (ceilingPatched) {
      RolePermission.findOne = origRolePermFindOne
      invalidatePermissionCache()
      invalidateTenantRoleCache(TENANT_A)
      invalidateTenantRoleCache(TENANT_B)
    }

    await cleanupSyntheticTestData()

    const [
      leftProducts,
      leftVendors,
      leftPos,
      leftLedgers,
      leftCounters,
      leftAudits,
      leftRoles,
      leftUsers,
      leftAccounts,
    ] = await Promise.all([
      BusinessProduct.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Vendor.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      PurchaseOrder.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      StockLedger.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      InventoryCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      AuditLog.collection.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: BusinessProduct=${leftProducts}, Vendor=${leftVendors}, PurchaseOrder=${leftPos}, ` +
        `StockLedger=${leftLedgers}, InventoryCounter=${leftCounters}, AuditLog=${leftAudits}, Role=${leftRoles}, ` +
        `User=${leftUsers}, Account=${leftAccounts}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`INVENTORY PHASE 2 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
