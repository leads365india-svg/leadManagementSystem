/**
 * Automated QA Suite: Multi-Tenant Google Sheets Lead Sync (v1.0)
 *
 * Mocks Google Sheets API v4 calls while exercising real Express routes, Mongoose models,
 * partial unique indexes, CSRF exemption, rate limits, tenantIsolationPlugin, and locking.
 */

process.env.NODE_ENV = "test"
const path = require("path")
const dns = require("dns")
try {
  dns.setServers(["8.8.8.8", "1.1.1.1"])
} catch (_) {}

const dotenv = require("dotenv")
dotenv.config({ path: path.join(__dirname, "../.env") })

process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "crm-sheet-sync@test-project.iam.gserviceaccount.com"
process.env.SHEET_SYNC_CRON_SECRET = "qa_test_sheet_sync_secret_min32chars_9876"

const assert = require("assert")
const mongoose = require("mongoose")
const request = require("supertest")
const jwt = require("jsonwebtoken")

const app = require("../start")
const Account = require("../models/Account")
const User = require("../models/User")
const Lead = require("../models/Lead")
const SpreadsheetOwner = require("../models/SpreadsheetOwner")
const SheetSyncConfig = require("../models/SheetSyncConfig")
const SheetSyncLog = require("../models/SheetSyncLog")
const googleSheetClient = require("../services/googleSheetClient")
const { syncSingleConfig, runDueSheetSyncs } = require("../services/googleSheetSync")
const { invalidateAccountWorkspaceModeCache } = require("../middleware/tenantContext")

const JWT_SECRET = process.env.JWT_SECRET || "leadflow-dev-secret-key-min32-chars-for-local-only"

