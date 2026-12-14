const mongoose = require("mongoose")
const dotenv = require("dotenv")
const path = require("path")

dotenv.config({ path: path.join(__dirname, "../.env") })

const Call = require("../models/Call")
const Lead = require("../models/Lead")
const User = require("../models/User")
const Account = require("../models/Account")
const mobileController = require("../controllers/mobileController")
const mobileSyncService = require("../services/mobileSyncService")
const { runWithTenantContext } = require("../middleware/tenantContext")

async function invokeInTenant(tenantId, fn) {
  return runWithTenantContext({ tenantId, isSuperAdmin: false }, fn)
}

function createMockReqRes({ method = "POST", url = "/api/mobile/v1/calls", body = {}, user = null } = {}) {
  const req = {
    method,
    url,
    headers: {},
    body: { ...body },
    query: {},
    params: {},
    user,
    ip: "127.0.0.1",
    connection: { remoteAddress: "127.0.0.1" },
    get(headerName) {
      return this.headers[headerName.toLowerCase()] || this.headers[headerName]
    },
  }

  let statusCode = 200
  let responseData = null

  const res = {
    status(code) {
      statusCode = code
      return this
    },
    json(data) {
      responseData = data
      return this
    },
    send(data) {
      responseData = data
      return this
    },
    setHeader() {},
    getStatusCode: () => statusCode,
    getData: () => responseData,
  }

  return { req, res }
}

