const fs = require("fs")
const path = require("path")
const mongoose = require("mongoose")

/**
 * Canonical Recording Status Resolver
 *
 * Single source of truth for translating Call recording subdocuments, active
 * upload task metadata, and actual storage availability (GridFS / ImageKit /
 * legacy local disk / external URL) into verified backend/API/UI statuses.
 *
 * Never infers recording status solely from call status, direction, or duration.
 */

const RECORDING_CANONICAL_STATES = Object.freeze({
  PLAYABLE: "playable",
  UPLOADING: "uploading",
  PROCESSING: "processing",
  FAILED: "failed",
  UNAVAILABLE: "unavailable",
  SKIPPED_DNR: "skipped_dnr",
  EXPIRED: "expired",
  NONE: "none",
})

const RECORDING_DISPLAY_LABELS = Object.freeze({
  [RECORDING_CANONICAL_STATES.PLAYABLE]: "Play",
  [RECORDING_CANONICAL_STATES.UPLOADING]: "Uploading",
  [RECORDING_CANONICAL_STATES.PROCESSING]: "Processing",
  [RECORDING_CANONICAL_STATES.FAILED]: "Upload Failed",
  [RECORDING_CANONICAL_STATES.UNAVAILABLE]: "Unavailable",
  [RECORDING_CANONICAL_STATES.SKIPPED_DNR]: "Skipped (DNR)",
  [RECORDING_CANONICAL_STATES.EXPIRED]: "Purged (30d)",
  [RECORDING_CANONICAL_STATES.NONE]: "No Recording",
})

const DEFAULT_ACTIVE_UPLOAD_TTL_MS = 30 * 60 * 1000
const envTtl = parseInt(process.env.RECORDING_UPLOAD_TTL_MS || "", 10)
const ACTIVE_UPLOAD_TTL_MS =
  Number.isFinite(envTtl) && envTtl >= 60 * 1000 ? envTtl : DEFAULT_ACTIVE_UPLOAD_TTL_MS

const BASE_UPLOADS_DIR = path.resolve(__dirname, "../uploads")
const BASE_RECORDINGS_DIR = path.resolve(__dirname, "../uploads/recordings")

function normalizeStr(val) {
  return typeof val === "string" ? val.trim() : ""
}

function toIdString(val) {
  if (!val) return null
  if (typeof val === "string") return val.trim() || null
  if (typeof val === "object" && val._id) return String(val._id)
  if (typeof val.toString === "function") {
    const s = val.toString()
    return s && s !== "[object Object]" ? s : null
  }
  return null
}