function makeToken(userDoc) {
  return jwt.sign(
    {
      id: userDoc._id.toString(),
      email: userDoc.email,
      role: userDoc.role,
      tenantId: userDoc.tenantId || null,
      tokenVersion: userDoc.tokenVersion ?? 1,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  )
}

function parseA1Range(rangeStr = "") {
  const bangIdx = rangeStr.indexOf("!")
  const rawTab = bangIdx >= 0 ? rangeStr.slice(0, bangIdx) : "Sheet1"
  const tab = rawTab.replace(/^'|'$/g, "").replace(/''/g, "'")
  const cellRange = bangIdx >= 0 ? rangeStr.slice(bangIdx + 1) : "A:ZZ"

  const rowMatch = cellRange.match(/^[A-Z]+(\d+):[A-Z]+(\d+)$/i)
  if (rowMatch) {
    return {
      tab,
      startRow: Number(rowMatch[1]),
      endRow: Number(rowMatch[2]),
    }
  }
  return { tab, startRow: 1, endRow: null }
}

let passed = 0
let failed = 0

async function runTest(name, fn) {
  try {
    await fn()
    console.log(`  PASS: ${name}`)
    passed++
  } catch (err) {
    console.error(`  FAIL: ${name} -> ${err.stack || err.message}`)
    failed++
  }
}

async function main() {
  console.log("===================================================================")
  console.log("  GOOGLE SHEETS MULTI-TENANT LEAD SYNC QA SUITE (v1.0)             ")
  console.log("===================================================================\n")

  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI, {
      dbName: process.env.MONGODB_DB_NAME || "leadflow",
    })
  }

  // Ensure unique & partial unique indexes exist cleanly before tests
  await Promise.all([
    SpreadsheetOwner.createIndexes(),
    SheetSyncConfig.createIndexes(),
    SheetSyncLog.createIndexes(),
    Lead.createIndexes(),
  ])

  const tag = `gs_qa_${Date.now()}`
  const TENANT_A = `ACC-GSA-${tag}`
  const TENANT_B = `ACC-GSB-${tag}`
  const SHEET_ID_1 = `1MockSheetOne_${tag}_1234567890`
  const SHEET_ID_2 = `1MockSheetTwo_${tag}_1234567890`
  const SHEET_URL_1 = `https://docs.google.com/spreadsheets/d/${SHEET_ID_1}/edit#gid=0`
  const SHEET_URL_2 = `https://docs.google.com/spreadsheets/d/${SHEET_ID_2}/edit#gid=0`

  // In-memory mock spreadsheet store
  const mockStore = {
    [SHEET_ID_1]: {
      title: "Meta Leads Primary",
      tabs: {
        Sheet1: {
          sheetId: 0,
          rows: [
            ["id", "full_name", "phone_number", "email", "city", "campaign_name", "adset_name", "ad_name", "form_name", "notes", "created_time", "project_budget"],
            ["l:123456789012345", "Aarav Mehta", "p:+91 98765-43210", "aarav@example.com", "Pune", "Diwali Gold", "Broad 25-45", "Video Ad 1", "Luxury Doors Form", "Call after 5pm", "2026-12-20T10:15:00+05:30", "10L-15L"],
            ["l:223456789012345", "Wei Ling", "p:+6591234567", "weiling@sg.example", "Singapore", "APAC Campaign", "SG Owners", "Carousel 2", "Intl Form", "International inquiry", "2026-12-20T11:00:00Z", "20L+"],
          ],
        },
        Sheet2: {
          sheetId: 101,
          rows: [
            ["full_name", "phone", "email", "city"],
            ["Historical One", "+919000000001", "hist1@example.com", "Delhi"],
            ["Historical Two", "+919000000002", "hist2@example.com", "Mumbai"],
          ],
        },
      },
      delayMs: 0,
      error: null,
    },
    [SHEET_ID_2]: {
      title: "Secondary Error Isolation Sheet",
      tabs: {
        Leads: {
          sheetId: 202,
          rows: [
            ["id", "full_name", "phone", "email"],
            ["ext-9001", "Isolated Success", "+919000009001", "iso@example.com"],
          ],
        },
      },
      delayMs: 0,
      error: null,
    },
  }

  // Install clean mock client onto googleSheetClient module
  const origGetSheetsClient = googleSheetClient.getSheetsClient
  googleSheetClient.getSheetsClient = () => ({
    spreadsheets: {
      get: async ({ spreadsheetId }) => {
        const doc = mockStore[spreadsheetId]
        if (!doc) {
          const e = new Error("Requested entity was not found.")
          e.code = 404
          throw e
        }
        if (doc.error) throw doc.error
        return {
          data: {
            properties: { title: doc.title },
            sheets: Object.entries(doc.tabs).map(([title, t]) => ({
              properties: {
                sheetId: t.sheetId,
                title,
                gridProperties: { rowCount: Math.max(t.rows.length, 100) },
              },
            })),
          },
        }
      },
      values: {
        get: async ({ spreadsheetId, range }) => {
          const doc = mockStore[spreadsheetId]
          if (!doc) {
            const e = new Error("Requested entity was not found.")
            e.code = 404
            throw e
          }
          if (doc.delayMs > 0) {
            await new Promise((r) => setTimeout(r, doc.delayMs))
          }
          if (doc.error) throw doc.error
          const { tab, startRow, endRow } = parseA1Range(range)
          const tabObj = doc.tabs[tab]
          if (!tabObj) {
            const e = new Error(`Unable to parse range: ${range}`)
            e.code = 400
            throw e
          }
          const sliceEnd = endRow === null ? tabObj.rows.length : endRow
          const values = tabObj.rows.slice(startRow - 1, sliceEnd)
          return { data: { values } }
        },
      },
    },
  })

  let adminA, adminB, agentA
  let tokA, tokB, tokAgentA
  let cfgSheet1, cfgSheet2, cfgErrSheet

  try {
    await Account.create([
      {
        accountId: TENANT_A,
        companyName: "Google Sync Tenant A",
        displayName: "Tenant A",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Admin A",
        adminEmail: `adm_a_${tag}@test.local`,
        workspaceModeEnabled: false,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: "Google Sync Tenant B",
        displayName: "Tenant B",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Admin B",
        adminEmail: `adm_b_${tag}@test.local`,
        workspaceModeEnabled: false,
        status: "active",
      },
    ])

    ;[adminA, adminB, agentA] = await User.create([
      {
        tenantId: TENANT_A,
        name: "Tenant A Admin",
        email: `adma_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: TENANT_B,
        name: "Tenant B Admin",
        email: `admb_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: TENANT_A,
        name: "Tenant A Agent",
        email: `agenta_${tag}@test.local`,
        password: "TestPassword@123",
        role: "agent",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
    ])

    tokA = makeToken(adminA)
    tokB = makeToken(adminB)
    tokAgentA = makeToken(agentA)

    await runTest("1. Service Account endpoint, inspect, & Cross-Tenant 409 Block without leaking owner", async () => {
      const saRes = await request(app)
        .get("/api/integrations/google-sheets/service-account")
        .set("Authorization", `Bearer ${tokA}`)
      assert.strictEqual(saRes.status, 200)
      assert.strictEqual(saRes.body.serviceAccountEmail, process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL)

      // Non-admin role strictly rejected 403
      const agentForbidden = await request(app)
        .get("/api/integrations/google-sheets")
        .set("Authorization", `Bearer ${tokAgentA}`)
      assert.strictEqual(agentForbidden.status, 403)

      const inspectRes = await request(app)
        .post("/api/integrations/google-sheets/inspect")
        .set("Authorization", `Bearer ${tokA}`)
        .send({ spreadsheetUrl: SHEET_URL_1 })
      assert.strictEqual(inspectRes.status, 200, JSON.stringify(inspectRes.body))
      assert.strictEqual(inspectRes.body.data.spreadsheetId, SHEET_ID_1)
      assert.strictEqual(inspectRes.body.data.suggestedMapping.name, "full_name")
      assert.strictEqual(inspectRes.body.data.suggestedMapping.phone, "phone_number")

      // Connect Sheet1 on Tenant A with syncExisting: true
      const connRes = await request(app)
        .post("/api/integrations/google-sheets")
        .set("Authorization", `Bearer ${tokA}`)
        .send({
          spreadsheetUrl: SHEET_URL_1,
          sheetName: "Sheet1",
          displayName: "Meta Sheet1",
          externalIdHeader: "id",
          columnMapping: {
            name: "full_name",
            phone: "phone_number",
            email: "email",
            city: "city",
            campaign: "campaign_name",
            adset: "adset_name",
            adName: "ad_name",
            formName: "form_name",
            notes: "notes",
            createdAtSource: "created_time",
          },
          saveUnmappedAsCustomFields: true,
          syncExisting: true,
          defaultAssigneeId: agentA._id.toString(),
          tenantId: TENANT_B, // Spoof attempt must be ignored safely
        })
      assert.strictEqual(connRes.status, 201, JSON.stringify(connRes.body))
      cfgSheet1 = connRes.body.data
      assert.strictEqual(cfgSheet1.tenantId, TENANT_A)
      assert.strictEqual(connRes.body.initialSync.inserted, 2)

      // Tenant B attempting /inspect or POST / against Tenant A's sheet gets 409 without TENANT_A leak
      const hijackInspect = await request(app)
        .post("/api/integrations/google-sheets/inspect")
        .set("Authorization", `Bearer ${tokB}`)
        .send({ spreadsheetUrl: SHEET_URL_1 })
      assert.strictEqual(hijackInspect.status, 409)
      assert.ok(!JSON.stringify(hijackInspect.body).includes(TENANT_A), "Must never leak owner tenantId")

      const hijackConn = await request(app)
        .post("/api/integrations/google-sheets")
        .set("Authorization", `Bearer ${tokB}`)
        .send({ spreadsheetUrl: SHEET_URL_1, sheetName: "Sheet2" })
      assert.strictEqual(hijackConn.status, 409)
      assert.ok(!JSON.stringify(hijackConn.body).includes(TENANT_A))
    })

    await runTest("2. Same tenant connects multiple tabs (Sheet1 + Sheet2) & SpreadsheetOwner increments cleanly", async () => {
      const connTab2 = await request(app)
        .post("/api/integrations/google-sheets")
        .set("Authorization", `Bearer ${tokA}`)
        .send({
          spreadsheetUrl: SHEET_URL_1,
          sheetName: "Sheet2",
          displayName: "Meta Sheet2",
          columnMapping: { name: "full_name", phone: "phone", email: "email", city: "city" },
          syncExisting: false,
        })
      assert.strictEqual(connTab2.status, 201, JSON.stringify(connTab2.body))
      cfgSheet2 = connTab2.body.data

      const owner = await SpreadsheetOwner.findOne({ spreadsheetId: SHEET_ID_1 }).lean()
      assert.ok(owner)
      assert.strictEqual(owner.tenantId, TENANT_A)
      assert.strictEqual(owner.activeConfigs, 2)
    })

    await runTest("3. Meta cleanup: p:+91 / p:+65 international E.164, l:->meta: ID, and structured customFields", async () => {
      const lead1 = await Lead.findOne({
        tenantId: TENANT_A,
        externalLeadId: "meta:123456789012345",
      }).lean()
      const lead2 = await Lead.findOne({
        tenantId: TENANT_A,
        externalLeadId: "meta:223456789012345",
      }).lean()

      assert.ok(lead1, "Lead 1 should be stored with meta: prefix externalLeadId")
      assert.ok(lead2, "Lead 2 should be stored with meta: prefix externalLeadId")
      assert.strictEqual(lead1.phone, "+919876543210")
      assert.strictEqual(lead1.phoneNormalized, "+919876543210")
      assert.strictEqual(lead2.phone, "+6591234567", "International number must NOT get +91 prepended")
      assert.strictEqual(lead2.phoneNormalized, "+6591234567")
      assert.strictEqual(lead1.metaLeadId, "123456789012345")
      assert.strictEqual(lead1.campaignName, "Diwali Gold")
      assert.strictEqual(lead1.adsetName, "Broad 25-45")
      assert.strictEqual(lead1.adName, "Video Ad 1")
      assert.strictEqual(lead1.formName, "Luxury Doors Form")
      assert.strictEqual(lead1.message, "Call after 5pm")
      assert.strictEqual(lead1.ownerId.toString(), agentA._id.toString())
      assert.ok(
        Array.isArray(lead1.customFields) &&
          lead1.customFields.some((cf) => cf.key === "project_budget" && cf.value === "10L-15L"),
        "Unmapped column project_budget should be saved in Lead.customFields"
      )
    })

    await runTest("4. Duplicate & Full Rescan idempotency + cross-channel dedup against raw metaLeadId", async () => {
      // Seed legacy raw webhook Lead matching only metaLeadId (no externalLeadId)
      await Lead.create({
        tenantId: TENANT_A,
        name: "Existing Webhook Lead",
        phone: "+919811112222",
        metaLeadId: "999888777666555",
        status: "New",
      })
      mockStore[SHEET_ID_1].tabs.Sheet1.rows.push([
        "l:999888777666555",
        "Webhook Dup Row",
        "p:+91 98111-12222",
        "whdup@example.com",
        "Delhi",
        "Diwali Gold",
        "Set A",
        "Ad 9",
        "Form Z",
        "Duplicate test",
        "2026-12-20T12:00:00Z",
        "5L",
      ])

      const rescanRes = await request(app)
        .post(`/api/integrations/google-sheets/${cfgSheet1.id}/rescan`)
        .set("Authorization", `Bearer ${tokA}`)
      assert.strictEqual(rescanRes.status, 200, JSON.stringify(rescanRes.body))
      assert.strictEqual(rescanRes.body.data.inserted, 0)
      assert.strictEqual(rescanRes.body.data.duplicates, 3)

      const countWithRawMetaId = await Lead.countDocuments({
        tenantId: TENANT_A,
        metaLeadId: "999888777666555",
      })
      assert.strictEqual(countWithRawMetaId, 1, "Cross-channel raw metaLeadId duplicate must not insert a 2nd lead")
    })

    await runTest("5. syncExisting: false skips existing historical rows and imports only new appended row", async () => {
      assert.strictEqual(cfgSheet2.lastSyncedRow, 3)
      const histLead = await Lead.findOne({ tenantId: TENANT_A, email: "hist1@example.com" }).lean()
      assert.strictEqual(histLead, null, "Historical rows must be skipped when syncExisting=false")

      mockStore[SHEET_ID_1].tabs.Sheet2.rows.push([
        "New Appended Lead",
        "+919000000099",
        "newappended@example.com",
        "Bengaluru",
      ])

      const syncRes = await request(app)
        .post(`/api/integrations/google-sheets/${cfgSheet2.id}/sync-now`)
        .set("Authorization", `Bearer ${tokA}`)
      assert.strictEqual(syncRes.status, 200, JSON.stringify(syncRes.body))
      assert.strictEqual(syncRes.body.data.inserted, 1)

      const importedNew = await Lead.findOne({ tenantId: TENANT_A, email: "newappended@example.com" }).lean()
      const stillAbsentHist = await Lead.findOne({ tenantId: TENANT_A, email: "hist2@example.com" }).lean()
      assert.ok(importedNew)
      assert.strictEqual(stillAbsentHist, null)
    })

    await runTest("6. Column reorder resilience maps cleanly & flags headerDriftDetected: true", async () => {
      const s2Rows = mockStore[SHEET_ID_1].tabs.Sheet2.rows
      // Swap headers: [email, city, phone, full_name] and append corresponding row
      s2Rows[0] = ["email", "city", "phone", "full_name"]
      s2Rows.push(["reordered@example.com", "Hyderabad", "p:+91 90000-00111", "Reordered Name"])

      const syncRes = await syncSingleConfig(cfgSheet2.id, { trigger: "manual" })
      assert.strictEqual(syncRes.status, "success")
      assert.strictEqual(syncRes.inserted, 1)
      assert.strictEqual(syncRes.headerDriftDetected, true)

      const reorderedLead = await Lead.findOne({ tenantId: TENANT_A, email: "reordered@example.com" }).lean()
      assert.ok(reorderedLead)
      assert.strictEqual(reorderedLead.name, "Reordered Name")
      assert.strictEqual(reorderedLead.phone, "+919000000111")
      assert.strictEqual(reorderedLead.city, "Hyderabad")

      const freshCfg2 = await SheetSyncConfig.findById(cfgSheet2.id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(freshCfg2.headerDriftDetected, true)

      // PATCH / clears drift banner cleanly
      const patchRes = await request(app)
        .patch(`/api/integrations/google-sheets/${cfgSheet2.id}`)
        .set("Authorization", `Bearer ${tokA}`)
        .send({ clearHeaderDrift: true })
      assert.strictEqual(patchRes.status, 200)
      assert.strictEqual(patchRes.body.data.headerDriftDetected, false)
    })

    await runTest("7. 403 / 404 / 429 error handling + failure isolation across concurrent tenants", async () => {
      // Connect SHEET_ID_2 on Tenant B cleanly first
      const connB = await request(app)
        .post("/api/integrations/google-sheets")
        .set("Authorization", `Bearer ${tokB}`)
        .send({
          spreadsheetUrl: SHEET_URL_2,
          sheetName: "Leads",
          displayName: "Tenant B Sheet",
          columnMapping: { name: "full_name", phone: "phone", email: "email" },
          syncExisting: false,
        })
      assert.strictEqual(connB.status, 201, JSON.stringify(connB.body))
      cfgErrSheet = connB.body.data

      // Break SHEET_ID_1 (403 auth_revoked), while keeping SHEET_ID_2 active + append new row
      const err403 = new Error("The caller does not have permission")
      err403.code = 403
      mockStore[SHEET_ID_1].error = err403
      mockStore[SHEET_ID_2].tabs.Leads.rows.push(["ext-9002", "Isolated Row Two", "+919000009002", "iso2@example.com"])

      await SheetSyncConfig.updateMany(
        { _id: { $in: [cfgSheet2.id, cfgErrSheet.id] } },
        { $set: { nextRunAfter: new Date(Date.now() - 1000) } }
      ).setOptions({ skipTenantFilter: true })

      const batchRes = await runDueSheetSyncs()
      assert.strictEqual(batchRes.dueCount, 2)

      const errDoc403 = await SheetSyncConfig.findById(cfgSheet2.id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(errDoc403.status, "auth_revoked")
      assert.strictEqual(errDoc403.consecutiveFailures, 1)
      assert.ok(new Date(errDoc403.nextRunAfter).getTime() > Date.now())

      // Sibling tenant sheet MUST succeed cleanly in the same run
      const isoLead = await Lead.findOne({ tenantId: TENANT_B, externalLeadId: "gsheet:ext-9002" }).lean()
      assert.ok(isoLead, "One failed sheet must not prevent healthy sibling sheets from syncing")

      // Verify 404 -> not_found and 429 -> error + exponential backoff
      const err404 = new Error("Requested entity was not found.")
      err404.code = 404
      mockStore[SHEET_ID_1].error = err404
      await syncSingleConfig(cfgSheet2.id, { trigger: "cron" })
      const errDoc404 = await SheetSyncConfig.findById(cfgSheet2.id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(errDoc404.status, "not_found")
      assert.strictEqual(errDoc404.consecutiveFailures, 2)

      const err429 = new Error("Quota exceeded")
      err429.code = 429
      mockStore[SHEET_ID_1].error = err429
      await syncSingleConfig(cfgSheet2.id, { trigger: "cron" })
      const errDoc429 = await SheetSyncConfig.findById(cfgSheet2.id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(errDoc429.status, "error")
      assert.strictEqual(errDoc429.consecutiveFailures, 3)

      // Restore mock error to null
      mockStore[SHEET_ID_1].error = null
    })

    await runTest("8. /api/internal/google-sheets/run-sync secret auth (401), CSRF bypass & atomic syncLockUntil guard", async () => {
      const badSecretRes = await request(app)
        .post("/api/internal/google-sheets/run-sync")
        .set("x-sync-secret", "wrong_secret")
      assert.strictEqual(badSecretRes.status, 401)

      mockStore[SHEET_ID_2].delayMs = 150
      mockStore[SHEET_ID_2].tabs.Leads.rows.push(["ext-9003", "Lock Race Lead", "+919000009003", "iso3@example.com"])
      await SheetSyncConfig.updateOne(
        { _id: cfgErrSheet.id },
        { $set: { nextRunAfter: new Date(Date.now() - 1000), syncLockUntil: null } }
      ).setOptions({ skipTenantFilter: true })

      const [r1, r2, r3] = await Promise.all([
        request(app)
          .post("/api/internal/google-sheets/run-sync")
          .set("Cookie", [`client_token=${tokA}`])
          .set("x-sync-secret", process.env.SHEET_SYNC_CRON_SECRET),
        syncSingleConfig(cfgErrSheet.id, { trigger: "cron" }),
        syncSingleConfig(cfgErrSheet.id, { trigger: "cron" }),
      ])

      assert.strictEqual(r1.status, 200, `Expected CSRF exemption 200, got ${r1.status}: ${JSON.stringify(r1.body)}`)
      const skippedCount =
        [r2, r3].filter((x) => x.status === "skipped" && x.reason === "locked").length +
        (r1.body.results || []).filter((x) => x.status === "skipped" && x.reason === "locked").length
      const syncRanViaDueOrLock = skippedCount >= 1 || r1.body.dueCount === 0
      assert.ok(syncRanViaDueOrLock, "Concurrent runners must respect atomic syncLockUntil lock guard")

      const lockLeadCount = await Lead.countDocuments({
        tenantId: TENANT_B,
        externalLeadId: "gsheet:ext-9003",
      })
      assert.strictEqual(lockLeadCount, 1)
      mockStore[SHEET_ID_2].delayMs = 0
    })

    await runTest("9. DELETE /:id preserves leads cleanly & releases SpreadsheetOwner only when last tab removed", async () => {
      const del1 = await request(app)
        .delete(`/api/integrations/google-sheets/${cfgSheet1.id}`)
        .set("Authorization", `Bearer ${tokA}`)
      assert.strictEqual(del1.status, 200)

      let ownerDoc = await SpreadsheetOwner.findOne({ spreadsheetId: SHEET_ID_1 }).lean()
      assert.ok(ownerDoc)
      assert.strictEqual(ownerDoc.activeConfigs, 1)

      const del2 = await request(app)
        .delete(`/api/integrations/google-sheets/${cfgSheet2.id}`)
        .set("Authorization", `Bearer ${tokA}`)
      assert.strictEqual(del2.status, 200)

      ownerDoc = await SpreadsheetOwner.findOne({ spreadsheetId: SHEET_ID_1 }).lean()
      assert.strictEqual(ownerDoc, null, "SpreadsheetOwner must be released once all tenant tabs are deleted")

      // Synced leads MUST remain intact
      const preservedLead = await Lead.findOne({
        tenantId: TENANT_A,
        externalLeadId: "meta:123456789012345",
      }).lean()
      assert.ok(preservedLead, "Disconnecting sheet must preserve synced Lead documents")

      // Tenant B can now claim SHEET_ID_1 cleanly after Tenant A released it
      const claimBRes = await request(app)
        .post("/api/integrations/google-sheets/inspect")
        .set("Authorization", `Bearer ${tokB}`)
        .send({ spreadsheetUrl: SHEET_URL_1 })
      assert.strictEqual(claimBRes.status, 200)
    })
  } finally {
    googleSheetClient.getSheetsClient = origGetSheetsClient
    const testTenants = [TENANT_A, TENANT_B]
    await Promise.all([
      Lead.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      SheetSyncLog.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      SheetSyncConfig.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      SpreadsheetOwner.deleteMany({ spreadsheetId: { $in: [SHEET_ID_1, SHEET_ID_2] } }),
      User.deleteMany({ email: { $regex: tag } }),
      Account.deleteMany({ accountId: { $in: testTenants } }),
    ]).catch((e) => console.warn("Cleanup notice:", e.message))
    testTenants.forEach((t) => invalidateAccountWorkspaceModeCache(t))
    await mongoose.disconnect().catch(() => {})
  }

  console.log(`\n=== GOOGLE SHEETS SYNC QA SUMMARY: ${passed} passed, ${failed} failed ===`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error("Fatal error:", err)
  process.exit(1)
})
