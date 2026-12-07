const assert = require("assert")
const path = require("path")
const mongoose = require("mongoose")
const dotenv = require("dotenv")
const request = require("supertest")

dotenv.config({ path: path.join(__dirname, "../.env") })
process.env.NODE_ENV = "test"

const connectDB = require("../db/connection")
const app = require("../start")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const Lead = require("../models/Lead")
const Call = require("../models/Call")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")
const DomainMapping = require("../models/DomainMapping")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const SupportTicket = require("../models/SupportTicket")
const TicketMessage = require("../models/TicketMessage")
const TicketCounter = require("../models/TicketCounter")
const { Activity } = require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const ticketService = require("../services/ticketService")
const whatsappQrService = require("../services/whatsappQrService")
const { invalidateCustomDomainCache } = require("../utils/customDomainCache")

const TS = Date.now()
const TEST_TAG = `tkt_p5_${TS}`
const TENANT_A = `TEST_TKT_P5_A_${TS}`
const TENANT_B = `TEST_TKT_P5_B_${TS}`
const SLUG_A = `p5-support-a-${TS}`
const SLUG_B = `p5-support-b-${TS}`
const CUSTOM_DOMAIN_B = `support-p5-${TS}.example.com`

const FULL_TICKET_PERMISSIONS = [
  "tickets.view.all",
  "tickets.create",
  "tickets.edit.all",
  "tickets.assign",
  "tickets.delete.all",
]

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
  const tenantFilter = { tenantId: { $in: [TENANT_A, TENANT_B] } }
  whatsappQrService.activeSessions?.delete(TENANT_A)
  whatsappQrService.activeSessions?.delete(TENANT_B)
  invalidateCustomDomainCache()

  await Promise.all([
    SupportTicket.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketMessage.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TicketCounter.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Call.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    WhatsAppMessage.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    DomainMapping.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    TenantEmailConfig.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Lead.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
    Activity.deleteMany(tenantFilter).setOptions({ skipTenantFilter: true }),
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
  console.log("🚀 VERIFYING SUPPORT TICKET PHASE 5: OMNICHANNEL & PUBLIC PORTAL")
  console.log(`   Synthetic Tenants: ${TENANT_A} | ${TENANT_B}`)
  console.log("=====================================================================\n")

  try {
    await connectDB()
    await Promise.all([
      SupportTicket.init(),
      TicketMessage.init(),
      TicketCounter.init(),
    ])

    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    const [accountA, accountB] = await Account.create([
      {
        accountId: TENANT_A,
        companyName: `Acme Support A ${TEST_TAG}`,
        displayName: "Acme Support A",
        adminName: "Admin A",
        adminEmail: `admin_a_${TEST_TAG}@test.local`,
        adminUserId: adminAId,
        slug: SLUG_A,
        status: "active",
        primaryColor: "#0ea5e9",
      },
      {
        accountId: TENANT_B,
        companyName: `Beta Corp B ${TEST_TAG}`,
        displayName: "Beta Corp B",
        adminName: "Admin B",
        adminEmail: `admin_b_${TEST_TAG}@test.local`,
        adminUserId: adminBId,
        slug: SLUG_B,
        status: "active",
        primaryColor: "#10b981",
      },
    ])

    const [roleA] = await Role.create([
      {
        tenantId: TENANT_A,
        name: `SupportRoleA_${TEST_TAG}`,
        slug: `support_role_a_${TEST_TAG}`,
        permissions: FULL_TICKET_PERMISSIONS,
      },
    ])

    const [adminA] = await User.create([
      {
        _id: adminAId,
        name: "Admin A",
        email: `admin_a_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        roleId: roleA._id,
        tenantId: TENANT_A,
        status: "active",
      },
      {
        _id: adminBId,
        name: "Admin B",
        email: `admin_b_${TEST_TAG}@test.local`,
        password: "Password123!",
        role: "account_admin",
        tenantId: TENANT_B,
        status: "active",
      },
    ])

    await DomainMapping.create({
      domain: CUSTOM_DOMAIN_B,
      tenantId: TENANT_B,
      targetType: "ACCOUNT",
      targetId: accountB._id,
      targetSlug: SLUG_B,
      status: "verified",
      verificationToken: `tok_${TEST_TAG}`,
      verifiedAt: new Date(),
    })
    invalidateCustomDomainCache()

    const actorA = {
      _id: adminA._id,
      id: adminA._id.toString(),
      name: adminA.name,
      email: adminA.email,
      role: "account_admin",
      tenantId: TENANT_A,
      permissions: FULL_TICKET_PERMISSIONS,
      effectivePermissions: FULL_TICKET_PERMISSIONS,
    }

    const leadA = await new Lead({
      tenantId: TENANT_A,
      name: "Secret VIP Lead Name",
      phone: "+919811122233",
      phoneNormalized: "+919811122233",
      email: "vip_p5@example.com",
      status: "Engaged",
    }).save({ skipTenantFilter: true })

    // 1. Call-to-Ticket Conversion
    await checkAsync("Call-to-Ticket conversion sets source=call, call metadata, auto-fills lead/phone & seeds notes", async () => {
      const callA = await new Call({
        tenantId: TENANT_A,
        leadId: leadA._id,
        agentId: adminA._id,
        direction: "inbound",
        callDirection: "INCOMING",
        number: "+919811122233",
        phoneNumber: "+919811122233",
        phoneNormalized: "+919811122233",
        duration: 95,
        durationSeconds: 95,
        disposition: "Callback Requested",
        notes: "Customer requested revised GST invoice PDF",
      }).save({ skipTenantFilter: true })

      const created = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          callId: callA._id.toString(),
        },
      })

      assert.strictEqual(created.source, "call")
      assert.strictEqual(created.leadId?.id, leadA._id.toString())
      assert.strictEqual(created.customerPhone, "+919811122233")
      assert(created.subject.includes("Call follow-up support"), `Unexpected subject: ${created.subject}`)
      assert.strictEqual(created.metadata?.callId, callA._id.toString())
      assert.strictEqual(created.metadata?.callDurationSec, 95)

      const firstMsg = await TicketMessage.findOne({
        ticketId: created.id,
        tenantId: TENANT_A,
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(firstMsg, "Expected initial TicketMessage seeded from Call")
      assert(
        firstMsg.body.includes("Customer requested revised GST invoice PDF"),
        "Expected call notes in initial TicketMessage",
      )
    })

    // 2. WhatsApp-to-Ticket Conversion
    await checkAsync("WhatsApp-to-Ticket conversion sets source=whatsapp, defaults subject & seeds message body", async () => {
      const waMsg = await new WhatsAppMessage({
        tenantId: TENANT_A,
        leadId: leadA._id,
        phoneNumberId: `pn_${TEST_TAG}`,
        externalMessageId: `wamid_${TEST_TAG}_1`,
        direction: "inbound",
        senderPhone: "+919876500222",
        normalizedPhone: "+919876500222",
        body: "Hello support team, my order tracking has not updated since Tuesday morning.",
        status: "received",
      }).save({ skipTenantFilter: true })

      const created = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          whatsappMessageId: waMsg._id.toString(),
        },
      })

      assert.strictEqual(created.source, "whatsapp")
      assert.strictEqual(created.leadId?.id, leadA._id.toString())
      assert(created.subject.startsWith("Hello support team"), `Unexpected subject: ${created.subject}`)
      assert.strictEqual(created.metadata?.whatsappMessageId, waMsg._id.toString())

      const firstMsg = await TicketMessage.findOne({
        ticketId: created.id,
        tenantId: TENANT_A,
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(firstMsg, "Expected initial TicketMessage seeded from WhatsApp")
      assert(firstMsg.body.includes("order tracking has not updated"))
    })

    // 3. Outbound Reply Dispatch (Email & WhatsApp) Non-Fatal + Delivery Metadata
    await checkAsync("addTicketMessage outbound dispatchChannel records metadata.delivery for skipped and sent channels", async () => {
      const ticket = await ticketService.createTicket({
        tenantId: TENANT_A,
        user: actorA,
        payload: {
          subject: "Outbound dispatch verification",
          customerName: "VIP Lead",
          customerEmail: "vip_p5@example.com",
          customerPhone: "+919811122233",
        },
      })

      // Unconfigured email -> skipped_unconfigured
      const resEmailSkip = await ticketService.addTicketMessage({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: ticket.id,
        payload: {
          body: "Checking without SMTP configured",
          isInternalNote: false,
          dispatchChannel: "email",
        },
      })
      assert.strictEqual(resEmailSkip.message.metadata?.delivery?.channel, "email")
      assert.strictEqual(resEmailSkip.message.metadata?.delivery?.status, "skipped_unconfigured")

      // Unconfigured WhatsApp -> skipped_unconfigured
      const resWaSkip = await ticketService.addTicketMessage({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: ticket.id,
        payload: {
          body: "Checking without WhatsApp connected",
          isInternalNote: false,
          dispatchChannel: "whatsapp",
        },
      })
      assert.strictEqual(resWaSkip.message.metadata?.delivery?.channel, "whatsapp")
      assert.strictEqual(resWaSkip.message.metadata?.delivery?.status, "skipped_unconfigured")

      // Configure simulated SMTP & mock connected WA socket -> status === "sent"
      await TenantEmailConfig.create({
        tenantId: TENANT_A,
        senderName: "Acme Support",
        senderEmail: `support_${TEST_TAG}@acme.test`,
        smtpHost: "leads365-test.local",
        smtpPort: 587,
        isActive: true,
      })

      let waSentPayload = null
      whatsappQrService.activeSessions.set(TENANT_A, {
        sock: {
          sendMessage: async (jid, content) => {
            waSentPayload = { jid, content }
            return { key: { id: "mock_qr_msg_1" } }
          },
        },
      })

      const resEmailSent = await ticketService.addTicketMessage({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: ticket.id,
        payload: {
          body: "Dispatched via email",
          isInternalNote: false,
          dispatchChannel: "email",
        },
      })
      assert.strictEqual(resEmailSent.message.metadata?.delivery?.status, "sent")

      const resWaSent = await ticketService.addTicketMessage({
        tenantId: TENANT_A,
        user: actorA,
        ticketId: ticket.id,
        payload: {
          body: "Dispatched via WhatsApp QR",
          isInternalNote: false,
          dispatchChannel: "whatsapp",
        },
      })
      assert.strictEqual(resWaSent.message.metadata?.delivery?.status, "sent")
      assert.strictEqual(waSentPayload?.jid, "919811122233@s.whatsapp.net")
      assert(waSentPayload?.content?.text.includes(`#${ticket.ticketNumber}`))

      whatsappQrService.activeSessions.delete(TENANT_A)
    })

    // 4. Public Endpoint Validation, Security, Lead Auto-Linking, Domain/Slug & Rate Limiter
    await checkAsync("POST /api/public/tickets enforces slug/DomainMapping, honeypot, zero Lead leak & 429 on #11", async () => {
      // Request #1: Raw tenantId without slug or custom domain must return 404 (never trust raw tenantId)
      const r1 = await request(app)
        .post("/api/public/tickets")
        .send({
          tenantId: TENANT_A,
          customerName: "Spoof Attempt",
          customerEmail: "spoof@example.com",
          subject: "Attempt using raw tenantId",
          description: "Should fail 404",
        })
      assert.strictEqual(r1.status, 404, `Expected 404 on raw tenantId, got ${r1.status}`)

      // Request #2: Unknown slug returns 404
      const r2 = await request(app)
        .post("/api/public/tickets")
        .send({
          tenantSlug: `nonexistent-slug-${TS}`,
          customerName: "Nobody",
          customerEmail: "nobody@example.com",
          subject: "Unknown portal",
          description: "Should fail 404",
        })
      assert.strictEqual(r2.status, 404)

      // Request #3: Honeypot non-empty returns 200 silently without creating a ticket
      const r3 = await request(app)
        .post("/api/public/tickets")
        .send({
          tenantSlug: SLUG_A,
          website: "https://spam-bot.example.com",
          customerName: "Bot User",
          customerEmail: "bot@example.com",
          subject: "Buy spam links",
          description: "Spam body",
        })
      assert.strictEqual(r3.status, 200)
      assert(!r3.body.ticketNumber, "Honeypot submission must not create a ticketNumber")

      // Request #4: Valid slug submission auto-links matching Lead without leaking Lead data
      const r4 = await request(app)
        .post("/api/public/tickets")
        .send({
          tenantSlug: SLUG_A,
          customerName: "Portal Visitor",
          customerPhone: "9811122233",
          category: "billing",
          subject: "Double charge on invoice",
          description: "Please refund duplicate debit.",
        })
      assert.strictEqual(r4.status, 201, `Expected 201 for valid slug submission, got ${r4.status}: ${JSON.stringify(r4.body)}`)
      assert.deepStrictEqual(Object.keys(r4.body).sort(), ["message", "success", "ticketNumber"])
      assert.strictEqual(r4.body.success, true)
      assert(r4.body.ticketNumber.startsWith("TKT-"))
      assert(!JSON.stringify(r4.body).includes("Secret VIP Lead Name"), "Response must NOT leak internal Lead name")

      const slugTicketDb = await SupportTicket.findOne({
        tenantId: TENANT_A,
        ticketNumber: r4.body.ticketNumber,
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(slugTicketDb.source, "public_form")
      assert.strictEqual(slugTicketDb.leadId?.toString(), leadA._id.toString(), "Public ticket should auto-link Lead by phone")

      // Public config lookup on DomainMapping host
      const cfgRes = await request(app)
        .get("/api/public/tickets/config")
        .set("Host", CUSTOM_DOMAIN_B)
      assert.strictEqual(cfgRes.status, 200)
      assert.strictEqual(cfgRes.body.data?.displayName, "Beta Corp B")
      assert(!cfgRes.body.data?.accountId && !cfgRes.body.data?.tenantId, "Config endpoint must not leak internal tenantId")

      // Request #5: Submit via DomainMapping Host header resolves Tenant B cleanly
      const r5 = await request(app)
        .post("/api/public/tickets")
        .set("Host", CUSTOM_DOMAIN_B)
        .send({
          customerName: "Beta Customer",
          customerEmail: "beta@example.com",
          subject: "Custom domain support check",
          description: "Testing white-label domain submission.",
        })
      assert.strictEqual(r5.status, 201)
      const domainTicketDb = await SupportTicket.findOne({
        tenantId: TENANT_B,
        ticketNumber: r5.body.ticketNumber,
      })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert(domainTicketDb, "Ticket must belong to TENANT_B resolved from DomainMapping")

      // Requests #6..#10 hit allowed quota, Request #11 MUST return 429 + Retry-After
      for (let i = 6; i <= 10; i++) {
        const resOk = await request(app)
          .post("/api/public/tickets")
          .send({
            tenantSlug: SLUG_A,
            website: "bot-probe",
          })
        assert.notStrictEqual(resOk.status, 429, `Request #${i} should be within limit of 10`)
      }

      const r11 = await request(app)
        .post("/api/public/tickets")
        .send({
          tenantSlug: SLUG_A,
          customerName: "Limited User",
          customerEmail: "limit@example.com",
          subject: "Rate limited request",
          description: "Should receive 429",
        })
      assert.strictEqual(r11.status, 429, `Expected 429 on request #11, got ${r11.status}`)
      assert(r11.headers["retry-after"], "Expected Retry-After header on 429 response")
      assert.strictEqual(r11.body.success, false)
      assert(
        String(r11.body.message).includes("Too many support requests"),
        `Unexpected 429 message: ${r11.body.message}`,
      )
    })
  } catch (fatalErr) {
    console.error("FATAL TEST ERROR:", fatalErr)
    failed++
  } finally {
    await cleanupSyntheticTestData()

    const [
      leftTickets,
      leftMessages,
      leftCounters,
      leftCalls,
      leftWa,
      leftDomains,
      leftEmails,
      leftLeads,
      leftAudits,
      leftRoles,
      leftUsers,
      leftAccounts,
    ] = await Promise.all([
      SupportTicket.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TicketCounter.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Call.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      WhatsAppMessage.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      DomainMapping.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TenantEmailConfig.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Lead.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      AuditLog.collection.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Role.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: [TENANT_A, TENANT_B] } }),
      Account.countDocuments({ accountId: { $in: [TENANT_A, TENANT_B] } }),
    ])

    console.log(
      `\n🧹 Synthetic cleanup verified: SupportTicket=${leftTickets}, TicketMessage=${leftMessages}, TicketCounter=${leftCounters}, ` +
        `Call=${leftCalls}, WhatsAppMessage=${leftWa}, DomainMapping=${leftDomains}, TenantEmailConfig=${leftEmails}, ` +
        `Lead=${leftLeads}, AuditLog=${leftAudits}, Role=${leftRoles}, User=${leftUsers}, Account=${leftAccounts}`,
    )

    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.connection.close()
    }

    console.log("\n=====================================================================")
    console.log(`PHASE 5 VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`)
    console.log("=====================================================================\n")
    process.exit(failed > 0 ? 1 : 0)
  }
}

runTests()
