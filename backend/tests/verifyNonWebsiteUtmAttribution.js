process.env.NODE_ENV = "test"
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") })

const crypto = require("crypto")
const http = require("http")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const app = require("../start")
const { getJwtSecret } = require("../middleware/authMiddleware")
const Account = require("../models/Account")
const User = require("../models/User")
const Lead = require("../models/Lead")
const Activity = require("../models/Activity").Activity || require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const { LeadSource } = require("../models/LeadSource")
const { LeadConcurrencyLock } = require("../models/LeadConcurrencyLock")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")
const { IdempotencyReservation } = require("../models/IdempotencyReservation")

const { buildNonWebsiteLeadAttribution, stripUtmKeysFromNotes } = require("../utils/leadAttribution")
const metaService = require("../services/metaService")
const googleAdsService = require("../services/googleAdsService")
const indiamartService = require("../services/indiamartService")
const genericConnectorService = require("../services/genericConnectorService")
const directoryService = require("../services/directoryLeadFeedService")
const shopifyService = require("../services/shopifyService")
const whatsappService = require("../services/whatsappService")
const whatsappQrService = require("../services/whatsappQrService")
const integrationService = require("../services/integrationService")
const { hashApiKey } = require("../utils/cryptoUtils")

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

function httpJson(baseUrl, method, path, { token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(path, baseUrl)
    const bodyStr = body !== undefined ? JSON.stringify(body) : null
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(bodyStr ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyStr) } : {}),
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

