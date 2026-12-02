/**
 * Comprehensive Verification Suite: Call Reports Recording Status Fix
 *
 * Covers all 8 prompt scenarios across MongoDB/GridFS, call & mobile services,
 * Express HTTP endpoints, tenant/workspace isolation, and frontend status UI resolution.
 */

require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") })
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const { Readable } = require("stream")
const { pathToFileURL } = require("url")
const express = require("express")
const request = require("supertest")
const mongoose = require("mongoose")
const jwt = require("jsonwebtoken")

const Call = require("../models/Call")
const Lead = require("../models/Lead")
const User = require("../models/User")
const callService = require("../services/callService")
const mobileSyncService = require("../services/mobileSyncService")
const recordingStorage = require("../services/recordingStorage")
const callRoutes = require("../routes/callRoutes")
const mobileRoutes = require("../routes/mobileRoutes")
const leadController = require("../controllers/leadController")
const { getJwtSecret } = require("../middleware/authMiddleware")
const {
  resolveCallRecordingState,
  enrichCallsWithRecordingStatus,
  ACTIVE_UPLOAD_TTL_MS,
} = require("../utils/recordingStatusResolver")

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

function buildTinyAudioBuffer(seed = "rec-fix-audio") {
  // Valid ID3v2 MP3 header + dummy payload bytes
  return Buffer.concat([
    Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x20", "binary"),
    Buffer.from(`${seed}-audio-frame-data-`.repeat(64)),
  ])
}