async function runTests() {
  console.log("================================================================================")
  console.log("=== VERIFY AUTOMATIC LEAD CREATION FROM ANSWERED INCOMING CALLS              ===")
  console.log("================================================================================")

  const uri = process.env.MONGODB_URI
  if (!uri) {
    console.error("MONGODB_URI not found in environment!")
    process.exit(1)
  }

  await mongoose.connect(uri)
  console.log("Connected to MongoDB Atlas\n")

  let passed = 0
  let failed = 0

  function assert(condition, message) {
    if (condition) {
      console.log(`  PASS: ${message}`)
      passed++
    } else {
      console.error(`  FAIL: ${message}`)
      failed++
    }
  }

  const testTenantA = "tenant_autolead_test_a_" + Date.now()
  const testTenantB = "tenant_autolead_test_b_" + Date.now()
  const agentUserA = {
    id: new mongoose.Types.ObjectId().toString(),
    _id: new mongoose.Types.ObjectId(),
    name: "Agent Priya",
    email: "priya@autolead.test",
    role: "agent",
    tenantId: testTenantA,
  }
  const agentUserB = {
    id: new mongoose.Types.ObjectId().toString(),
    _id: new mongoose.Types.ObjectId(),
    name: "Agent Vikram",
    email: "vikram@autolead.test",
    role: "agent",
    tenantId: testTenantB,
  }

  const phoneUnknown = "+919876500001"
  const phoneDnr = "+919876500002"
  const phoneAmbiguous = "+919876500003"

  try {
    // Initialize Tenant Accounts (Feature Default OFF)
    await Account.create({
      accountId: testTenantA,
      companyName: "Tenant A AutoLead Test Agency",
      displayName: "Tenant A AutoLead",
      adminUserId: agentUserA._id,
      adminName: "Admin A",
      adminEmail: "admin_a@test.com",
      status: "active",
      metadata: {
        autoLeadCaptureEnabled: false, // Default OFF
        autoLeadMinDurationSeconds: 10,
      },
    })

    await Account.create({
      accountId: testTenantB,
      companyName: "Tenant B AutoLead Test Agency",
      displayName: "Tenant B AutoLead",
      adminUserId: agentUserB._id,
      adminName: "Admin B",
      adminEmail: "admin_b@test.com",
      status: "active",
      metadata: {
        autoLeadCaptureEnabled: false, // Default OFF
        autoLeadMinDurationSeconds: 10,
      },
    })

    // -------------------------------------------------------------------------
    // TEST 0A: Server-controlled authorization: Default OFF rejects auto-creation
    // -------------------------------------------------------------------------
    console.log("\n[TEST 0A] Feature default OFF: Client requested auto-lead does NOT create a lead")
    const disabledClientCallId = `call_${testTenantA}_dev1_disabled_${Date.now()}`
    const { req: req0a, res: res0a } = createMockReqRes({
      body: {
        client_call_id: disabledClientCallId,
        lead_id: `lead_auto_disabled_${Date.now()}`,
        phone_number: "+919876500099",
        call_direction: "INCOMING",
        start_time_ms: Date.now() - 30000,
        duration_seconds: 25,
        call_outcome: "Connected",
        auto_create_lead: true,
      },
      user: agentUserA,
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req0a, res0a))
    const data0a = res0a.getData()
    assert(res0a.getStatusCode() === 201, `Status code is 201 (got ${res0a.getStatusCode()})`)
    assert(data0a.auto_lead_created === false, "auto_lead_created is false because feature is disabled on tenant")
    assert(data0a.lead_id === null, "lead_id is null; call saved as unlinked")

    const unlinkedLeadCheck = await Lead.findOne({ tenantId: testTenantA, phone: "+919876500099" }).setOptions({ skipTenantFilter: true })
    assert(unlinkedLeadCheck === null, "No Lead created in DB while tenant setting is disabled")

    // -------------------------------------------------------------------------
    // TEST 0B: Authenticated API enables auto-lead creation for Tenant A
    // -------------------------------------------------------------------------
    console.log("\n[TEST 0B] Authenticated API (setMobileAutoLeadPolicy) enables auto-lead creation for Tenant A")
    const { req: req0b, res: res0b } = createMockReqRes({
      body: {
        enabled: true,
        min_duration_seconds: 10,
      },
      user: agentUserA,
    })
    await mobileController.setMobileAutoLeadPolicy(req0b, res0b)
    const data0b = res0b.getData()
    assert(res0b.getStatusCode() === 200, `Status code is 200 (got ${res0b.getStatusCode()})`)
    assert(data0b.data.auto_lead_capture_enabled === true, "auto_lead_capture_enabled is now true on tenant")
    assert(data0b.data.auto_lead_min_duration_seconds === 10, "auto_lead_min_duration_seconds is 10")

    // Verify GET /policy returns updated settings
    const { req: reqPol, res: resPol } = createMockReqRes({ user: agentUserA })
    await mobileController.getMobilePolicy(reqPol, resPol)
    const polData = resPol.getData()
    assert(polData.data.auto_lead_capture_enabled === true, "getMobilePolicy returns auto_lead_capture_enabled = true")
    assert(polData.data.auto_lead_min_duration_seconds === 10, "getMobilePolicy returns auto_lead_min_duration_seconds = 10")

    // -------------------------------------------------------------------------
    // TEST 1: Auto-create lead from unknown answered incoming call
    // -------------------------------------------------------------------------
    console.log("\n[TEST 1] Incoming Call with auto_create_lead = true creates provisional Lead")
    const clientCallId1 = `call_${testTenantA}_dev1_9876500001_1001`
    const { req: req1, res: res1 } = createMockReqRes({
      body: {
        client_call_id: clientCallId1,
        lead_id: `lead_auto_9876500001_1001`,
        phone_number: phoneUnknown,
        call_direction: "INCOMING",
        start_time_ms: Date.now() - 30000,
        duration_seconds: 25,
        call_outcome: "Connected",
        notes: "Auto-captured from answered incoming call (25s)",
        auto_create_lead: true,
      },
      user: agentUserA,
    })

    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req1, res1))
    const data1 = res1.getData()
    const status1 = res1.getStatusCode()

    assert(status1 === 201, `Status code is 201 Created (got ${status1})`)
    assert(data1.success === true, "Response reports success = true")
    assert(data1?.auto_lead_created === true, "Response confirms auto_lead_created = true")
    assert(Boolean(data1?.lead_id), `Response returns canonical lead_id (${data1?.lead_id})`)

    let createdLead = null
    if (data1?.lead_id) {
      createdLead = await Lead.findById(data1.lead_id).setOptions({ skipTenantFilter: true })
    }
    assert(Boolean(createdLead), "Created Lead document exists in database")
    assert(Boolean(createdLead?.name?.includes("Unknown Caller")), `Lead name contains 'Unknown Caller' (${createdLead?.name})`)
    assert(createdLead?.source === "Incoming Call", `Lead source is 'Incoming Call' (${createdLead?.source})`)
    assert(createdLead?.metadata?.captureSource === "ANDROID_AUTO_CALL_CAPTURE", "Metadata has captureSource = ANDROID_AUTO_CALL_CAPTURE")
    assert(createdLead?.metadata?.autoCaptured === true, "Metadata has autoCaptured = true")

    const recordedCall1 = await Call.findOne({ clientCallId: clientCallId1 }).setOptions({ skipTenantFilter: true })
    assert(Boolean(recordedCall1), "Call document exists in database")
    assert(recordedCall1?.leadId?.toString() === data1?.lead_id, "Call is linked to the auto-created lead")
    assert(recordedCall1?.isUnlinked === false, "Call isUnlinked is false")

    // -------------------------------------------------------------------------
    // TEST 2: Second call from same number reuses existing lead (no duplicates)
    // -------------------------------------------------------------------------
    console.log("\n[TEST 2] Second incoming call from same number attaches to existing Lead without duplicate")
    const clientCallId2 = `call_${testTenantA}_dev1_9876500001_1002`
    const { req: req2, res: res2 } = createMockReqRes({
      body: {
        client_call_id: clientCallId2,
        lead_id: `lead_auto_9876500001_1002`,
        phone_number: phoneUnknown,
        call_direction: "INCOMING",
        start_time_ms: Date.now() - 5000,
        duration_seconds: 40,
        call_outcome: "Connected",
        auto_create_lead: true,
      },
      user: agentUserA,
    })

    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req2, res2))
    const data2 = res2.getData()
    const status2 = res2.getStatusCode()

    assert(status2 === 201, `Status code is 201 (got ${status2})`)
    assert(data2.auto_lead_created === false, "auto_lead_created is false (reused existing lead)")
    assert(data2.lead_id === data1.lead_id, `Call attached to original lead_id (${data2.lead_id} == ${data1.lead_id})`)

    const leadsForPhone = await Lead.find({ tenantId: testTenantA, phone: phoneUnknown }).setOptions({ skipTenantFilter: true })
    assert(leadsForPhone.length === 1, `Exactly 1 lead exists for this phone number in tenant (got ${leadsForPhone.length})`)

    // -------------------------------------------------------------------------
    // TEST 3: Lead name editing & preservation on subsequent calls
    // -------------------------------------------------------------------------
    console.log("\n[TEST 3] Agent renames Lead to 'Rahul Sharma' -> subsequent call attaches and preserves edited name")
    createdLead.name = "Rahul Sharma"
    createdLead.company = "Sharma Logistics"
    await createdLead.save()

    const clientCallId3 = `call_${testTenantA}_dev1_9876500001_1003`
    const { req: req3, res: res3 } = createMockReqRes({
      body: {
        client_call_id: clientCallId3,
        lead_id: `lead_auto_9876500001_1003`,
        phone_number: phoneUnknown,
        call_direction: "INCOMING",
        start_time_ms: Date.now(),
        duration_seconds: 15,
        call_outcome: "Connected",
        auto_create_lead: true,
      },
      user: agentUserA,
    })

    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req3, res3))
    const data3 = res3.getData()

    assert(data3.lead_id === data1.lead_id, "Call attached to Rahul Sharma lead")
    const refreshedLead = await Lead.findById(data1.lead_id).setOptions({ skipTenantFilter: true })
    assert(refreshedLead.name === "Rahul Sharma", `Lead name preserved as 'Rahul Sharma' (got '${refreshedLead.name}')`)
    assert(refreshedLead.company === "Sharma Logistics", "Company preserved as 'Sharma Logistics'")

    // -------------------------------------------------------------------------
    // TEST 4: DNR Policy Rejection
    // -------------------------------------------------------------------------
    console.log("\n[TEST 4] Incoming call from Do-Not-Record (DNR) number is rejected with 400")
    await invokeInTenant(testTenantA, () => Lead.create({
      tenantId: testTenantA,
      name: "DNR Contact",
      phone: phoneDnr,
      metadata: { isDoNotRecord: true },
    }))

    const clientCallId4 = `call_${testTenantA}_dev1_9876500002_1004`
    const { req: req4, res: res4 } = createMockReqRes({
      body: {
        client_call_id: clientCallId4,
        lead_id: `lead_auto_9876500002_1004`,
        phone_number: phoneDnr,
        call_direction: "INCOMING",
        start_time_ms: Date.now(),
        duration_seconds: 35,
        auto_create_lead: true,
      },
      user: agentUserA,
    })

    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req4, res4))
    const status4 = res4.getStatusCode()
    const data4 = res4.getData()

    assert(status4 === 400, `DNR call rejected with 400 (got ${status4})`)
    assert(data4.error.includes("Do-Not-Record"), `Error mentions Do-Not-Record (${data4.error})`)

    // -------------------------------------------------------------------------
    // TEST 5: Ambiguous multiple leads match leaves call unlinked (does not guess)
    // -------------------------------------------------------------------------
    console.log("\n[TEST 5] Multiple leads matching phone number flags call as ambiguous (does not guess)")
    await invokeInTenant(testTenantA, () => Lead.create({
      tenantId: testTenantA,
      name: "Contact Alpha",
      phone: phoneAmbiguous,
    }))
    await invokeInTenant(testTenantA, () => Lead.create({
      tenantId: testTenantA,
      name: "Contact Beta",
      phone: phoneAmbiguous,
    }))

    const clientCallId5 = `call_${testTenantA}_dev1_9876500003_1005`
    const { req: req5, res: res5 } = createMockReqRes({
      body: {
        client_call_id: clientCallId5,
        lead_id: `lead_auto_9876500003_1005`,
        phone_number: phoneAmbiguous,
        call_direction: "INCOMING",
        start_time_ms: Date.now(),
        duration_seconds: 22,
        auto_create_lead: true,
      },
      user: agentUserA,
    })

    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req5, res5))
    const data5 = res5.getData()
    const recordedCall5 = await Call.findOne({ clientCallId: clientCallId5 }).setOptions({ skipTenantFilter: true })

    assert(recordedCall5?.isUnlinked === true, "Ambiguous call is marked isUnlinked = true")
    assert(recordedCall5?.leadId == null, "Ambiguous call has null leadId")
    assert(data5?.lead_id == null, "Response returns null lead_id for ambiguous match")

    // -------------------------------------------------------------------------
    // TEST 6: Multi-tenant isolation
    // -------------------------------------------------------------------------
    console.log("\n[TEST 6] Multi-tenant isolation: call in Tenant B does not match or attach to Tenant A lead")
    // First enable feature for Tenant B
    const { req: req6Policy, res: res6Policy } = createMockReqRes({
      body: { enabled: true, min_duration_seconds: 10 },
      user: agentUserB,
    })
    await mobileController.setMobileAutoLeadPolicy(req6Policy, res6Policy)

    const clientCallId6 = `call_${testTenantB}_dev2_9876500001_1006`
    const { req: req6, res: res6 } = createMockReqRes({
      body: {
        client_call_id: clientCallId6,
        lead_id: `lead_auto_9876500001_1006`,
        phone_number: phoneUnknown, // Same phone number as Rahul Sharma in Tenant A
        call_direction: "INCOMING",
        start_time_ms: Date.now(),
        duration_seconds: 30,
        auto_create_lead: true,
      },
      user: agentUserB,
    })

    await invokeInTenant(agentUserB.tenantId, () => mobileController.reportMobileCall(req6, res6))
    const data6 = res6.getData()

    assert(data6?.auto_lead_created === true, "New lead created in Tenant B")
    assert(data6?.lead_id !== data1?.lead_id, `Tenant B lead (${data6?.lead_id}) is distinct from Tenant A lead (${data1?.lead_id})`)

    const leadTenantB = await Lead.findById(data6.lead_id).setOptions({ skipTenantFilter: true })
    assert(leadTenantB?.tenantId === testTenantB, `Lead belongs to Tenant B (${leadTenantB?.tenantId})`)
    assert(Boolean(leadTenantB?.name?.includes("Unknown Caller")), `Tenant B lead initialized with provisional name (${leadTenantB?.name})`)

    // -------------------------------------------------------------------------
    // TEST 7: Pre-flight recording upload ticket issued for auto-created lead call
    // -------------------------------------------------------------------------
    console.log("\n[TEST 7] Pre-flight recording ticket issued successfully for auto-created lead call")
    const ticketResult = await mobileSyncService.issueRecordingTicket({
      tenantId: testTenantA,
      agentId: agentUserA.id,
      callId: recordedCall1._id.toString(),
    })

    assert(ticketResult.eligible === true, "Recording ticket eligible = true")
    assert(Boolean(ticketResult.ticket), "Recording ticket token generated")
    assert(ticketResult.callId?.toString() === recordedCall1._id.toString(), "Ticket callId matches")

    // --------------------------------------------------------------------------
    // TEST 8: Server enforces outgoing_enabled policy when disabled on OUTGOING call
    // --------------------------------------------------------------------------
    console.log("\n[TEST 8] Outgoing call with outgoing_enabled = false is NOT auto-created as a lead")
    await mobileController.setMobileAutoLeadPolicy(
      createMockReqRes({ body: { outgoing_enabled: false }, user: agentUserA }).req,
      createMockReqRes().res
    )
    const outgoingClientCallId = `call_${testTenantA}_dev1_9876500008_${Date.now()}`
    const { req: req8, res: res8 } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: outgoingClientCallId,
        phone_number: "+919876500008",
        call_direction: "OUTGOING",
        start_time_ms: Date.now(),
        duration_seconds: 45,
        auto_create_lead: true, // Client attempts to auto-create while outgoing policy disabled
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req8, res8))
    const data8 = res8.getData()

    assert(res8.getStatusCode() === 201, `Status code is 201 (got ${res8.getStatusCode()})`)
    assert(data8.auto_lead_created === false, "auto_lead_created must be false when outgoing_enabled is false")
    assert(data8.lead_id === null, "lead_id must be null (not linked)")
    const unlinkedOutgoingLead = await Lead.findOne({
      tenantId: testTenantA,
      phone: "+919876500008",
    }).setOptions({ skipTenantFilter: true })
    assert(unlinkedOutgoingLead === null, "No lead document created when outgoing_enabled is false")

    // --------------------------------------------------------------------------
    // TEST 9: Server independently rejects auto_create_lead on unanswered call (0s)
    // --------------------------------------------------------------------------
    console.log("\n[TEST 9] Unanswered/zero-duration call with auto_create_lead = true does NOT create lead")
    const missedClientCallId = `call_${testTenantA}_dev1_9876500009_${Date.now()}`
    const { req: req9, res: res9 } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: missedClientCallId,
        phone_number: "+919876500009",
        call_direction: "INCOMING",
        start_time_ms: Date.now(),
        duration_seconds: 0, // Unanswered / missed
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req9, res9))
    const data9 = res9.getData()

    assert(res9.getStatusCode() === 201, `Status code is 201 (got ${res9.getStatusCode()})`)
    assert(data9.auto_lead_created === false, "auto_lead_created must be false for unanswered call")
    assert(data9.lead_id === null, "lead_id must be null for unanswered call")
    const unlinkedMissedLead = await Lead.findOne({
      tenantId: testTenantA,
      phone: "+919876500009",
    }).setOptions({ skipTenantFilter: true })
    assert(unlinkedMissedLead === null, "No lead document created for unanswered call")

    // --------------------------------------------------------------------------
    // TEST 10: Server enforces configured duration threshold (15s); client cannot lower it
    // --------------------------------------------------------------------------
    console.log("\n[TEST 10] Server enforces configured duration threshold (15s); sub-threshold call rejected")
    const { req: req10Cfg, res: res10Cfg } = createMockReqRes({
      body: {
        enabled: true,
        min_duration_seconds: 15,
      },
      user: agentUserA,
    })
    await mobileController.setMobileAutoLeadPolicy(req10Cfg, res10Cfg)

    // Call 10a: duration 12s (< 15s threshold) -> Must NOT create lead
    const clientCallId10a = `call_${testTenantA}_dev1_9876500010_short_${Date.now()}`
    const { req: req10a, res: res10a } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: clientCallId10a,
        phone_number: "+919876500010",
        call_direction: "INCOMING",
        start_time_ms: Date.now() - 20000,
        duration_seconds: 12, // Below 15s threshold
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req10a, res10a))
    const data10a = res10a.getData()
    assert(data10a.auto_lead_created === false, "Call below 15s threshold does NOT create lead")
    assert(data10a.lead_id === null, "lead_id is null for sub-threshold call")

    // Call 10b: duration 20s (>= 15s threshold) -> MUST create lead
    const clientCallId10b = `call_${testTenantA}_dev1_9876500010_long_${Date.now()}`
    const { req: req10b, res: res10b } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: clientCallId10b,
        phone_number: "+919876500010",
        call_direction: "INCOMING",
        start_time_ms: Date.now() - 25000,
        duration_seconds: 20, // Meets 15s threshold
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req10b, res10b))
    const data10b = res10b.getData()
    assert(data10b.auto_lead_created === true, "Call meeting 15s threshold DOES create lead")
    assert(Boolean(data10b.lead_id), "lead_id is assigned for qualifying call")

    // --------------------------------------------------------------------------
    // TEST 11: Answered-call validation: native CallLog metadata MISSED (3) or REJECTED (5) never creates lead
    // --------------------------------------------------------------------------
    console.log("\n[TEST 11] Answered-call validation: native CallLog metadata MISSED/REJECTED calls never create lead")
    // Call 11a: OEM reported duration 25s, but native CallLog type is REJECTED (5)
    const clientCallId11a = `call_${testTenantA}_dev1_9876500011_rej_${Date.now()}`
    const { req: req11a, res: res11a } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: clientCallId11a,
        phone_number: "+919876500011",
        call_direction: "INCOMING",
        call_type: 5, // CallLog.Calls.REJECTED_TYPE
        call_outcome: "Rejected",
        start_time_ms: Date.now() - 30000,
        duration_seconds: 25, // OEM dialer recorded ring duration
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req11a, res11a))
    const data11a = res11a.getData()
    assert(data11a.auto_lead_created === false, "Rejected call (call_type 5) with ring duration must NOT create lead")
    assert(data11a.lead_id === null, "Rejected call lead_id must be null")

    // Call 11b: OEM reported duration 30s, but call_direction is MISSED
    const clientCallId11b = `call_${testTenantA}_dev1_9876500012_mis_${Date.now()}`
    const { req: req11b, res: res11b } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: clientCallId11b,
        phone_number: "+919876500012",
        call_direction: "MISSED",
        call_type: 3, // CallLog.Calls.MISSED_TYPE
        call_outcome: "Missed",
        start_time_ms: Date.now() - 35000,
        duration_seconds: 30, // OEM dialer recorded ring duration
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req11b, res11b))
    const data11b = res11b.getData()
    assert(data11b.auto_lead_created === false, "Missed call (call_type 3) with ring duration must NOT create lead")
    assert(data11b.lead_id === null, "Missed call lead_id must be null")

    // --------------------------------------------------------------------------
    // TEST 12: Answered Outgoing Auto-Lead Capture + 0s/Short Guard + Policy Toggle
    // --------------------------------------------------------------------------
    console.log("\n[TEST 12] Answered Outgoing Auto-Lead Capture & Guards")
    // Ensure min_duration_seconds is back to 10 and outgoing_enabled is true
    const { req: reqPol12, res: resPol12 } = createMockReqRes({
      body: { enabled: true, outgoing_enabled: true, min_duration_seconds: 10 },
      user: agentUserA,
    })
    await mobileController.setMobileAutoLeadPolicy(reqPol12, resPol12)
    assert(resPol12.getData().data.auto_lead_capture_outgoing_enabled === true, "outgoing_enabled persisted as true")

    // 12a: 0s unanswered outgoing dial MUST NOT create a lead
    const { req: req12a, res: res12a } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: `call_${testTenantA}_out_zero_${Date.now()}`,
        phone_number: "+919876500021",
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 15000,
        duration_seconds: 0,
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req12a, res12a))
    assert(res12a.getData().auto_lead_created === false, "0s outgoing dial must NOT auto-create lead")
    assert(res12a.getData().lead_id === null, "0s outgoing dial lead_id is null")

    // 12b: Answered outgoing call >= 10s creates lead with source "Outbound Call"
    const outPhone = "+919876500022"
    const { req: req12b, res: res12b } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: `call_${testTenantA}_out_ans_${Date.now()}`,
        lead_id: `lead_auto_9876500022_${Date.now()}`,
        phone_number: outPhone,
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 40000,
        duration_seconds: 25,
        call_outcome: "Connected",
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req12b, res12b))
    const data12b = res12b.getData()
    assert(res12b.getStatusCode() === 201, "Answered outgoing call returns 201")
    assert(data12b.auto_lead_created === true, "Answered outgoing call >= 10s auto-creates lead")
    const outLead = await Lead.findById(data12b.lead_id).setOptions({ skipTenantFilter: true })
    assert(outLead?.source === "Outbound Call", `Auto-created outgoing lead source is 'Outbound Call' (got '${outLead?.source}')`)
    assert(outLead?.metadata?.callDirection === "OUTGOING", "Auto-created outgoing lead metadata records callDirection=OUTGOING")

    // 12c: Repeat outgoing call to same number reuses existing lead without duplicate
    const { req: req12c, res: res12c } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: `call_${testTenantA}_out_repeat_${Date.now()}`,
        phone_number: outPhone,
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 20000,
        duration_seconds: 15,
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req12c, res12c))
    assert(res12c.getData().auto_lead_created === false, "Repeat outgoing call attaches to existing lead without duplicate")
    assert(res12c.getData().lead_id === data12b.lead_id, "Repeat outgoing call attaches to same lead_id")

    // 12d: Disabling outgoing_enabled blocks outgoing auto-creation while keeping mobileSyncService parity check
    const { req: reqPol12d, res: resPol12d } = createMockReqRes({
      body: { outgoing_enabled: false },
      user: agentUserA,
    })
    await mobileController.setMobileAutoLeadPolicy(reqPol12d, resPol12d)
    const { req: req12d, res: res12d } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: `call_${testTenantA}_out_off_${Date.now()}`,
        phone_number: "+919876500023",
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 30000,
        duration_seconds: 22,
        auto_create_lead: true,
      },
    })
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(req12d, res12d))
    assert(res12d.getData().auto_lead_created === false, "Outgoing auto-create blocked when outgoing_enabled=false")

    // Re-enable outgoing_enabled and verify mobileSyncService.reportMobileCall parity
    await mobileController.setMobileAutoLeadPolicy(
      createMockReqRes({ body: { outgoing_enabled: true }, user: agentUserA }).req,
      createMockReqRes().res
    )
    const syncOutRes = await invokeInTenant(agentUserA.tenantId, () =>
      mobileSyncService.reportMobileCall({
        tenantId: testTenantA,
        agentId: agentUserA._id,
        callData: {
          clientCallId: `call_sync_out_${Date.now()}`,
          phoneNumber: "+919876500024",
          direction: "outbound",
          callType: 2,
          duration: 30,
          autoCreateLead: true,
        },
      })
    )
    assert(syncOutRes.autoLeadCreated === true, "mobileSyncService auto-creates answered outbound lead")
    const syncOutLead = await Lead.findById(syncOutRes.lead?.id).setOptions({ skipTenantFilter: true })
    assert(syncOutLead?.source === "Outbound Call", `mobileSyncService lead source is 'Outbound Call' (got '${syncOutLead?.source}')`)

    // --------------------------------------------------------------------------
    // TEST 13: WhatsApp Outgoing VoIP Auto-Lead + Mobile Workspace Fallback
    // --------------------------------------------------------------------------
    console.log("\n[TEST 13] WhatsApp VoIP Outgoing Auto-Lead & Mobile Workspace Fallback")
    const Workspace = require("../models/Workspace")
    const WorkspaceMembership = require("../models/WorkspaceMembership")
    const { tenantContextMiddleware, invalidateAccountWorkspaceModeCache } = require("../middleware/tenantContext")

    const activeWs = await Workspace.create({
      tenantId: testTenantA,
      name: "Default Active Workspace",
      slug: `ws_active_${Date.now()}`,
      isDefault: true,
      status: "active",
      createdBy: agentUserA._id,
    })
    const archivedWs = await Workspace.create({
      tenantId: testTenantA,
      name: "Archived Workspace",
      slug: `ws_arch_${Date.now()}`,
      isDefault: false,
      status: "archived",
      createdBy: agentUserA._id,
    })
    await WorkspaceMembership.create({
      tenantId: testTenantA,
      workspaceId: activeWs._id,
      userId: agentUserA.id,
      role: "agent",
      status: "active",
    })
    await Account.updateOne({ accountId: testTenantA }, { $set: { workspaceModeEnabled: true } })
    invalidateAccountWorkspaceModeCache(testTenantA)

    // 13a: getMobilePolicy returns active_workspace_id
    const { req: reqPol13, res: resPol13 } = createMockReqRes({ user: agentUserA })
    await mobileController.getMobilePolicy(reqPol13, resPol13)
    assert(
      resPol13.getData().data.active_workspace_id === activeWs._id.toString(),
      `getMobilePolicy returns active_workspace_id (${resPol13.getData().data.active_workspace_id})`
    )

    // 13b: Mobile API with archived x-workspace-id falls back safely to active default workspace
    let mobileNextCalled = false
    const { req: reqMobWs, res: resMobWs } = createMockReqRes({
      method: "POST",
      url: "/api/mobile/v1/calls",
      user: agentUserA,
    })
    reqMobWs.originalUrl = "/api/mobile/v1/calls"
    reqMobWs.headers["x-workspace-id"] = archivedWs._id.toString()
    reqMobWs.headers["x-client-platform"] = "android"
    await tenantContextMiddleware(reqMobWs, resMobWs, () => {
      mobileNextCalled = true
    })
    assert(mobileNextCalled === true, "Mobile request with archived X-Workspace-Id falls back cleanly")
    assert(
      reqMobWs.tenantContext?.workspaceId?.toString() === activeWs._id.toString(),
      "Mobile request resolves to tenant active default workspace"
    )

    // 13c: Web CRM request with archived x-workspace-id still returns strict 404 WORKSPACE_NOT_FOUND
    let webNextCalled = false
    const { req: reqWebWs, res: resWebWs } = createMockReqRes({
      method: "GET",
      url: "/api/leads",
      user: agentUserA,
    })
    reqWebWs.originalUrl = "/api/leads"
    reqWebWs.headers["x-workspace-id"] = archivedWs._id.toString()
    await tenantContextMiddleware(reqWebWs, resWebWs, () => {
      webNextCalled = true
    })
    assert(webNextCalled === false, "Web CRM request with archived X-Workspace-Id is rejected")
    assert(resWebWs.getStatusCode() === 404, `Web CRM archived workspace returns 404 (got ${resWebWs.getStatusCode()})`)

    // 13d: WhatsApp Outgoing VoIP with auto_create_lead = true & valid phone creates Outbound Call lead + links Call
    const waCallId = `wa_voip_${testTenantA}_dev1_${Date.now()}`
    const { req: reqWa, res: resWa } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: waCallId,
        lead_id: `lead_auto_9876500025_${Date.now()}`,
        phone_number: "+919876500025",
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 35000,
        duration_seconds: 26,
        source: "whatsapp_voip",
        contact_name: "WhatsApp Test Buyer",
        source_app: "com.whatsapp",
        auto_create_lead: true,
      },
    })
    reqWa.tenantContext = reqMobWs.tenantContext
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(reqWa, resWa))
    const dataWa = resWa.getData()
    assert(resWa.getStatusCode() === 201, `WhatsApp outgoing auto-lead returns 201 (got ${resWa.getStatusCode()})`)
    assert(dataWa.auto_lead_created === true, "WhatsApp outgoing call auto-creates lead")
    const waLead = await Lead.findById(dataWa.lead_id).setOptions({ skipTenantFilter: true })
    const waCall = await Call.findOne({ clientCallId: waCallId }).setOptions({ skipTenantFilter: true })
    assert(waLead?.source === "Outbound Call", `WhatsApp outgoing auto-lead source is 'Outbound Call' (got '${waLead?.source}')`)
    assert(waCall?.source === "whatsapp_voip", `WhatsApp Call.source preserved as 'whatsapp_voip' (got '${waCall?.source}')`)
    assert(waCall?.leadId?.toString() === dataWa.lead_id, "WhatsApp Call linked to created lead")

    // =========================================================================
    // TEST 14: WhatsApp VoIP duplicate/overlapping race deduplication + auto-lead upgrade
    // =========================================================================
    console.log("\n--- TEST 14: WhatsApp VoIP Overlapping Deduplication & Unlinked Auto-Lead Upgrade ---")
    const dupBaseStart = Date.now() - 40000
    const dupWaId1 = `wa_voip_${testTenantA}_dev1_${dupBaseStart}`
    const dupWaId2 = `wa_voip_${testTenantA}_dev1_${dupBaseStart + 3500}`
    const dupPhone = "+919509009873"

    // 14a: First capture arrives without auto_create_lead (unlinked, holding recording metadata)
    const { req: reqDup1, res: resDup1 } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: dupWaId1,
        lead_id: "",
        phone_number: dupPhone,
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: dupBaseStart,
        duration_seconds: 29,
        source: "whatsapp_voip",
        contact_name: "+91 95090 09873",
        source_app: "com.whatsapp.w4b",
        notes: "WhatsApp Business Call • +91 95090 09873",
        auto_create_lead: false,
      },
    })
    reqDup1.tenantContext = reqMobWs.tenantContext
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(reqDup1, resDup1))
    const dataDup1 = resDup1.getData()
    assert(resDup1.getStatusCode() === 201, `First unlinked WhatsApp call returns 201 (got ${resDup1.getStatusCode()})`)
    assert(dataDup1.lead_id === null, "First unlinked WhatsApp call starts with lead_id = null")

    // 14b: Second overlapping capture arrives with DIFFERENT clientCallId and auto_create_lead = true
    const { req: reqDup2, res: resDup2 } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: dupWaId2,
        lead_id: `lead_auto_9509009873_${dupBaseStart + 3500}`,
        phone_number: dupPhone,
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: dupBaseStart + 3500,
        duration_seconds: 29,
        source: "whatsapp_voip",
        contact_name: "+91 95090 09873",
        source_app: "com.whatsapp.w4b",
        notes: "WhatsApp Business Call • +91 95090 09873 • Auto-captured from answered outgoing call (29s) [Outbound Call]",
        auto_create_lead: true,
      },
    })
    reqDup2.tenantContext = reqMobWs.tenantContext
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(reqDup2, resDup2))
    const dataDup2 = resDup2.getData()
    assert(resDup2.getStatusCode() === 200, `Overlapping WhatsApp call merges with 200 (got ${resDup2.getStatusCode()})`)
    assert(dataDup2.call_id === dataDup1.call_id, "Overlapping WhatsApp call reuses canonical call_id")
    assert(dataDup2.auto_lead_created === true, "Overlapping WhatsApp call reports auto_lead_created = true")
    assert(Boolean(dataDup2.lead_id), "Overlapping WhatsApp call creates and returns lead_id")

    const dupCalls = await Call.find({ tenantId: testTenantA, phoneNormalized: dupPhone }).setOptions({ skipTenantFilter: true })
    assert(dupCalls.length === 1, `Strictly 1 Call doc exists for ${dupPhone} (got ${dupCalls.length})`)
    assert(dupCalls[0].clientCallId === dupWaId1, "Canonical clientCallId preserved for recording attachment")
    assert(dupCalls[0].leadId?.toString() === dataDup2.lead_id, "Canonical Call doc linked to Outbound Call lead")
    assert(dupCalls[0].isUnlinked === false, "Canonical Call doc marked linked (isUnlinked = false)")
    const dupLead = await Lead.findById(dataDup2.lead_id).setOptions({ skipTenantFilter: true })
    assert(dupLead?.source === "Outbound Call", `Merged WhatsApp auto-lead source is 'Outbound Call' (got '${dupLead?.source}')`)

    // 14c: Duplicate SAME clientCallId arriving with auto_create_lead = true on an unlinked call also upgrades & returns auto_lead_created = true
    const dupSameId = `wa_voip_${testTenantA}_dev1_${Date.now() + 500}`
    const dupPhone2 = "+919509009874"
    const { req: reqSame1, res: resSame1 } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: dupSameId,
        lead_id: "",
        phone_number: dupPhone2,
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 25000,
        duration_seconds: 22,
        source: "whatsapp_voip",
        contact_name: "+91 95090 09874",
        source_app: "com.whatsapp.w4b",
        auto_create_lead: false,
      },
    })
    reqSame1.tenantContext = reqMobWs.tenantContext
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(reqSame1, resSame1))
    assert(resSame1.getStatusCode() === 201, "14c initial unlinked call returns 201")

    const { req: reqSame2, res: resSame2 } = createMockReqRes({
      user: agentUserA,
      body: {
        client_call_id: dupSameId,
        lead_id: `lead_auto_9509009874_${Date.now()}`,
        phone_number: dupPhone2,
        call_direction: "OUTGOING",
        call_type: 2,
        start_time_ms: Date.now() - 25000,
        duration_seconds: 22,
        source: "whatsapp_voip",
        contact_name: "+91 95090 09874",
        source_app: "com.whatsapp.w4b",
        auto_create_lead: true,
      },
    })
    reqSame2.tenantContext = reqMobWs.tenantContext
    await invokeInTenant(agentUserA.tenantId, () => mobileController.reportMobileCall(reqSame2, resSame2))
    const dataSame2 = resSame2.getData()
    assert(resSame2.getStatusCode() === 200, "14c same-clientCallId upgrade returns 200")
    assert(dataSame2.auto_lead_created === true, "14c same-clientCallId upgrade returns auto_lead_created = true")
    assert(Boolean(dataSame2.lead_id), "14c same-clientCallId upgrade links lead_id")
    const sameLead = await Lead.findById(dataSame2.lead_id).setOptions({ skipTenantFilter: true })
    assert(sameLead?.source === "Outbound Call", `14c lead source is 'Outbound Call' (got '${sameLead?.source}')`)

  } finally {
    // Clean up test data
    console.log("\nCleaning up test collections...")
    const Workspace = require("../models/Workspace")
    const WorkspaceMembership = require("../models/WorkspaceMembership")
    await Lead.deleteMany({ tenantId: { $in: [testTenantA, testTenantB] } }).setOptions({ skipTenantFilter: true })
    await Call.deleteMany({ tenantId: { $in: [testTenantA, testTenantB] } }).setOptions({ skipTenantFilter: true })
    await WorkspaceMembership.deleteMany({ tenantId: { $in: [testTenantA, testTenantB] } }).setOptions({ skipTenantFilter: true })
    await Workspace.deleteMany({ tenantId: { $in: [testTenantA, testTenantB] } }).setOptions({ skipTenantFilter: true })
    await Account.deleteMany({ accountId: { $in: [testTenantA, testTenantB] } })
    await mongoose.disconnect()
    console.log("Disconnected from MongoDB.\n")
  }

  console.log("================================================================================")
  console.log(`=== SUMMARY: ${passed} PASSED, ${failed} FAILED`)
  console.log("================================================================================")

  if (failed > 0) {
    process.exit(1)
  }
}

runTests().catch((err) => {
  console.error("Test execution fatal error:", err)
  process.exit(1)
})
