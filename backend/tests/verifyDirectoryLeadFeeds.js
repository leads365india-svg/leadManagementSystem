process.env.NODE_ENV = "test"
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") })

const http = require("http")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")
const app = require("../start")
const { getJwtSecret } = require("../middleware/authMiddleware")
const Account = require("../models/Account")
const User = require("../models/User")
const Team = require("../models/Team")
const Workspace = require("../models/Workspace")
const AssignmentRule = require("../models/AssignmentRule")
const Lead = require("../models/Lead")
const Activity = require("../models/Activity").Activity || require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const { Integration, ALLOWED_INTEGRATION_TYPES } = require("../models/Integration")
const { IntegrationEvent, ALLOWED_EVENT_STATUSES } = require("../models/IntegrationEvent")
const { LeadSource, DEFAULT_CANONICAL_SOURCES } = require("../models/LeadSource")
const { LeadConcurrencyLock } = require("../models/LeadConcurrencyLock")
const directoryService = require("../services/directoryLeadFeedService")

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

async function httpJson(baseUrl, method, path, { body = null, token = null, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== null && method !== "GET" ? { body: JSON.stringify(body) } : {}),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

async function httpForm(baseUrl, path, { formObj = {}, headers = {} } = {}) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(formObj)) {
    if (v !== undefined && v !== null) params.set(k, String(v))
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: params.toString(),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

async function httpGetQuery(baseUrl, path, { queryObj = {}, headers = {} } = {}) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(queryObj)) {
    if (v !== undefined && v !== null) params.set(k, String(v))
  }
  const sep = path.includes("?") ? "&" : "?"
  const res = await fetch(`${baseUrl}${path}${sep}${params.toString()}`, {
    method: "GET",
    headers,
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

async function run() {
  console.log("===============================================================================")
  console.log("  PORTAL LEAD FEEDS VERIFICATION (Justdial, 99acres, Housing.com, Yellow Pages)")
  console.log("===============================================================================\n")

  // 1. Static schema & real-world normalizer assertions
  for (const prov of ["justdial", "99acres", "housing", "yellowpages"]) {
    assert(ALLOWED_INTEGRATION_TYPES.includes(prov), `Integration model supports '${prov}'`)
  }
  assert(!ALLOWED_INTEGRATION_TYPES.includes("1000com"), "Integration model no longer contains deprecated '1000com'")

  for (const st of ["success", "duplicate", "failed", "test"]) {
    assert(ALLOWED_EVENT_STATUSES.includes(st), `IntegrationEvent supports status '${st}'`)
  }
  assert(
    ["Justdial", "99acres", "Housing.com", "Yellow Pages"].every((name) =>
      DEFAULT_CANONICAL_SOURCES.some((s) => s.name === name)
    ),
    "LeadSource DEFAULT_CANONICAL_SOURCES contains Justdial, 99acres, Housing.com, Yellow Pages"
  )

  const normJd = directoryService.normalizeDirectoryPayload("justdial", {
    leadid: "JD-NORM-1",
    leadtype: "Paid",
    prefix: "Mr.",
    sender_name: "Ramesh Gupta",
    mobile: "9811100022",
    email: "ramesh@jdtest.in",
    category: "Water Purifiers",
    keyword: "Commercial RO Plant",
    city: "Delhi",
    area: "Okhla",
    brancharea: "South Delhi",
    pincode: "110020",
    company: "Gupta Aqua",
    parentid: "JD_P_900",
    dncmobile: "1",
    dncphone: "0",
    date: "2026-12-09",
    time: "10:15:00",
  })
  assert(
    normJd.name === "Ramesh Gupta" &&
      normJd.city === "Delhi" &&
      normJd.company === "Gupta Aqua" &&
      normJd.externalRefId === "JD-NORM-1" &&
      normJd.parentid === "JD_P_900" &&
      normJd.metadata.dncFlagged === true &&
      normJd.metadata.dncStatus === "DNC Flagged" &&
      normJd.message.includes("DNC Flagged"),
    "Justdial normalizer extracts leadid, parentid, brancharea, pincode, keyword, and DNC Flagged status"
  )

  const norm99 = directoryService.normalizeDirectoryPayload("99acres", {
    query_id: "99Q-777",
    buyer_name: "Sneha Kapoor",
    phone: "+91 98200 11223",
    email: "sneha@99test.in",
    property_id: "P-99-555",
    project_name: "Skyline Greens",
    city: "Noida",
    locality: "Sector 150",
    budget: "2.1 Cr",
    bhk: "4 BHK",
    property_type: "Penthouse",
    response_type: "Callback Request",
    verified_phone: "1",
    verified_email: "1",
  })
  assert(
    norm99.name === "Sneha Kapoor" &&
      norm99.city === "Noida" &&
      norm99.externalRefId === "99Q-777" &&
      norm99.metadata.responseType === "Callback Request" &&
      norm99.metadata.verifiedPhone === true &&
      norm99.message.includes("Project/Property Name: Skyline Greens") &&
      norm99.message.includes("Budget: 2.1 Cr"),
    "99acres normalizer extracts query_id, response_type, verified flags, and formats structured notes"
  )

  const normHousing = directoryService.normalizeDirectoryPayload("housing", {
    lead_id: "HSG-INQ-42",
    lead_name: "Karan Mehta",
    mobile: "9899912345",
    email: "karan@housingtest.in",
    listing_title: "Godrej Reserve",
    listing_id: "HSG-L-88",
    city: "Pune",
    micro_market: "Kharadi",
    configuration: "3 BHK Optima",
    property_type: "Apartment",
    min_price: "1.30 Cr",
    max_price: "1.55 Cr",
    source_medium: "Housing Edge",
  })
  assert(
    normHousing.name === "Karan Mehta" &&
      normHousing.city === "Pune" &&
      normHousing.externalRefId === "HSG-INQ-42" &&
      normHousing.metadata.listingId === "HSG-L-88" &&
      normHousing.metadata.budget === "1.30 Cr - 1.55 Cr" &&
      normHousing.message.includes("Project/Listing Name: Godrej Reserve") &&
      normHousing.message.includes("Micro-Market/Locality: Kharadi"),
    "Housing.com normalizer extracts lead_name, listing_title, listing_id, micro_market, min/max price budget"
  )

  const normYp = directoryService.normalizeDirectoryPayload("yellowpages", {
    enquiry_id: "YP-LEAD-88",
    sender_name: "Deepak Joshi",
    phone: "9765412345",
    email: "deepak@yptest.in",
    business_name: "Joshi Cold Logistics",
    category: "Logistics",
    service: "Cold Chain Transport",
    city: "Pune",
    locality: "Hinjewadi",
    pincode: "411057",
    requirement: "Need refrigerated trucks",
  })
  assert(
    normYp.name === "Deepak Joshi" &&
      normYp.company === "Joshi Cold Logistics" &&
      normYp.city === "Pune" &&
      normYp.externalRefId === "YP-LEAD-88" &&
      normYp.metadata.pincode === "411057" &&
      normYp.message.includes("Need refrigerated trucks"),
    "Yellow Pages normalizer extracts enquiry_id, sender_name, locality, pincode, requirement"
  )

  // 2. Connect DB & spin up ephemeral HTTP server
  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/leads365_test"
  await mongoose.connect(mongoUri)

  const server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  const stamp = Date.now()
  const tenantA = `VERIFY-DIR-A-${stamp}`
  const tenantB = `VERIFY-DIR-B-${stamp}`

  try {
    const adminAId = new mongoose.Types.ObjectId()
    const adminBId = new mongoose.Types.ObjectId()

    const [adminA, agentA, adminB] = await User.create([
      {
        _id: adminAId,
        tenantId: tenantA,
        name: "Dir Admin A",
        email: `admin.a.${stamp}@verify.test`,
        password: "Password123!",
        role: "account_admin",
        status: "active",
      },
      {
        tenantId: tenantA,
        name: "Dir Agent A",
        email: `agent.a.${stamp}@verify.test`,
        password: "Password123!",
        role: "agent",
        status: "active",
      },
      {
        _id: adminBId,
        tenantId: tenantB,
        name: "Dir Admin B",
        email: `admin.b.${stamp}@verify.test`,
        password: "Password123!",
        role: "account_admin",
        status: "active",
      },
    ])

    await Account.create([
      {
        accountId: tenantA,
        companyName: "Dir Test Corp A",
        displayName: "Dir Test Corp A",
        adminUserId: adminA._id,
        adminName: adminA.name,
        adminEmail: adminA.email,
        status: "active",
        planSlug: "custom",
        subscriptionStatus: "active",
      },
      {
        accountId: tenantB,
        companyName: "Dir Test Corp B",
        displayName: "Dir Test Corp B",
        adminUserId: adminB._id,
        adminName: adminB.name,
        adminEmail: adminB.email,
        status: "active",
        planSlug: "custom",
        subscriptionStatus: "active",
      },
    ])

    const workspaceA = await Workspace.create({
      tenantId: tenantA,
      name: "Directory Workspace A",
      slug: `dir-ws-a-${stamp}`,
      status: "active",
      isDefault: true,
    })

    const teamA = await Team.create({
      tenantId: tenantA,
      name: "Directory Sales Team",
      members: [agentA._id],
      isActive: true,
    })

    const ruleA = await AssignmentRule.create({
      tenantId: tenantA,
      name: "Auto Assign 99acres",
      priority: 1,
      isActive: true,
      conditions: { sources: ["99acres"] },
      routingType: "direct",
      targetUserId: agentA._id,
    })

    const tokenA = makeJwt(adminA)
    const tokenB = makeJwt(adminB)

    // 3. Configure all 4 providers for Tenant A with portal-specific credentials
    const secretsA = {}

    // Justdial: includes parentId validation + encrypted apiKey
    const jdParentId = `JD_PARENT_${stamp}`
    const saveJd = await httpJson(baseUrl, "PUT", "/api/integrations/justdial/config", {
      token: tokenA,
      body: {
        enabled: true,
        apiKey: "jd_portal_secret_key_999",
        parentId: jdParentId,
        leadSource: "Justdial",
        defaultStatus: "New",
        assignedStaffId: agentA._id.toString(),
        defaultTeamId: teamA._id.toString(),
        workspaceId: workspaceA._id.toString(),
        autoDeduplication: true,
        duplicateHandling: "reject",
      },
    })
    assert(saveJd.status === 200 && saveJd.data.success, "PUT /api/integrations/justdial/config saves successfully")
    assert(Boolean(saveJd.data.rawWebhookSecret), "Justdial config returns initial rawWebhookSecret once")
    secretsA.justdial = saveJd.data.rawWebhookSecret
    assert(
      saveJd.data.webhookUrl.includes(`/api/integrations/webhooks/justdial/${tenantA}/${secretsA.justdial}`),
      "Justdial returns URL-embedded tokenized webhookUrl requiring no custom headers"
    )

    // Verify AES-256-GCM encryption & providerApiKey never exposed on GET /status
    const jdDoc = await Integration.findOne({ tenantId: tenantA, type: "justdial" }).setOptions({ skipTenantFilter: true })
    assert(
      jdDoc && jdDoc.credentials && typeof jdDoc.credentials.encryptedData === "string",
      "Justdial credentials encrypted via AES-256-GCM"
    )
    const jdCredsDecrypted = jdDoc.getDecryptedCredentials()
    assert(
      jdCredsDecrypted.providerApiKey === "jd_portal_secret_key_999" &&
        jdCredsDecrypted.parentId === jdParentId &&
        jdCredsDecrypted.webhookSecret === secretsA.justdial,
      "Justdial decrypted credentials match stored apiKey, parentId, and webhookSecret"
    )

    const statusJd = await httpJson(baseUrl, "GET", "/api/integrations/justdial/status", { token: tokenA })
    assert(
      statusJd.status === 200 &&
        statusJd.data.configured === true &&
        statusJd.data.enabled === true &&
        statusJd.data.config.parentId === jdParentId &&
        statusJd.data.config.hasProviderApiKey === true &&
        statusJd.data.webhookUrl.includes(`/api/integrations/webhooks/justdial/${tenantA}/${secretsA.justdial}`) &&
        !JSON.stringify(statusJd.data).includes("jd_portal_secret_key_999"),
      "GET /api/integrations/justdial/status exposes tokenized webhookUrl & parentId while hiding providerApiKey"
    )

    // 99acres: unassigned -> tests AssignmentRule auto-assignment + username
    const save99 = await httpJson(baseUrl, "POST", "/api/integrations/99acres/connect", {
      token: tokenA,
      body: {
        enabled: true,
        apiKey: "acres99_key_888",
        username: "brokers@skyline99.in",
        leadSource: "99acres",
        defaultStatus: "Engaged",
        assignedStaffId: "unassigned",
        workspaceId: workspaceA._id.toString(),
        autoDeduplication: true,
        duplicateHandling: "reject",
      },
    })
    assert(
      save99.status === 200 &&
        save99.data.success &&
        save99.data.config.username === "brokers@skyline99.in",
      "POST /api/integrations/99acres/connect saves username & credentials"
    )
    secretsA["99acres"] = save99.data.rawWebhookSecret

    // Housing.com: profileId + apiKey
    const saveHousing = await httpJson(baseUrl, "PUT", "/api/integrations/housing/config", {
      token: tokenA,
      body: {
        enabled: true,
        apiKey: "housing_crm_key_777",
        profileId: "HSG-DEV-550",
        leadSource: "Housing.com",
        defaultStatus: "New",
        assignedStaffId: agentA._id.toString(),
        autoDeduplication: true,
        duplicateHandling: "reject",
      },
    })
    assert(
      saveHousing.status === 200 &&
        saveHousing.data.success &&
        saveHousing.data.config.profileId === "HSG-DEV-550" &&
        saveHousing.data.webhookUrl.includes(`/api/integrations/webhooks/housing/${tenantA}/${saveHousing.data.rawWebhookSecret}`),
      "PUT /api/integrations/housing/config saves profileId & returns tokenized Housing.com webhookUrl"
    )
    secretsA.housing = saveHousing.data.rawWebhookSecret

    // Yellow Pages: listingId + apiKey
    const saveYp = await httpJson(baseUrl, "PUT", "/api/integrations/yellowpages/config", {
      token: tokenA,
      body: {
        enabled: true,
        apiKey: "yp_api_key_666",
        listingId: "YP-LIST-77",
        leadSource: "Yellow Pages",
        defaultStatus: "New",
        assignedStaffId: agentA._id.toString(),
        autoDeduplication: true,
        duplicateHandling: "reject",
      },
    })
    assert(
      saveYp.status === 200 &&
        saveYp.data.success &&
        saveYp.data.config.listingId === "YP-LIST-77",
      "PUT /api/integrations/yellowpages/config saves listingId & credentials"
    )
    secretsA.yellowpages = saveYp.data.rawWebhookSecret

    // Configure Tenant B Justdial for cross-tenant isolation
    const saveJdB = await httpJson(baseUrl, "PUT", "/api/integrations/justdial/config", {
      token: tokenB,
      body: { enabled: true, leadSource: "Justdial" },
    })
    assert(saveJdB.status === 200 && saveJdB.data.success, "Tenant B Justdial configured")

    // 4. Security: Missing & invalid tokens + Justdial parentid mismatch -> 401
    for (const prov of ["justdial", "99acres", "housing", "yellowpages"]) {
      const missingRes = await httpJson(baseUrl, "POST", `/api/integrations/webhooks/${prov}/${tenantA}`, {
        body: { name: "Unauthorized Probe", mobile: "+919900000001" },
      })
      assert(missingRes.status === 401, `${prov}: missing token returns 401`)

      const wrongTokenPathRes = await httpGetQuery(
        baseUrl,
        `/api/integrations/webhooks/${prov}/${tenantA}/bad_token_xyz`,
        { queryObj: { name: "Bad Token Probe", mobile: "+919900000002" } }
      )
      assert(wrongTokenPathRes.status === 401, `${prov}: invalid URL webhookToken returns 401`)
    }

    const crossTenantRes = await httpJson(
      baseUrl,
      "POST",
      `/api/integrations/webhooks/justdial/${tenantB}/${secretsA.justdial}`,
      { body: { sender_name: "Cross Tenant Probe", mobile: "+919900000003" } }
    )
    assert(crossTenantRes.status === 401, "Cross-tenant tokenized webhook rejected with 401")

    // Justdial mismatched parentid must return 401 & log 'failed' event
    const badParentRes = await httpGetQuery(
      baseUrl,
      `/api/integrations/webhooks/justdial/${tenantA}/${secretsA.justdial}`,
      {
        queryObj: {
          leadid: `JD-BAD-PARENT-${stamp}`,
          name: "Wrong Parent Sender",
          mobile: "9810099999",
          parentid: "WRONG_PARENT_999",
        },
      }
    )
    assert(
      badParentRes.status === 401 && badParentRes.data.status === "UNAUTHORIZED",
      "Justdial webhook with mismatched parentid returns 401"
    )
    const jdParentFailEvt = await IntegrationEvent.findOne({
      tenantId: tenantA,
      integrationType: "justdial",
      status: "failed",
      "result.action": "rejected_parentid_mismatch",
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(Boolean(jdParentFailEvt), "Justdial parentid mismatch logged 'failed' entry in Event Ledger")

    // 5. Real-world tokenized webhook ingestion (GET query, POST form-urlencoded, POST JSON) + HTTP 200 duplicates
    // 5a. Justdial via HTTP GET query parameters (no custom headers!)
    const jdPath = `/api/integrations/webhooks/justdial/${tenantA}/${secretsA.justdial}`
    const jdQuery1 = {
      leadid: `JD-EXT-${stamp}`,
      leadtype: "Paid",
      prefix: "Mr.",
      name: "Arjun Kapoor",
      mobile: "9810011001",
      email: `arjun.jd.${stamp}@example.com`,
      category: "Solar Panels",
      keyword: "Rooftop Solar 10kW",
      city: "Jaipur",
      area: "Malviya Nagar",
      brancharea: "Jaipur South",
      pincode: "302017",
      company: "Kapoor Textiles",
      parentid: jdParentId,
      dncmobile: "1",
      dncphone: "0",
      date: "2026-12-09",
      time: "11:00:00",
    }
    const jdRes1 = await httpGetQuery(baseUrl, jdPath, { queryObj: jdQuery1 })
    assert(
      jdRes1.status === 200 &&
        jdRes1.data.success === true &&
        jdRes1.data.status === "RECEIVED" &&
        jdRes1.data.duplicate === false &&
        Boolean(jdRes1.data.leadId),
      "Justdial GET query tokenized webhook creates lead and returns HTTP 200 RECEIVED"
    )
    const jdLead = await Lead.findById(jdRes1.data.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      jdLead &&
        jdLead.source === "Justdial" &&
        jdLead.workspaceId?.toString() === workspaceA._id.toString() &&
        jdLead.assignedStaffId === agentA._id.toString() &&
        jdLead.message.includes("DNC Flagged") &&
        jdLead.metadata?.dncFlagged === true,
      "Justdial lead preserves source, workspace, assignee, DNC Flagged metadata & notes"
    )

    // Exact leadid duplicate & contact-window duplicate both return HTTP 200 duplicate:true
    const jdDupRef = await httpGetQuery(baseUrl, jdPath, { queryObj: jdQuery1 })
    assert(
      jdDupRef.status === 200 && jdDupRef.data.status === "RECEIVED" && jdDupRef.data.duplicate === true,
      "Justdial exact leadid repeat returns HTTP 200 RECEIVED (duplicate: true)"
    )
    const jdDupPhone = await httpGetQuery(baseUrl, jdPath, {
      queryObj: {
        leadid: `JD-EXT-DIFF-${stamp}`,
        name: "Arjun Kapoor",
        mobile: "+91 98100 11001",
        parentid: jdParentId,
      },
    })
    assert(
      jdDupPhone.status === 200 && jdDupPhone.data.status === "RECEIVED" && jdDupPhone.data.duplicate === true,
      "Justdial phone-window duplicate suppressed with HTTP 200 RECEIVED (duplicate: true)"
    )

    // 5b. 99acres via POST application/x-www-form-urlencoded tokenized webhook (tests form parser + AssignmentRule)
    const path99 = `/api/integrations/webhooks/99acres/${tenantA}/${secretsA["99acres"]}`
    const form99 = {
      query_id: `99A-EXT-${stamp}`,
      buyer_name: "Meera Nair",
      mobile: "9820022002",
      email: `meera.99.${stamp}@example.com`,
      property_id: "PROP-101",
      project_name: "Emerald Heights",
      city: "Kochi",
      locality: "Kakkanad",
      budget: "95 Lakhs",
      bhk: "3 BHK",
      property_type: "Apartment",
      response_type: "Direct Enquiry",
      verified_phone: "1",
      verified_email: "1",
    }
    const res99 = await httpForm(baseUrl, path99, { formObj: form99 })
    assert(
      res99.status === 200 &&
        res99.data.success === true &&
        res99.data.status === "RECEIVED" &&
        Boolean(res99.data.leadId),
      "99acres POST form-urlencoded tokenized webhook creates lead (HTTP 200 RECEIVED)"
    )
    const lead99 = await Lead.findById(res99.data.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      lead99 &&
        lead99.source === "99acres" &&
        lead99.status === "Engaged" &&
        lead99.assignedStaffId === agentA._id.toString() &&
        lead99.workspaceId?.toString() === workspaceA._id.toString() &&
        lead99.message.includes("Project/Property Name: Emerald Heights") &&
        lead99.message.includes("Response Type: Direct Enquiry"),
      "99acres lead attributed properly, auto-assigned via AssignmentRule, with structured real-estate notes"
    )
    const res99Dup = await httpJson(baseUrl, "POST", path99, {
      body: { query_id: `99A-DUP-${stamp}`, name: "Meera Nair", phone: "+919820022002" },
    })
    assert(
      res99Dup.status === 200 && res99Dup.data.duplicate === true,
      "99acres duplicate phone returns HTTP 200 RECEIVED (duplicate: true)"
    )

    // 5c. Housing.com via POST JSON tokenized webhook
    const pathHousing = `/api/integrations/webhooks/housing/${tenantA}/${secretsA.housing}`
    const payloadHousing = {
      lead_id: `HSG-EXT-${stamp}`,
      lead_name: "Suresh Iyer",
      mobile: "9830033003",
      email: `suresh.housing.${stamp}@example.com`,
      listing_title: "Sobha Neopolis",
      listing_id: "HSG-PRJ-901",
      city: "Bengaluru",
      micro_market: "Panathur Road",
      bhk: "3 BHK",
      configuration: "3 BHK + Study",
      property_type: "Apartment",
      min_price: "1.80 Cr",
      max_price: "2.10 Cr",
      source_medium: "Housing Prime",
    }
    const resHousing = await httpJson(baseUrl, "POST", pathHousing, { body: payloadHousing })
    assert(
      resHousing.status === 200 &&
        resHousing.data.success === true &&
        resHousing.data.status === "RECEIVED" &&
        Boolean(resHousing.data.leadId),
      "Housing.com POST JSON tokenized webhook creates lead (HTTP 200 RECEIVED)"
    )
    const leadHousing = await Lead.findById(resHousing.data.leadId).setOptions({ skipTenantFilter: true }).lean()
    assert(
      leadHousing &&
        leadHousing.source === "Housing.com" &&
        leadHousing.assignedStaffId === agentA._id.toString() &&
        leadHousing.message.includes("Project/Listing Name: Sobha Neopolis") &&
        leadHousing.message.includes("Budget: 1.80 Cr - 2.10 Cr") &&
        leadHousing.message.includes("Micro-Market/Locality: Panathur Road"),
      "Housing.com lead preserves source 'Housing.com' and formatted real-estate listing notes"
    )
    const resHousingDup = await httpJson(baseUrl, "POST", pathHousing, {
      body: { lead_id: `HSG-EXT-DUP-${stamp}`, lead_name: "Suresh Iyer", phone: "09830033003" },
    })
    assert(
      resHousingDup.status === 200 && resHousingDup.data.duplicate === true,
      "Housing.com duplicate phone suppressed with HTTP 200 RECEIVED (duplicate: true)"
    )

    // 5d. Yellow Pages via POST JSON tokenized webhook
    const pathYp = `/api/integrations/webhooks/yellowpages/${tenantA}/${secretsA.yellowpages}`
    const resYp = await httpJson(baseUrl, "POST", pathYp, {
      body: {
        lead_id: `YP-EXT-${stamp}`,
        sender_name: "Kavita Deshmukh",
        mobile: "9840044004",
        email: `kavita.yp.${stamp}@example.com`,
        business_name: "Deshmukh Hospitality",
        category: "Catering Services",
        service: "Corporate Event Catering",
        city: "Pune",
        locality: "Kothrud",
        pincode: "411038",
        requirement: "Need catering for 300 guests",
      },
    })
    assert(
      resYp.status === 200 && resYp.data.success === true && Boolean(resYp.data.leadId),
      "Yellow Pages POST JSON tokenized webhook creates lead (HTTP 200 RECEIVED)"
    )
    const resYpDup = await httpJson(baseUrl, "POST", pathYp, {
      body: { lead_id: `YP-DUP-${stamp}`, sender_name: "Kavita Deshmukh", mobile: "+91-98400-44004" },
    })
    assert(
      resYpDup.status === 200 && resYpDup.data.duplicate === true,
      "Yellow Pages duplicate phone suppressed with HTTP 200 RECEIVED (duplicate: true)"
    )

    // 5e. Test simulation endpoint for all 4 providers
    for (const prov of ["justdial", "99acres", "housing", "yellowpages"]) {
      const testSimRes = await httpJson(baseUrl, "POST", `/api/integrations/${prov}/test`, {
        token: tokenA,
        body: { createRealLead: false },
      })
      assert(
        testSimRes.status === 200 && testSimRes.data.success && testSimRes.data.isTest === true,
        `${prov}: POST /test simulation succeeds and logs test event`
      )
    }

    // Verify Justdial keyword wasn't redacted by IntegrationEvent sanitization
    const jdSuccessEvt = await IntegrationEvent.findOne({
      tenantId: tenantA,
      integrationType: "justdial",
      status: "success",
    })
      .setOptions({ skipTenantFilter: true })
      .lean()
    assert(
      jdSuccessEvt && jdSuccessEvt.rawPayload?.keyword === "Rooftop Solar 10kW",
      "Justdial IntegrationEvent preserves 'keyword' field in rawPayload"
    )

    // 6. Verify Event Ledger filtering for Justdial, 99acres, Housing.com, Yellow Pages + Tenant B isolation
    for (const src of ["Justdial", "99acres", "Housing.com", "Yellow Pages"]) {
      const evtRes = await httpJson(
        baseUrl,
        "GET",
        `/api/integrations/events?source=${encodeURIComponent(src)}&limit=20`,
        { token: tokenA }
      )
      assert(
        evtRes.status === 200 &&
          evtRes.data.success &&
          evtRes.data.data.some((e) => e.status === "success") &&
          evtRes.data.data.some((e) => e.status === "duplicate") &&
          evtRes.data.data.some((e) => e.status === "test"),
        `Event Ledger filter '${src}' includes success, duplicate, and test entries`
      )

      const evtResB = await httpJson(
        baseUrl,
        "GET",
        `/api/integrations/events?source=${encodeURIComponent(src)}&limit=20`,
        { token: tokenB }
      )
      assert(
        evtResB.status === 200 && evtResB.data.data.length === 0,
        `Tenant B sees 0 '${src}' events (strict tenant isolation)`
      )
    }

    // 7. Rotate token & verify old tokenized URL immediately fails + disabled rejects with 403
    const rotateRes = await httpJson(baseUrl, "POST", "/api/integrations/justdial/rotate-key", {
      token: tokenA,
    })
    assert(
      rotateRes.status === 200 &&
        rotateRes.data.success &&
        rotateRes.data.rawWebhookSecret &&
        rotateRes.data.rawWebhookSecret !== secretsA.justdial &&
        rotateRes.data.webhookUrl.includes(rotateRes.data.rawWebhookSecret),
      "POST /api/integrations/justdial/rotate-key issues new token & updated tokenized webhookUrl"
    )

    const oldTokenRes = await httpGetQuery(baseUrl, jdPath, {
      queryObj: { name: "Stale Token Probe", mobile: "9850055005", parentid: jdParentId },
    })
    assert(oldTokenRes.status === 401, "Old Justdial tokenized URL immediately rejected with 401 after rotation")

    // Disable Justdial & verify valid rotated token returns 403 and logs rejected_disabled
    await httpJson(baseUrl, "PUT", "/api/integrations/justdial/config", {
      token: tokenA,
      body: { enabled: false },
    })
    const disabledRes = await httpGetQuery(
      baseUrl,
      `/api/integrations/webhooks/justdial/${tenantA}/${rotateRes.data.rawWebhookSecret}`,
      { queryObj: { name: "Disabled Lead", mobile: "9860066006", parentid: jdParentId } }
    )
    assert(disabledRes.status === 403, "Disabled Justdial integration rejects tokenized webhook with HTTP 403")

    const leadCountA = await Lead.countDocuments({ tenantId: tenantA }).setOptions({ skipTenantFilter: true })
    assert(leadCountA === 4, `Exactly 4 real CRM leads created for Tenant A (observed: ${leadCountA})`)

    void ruleA
  } finally {
    const tenants = [tenantA, tenantB]
    await Promise.all([
      Lead.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Activity.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Integration.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      LeadSource.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      AssignmentRule.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Workspace.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Team.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      LeadConcurrencyLock.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      AuditLog.deleteMany({ tenantId: { $in: tenants } }).setOptions({
        skipTenantFilter: true,
        allowTenantPurge: true,
      }),
      User.deleteMany({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Account.deleteMany({ accountId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
    ])

    const [remLeads, remIntg, remEvts, remUsers, remAccounts] = await Promise.all([
      Lead.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Integration.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      IntegrationEvent.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      User.countDocuments({ tenantId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
      Account.countDocuments({ accountId: { $in: tenants } }).setOptions({ skipTenantFilter: true }),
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
