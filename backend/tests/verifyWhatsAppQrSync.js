const assert = require("assert")
const { EventEmitter } = require("events")
const mongoose = require("mongoose")
require("dotenv").config({ path: "d:/LEADS/Leads-365/backend/.env" })

const WhatsAppQrSession = require("../models/WhatsAppQrSession")
const WhatsAppQrAuth = require("../models/WhatsAppQrAuth")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")
const Lead = require("../models/Lead")
const TenantPhoneContact = require("../models/TenantPhoneContact")
const WhatsAppSuppressedNumber = require("../models/WhatsAppSuppressedNumber")
const whatsappQrService = require("../services/whatsappQrService")
const {
  startSession,
  useMongoAuthState,
  handleMessagesUpsert,
  extractMessageContent,
  extractPhoneFromJid,
  disconnectSession,
  getSessionStatus,
  activeSessions,
} = whatsappQrService
const {
  getQrStatus,
  connectQrSession,
  disconnectQrSession,
  syncContacts,
} = require("../controllers/whatsappQrController")
const { createLead, deleteLead } = require("../controllers/leadController")

async function runTestSuite() {
  console.log("==================================================================")
  console.log("  FREE MULTI-TENANT WHATSAPP QR SYNC VERIFICATION SUITE")
  console.log("  (Including Contact-Aware Filtering & Suppression/Recovery)")
  console.log("==================================================================\n")

  const mongoUri = process.env.MONGODB_URI || "mongodb://localhost:27017/leads365"
  await mongoose.connect(mongoUri)
  console.log("✅ Connected to MongoDB\n")

  const TENANT_A = "ACC-TEST-WA-A-" + Date.now()
  const TENANT_B = "ACC-TEST-WA-B-" + Date.now()

  let passed = 0
  let failed = 0

  async function test(name, fn) {
    try {
      await fn()
      console.log(`  ✔ PASS: ${name}`)
      passed++
    } catch (err) {
      console.error(`  ❌ FAIL: ${name}`)
      console.error("    Error:", err.message)
      failed++
    }
  }

  try {
    // -------------------------------------------------------------
    // 1. BufferJSON MongoDB Auth Adapter State Test
    // -------------------------------------------------------------
    await test("MongoDB Auth Adapter: Persists and revives creds & Signal keys via BufferJSON", async () => {
      const auth = await useMongoAuthState(TENANT_A)
      assert(auth.state.creds, "creds object must exist")
      assert(typeof auth.saveCreds === "function", "saveCreds must be a function")

      // Update creds and save
      auth.state.creds.me = { id: "919999000001:1@s.whatsapp.net", name: "Test Merchant" }
      await auth.saveCreds()

      // Set Signal keys
      const sampleKeyBuffer = Buffer.from("baileys-crypto-signal-key-payload-12345", "utf-8")
      await auth.state.keys.set({
        "pre-key": {
          "1": { keyPair: { public: sampleKeyBuffer, private: sampleKeyBuffer } },
        },
        "session": {
          "919876543210@s.whatsapp.net": sampleKeyBuffer,
        },
      })

      // Retrieve via a fresh adapter instance
      const freshAuth = await useMongoAuthState(TENANT_A)
      assert.strictEqual(freshAuth.state.creds.me.name, "Test Merchant")
      assert.strictEqual(freshAuth.state.creds.me.id, "919999000001:1@s.whatsapp.net")

      const keys = await freshAuth.state.keys.get("session", ["919876543210@s.whatsapp.net"])
      assert(keys["919876543210@s.whatsapp.net"], "session key must be retrieved")
      assert(Buffer.isBuffer(keys["919876543210@s.whatsapp.net"]), "session key must be revived as Buffer")
      assert.strictEqual(
        keys["919876543210@s.whatsapp.net"].toString("utf-8"),
        "baileys-crypto-signal-key-payload-12345"
      )

      // Verify raw docs in WhatsAppQrAuth collection
      const credsDoc = await WhatsAppQrAuth.findOne({ tenantId: TENANT_A, keyId: "creds" })
        .setOptions({ skipTenantFilter: true })
      assert(credsDoc, "creds document must exist in WhatsAppQrAuth")
    })

    // -------------------------------------------------------------
    // 2. Message Parsing & Phone Extraction
    // -------------------------------------------------------------
    await test("extractPhoneFromJid & extractMessageContent parse peer number and payload", async () => {
      const phone1 = extractPhoneFromJid("919876543210@s.whatsapp.net")
      assert.strictEqual(phone1, "+919876543210")

      const textMsg = extractMessageContent({
        message: { conversation: "Hello from customer" },
      })
      assert.strictEqual(textMsg.body, "Hello from customer")
      assert.strictEqual(textMsg.type, "text")

      const imgMsg = extractMessageContent({
        message: { imageMessage: { caption: "Look at this product" } },
      })
      assert.strictEqual(imgMsg.body, "Look at this product")
      assert.strictEqual(imgMsg.type, "image")
    })

    // -------------------------------------------------------------
    // 3. Scenario 1: Unknown Unsaved Number -> Creates Lead + Saves Inbound & Outbound Messages
    // -------------------------------------------------------------
    await test("Scenario 1: Unknown unsaved number -> auto-creates Lead & mirrors inbound/outbound messages with normalizedPhone", async () => {
      const mockSession = {
        tenantId: TENANT_A,
        phoneNumber: "+919999000001",
      }

      const inboundMsg = {
        key: {
          remoteJid: "919876543210@s.whatsapp.net",
          fromMe: false,
          id: "WA_TEST_MSG_INBOUND_001",
        },
        message: {
          conversation: "Hi, I am interested in your pricing plan.",
        },
        pushName: "Rohan Sharma",
        messageTimestamp: Math.floor(Date.now() / 1000),
      }

      await handleMessagesUpsert(TENANT_A, [inboundMsg], mockSession)

      // 1. Verify Lead was created in Tenant A
      const lead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919876543210",
      }).setOptions({ skipTenantFilter: true })

      assert(lead, "Lead must be created for inbound WhatsApp customer")
      assert.strictEqual(lead.source, "WhatsApp")
      assert.strictEqual(lead.name, "Rohan Sharma")

      // 2. Verify WhatsAppMessage was created with normalizedPhone
      const waMsg = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "WA_TEST_MSG_INBOUND_001",
      }).setOptions({ skipTenantFilter: true })

      assert(waMsg, "WhatsAppMessage must be mirrored in DB")
      assert.strictEqual(waMsg.direction, "inbound")
      assert.strictEqual(waMsg.status, "received")
      assert.strictEqual(waMsg.body, "Hi, I am interested in your pricing plan.")
      assert.strictEqual(waMsg.normalizedPhone, "+919876543210")
      assert.strictEqual(waMsg.leadId.toString(), lead._id.toString())

      // 3. Outbound reply from phone
      const outboundMsg = {
        key: {
          remoteJid: "919876543210@s.whatsapp.net",
          fromMe: true,
          id: "WA_TEST_MSG_OUTBOUND_001",
        },
        message: {
          conversation: "Sure Rohan! Our pricing starts at Rs. 4,999/month.",
        },
        messageTimestamp: Math.floor(Date.now() / 1000),
      }

      await handleMessagesUpsert(TENANT_A, [outboundMsg], mockSession)

      const waOut = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "WA_TEST_MSG_OUTBOUND_001",
      }).setOptions({ skipTenantFilter: true })

      assert(waOut, "Outbound message must be mirrored in DB")
      assert.strictEqual(waOut.direction, "outbound")
      assert.strictEqual(waOut.status, "sent")
      assert.strictEqual(waOut.normalizedPhone, "+919876543210")
      assert.strictEqual(waOut.leadId.toString(), lead._id.toString())
    })

    // -------------------------------------------------------------
    // 4. Scenario 2: Existing CRM Lead -> Keeps Syncing Even If in TenantPhoneContact
    // -------------------------------------------------------------
    await test("Scenario 2: Existing CRM Lead continues receiving messages even if number is added to TenantPhoneContact", async () => {
      const mockSession = { tenantId: TENANT_A, phoneNumber: "+919999000001" }

      // Now add Rohan to TenantPhoneContact (saved in phone address book)
      await TenantPhoneContact.create({
        tenantId: TENANT_A,
        name: "Rohan Sharma Friend",
        phone: "+919876543210",
        normalizedPhone: "+919876543210",
      })

      const followUpMsg = {
        key: {
          remoteJid: "919876543210@s.whatsapp.net",
          fromMe: false,
          id: "WA_TEST_MSG_INBOUND_002",
        },
        message: { conversation: "Can you send a demo link?" },
        messageTimestamp: Math.floor(Date.now() / 1000),
      }

      await handleMessagesUpsert(TENANT_A, [followUpMsg], mockSession)

      const waMsg = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "WA_TEST_MSG_INBOUND_002",
      }).setOptions({ skipTenantFilter: true })

      assert(waMsg, "Message for existing lead must be captured even if in contacts")
      assert.strictEqual(waMsg.body, "Can you send a demo link?")
      assert(waMsg.leadId, "Must remain linked to existing CRM Lead")

      // Clean up Scenario 2 contact fixture so Scenario 4 tests an unsaved WhatsApp lead cleanly
      await TenantPhoneContact.deleteMany({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
      }).setOptions({ skipTenantFilter: true })
    })

    // -------------------------------------------------------------
    // 5. Scenario 3: Saved Phone Contact (No CRM Lead) -> Ignored, No Lead Created
    // -------------------------------------------------------------
    await test("Scenario 3: Saved phone contact (TenantPhoneContact, no CRM Lead) -> ignored, no Lead created", async () => {
      const mockSession = { tenantId: TENANT_A, phoneNumber: "+919999000001" }

      // Personal friend or family saved in phone
      await TenantPhoneContact.create({
        tenantId: TENANT_A,
        name: "Mom / Personal Contact",
        phone: "+919888877777",
        normalizedPhone: "+919888877777",
      })

      const personalMsg = {
        key: {
          remoteJid: "919888877777@s.whatsapp.net",
          fromMe: false,
          id: "WA_PERSONAL_MSG_001",
        },
        message: { conversation: "Hey, are you coming home for dinner?" },
        pushName: "Mom",
        messageTimestamp: Math.floor(Date.now() / 1000),
      }

      await handleMessagesUpsert(TENANT_A, [personalMsg], mockSession)

      // Verify NO Lead was created
      const momLead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919888877777",
      }).setOptions({ skipTenantFilter: true })

      assert.strictEqual(momLead, null, "Must NOT create Lead for saved phone contact")

      // Verify message was not saved
      const momMsg = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "WA_PERSONAL_MSG_001",
      }).setOptions({ skipTenantFilter: true })

      assert.strictEqual(momMsg, null, "Must NOT save message for saved phone contact without Lead")
    })

    // -------------------------------------------------------------
    // 6. Scenario 4: Deleting Lead -> Preserves Messages & Re-creates Fresh Active Lead on Inbound Message
    // -------------------------------------------------------------
    await test("Scenario 4: Deleting a Lead does NOT suppress number and inbound message creates fresh active Lead", async () => {
      // Find Rohan's lead
      const rohanLead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919876543210",
      }).setOptions({ skipTenantFilter: true })
      assert(rohanLead, "Rohan lead must exist before deletion")

      const mockReq = {
        params: { id: rohanLead._id.toString() },
        user: { role: "account_admin", tenantId: TENANT_A, _id: new mongoose.Types.ObjectId() },
      }
      let resStatus = null
      let resJson = null
      const mockRes = {
        status: (code) => {
          resStatus = code
          return {
            json: (payload) => {
              resJson = payload
            },
          }
        },
      }

      // Call deleteLead controller
      await deleteLead(mockReq, mockRes)
      assert.strictEqual(resStatus, 200, "Lead deletion must return 200")
      assert.strictEqual(resJson.success, true)

      // 1. Verify deleteLead does NOT insert into WhatsAppSuppressedNumber
      const suppressedAfterDelete = await WhatsAppSuppressedNumber.findOne({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(suppressedAfterDelete, null, "Deleting a Lead must NOT suppress future WhatsApp leads")

      // 2. Verify WhatsAppMessage records still exist with leadId: null
      const preservedMessages = await WhatsAppMessage.find({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
      }).setOptions({ skipTenantFilter: true })

      assert(preservedMessages.length >= 2, "Historical WhatsApp messages must be preserved")
      for (const m of preservedMessages) {
        assert.strictEqual(m.leadId, null, "Preserved messages must have leadId unlinked to null")
      }

      // Seed a legacy stale suppression record to verify inbound message clears it too
      await WhatsAppSuppressedNumber.create({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
        reason: "lead_deleted",
      })

      // 3. Subsequent inbound WhatsApp message MUST create a fresh active Lead & clear stale suppression
      const mockSession = { tenantId: TENANT_A, phoneNumber: "+919999000001" }
      const postDeleteTs = Math.floor(Date.now() / 1000) + 5
      const postDeleteMsg = {
        key: {
          remoteJid: "919876543210@s.whatsapp.net",
          fromMe: false,
          id: "WA_POST_DELETE_MSG_001",
        },
        message: { conversation: "Hello again, any update?" },
        pushName: "Rohan Returns",
        messageTimestamp: postDeleteTs,
      }

      await handleMessagesUpsert(TENANT_A, [postDeleteMsg], mockSession)

      const staleSuppressed = await WhatsAppSuppressedNumber.findOne({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(staleSuppressed, null, "Stale suppression record must be removed on inbound message")

      const recreatedLead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919876543210",
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })

      assert(recreatedLead, "Inbound WhatsApp message from previously deleted number MUST create fresh active Lead")
      assert.notStrictEqual(recreatedLead._id.toString(), rohanLead._id.toString())
      assert.strictEqual(recreatedLead.name, "Rohan Returns")
      assert.strictEqual(recreatedLead.lastInteractionAt.getTime(), postDeleteTs * 1000)
      assert.strictEqual(recreatedLead.lastContactedAt.getTime(), postDeleteTs * 1000)
      assert.strictEqual(recreatedLead.lastActivityAt.getTime(), postDeleteTs * 1000)
    })

    // -------------------------------------------------------------
    // 7. Scenario 5: Manual Create Re-links Preserved Messages + Clears Legacy Suppression
    // -------------------------------------------------------------
    await test("Scenario 5: Manually re-creating Lead removes any stale suppression and re-links preserved WhatsApp history", async () => {
      // Remove active recreated lead & delete/unlink history cleanly before manual create test
      const currentRohan = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919876543210",
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })
      if (currentRohan) {
        await deleteLead(
          {
            params: { id: currentRohan._id.toString() },
            user: { role: "account_admin", tenantId: TENANT_A, _id: new mongoose.Types.ObjectId() },
          },
          { status: () => ({ json: () => {} }) }
        )
      }

      const mockReq = {
        body: {
          name: "Rohan Sharma Recreated",
          email: "rohan.recreated@example.com",
          phone: "+919876543210",
          source: "Manual Entry",
          tenantId: TENANT_A,
        },
        user: { role: "account_admin", tenantId: TENANT_A, _id: new mongoose.Types.ObjectId() },
      }
      let resStatus = null
      let resJson = null
      const mockRes = {
        status: (code) => {
          resStatus = code
          return {
            json: (payload) => {
              resJson = payload
            },
          }
        },
      }

      // Call createLead controller
      await createLead(mockReq, mockRes)
      assert.strictEqual(resStatus, 201, "Manual lead creation must return 201")
      assert.strictEqual(resJson.success, true)
      const newLead = resJson.data

      // 1. Verify no suppression entry exists in WhatsAppSuppressedNumber
      const suppressed = await WhatsAppSuppressedNumber.findOne({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(suppressed, null, "Suppression must not exist upon manual lead recreation")

      // 2. Verify historical WhatsApp messages were re-linked to newLead._id
      const relinkedMessages = await WhatsAppMessage.find({
        tenantId: TENANT_A,
        normalizedPhone: "+919876543210",
      }).setOptions({ skipTenantFilter: true })

      assert(relinkedMessages.length >= 2, "Messages must exist")
      for (const m of relinkedMessages) {
        assert.strictEqual(
          m.leadId?.toString(),
          newLead._id?.toString() || newLead.id?.toString(),
          "Preserved message must be re-linked to the new lead ID"
        )
      }
    })

    // -------------------------------------------------------------
    // 7b. Scenario 6: Business Auto-Greeting Name Leak Guard & Race Protection
    // -------------------------------------------------------------
    await test("Scenario 6: Outbound auto-greeting never leaks business pushName & inbound upgrades placeholder name", async () => {
      const mockSession = { tenantId: TENANT_A, phoneNumber: "+919999000001" }

      // A) Same batch where outbound auto-greeting ("Amazing it") appears BEFORE inbound customer ("Priya Verma")
      const tsBatch = Math.floor(Date.now() / 1000) + 10
      await handleMessagesUpsert(
        TENANT_A,
        [
          {
            key: { remoteJid: "919800011223@s.whatsapp.net", fromMe: true, id: "WA_AUTO_GREET_BATCH_1" },
            message: { conversation: "Welcome to Amazing IT! How can we help?" },
            pushName: "Amazing it",
            messageTimestamp: tsBatch,
          },
          {
            key: { remoteJid: "919800011223@s.whatsapp.net", fromMe: false, id: "WA_INBOUND_BATCH_1" },
            message: { conversation: "Hi, need CRM demo" },
            pushName: "Priya Verma",
            messageTimestamp: tsBatch,
          },
        ],
        mockSession
      )

      const priyaLead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919800011223",
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })
      assert(priyaLead, "Priya Lead must be created")
      assert.strictEqual(priyaLead.name, "Priya Verma", "Must prioritize inbound customer name, never outbound profile name")

      // B) Separate event: outbound auto-greeting arrives FIRST, then inbound customer message upgrades placeholder name
      const ts1 = Math.floor(Date.now() / 1000) + 20
      const ts2 = ts1 + 3
      await handleMessagesUpsert(
        TENANT_A,
        [
          {
            key: { remoteJid: "919800022334@s.whatsapp.net", fromMe: true, id: "WA_AUTO_GREET_SOLO_1" },
            message: { conversation: "Thanks for reaching out!" },
            pushName: "Amazing it",
            messageTimestamp: ts1,
          },
        ],
        mockSession
      )

      const vikramPlaceholderLead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919800022334",
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })
      assert(vikramPlaceholderLead, "Lead must exist after outbound message")
      assert.strictEqual(
        vikramPlaceholderLead.name,
        "WhatsApp Lead (2334)",
        "Outbound message must use WhatsApp Lead fallback, never own business pushName"
      )

      await handleMessagesUpsert(
        TENANT_A,
        [
          {
            key: { remoteJid: "919800022334@s.whatsapp.net", fromMe: false, id: "WA_INBOUND_FOLLOW_1" },
            message: { conversation: "Hello, Vikram here" },
            pushName: "Vikram Rao",
            messageTimestamp: ts2,
          },
        ],
        mockSession
      )

      const vikramUpdatedLead = await Lead.findById(vikramPlaceholderLead._id).setOptions({ skipTenantFilter: true })
      assert.strictEqual(vikramUpdatedLead.name, "Vikram Rao", "Inbound message must upgrade placeholder Lead name to customer pushName")
      assert.strictEqual(vikramUpdatedLead.lastContactedAt.getTime(), ts2 * 1000)
      assert.strictEqual(vikramUpdatedLead.lastInteractionAt.getTime(), ts2 * 1000)
      assert.strictEqual(vikramUpdatedLead.lastActivityAt.getTime(), ts2 * 1000)

      // C) Concurrent upserts for the same phone number are serialized (single Lead only)
      const ts3 = ts2 + 5
      await Promise.all([
        handleMessagesUpsert(
          TENANT_A,
          [
            {
              key: { remoteJid: "919800033445@s.whatsapp.net", fromMe: true, id: "WA_RACE_OUT_1" },
              message: { conversation: "Auto reply" },
              pushName: "Amazing it",
              messageTimestamp: ts3,
            },
          ],
          mockSession
        ),
        handleMessagesUpsert(
          TENANT_A,
          [
            {
              key: { remoteJid: "919800033445@s.whatsapp.net", fromMe: false, id: "WA_RACE_IN_1" },
              message: { conversation: "Need quote" },
              pushName: "Neha Gupta",
              messageTimestamp: ts3 + 1,
            },
          ],
          mockSession
        ),
      ])

      const nehaCount = await Lead.countDocuments({
        tenantId: TENANT_A,
        phoneNormalized: "+919800033445",
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(nehaCount, 1, "Per-phone lock must prevent duplicate Leads under concurrent upserts")
      const nehaLead = await Lead.findOne({
        tenantId: TENANT_A,
        phoneNormalized: "+919800033445",
        deletedAt: null,
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(nehaLead.name, "Neha Gupta")
    })

    // -------------------------------------------------------------
    // 8. Contacts Sync API: POST /api/integrations/whatsapp-qr/sync-contacts
    // -------------------------------------------------------------
    await test("Contacts Sync API: Normalizes and batch upserts device contacts per tenant", async () => {
      const mockReq = {
        tenantId: TENANT_B,
        user: { role: "account_admin", tenantId: TENANT_B, name: "Admin B" },
        body: {
          contacts: [
            { name: "Vendor Alpha", phone: "9811122233" },
            { name: "Doctor Beta", phone: "+91 98222 33344" },
            { name: "Supplier Gamma", phone: "09833344455" },
          ],
        },
      }
      let resStatus = null
      let resJson = null
      const mockRes = {
        status: (code) => {
          resStatus = code
          return {
            json: (payload) => {
              resJson = payload
            },
          }
        },
      }

      await syncContacts(mockReq, mockRes)
      assert.strictEqual(resStatus, 200)
      assert.strictEqual(resJson.success, true)
      assert.strictEqual(resJson.data.syncedCount, 3)

      const contactsB = await TenantPhoneContact.find({ tenantId: TENANT_B })
        .setOptions({ skipTenantFilter: true })
      assert.strictEqual(contactsB.length, 3)
      assert(contactsB.some((c) => c.normalizedPhone === "+919811122233"))
      assert(contactsB.some((c) => c.normalizedPhone === "+919822233344"))
      assert(contactsB.some((c) => c.normalizedPhone === "+919833344455"))
    })

    // -------------------------------------------------------------
    // 9. Deduplication Idempotency Test
    // -------------------------------------------------------------
    await test("Idempotency: Reprocessing identical waMessageId does NOT create duplicate records", async () => {
      const mockSession = { tenantId: TENANT_A, phoneNumber: "+919999000001" }
      const duplicateMsg = {
        key: {
          remoteJid: "919876543210@s.whatsapp.net",
          fromMe: false,
          id: "WA_TEST_MSG_INBOUND_001",
        },
        message: { conversation: "Hi, I am interested in your pricing plan." },
        messageTimestamp: Math.floor(Date.now() / 1000),
      }

      await handleMessagesUpsert(TENANT_A, [duplicateMsg], mockSession)

      const count = await WhatsAppMessage.countDocuments({
        tenantId: TENANT_A,
        externalMessageId: "WA_TEST_MSG_INBOUND_001",
      }).setOptions({ skipTenantFilter: true })

      assert.strictEqual(count, 1, "Must not create duplicate message record for same externalMessageId")
    })

    // -------------------------------------------------------------
    // 10. Group and Newsletter Filtering
    // -------------------------------------------------------------
    await test("Filters: Ignores groups, broadcast, newsletters, and protocol messages", async () => {
      const mockSession = { tenantId: TENANT_A, phoneNumber: "+919999000001" }
      const ignoredMessages = [
        {
          key: { remoteJid: "123456789-987654@g.us", fromMe: false, id: "GROUP_MSG_001" },
          message: { conversation: "Group chatter" },
        },
        {
          key: { remoteJid: "status@broadcast", fromMe: false, id: "STATUS_MSG_001" },
          message: { conversation: "Status update" },
        },
        {
          key: { remoteJid: "123456@newsletter", fromMe: false, id: "NEWS_MSG_001" },
          message: { conversation: "Newsletter headline" },
        },
        {
          key: { remoteJid: "919876543210@s.whatsapp.net", fromMe: false, id: "PROTO_MSG_001" },
          message: { protocolMessage: { type: 0 } },
        },
      ]

      await handleMessagesUpsert(TENANT_A, ignoredMessages, mockSession)

      const groupMsg = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "GROUP_MSG_001",
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(groupMsg, null, "Group message must be ignored")

      const statusMsg = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "STATUS_MSG_001",
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(statusMsg, null, "Status message must be ignored")
    })

    // -------------------------------------------------------------
    // 11. Multi-Tenant Strict Isolation
    // -------------------------------------------------------------
    await test("Multi-Tenant Isolation: Tenant A and Tenant B data are strictly isolated", async () => {
      const mockSessionB = { tenantId: TENANT_B, phoneNumber: "+919999000002" }
      const msgB = {
        key: {
          remoteJid: "919111222333@s.whatsapp.net",
          fromMe: false,
          id: "WA_TENANT_B_MSG_001",
        },
        message: { conversation: "Tenant B private message" },
        pushName: "Customer B",
        messageTimestamp: Math.floor(Date.now() / 1000),
      }

      await handleMessagesUpsert(TENANT_B, [msgB], mockSessionB)

      // Tenant A cannot query Tenant B's message
      const msgInA = await WhatsAppMessage.findOne({
        tenantId: TENANT_A,
        externalMessageId: "WA_TENANT_B_MSG_001",
      }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(msgInA, null, "Tenant A must NOT have access to Tenant B's message")

      // Tenant B can find its own message
      const msgInB = await WhatsAppMessage.findOne({
        tenantId: TENANT_B,
        externalMessageId: "WA_TENANT_B_MSG_001",
      }).setOptions({ skipTenantFilter: true })
      assert(msgInB, "Tenant B must find its own message")
      assert.strictEqual(msgInB.body, "Tenant B private message")
    })

    // -------------------------------------------------------------
    // 12. Session Disconnect and Auth Cleanup
    // -------------------------------------------------------------
    await test("disconnectSession: Cleanly deletes auth keys and sets status to disconnected", async () => {
      // Create session in connected state
      await WhatsAppQrSession.findOneAndUpdate(
        { tenantId: TENANT_A },
        {
          tenantId: TENANT_A,
          status: "connected",
          phoneNumber: "+919999000001",
          pushName: "Test Merchant",
          connectedAt: new Date(),
        },
        { upsert: true, new: true }
      ).setOptions({ skipTenantFilter: true })

      const res = await disconnectSession(TENANT_A)
      assert.strictEqual(res.success, true)

      const status = await getSessionStatus(TENANT_A)
      assert.strictEqual(status.status, "disconnected")
      assert.strictEqual(status.phoneNumber, "")
      assert.strictEqual(status.pushName, "")

      // Verify all auth docs deleted for Tenant A
      const remainingAuthCount = await WhatsAppQrAuth.countDocuments({ tenantId: TENANT_A })
        .setOptions({ skipTenantFilter: true })
      assert.strictEqual(remainingAuthCount, 0, "All WhatsAppQrAuth docs must be removed on disconnect")
    })

    // Helper for deterministic Baileys socket lifecycle verification
    async function waitForCondition(predicate, timeoutMs = 5000, intervalMs = 50) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (await predicate()) return true
        await new Promise((r) => setTimeout(r, intervalMs))
      }
      return Boolean(await predicate())
    }

    function createMockBaileysHarness(version = [2, 3000, 1056491763]) {
      const sockets = []
      const configs = []
      const mockBaileys = {
        DisconnectReason: {
          loggedOut: 401,
          forbidden: 403,
          timedOut: 408,
          multideviceMismatch: 411,
          connectionClosed: 428,
          connectionReplaced: 440,
          badSession: 500,
          unavailableService: 503,
          restartRequired: 515,
        },
        Browsers: {
          ubuntu: (browserName) => ["Ubuntu", browserName, "22.04.4"],
        },
        fetchLatestBaileysVersion: async () => ({ version, isLatest: true }),
        makeWASocket: (cfg) => {
          const ev = new EventEmitter()
          const sock = {
            ev,
            user: null,
            endCalled: false,
            logoutCalled: false,
            end: () => {
              sock.endCalled = true
            },
            logout: async () => {
              sock.logoutCalled = true
            },
            ws: { close: () => {} },
          }
          configs.push(cfg)
          sockets.push(sock)
          return sock
        },
      }
      return { mockBaileys, sockets, configs }
    }

    // -------------------------------------------------------------
    // 13. Fresh QR Start Purges Unpaired Auth & Configures Keep-Alive / Version
    // -------------------------------------------------------------
    await test("startSession: Purges unpaired stale auth, passes keepAlive/timeouts/version, & prevents concurrent duplicate sockets", async () => {
      await WhatsAppQrAuth.create([
        { tenantId: TENANT_A, keyId: "creds", data: JSON.stringify({ registered: false, stale: true }) },
        { tenantId: TENANT_A, keyId: "pre-key-99", data: JSON.stringify({ staleKey: true }) },
      ])

      const { mockBaileys, sockets, configs } = createMockBaileysHarness([2, 3000, 1058029178])
      // Launch 2 concurrent startSession calls for the same tenant -> per-tenant mutex must produce only 1 socket
      const [initialDoc] = await Promise.all([
        startSession(TENANT_A, { _baileys: mockBaileys }),
        startSession(TENANT_A, { _baileys: mockBaileys }),
      ])
      assert.strictEqual(initialDoc.status, "connecting")
      assert.strictEqual(initialDoc.qrDataUrl, "")
      assert.strictEqual(initialDoc.lastError, null)

      assert.strictEqual(configs.length, 1, "Per-tenant lock must prevent duplicate parallel sockets")
      assert.strictEqual(sockets.length, 1)
      assert.deepStrictEqual(configs[0].version, [2, 3000, 1058029178])
      assert.deepStrictEqual(configs[0].browser, ["Ubuntu", "Chrome", "22.04.4"])
      assert.strictEqual(configs[0].keepAliveIntervalMs, 25000)
      assert.strictEqual(configs[0].connectTimeoutMs, 60000)
      assert.strictEqual(configs[0].syncFullHistory, false)
      assert.strictEqual(configs[0].auth.creds.stale, undefined, "Unpaired stale auth creds must be purged before socket creation")

      const authDocsCount = await WhatsAppQrAuth.countDocuments({ tenantId: TENANT_A }).setOptions({
        skipTenantFilter: true,
      })
      assert.strictEqual(authDocsCount, 0, "Unpaired WhatsAppQrAuth docs must be cleared before fresh handshake")

      sockets[0].ev.emit("connection.update", { qr: "2@fresh-qr-payload-token" })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "qr_ready")

      const status = await getSessionStatus(TENANT_A)
      assert.strictEqual(status.status, "qr_ready")
      assert(status.qrDataUrl.startsWith("data:image/png;base64,"), "Expected rendered QR data URL")
      assert.strictEqual(status.lastError, null)

      // Calling non-forced startSession while qr_ready must reuse active socket without tearing down handshake
      await startSession(TENANT_A, { _baileys: mockBaileys })
      assert.strictEqual(sockets.length, 1, "Active qr_ready socket must be reused when forceNew=false")
      assert.strictEqual(sockets[0].endCalled, false)

      await disconnectSession(TENANT_A)
    })

    // -------------------------------------------------------------
    // 14. 401 LoggedOut Wipes Auth; 440 ConnectionReplaced Halts Cleanly Without Wiping Paired Auth
    // -------------------------------------------------------------
    await test("connection.close (401 vs 440): 401 wipes auth; 440 halts cleanly while preserving paired auth", async () => {
      // A) 401 loggedOut MUST purge auth & enter failed
      const h401 = createMockBaileysHarness()
      await startSession(TENANT_A, { forceNew: true, _baileys: h401.mockBaileys })
      await WhatsAppQrAuth.create({
        tenantId: TENANT_A,
        keyId: "creds",
        data: JSON.stringify({ registered: true, me: { id: "919876543210:1@s.whatsapp.net" } }),
      })
      h401.sockets[0].user = { id: "919876543210:1@s.whatsapp.net", name: "Store 401" }
      h401.sockets[0].ev.emit("connection.update", { connection: "open" })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "connected")

      h401.sockets[0].ev.emit("connection.update", {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 401 }, message: "Intentional Logout" } },
      })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "failed")

      const status401 = await getSessionStatus(TENANT_A)
      assert.strictEqual(status401.status, "failed")
      assert(status401.lastError.includes("401"))
      assert.strictEqual(activeSessions.has(TENANT_A), false)
      assert.strictEqual(
        await WhatsAppQrAuth.countDocuments({ tenantId: TENANT_A }).setOptions({ skipTenantFilter: true }),
        0,
        "401 loggedOut MUST purge WhatsAppQrAuth docs"
      )

      // B) 440 connectionReplaced halts reconnect cleanly & preserves paired auth credentials
      const h440 = createMockBaileysHarness()
      await startSession(TENANT_A, { forceNew: true, _baileys: h440.mockBaileys })
      await WhatsAppQrAuth.create({
        tenantId: TENANT_A,
        keyId: "creds",
        data: JSON.stringify({ registered: true, me: { id: "919876543210:2@s.whatsapp.net" } }),
      })
      h440.sockets[0].user = { id: "919876543210:2@s.whatsapp.net", name: "Store 440" }
      h440.sockets[0].ev.emit("connection.update", { connection: "open" })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "connected")

      h440.sockets[0].ev.emit("connection.update", {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 440 }, message: "Stream Errored (conflict)" } },
      })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "failed")

      const status440 = await getSessionStatus(TENANT_A)
      assert.strictEqual(status440.status, "failed")
      assert(status440.lastError.includes("440") && status440.lastError.toLowerCase().includes("replaced"))
      assert.strictEqual(h440.sockets.length, 1, "440 connectionReplaced must halt without spawning extra reconnect loops")
      assert.strictEqual(
        await WhatsAppQrAuth.countDocuments({ tenantId: TENANT_A }).setOptions({ skipTenantFilter: true }),
        1,
        "440 connectionReplaced MUST preserve paired WhatsAppQrAuth credentials"
      )

      await disconnectSession(TENANT_A)
    })

    // -------------------------------------------------------------
    // 15. Recoverable Disconnects (515, 408, 428, 500, 503) & Backoff Schedule & Startup Restore
    // -------------------------------------------------------------
    await test("Recoverable disconnects (515/408/428/500/503) preserve auth, use 2s->5s->15s->30s backoff, & restore on startup", async () => {
      assert.deepStrictEqual(whatsappQrService.RECONNECT_BACKOFF_DELAYS_MS, [2000, 5000, 15000, 30000])
      assert.strictEqual(whatsappQrService.getReconnectDelayMs(0), 2000)
      assert.strictEqual(whatsappQrService.getReconnectDelayMs(1), 5000)
      assert.strictEqual(whatsappQrService.getReconnectDelayMs(2), 15000)
      assert.strictEqual(whatsappQrService.getReconnectDelayMs(3), 30000)
      assert.strictEqual(whatsappQrService.getReconnectDelayMs(6), 30000)

      const fastDelays = [25, 35, 45, 55]
      const { mockBaileys, sockets } = createMockBaileysHarness()
      await startSession(TENANT_A, { forceNew: true, _baileys: mockBaileys, _reconnectDelaysMs: fastDelays })

      // Simulate WhatsApp writing pairing creds before 515 restartRequired
      sockets[0].ev.emit("creds.update")
      await new Promise((r) => setTimeout(r, 40))

      sockets[0].ev.emit("connection.update", {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 515 }, message: "Stream Errored (restart required)" } },
      })
      await waitForCondition(() => sockets.length >= 2)
      assert.strictEqual(sockets[0].endCalled, true, "Old socket must be closed before 515 restart")

      sockets[1].user = { id: "919876543210:12@s.whatsapp.net", name: "Re-linked Store" }
      sockets[1].ev.emit("creds.update")
      sockets[1].ev.emit("connection.update", { connection: "open" })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "connected")

      // Mark stored creds registered so non-open restarts still recognize paired state
      await WhatsAppQrAuth.findOneAndUpdate(
        { tenantId: TENANT_A, keyId: "creds" },
        {
          tenantId: TENANT_A,
          keyId: "creds",
          data: JSON.stringify({ registered: true, me: { id: "919876543210:12@s.whatsapp.net" } }),
        },
        { upsert: true }
      ).setOptions({ skipTenantFilter: true })

      // Emit recoverable disconnects (408, 428, 500) -> MUST stay paired/reconnecting and never wipe auth
      for (const transientCode of [408, 428, 500]) {
        const prevCount = sockets.length
        const currentSock = sockets[prevCount - 1]
        currentSock.ev.emit("connection.update", {
          connection: "close",
          lastDisconnect: {
            error: { output: { statusCode: transientCode }, message: `Recoverable error ${transientCode}` },
          },
        })
        await waitForCondition(() => sockets.length > prevCount)
        const midStatus = await getSessionStatus(TENANT_A)
        assert(
          midStatus.status === "reconnecting" || midStatus.status === "connected",
          `Transient ${transientCode} should transition to reconnecting (observed: ${midStatus.status})`
        )
        assert.strictEqual(midStatus.phoneNumber, "+919876543210", `Phone must remain intact across transient ${transientCode}`)

        const nextSock = sockets[sockets.length - 1]
        nextSock.user = { id: "919876543210:12@s.whatsapp.net", name: "Re-linked Store" }
        nextSock.ev.emit("connection.update", { connection: "open" })
        await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "connected")
      }

      const authAfterRecoveries = await WhatsAppQrAuth.countDocuments({ tenantId: TENANT_A }).setOptions({
        skipTenantFilter: true,
      })
      assert(authAfterRecoveries >= 1, "Recoverable errors (515/408/428/500) must NEVER wipe stored WhatsAppQrAuth creds")

      // Simulate server restart while Tenant A status is 'reconnecting'
      const latestSock = sockets[sockets.length - 1]
      latestSock.ev.emit("connection.update", {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 503 }, message: "Service Unavailable" } },
      })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "reconnecting")
      // Clear in-memory registry as on server reboot
      const pendingEntry = activeSessions.get(TENANT_A)
      if (pendingEntry?.reconnectTimer) clearTimeout(pendingEntry.reconnectTimer)
      activeSessions.delete(TENANT_A)

      const prevBeforeBoot = sockets.length
      const restored = await whatsappQrService.restoreConnectedSessions({
        _baileys: mockBaileys,
        _reconnectDelaysMs: fastDelays,
      })
      assert(restored.includes(TENANT_A), "restoreConnectedSessions() must restore paired 'reconnecting' tenants on startup")
      assert.strictEqual(sockets.length, prevBeforeBoot + 1, "Startup restore must launch socket for reconnecting tenant")

      sockets[sockets.length - 1].user = { id: "919876543210:12@s.whatsapp.net", name: "Restored Store" }
      sockets[sockets.length - 1].ev.emit("connection.update", { connection: "open" })
      await waitForCondition(async () => (await getSessionStatus(TENANT_A)).status === "connected")

      // 16. forceNew: true while connected tears down old socket & purges auth before new session
      const beforeForce = sockets.length
      await startSession(TENANT_A, { forceNew: true, _baileys: mockBaileys })
      assert.strictEqual(sockets[beforeForce - 1].logoutCalled, true, "forceNew on connected session must logout previous socket")
      assert.strictEqual(sockets[beforeForce - 1].endCalled, true, "forceNew must close previous socket")
      assert.strictEqual(sockets.length, beforeForce + 1, "forceNew must open a brand-new socket")

      const authAfterForceNew = await WhatsAppQrAuth.countDocuments({ tenantId: TENANT_A }).setOptions({
        skipTenantFilter: true,
      })
      assert.strictEqual(authAfterForceNew, 0, "forceNew must purge prior WhatsAppQrAuth docs")

      const resetStatus = await getSessionStatus(TENANT_A)
      assert.strictEqual(resetStatus.status, "connecting")
      assert.strictEqual(resetStatus.phoneNumber, "")
      assert.strictEqual(resetStatus.lastError, null)

      await disconnectSession(TENANT_A)
    })

  } finally {
    // Cleanup test fixtures
    console.log("\n🧹 Cleaning up test fixtures...")
    await Promise.all([
      WhatsAppQrAuth.deleteMany({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      WhatsAppQrSession.deleteMany({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      WhatsAppMessage.deleteMany({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      TenantPhoneContact.deleteMany({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      WhatsAppSuppressedNumber.deleteMany({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
      Lead.deleteMany({ tenantId: { $in: [TENANT_A, TENANT_B] } }).setOptions({ skipTenantFilter: true }),
    ])
    await mongoose.disconnect()
    console.log("✅ MongoDB disconnected")
  }

  console.log("\n==================================================================")
  console.log(`TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`)
  console.log("==================================================================")

  if (failed > 0) {
    process.exit(1)
  } else {
    process.exit(0)
  }
}

runTestSuite().catch((err) => {
  console.error("Test suite runner crashed:", err)
  process.exit(1)
})
