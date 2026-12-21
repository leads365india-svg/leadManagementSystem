/**
 * Comprehensive Verification Suite:
 * Lead Import Custom Fields, Meta Ads 19-Column Preservation, CSV Encoding, & Tenant Isolation
 *
 * Covers all 16 mandatory scenarios:
 *  1. Standard field auto-mapping (full_name -> name, phone_number + Meta "p:" -> phone, city -> city)
 *  2. Tenant-specific Custom Fields dropdown (/config isolation & permissions)
 *  3. Explicit single Custom Field creation from unknown header + ZERO auto-creation during parse/preview
 *  4. Bulk Custom Field creation for all unmapped Meta CSV columns without mutating existing fields
 *  5. Long header normalization, Unicode/currency stripping, and 50-char key / 100-char label constraints
 *  6. Duplicate key collision handling (_2, _3 deterministic suffixing + <=50 char invariant)
 *  7. Cross-tenant Custom Field name parity & strict isolation (Tenant A vs Tenant B)
 *  8. Preview showing all 19 reference BoonDoors CSV columns & Custom Fields
 *  9. Full import retaining all 19 column values, exact 18-digit Meta IDs as strings, Lead Source & platform
 * 10. Lead Detail API returning all 16 saved Custom Fields + attribution
 * 11. CSV UTF-8 BOM handling
 * 12. CSV UTF-16LE (comma + tab) & UTF-16BE conversion (fixing binary null-byte error)
 * 13. Malformed / binary file rejection (PDF, PNG, ZIP, random null bytes, UTF-32)
 * 14. Duplicate leads protection (never overwrite) + batch retry idempotency
 * 15. RBAC, permission & unauthorized tenant/Super Admin rejection
 * 16. Generic future unseen Meta form CSV (arbitrary long headers) + phone alpha guard
 */

process.env.NODE_ENV = "test"
const path = require("path")
const dns = require("dns")
try {
  dns.setServers(["8.8.8.8", "1.1.1.1"])
} catch (_) {}

const dotenv = require("dotenv")
dotenv.config({ path: path.join(__dirname, "../.env") })

const assert = require("assert")
const mongoose = require("mongoose")
const request = require("supertest")
const jwt = require("jsonwebtoken")

const app = require("../start")
const Account = require("../models/Account")
const User = require("../models/User")
const Role = require("../models/Role")
const Lead = require("../models/Lead")
const { CustomField } = require("../models/CustomField")
const {
  decodeCsvBuffer,
  parseAndValidateImportDate,
  normalizeCsvHeaderKey,
  normalizeCsvHeaderLabel,
  resolveUniqueCustomFieldKey,
} = require("../services/leadImportService")
const { invalidateAccountWorkspaceModeCache } = require("../middleware/tenantContext")
const { invalidateTenantRoleCache } = require("../middleware/authMiddleware")

const JWT_SECRET = process.env.JWT_SECRET || "leadflow-dev-secret-key-min32-chars-for-local-only"

const REFERENCE_19_HEADERS = [
  "id",
  "created_time",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "campaign_id",
  "campaign_name",
  "form_id",
  "form_name",
  "is_organic",
  "platform",
  "what_best_describes_you?",
  "what_is_the_current_stage_of_your_project?",
  "what_is_the_approximate_construction_area_of_your_project?",
  "what_is_your_approximate_total_budget_for_wooden_doors?_our_premium_solid_wood_doors_start_at_₹3,000_per_sq._ft.",
  "full_name",
  "phone_number",
  "city",
]

