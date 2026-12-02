/**
 * Frontend Verification Suite: Call Reports & Lead Drawer Recording Status UI
 *
 * Verifies:
 * 1. Canonical status resolution across all required states:
 *    - Uploading (only with genuine uploadTaskId + sourceAvailable + non-expired timestamp)
 *    - Play (only when valid playable recording reference exists)
 *    - No Recording (missed, rejected, unanswered, 0s, connected without audio, legacy `pending`)
 *    - Upload Failed (permanent failure / failed uploadState)
 *    - Processing (processing / transcoding pending)
 *    - Unavailable (missing/broken URL or non-playable stored claim)
 *    - Skipped (DNR) / Purged (30d)
 * 2. Regression guards: never infers Uploading or Play solely from status/direction/duration.
 * 3. UI component source wiring in call-reports/page.jsx and lead-detail-drawer.jsx.
 */

const assert = require("assert")
const fs = require("fs")
const path = require("path")
const { pathToFileURL } = require("url")

let passed = 0
let failed = 0

function test(name, fn) {
  try {
    fn()
    console.log(`  [PASS] ${name}`)
    passed++
  } catch (err) {
    console.error(`  [FAIL] ${name}:`, err.message)
    failed++
  }
}

async function runTests() {
  console.log("================================================================================")
  console.log("=== FRONTEND CALL REPORTS RECORDING STATUS UI VERIFICATION ===")
  console.log("================================================================================")

  const mod = await import(pathToFileURL(path.resolve(__dirname, "../lib/recording-status.js")).href)
  const { resolveCallRecordingUIState, isCallRecordingPlayable } = mod

  const now = Date.now()

  test("Scenario 1a: Missed incoming call without recording -> No Recording", () => {
    const res = resolveCallRecordingUIState({
      status: "missed",
      direction: "inbound",
      duration: 0,
      recording: { status: "none" },
    })
    assert.strictEqual(res.label, "No Recording")
    assert.strictEqual(res.isPlayable, false)
  })

  test("Scenario 1b: Legacy pending missed/rejected/0s call without active task -> No Recording (never Uploading)", () => {
    for (const st of ["missed", "rejected", "no-answer", "completed"]) {
      const res = resolveCallRecordingUIState({
        status: st,
        direction: "inbound",
        duration: 0,
        recording: { status: "pending", fileId: null },
      })
      assert.strictEqual(res.label, "No Recording", `Expected No Recording for status=${st}`)
      assert.strictEqual(res.isPlayable, false)
    }
  })

  test("Scenario 2: Missed call WITH genuine playable recording -> Play", () => {
    const res = resolveCallRecordingUIState({
      status: "missed",
      direction: "inbound",
      duration: 0,
      hasRecording: true,
      recording: { status: "stored", fileId: "67a03be60000000000000001" },
    })
    assert.strictEqual(res.label, "Play")
    assert.strictEqual(res.isPlayable, true)
  })

  test("Scenario 3a: Connected call with genuine active upload task -> Uploading", () => {
    const res = resolveCallRecordingUIState(
      {
        status: "completed",
        direction: "outbound",
        duration: 45,
        recording: {
          status: "uploading",
          uploadState: "uploading",
          uploadTaskId: "task_abc_123",
          sourceAvailable: true,
          uploadStartedAt: new Date(now - 5000).toISOString(),
          uploadUpdatedAt: new Date(now - 2000).toISOString(),
        },
      },
      now,
    )
    assert.strictEqual(res.label, "Uploading")
    assert.strictEqual(res.isPlayable, false)
  })

  test("Scenario 3b: Claimed uploading without sourceAvailable or uploadTaskId -> No Recording", () => {
    const res = resolveCallRecordingUIState({
      status: "completed",
      duration: 90,
      recording: { status: "uploading", sourceAvailable: false, uploadTaskId: "" },
    })
    assert.strictEqual(res.label, "No Recording")
  })

  test("Scenario 4: Connected call with no recording -> No Recording (not Missing Audio / Uploading)", () => {
    const res = resolveCallRecordingUIState({
      status: "completed",
      direction: "outbound",
      duration: 150,
      recording: { status: "none" },
    })
    assert.strictEqual(res.label, "No Recording")
    assert.strictEqual(isCallRecordingPlayable({ status: "completed", recording: { status: "none" } }), false)
  })

  test("Scenario 5a: Valid stored recording -> Play", () => {
    const res = resolveCallRecordingUIState({
      status: "completed",
      duration: 110,
      hasRecording: true,
      recording: { status: "stored", mp3FileId: "67a03be60000000000000002" },
    })
    assert.strictEqual(res.label, "Play")
    assert.strictEqual(res.isPlayable, true)
  })

  test("Scenario 5b: Pending processing / transcode -> Processing", () => {
    const res = resolveCallRecordingUIState({
      status: "completed",
      duration: 60,
      recording: { status: "processing", conversionStatus: "processing", fileId: "67a03be60000000000000003" },
    })
    assert.strictEqual(res.label, "Processing")
    assert.strictEqual(res.isPlayable, false)
  })

  test("Scenario 6: Permanent upload failure -> Upload Failed", () => {
    const res = resolveCallRecordingUIState({
      status: "completed",
      duration: 40,
      recording: { status: "failed", uploadState: "failed", isPermanentFailure: true, failureReason: "Corrupt audio" },
    })
    assert.strictEqual(res.label, "Upload Failed")
    assert.strictEqual(res.isPlayable, false)
  })

  test("Scenario 7: Zero-second call without recording -> No Recording", () => {
    const res = resolveCallRecordingUIState({
      status: "completed",
      duration: 0,
      recording: { status: "pending" },
    })
    assert.strictEqual(res.label, "No Recording")
  })

  test("Scenario 8a: Invalid / unavailable URL or backend non-playable override -> Unavailable", () => {
    const res1 = resolveCallRecordingUIState({
      recordingState: "playable",
      isRecordingPlayable: false,
      recording: { status: "stored", fileId: "67a03be60000000000000004" },
    })
    assert.strictEqual(res1.label, "Unavailable")
    assert.strictEqual(res1.isPlayable, false)

    const res2 = resolveCallRecordingUIState({
      status: "completed",
      metadata: { recordingUrl: "not-a-valid-url" },
      recording: { status: "ready" },
    })
    assert.strictEqual(res2.label, "Unavailable")
    assert.strictEqual(res2.isPlayable, false)
  })

  test("Scenario 8b: Compliance DNR and Purged retention preserved", () => {
    assert.strictEqual(resolveCallRecordingUIState({ recording: { status: "skipped_dnr" } }).label, "Skipped (DNR)")
    assert.strictEqual(resolveCallRecordingUIState({ recording: { status: "expired" } }).label, "Purged (30d)")
  })

  test("UI source files use resolveCallRecordingUIState and remove raw pending->Uploading mapping", () => {
    const callReportsSrc = fs.readFileSync(
      path.resolve(__dirname, "../app/communication/call-reports/page.jsx"),
      "utf8",
    )
    const drawerSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/lead-detail-drawer.jsx"),
      "utf8",
    )
    assert(callReportsSrc.includes("resolveCallRecordingUIState"), "call-reports uses resolveCallRecordingUIState")
    assert(!callReportsSrc.includes('call.recording?.status === "pending"'), "call-reports no longer maps pending directly to Uploading")
    assert(!callReportsSrc.includes("Missing Audio"), "call-reports no longer infers Missing Audio from completed status")
    assert(callReportsSrc.includes("Upload Failed"), "call-reports includes Upload Failed state & filter")
    assert(callReportsSrc.includes("Unavailable"), "call-reports includes Unavailable state & filter")
    assert(drawerSrc.includes("resolveCallRecordingUIState"), "lead-detail-drawer uses resolveCallRecordingUIState")
  })

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

runTests().catch((err) => {
  console.error("Fatal UI test error:", err)
  process.exit(1)
})