async function run() {
  console.log("===============================================================================")
  console.log("  Verify Non-Website Per-Ad & UTM Attribution Pipeline")
  console.log("===============================================================================")

  // 1. Static unit assertions for leadAttribution utility
  const unitAttr = buildNonWebsiteLeadAttribution(
    {
      query: { utm_campaign: "query_override_campaign", utm_id: "UTMID_999" },
      body: { utmCampaign: "body_campaign", utm_content: "carousel_b" },
      landingUrl: "/products/test?utm_source=landing_src&utm_medium=landing_med",
    },
    {
      source: "fallback_src",
      medium: "fallback_med",
      campaign: "fallback_camp",
      content: "fallback_ad",
      term: "fallback_term",
    }
  )

  assert(
    unitAttr.resolved.utmCampaign === "query_override_campaign" &&
      unitAttr.resolved.utmContent === "carousel_b" &&
      unitAttr.resolved.utmId === "UTMID_999" &&
      unitAttr.resolved.utmSource === "landing_src" &&
      unitAttr.resolved.utmMedium === "landing_med" &&
      unitAttr.resolved.utmTerm === "fallback_term",
    "buildNonWebsiteLeadAttribution merges query > body > URL > channel defaults cleanly"
  )

  const cleanedNotes = stripUtmKeysFromNotes({
    utm_source: "fb",
    utmCampaign: "camp",
    utm_id: "123",
    budget: "10L",
  })
  assert(
    !Object.prototype.hasOwnProperty.call(cleanedNotes, "utm_source") &&
      !Object.prototype.hasOwnProperty.call(cleanedNotes, "utmCampaign") &&
      !Object.prototype.hasOwnProperty.call(cleanedNotes, "utm_id") &&
      cleanedNotes.budget === "10L",
    "stripUtmKeysFromNotes removes raw UTM keys while preserving business fields"
  )

  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/leads365"
  await mongoose.connect(mongoUri)

  const suffix = `${Date.now()}_${Math.floor(Math.random() * 1000)}`
  const tenantId = `verify_utm_${suffix}`
  const server = http.createServer(app)

  try {
    const adminUser = await User.create({
      _id: new mongoose.Types.ObjectId(),
      tenantId,
      name: "UTM Admin",
      email: `admin_${suffix}@utmverify.test`,
      password: "Password123!",
      role: "account_admin",
      status: "active",
    })

    await Account.create({
      accountId: tenantId,
      companyName: `UTM Verify Org ${suffix}`,
      displayName: `UTM Verify Org ${suffix}`,
      adminUserId: adminUser._id,
      adminName: adminUser.name,
      adminEmail: adminUser.email,
      status: "active",
      planSlug: "custom",
      subscriptionStatus: "active",
    })
    const token = makeJwt(adminUser)

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    const { port } = server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    // --- 2. Meta Lead Ads: Ad #1 (Fallback) vs Ad #2 (Explicit hidden field_data UTMs) ---
    const metaIntegration = new Integration({
      tenantId,
      type: "meta",
      name: "Meta Verify Page",
      status: "active",
      settings: { pageId: `page_${suffix}`, duplicateHandling: "reject" },
    })
    metaIntegration.setCredentials({
      pageId: `page_${suffix}`,
      pageAccessToken: "fake_page_token_for_mock_fetch",
    })
    await metaIntegration.save()

    const mockMetaLeads = {
      [`lg_ad1_${suffix}`]: {
        id: `lg_ad1_${suffix}`,
        platform: "fb",
        form_id: "form_meta_winter",
        ad_id: "ad_id_111",
        ad_name: "Winter Offer Carousel Ad #1",
        adset_id: "adset_111",
        adset_name: "Mumbai Doctors 25-45",
        campaign_id: "camp_111",
        campaign_name: "Winter Ortho Campaign",
        field_data: [
          { name: "full_name", values: ["Ananya Rao"] },
          { name: "email", values: [`ananya.${suffix}@meta.test`] },
          { name: "phone_number", values: ["+919811100001"] },
          { name: "specialty", values: ["Orthopedics"] },
        ],
      },
      [`lg_ad2_${suffix}`]: {
        id: `lg_ad2_${suffix}`,
        platform: "ig",
        form_id: "form_meta_summer",
        ad_id: "ad_id_222",
        ad_name: "IG Reels Video Ad #2",
        adset_id: "adset_222",
        adset_name: "Delhi Clinics",
        campaign_id: "camp_222",
        campaign_name: "Summer Reel Campaign",
        field_data: [
          { name: "full_name", values: ["Vikram Nair"] },
          { name: "email", values: [`vikram.${suffix}@meta.test`] },
          { name: "phone_number", values: ["+919811100002"] },
          { name: "utm_source", values: ["instagram_reels"] },
          { name: "utm_medium", values: ["paid_video"] },
          { name: "utm_campaign", values: ["Explicit IG Summer"] },
          { name: "utm_content", values: ["Reel Creative B"] },
          { name: "utm_term", values: ["clinic_owners"] },
          { name: "utm_id", values: ["META_UTM_222"] },
          { name: "budget", values: ["25L"] },
        ],
      },
    }

    const customMetaFetch = async (url) => {
      for (const [id, data] of Object.entries(mockMetaLeads)) {
        if (url.includes(`/${id}`)) {
          return { ok: true, status: 200, json: async () => data }
        }
      }
      if (url.includes("ad_id_")) {
        return { ok: true, status: 200, json: async () => ({}) }
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: "Not found" } }) }
    }

    const resMeta1 = await metaService.processMetaLeadIntake({
      tenantId,
      integrationId: metaIntegration._id,
      leadgenId: `lg_ad1_${suffix}`,
      customFetch: customMetaFetch,
    })
    const resMeta2 = await metaService.processMetaLeadIntake({
      tenantId,
      integrationId: metaIntegration._id,
      leadgenId: `lg_ad2_${suffix}`,
      customFetch: customMetaFetch,
    })

    const leadMeta1 = await Lead.findById(resMeta1.leadId).setOptions({ skipTenantFilter: true }).lean()
    const leadMeta2 = await Lead.findById(resMeta2.leadId).setOptions({ skipTenantFilter: true }).lean()

    assert(
      leadMeta1 &&
        leadMeta1.source === "Facebook" &&
        leadMeta1.attribution?.firstTouch?.source === "facebook" &&
        leadMeta1.attribution?.firstTouch?.medium === "paid_social" &&
        leadMeta1.attribution?.firstTouch?.campaign === "Winter Ortho Campaign" &&
        leadMeta1.attribution?.firstTouch?.content === "Winter Offer Carousel Ad #1" &&
        leadMeta1.attribution?.firstTouch?.term === "Mumbai Doctors 25-45" &&
        leadMeta1.attribution?.firstTouch?.adId === "ad_id_111" &&
        leadMeta1.metadata?.utmCampaign === "Winter Ortho Campaign" &&
        leadMeta1.metadata?.utmContent === "Winter Offer Carousel Ad #1",
      "Meta Ad #1 (FB) saves full fallback UTM + ad attribution in attribution & metadata"
    )

    assert(
      leadMeta2 &&
        leadMeta2.source === "Instagram" &&
        leadMeta2.attribution?.firstTouch?.source === "instagram_reels" &&
        leadMeta2.attribution?.firstTouch?.medium === "paid_video" &&
        leadMeta2.attribution?.firstTouch?.campaign === "Explicit IG Summer" &&
        leadMeta2.attribution?.firstTouch?.content === "Reel Creative B" &&
        leadMeta2.attribution?.firstTouch?.utmId === "META_UTM_222" &&
        !String(leadMeta2.message || "").includes("utm_source") &&
        String(leadMeta2.message || "").includes("budget: 25L"),
      "Meta Ad #2 (IG) overrides with hidden field_data UTMs + utmId and strips UTMs from Lead.message"
    )

    // --- 3. Google Lead Forms (query override + user_column_data UTMs stripped + creativeId fallback) ---
    const googleSecret = `goog_sec_${suffix}`
    const googleIntegration = new Integration({
      tenantId,
      type: "google_ads",
      name: "Google Ads Verify",
      status: "active",
      apiKeyHash: hashApiKey(googleSecret),
      settings: { duplicateHandling: "reject" },
    })
    googleIntegration.setCredentials({ googleKey: googleSecret })
    await googleIntegration.save()

    const googRes = await googleAdsService.processGoogleLead({
      payload: {
        lead_id: `goog_lead_${suffix}`,
        form_id: "g_form_1",
        campaign_id: "g_camp_88",
        campaign_name: "Search Clinic Lead Form",
        adgroup_id: "g_adg_44",
        creative_id: "g_cr_77",
        gcl_id: `GCLID_${suffix}`,
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Rohan Mehta" },
          { column_id: "EMAIL", string_value: `rohan.${suffix}@google.test` },
          { column_id: "PHONE_NUMBER", string_value: "+919822200003" },
          { column_id: "utm_id", string_value: "GOOG_UTMID_77" },
          { column_id: "CLINIC_SIZE", column_name: "Clinic Size", string_value: "10+ beds" },
        ],
      },
      query: { utm_term: "dental_software_mumbai" },
      integration: googleIntegration,
      tenantId,
    })

    const leadGoogle = await Lead.findById(googRes.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadGoogle &&
        leadGoogle.attribution?.firstTouch?.source === "google" &&
        leadGoogle.attribution?.firstTouch?.medium === "cpc" &&
        leadGoogle.attribution?.firstTouch?.campaign === "Search Clinic Lead Form" &&
        leadGoogle.attribution?.firstTouch?.content === "g_cr_77" &&
        leadGoogle.attribution?.firstTouch?.term === "dental_software_mumbai" &&
        leadGoogle.attribution?.firstTouch?.utmId === "GOOG_UTMID_77" &&
        leadGoogle.attribution?.firstTouch?.adSetId === "g_adg_44" &&
        leadGoogle.metadata?.utmContent === "g_cr_77" &&
        !String(leadGoogle.message || "").includes("GOOG_UTMID_77") &&
        String(leadGoogle.message || "").includes("Clinic Size: 10+ beds"),
      "Google Lead Form captures query + column UTMs, creativeId -> utm_content, strips UTMs from message"
    )

    // --- 4. IndiaMART (explicit query + valid IntegrationEvent schema) ---
    const imIntegration = new Integration({
      tenantId,
      type: "indiamart",
      name: "IndiaMART Verify",
      status: "active",
      settings: { duplicateHandling: "reject" },
    })
    await imIntegration.save()

    const imRes = await indiamartService.processIndiaMartInquiry({
      inquiry: {
        UNIQUE_QUERY_ID: `IM_${suffix}`,
        SENDER_NAME: "Suresh Traders",
        SENDER_MOBILE: "+919833300004",
        SENDER_EMAIL: `suresh.${suffix}@im.test`,
        SENDER_CITY: "Pune",
        PRODUCT_NAME: "Industrial Compressor",
        QUERY_TYPE: "P",
      },
      query: { utm_id: "IM_UTM_55" },
      integration: imIntegration,
      tenantId,
    })

    const leadIM = await Lead.findById(imRes.leadId).setOptions({ skipTenantFilter: true }).lean()
    const evtIM = await IntegrationEvent.findOne({
      tenantId,
      idempotencyKey: `indiamart_inquiry_IM_${suffix}`,
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      leadIM &&
        evtIM &&
        evtIM.integrationType === "indiamart" &&
        Boolean(evtIM.rawPayload?.UNIQUE_QUERY_ID) &&
        leadIM.attribution?.firstTouch?.source === "indiamart" &&
        leadIM.attribution?.firstTouch?.campaign === "Industrial Compressor" &&
        leadIM.attribution?.firstTouch?.utmId === "IM_UTM_55" &&
        leadIM.metadata?.utmTerm === "Pune_buyer",
      "IndiaMART captures fallback + explicit UTM, mirrors metadata, and logs valid IntegrationEvent fields"
    )

    // --- 5. Generic Connector (camelCase UTMs stripped from Additional Details + query UTMs) ---
    const genIntegration = new Integration({
      tenantId,
      type: "generic",
      name: "Zapier Verify",
      status: "active",
      apiKeyHash: hashApiKey(`gen_sec_${suffix}`),
      settings: { duplicateHandling: "reject" },
    })
    await genIntegration.save()

    const genRes = await genericConnectorService.processGenericLead({
      payload: {
        lead_id: `gen_${suffix}`,
        name: "Neha Kapoor",
        email: `neha.${suffix}@zap.test`,
        phone: "+919844400005",
        utmCampaign: "Partner Webinar Q3",
        adName: "Partner Banner #3",
        utmId: "ZAP_ID_3",
        planInterest: "Enterprise",
      },
      query: { utm_term: "b2b_saas" },
      integration: genIntegration,
      tenantId,
    })

    const leadGen = await Lead.findById(genRes.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadGen &&
        leadGen.source === "Zapier" &&
        leadGen.attribution?.firstTouch?.campaign === "Partner Webinar Q3" &&
        leadGen.attribution?.firstTouch?.content === "Partner Banner #3" &&
        leadGen.attribution?.firstTouch?.term === "b2b_saas" &&
        leadGen.attribution?.firstTouch?.utmId === "ZAP_ID_3" &&
        !String(leadGen.message || "").includes("utmCampaign") &&
        !String(leadGen.message || "").includes("utmId") &&
        String(leadGen.message || "").includes("planInterest: Enterprise"),
      "Generic connector maps camelCase UTMs/adName, merges query utm_term, strips UTMs from notes"
    )

    // --- 6. Directory Portals (Justdial fallback + 99acres explicit UTM stripped from extraFields) ---
    const jdIntegration = await Integration.create({
      tenantId,
      type: "justdial",
      name: "Justdial Verify",
      status: "active",
      settings: { duplicateHandling: "reject" },
    })
    const jdRes = await directoryService.processDirectoryLead({
      provider: "justdial",
      payload: {
        leadid: `JD_UTM_${suffix}`,
        name: "Kiran Patel",
        mobile: "+919855500006",
        category: "Dental Implant",
        leadtype: "Hot Lead",
        city: "Ahmedabad",
        area: "Navrangpura",
      },
      integration: jdIntegration,
      tenantId,
    })
    const leadJD = await Lead.findById(jdRes.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadJD &&
        leadJD.attribution?.firstTouch?.source === "justdial" &&
        leadJD.attribution?.firstTouch?.campaign === "Dental Implant" &&
        leadJD.attribution?.firstTouch?.content === "Hot Lead" &&
        leadJD.attribution?.firstTouch?.term === "Ahmedabad - Navrangpura" &&
        leadJD.metadata?.utmContent === "Hot Lead",
      "Directory (Justdial) populates campaign, content (leadtype), and term (city - area)"
    )

    const acresIntegration = await Integration.create({
      tenantId,
      type: "99acres",
      name: "99acres Verify",
      status: "active",
      settings: { duplicateHandling: "reject" },
    })
    const acresRes = await directoryService.processDirectoryLead({
      provider: "99acres",
      payload: {
        query_id: `AC_UTM_${suffix}`,
        buyer_name: "Priya Sen",
        buyer_mobile: "+919866600007",
        project_name: "Skyline Towers",
        city: "Noida",
        utm_campaign: "99acres Exclusive",
        utm_content: "Tower B Penthouse",
        utm_id: "AC_UTM_101",
      },
      integration: acresIntegration,
      tenantId,
    })
    const leadAcres = await Lead.findById(acresRes.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadAcres &&
        leadAcres.attribution?.firstTouch?.campaign === "99acres Exclusive" &&
        leadAcres.attribution?.firstTouch?.content === "Tower B Penthouse" &&
        leadAcres.attribution?.firstTouch?.utmId === "AC_UTM_101" &&
        !leadAcres.metadata?.extraFields?.utm_campaign &&
        !leadAcres.metadata?.extraFields?.utm_id,
      "Directory (99acres) overrides with explicit UTMs and excludes utm_* from metadata.extraFields"
    )

    // --- 7. Shopify Webhooks (orders/create landing_site UTM extraction) ---
    const shopDomain = `utmverify-${suffix.replace(/_/g, "")}.myshopify.com`
    const shopIntegration = await Integration.create({
      tenantId,
      type: "shopify",
      name: `Shopify (${shopDomain})`,
      status: "active",
      settings: {
        shopifyShopDomain: shopDomain,
        shopifySharedSecret: `shop_sec_${suffix}`,
        duplicateHandling: "reject",
      },
    })
    const shopBody = {
      id: 9001122,
      order_number: 1042,
      total_price: "4999.00",
      currency: "INR",
      landing_site: "/collections/dental?utm_source=ig_shop&utm_medium=social_shop&utm_campaign=Monsoon%20Offer&utm_content=ShopReel1&utm_id=SHOP_UTM_9",
      referring_site: "https://instagram.com",
      customer: {
        first_name: "Deepak",
        last_name: "Joshi",
        email: `deepak.${suffix}@shop.test`,
        phone: "+919877700008",
      },
    }
    const shopRaw = JSON.stringify(shopBody)
    const shopHmac = crypto
      .createHmac("sha256", shopIntegration.settings.shopifySharedSecret)
      .update(shopRaw, "utf8")
      .digest("base64")

    const shopRes = await shopifyService.processShopifyWebhook({
      rawBody: shopRaw,
      body: shopBody,
      headers: {
        "x-shopify-shop-domain": shopDomain,
        "x-shopify-topic": "orders/create",
        "x-shopify-webhook-id": `wh_shop_${suffix}`,
        "x-shopify-hmac-sha256": shopHmac,
      },
    })
    const leadShop = await Lead.findById(shopRes.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadShop &&
        leadShop.source === "Shopify" &&
        leadShop.attribution?.firstTouch?.source === "ig_shop" &&
        leadShop.attribution?.firstTouch?.medium === "social_shop" &&
        leadShop.attribution?.firstTouch?.campaign === "Monsoon Offer" &&
        leadShop.attribution?.firstTouch?.content === "ShopReel1" &&
        leadShop.attribution?.firstTouch?.utmId === "SHOP_UTM_9",
      "Shopify webhook parses UTMs cleanly from landing_site URL"
    )

    // --- 8. WhatsApp Cloud API (Click-to-WhatsApp Ad referral) & WhatsApp QR ---
    const waCloudIntg = await Integration.create({
      tenantId,
      type: "whatsapp",
      name: "WA Cloud Verify",
      phoneNumberId: `pnid_${suffix}`,
      status: "active",
    })
    void waCloudIntg

    await whatsappService.processWebhookPayload({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: `pnid_${suffix}` },
                contacts: [{ wa_id: "919888800009", profile: { name: "Arjun CTWA" } }],
                messages: [
                  {
                    id: `wamid_${suffix}`,
                    from: "919888800009",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "Interested from your FB ad" },
                    referral: {
                      source_url: "https://fb.me/ctwa1",
                      source_id: "ctwa_ad_555",
                      source_type: "ad",
                      headline: "CTWA Smile Makeover",
                      ctwa_clid: "CTWA_CLID_555",
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    })
    const leadWaCloud = await Lead.findOne({
      tenantId,
      source: "WhatsApp Cloud API",
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      leadWaCloud &&
        leadWaCloud.attribution?.firstTouch?.source === "whatsapp_cloud" &&
        leadWaCloud.attribution?.firstTouch?.medium === "ctwa_ad" &&
        leadWaCloud.attribution?.firstTouch?.campaign === "CTWA Smile Makeover" &&
        leadWaCloud.attribution?.firstTouch?.content === "ctwa_ad_555" &&
        leadWaCloud.attribution?.firstTouch?.fbclid === "CTWA_CLID_555",
      "WhatsApp Cloud API captures Click-to-WhatsApp Ad referral attribution"
    )

    await whatsappQrService.handleMessagesUpsert(
      tenantId,
      [
        {
          key: {
            remoteJid: "919899900010@s.whatsapp.net",
            fromMe: false,
            id: `waqr_${suffix}`,
          },
          pushName: "Meera QR",
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: "Hi from WhatsApp QR" },
        },
      ],
      { tenantId, phoneNumber: "+919000000000" }
    )
    const leadWaQr = await Lead.findOne({
      tenantId,
      source: "WhatsApp",
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      leadWaQr &&
        leadWaQr.attribution?.firstTouch?.source === "whatsapp_qr" &&
        leadWaQr.attribution?.firstTouch?.medium === "whatsapp_inbound" &&
        leadWaQr.attribution?.firstTouch?.campaign === "WhatsApp Inbound" &&
        leadWaQr.attribution?.firstTouch?.term === "inbound_chat",
      "WhatsApp QR Sync attaches default inbound attribution on new lead creation"
    )

    // --- 9. Event Replay (google_ads, generic, indiamart, shopify, justdial preserve full UTMs) ---
    const actor = { id: adminUser._id.toString(), name: "UTM Admin", role: "account_admin" }

    const failedGoogleEvt = await IntegrationEvent.create({
      tenantId,
      integrationId: googleIntegration._id,
      integrationType: "google_ads",
      source: "Google Ads",
      status: "failed",
      idempotencyKey: `goog_replay_${suffix}`,
      rawPayload: {
        lead_id: `goog_replay_${suffix}`,
        form_id: "g_form_replay",
        campaign_id: "g_camp_replay",
        campaign_name: "Replayed Google Campaign",
        creative_id: "g_cr_replay",
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Replayed Google Lead" },
          { column_id: "EMAIL", string_value: `greplay.${suffix}@google.test` },
          { column_id: "PHONE_NUMBER", string_value: "+919800011122" },
        ],
      },
    })
    const replayGoogRes = await integrationService.replayEvent(failedGoogleEvt._id.toString(), { tenantId, actor })
    const leadReplayedGoog = await Lead.findOne({ tenantId, email: `greplay.${suffix}@google.test` })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      replayGoogRes.success &&
        replayGoogRes.status === "replayed" &&
        leadReplayedGoog?.attribution?.firstTouch?.campaign === "Replayed Google Campaign" &&
        leadReplayedGoog?.attribution?.firstTouch?.content === "g_cr_replay",
      "replayEvent routes google_ads through googleAdsService and preserves full UTM attribution"
    )

    const failedGenEvt = await IntegrationEvent.create({
      tenantId,
      integrationId: genIntegration._id,
      integrationType: "generic",
      source: "Zapier",
      status: "failed",
      idempotencyKey: `gen_replay_${suffix}`,
      rawPayload: {
        lead_id: `gen_replay_${suffix}`,
        name: "Replayed Zap Lead",
        email: `zreplay.${suffix}@zap.test`,
        phone: "+919800022233",
        utm_campaign: "Replayed Zapier Camp",
        utm_content: "Zap Ad #9",
      },
    })
    const replayGenRes = await integrationService.replayEvent(failedGenEvt._id.toString(), { tenantId, actor })
    const leadReplayedGen = await Lead.findOne({ tenantId, email: `zreplay.${suffix}@zap.test` })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      replayGenRes.success &&
        replayGenRes.status === "replayed" &&
        leadReplayedGen?.attribution?.firstTouch?.campaign === "Replayed Zapier Camp" &&
        leadReplayedGen?.attribution?.firstTouch?.content === "Zap Ad #9",
      "replayEvent routes generic through genericConnectorService and preserves UTM attribution"
    )

    const failedImEvt = await IntegrationEvent.create({
      tenantId,
      integrationId: imIntegration._id,
      integrationType: "indiamart",
      source: "IndiaMART",
      status: "failed",
      idempotencyKey: `im_replay_${suffix}`,
      rawPayload: {
        UNIQUE_QUERY_ID: `IM_REPLAY_${suffix}`,
        SENDER_NAME: "Replayed IM Buyer",
        SENDER_MOBILE: "+919800033344",
        SENDER_EMAIL: `imreplay.${suffix}@im.test`,
        SENDER_CITY: "Surat",
        PRODUCT_NAME: "CNC Lathe Machine",
        QUERY_TYPE: "W",
      },
    })
    const replayImRes = await integrationService.replayEvent(failedImEvt._id.toString(), { tenantId, actor })
    const leadReplayedIm = await Lead.findOne({ tenantId, email: `imreplay.${suffix}@im.test` })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      replayImRes.success &&
        replayImRes.status === "replayed" &&
        leadReplayedIm?.attribution?.firstTouch?.campaign === "CNC Lathe Machine" &&
        leadReplayedIm?.attribution?.firstTouch?.term === "Surat_buyer",
      "replayEvent routes indiamart through indiamartService and preserves UTM attribution"
    )

    const failedShopEvt = await IntegrationEvent.create({
      tenantId,
      integrationId: shopIntegration._id,
      integrationType: "shopify",
      source: "Shopify",
      status: "failed",
      headers: {
        "x-shopify-shop-domain": shopDomain,
        "x-shopify-topic": "orders/create",
      },
      rawPayload: {
        id: 9009999,
        order_number: 2099,
        total_price: "1999.00",
        currency: "INR",
        landing_site: "/products/kit?utm_campaign=Shopify%20Replay%20Camp&utm_content=KitAd2",
        customer: {
          first_name: "Replayed",
          last_name: "Shopper",
          email: `sreplay.${suffix}@shop.test`,
          phone: "+919800044455",
        },
      },
    })
    const replayShopRes = await integrationService.replayEvent(failedShopEvt._id.toString(), { tenantId, actor })
    const leadReplayedShop = await Lead.findOne({ tenantId, email: `sreplay.${suffix}@shop.test` })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      replayShopRes.success &&
        replayShopRes.status === "replayed" &&
        leadReplayedShop?.attribution?.firstTouch?.campaign === "Shopify Replay Camp" &&
        leadReplayedShop?.attribution?.firstTouch?.content === "KitAd2",
      "replayEvent routes shopify through shopifyService and preserves landing_site UTMs"
    )

    const failedJdEvt = await IntegrationEvent.create({
      tenantId,
      integrationId: jdIntegration._id,
      integrationType: "justdial",
      source: "Justdial",
      status: "failed",
      idempotencyKey: `jd_replay_${suffix}`,
      rawPayload: {
        leadid: `JD_REPLAY_${suffix}`,
        name: "Replayed JD Lead",
        mobile: "+919800055566",
        category: "Modular Wardrobes",
        leadtype: "Premium Lead",
        city: "Jaipur",
      },
    })
    const replayJdRes = await integrationService.replayEvent(failedJdEvt._id.toString(), { tenantId, actor })
    const leadReplayedJd = await Lead.findOne({ tenantId, phone: "+919800055566" })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      replayJdRes.success &&
        replayJdRes.status === "replayed" &&
        leadReplayedJd?.attribution?.firstTouch?.campaign === "Modular Wardrobes" &&
        leadReplayedJd?.attribution?.firstTouch?.content === "Premium Lead" &&
        leadReplayedJd?.attribution?.firstTouch?.term === "Jaipur",
      "replayEvent routes directory (justdial) cleanly and preserves UTM attribution"
    )

    // --- 10. GET /api/leads Per-Ad, Campaign, Source & Search Filtering ---
    const qMetaGroup = await httpJson(baseUrl, "GET", `/api/leads?source=${encodeURIComponent("Meta Ads")}&limit=50`, { token })
    assert(
      qMetaGroup.status === 200 &&
        qMetaGroup.data?.data?.total === 2 &&
        qMetaGroup.data?.data?.leads?.some((l) => l.source === "Facebook") &&
        qMetaGroup.data?.data?.leads?.some((l) => l.source === "Instagram"),
      "GET /api/leads?source=Meta Ads matches both Facebook and Instagram leads (count=2)"
    )

    const qFbOnly = await httpJson(baseUrl, "GET", `/api/leads?source=Facebook&limit=50`, { token })
    assert(
      qFbOnly.status === 200 && qFbOnly.data?.data?.total === 1 && qFbOnly.data?.data?.leads?.[0]?._id === String(leadMeta1._id),
      "GET /api/leads?source=Facebook isolates Ad #1 lead cleanly (count=1)"
    )

    const qAd2 = await httpJson(baseUrl, "GET", `/api/leads?utm=${encodeURIComponent("Reel Creative B")}&limit=50`, { token })
    assert(
      qAd2.status === 200 && qAd2.data?.data?.total === 1 && qAd2.data?.data?.leads?.[0]?._id === String(leadMeta2._id),
      "GET /api/leads?utm=Reel+Creative+B isolates Ad #2 specifically (count=1)"
    )

    const qSearchAd = await httpJson(baseUrl, "GET", `/api/leads?search=${encodeURIComponent("Winter Offer Carousel Ad #1")}&limit=50`, { token })
    assert(
      qSearchAd.status === 200 && qSearchAd.data?.data?.total === 1 && qSearchAd.data?.data?.leads?.[0]?._id === String(leadMeta1._id),
      "GET /api/leads?search=... matches metadata.adName / utmContent"
    )

    const qUtmId = await httpJson(baseUrl, "GET", `/api/leads?utmId=SHOP_UTM_9&limit=50`, { token })
    assert(
      qUtmId.status === 200 && qUtmId.data?.data?.total === 1 && qUtmId.data?.data?.leads?.[0]?.source === "Shopify",
      "GET /api/leads?utmId=SHOP_UTM_9 filters Shopify lead by utm_id"
    )
  } finally {
    await Promise.all([
      Lead.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      Activity.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      WhatsAppMessage.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      Integration.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      LeadSource.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      LeadConcurrencyLock.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      IdempotencyReservation.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      AuditLog.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true, allowTenantPurge: true }),
      User.deleteMany({ tenantId }).setOptions({ skipTenantFilter: true }),
      Account.deleteMany({ accountId: tenantId }).setOptions({ skipTenantFilter: true }),
    ])

    const [remLeads, remIntg, remEvts, remUsers, remAccounts] = await Promise.all([
      Lead.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true }),
      Integration.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId }).setOptions({ skipTenantFilter: true }),
      Account.countDocuments({ accountId: tenantId }).setOptions({ skipTenantFilter: true }),
    ])

    assert(
      remLeads === 0 && remIntg === 0 && remEvts === 0 && remUsers === 0 && remAccounts === 0,
      `Cleanup verified: 0 synthetic records remain in MongoDB (leads=${remLeads}, intg=${remIntg}, events=${remEvts})`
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