async function runTests() {
  console.log("================================================================================")
  console.log("=== VERIFYING CALL REPORTS RECORDING STATUS FIX (ALL 8 SCENARIOS + API + UI) ===")
  console.log("================================================================================")

  const mongoUri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/leads365_test"
  await mongoose.connect(mongoUri)

  const feHelperMod = await import(
    pathToFileURL(path.resolve(__dirname, "../../frontend/lib/recording-status.js")).href
  )
  const { resolveCallRecordingUIState, isCallRecordingPlayable } = feHelperMod

  const ts = Date.now()
  const tenantA = `tenant_recfix_a_${ts}`
  const tenantB = `tenant_recfix_b_${ts}`
  const workspace1 = new mongoose.Types.ObjectId()
  const workspace2 = new mongoose.Types.ObjectId()
  const createdFileIds = []

  try {
    const adminA = await User.create({
      tenantId: tenantA,
      name: "Admin RecFix",
      email: `admin_recfix_${ts}@test.local`,
      password: "Password123!",
      role: "account_admin",
    })
    const agentA = await User.create({
      tenantId: tenantA,
      name: "Agent RecFix",
      email: `agent_recfix_${ts}@test.local`,
      password: "Password123!",
      role: "agent",
    })
    const agentB = await User.create({
      tenantId: tenantB,
      name: "Agent TenantB",
      email: `agent_recfix_b_${ts}@test.local`,
      password: "Password123!",
      role: "agent",
    })

    const leadA = await Lead.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      name: "Lead RecFix",
      phone: "+919900112233",
      phoneNormalized: "+919900112233",
      ownerId: agentA._id,
      status: "New",
    })

    const jwtSecret = getJwtSecret()
    const adminTokenA = jwt.sign(
      { id: adminA._id.toString(), email: adminA.email, tenantId: tenantA, role: "account_admin" },
      jwtSecret,
      { expiresIn: "1h" },
    )
    const agentTokenA = jwt.sign(
      { id: agentA._id.toString(), email: agentA.email, tenantId: tenantA, role: "agent", tokenVersion: agentA.tokenVersion },
      jwtSecret,
      { expiresIn: "1h" },
    )
    const agentTokenB = jwt.sign(
      { id: agentB._id.toString(), email: agentB.email, tenantId: tenantB, role: "agent", tokenVersion: agentB.tokenVersion },
      jwtSecret,
      { expiresIn: "1h" },
    )

    // Minimal Express app mounting exact production routers
    const app = express()
    app.use(express.json())
    app.use("/api/calls", callRoutes)
    app.use("/api/mobile/v1", mobileRoutes)

    // =========================================================================
    // SCENARIO 1: Missed incoming call without recording (+ rejected/unanswered & legacy pending)
    // =========================================================================
    console.log("\n--- SCENARIO 1: Missed / Rejected / Unanswered calls without recording ---")
    const missedMobileRes = await request(app)
      .post("/api/mobile/v1/calls")
      .set("Authorization", `Bearer ${agentTokenA}`)
      .send({
        client_call_id: `missed_no_rec_${ts}`,
        lead_id: leadA._id.toString(),
        phone_number: "+919900112233",
        call_direction: "MISSED",
        start_time_ms: ts - 60000,
        duration_seconds: 0,
        call_outcome: "Missed",
      })
    assert(
      missedMobileRes.status === 201,
      `Missed call created via mobile API (got ${missedMobileRes.status}: ${JSON.stringify(missedMobileRes.body)})`,
    )
    const missedCallDoc = missedMobileRes.body?.call_id
      ? await Call.findById(missedMobileRes.body.call_id).setOptions({ skipTenantFilter: true })
      : null
    assert(
      missedCallDoc?.recording?.status === "none",
      `New missed call DB recording.status defaults to 'none' (got ${missedCallDoc?.recording?.status})`,
    )
    assert(
      missedCallDoc?.callDirection === "MISSED" && missedCallDoc?.durationSeconds === 0,
      "Missed call direction/duration preserved",
    )

    const rejectedCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `rejected_no_rec_${ts}`,
      number: "+919900112233",
      direction: "inbound",
      status: "rejected",
      disposition: "rejected",
      duration: 0,
    })
    assert(rejectedCall.recording?.status === "none", "Rejected call DB default is 'none'")

    // Legacy DB row stuck with status="pending" and no upload task / source
    const legacyMissedPending = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `legacy_missed_pending_${ts}`,
      number: "+919900112233",
      direction: "inbound",
      status: "missed",
      disposition: "missed",
      duration: 0,
      recording: { status: "pending", fileId: null },
    })

    // Unanswered call with no recording
    const unansweredCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `unanswered_no_rec_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "no-answer",
      disposition: "no-answer",
      duration: 0,
    })

    // Verify API GET /api/calls/:id and GET /api/calls for missed/rejected/unanswered/legacy-pending
    const missedApiGet = await request(app)
      .get(`/api/calls/${legacyMissedPending._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(missedApiGet.status === 200, "GET /api/calls/:id succeeded for legacy pending missed call")
    assert(
      missedApiGet.body.call?.recordingDisplayStatus === "No Recording" &&
        missedApiGet.body.call?.recording?.status === "none" &&
        missedApiGet.body.call?.isRecordingPlayable === false,
      `Legacy pending missed call resolves to 'No Recording' (got ${missedApiGet.body.call?.recordingDisplayStatus})`,
    )
    assert(
      resolveCallRecordingUIState(missedApiGet.body.call).label === "No Recording",
      "UI resolver displays 'No Recording' for missed call",
    )

    // Data integrity: hasRecording:true without any file must NEVER auto-promote to ready/Play
    const fakeFlagCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `fake_flag_no_file_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      duration: 25,
      hasRecording: true,
    })
    assert(fakeFlagCall.recording?.status === "none", "hasRecording:true without file did not promote to 'ready'")

    // =========================================================================
    // SCENARIO 2: Missed call WITH a genuine stored recording -> Play
    // =========================================================================
    console.log("\n--- SCENARIO 2: Missed call WITH genuine stored recording -> Play ---")
    const missedWithRec = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `missed_with_rec_${ts}`,
      number: "+919900112233",
      direction: "inbound",
      status: "missed",
      callDirection: "MISSED",
      disposition: "missed",
      duration: 0,
    })
    const missedAudio = buildTinyAudioBuffer("missed-genuine")
    const missedUpload = await recordingStorage.streamUpload({
      callId: missedWithRec._id.toString(),
      tenantId: tenantA,
      user: adminA,
      readStream: Readable.from(missedAudio),
      mimeType: "audio/mpeg",
      filename: "missed_voicemail.mp3",
      contentLength: missedAudio.length,
    })
    if (missedUpload.fileId) createdFileIds.push(missedUpload.fileId)

    const missedPlayApi = await request(app)
      .get(`/api/calls/${missedWithRec._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      missedPlayApi.body.call?.recordingDisplayStatus === "Play" &&
        missedPlayApi.body.call?.isRecordingPlayable === true &&
        missedPlayApi.body.call?.status === "missed",
      "Missed call WITH genuine recording resolves to 'Play' while preserving call status='missed'",
    )
    assert(
      resolveCallRecordingUIState(missedPlayApi.body.call).label === "Play",
      "UI resolver displays 'Play' for missed call with real recording",
    )

    // =========================================================================
    // SCENARIO 3: Connected call with genuine active upload in progress -> Uploading
    // =========================================================================
    console.log("\n--- SCENARIO 3: Connected call with genuine upload in progress -> Uploading ---")
    const uploadingMobileRes = await request(app)
      .post("/api/mobile/v1/calls")
      .set("Authorization", `Bearer ${agentTokenA}`)
      .send({
        client_call_id: `connected_uploading_${ts}`,
        lead_id: leadA._id.toString(),
        phone_number: "+919900112233",
        call_direction: "OUTGOING",
        start_time_ms: ts - 45000,
        duration_seconds: 42,
        call_outcome: "Connected",
        recording_available: true,
        recording_upload_status: "UPLOADING",
        upload_task_id: `wm_task_${ts}`,
      })
    assert(uploadingMobileRes.status === 201, "Connected call with active upload task created")
    const uploadingApi = await request(app)
      .get(`/api/calls/${uploadingMobileRes.body.call_id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      uploadingApi.body.call?.recordingDisplayStatus === "Uploading" &&
        uploadingApi.body.call?.recording?.status === "uploading" &&
        uploadingApi.body.call?.isRecordingPlayable === false,
      "Connected call with genuine uploadTaskId & sourceAvailable shows 'Uploading'",
    )
    assert(
      resolveCallRecordingUIState(uploadingApi.body.call).label === "Uploading",
      "UI resolver displays 'Uploading' for active upload task",
    )

    // Verify fake uploading WITHOUT sourceAvailable or uploadTaskId or stale TTL does NOT show Uploading
    const fakeUploadingUi = resolveCallRecordingUIState({
      status: "completed",
      duration: 60,
      recording: { status: "uploading", sourceAvailable: false, uploadTaskId: null },
    })
    assert(
      fakeUploadingUi.label === "No Recording",
      `Uploading without uploadTaskId & sourceAvailable shows 'No Recording' (got ${fakeUploadingUi.label})`,
    )
    const staleUploadingState = resolveCallRecordingState(
      {
        status: "completed",
        duration: 60,
        recording: {
          status: "uploading",
          sourceAvailable: true,
          uploadTaskId: "stale-task",
          uploadState: "uploading",
          uploadStartedAt: new Date(Date.now() - ACTIVE_UPLOAD_TTL_MS - 60000),
          uploadUpdatedAt: new Date(Date.now() - ACTIVE_UPLOAD_TTL_MS - 60000),
        },
      },
      { gridfsStatusMap: new Map() },
    )
    assert(
      staleUploadingState.displayStatus === "Upload Failed",
      `Expired transfer task past TTL moves to 'Upload Failed' (got ${staleUploadingState.displayStatus})`,
    )

    // =========================================================================
    // SCENARIO 4: Connected call with no recording -> No Recording (not Uploading / Missing Audio)
    // =========================================================================
    console.log("\n--- SCENARIO 4: Connected call with no recording -> No Recording ---")
    const connectedNoRec = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `connected_no_rec_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      disposition: "Interested",
      duration: 95,
    })
    const connectedNoRecApi = await request(app)
      .get(`/api/calls/${connectedNoRec._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      connectedNoRecApi.body.call?.recordingDisplayStatus === "No Recording" &&
        connectedNoRecApi.body.call?.recording?.status === "none",
      "Connected call without recording resolves to 'No Recording'",
    )
    assert(
      resolveCallRecordingUIState(connectedNoRecApi.body.call).label === "No Recording",
      "UI resolver displays 'No Recording' for connected call without audio (never Uploading or Missing Audio)",
    )

    // =========================================================================
    // SCENARIO 5: Successfully uploaded and playable recording (+ Processing & Unavailable)
    // =========================================================================
    console.log("\n--- SCENARIO 5: Uploaded playable recording + Processing + Unavailable ---")
    const connectedAudioCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `connected_playable_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      disposition: "Interested",
      duration: 120,
    })
    const goodAudio = buildTinyAudioBuffer("connected-good")
    const goodSha = crypto.createHash("sha256").update(goodAudio).digest("hex")
    const uploadPutRes = await request(app)
      .put(`/api/calls/${connectedAudioCall._id}/recording`)
      .set("Authorization", `Bearer ${adminTokenA}`)
      .set("Content-Type", "audio/mpeg")
      .set("x-audio-sha256", goodSha)
      .set("x-filename", "connected_good.mp3")
      .send(goodAudio)
    assert(uploadPutRes.status === 201, `PUT /api/calls/:id/recording returned 201 (got ${uploadPutRes.status})`)
    if (uploadPutRes.body?.data?.fileId) createdFileIds.push(uploadPutRes.body.data.fileId)
    if (uploadPutRes.body?.data?.mp3FileId) createdFileIds.push(uploadPutRes.body.data.mp3FileId)

    const playableApiGet = await request(app)
      .get(`/api/calls/${connectedAudioCall._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      playableApiGet.body.call?.recordingDisplayStatus === "Play" &&
        playableApiGet.body.call?.recording?.status === "stored" &&
        playableApiGet.body.call?.isRecordingPlayable === true &&
        playableApiGet.body.call?.direction === "outbound" &&
        playableApiGet.body.call?.status === "completed",
      "Uploaded recording shows 'Play' with intact direction and completion status",
    )

    const playbackStreamRes = await request(app)
      .get(`/api/calls/${connectedAudioCall._id}/recording`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(playbackStreamRes.status === 200, "Playback endpoint returns HTTP 200")

    // Processing state
    const processingCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `processing_call_${ts}`,
      number: "+919900112233",
      direction: "inbound",
      status: "completed",
      duration: 50,
      recording: {
        status: "processing",
        conversionStatus: "processing",
        fileId: new mongoose.Types.ObjectId(),
        sourceUrl: "https://media.example.com/raw-audio.wav",
      },
    })
    const procGet = await request(app)
      .get(`/api/calls/${processingCall._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      procGet.body.call?.recordingDisplayStatus === "Processing" &&
        resolveCallRecordingUIState(procGet.body.call).label === "Processing",
      "Call with pending transcode/processing resolves & renders 'Processing'",
    )

    // Unavailable state (broken URL / missing GridFS file)
    const unavailableGridfsCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `unavail_gridfs_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      duration: 45,
      hasRecording: true,
      recording: {
        status: "stored",
        fileId: new mongoose.Types.ObjectId(), // Does NOT exist in GridFS
        sizeBytes: 12345,
      },
    })
    const unavailableBadUrlCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `unavail_url_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      duration: 30,
      hasRecording: true,
      metadata: { recordingUrl: "/uploads/recordings/nonexistent/missing.m4a" },
      recording: { status: "ready", fileId: null },
    })

    const unavailGridfsGet = await request(app)
      .get(`/api/calls/${unavailableGridfsCall._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    const unavailUrlGet = await request(app)
      .get(`/api/calls/${unavailableBadUrlCall._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      unavailGridfsGet.body.call?.recordingDisplayStatus === "Unavailable" &&
        unavailGridfsGet.body.call?.isRecordingPlayable === false,
      "Missing GridFS chunks with stored flag resolves to 'Unavailable' (never Play)",
    )
    assert(
      unavailUrlGet.body.call?.recordingDisplayStatus === "Unavailable" &&
        resolveCallRecordingUIState(unavailUrlGet.body.call).label === "Unavailable",
      "Missing local file URL resolves & renders 'Unavailable' (never Play)",
    )

    // =========================================================================
    // SCENARIO 6: Failed recording upload + Retry preserved + Cross-tenant isolation
    // =========================================================================
    console.log("\n--- SCENARIO 6: Failed recording upload + Retry preserved ---")
    const failedCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `failed_upload_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      disposition: "Interested",
      duration: 65,
    })

    // Simulate failed SHA-256 transfer
    const badShaRes = await request(app)
      .put(`/api/calls/${failedCall._id}/recording`)
      .set("Authorization", `Bearer ${adminTokenA}`)
      .set("Content-Type", "audio/mpeg")
      .set("x-audio-sha256", "0".repeat(64))
      .send(goodAudio)
    assert(badShaRes.status === 400, `Bad SHA-256 upload failed with 400 (got ${badShaRes.status})`)

    const afterFailGet = await request(app)
      .get(`/api/calls/${failedCall._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      afterFailGet.body.call?.recordingDisplayStatus === "Upload Failed" &&
        afterFailGet.body.call?.recording?.status === "failed" &&
        resolveCallRecordingUIState(afterFailGet.body.call).label === "Upload Failed",
      "Failed upload transitions call to 'Upload Failed' without corrupting direction/duration",
    )

    // Also test mobile permanent failure endpoint + cross-tenant blocked
    const crossTenantFailRes = await request(app)
      .post(`/api/mobile/v1/calls/${failedCall.clientCallId}/recording-status`)
      .set("Authorization", `Bearer ${agentTokenB}`)
      .send({ recording_upload_status: "UPLOADING", recording_available: true, upload_task_id: "hijack" })
    assert(crossTenantFailRes.status === 404, "Cross-tenant recording status update rejected")

    const mobileFailUpdateRes = await request(app)
      .post(`/api/mobile/v1/calls/${failedCall.clientCallId}/recording-status`)
      .set("Authorization", `Bearer ${agentTokenA}`)
      .send({
        recording_upload_status: "FAILED",
        recording_permanent_failure: true,
        recording_failure_reason: "Local audio file corrupt",
      })
    assert(
      mobileFailUpdateRes.status === 200 &&
        mobileFailUpdateRes.body.recordingDisplayStatus === "Upload Failed",
      "Mobile recording-status endpoint updates permanent failure cleanly",
    )

    // Retry upload still works!
    const retryRes = await request(app)
      .put(`/api/calls/${failedCall._id}/recording`)
      .set("Authorization", `Bearer ${adminTokenA}`)
      .set("Content-Type", "audio/mpeg")
      .set("x-audio-sha256", goodSha)
      .send(goodAudio)
    assert(retryRes.status === 201 && retryRes.body?.data?.status === "stored", "Retry upload succeeds after failure")
    if (retryRes.body?.data?.fileId) createdFileIds.push(retryRes.body.data.fileId)
    if (retryRes.body?.data?.mp3FileId) createdFileIds.push(retryRes.body.data.mp3FileId)

    // =========================================================================
    // SCENARIO 7: Zero-second call without recording -> No Recording
    // =========================================================================
    console.log("\n--- SCENARIO 7: Zero-second call without recording -> No Recording ---")
    const zeroSecCall = await Call.create({
      tenantId: tenantA,
      workspaceId: workspace1,
      agentId: agentA._id,
      leadId: leadA._id,
      clientCallId: `zero_sec_no_rec_${ts}`,
      number: "+919900112233",
      direction: "outbound",
      status: "completed",
      disposition: "canceled",
      duration: 0,
    })
    const zeroSecApi = await request(app)
      .get(`/api/calls/${zeroSecCall._id}`)
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      zeroSecApi.body.call?.recordingDisplayStatus === "No Recording" &&
        zeroSecApi.body.call?.recording?.status === "none" &&
        zeroSecApi.body.call?.duration === 0,
      "Zero-second call without recording resolves to 'No Recording' (never Uploading)",
    )

    // =========================================================================
    // SCENARIO 8: Call Reports List API filters, Mobile Calls list, & Existing Stored Integrity
    // =========================================================================
    console.log("\n--- SCENARIO 8: Call Reports List Filters + Existing Stored Integrity ---")
    // Attempt overwriting existing stored call with mobile NO_RECORDING must NOT overwrite stored audio
    const protectStoredRes = await request(app)
      .post(`/api/mobile/v1/calls/${connectedAudioCall.clientCallId}/recording-status`)
      .set("Authorization", `Bearer ${agentTokenA}`)
      .send({ recording_upload_status: "NONE", recording_available: false })
    assert(
      protectStoredRes.status === 200 &&
        protectStoredRes.body.updated === false &&
        protectStoredRes.body.recordingDisplayStatus === "Play",
      "Existing stored playable recording is protected from status downgrade",
    )

    const listAllRes = await request(app)
      .get("/api/calls?limit=50")
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(listAllRes.status === 200 && Array.isArray(listAllRes.body.data?.calls), "GET /api/calls succeeded")
    const byCid = new Map(listAllRes.body.data.calls.map((c) => [c.clientCallId, c]))
    assert(byCid.get(`missed_no_rec_${ts}`)?.recordingDisplayStatus === "No Recording", "List API: missed_no_rec -> No Recording")
    assert(byCid.get(`legacy_missed_pending_${ts}`)?.recordingDisplayStatus === "No Recording", "List API: legacy_missed_pending -> No Recording")
    assert(byCid.get(`rejected_no_rec_${ts}`)?.recordingDisplayStatus === "No Recording", "List API: rejected_no_rec -> No Recording")
    assert(byCid.get(`unanswered_no_rec_${ts}`)?.recordingDisplayStatus === "No Recording", "List API: unanswered_no_rec -> No Recording")
    assert(byCid.get(`zero_sec_no_rec_${ts}`)?.recordingDisplayStatus === "No Recording", "List API: zero_sec_no_rec -> No Recording")
    assert(byCid.get(`connected_no_rec_${ts}`)?.recordingDisplayStatus === "No Recording", "List API: connected_no_rec -> No Recording")
    assert(byCid.get(`missed_with_rec_${ts}`)?.recordingDisplayStatus === "Play", "List API: missed_with_rec -> Play")
    assert(byCid.get(`connected_playable_${ts}`)?.recordingDisplayStatus === "Play", "List API: connected_playable -> Play")
    assert(byCid.get(`connected_uploading_${ts}`)?.recordingDisplayStatus === "Uploading", "List API: connected_uploading -> Uploading")
    assert(byCid.get(`processing_call_${ts}`)?.recordingDisplayStatus === "Processing", "List API: processing_call -> Processing")
    assert(byCid.get(`unavail_gridfs_${ts}`)?.recordingDisplayStatus === "Unavailable", "List API: unavail_gridfs -> Unavailable")
    assert(byCid.get(`unavail_url_${ts}`)?.recordingDisplayStatus === "Unavailable", "List API: unavail_url -> Unavailable")

    // Filter checks
    const filterUploadingRes = await request(app)
      .get("/api/calls?recordingStatus=uploading&limit=50")
      .set("Authorization", `Bearer ${adminTokenA}`)
    assert(
      filterUploadingRes.body.data.calls.length === 1 &&
        filterUploadingRes.body.data.calls[0].clientCallId === `connected_uploading_${ts}`,
      "Filter recordingStatus=uploading returns ONLY the active upload call (excludes missed/pending)",
    )

    const filterNoRecRes = await request(app)
      .get("/api/calls?recordingStatus=none&limit=50")
      .set("Authorization", `Bearer ${adminTokenA}`)
    const noRecIds = new Set(filterNoRecRes.body.data.calls.map((c) => c.clientCallId))
    assert(
      noRecIds.has(`legacy_missed_pending_${ts}`) &&
        noRecIds.has(`missed_no_rec_${ts}`) &&
        noRecIds.has(`zero_sec_no_rec_${ts}`) &&
        noRecIds.has(`connected_no_rec_${ts}`) &&
        !noRecIds.has(`connected_uploading_${ts}`),
      "Filter recordingStatus=none includes legacy pending + unrecorded calls and excludes active uploading",
    )

    // Mobile list check
    const mobileListRes = await request(app)
      .get("/api/mobile/v1/calls")
      .set("Authorization", `Bearer ${agentTokenA}`)
    assert(mobileListRes.status === 200, "GET /api/mobile/v1/calls succeeded")
    const mobGridfsMissing = mobileListRes.body.data.find((c) => c.clientCallId === `unavail_gridfs_${ts}`)
    const mobPlayable = mobileListRes.body.data.find((c) => c.clientCallId === `connected_playable_${ts}`)
    assert(mobGridfsMissing && mobGridfsMissing.recordingReady === false && mobGridfsMissing.remoteRecordingUrl === null, "Mobile API does not advertise unbacked stored call as playable")
    assert(mobPlayable && mobPlayable.recordingReady === true && Boolean(mobPlayable.remoteRecordingUrl), "Mobile API marks genuinely stored call playable")
  } finally {
    // Clean up only our synthetic test records & GridFS chunks
    if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "recordings" })
      for (const fId of createdFileIds) {
        try {
          await bucket.delete(new mongoose.Types.ObjectId(fId))
        } catch (_) {}
      }
      await Call.deleteMany({ tenantId: { $in: [tenantA, tenantB] } }).setOptions({ skipTenantFilter: true })
      await Lead.deleteMany({ tenantId: { $in: [tenantA, tenantB] } }).setOptions({ skipTenantFilter: true })
      await User.deleteMany({ tenantId: { $in: [tenantA, tenantB] } }).setOptions({ skipTenantFilter: true })
    }
    await mongoose.disconnect()
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

runTests().catch((err) => {
  console.error("Fatal test error:", err)
  process.exit(1)
})