function isApiProxyUrl(rawUrl) {
  const s = normalizeStr(rawUrl)
  if (!s) return false
  return /^\/api\/(?:calls|mobile\/v1\/calls|telephony)\/.+\/recording(?:[/?#]|$)/i.test(s)
}

function isLocalUploadsUrl(rawUrl) {
  const s = normalizeStr(rawUrl)
  if (!s) return false
  return /^\/?uploads\//i.test(s)
}

function isValidHttpAudioUrl(rawUrl) {
  const s = normalizeStr(rawUrl)
  if (!s) return false
  if (/\s/.test(s)) return false
  if (!/^https?:\/\//i.test(s)) return false
  try {
    const parsed = new URL(s)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    if (!parsed.hostname || parsed.hostname.length < 2) return false
    const lowerPath = parsed.pathname.toLowerCase()
    if (lowerPath === "/undefined" || lowerPath === "/null") return false
    return true
  } catch {
    return false
  }
}

function checkLocalRecordingFile(rawUrl) {
  const s = normalizeStr(rawUrl)
  if (!s || !isLocalUploadsUrl(s)) {
    return { attempted: false, exists: false, sizeBytes: 0 }
  }

  const normalizedRel = s.replace(/^\/+/, "").split("?")[0].split("#")[0]
  let resolvedPath
  let baseDir
  if (normalizedRel.toLowerCase().startsWith("uploads/recordings/")) {
    const subPath = normalizedRel.slice("uploads/recordings/".length)
    baseDir = BASE_RECORDINGS_DIR
    resolvedPath = path.resolve(BASE_RECORDINGS_DIR, subPath)
  } else {
    const subPath = normalizedRel.slice("uploads/".length)
    baseDir = BASE_UPLOADS_DIR
    resolvedPath = path.resolve(BASE_UPLOADS_DIR, subPath)
  }

  if (
    resolvedPath !== baseDir &&
    !resolvedPath.startsWith(baseDir + path.sep)
  ) {
    return { attempted: true, exists: false, sizeBytes: 0 }
  }

  try {
    const stat = fs.statSync(resolvedPath)
    if (stat.isFile() && stat.size > 0) {
      return { attempted: true, exists: true, sizeBytes: stat.size }
    }
    return { attempted: true, exists: false, sizeBytes: 0 }
  } catch {
    return { attempted: true, exists: false, sizeBytes: 0 }
  }
}

function collectCallGridFSIds(call) {
  const rec = call?.recording || {}
  const candidates = [rec.mp3FileId, rec.fileId, call?.recordingFileId]
  const validIds = []
  const seen = new Set()
  for (const cand of candidates) {
    const idStr = toIdString(cand)
    if (!idStr || seen.has(idStr)) continue
    if (mongoose.Types.ObjectId.isValid(idStr)) {
      seen.add(idStr)
      validIds.push(new mongoose.Types.ObjectId(idStr))
    }
  }
  return validIds
}

/**
 * Batch verifies referenced GridFS recording files against `recordings.files`
 * (length > 0) and `recordings.chunks` (at least one chunk exists).
 *
 * Returns null if no live MongoDB connection is available so pure in-memory unit
 * tests can inspect structural references without requiring a database.
 */
async function batchVerifyGridFSFiles(calls = [], options = {}) {
  if (options.verifyGridfs === false) return null
  if (options.gridfsStatusMap instanceof Map) return options.gridfsStatusMap

  const db = options.db || (mongoose.connection?.readyState === 1 ? mongoose.connection.db : null)
  if (!db) return null

  const statusMap = new Map()
  const uniqueIds = new Map()
  for (const call of calls) {
    for (const oid of collectCallGridFSIds(call)) {
      uniqueIds.set(oid.toString(), oid)
    }
  }

  if (uniqueIds.size === 0) return statusMap

  const objectIds = Array.from(uniqueIds.values())
  try {
    const [fileDocs, chunkFileIds] = await Promise.all([
      db
        .collection("recordings.files")
        .find({ _id: { $in: objectIds } }, { projection: { _id: 1, length: 1 } })
        .toArray(),
      db.collection("recordings.chunks").distinct("files_id", { files_id: { $in: objectIds } }),
    ])

    const filesById = new Map()
    for (const doc of fileDocs) {
      filesById.set(String(doc._id), Number(doc.length || 0))
    }
    const chunkIdSet = new Set(chunkFileIds.map((id) => String(id)))

    for (const idStr of uniqueIds.keys()) {
      const length = filesById.get(idStr) || 0
      const hasChunks = chunkIdSet.has(idStr)
      const exists = filesById.has(idStr) && length > 0
      statusMap.set(idStr, {
        exists,
        hasChunks,
        sizeBytes: length,
        playable: exists && hasChunks,
      })
    }
  } catch (err) {
    console.warn("[recordingStatusResolver] GridFS verification query warning:", err.message)
    return null
  }

  return statusMap
}

function evaluateActiveUploadTask(call, nowMs = Date.now(), ttlMs = ACTIVE_UPLOAD_TTL_MS) {
  const rec = call?.recording || {}
  const rawStatus = normalizeStr(rec.status).toLowerCase()
  const uploadState = normalizeStr(rec.uploadState).toLowerCase()
  const uploadTaskId = normalizeStr(rec.uploadTaskId)
  const sourceAvailable = rec.sourceAvailable === true

  const isClaimingUpload =
    rawStatus === "uploading" ||
    uploadState === "uploading" ||
    (uploadState === "queued" && sourceAvailable && Boolean(uploadTaskId))

  if (!isClaimingUpload) {
    return { active: false, timedOutTransfer: false, reason: null }
  }

  // Require both a genuine upload task ID and confirmed available/transferring source
  if (!uploadTaskId || (!sourceAvailable && uploadState !== "uploading")) {
    return { active: false, timedOutTransfer: false, reason: "MISSING_UPLOAD_TASK_OR_SOURCE" }
  }

  if (uploadState === "failed" || rec.isPermanentFailure === true) {
    return { active: false, timedOutTransfer: true, reason: "PERMANENT_UPLOAD_FAILURE" }
  }

  const refDate = rec.uploadUpdatedAt || rec.uploadStartedAt || call?.updatedAt || call?.createdAt
  const refMs = refDate ? new Date(refDate).getTime() : NaN
  if (!Number.isFinite(refMs)) {
    return { active: false, timedOutTransfer: false, reason: "MISSING_UPLOAD_TIMESTAMP" }
  }

  const ageMs = nowMs - refMs
  if (ageMs > ttlMs) {
    return {
      active: false,
      timedOutTransfer: uploadState === "uploading",
      reason: "ACTIVE_UPLOAD_TTL_EXPIRED",
    }
  }

  return { active: true, timedOutTransfer: false, reason: "ACTIVE_UPLOAD_IN_PROGRESS" }
}

function inspectStorageAvailability(call, options = {}) {
  const rec = call?.recording || {}
  const gridfsStatusMap = options.gridfsStatusMap || null
  const verifyLocalFiles = options.verifyLocalFiles !== false

  const rawIkMp3 = normalizeStr(rec.imagekitMp3Url)
  const rawIk = normalizeStr(rec.imagekitUrl)
  const hasValidImageKit = isValidHttpAudioUrl(rawIkMp3) || isValidHttpAudioUrl(rawIk)

  const gridfsCandidates = [rec.mp3FileId, rec.fileId, call?.recordingFileId]
    .map(toIdString)
    .filter(Boolean)

  let hasInvalidGridfsRef = false
  let hasVerifiedGridfs = false

  for (const idStr of gridfsCandidates) {
    if (!mongoose.Types.ObjectId.isValid(idStr)) {
      hasInvalidGridfsRef = true
      continue
    }
    if (gridfsStatusMap instanceof Map) {
      const info = gridfsStatusMap.get(idStr)
      if (info?.playable) {
        hasVerifiedGridfs = true
        break
      }
    } else if (rec.sizeBytes === undefined || Number(rec.sizeBytes) > 0) {
      hasVerifiedGridfs = true
      break
    }
  }

  const rawUrl = normalizeStr(
    call?.metadata?.recordingUrl || call?.recordingUrl || call?.audioUrl || "",
  )
  const proxyUrl = isApiProxyUrl(rawUrl)
  let hasLocalPlayable = false
  let hasLocalAttempt = false
  let hasExternalPlayable = false
  let hasExternalAttempt = false
  let hasMalformedUrl = false

  if (rawUrl && !proxyUrl) {
    if (isLocalUploadsUrl(rawUrl)) {
      hasLocalAttempt = true
      if (verifyLocalFiles) {
        hasLocalPlayable = checkLocalRecordingFile(rawUrl).exists
      } else {
        hasLocalPlayable = true
      }
    } else if (/^https?:\/\//i.test(rawUrl)) {
      hasExternalAttempt = true
      hasExternalPlayable = isValidHttpAudioUrl(rawUrl)
    } else {
      hasMalformedUrl = true
    }
  }

  const playable = Boolean(
    hasValidImageKit || hasVerifiedGridfs || hasLocalPlayable || hasExternalPlayable,
  )

  const attemptedButMissing = Boolean(
    !playable &&
      (gridfsCandidates.length > 0 ||
        hasInvalidGridfsRef ||
        hasLocalAttempt ||
        hasExternalAttempt ||
        hasMalformedUrl ||
        rec.storageProvider === "imagekit" ||
        rawIkMp3.length > 0 ||
        rawIk.length > 0 ||
        proxyUrl),
  )

  return {
    playable,
    attemptedButMissing,
    hasValidImageKit,
    hasVerifiedGridfs,
    hasLocalPlayable,
    hasExternalPlayable,
    proxyUrl,
    hasSourceHint: Boolean(
      playable || gridfsCandidates.length > 0 || rawUrl || rec.sourceUrl || rawIk || rawIkMp3,
    ),
  }
}

/**
 * Resolves the canonical recording status and exact UI display label for a single call.
 */
function resolveCallRecordingState(call, options = {}) {
  const rec = call?.recording || {}
  const rawStatus = normalizeStr(rec.status).toLowerCase()
  const nowMs = options.nowMs || Date.now()
  const ttlMs = options.uploadTtlMs || ACTIVE_UPLOAD_TTL_MS

  if (rawStatus === "skipped_dnr") {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.SKIPPED_DNR,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.SKIPPED_DNR],
      effectiveRecordingStatus: "skipped_dnr",
      isPlayable: false,
      reason: "PRIVACY_DNR",
    }
  }

  if (rawStatus === "expired" || rawStatus === "purged") {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.EXPIRED,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.EXPIRED],
      effectiveRecordingStatus: "expired",
      isPlayable: false,
      reason: "RETENTION_PURGED",
    }
  }

  const storage = inspectStorageAvailability(call, options)
  const conversionStatus = normalizeStr(rec.conversionStatus).toLowerCase()

  // Recording exists and processing/transcoding is explicitly pending
  if (rawStatus === "processing" || (conversionStatus === "processing" && rawStatus !== "stored" && rawStatus !== "failed")) {
    if (storage.hasSourceHint || rec.uploadTaskId) {
      return {
        canonicalStatus: RECORDING_CANONICAL_STATES.PROCESSING,
        displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.PROCESSING],
        effectiveRecordingStatus: "processing",
        isPlayable: false,
        reason: "PROCESSING_PENDING",
      }
    }
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.UNAVAILABLE,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.UNAVAILABLE],
      effectiveRecordingStatus: "unavailable",
      isPlayable: false,
      reason: "PROCESSING_WITHOUT_SOURCE",
    }
  }

  // Permanent failure explicitly recorded (unless valid stored file exists)
  const isStoredClaim = rawStatus === "stored" || rawStatus === "ready"
  if (
    !isStoredClaim &&
    (rawStatus === "failed" || rec.isPermanentFailure === true || normalizeStr(rec.uploadState).toLowerCase() === "failed")
  ) {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.FAILED,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.FAILED],
      effectiveRecordingStatus: "failed",
      isPlayable: false,
      reason: rec.failureReason || "UPLOAD_FAILED",
    }
  }

  // Recording successfully stored and verified playable
  if (storage.playable) {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.PLAYABLE,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.PLAYABLE],
      effectiveRecordingStatus: rawStatus === "ready" ? "ready" : "stored",
      isPlayable: true,
      reason: "VERIFIED_PLAYABLE",
    }
  }

  // Genuine active upload task with source available or transferring
  const activeTask = evaluateActiveUploadTask(call, nowMs, ttlMs)
  if (activeTask.active) {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.UPLOADING,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.UPLOADING],
      effectiveRecordingStatus: "uploading",
      isPlayable: false,
      reason: activeTask.reason,
    }
  }

  if (activeTask.timedOutTransfer) {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.FAILED,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.FAILED],
      effectiveRecordingStatus: "failed",
      isPlayable: false,
      reason: activeTask.reason,
    }
  }

  // Claims stored/ready/unavailable or references a missing/invalid file or URL
  if (rawStatus === "unavailable" || isStoredClaim || call?.hasRecording === true || storage.attemptedButMissing) {
    return {
      canonicalStatus: RECORDING_CANONICAL_STATES.UNAVAILABLE,
      displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.UNAVAILABLE],
      effectiveRecordingStatus: "unavailable",
      isPlayable: false,
      reason: "RECORDING_FILE_OR_URL_UNAVAILABLE",
    }
  }

  // No recording file and no active upload task (includes legacy unbacked `pending` or `none`)
  return {
    canonicalStatus: RECORDING_CANONICAL_STATES.NONE,
    displayStatus: RECORDING_DISPLAY_LABELS[RECORDING_CANONICAL_STATES.NONE],
    effectiveRecordingStatus: "none",
    isPlayable: false,
    reason: "NO_RECORDING_OR_UPLOAD_TASK",
  }
}

