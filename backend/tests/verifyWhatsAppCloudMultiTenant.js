process.env.NODE_ENV = "test"
process.env.MOCK_META_GRAPH = "true"
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") })

const crypto = require("crypto")
const http = require("http")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const app = require("../start")
const { getJwtSecret } = require("../middleware/authMiddleware")
const Account = require("../models/Account")
const User = require("../models/User")
const Workspace = require("../models/Workspace")
const Lead = require("../models/Lead")
const { Activity } = require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")

let passed = 0
let failed = 0

function assert(condition, message) {
  if (condition) {
    console.log(`  [PASS] ${message}`)
    passed++
  } else {
    console.error(`  [FAIL] ${message}`)
    failed++
  }
}

function makeJwt(user) {
  return jwt.sign(
    {
      id: user._id.toString(),
      email: user.email,
      role: user.role,
      tenantId: user.tenantId,
      tokenVersion: user.tokenVersion || 1,
    },
    getJwtSecret(),
    { expiresIn: "1h" }
  )
}

function httpRequest(baseUrl, method, path, { token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(path, baseUrl)
    const bodyStr = body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : null
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(bodyStr
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyStr) }
            : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = ""
        res.on("data", (chunk) => {
          raw += chunk
        })
        res.on("end", () => {
          let data = raw
          try {
            data = JSON.parse(raw)
          } catch (_) {}
          resolve({ status: res.statusCode, data })
        })
      }
    )
    req.on("error", reject)
    if (bodyStr) req.write(bodyStr)
    req.end()
  })
}

function signPayload(rawBody, secret) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(Buffer.from(rawBody, "utf8")).digest("hex")
}