function csvEscape(val) {
  const s = String(val ?? "")
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function buildReferenceCsv(rows) {
  return [
    REFERENCE_19_HEADERS.map(csvEscape).join(","),
    ...rows.map((r) => REFERENCE_19_HEADERS.map((h) => csvEscape(r[h] ?? "")).join(",")),
  ].join("\n")
}

function makeUtf16BeBufferWithBom(str) {
  const le = Buffer.from(str, "utf16le")
  const be = Buffer.alloc(le.length + 2)
  be[0] = 0xfe
  be[1] = 0xff
  for (let i = 0; i < le.length; i += 2) {
    be[i + 2] = le[i + 1]
    be[i + 3] = le[i]
  }
  return be
}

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
    { expiresIn: "1h" },
  )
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
  console.log("=====================================================================")
  console.log("  META ADS 19-COLUMN & DYNAMIC CUSTOM FIELDS IMPORT TEST SUITE       ")
  console.log("=====================================================================\n")

  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI)
  }

  const tag = `meta_cf_${Date.now()}`
  const BOONDOORS_TENANT = `ACC-BOON-${tag}`
  const TENANT_B = `ACC-TENB-${tag}`

  let boonAdmin, boonStaffNoSettings, boonReadOnly, tenantBAdmin, superAdmin
  let boonAdminToken, boonStaffToken, boonReadOnlyToken, tenantBToken, superAdminToken

  const sampleRow1 = {
    id: "120214567890123456",
    created_time: "2026-04-12T10:30:00+05:30",
    ad_id: "120214567890999888",
    ad_name: "Solid Teak Main Door Ad",
    adset_id: "120214567890777666",
    adset_name: "Bengaluru Villa Owners",
    campaign_id: "120214567890555444",
    campaign_name: "BoonDoors Luxury Leads Q2",
    form_id: "120214567890333222",
    form_name: "BoonDoors Door Consultation Form",
    is_organic: "false",
    platform: "fb",
    "what_best_describes_you?": "Homeowner / Villa Owner",
    "what_is_the_current_stage_of_your_project?": "Plastering & Finishing",
    "what_is_the_approximate_construction_area_of_your_project?": "4,200 sq. ft.",
    "what_is_your_approximate_total_budget_for_wooden_doors?_our_premium_solid_wood_doors_start_at_₹3,000_per_sq._ft.":
      "₹3,00,000 - ₹5,00,000",
    full_name: "Siddharth Menon",
    phone_number: "p:+919876541111",
    city: "Bengaluru",
  }

  const sampleRow2 = {
    id: "120214567890123999",
    created_time: "2026-04-12T11:45:00+05:30",
    ad_id: "120214567890999777",
    ad_name: "Acoustic Flush Door Reel",
    adset_id: "120214567890777555",
    adset_name: "Hyderabad Architects",
    campaign_id: "120214567890555333",
    campaign_name: "BoonDoors Architects Q2",
    form_id: "120214567890333111",
    form_name: "Architect Specification Form",
    is_organic: "true",
    platform: "ig",
    "what_best_describes_you?": "Architect / Interior Designer",
    "what_is_the_current_stage_of_your_project?": "Design & Planning",
    "what_is_the_approximate_construction_area_of_your_project?": "12,000 sq. ft.",
    "what_is_your_approximate_total_budget_for_wooden_doors?_our_premium_solid_wood_doors_start_at_₹3,000_per_sq._ft.":
      "₹10,00,000+",
    full_name: "Ananya Reddy",
    phone_number: "p:+919849012345",
    city: "Hyderabad",
  }

  try {
    await Account.create([
      {
        accountId: BOONDOORS_TENANT,
        companyName: "BoonDoors Pvt Ltd",
        displayName: "BoonDoors",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Boon Admin",
        adminEmail: `boonadmin_${tag}@test.local`,
        workspaceModeEnabled: false,
        status: "active",
      },
      {
        accountId: TENANT_B,
        companyName: "Tenant B Doors",
        displayName: "Tenant B",
        adminUserId: new mongoose.Types.ObjectId(),
        adminName: "Tenant B Admin",
        adminEmail: `tenbadmin_${tag}@test.local`,
        workspaceModeEnabled: false,
        status: "active",
      },
    ])

    const [staffNoSettingsRole, readOnlyRole] = await Role.create([
      {
        tenantId: BOONDOORS_TENANT,
        name: "Sales Importer Without Schema Rights",
        slug: `importer_nomanage_${tag}`,
        permissions: ["dashboard.view", "leads.view.all", "leads.create"],
      },
      {
        tenantId: BOONDOORS_TENANT,
        name: "Viewer Only",
        slug: `viewer_${tag}`,
        permissions: ["dashboard.view", "leads.view.all"],
      },
    ])

    ;[boonAdmin, boonStaffNoSettings, boonReadOnly, tenantBAdmin, superAdmin] = await User.create([
      {
        tenantId: BOONDOORS_TENANT,
        name: "Boon Admin",
        email: `boonadmin_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: BOONDOORS_TENANT,
        name: "Boon Importer",
        email: `boonstaff_${tag}@test.local`,
        password: "TestPassword@123",
        role: staffNoSettingsRole.slug,
        roleId: staffNoSettingsRole._id,
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: BOONDOORS_TENANT,
        name: "Boon Viewer",
        email: `boonviewer_${tag}@test.local`,
        password: "TestPassword@123",
        role: readOnlyRole.slug,
        roleId: readOnlyRole._id,
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: TENANT_B,
        name: "Tenant B Admin",
        email: `tenbadmin_${tag}@test.local`,
        password: "TestPassword@123",
        role: "account_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
      {
        tenantId: null,
        name: "Super Admin",
        email: `sa_${tag}@test.local`,
        password: "TestPassword@123",
        role: "super_admin",
        status: "active",
        isActive: true,
        tokenVersion: 1,
      },
    ])

    boonAdminToken = makeToken(boonAdmin)
    boonStaffToken = makeToken(boonStaffNoSettings)
    boonReadOnlyToken = makeToken(boonReadOnly)
    tenantBToken = makeToken(tenantBAdmin)
    superAdminToken = makeToken(superAdmin)

    // Pre-seed one custom field on Tenant B to verify strict tenant isolation in Test 2
    await CustomField.create({
      tenantId: TENANT_B,
      name: "tenant_b_exclusive_field",
      label: "Tenant B Exclusive Field",
      type: "text",
      status: "active",
    })

    // -------------------------------------------------------------------------
    // TEST 1 & 2: Standard mappings + parse non-mutation + tenant config isolation
    // -------------------------------------------------------------------------
    await runTest("1 & 2. Maps 3 standard Meta CSV columns cleanly and isolates /config custom fields per tenant", async () => {
      const cfgA = await request(app)
        .get("/api/leads/import/config")
        .set("Authorization", `Bearer ${boonAdminToken}`)
      assert.strictEqual(cfgA.status, 200)
      assert.strictEqual(cfgA.body.data.scope.canCreateCustomFields, true)
      assert(
        !cfgA.body.data.customFields.some((cf) => cf.name === "tenant_b_exclusive_field"),
        "Tenant A must NEVER see Tenant B custom fields",
      )

      const cfgB = await request(app)
        .get("/api/leads/import/config")
        .set("Authorization", `Bearer ${tenantBToken}`)
      assert.strictEqual(cfgB.status, 200)
      assert(
        cfgB.body.data.customFields.some((cf) => cf.name === "tenant_b_exclusive_field"),
        "Tenant B must see its own active custom fields",
      )

      const csv = buildReferenceCsv([sampleRow1, sampleRow2])
      const parseRes = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .attach("file", Buffer.from(csv, "utf8"), "boondoors_meta_19cols.csv")
      assert.strictEqual(parseRes.status, 200, JSON.stringify(parseRes.body))
      assert.strictEqual(parseRes.body.data.headers.length, 19)

      const { autoMapping, columnSuggestions, rows } = parseRes.body.data
      assert.strictEqual(autoMapping.full_name, "name")
      assert.strictEqual(autoMapping.phone_number, "phone")
      assert.strictEqual(autoMapping.city, "city")

      // Critical: None of the 16 non-standard columns should be mis-mapped to standard CRM fields
      for (const h of REFERENCE_19_HEADERS.slice(0, 16)) {
        assert.strictEqual(autoMapping[h], "", `Unknown Meta header '${h}' must not auto-map before custom field creation`)
        assert(columnSuggestions[h]?.suggestedKey, `Suggestion missing for ${h}`)
        assert(columnSuggestions[h]?.suggestedKey.length <= 50, `Suggested key > 50 chars for ${h}`)
        assert(columnSuggestions[h]?.suggestedLabel.length <= 100, `Suggested label > 100 chars for ${h}`)
      }

      // 18-digit Meta IDs must stay exact strings (not rounded to 120214567890123460 float)
      assert.strictEqual(rows[0].id, "120214567890123456")
      assert.strictEqual(rows[1].id, "120214567890123999")

      // Upload & parse must NOT implicitly create any CustomField records in MongoDB
      const countAfterParse = await CustomField.countDocuments({ tenantId: BOONDOORS_TENANT }).setOptions({ skipTenantFilter: true })
      assert.strictEqual(countAfterParse, 0, "File parse must NEVER create database CustomField records implicitly")
    })

    // -------------------------------------------------------------------------
    // TEST 3 & 5: Single Custom Field creation + long header normalization + 50-char key
    // -------------------------------------------------------------------------
    let doorsBudgetFieldKey = ""
    await runTest("3 & 5. Creates single Custom Field from long Unicode Meta header with label <= 100 and key <= 50", async () => {
      const longDoorsHeader =
        "what_is_your_approximate_total_budget_for_wooden_doors?_our_premium_solid_wood_doors_start_at_₹3,000_per_sq._ft."
      const unseenLongHeader =
        "what_is_your_preferred_architectural_cladding_specification_for_luxury_commercial_atrium_entrance_projects_in_south_india_phase_2?"

      // Direct helper check on unseen 128-char header
      const unseenLabel = normalizeCsvHeaderLabel(unseenLongHeader)
      const unseenKey = normalizeCsvHeaderKey(unseenLongHeader, unseenLabel)
      assert(unseenLabel.length >= 2 && unseenLabel.length <= 100, `Label length invalid: ${unseenLabel.length}`)
      assert(unseenKey.length >= 2 && unseenKey.length <= 50, `Key length > 50: ${unseenKey} (${unseenKey.length})`)
      assert(/^[a-z0-9_]+$/.test(unseenKey), `Invalid key chars: ${unseenKey}`)

      // Single field creation API for the BoonDoors budget column
      const createRes = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          header: longDoorsHeader,
          type: "text",
        })
      assert.strictEqual(createRes.status, 201, JSON.stringify(createRes.body))
      const created = createRes.body.data.created[0]
      assert.strictEqual(created.name, "meta_wooden_doors_budget")
      assert.strictEqual(created.label, "Wooden Doors Budget")
      assert.strictEqual(created.type, "text")
      assert(created.name.length <= 50)
      assert(created.label.length <= 100)
      doorsBudgetFieldKey = created.key // customField:meta_wooden_doors_budget
    })

    // -------------------------------------------------------------------------
    // TEST 4: Bulk create remaining 15 Meta Custom Fields & verify auto-mapping
    // -------------------------------------------------------------------------
    let full19Mapping = {}
    await runTest("4. Bulk creates remaining 15 BoonDoors Meta Custom Fields without overwriting existing ones", async () => {
      const remaining15Headers = REFERENCE_19_HEADERS.slice(0, 15) // all except longDoorsHeader + 3 std
      const bulkRes = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          items: remaining15Headers.map((h) => ({ header: h, type: "text" })),
        })
      assert.strictEqual(bulkRes.status, 201, JSON.stringify(bulkRes.body))
      assert.strictEqual(bulkRes.body.data.created.length, 15)

      const createdByHeader = {}
      for (const c of bulkRes.body.data.created) {
        createdByHeader[c.sourceHeader] = c
        assert(c.name.length <= 50 && /^[a-z0-9_]+$/.test(c.name), `Invalid key ${c.name}`)
        assert(c.label.length <= 100, `Label > 100: ${c.label}`)
      }
      assert.strictEqual(createdByHeader.id.label, "Meta Lead ID")
      assert.strictEqual(createdByHeader.id.name, "meta_lead_id")
      assert.strictEqual(createdByHeader.campaign_name.label, "Meta Campaign Name")
      assert.strictEqual(createdByHeader.form_name.label, "Meta Form Name")
      assert.strictEqual(createdByHeader.platform.label, "Meta Platform")
      assert.strictEqual(createdByHeader["what_is_the_current_stage_of_your_project?"].label, "Current Project Stage")
      assert.strictEqual(
        createdByHeader["what_is_the_approximate_construction_area_of_your_project?"].label,
        "Construction Area",
      )

      // Confirm /config now has all 16 active custom fields scoped to BOONDOORS_TENANT
      const cfgAfter = await request(app)
        .get("/api/leads/import/config")
        .set("Authorization", `Bearer ${boonAdminToken}`)
      assert.strictEqual(cfgAfter.status, 200)
      assert.strictEqual(cfgAfter.body.data.customFields.length, 16)

      // Re-parsing the 19-col CSV must now auto-map ALL 19 columns!
      const csv = buildReferenceCsv([sampleRow1, sampleRow2])
      const reParse = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .attach("file", Buffer.from(csv, "utf8"), "boondoors_meta_19cols.csv")
      assert.strictEqual(reParse.status, 200)
      full19Mapping = reParse.body.data.autoMapping
      for (const h of REFERENCE_19_HEADERS) {
        assert(full19Mapping[h], `Expected column '${h}' to auto-map cleanly after Custom Fields created`)
      }
      assert.strictEqual(full19Mapping[REFERENCE_19_HEADERS[15]], doorsBudgetFieldKey)
    })

    // -------------------------------------------------------------------------
    // TEST 6: Duplicate key collision handling without overwriting existing field
    // -------------------------------------------------------------------------
    await runTest("6. Duplicate key collision generates deterministic suffix <= 50 chars and never overwrites existing field", async () => {
      const longPrefix = "architectural_custom_sliding_partition_finish_for_vip_villas" // > 50 chars
      const c1 = resolveUniqueCustomFieldKey(longPrefix, new Set())
      const c2 = resolveUniqueCustomFieldKey(longPrefix, new Set([c1]))
      assert(c1.length <= 50 && c2.length <= 50 && c1 !== c2 && c2.endsWith("_2"))

      // API collision test against existing meta_wooden_doors_budget on BOONDOORS_TENANT
      const collRes = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          items: [
            { header: "Secondary Doors Budget 1", label: "Secondary Doors Budget", name: "meta_wooden_doors_budget" },
            { header: "Secondary Doors Budget 2", label: "Secondary Doors Budget Copy", name: "meta_wooden_doors_budget" },
          ],
        })
      assert.strictEqual(collRes.status, 201, JSON.stringify(collRes.body))
      assert.strictEqual(collRes.body.data.created[0].name, "meta_wooden_doors_budget_2")
      assert.strictEqual(collRes.body.data.created[1].name, "meta_wooden_doors_budget_3")

      // Original field untouched
      const original = await CustomField.findOne({ tenantId: BOONDOORS_TENANT, name: "meta_wooden_doors_budget" })
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(original.label, "Wooden Doors Budget")
    })

    // -------------------------------------------------------------------------
    // TEST 7: Same field name across two tenants with strict isolation
    // -------------------------------------------------------------------------
    await runTest("7. Same Custom Field key allowed cleanly in Tenant B without cross-tenant collision or leakage", async () => {
      const resB = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          header: REFERENCE_19_HEADERS[15],
          type: "text",
        })
      assert.strictEqual(resB.status, 201, JSON.stringify(resB.body))
      assert.strictEqual(resB.body.data.created[0].name, "meta_wooden_doors_budget")

      // Confirm Tenant B still cannot see BoonDoors fields like meta_wooden_doors_budget_2
      const cfgB = await request(app)
        .get("/api/leads/import/config")
        .set("Authorization", `Bearer ${tenantBToken}`)
      assert(!cfgB.body.data.customFields.some((f) => f.name === "meta_wooden_doors_budget_2"))
    })

    // -------------------------------------------------------------------------
    // TEST 8, 9 & 10: Preview 19 cols -> Execute Import -> GET /api/leads/:id
    // -------------------------------------------------------------------------
    let importedLeadId1 = null
    const batchId = `boon_batch_${tag}`
    await runTest("8, 9 & 10. Previews all 19 columns, imports retaining all 19 values & IDs, and returns all 16 Custom Fields in Lead Detail API", async () => {
      const previewRes = await request(app)
        .post("/api/leads/import/preview")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          rows: [
            { __rowNumber: 1, ...sampleRow1 },
            { __rowNumber: 2, ...sampleRow2 },
          ],
          mapping: full19Mapping,
          defaultSource: "Meta Ads",
        })
      assert.strictEqual(previewRes.status, 200, JSON.stringify(previewRes.body))
      assert.strictEqual(previewRes.body.data.summary.valid, 2)
      const pRow1 = previewRes.body.data.rows[0]
      assert.strictEqual(pRow1.data.name, "Siddharth Menon")
      assert.strictEqual(pRow1.data.phoneNormalized, "+919876541111")
      assert.strictEqual(pRow1.data.city, "Bengaluru")
      assert.strictEqual(pRow1.data.source, "Meta Ads")
      assert.strictEqual(pRow1.data.customFields.length, 16)

      const execRes = await request(app)
        .post("/api/leads/import/execute")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          rows: [
            { __rowNumber: 1, ...sampleRow1 },
            { __rowNumber: 2, ...sampleRow2 },
          ],
          mapping: full19Mapping,
          defaultSource: "Meta Ads",
          importBatchId: batchId,
          fileName: "boondoors_meta_19cols.csv",
        })
      assert.strictEqual(execRes.status, 200, JSON.stringify(execRes.body))
      assert.strictEqual(execRes.body.data.summary.imported, 2)
      importedLeadId1 = execRes.body.data.results[0].leadId
      const importedLeadId2 = execRes.body.data.results[1].leadId
      assert(importedLeadId1 && importedLeadId2)

      // Fetch via Lead Detail API
      const detailRes = await request(app)
        .get(`/api/leads/${importedLeadId1}`)
        .set("Authorization", `Bearer ${boonAdminToken}`)
      assert.strictEqual(detailRes.status, 200, JSON.stringify(detailRes.body))
      const lead = detailRes.body.data
      assert.strictEqual(lead.name, "Siddharth Menon")
      assert.strictEqual(lead.phoneNormalized, "+919876541111")
      assert.strictEqual(lead.city, "Bengaluru")
      assert.strictEqual(lead.source, "Meta Ads")
      assert.strictEqual(lead.platform, "fb")
      assert.strictEqual(lead.campaignName, "BoonDoors Luxury Leads Q2")
      assert.strictEqual(lead.adName, "Solid Teak Main Door Ad")
      assert.strictEqual(lead.adsetName, "Bengaluru Villa Owners")
      assert.strictEqual(lead.campaignId, "120214567890555444")
      assert.strictEqual(lead.metadata.metaLeadId, "120214567890123456")

      // Verify ALL 16 Custom Fields exist intact without overwriting each other
      assert.strictEqual(lead.customFields.length, 16)
      assert.strictEqual(lead.metadata.customFields.length, 16)
      const cfByKey = Object.fromEntries(lead.customFields.map((f) => [f.key, f]))
      assert.strictEqual(cfByKey.meta_lead_id.value, "120214567890123456")
      assert.strictEqual(cfByKey.meta_created_time.value, "2026-04-12T10:30:00+05:30")
      assert.strictEqual(cfByKey.meta_ad_id.value, "120214567890999888")
      assert.strictEqual(cfByKey.meta_ad_name.value, "Solid Teak Main Door Ad")
      assert.strictEqual(cfByKey.meta_adset_id.value, "120214567890777666")
      assert.strictEqual(cfByKey.meta_adset_name.value, "Bengaluru Villa Owners")
      assert.strictEqual(cfByKey.meta_campaign_id.value, "120214567890555444")
      assert.strictEqual(cfByKey.meta_campaign_name.value, "BoonDoors Luxury Leads Q2")
      assert.strictEqual(cfByKey.meta_form_id.value, "120214567890333222")
      assert.strictEqual(cfByKey.meta_form_name.value, "BoonDoors Door Consultation Form")
      assert.strictEqual(cfByKey.is_organic.value, "false")
      assert.strictEqual(cfByKey.meta_platform.value, "fb")
      assert.strictEqual(cfByKey.what_best_describes_you.value, "Homeowner / Villa Owner")
      assert.strictEqual(cfByKey.current_project_stage.value, "Plastering & Finishing")
      assert.strictEqual(cfByKey.construction_area.value, "4,200 sq. ft.")
      assert.strictEqual(cfByKey.meta_wooden_doors_budget.value, "₹3,00,000 - ₹5,00,000")

      // Tenant B must NEVER see BoonDoors lead
      const crossRead = await request(app)
        .get(`/api/leads/${importedLeadId1}`)
        .set("Authorization", `Bearer ${tenantBToken}`)
      assert(crossRead.status === 404 || crossRead.status === 403)
    })

    // -------------------------------------------------------------------------
    // TEST 11, 12 & 13: UTF-8 BOM, UTF-16LE (comma + tab), UTF-16BE, Binary rejection
    // -------------------------------------------------------------------------
    await runTest("11 & 12. Parses UTF-8 BOM, UTF-16LE (comma & tab Excel export), and UTF-16BE CSVs without binary null-byte errors", async () => {
      const csvText = buildReferenceCsv([sampleRow1])

      // UTF-8 BOM
      const utf8BomBuf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(csvText, "utf8")])
      const rUtf8Bom = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .attach("file", utf8BomBuf, "utf8_bom.csv")
      assert.strictEqual(rUtf8Bom.status, 200)
      assert.strictEqual(rUtf8Bom.body.data.rows[0].id, "120214567890123456")

      // UTF-16LE with BOM (Excel CSV / Meta TSV export with ₹ currency!)
      const utf16LeComma = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csvText, "utf16le")])
      const rUtf16Le = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .attach("file", utf16LeComma, "excel_utf16le.csv")
      assert.strictEqual(rUtf16Le.status, 200, JSON.stringify(rUtf16Le.body))
      assert.strictEqual(rUtf16Le.body.data.headers.length, 19)
      assert.strictEqual(rUtf16Le.body.data.rows[0].id, "120214567890123456")
      assert.strictEqual(
        rUtf16Le.body.data.rows[0][REFERENCE_19_HEADERS[15]],
        "₹3,00,000 - ₹5,00,000",
      )

      // UTF-16LE Tab-Delimited (standard Meta Business Suite Excel export!)
      const tsvText = [
        REFERENCE_19_HEADERS.join("\t"),
        REFERENCE_19_HEADERS.map((h) => String(sampleRow1[h] ?? "").replace(/\t/g, " ")).join("\t"),
      ].join("\n")
      const utf16LeTsv = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(tsvText, "utf16le")])
      const rUtf16Tsv = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .attach("file", utf16LeTsv, "meta_excel_tsv_utf16le.csv")
      assert.strictEqual(rUtf16Tsv.status, 200, JSON.stringify(rUtf16Tsv.body))
      assert.strictEqual(rUtf16Tsv.body.data.rows[0].city, "Bengaluru")
      assert.strictEqual(rUtf16Tsv.body.data.rows[0].id, "120214567890123456")

      // UTF-16BE with BOM
      const utf16BeBuf = makeUtf16BeBufferWithBom(csvText)
      const rUtf16Be = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .attach("file", utf16BeBuf, "utf16be.csv")
      assert.strictEqual(rUtf16Be.status, 200, JSON.stringify(rUtf16Be.body))
      assert.strictEqual(rUtf16Be.body.data.rows[0].full_name, "Siddharth Menon")
    })

    await runTest("13. Rejects PDF, PNG, ZIP, UTF-32, and malformed binary null-byte CSVs cleanly", async () => {
      const badPayloads = [
        { name: "fake_pdf.csv", buf: Buffer.from("%PDF-1.7\n%binary content\x00\x01", "binary") },
        { name: "fake_png.csv", buf: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]) },
        { name: "fake_zip.csv", buf: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]) },
        { name: "null_bytes.csv", buf: Buffer.from("name,phone\nRamesh,\x00\x01\x02\x03binary", "latin1") },
      ]
      for (const item of badPayloads) {
        const res = await request(app)
          .post("/api/leads/import/parse")
          .set("Authorization", `Bearer ${boonAdminToken}`)
          .attach("file", item.buf, item.name)
        assert.strictEqual(res.status, 400, `Expected 400 rejection for ${item.name}, got ${res.status}`)
      }

      // Direct unit check on UTF-32 BOM
      assert.throws(() => decodeCsvBuffer(Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00])))
    })

    // -------------------------------------------------------------------------
    // TEST 14: Duplicate leads & retry idempotency
    // -------------------------------------------------------------------------
    await runTest("14. Prevents duplicate lead overwrite and handles batch retry idempotency cleanly", async () => {
      // Retry exact same batchId -> skipped without inserting duplicates
      const retryRes = await request(app)
        .post("/api/leads/import/execute")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          rows: [{ __rowNumber: 1, ...sampleRow1 }],
          mapping: full19Mapping,
          defaultSource: "Meta Ads",
          importBatchId: batchId,
        })
      assert.strictEqual(retryRes.status, 200)
      assert.strictEqual(retryRes.body.data.summary.imported, 0)
      assert.strictEqual(retryRes.body.data.summary.skipped, 1)

      // Different batchId with modified city for existing phone -> duplicate rejected (no overwrite!)
      const newBatchDup = await request(app)
        .post("/api/leads/import/execute")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({
          rows: [{ __rowNumber: 1, ...sampleRow1, city: "Attempted Overwrite City" }],
          mapping: full19Mapping,
          defaultSource: "Meta Ads",
          importBatchId: `dup_${tag}`,
        })
      assert.strictEqual(newBatchDup.status, 200)
      assert.strictEqual(newBatchDup.body.data.summary.duplicate, 1)

      const untouchedLead = await Lead.findById(importedLeadId1).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(untouchedLead.city, "Bengaluru", "Existing lead must NEVER be overwritten on duplicate import")
    })

    // -------------------------------------------------------------------------
    // TEST 15: Permission & unauthorized tenant/Super Admin rejection
    // -------------------------------------------------------------------------
    await runTest("15. Enforces RBAC permissions, read-only Super Admin block, and anti-tenantId spoofing", async () => {
      // Viewer blocked on parse & custom-fields & execute
      const rViewerParse = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${boonReadOnlyToken}`)
        .attach("file", Buffer.from("full_name,phone_number\nTest,+919800000001", "utf8"), "t.csv")
      assert.strictEqual(rViewerParse.status, 403)

      // Staff with leads.create but WITHOUT settings.manage blocked on creating schema Custom Fields
      const rStaffCf = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${boonStaffToken}`)
        .send({ header: "Unauthorized Col", type: "text" })
      assert.strictEqual(rStaffCf.status, 403, `Expected 403 for non-admin schema creation, got ${rStaffCf.status}`)

      // Super Admin blocked from creating Custom Fields or importing leads
      const rSaCf = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .set("x-tenant-id", BOONDOORS_TENANT)
        .send({ header: "SA Col", type: "text" })
      assert.strictEqual(rSaCf.status, 403)

      // Body tenantId spoofing rejected
      const rSpoof = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${boonAdminToken}`)
        .send({ header: "Spoof Col", tenantId: TENANT_B })
      assert.strictEqual(rSpoof.status, 403)
    })

    // -------------------------------------------------------------------------
    // TEST 16: Generic unseen form CSV workflow + bad alpha phone guard
    // -------------------------------------------------------------------------
    await runTest("16. Supports completely new unseen Meta CSV headers generically and rejects bad alpha phone numbers", async () => {
      const genericHeader1 = "what_kind_of_veneer_finish_do_you_prefer_for_bedrooms?"
      const genericHeader2 = "expected_handover_quarter_for_your_site"
      const customCsv = [
        `full_name,phone_number,__proto__,${genericHeader1},${genericHeader2}`,
        `Karthik Rao,p:+919900112233,hack,Natural Teak Matte,Q4 2026`,
        `Invalid Phone Row,abc9876543210,x,Walnut,Q1 2027`,
      ].join("\n")

      const parseGeneric = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .attach("file", Buffer.from(customCsv, "utf8"), "future_form.csv")
      assert.strictEqual(parseGeneric.status, 200)
      assert(
        !parseGeneric.body.data.headers.includes("__proto__") || !parseGeneric.body.data.autoMapping.__proto__,
        "Prototype pollution key must remain harmless",
      )

      // Create custom fields for unseen headers in Tenant B dynamically
      const createGenericCfs = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          items: [
            { header: genericHeader1, type: "text" },
            { header: genericHeader2, type: "text" },
          ],
        })
      assert.strictEqual(createGenericCfs.status, 201)
      const [cf1, cf2] = createGenericCfs.body.data.created

      const execGeneric = await request(app)
        .post("/api/leads/import/execute")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          rows: parseGeneric.body.data.rows,
          mapping: {
            full_name: "name",
            phone_number: "phone",
            [genericHeader1]: cf1.key,
            [genericHeader2]: cf2.key,
          },
          defaultSource: "Meta Ads",
          importBatchId: `generic_${tag}`,
        })
      assert.strictEqual(execGeneric.status, 200)
      assert.strictEqual(execGeneric.body.data.summary.imported, 1)
      assert.strictEqual(execGeneric.body.data.summary.failed, 1)
      assert(execGeneric.body.data.results[1].reason.includes("Invalid phone"))

      const savedGenericLead = await Lead.findById(execGeneric.body.data.results[0].leadId)
        .setOptions({ skipTenantFilter: true })
        .lean()
      assert.strictEqual(savedGenericLead.customFields.find((f) => f.key === cf1.name).value, "Natural Teak Matte")
      assert.strictEqual(savedGenericLead.customFields.find((f) => f.key === cf2.name).value, "Q4 2026")
    })

    // -------------------------------------------------------------------------
    // TEST 17: Preserving CSV Dates, ISO 8601 Timezones, Safe 'date' CF Validation & createdAt Separation
    // -------------------------------------------------------------------------
    await runTest("17. Preserves ISO 8601 timestamps & timezones verbatim, validates date CFs strictly, and keeps CRM createdAt separate", async () => {
      // Unit checks on safe date validator
      for (const validDate of [
        "2026-12-21T10:00:28+05:30",
        "2026-12-21T23:55:00-08:00",
        "2026-12-21T10:00:28Z",
        "2026-12-21",
        "21/12/2026",
        "21 Dec 2026",
      ]) {
        const res = parseAndValidateImportDate(validDate)
        assert.strictEqual(res.valid, true, `Expected valid date '${validDate}': ${res.error}`)
        assert.strictEqual(res.value, validDate, `Must preserve exact source string '${validDate}'`)
      }
      for (const badDate of ["2026-02-29", "2026-02-31", "2026-13-01", "31/04/2026", "not-a-date", "12345"]) {
        const res = parseAndValidateImportDate(badDate)
        assert.strictEqual(res.valid, false, `Expected invalid date '${badDate}' to fail`)
      }

      // Create Meta Created Time & Preferred Visit Date as Custom Fields of type "date" in Tenant B
      const cfDateCreate = await request(app)
        .post("/api/leads/import/custom-fields")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          items: [
            { header: "created_time", type: "date" },
            { header: "preferred_visit_date", label: "Preferred Visit Date", type: "date" },
          ],
        })
      assert.strictEqual(cfDateCreate.status, 201, JSON.stringify(cfDateCreate.body))
      const [cfCreatedTime, cfVisitDate] = cfDateCreate.body.data.created
      assert.strictEqual(cfCreatedTime.name, "meta_created_time")
      assert.strictEqual(cfCreatedTime.label, "Meta Created Time")
      assert.strictEqual(cfCreatedTime.type, "date")

      const dateCsv = [
        "full_name,phone_number,created_time,preferred_visit_date",
        "Meera Iyer,p:+919822334455,2026-12-21T10:00:28+05:30,2026-12-21T23:55:00-08:00",
        "Vikram Historical,p:+919822334466,2024-01-15T08:00:00+05:30,21/12/2026",
        "Bad Date Lead,p:+919822334477,2026-02-31T10:00:28+05:30,not-a-date",
      ].join("\n")

      const parseDateRes = await request(app)
        .post("/api/leads/import/parse")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .attach("file", Buffer.from(dateCsv, "utf8"), "meta_dates.csv")
      assert.strictEqual(parseDateRes.status, 200)
      assert.strictEqual(parseDateRes.body.data.autoMapping.created_time, "customField:meta_created_time")
      assert.strictEqual(parseDateRes.body.data.autoMapping.preferred_visit_date, cfVisitDate.key)
      assert.strictEqual(parseDateRes.body.data.rows[0].created_time, "2026-12-21T10:00:28+05:30")

      const previewDateRes = await request(app)
        .post("/api/leads/import/preview")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          rows: parseDateRes.body.data.rows,
          mapping: parseDateRes.body.data.autoMapping,
          defaultSource: "Meta Ads",
        })
      assert.strictEqual(previewDateRes.status, 200, JSON.stringify(previewDateRes.body))
      assert.strictEqual(previewDateRes.body.data.summary.valid, 2)
      assert.strictEqual(previewDateRes.body.data.summary.invalid, 1)
      const pValid = previewDateRes.body.data.rows[0]
      assert.strictEqual(
        pValid.data.customFields.find((f) => f.key === "meta_created_time").value,
        "2026-12-21T10:00:28+05:30",
      )
      assert.strictEqual(
        pValid.data.customFields.find((f) => f.key === cfVisitDate.name).value,
        "2026-12-21T23:55:00-08:00",
      )
      const pInvalid = previewDateRes.body.data.rows[2]
      assert.strictEqual(pInvalid.status, "invalid")
      assert(pInvalid.reason.includes("Meta Created Time") && pInvalid.reason.includes("Preferred Visit Date"))

      const execDateRes = await request(app)
        .post("/api/leads/import/execute")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          rows: parseDateRes.body.data.rows,
          mapping: parseDateRes.body.data.autoMapping,
          defaultSource: "Meta Ads",
          importBatchId: `dates_${tag}`,
        })
      assert.strictEqual(execDateRes.status, 200)
      assert.strictEqual(execDateRes.body.data.summary.imported, 2)
      assert.strictEqual(execDateRes.body.data.summary.failed, 1)

      const lead1Id = execDateRes.body.data.results[0].leadId
      const lead2Id = execDateRes.body.data.results[1].leadId
      const detail1 = await request(app)
        .get(`/api/leads/${lead1Id}`)
        .set("Authorization", `Bearer ${tenantBToken}`)
      assert.strictEqual(detail1.status, 200)
      assert.strictEqual(detail1.body.data.metadata.metaCreatedTime, "2026-12-21T10:00:28+05:30")
      assert.strictEqual(
        detail1.body.data.customFields.find((f) => f.key === "meta_created_time").value,
        "2026-12-21T10:00:28+05:30",
      )
      assert.strictEqual(
        detail1.body.data.customFields.find((f) => f.key === cfVisitDate.name).value,
        "2026-12-21T23:55:00-08:00",
      )

      // Historical source date must remain separate from CRM Lead.createdAt
      const lead2 = await Lead.findById(lead2Id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(lead2.metadata.metaCreatedTime, "2024-01-15T08:00:00+05:30")
      assert(new Date(lead2.createdAt).getFullYear() >= 2026, "CRM createdAt must stay actual creation time, not 2024 CSV date")
      assert(lead2.metadata.importedAt, "Audit importedAt timestamp must be stored separately")

      // Duplicate re-import must NOT overwrite original createdAt or metaCreatedTime
      const originalCreatedAtIso = new Date(lead2.createdAt).toISOString()
      const dupDateRes = await request(app)
        .post("/api/leads/import/execute")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .send({
          rows: [
            {
              __rowNumber: 1,
              full_name: "Vikram Overwrite Attempt",
              phone_number: "p:+919822334466",
              created_time: "2025-05-05T05:05:05+05:30",
              preferred_visit_date: "2025-06-06",
            },
          ],
          mapping: parseDateRes.body.data.autoMapping,
          defaultSource: "Meta Ads",
          importBatchId: `dates_dup_${tag}`,
        })
      assert.strictEqual(dupDateRes.status, 200)
      assert.strictEqual(dupDateRes.body.data.summary.duplicate, 1)
      const lead2After = await Lead.findById(lead2Id).setOptions({ skipTenantFilter: true }).lean()
      assert.strictEqual(new Date(lead2After.createdAt).toISOString(), originalCreatedAtIso)
      assert.strictEqual(lead2After.metadata.metaCreatedTime, "2024-01-15T08:00:00+05:30")
    })
  } finally {
    const testTenants = [BOONDOORS_TENANT, TENANT_B]
    await Promise.all([
      Lead.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      CustomField.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      Role.deleteMany({ tenantId: { $in: testTenants } }).setOptions({ skipTenantFilter: true }),
      User.deleteMany({ email: { $regex: tag } }),
      Account.deleteMany({ accountId: { $in: testTenants } }),
    ]).catch((cleanErr) => console.warn("Cleanup notice:", cleanErr.message))
    invalidateAccountWorkspaceModeCache(BOONDOORS_TENANT)
    invalidateAccountWorkspaceModeCache(TENANT_B)
    invalidateTenantRoleCache(BOONDOORS_TENANT)
    invalidateTenantRoleCache(TENANT_B)
    await mongoose.disconnect().catch(() => {})
  }

  console.log(`\n=== META CUSTOM FIELDS IMPORT TEST SUMMARY: ${passed} passed, ${failed} failed ===`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error("Fatal error:", err)
  process.exit(1)
})