/**
 * Produces a shallow-cloned plain call object enriched with verified recording state
 * without mutating database state, direction, duration, outcome, or call status.
 */
function applyResolvedRecordingToCall(call, resolved) {
  if (!call) return call
  const plain = typeof call.toObject === "function" ? call.toObject() : { ...call }
  const rec = plain.recording && typeof plain.recording === "object" ? { ...plain.recording } : {}

  rec.status = resolved.effectiveRecordingStatus
  rec.displayStatus = resolved.displayStatus
  rec.canonicalStatus = resolved.canonicalStatus
  rec.isPlayable = resolved.isPlayable

  plain.recording = rec
  plain.hasRecording = resolved.isPlayable
  plain.isRecordingPlayable = resolved.isPlayable
  plain.hasPlayableRecording = resolved.isPlayable
  plain.recordingDisplayStatus = resolved.displayStatus
  plain.recordingState = resolved.canonicalStatus

  return plain
}

/**
 * Enriches an array of calls (lean docs or Mongoose docs) using a single batch
 * verification query against GridFS.
 */
async function enrichCallsWithRecordingStatus(calls = [], options = {}) {
  if (!Array.isArray(calls) || calls.length === 0) return []
  const gridfsStatusMap = await batchVerifyGridFSFiles(calls, options)
  const resolverOpts = {
    ...options,
    gridfsStatusMap,
  }
  return calls.map((call) => {
    const resolved = resolveCallRecordingState(call, resolverOpts)
    return applyResolvedRecordingToCall(call, resolved)
  })
}

