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
const { TenantBusinessProfile } = require("../models/TenantBusinessProfile")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const User = require("../models/User")
const Role = require("../models/Role")
const RolePermission = require("../models/RolePermission")
const Lead = require("../models/Lead")
const BusinessProduct = require("../models/BusinessProduct")
const SalesOrder = require("../models/SalesOrder")
const Invoice = require("../models/Invoice")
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
const TEST_TAG = `inv_p4_${TS}`
const TENANT_A = `TEST_INV_P4_A_${TS}`
const TENANT_B = `TEST_INV_P4_B_${TS}`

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

function binaryParser(res, callback) {
  res.setEncoding("binary")
  res.data = ""
  res.on("data", (chunk) => {
    res.data += chunk
  })
  res.on("end", () => {
    callback(null, Buffer.from(res.data, "binary"))
  })
}

async function cleanupSyntheticTestData() {
  const tenantFilter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  await Promise.all([
    StockLedger.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Invoice.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    SalesOrder.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    InventoryCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    BusinessProduct.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Activity.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Lead.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TenantBusinessProfile.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TenantEmailConfig.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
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
  console.log("🚀 VERIFYING INVENTORY PHASE 4: GST INVOICES, PAYMENTS, PDF & VOID")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  const origRolePermFindOne = RolePermission.findOne
  let ceilingPatched = false

  try {
    await connectDB()
    await Promise.all([
      BusinessProduct.init(),
      SalesOrder.init(),
      Invoice.init(),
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
        companyName: `Inv Seller A ${TEST_TAG}`,
        displayName: "Seller A Traders Pvt Ltd",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        contactNumber: "+919820000111",
        status: "active",
        metadata: {
          gstin: "27AABCU9603R1ZM",
          pan: "AABCU9603R",
          state: "Maharashtra",
          bankDetails: "HDFC Bank | A/C: 502000123456 | IFSC: HDFC0000123",
        },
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

    await new TenantBusinessProfile({
      tenantId: TENANT_A,
      businessName: "Seller A Traders Pvt Ltd",
      industry: "Retail",
      contactEmail: `billing_${TEST_TAG}@seller-a.local`,
      contactPhone: "+919820000111",
      address: {
        street: "101 Business Square, Andheri East",
        city: "Mumbai",
        state: "Maharashtra",
        country: "India",
        postalCode: "400069",
      },
    }).save({ skipTenantFilter: true })

    await new TenantEmailConfig({
      tenantId: TENANT_A,
      senderName: "Seller A Billing",
      senderEmail: `billing_${TEST_TAG}@seller-a.local`,
      smtpHost: "smtp.leads365-test.local",
      smtpPort: 587,
      smtpUser: "sim-user",
      isActive: true,
    }).save({ skipTenantFilter: true })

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
      name: "Mehta Retail Store",
      phone: "+919811122233",
      phoneNormalized: "+919811122233",
      email: "accounts@mehtaretail.example.com",
      company: "Mehta Retail LLP",
      city: "Pune",
      status: "Proposal Sent",
    }).save({ skipTenantFilter: true })

    // Create product with stock 10, selling price 1000, GST 18%, HSN 8471
    const prodRes = await request(app)
      .post("/api/inventory/products")
      .set("Authorization", `Bearer ${tokenAdminA}`)
      .send({
        name: "Thermal Barcode Scanner",
        sku: "TBS-100",
        hsnCode: "8471",
        purchasePrice: 600,
        price: 1000,
        gstRate: 18,
        openingStock: 10,
      })
    assert.strictEqual(prodRes.status, 201)
    const product = prodRes.body.data

    // Create two confirmed Sales Orders (SO-1001 intra-state qty 2 -> stock 8; SO-1002 inter-state qty 2 -> stock 6)
    const so1Res = await request(app)
      .post("/api/inventory/sales-orders")
      .set("Authorization", `Bearer ${tokenAdminA}`)
      .send({
        leadId: leadA._id.toString(),
        status: "confirmed",
        billingAddress: "Pune, Maharashtra",
        items: [{ productId: product._id, qty: 2, unitPrice: 1000, gstRate: 18 }],
      })
    assert.strictEqual(so1Res.status, 201)
    const so1 = so1Res.body.data

    const so2Res = await request(app)
      .post("/api/inventory/sales-orders")
      .set("Authorization", `Bearer ${tokenAdminA}`)
      .send({
        leadId: leadA._id.toString(),
        status: "confirmed",
        customerSnapshot: {
          name: "Mehta Retail BLR",
          gstin: "29AABCM1234R1Z5",
        },
        billingAddress: "Bengaluru, Karnataka",
        items: [{ productId: product._id, qty: 2, unitPrice: 1000, gstRate: 18 }],
      })
    assert.strictEqual(so2Res.status, 201)
    const so2 = so2Res.body.data

    let inv1 = null
    let inv2 = null

    await checkAsync(
      "Convert confirmed SO to INV-1001 (CGST+SGST) & SO2 to INV-1002 (IGST) without double stock deduction + 409 duplicate block",
      async () => {
        const inv1Res = await request(app)
          .post(`/api/inventory/invoices/from-sales-order/${so1._id}`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({
            placeOfSupply: "Maharashtra",
            dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
          })

        assert.strictEqual(inv1Res.status, 201, `Expected 201, got ${inv1Res.status}: ${inv1Res.text}`)
        inv1 = inv1Res.body.data
        assert.strictEqual(inv1.invoiceNumber, "INV-1001")
        assert.strictEqual(inv1.taxMode, "cgst_sgst")
        assert.strictEqual(inv1.subtotal, 2000)
        assert.strictEqual(inv1.cgstTotal, 180)
        assert.strictEqual(inv1.sgstTotal, 180)
        assert.strictEqual(inv1.igstTotal, 0)
        assert.strictEqual(inv1.taxTotal, 360)
        assert.strictEqual(inv1.grandTotal, 2360)
        assert.strictEqual(inv1.balanceDue, 2360)
        assert.strictEqual(inv1.stockDeducted, false)
        assert.strictEqual(inv1.sellerSnapshot.gstin, "27AABCU9603R1ZM")

        // Verify SO2 auto-detects IGST (seller MH 27 vs buyer KA 29)
        const inv2Res = await request(app)
          .post(`/api/inventory/invoices/from-sales-order/${so2._id}`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({ placeOfSupply: "Karnataka" })

        assert.strictEqual(inv2Res.status, 201, `Expected 201, got ${inv2Res.status}: ${inv2Res.text}`)
        inv2 = inv2Res.body.data
        assert.strictEqual(inv2.invoiceNumber, "INV-1002")
        assert.strictEqual(inv2.taxMode, "igst")
        assert.strictEqual(inv2.cgstTotal, 0)
        assert.strictEqual(inv2.sgstTotal, 0)
        assert.strictEqual(inv2.igstTotal, 360)
        assert.strictEqual(inv2.grandTotal, 2360)
        assert.strictEqual(inv2.stockDeducted, false)

        // Ensure stock remained untouched at 6 (10 - 2 from so1 - 2 from so2)
        const freshProd = await BusinessProduct.findById(product._id).setOptions({ skipTenantFilter: true }).lean()
        assert.strictEqual(freshProd.stockQty, 6, "Invoicing an SO must NEVER double-deduct stock")

        // Duplicate invoice conversion on same SO must return 409 ALREADY_INVOICED
        const dupRes = await request(app)
          .post(`/api/inventory/invoices/from-sales-order/${so1._id}`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({})
        assert.strictEqual(dupRes.status, 409)
        assert.strictEqual(dupRes.body.code, "ALREADY_INVOICED")
      },
    )

    await checkAsync(
      "Record partial payment (partially_paid), block overpayment (400), and finalize full payment (paid + Lead Activity)",
      async () => {
        const partRes = await request(app)
          .post(`/api/inventory/invoices/${inv1._id}/payments`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({
            amount: 1000,
            method: "upi",
            reference: "UPI-REF-1001",
          })
        assert.strictEqual(partRes.status, 200)
        assert.strictEqual(partRes.body.data.status, "partially_paid")
        assert.strictEqual(partRes.body.data.amountPaid, 1000)
        assert.strictEqual(partRes.body.data.balanceDue, 1360)
        assert.strictEqual(partRes.body.data.payments.length, 1)

        // Overpayment rejected
        const overRes = await request(app)
          .post(`/api/inventory/invoices/${inv1._id}/payments`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({
            amount: 1500,
            method: "upi",
          })
        assert.strictEqual(overRes.status, 400)
        assert.strictEqual(overRes.body.code, "OVERPAYMENT_NOT_ALLOWED")

        // Remaining final payment transitions to paid
        const finalRes = await request(app)
          .post(`/api/inventory/invoices/${inv1._id}/payments`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({
            amount: 1360,
            method: "bank_transfer",
            reference: "NEFT-998877",
          })
        assert.strictEqual(finalRes.status, 200)
        assert.strictEqual(finalRes.body.data.status, "paid")
        assert.strictEqual(finalRes.body.data.amountPaid, 2360)
        assert.strictEqual(finalRes.body.data.balanceDue, 0)
        assert.ok(finalRes.body.data.paidAt, "paidAt should be populated")

        const paidActs = await Activity.find({
          tenantId: TENANT_A,
          leadId: leadA._id,
          type: "invoice.paid",
        })
          .setOptions({ skipTenantFilter: true })
          .lean()
        assert.strictEqual(paidActs.length, 2)
      },
    )

    await checkAsync(
      "GET /api/inventory/invoices/:id/pdf returns 200 application/pdf with valid %PDF- buffer & invoice content",
      async () => {
        const pdfRes = await request(app)
          .get(`/api/inventory/invoices/${inv1._id}/pdf`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .buffer(true)
          .parse(binaryParser)

        assert.strictEqual(pdfRes.status, 200)
        assert.ok(String(pdfRes.headers["content-type"] || "").includes("application/pdf"))
        assert.ok(Buffer.isBuffer(pdfRes.body) && pdfRes.body.length > 500, "PDF buffer must be non-empty")
        const rawPdf = pdfRes.body.toString("latin1")
        assert.ok(rawPdf.startsWith("%PDF-"), "PDF must begin with %PDF- magic header")
        assert.ok(rawPdf.includes("INV-1001"), "PDF must render invoice number INV-1001")
        assert.ok(rawPdf.includes("27AABCU9603R1ZM"), "PDF must include seller GSTIN")
      },
    )

    let standaloneInv = null
    await checkAsync(
      "Standalone invoice deducts & voiding restores stock (6 -> 3 -> 6); blocks voiding paid invoice (400); email dispatch logs sent",
      async () => {
        // Standalone invoice (qty 3 -> deducts 6 -> 3)
        const createRes = await request(app)
          .post("/api/inventory/invoices")
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({
            leadId: leadA._id.toString(),
            placeOfSupply: "Maharashtra",
            items: [{ productId: product._id, qty: 3, unitPrice: 1000, gstRate: 18 }],
          })
        assert.strictEqual(createRes.status, 201, `Expected 201, got ${createRes.status}: ${createRes.text}`)
        standaloneInv = createRes.body.data
        assert.strictEqual(standaloneInv.invoiceNumber, "INV-1003")
        assert.strictEqual(standaloneInv.stockDeducted, true)

        let prodDoc = await BusinessProduct.findById(product._id).setOptions({ skipTenantFilter: true }).lean()
        assert.strictEqual(prodDoc.stockQty, 3)

        // Dispatch email for INV-1002 using configured simulated TenantEmailConfig
        const sendRes = await request(app)
          .post(`/api/inventory/invoices/${inv2._id}/send`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({ channel: "email", to: "customer@mehtaretail.example.com" })
        assert.strictEqual(sendRes.status, 200)
        assert.strictEqual(sendRes.body.data.sent, true)
        assert.strictEqual(sendRes.body.data.status, "sent")

        // Void standalone invoice -> stock restores 3 -> 6
        const voidRes = await request(app)
          .post(`/api/inventory/invoices/${standaloneInv._id}/void`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({ reason: "Customer cancelled direct invoice" })
        assert.strictEqual(voidRes.status, 200)
        assert.strictEqual(voidRes.body.data.status, "void")
        assert.strictEqual(voidRes.body.data.stockDeducted, false)

        prodDoc = await BusinessProduct.findById(product._id).setOptions({ skipTenantFilter: true }).lean()
        assert.strictEqual(prodDoc.stockQty, 6, "Voiding standalone invoice must restore stock 3 -> 6")

        // Reject voiding an already-paid invoice
        const voidPaidRes = await request(app)
          .post(`/api/inventory/invoices/${inv1._id}/void`)
          .set("Authorization", `Bearer ${tokenAdminA}`)
          .send({ reason: "Invalid attempt" })
        assert.strictEqual(voidPaidRes.status, 400)
        assert.strictEqual(voidPaidRes.body.code, "CANNOT_VOID_PAID_INVOICE")
      },
    )

    await checkAsync(
      "Inventory stats reflect unpaidInvoicesCount/Amount, Viewer gets 403 on mutations, Tenant B gets 404",
      async () => {
        const statsRes = await request(app)
          .get("/api/inventory/stats")
          .set("Authorization", `Bearer ${tokenAdminA}`)
        assert.strictEqual(statsRes.status, 200)
        assert.strictEqual(statsRes.body.data.unpaidInvoicesCount, 1)
        assert.strictEqual(statsRes.body.data.unpaidInvoicesAmount, 2360)

        // Viewer forbidden from creating/paying/voiding/sending
        const viewerPost = await request(app)
          .post("/api/inventory/invoices")
          .set("Authorization", `Bearer ${tokenViewerA}`)
          .send({ items: [{ productId: product._id, qty: 1 }] })
        assert.strictEqual(viewerPost.status, 403)

        // Viewer allowed to read invoices & PDF
        const viewerList = await request(app)
          .get("/api/inventory/invoices")
          .set("Authorization", `Bearer ${tokenViewerA}`)
        assert.strictEqual(viewerList.status, 200)

        // Tenant B cross-tenant isolation
        const crossGet = await request(app)
          .get(`/api/inventory/invoices/${inv1._id}`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
        assert.strictEqual(crossGet.status, 404)

        const crossPdf = await request(app)
          .get(`/api/inventory/invoices/${inv1._id}/pdf`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
        assert.strictEqual(crossPdf.status, 404)

        const crossPay = await request(app)
          .post(`/api/inventory/invoices/${inv2._id}/payments`)
          .set("Authorization", `Bearer ${tokenAdminB}`)
          .send({ amount: 100 })
        assert.strictEqual(crossPay.status, 404)
      },
    )
  } finally {
    if (ceilingPatched) {
      RolePermission.findOne = origRolePermFindOne
      invalidatePermissionCache()
      invalidateTenantRoleCache()
    }

    await cleanupSyntheticTestData().catch((err) => {
      console.error("Cleanup warning:", err.message)
    })

    const tf = { tenantId: { $in: [TENANT_A, TENANT_B] } }
    const leftover = await Promise.all([
      BusinessProduct.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      SalesOrder.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      Invoice.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      Lead.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      Activity.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      StockLedger.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      InventoryCounter.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      TenantBusinessProfile.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      TenantEmailConfig.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      AuditLog.collection.countDocuments(tf),
      Role.countDocuments(tf).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ $or: [tf, { email: { $regex: TEST_TAG } }] }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: BusinessProduct=${leftover[0]}, SalesOrder=${leftover[1]}, Invoice=${leftover[2]}, Lead=${leftover[3]}, Activity=${leftover[4]}, StockLedger=${leftover[5]}, InventoryCounter=${leftover[6]}, BusinessProfile=${leftover[7]}, EmailConfig=${leftover[8]}, AuditLog=${leftover[9]}, Role=${leftover[10]}, User=${leftover[11]}, Account=${leftover[12]}`,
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
  console.log(`INVENTORY PHASE 4 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
  console.log("=====================================================================\n")
  process.exit(failed > 0 ? 1 : 0)
}

runTests()
