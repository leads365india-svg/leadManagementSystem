/**
 * Regression Verification: HTML / Website Integration Source Resolution
 *
 * Reproduces and verifies the fix for HTML integrations (type: "html",
 * blank settings.leadSource, no payload source / utm_source — e.g. Universal SDK forms)
 * resolving to "Website" instead of raw "Html", while preserving explicit
 * payload source, utm_source, customFields, settings.leadSource, and fieldMapping overrides.
 */

process.env.NODE_ENV = "test"

const path = require("path")
require("dotenv").config({ path: path.resolve(__dirname, "../.env") })

const assert = require("assert")
const crypto = require("crypto")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const request = require("supertest")

const app = require("../start")
const Lead = require("../models/Lead")
const Account = require("../models/Account")
const User = require("../models/User")
const LeadFeedConfig = require("../models/LeadFeedConfig")
const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { LeadSource, seedDefaultSources, normalizeSource } = require("../models/LeadSource")
const integrationService = require("../services/integrationService")
const { getJwtSecret } = require("../middleware/authMiddleware")
const { hashApiKey, maskSecret, generateApiKey } = require("../utils/cryptoUtils")

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    console.log(`  [PASS] ${name}`)
    passed++
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`)
    failed++
  }
}

async function runTests() {
  console.log("================================================================================")
  console.log("  VERIFY HTML / WEBSITE INTEGRATION SOURCE RESOLUTION")
  console.log("================================================================================")

  if (!process.env.MONGODB_URI) {
    console.error("MONGODB_URI missing from environment")
    process.exit(1)
  }

  await mongoose.connect(process.env.MONGODB_URI)

  const tenantId = `TEST-HTML-SRC-${Date.now()}`
  const createdIntegrationIds = []

  try {
    const adminUser = await User.create({
      tenantId,
      name: "Source Audit Admin",
      email: `admin.${Date.now()}@htmlsource.test`,
      password: "Password123!",
      role: "account_admin",
      status: "active",
    })

    await Account.create({
      accountId: tenantId,
      companyName: "HTML Source Test Corp",
      displayName: "HTML Source Test Corp",
      adminUserId: adminUser._id,
      adminName: adminUser.name,
      adminEmail: adminUser.email,
      status: "active",
    })

    const token = jwt.sign(
      {
        id: adminUser._id.toString(),
        email: adminUser.email,
        role: adminUser.role,
        tenantId,
        tokenVersion: adminUser.tokenVersion || 1,
      },
      getJwtSecret(),
      { expiresIn: "1h" },
    )

    // Helper to create an integration cleanly
    const createTestIntegration = async ({ name, type, settings = {}, fieldMapping = [] }) => {
      const rawKey = generateApiKey()
      const siteKey = `lf_site_${crypto.randomBytes(16).toString("hex")}`
      const doc = await Integration.create({
        tenantId,
        name,
        type,
        status: "active",
        apiKeyHash: hashApiKey(rawKey),
        apiKeyMasked: maskSecret(rawKey),
        siteKey,
        fieldMapping,
        settings: {
          websiteDomain: "https://www.leads365.in/",
          allowedOrigins: ["https://www.leads365.in"],
          duplicateHandling: "allow",
          ...settings,
        },
      })
      createdIntegrationIds.push(doc._id)
      return { doc, rawKey, siteKey }
    }

    // 1. Exact reproduction of ACC-5AC33C22 (leads365 Html Integration + Universal Form SDK payload)
    await check("1. HTTP POST /api/integrations/leads/website for html integration without source resolves to 'Website' (not 'Html')", async () => {
      const { doc, siteKey } = await createTestIntegration({
        name: "leads365",
        type: "html",
        settings: { leadSource: "" },
      })

      const res = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", siteKey)
        .send({
          name: "Aryan Demo Lead",
          email: `aryan.demo.${Date.now()}@example.com`,
          phone: "+919571168462",
          company: "",
          message: "Demo inquiry",
          customFields: [
            {
              key: "sources",
              label: "Website Forms & Landing Pages",
              value: ["Meta Ads", "Google Ads", "IndiaMART"],
              type: "checkbox",
              order: 1,
            },
          ],
          formId: "demo-request-form",
          landingPage: "https://www.leads365.in/contact",
          referrer: "https://www.leads365.in/",
          idempotencyKey: `sub_${Date.now()}_html_repro`,
          utm_source: "",
          utm_medium: "",
          utm_campaign: "",
          utm_term: "",
          utm_content: "",
          gclid: "",
          fbclid: "",
        })

      assert.strictEqual(res.status, 201, `Expected HTTP 201, got ${res.status}: ${JSON.stringify(res.body)}`)
      const lead = await Lead.findById(res.body.data.id).lean()
      assert(lead, "Lead document must exist")
      assert.strictEqual(lead.source, "Website", `Expected lead.source='Website', got '${lead.source}'`)
      assert.strictEqual(lead.attribution?.firstTouch?.source, "Website")
      assert.strictEqual(lead.attribution?.lastTouch?.source, "Website")
      assert.strictEqual(lead.metadata?.receivedVia, "html_webhook")

      const event = await IntegrationEvent.findOne({ tenantId, integrationId: doc._id }).sort({ createdAt: -1 }).lean()
      assert(event, "IntegrationEvent must exist")
      assert.strictEqual(event.source, "Website", `Expected event.source='Website', got '${event.source}'`)
    })

    // 2. HTML integration with ?utm_source=google_ads resolves to canonical Google Ads
    await check("2. HTML integration with utm_source='google_ads' resolves lead.source='Google Ads' and keeps raw firstTouch utm", async () => {
      const { siteKey } = await createTestIntegration({
        name: "leads365 utm",
        type: "html",
        settings: { leadSource: "" },
      })

      const res = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", siteKey)
        .send({
          name: "UTM Prospect",
          email: `utm.${Date.now()}@example.com`,
          phone: "+919876540001",
          utm_source: "google_ads",
          landingPage: "https://www.leads365.in/contact?utm_source=google_ads",
        })

      assert.strictEqual(res.status, 201)
      const lead = await Lead.findById(res.body.data.id).lean()
      assert.strictEqual(lead.source, "Google Ads")
      assert.strictEqual(lead.attribution?.firstTouch?.source, "google_ads")
    })

    // 3. HTML integration with configured settings.leadSource
    await check("3. HTML integration respects configured settings.leadSource when payload omits source", async () => {
      const { siteKey } = await createTestIntegration({
        name: "leads365 configured",
        type: "html",
        settings: { leadSource: "Demo Request Form" },
      })

      const res = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", siteKey)
        .send({
          name: "Configured Source Lead",
          email: `cfg.${Date.now()}@example.com`,
          phone: "+919876540002",
          utm_source: "",
        })

      assert.strictEqual(res.status, 201)
      const lead = await Lead.findById(res.body.data.id).lean()
      assert.strictEqual(lead.source, "Demo Request Form")
    })

    // 4. HTML integration with explicit payload source (matching Medical365 / custom script)
    await check("4. HTML integration respects explicit payload source ('Partner Microsite' and 'Website Form (Plain HTML)')", async () => {
      const { siteKey } = await createTestIntegration({
        name: "leads365 payload source",
        type: "html",
        settings: { leadSource: "Fallback Source" },
      })

      const resCustom = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", siteKey)
        .send({
          name: "Partner Lead",
          email: `partner.${Date.now()}@example.com`,
          phone: "+919876540003",
          source: "Partner Microsite",
        })

      assert.strictEqual(resCustom.status, 201)
      const leadCustom = await Lead.findById(resCustom.body.data.id).lean()
      assert.strictEqual(leadCustom.source, "Partner Microsite")

      const resHtmlStr = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", siteKey)
        .send({
          name: "Static HTML Form Lead",
          email: `static.${Date.now()}@example.com`,
          phone: "+919876540004",
          source: "Website Form (Plain HTML)",
        })

      assert.strictEqual(resHtmlStr.status, 201)
      const leadHtmlStr = await Lead.findById(resHtmlStr.body.data.id).lean()
      assert.strictEqual(leadHtmlStr.source, "Website")
    })

    // 5. HTML integration with fieldMapping to targetField: "source" (from SDK customFields array & defaultValue)
    await check("5. HTML integration applies fieldMapping -> source (SDK customFields array + defaultValue)", async () => {
      const { siteKey: sdkMapKey } = await createTestIntegration({
        name: "leads365 mapped cf",
        type: "html",
        settings: { leadSource: "" },
        fieldMapping: [
          { sourceField: "lead_channel", targetField: "source", transform: "trim", defaultValue: "Fallback Channel" },
        ],
      })

      const resCf = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", sdkMapKey)
        .send({
          name: "Mapped Custom Field Lead",
          email: `mappedcf.${Date.now()}@example.com`,
          phone: "+919876540005",
          customFields: [{ key: "lead_channel", label: "Lead Channel", value: "  Webinar Signup  ", type: "text", order: 1 }],
        })

      assert.strictEqual(resCf.status, 201)
      const leadCf = await Lead.findById(resCf.body.data.id).lean()
      assert.strictEqual(leadCf.source, "Webinar Signup")

      const resDef = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", sdkMapKey)
        .send({
          name: "Mapped Default Lead",
          email: `mappeddef.${Date.now()}@example.com`,
          phone: "+919876540006",
          customFields: [],
        })

      assert.strictEqual(resDef.status, 201)
      const leadDef = await Lead.findById(resDef.body.data.id).lean()
      assert.strictEqual(leadDef.source, "Fallback Channel")
    })

    // 6. SDK hidden input name="source" sent inside customFields array promotes cleanly
    await check("6. SDK form field named 'source' inside customFields array promotes to lead.source", async () => {
      const { siteKey } = await createTestIntegration({
        name: "leads365 cf source input",
        type: "html",
        settings: { leadSource: "" },
      })

      const res = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", siteKey)
        .send({
          name: "Hidden Source Input Lead",
          email: `cfsrc.${Date.now()}@example.com`,
          phone: "+919876540007",
          customFields: [{ key: "source", label: "Source", value: "Pricing Modal", type: "hidden", order: 1 }],
        })

      assert.strictEqual(res.status, 201)
      const lead = await Lead.findById(res.body.data.id).lean()
      assert.strictEqual(lead.source, "Pricing Modal")
    })

    // 7. All website integration types default to 'Website' (never raw type slug) while keeping custom leadSource
    await check("7. Website integration types (website/html/php/react/nextjs/wordpress/wix) default to 'Website' and respect custom leadSource", async () => {
      for (const type of ["website", "html", "php", "react", "nextjs", "wordpress", "wix"]) {
        assert.strictEqual(
          integrationService.resolveDefaultIntegrationSource({ type, settings: { leadSource: "" } }),
          "Website",
          `Type '${type}' without leadSource should default to 'Website'`,
        )
      }
      assert.strictEqual(
        integrationService.resolveDefaultIntegrationSource({ type: "webhook", settings: { leadSource: "" } }),
        "webhook",
        "Non-website type 'webhook' retains its type fallback",
      )
      assert.strictEqual(
        integrationService.resolveDefaultIntegrationSource({ type: "php", settings: { leadSource: "PHP Backend" } }),
        "PHP Backend",
        "Configured settings.leadSource always takes precedence",
      )

      const { siteKey: phpKey } = await createTestIntegration({
        name: "PHP Custom",
        type: "php",
        settings: { leadSource: "PHP Backend" },
      })
      const phpRes = await request(app)
        .post("/api/integrations/leads/website")
        .set("Origin", "https://www.leads365.in")
        .set("x-site-key", phpKey)
        .send({
          name: "PHP Lead",
          email: `php.${Date.now()}@example.com`,
          phone: "+919876540008",
        })
      assert.strictEqual(phpRes.status, 201)
      const phpLead = await Lead.findById(phpRes.body.data.id).lean()
      assert.strictEqual(phpLead.source, "Php Backend")
    })

    // 8. normalizeSource & POST /api/integrations/:id/test
    await check("8. normalizeSource treats 'html'/'html_webhook' as 'Website' (unseeded & seeded) and /:id/test uses 'Website'", async () => {
      assert.strictEqual(await normalizeSource(tenantId, "html"), "Website")
      assert.strictEqual(await normalizeSource(tenantId, "html_webhook"), "Website")
      assert.strictEqual(await normalizeSource(tenantId, "html_form"), "Website")
      assert.strictEqual(await normalizeSource(tenantId, "medical_expo_2026"), "Medical Expo 2026")

      await seedDefaultSources(tenantId)
      assert.strictEqual(await normalizeSource(tenantId, "html"), "Website")
      assert.strictEqual(await normalizeSource(tenantId, "html_webhook"), "Website")
      assert.strictEqual(await normalizeSource(tenantId, "medical_expo_2026"), "Medical Expo 2026")

      const { doc } = await createTestIntegration({
        name: "leads365",
        type: "html",
        settings: { leadSource: "" },
      })
      const testRes = await request(app)
        .post(`/api/integrations/${doc._id}/test`)
        .set("Authorization", `Bearer ${token}`)
        .send({ createRealLead: true, payload: { name: "Real Test Html", phone: "+919876540009", email: `realtest.${Date.now()}@example.com` } })

      assert.strictEqual(testRes.status, 200, `Expected 200, got ${testRes.status}: ${JSON.stringify(testRes.body)}`)
      const createdId = testRes.body?.data?.data?.id
      assert(createdId, "Test endpoint should return created lead id")
      const lead = await Lead.findById(createdId).lean()
      assert.strictEqual(lead.source, "Website")
    })
  } finally {
    await Promise.all([
      Integration.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      Lead.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      LeadSource.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      LeadFeedConfig.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      User.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      Account.deleteMany({ accountId: tenantId }).setOptions({ skipTenantFilter: true }),
    ])
    await mongoose.disconnect()
  }

  console.log("================================================================================")
  console.log(`  SUMMARY: ${passed} Passed, ${failed} Failed`)
  console.log("================================================================================")
  process.exit(failed > 0 ? 1 : 0)
}

runTests().catch((err) => {
  console.error("FATAL ERROR:", err)
  process.exit(1)
})