async function run() {
  console.log("===============================================================================")
  console.log("  Verify Multi-Tenant WhatsApp Cloud API, CTWA UTMs & Outbound Parity")
  console.log("===============================================================================")

  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/leads365"
  await mongoose.connect(mongoUri)

  const stamp = `${Date.now()}_${Math.floor(Math.random() * 1000)}`
  const tenantA = `VERIFY-WA-A-${stamp}`
  const tenantB = `VERIFY-WA-B-${stamp}`
  const phoneIdA = `PNID_A_${stamp}`
  const phoneIdB = `PNID_B_${stamp}`
  const wabaIdA = `WABA_A_${stamp}`
  const tenantASecret = `wa_sec_A_${stamp}`
  const tenantAVerify = `wa_ver_A_${stamp}`
  const tenantBSecret = `wa_sec_B_${stamp}`
  const tenantBVerify = `wa_ver_B_${stamp}`

  const server = http.createServer(app)

  try {
    const adminA = await User.create({
      _id: new mongoose.Types.ObjectId(),
      tenantId: tenantA,
      name: "Admin Tenant A",
      email: `admina.${stamp}@wa-verify.test`,
      password: "Password123!",
      role: "account_admin",
      status: "active",
    })
    const adminB = await User.create({
      _id: new mongoose.Types.ObjectId(),
      tenantId: tenantB,
      name: "Admin Tenant B",
      email: `adminb.${stamp}@wa-verify.test`,
      password: "Password123!",
      role: "account_admin",
      status: "active",
    })

    await Account.create([
      {
        accountId: tenantA,
        companyName: `Alpha WA Org ${stamp}`,
        displayName: `Alpha WA Org ${stamp}`,
        adminUserId: adminA._id,
        adminName: adminA.name,
        adminEmail: adminA.email,
        status: "active",
        planSlug: "custom",
        subscriptionStatus: "active",
        workspaceModeEnabled: true,
      },
      {
        accountId: tenantB,
        companyName: `Beta WA Org ${stamp}`,
        displayName: `Beta WA Org ${stamp}`,
        adminUserId: adminB._id,
        adminName: adminB.name,
        adminEmail: adminB.email,
        status: "active",
        planSlug: "custom",
        subscriptionStatus: "active",
      },
    ])

    const wsA = await Workspace.create({
      tenantId: tenantA,
      name: "Primary Clinic",
      slug: `primary-${stamp}`,
      status: "active",
      isDefault: true,
    })

    const tokenA = makeJwt(adminA)
    const tokenB = makeJwt(adminB)

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const baseUrl = `http://127.0.0.1:${server.address().port}`

    // 1. Configure Tenant A & Tenant B via new tenant-scoped /whatsapp-cloud/connect endpoints
    const connA = await httpRequest(baseUrl, "POST", "/api/integrations/whatsapp-cloud/connect", {
      token: tokenA,
      body: {
        phoneNumberId: phoneIdA,
        wabaId: wabaIdA,
        displayPhoneNumber: "+91 98100 11111",
        accessToken: `EAAB_SECRET_TOKEN_A_${stamp}`,
        appSecret: tenantASecret,
        verifyToken: tenantAVerify,
        status: "active",
      },
    })
    assert(
      connA.status === 200 &&
        connA.data?.success &&
        connA.data?.data?.active === true &&
        !connA.data?.data?.accessToken &&
        !connA.data?.data?.appSecret,
      "Tenant A configured via POST /whatsapp-cloud/connect without leaking accessToken or appSecret"
    )

    // Duplicate phoneNumberId across Tenant B must reject with HTTP 409
    const conflictB = await httpRequest(baseUrl, "POST", "/api/integrations/whatsapp-cloud/connect", {
      token: tokenB,
      body: {
        phoneNumberId: phoneIdA,
        displayPhoneNumber: "+91 98200 22222",
        accessToken: `EAAB_SECRET_TOKEN_B_${stamp}`,
      },
    })
    assert(
      conflictB.status === 409,
      "Duplicate phoneNumberId assignment across Tenant B is rejected with HTTP 409"
    )

    const connB = await httpRequest(baseUrl, "POST", "/api/integrations/whatsapp-cloud/connect", {
      token: tokenB,
      body: {
        phoneNumberId: phoneIdB,
        displayPhoneNumber: "+91 98200 22222",
        accessToken: `EAAB_SECRET_TOKEN_B_${stamp}`,
        appSecret: tenantBSecret,
        verifyToken: tenantBVerify,
        status: "active",
      },
    })
    assert(connB.status === 200 && connB.data?.data?.active === true, "Tenant B configured with distinct phoneNumberId")

    // 2. GET /api/integrations/whatsapp-cloud/status returns masked credentials scoped strictly to Tenant A
    const statusA = await httpRequest(baseUrl, "GET", "/api/integrations/whatsapp-cloud/status", { token: tokenA })
    assert(
      statusA.status === 200 &&
        statusA.data?.data?.active === true &&
        statusA.data?.data?.displayPhoneNumber === "+91 98100 11111" &&
        statusA.data?.data?.phoneNumberIdMasked &&
        statusA.data?.data?.accessToken === undefined &&
        statusA.data?.data?.appSecret === undefined &&
        statusA.data?.data?.tenantWebhookUrl?.includes(tenantA),
      "GET /whatsapp-cloud/status returns masked credentials & tenantWebhookUrl strictly scoped to Tenant A"
    )

    // 3. Per-Tenant Webhook Handshake (GET /webhooks/whatsapp/:tenantId)
    const challengeRes = await httpRequest(
      baseUrl,
      "GET",
      `/api/integrations/webhooks/whatsapp/${tenantA}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(tenantAVerify)}&hub.challenge=CHALLENGE_OK_123`
    )
    assert(
      challengeRes.status === 200 && String(challengeRes.data) === "CHALLENGE_OK_123",
      "Per-tenant GET /webhooks/whatsapp/:tenantId verifies tenant-specific verify_token"
    )

    // 4. Inbound Click-to-WhatsApp Ad #1 message via per-tenant signed POST webhook -> Tenant A only
    const ctwaPayload1 = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: wabaIdA,
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: phoneIdA },
                contacts: [{ wa_id: "919876500123", profile: { name: "Kavita Sharma" } }],
                messages: [
                  {
                    id: `wamid_ctwa1_${stamp}`,
                    from: "919876500123",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "Interested in Implant Offer" },
                    referral: {
                      source_url: "https://fb.me/implant-ad-1",
                      source_id: "ad_ctwa_101",
                      source_type: "ad",
                      headline: "50% Off Dental Implants",
                      body: "Book a free consultation today",
                      ctwa_clid: "CTWA_CLID_ALPHA_1",
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    }
    const rawCtwa1 = JSON.stringify(ctwaPayload1)
    const webhookRes1 = await httpRequest(baseUrl, "POST", `/api/integrations/webhooks/whatsapp/${tenantA}`, {
      body: rawCtwa1,
      headers: { "x-hub-signature-256": signPayload(rawCtwa1, tenantASecret) },
    })
    assert(
      webhookRes1.status === 200 && webhookRes1.data?.success && webhookRes1.data?.data?.messagesCount === 1,
      "POST /webhooks/whatsapp/:tenantId accepts valid tenant App Secret signature & ingests CTWA Ad #1"
    )

    const [leadA, countB] = await Promise.all([
      Lead.findOne({ tenantId: tenantA, phoneNormalized: "+919876500123" })
        .setOptions({ skipTenantFilter: true })
        .lean(),
      Lead.countDocuments({ tenantId: tenantB }).setOptions({ skipTenantFilter: true }),
    ])

    assert(countB === 0, "Zero cross-tenant leakage: Tenant B has 0 leads from Tenant A CTWA webhook")
    assert(
      leadA &&
        String(leadA.workspaceId) === String(wsA._id) &&
        leadA.source === "WhatsApp Cloud API" &&
        leadA.attribution?.firstTouch?.source === "whatsapp_ads" &&
        leadA.attribution?.firstTouch?.medium === "ctwa_ad" &&
        leadA.attribution?.firstTouch?.campaign === "50% Off Dental Implants" &&
        leadA.attribution?.firstTouch?.content === "ad_ctwa_101" &&
        leadA.attribution?.firstTouch?.term === "ad" &&
        leadA.attribution?.firstTouch?.fbclid === "CTWA_CLID_ALPHA_1" &&
        leadA.metadata?.ctwaClid === "CTWA_CLID_ALPHA_1" &&
        leadA.metadata?.adHeadline === "50% Off Dental Implants" &&
        leadA.metadata?.ctwaReferral?.source_id === "ad_ctwa_101",
      "Lead stores full Click-to-WhatsApp Ad attribution & metadata scoped to Tenant A default workspace"
    )

    const waEvent = await IntegrationEvent.findOne({
      tenantId: tenantA,
      integrationType: "whatsapp",
      idempotencyKey: `wa_cloud_wamid_ctwa1_${stamp}`,
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      waEvent && waEvent.status === "processed" && waEvent.normalizedPayload?.utmSource === "whatsapp_ads",
      "Inbound Cloud API webhook creates IntegrationEvent entry for Event Ledger"
    )

    // 5. Repeat lead clicking a SECOND Click-to-WhatsApp Ad updates lastTouch & metadata while keeping firstTouch
    const ctwaPayload2 = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: wabaIdA,
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: phoneIdA },
                contacts: [{ wa_id: "919876500123", profile: { name: "Kavita Sharma" } }],
                messages: [
                  {
                    id: `wamid_ctwa2_${stamp}`,
                    from: "919876500123",
                    timestamp: String(Math.floor(Date.now() / 1000) + 10),
                    type: "text",
                    text: { body: "Saw your Whitening ad too" },
                    referral: {
                      source_url: "https://fb.me/whitening-ad-2",
                      source_id: "ad_ctwa_202",
                      source_type: "ad",
                      headline: "Laser Teeth Whitening Special",
                      ctwa_clid: "CTWA_CLID_ALPHA_2",
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    }
    const rawCtwa2 = JSON.stringify(ctwaPayload2)
    await httpRequest(baseUrl, "POST", `/api/integrations/webhooks/whatsapp/${tenantA}`, {
      body: rawCtwa2,
      headers: { "x-hub-signature-256": signPayload(rawCtwa2, tenantASecret) },
    })

    const leadAUpdated = await Lead.findById(leadA._id).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadAUpdated &&
        leadAUpdated.attribution?.firstTouch?.campaign === "50% Off Dental Implants" &&
        leadAUpdated.attribution?.lastTouch?.campaign === "Laser Teeth Whitening Special" &&
        leadAUpdated.attribution?.lastTouch?.content === "ad_ctwa_202" &&
        leadAUpdated.attribution?.lastTouch?.fbclid === "CTWA_CLID_ALPHA_2" &&
        leadAUpdated.metadata?.utmCampaign === "Laser Teeth Whitening Special" &&
        leadAUpdated.metadata?.adHeadline === "Laser Teeth Whitening Special",
      "Repeat lead clicking CTWA Ad #2 preserves firstTouch and updates lastTouch + metadata"
    )

    // 6. Outbound direct CRM send saves workspaceId & normalizedPhone on WhatsAppMessage
    const outRes = await httpRequest(baseUrl, "POST", `/api/leads/${leadA._id}/whatsapp-messages`, {
      token: tokenA,
      body: { message: "Hello Kavita, thanks for reaching out!" },
    })
    assert(
      outRes.status === 200 &&
        outRes.data?.success &&
        String(outRes.data?.data?.workspaceId) === String(wsA._id) &&
        outRes.data?.data?.normalizedPhone === "+919876500123" &&
        outRes.data?.data?.direction === "outbound",
      "POST /api/leads/:id/whatsapp-messages sends outbound message & persists workspaceId + normalizedPhone"
    )
  } finally {
    const tenants = [tenantA, tenantB]
    await Promise.all([
      Lead.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      WhatsAppMessage.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Activity.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Integration.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Workspace.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      AuditLog.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true, allowTenantPurge: true }),
      User.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Account.deleteMany({ accountId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
    ])

    const [remLeads, remMsgs, remEvts, remIntg, remUsers, remAccounts] = await Promise.all([
      Lead.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      WhatsAppMessage.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Integration.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Account.countDocuments({ accountId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
    ])

    assert(
      remLeads === 0 && remMsgs === 0 && remEvts === 0 && remIntg === 0 && remUsers === 0 && remAccounts === 0,
      `Cleanup verified: 0 synthetic records remain in MongoDB (leads=${remLeads}, msgs=${remMsgs}, events=${remEvts})`
    )

    await new Promise((resolve) => server.close(resolve))
    await mongoose.disconnect()
  }

  console.log("\n===============================================================================")
  console.log(`  SUMMARY: ${passed} PASSED, ${failed} FAILED`)
  console.log("===============================================================================")
  if (failed > 0) process.exit(1)
}

run().catch((err) => {
  console.error("Verification fatal error:", err)
  process.exit(1)
})
