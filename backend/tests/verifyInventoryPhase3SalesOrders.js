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
const Lead = require("../models/Lead")
const Quotation = require("../models/Quotation")
const BusinessProduct = require("../models/BusinessProduct")
const SalesOrder = require("../models/SalesOrder")
const StockLedger = require("../models/StockLedger")
const InventoryCounter = require("../models/InventoryCounter")
const { Activity } = require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const { INVENTORY_PERMISSIONS } = require("../utils/rbacScope")
const {
  getJwtSecret,
  invalidatePermissionCache,
  invalidateTenantRoleCache,
} = require("../middleware/authMiddleware")

const TS = Date.now()
const TEST_TAG = `inv_p3_${TS}`
const TENANT_A = `TEST_INV_P3_A_${TS}`
const TENANT_B = `TEST_INV_P3_B_${TS}`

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
    SalesOrder.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    InventoryCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    BusinessProduct.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Quotation.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Activity.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Lead.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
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
  console.log("🚀 VERIFYING INVENTORY PHASE 3: SALES ORDERS, QUOTATION CONV & ROLLBACK")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  const origRolePermFindOne = RolePermission.findOne
  let ceilingPatched = false

  try {
    await connectDB()
    await Promise.all([
      BusinessProduct.init(),
      SalesOrder.init(),
      StockLedger.init(),
      InventoryCounter.init(),
    ])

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
        companyName: `SO Tenant A ${TEST_TAG}`,
        displayName: "SO Tenant A",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: `SO Tenant B ${TEST_TAG}`,
        displayName: "SO Tenant B",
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

    const leadA = await new Lead({
      tenantId: TENANT_A,
      name: "Kiran Enterprises",
      phone: "+919820111222",
      phoneNormalized: "+919820111222",
      email: "kiran@enterprises.example.com",
      company: "Kiran Enterprises Pvt Ltd",
      status: "Proposal Sent",
    }).save({ skipTenantFilter: true })

    const quotA = await new Quotation({
      tenantId: TENANT_A,
      leadId: leadA._id,
      fileName: `quote_${TEST_TAG}.pdf`,
      originalName: `Quote_${TEST_TAG}.pdf`,
      fileId: `gridfs_${TEST_TAG}`,
      fileSize: 4096,
      status: "sent",
    }).save({ skipTenantFilter: true })

    // Seed products: prod1 (stock 10), prodRollbackA (stock 10), prodRollbackB (stock 1)
    const prod1Res = await request(app)
      .post("/api/inventory/products")
      .set("Authorization", `Bearer ${tokenAdminA}`)
      .send({
        name: "POS Receipt Printer",
        sku: "POS-PRN-10",
        purchasePrice: 1200,
        price: 2000,
        gstRate: 18,
        openingStock: 10,
      })
    assert.strictEqual(prod1Res.status, 201)
    const prod1Id = prod1Res.body.data.id

    const prodARes = await request(app)
      .post("/api/inventory/products")
      .set("Authorization", `Bearer ${tokenAdminA}`)
      .send({
        name: "Barcode Label Roll",
        sku: "LBL-A-10",
        purchasePrice: 100,
        price: 250,
        gstRate: 12,
        openingStock: 10,
      })
    const prodBRes = await request(app)
      .post("/api/inventory/products")
      .set("Authorization", `Bearer ${tokenAdminA}`)
      .send({
        name: "RFID Antenna Module",
        sku: "RFID-B-01",
        purchasePrice: 500,
        price: 900,
        gstRate: 18,
        openingStock: 1,
      })
    const prodAId = prodARes.body.data.id
    const prodBId = prodBRes.body.data.id

    let so1Id = null

    await checkAsync("Convert Quotation to SO-1001 (draft, stock untouched) and block duplicate conversion (409)", async () => {
      const convRes = await request(app)
        .post(`/api/inventory/sales-orders/from-quotation/${quotA._id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          items: [
            {
              productId: prod1Id,
              qty: 3,
              unitPrice: 2000,
              gstRate: 18,
            },
          ],
          shippingCharges: 100,
        })

      assert.strictEqual(convRes.status, 201, `Expected 201, got ${convRes.status}: ${JSON.stringify(convRes.body)}`)
      const so = convRes.body.data
      so1Id = so.id
      assert.strictEqual(so.soNumber, "SO-1001")
      assert.strictEqual(so.status, "draft")
      assert.strictEqual(so.stockDeducted, false)
      assert.strictEqual(so.subtotal, 6000)
      assert.strictEqual(so.taxTotal, 1080)
      assert.strictEqual(so.grandTotal, 7180)
      assert.strictEqual(so.leadId?.id, leadA._id.toString())
      assert.strictEqual(so.customerSnapshot?.name, "Kiran Enterprises")

      // Product stock remains 10 while draft
      const prodDb = await BusinessProduct.findById(prod1Id).lean()
      assert.strictEqual(prodDb.stockQty, 10)

      // Duplicate conversion rejected with 409 ALREADY_CONVERTED
      const dupRes = await request(app)
        .post(`/api/inventory/sales-orders/from-quotation/${quotA._id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          items: [{ productId: prod1Id, qty: 1 }],
        })
      assert.strictEqual(dupRes.status, 409)
      assert.strictEqual(dupRes.body.code, "ALREADY_CONVERTED")
      assert.strictEqual(dupRes.body.soNumber, "SO-1001")
    })

    await checkAsync("Confirming SO-1001 deducts stock (10 -> 7), writes ledger, logs Lead Activity & stats", async () => {
      const confirmRes = await request(app)
        .patch(`/api/inventory/sales-orders/${so1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ status: "confirmed" })

      assert.strictEqual(confirmRes.status, 200, `Expected 200, got ${confirmRes.status}: ${JSON.stringify(confirmRes.body)}`)
      assert.strictEqual(confirmRes.body.data.status, "confirmed")
      assert.strictEqual(confirmRes.body.data.stockDeducted, true)
      assert(confirmRes.body.data.confirmedAt, "Expected confirmedAt timestamp")

      const prodDb = await BusinessProduct.findById(prod1Id).lean()
      assert.strictEqual(prodDb.stockQty, 7)

      const ledgerOut = await StockLedger.findOne({
        tenantId: TENANT_A,
        productId: prod1Id,
        referenceType: "sales_order",
        movementType: "sales_order_out",
      }).lean()
      assert(ledgerOut, "Expected sales_order_out StockLedger entry")
      assert.strictEqual(ledgerOut.quantityDelta, -3)
      assert.strictEqual(ledgerOut.balanceBefore, 10)
      assert.strictEqual(ledgerOut.balanceAfter, 7)

      const [actCreate, actConfirm] = await Promise.all([
        Activity.findOne({ tenantId: TENANT_A, leadId: leadA._id, type: "sales_order.created" }).lean(),
        Activity.findOne({ tenantId: TENANT_A, leadId: leadA._id, type: "sales_order.confirmed" }).lean(),
      ])
      assert(actCreate, "Expected sales_order.created Activity")
      assert(actConfirm, "Expected sales_order.confirmed Activity")

      const statsRes = await request(app)
        .get("/api/inventory/stats")
        .set("Authorization", `Bearer ${tokenAdminA}`)
      assert.strictEqual(statsRes.status, 200)
      assert.strictEqual(statsRes.body.data.openSalesOrders, 1)
    })

    await checkAsync("Multi-item rollback: insufficient Item B (stock 1, order 5) rolls back Item A (stays 10) & resets SO to draft", async () => {
      const failSoRes = await request(app)
        .post("/api/inventory/sales-orders")
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          status: "confirmed",
          customerSnapshot: { name: "Rollback Check" },
          items: [
            { productId: prodAId, qty: 3, unitPrice: 250 },
            { productId: prodBId, qty: 5, unitPrice: 900 }, // Insufficient! Only 1 in stock
          ],
        })

      assert.strictEqual(failSoRes.status, 400, `Expected 400 INSUFFICIENT_STOCK, got ${failSoRes.status}`)
      assert.strictEqual(failSoRes.body.code, "INSUFFICIENT_STOCK")

      const [prodADb, prodBDb] = await Promise.all([
        BusinessProduct.findById(prodAId).lean(),
        BusinessProduct.findById(prodBId).lean(),
      ])
      assert.strictEqual(prodADb.stockQty, 10, "Item A stockQty must be completely rolled back to 10")
      assert.strictEqual(prodBDb.stockQty, 1, "Item B stockQty must remain untouched at 1")

      // Verify SO created for rollback test was reset cleanly to draft & stockDeducted=false
      const rollbackSoDb = await SalesOrder.findOne({
        tenantId: TENANT_A,
        "customerSnapshot.name": "Rollback Check",
      }).lean()
      assert(rollbackSoDb)
      assert.strictEqual(rollbackSoDb.status, "draft")
      assert.strictEqual(rollbackSoDb.stockDeducted, false)
    })

    await checkAsync("Cancelling confirmed SO-1001 restores stock (7 -> 10), logs ledger/Activity & blocks double-cancel", async () => {
      const cancelRes = await request(app)
        .patch(`/api/inventory/sales-orders/${so1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({
          status: "cancelled",
          cancelReason: "Customer postponed procurement",
        })

      assert.strictEqual(cancelRes.status, 200)
      assert.strictEqual(cancelRes.body.data.status, "cancelled")
      assert.strictEqual(cancelRes.body.data.stockDeducted, false)
      assert(cancelRes.body.data.cancelledAt)

      const prodDb = await BusinessProduct.findById(prod1Id).lean()
      assert.strictEqual(prodDb.stockQty, 10, "Stock must be restored back to 10 on cancel")

      const ledgerRestore = await StockLedger.findOne({
        tenantId: TENANT_A,
        productId: prod1Id,
        referenceType: "sales_order",
        referenceId: so1Id,
        movementType: "sales_order_cancel",
      }).lean()
      assert(ledgerRestore, "Expected sales_order_cancel restoration StockLedger entry")
      assert.strictEqual(ledgerRestore.quantityDelta, 3)
      assert.strictEqual(ledgerRestore.balanceBefore, 7)
      assert.strictEqual(ledgerRestore.balanceAfter, 10)

      const cancelAct = await Activity.findOne({
        tenantId: TENANT_A,
        leadId: leadA._id,
        type: "sales_order.cancelled",
      }).lean()
      assert(cancelAct, "Expected sales_order.cancelled Activity on Lead timeline")

      // Repeated cancel must reject cleanly without double-restoring stock
      const secondCancel = await request(app)
        .patch(`/api/inventory/sales-orders/${so1Id}`)
        .set("Authorization", `Bearer ${tokenAdminA}`)
        .send({ status: "cancelled" })
      assert.strictEqual(secondCancel.status, 400)

      const prodDbAfterDoubleCancel = await BusinessProduct.findById(prod1Id).lean()
      assert.strictEqual(prodDbAfterDoubleCancel.stockQty, 10)
    })

    await checkAsync("RBAC restricts Viewer (403 on SO mutations) and cross-tenant Tenant B isolation returns 404", async () => {
      const [vList, vPost, vConv, vPatch] = await Promise.all([
        request(app)
          .get("/api/inventory/sales-orders")
          .set("Authorization", `Bearer ${tokenViewerA}`),
        request(app)
          .post("/api/inventory/sales-orders")
          .set("Authorization", `Bearer ${tokenViewerA}`)
          .send({ items: [{ productId: prod1Id, qty: 1 }] }),
        request(app)
          .post(`/api/inventory/sales-orders/from-quotation/${quotA._id}`)
          .set("Authorization", `Bearer ${tokenViewerA}`)
          .send({ items: [{ productId: prod1Id, qty: 1 }] }),
        request(app)
          .patch(`/api/inventory/sales-orders/${so1Id}`)
          .set("Authorization", `Bearer ${tokenViewerA}`)
          .send({ notes: "Forbidden edit" }),
      ])
      assert.strictEqual(vList.status, 200)
      assert.strictEqual(vPost.status, 403)
      assert.strictEqual(vConv.status, 403)
      assert.strictEqual(vPatch.status, 403)

      const [bGet, bPatch, bConv, bList] = await Promise.all([
        request(app)
          .get(`/api/inventory/sales-orders/${so1Id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`),
        request(app)
          .patch(`/api/inventory/sales-orders/${so1Id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
          .send({ notes: "Cross-tenant hack" }),
        request(app)
          .post(`/api/inventory/sales-orders/from-quotation/${quotA._id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
          .send({ items: [{ productId: prod1Id, qty: 1 }] }),
        request(app)
          .get("/api/inventory/sales-orders")
          .set("Authorization", `Bearer ${tokenAdminB}`),
      ])
      assert.strictEqual(bGet.status, 404)
      assert.strictEqual(bPatch.status, 404)
      assert.strictEqual(bConv.status, 404)
      assert.strictEqual(bList.status, 200)
      assert.strictEqual(bList.body.items.length, 0)
    })
  } catch (fatalErr) {
    console.error("FATAL INVENTORY PHASE 3 TEST ERROR:", fatalErr)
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
      leftSos,
      leftQuots,
      leftLeads,
      leftActivities,
      leftLedgers,
      leftCounters,
      leftAudits,
      leftRoles,
      leftUsers,
      leftAccounts,
    ] = await Promise.all([
      BusinessProduct.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      SalesOrder.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Quotation.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Lead.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Activity.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      StockLedger.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      InventoryCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      AuditLog.collection.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: BusinessProduct=${leftProducts}, SalesOrder=${leftSos}, Quotation=${leftQuots}, ` +
        `Lead=${leftLeads}, Activity=${leftActivities}, StockLedger=${leftLedgers}, InventoryCounter=${leftCounters}, ` +
        `AuditLog=${leftAudits}, Role=${leftRoles}, User=${leftUsers}, Account=${leftAccounts}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`INVENTORY PHASE 3 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
