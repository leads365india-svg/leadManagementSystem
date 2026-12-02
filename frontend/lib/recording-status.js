/**
 * Canonical frontend recording-status resolver for Call Reports & Lead Detail UI.
 * Mirrors backend/utils/recordingStatusResolver.js and guarantees `Uploading` is
 * never inferred from legacy `pending` statuses, call direction, status, or duration.
 */

export const RECORDING_STATUS_CONFIG = Object.freeze({
  playable: {
    key: "playable",
    label: "Play",
    isPlayable: true,
  },
  uploading: {
    key: "uploading",
    label: "Uploading",
    isPlayable: false,
  },
  processing: {
    key: "processing",
    label: "Processing",
    isPlayable: false,
  },
  failed: {
    key: "failed",
    label: "Upload Failed",
    isPlayable: false,
  },
  unavailable: {
    key: "unavailable",
    label: "Unavailable",
    isPlayable: false,
  },
  skipped_dnr: {
    key: "skipped_dnr",
    label: "Skipped (DNR)",
    isPlayable: false,
  },
  expired: {
    key: "expired",
    label: "Purged (30d)",
    isPlayable: false,
  },
  none: {
    key: "none",
    label: "No Recording",
    isPlayable: false,
  },
})

const ACTIVE_UPLOAD_TTL_MS = 30 * 60 * 1000

function hasValidHttpUrl(val) {
  if (typeof val !== "string") return false
  const s = val.trim()
  if (!s || /\s/.test(s) || !/^https?:\/\//i.test(s)) return false
  try {
    const parsed = new URL(s)
    if (!parsed.hostname || parsed.hostname.length < 2) return false
    const p = parsed.pathname.toLowerCase()
    return p !== "/undefined" && p !== "/null"
  } catch {
    return false
  }
}

function hasAnyBackingReference(call) {
  const rec = call?.recording || {}
  if (rec.mp3FileId || rec.fileId || call?.recordingFileId) return true
  if (hasValidHttpUrl(rec.imagekitMp3Url) || hasValidHttpUrl(rec.imagekitUrl)) return true
  const rawUrl = String(
    call?.metadata?.recordingUrl || call?.recordingUrl || call?.audioUrl || "",
  ).trim()
  if (!rawUrl) return false
  if (hasValidHttpUrl(rawUrl)) return true
  if (/^\/uploads\//i.test(rawUrl)) return true
  if (/^\/api\/(?:calls|mobile\/v1\/calls|telephony)\/.+\/recording/i.test(rawUrl)) {
    return Boolean(call?.isRecordingPlayable || rec.isPlayable)
  }
  return false
}

function hasActiveGenuineUpload(call, nowMs = Date.now()) {
  const rec = call?.recording || {}
  const rawStatus = String(rec.status || "").trim().toLowerCase()
  const uploadState = String(rec.uploadState || "").trim().toLowerCase()
  const uploadTaskId = typeof rec.uploadTaskId === "string" ? rec.uploadTaskId.trim() : ""
  const sourceAvailable = rec.sourceAvailable === true

  const claimsUpload =
    rawStatus === "uploading" ||
    uploadState === "uploading" ||
    (uploadState === "queued" && sourceAvailable && Boolean(uploadTaskId))

  if (!claimsUpload) return false
  if (!uploadTaskId || (!sourceAvailable && uploadState !== "uploading")) return false
  if (uploadState === "failed" || rec.isPermanentFailure === true) return false

  const refTs = rec.uploadUpdatedAt || rec.uploadStartedAt || call?.updatedAt || call?.createdAt
  const refMs = refTs ? new Date(refTs).getTime() : NaN
  if (!Number.isFinite(refMs)) return false
  return nowMs - refMs <= ACTIVE_UPLOAD_TTL_MS
}

export function resolveCallRecordingUIState(call, nowMs = Date.now()) {
  if (!call || typeof call !== "object") {
    return RECORDING_STATUS_CONFIG.none
  }

  const rec = call.recording || {}
  const rawStatus = String(rec.status || "").trim().toLowerCase()
  const canonicalFromApi = String(call.recordingState || rec.canonicalStatus || "").trim().toLowerCase()

  if (rawStatus === "skipped_dnr" || canonicalFromApi === "skipped_dnr") {
    return RECORDING_STATUS_CONFIG.skipped_dnr
  }

  if (rawStatus === "expired" || rawStatus === "purged" || canonicalFromApi === "expired") {
    return RECORDING_STATUS_CONFIG.expired
  }

  if (canonicalFromApi && RECORDING_STATUS_CONFIG[canonicalFromApi]) {
    if (canonicalFromApi === "playable") {
      if (call.isRecordingPlayable === false || rec.isPlayable === false || !hasAnyBackingReference(call)) {
        return RECORDING_STATUS_CONFIG.unavailable
      }
      return RECORDING_STATUS_CONFIG.playable
    }
    return RECORDING_STATUS_CONFIG[canonicalFromApi]
  }

  const conversionStatus = String(rec.conversionStatus || "").trim().toLowerCase()
  if (rawStatus === "processing" || (conversionStatus === "processing" && rawStatus !== "stored" && rawStatus !== "failed")) {
    return hasAnyBackingReference(call) || rec.sourceUrl || rec.uploadTaskId
      ? RECORDING_STATUS_CONFIG.processing
      : RECORDING_STATUS_CONFIG.unavailable
  }

  if (
    rawStatus !== "stored" &&
    rawStatus !== "ready" &&
    (rawStatus === "failed" || rec.uploadState === "failed" || rec.isPermanentFailure === true)
  ) {
    return RECORDING_STATUS_CONFIG.failed
  }

  if (rawStatus === "stored" || rawStatus === "ready" || call.hasRecording === true || call.isRecordingPlayable === true) {
    return hasAnyBackingReference(call) && call.isRecordingPlayable !== false
      ? RECORDING_STATUS_CONFIG.playable
      : RECORDING_STATUS_CONFIG.unavailable
  }

  if (hasActiveGenuineUpload(call, nowMs)) {
    return RECORDING_STATUS_CONFIG.uploading
  }

  const rawUrl = String(call.metadata?.recordingUrl || call.recordingUrl || call.audioUrl || "").trim()
  if (rawStatus === "unavailable" || Boolean(rawUrl)) {
    return RECORDING_STATUS_CONFIG.unavailable
  }

  return RECORDING_STATUS_CONFIG.none
}

export function isCallRecordingPlayable(call) {
  return resolveCallRecordingUIState(call).isPlayable === true
}