/**
 * Builds the initial recording subdocument for newly logged or synced calls.
 * Defaults to `"none"` unless a real stored file, DNR opt-out, processing URL,
 * or verified active upload task (`sourceAvailable` + `uploadTaskId`) is supplied.
 */
function buildInitialRecordingSubdoc({ recordingInput = null, privacyCheck = null, now = new Date() } = {}) {
  if (privacyCheck && privacyCheck.allowed === false) {
    return {
      fileId: null,
      sizeBytes: 0,
      sha256: "",
      status: "skipped_dnr",
      uploadState: "none",
      sourceAvailable: false,
      expiresAt: null,
    }
  }

  const rec = recordingInput && typeof recordingInput === "object" ? recordingInput : {}
  const requestedStatus = normalizeStr(rec.status).toLowerCase()
  const uploadState = normalizeStr(rec.uploadState).toLowerCase()
  const sourceAvailable = rec.sourceAvailable === true
  const uploadTaskId = normalizeStr(rec.uploadTaskId)
  const hasStoredFile = Boolean(
    rec.fileId ||
      rec.mp3FileId ||
      isValidHttpAudioUrl(rec.imagekitUrl) ||
      isValidHttpAudioUrl(rec.imagekitMp3Url),
  )

  let initialStatus = "none"
  let resolvedUploadState = uploadState || "none"

  if (requestedStatus === "skipped_dnr") {
    initialStatus = "skipped_dnr"
  } else if (requestedStatus === "expired" || requestedStatus === "purged") {
    initialStatus = "expired"
  } else if (hasStoredFile || requestedStatus === "stored" || requestedStatus === "ready") {
    initialStatus = requestedStatus === "ready" ? "ready" : "stored"
    resolvedUploadState = "completed"
  } else if (requestedStatus === "failed" || uploadState === "failed" || rec.isPermanentFailure === true) {
    initialStatus = "failed"
    resolvedUploadState = "failed"
  } else if (requestedStatus === "processing") {
    initialStatus = "processing"
    resolvedUploadState = uploadState || "completed"
  } else if (requestedStatus === "unavailable") {
    initialStatus = "unavailable"
  } else if (
    sourceAvailable &&
    uploadTaskId &&
    (requestedStatus === "uploading" || requestedStatus === "pending" || uploadState === "uploading" || uploadState === "queued")
  ) {
    initialStatus = "uploading"
    resolvedUploadState = uploadState === "uploading" ? "uploading" : "queued"
  }

  return {
    fileId: rec.fileId || null,
    mp3FileId: rec.mp3FileId || null,
    sizeBytes: rec.sizeBytes || 0,
    sha256: rec.sha256 || "",
    status: initialStatus,
    uploadTaskId: uploadTaskId || null,
    uploadState: resolvedUploadState,
    sourceAvailable,
    uploadStartedAt: initialStatus === "uploading" ? rec.uploadStartedAt || now : rec.uploadStartedAt || null,
    uploadUpdatedAt: initialStatus === "uploading" ? rec.uploadUpdatedAt || now : rec.uploadUpdatedAt || null,
    failureReason: rec.failureReason || null,
    isPermanentFailure: Boolean(rec.isPermanentFailure),
    expiresAt: rec.expiresAt || null,
  }
}

module.exports = {
  RECORDING_CANONICAL_STATES,
  RECORDING_DISPLAY_LABELS,
  ACTIVE_UPLOAD_TTL_MS,
  collectCallGridFSIds,
  batchVerifyGridFSFiles,
  evaluateActiveUploadTask,
  inspectStorageAvailability,
  resolveCallRecordingState,
  applyResolvedRecordingToCall,
  enrichCallsWithRecordingStatus,
  buildInitialRecordingSubdoc,
  checkLocalRecordingFile,
  isValidHttpAudioUrl,
  isApiProxyUrl,
}
