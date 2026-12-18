const mongoose = require("mongoose")
const crypto = require("crypto")
const fs = require("fs")
const path = require("path")
const os = require("os")
const Call = require("../models/Call")
const Lead = require("../models/Lead")
const audit = require("./auditService")
const audioConverter = require("./audioConverter")
const mediaStorage = require("./mediaStorage.service")

/**
 * Recording Storage Service - Roadmap Phase 16 & MP3 Conversion Pipeline
 * 
 * Provides:
 * 1. Streamed GridFS upload for CRM lead calls with original file preservation.
 * 2. Automated server-side conversion of unsupported formats (M4A, AMR, 3GP, WAV, AAC) to MP3 (128 kbps, 44.1 kHz).
 * 3. Accurate duration extraction via FFmpeg/probe.
 * 4. Strict tenant isolation, agent ownership, and Do-Not-Record (DNR) checks.
 * 5. Range-request HTTP streaming (seeking support) with 206 Partial Content and audio/mpeg MIME.
 * 6. Automated purge removing both original and converted GridFS files and chunks.
 */

const ALLOWED_MIME_TYPES = new Set([
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/mpeg",
  "audio/mp3",
  "audio/amr",
  "audio/wav",
  "audio/x-wav",
  "audio/3gpp",
  "audio/3gp",
  "audio/ogg",
  "application/octet-stream",
])

function getExtensionFromMime(mimeType = "", originalFilename = "") {
  if (originalFilename) {
    const ext = path.extname(originalFilename).toLowerCase()
    if (ext && ext.length >= 2 && ext.length <= 5) return ext
  }
  const clean = (mimeType || "").split(";")[0].trim().toLowerCase()
  switch (clean) {
    case "audio/wav":
    case "audio/x-wav":
      return ".wav"
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return ".m4a"
    case "audio/mpeg":
    case "audio/mp3":
      return ".mp3"
    case "audio/aac":
      return ".aac"
    case "audio/amr":
      return ".amr"
    case "audio/3gpp":
    case "audio/3gp":
      return ".3gp"
    case "audio/ogg":
      return ".ogg"
    default:
      return ".m4a"
  }
}

function resolveAudioMimeType(filename = "", contentType = "") {
  const clean = (contentType || "").split(";")[0].trim().toLowerCase()
  if (clean && clean !== "application/octet-stream" && clean !== "binary/octet-stream") {
    if (clean === "audio/mp3") return "audio/mpeg"
    if (clean === "audio/x-wav") return "audio/wav"
    if (clean === "audio/x-m4a") return "audio/mp4"
    return clean
  }
  const ext = path.extname(filename || "").toLowerCase()
  switch (ext) {
    case ".mp3":
      return "audio/mpeg"
    case ".wav":
      return "audio/wav"
    case ".m4a":
    case ".mp4":
      return "audio/mp4"
    case ".aac":
      return "audio/aac"
    case ".amr":
      return "audio/amr"
    case ".3gp":
    case ".3gpp":
      return "audio/3gpp"
    case ".ogg":
      return "audio/ogg"
    default:
      return "audio/mpeg"
  }
}

const DEFAULT_RETENTION_DAYS = parseInt(process.env.RECORDING_RETENTION_DAYS, 10) || 30
const MAX_RECORDING_UPLOAD_MB = Math.max(1, parseInt(process.env.MAX_RECORDING_UPLOAD_MB, 10) || 200)
const MAX_UPLOAD_BYTES = MAX_RECORDING_UPLOAD_MB * 1024 * 1024 // Default 200 MB
const activePostProcessingTasks = new Map()

function waitForPostProcessing(callId) {
  if (!callId) return Promise.resolve(null)
  return activePostProcessingTasks.get(String(callId)) || Promise.resolve(null)
}

async function persistCallRecordingUpdate(call) {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return
  try {
    await call.save()
  } catch (saveErr) {
    if (saveErr?.name === "VersionError" && call?._id) {
      await Call.updateOne(
        { _id: call._id },
        {
          $set: {
            hasRecording: call.hasRecording,
            duration: call.duration,
            recording: call.recording,
            metadata: call.metadata,
          },
        }
      ).setOptions({ skipTenantFilter: true })
    } else {
      throw saveErr
    }
  }
}

let bucketInstance = null

/**
 * Returns or initializes the GridFSBucket for recordings.
 */
function getBucket() {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    throw new Error("MongoDB connection is not ready for GridFS operations")
  }
  if (!bucketInstance || bucketInstance.s.db !== mongoose.connection.db) {
    bucketInstance = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
      bucketName: "recordings",
    })
  }
  return bucketInstance
}

/**
 * Ensures indexes on the recordings.files collection.
 */
async function ensureGridFSIndexes() {
  try {
    const db = mongoose.connection.db
    if (!db) return
    const filesCollection = db.collection("recordings.files")
    await filesCollection.createIndex({ "metadata.tenantId": 1, "metadata.callId": 1 })
    await filesCollection.createIndex({ "metadata.tenantId": 1, "metadata.leadId": 1 })
    await filesCollection.createIndex({ "metadata.tenantId": 1, "metadata.workspaceId": 1 })
    await filesCollection.createIndex({ "metadata.expiresAt": 1 })
    await filesCollection.createIndex({ "metadata.sha256": 1 })
  } catch (err) {
    console.warn("[GridFS] Index initialization notice:", err.message)
  }
}

/**
 * Validates whether a call is eligible for recording storage.
 */
async function validateUploadEligibility({ callId, tenantId, user, allowUnmatchedReview = false }) {
  if (!callId) {
    const err = new Error("Call ID is required")
    err.statusCode = 400
    throw err
  }

  const trimmedCallId = (callId || "").toString().trim()
  const isObjectId = mongoose.Types.ObjectId.isValid(trimmedCallId)

  // 1. Fetch Call ensuring tenant isolation (support clientCallId UUID or _id)
  const callQuery = {
    tenantId,
    $or: [
      { clientCallId: trimmedCallId },
      ...(isObjectId ? [{ _id: trimmedCallId }] : [])
    ]
  }
  const call = await Call.findOne(callQuery)
    .setOptions({ skipTenantFilter: true })

  if (!call) {
    const err = new Error("Call not found or does not belong to this tenant")
    err.statusCode = 404
    throw err
  }

  // 2. Ownership check: agent must own the call unless admin
  const isPrivileged = user && (user.role === "account_admin" || user.role === "super_admin")
  const currentUserId = (user?._id || user?.id || "").toString()
  const isCallAgent = call.agentId && currentUserId && (call.agentId.toString() === currentUserId)
  if (!isPrivileged && user && !isCallAgent) {
    const err = new Error("Forbidden: You can only upload recordings for your own calls")
    err.statusCode = 403
    throw err
  }

  // 3. Must be linked to a CRM Lead (No personal or unlinked calls unless staged in manual review queue)
  if ((!call.leadId && !allowUnmatchedReview) || call.isPersonal) {
    const err = new Error("Recordings are permitted only for verified CRM leads. Personal calls are rejected.")
    err.statusCode = 403
    err.code = "NON_LEAD_RECORDING_REJECTED"
    throw err
  }

  // 4. Evaluate DNR and Consent eligibility via PrivacyService
  let lead = null
  if (call.leadId) {
    lead = await Lead.findOne({ _id: call.leadId, tenantId })
      .setOptions({ skipTenantFilter: true })
      .lean()
  }

  const privacyService = require("./privacyService")
  const privacyCheck = await privacyService.evaluateRecordingEligibility({
    tenantId,
    lead,
    phoneNumber: call.number,
  })

  if (!privacyCheck.allowed) {
    call.recording = call.recording || {}
    call.recording.status = "skipped_dnr"
    call.recording.uploadState = "none"
    call.recording.sourceAvailable = false
    call.hasRecording = false
    await call.save()

    const err = new Error(privacyCheck.message || "Recording rejected: Lead has Do-Not-Record (DNR) enabled")
    err.statusCode = 403
    err.code = privacyCheck.reason || "RECORDING_FORBIDDEN_DNR"
    throw err
  }

  return { call, lead }
}

/**
 * Downloads audio file from GridFS to a temp file, validates it, and converts it to MP3 if necessary.
 */
async function processAndConvertGridFSRecording({
  call,
  bucket,
  originalFileId,
  tenantId,
  cleanMime,
  bytesWritten,
  computedSha256,
  expiresAt,
}) {
  const fileExt = getExtensionFromMime(cleanMime, call.recording?.filename)
  const tempInputPath = path.join(os.tmpdir(), `orig_${call._id}_${Date.now()}${fileExt}`)
  let tempOutputPath = null

  try {
    // 1. Download original file from GridFS to temp file
    const downloadStream = bucket.openDownloadStream(originalFileId)
    const writeStream = fs.createWriteStream(tempInputPath)

    await new Promise((resolve, reject) => {
      downloadStream.pipe(writeStream)
      writeStream.on("finish", resolve)
      writeStream.on("error", reject)
      downloadStream.on("error", reject)
    })

    // 2. Probe audio with FFmpeg
    const probe = await audioConverter.probeAudio(tempInputPath)

    if (!probe.isValid) {
      call.hasRecording = true
      call.recording = call.recording || {}
      call.recording.fileId = originalFileId
      call.recording.sizeBytes = bytesWritten
      call.recording.sha256 = computedSha256
      call.recording.status = "stored"
      call.recording.uploadState = "completed"
      call.recording.sourceAvailable = true
      call.recording.failureReason = null
      call.recording.isPermanentFailure = false
      call.recording.uploadUpdatedAt = new Date()
      call.recording.expiresAt = expiresAt
      call.recording.conversionStatus = "failed"
      call.recording.codec = probe.codec || "unknown"
      call.recording.format = probe.format || "unknown"
      call.recording.duration = 0

      call.metadata = call.metadata || {}
      call.metadata.recordingUrl = `/api/calls/${call._id}/recording`
      call.metadata.recordingMp3Url = `/api/calls/${call._id}/recording?format=mp3`
      call.metadata.recordingMimeType = cleanMime
      call.metadata.recordingSha256 = computedSha256
      call.metadata.recordingSizeBytes = bytesWritten
      call.metadata.recordingUploadedAt = Date.now()
      call.metadata.duration = 0

      call.markModified("metadata")
      call.markModified("recording")
      await persistCallRecordingUpdate(call)
      return { conversionStatus: "failed", duration: 0 }
    }

    const duration = probe.duration || 0
    call.recording = call.recording || {}
    call.recording.fileId = originalFileId
    call.recording.sizeBytes = bytesWritten
    call.recording.sha256 = computedSha256
    call.recording.status = "stored"
    call.recording.uploadState = "completed"
    call.recording.sourceAvailable = true
    call.recording.failureReason = null
    call.recording.isPermanentFailure = false
    call.recording.uploadUpdatedAt = new Date()
    call.recording.expiresAt = expiresAt
    call.recording.duration = duration
    call.recording.codec = probe.codec
    call.recording.format = probe.format

    if (duration > 0) {
      call.duration = Math.round(duration)
    }

    // 3. Determine if transcoding to MP3 is required
    if (probe.isMp3) {
      // Input is already a browser-compatible MP3 file
      call.recording.mp3FileId = originalFileId
      call.recording.mp3SizeBytes = bytesWritten
      call.recording.mp3Sha256 = computedSha256
      call.recording.conversionStatus = "not_needed"
      call.recording.format = "mp3"
      call.recording.codec = "mp3"
    } else {
      // Transcode unsupported format (M4A, AMR, 3GP, WAV, AAC) to MP3 (128 kbps, 44.1 kHz)
      // Apply speech-focused normalization strictly for WhatsApp VoIP recordings; SIM calls stay untouched.
      const isVoip = Boolean(
        call?.recordingOrigin === "whatsapp_voip" ||
        call?.metadata?.recordingOrigin === "whatsapp_voip" ||
        call?.source === "whatsapp_voip" ||
        call?.metadata?.source === "whatsapp_voip" ||
        String(call?.clientCallId || "").startsWith("wa_voip_")
      )
      const convResult = await audioConverter.convertToMp3(tempInputPath, null, {
        enhanceVoipSpeech: isVoip,
      })
      tempOutputPath = convResult.outputPath

      const mp3Filename = `call_${call._id}_${Date.now()}.mp3`
      const mp3UploadStream = bucket.openUploadStream(mp3Filename, {
        contentType: "audio/mpeg",
        metadata: {
          tenantId,
          workspaceId: call.workspaceId || null,
          callId: call._id,
          leadId: call.leadId,
          agentId: call.agentId,
          mimeType: "audio/mpeg",
          isConverted: true,
          originalFileId,
          duration: convResult.duration,
          expiresAt,
        },
      })

      const mp3ReadStream = fs.createReadStream(tempOutputPath)
      await new Promise((resolve, reject) => {
        mp3ReadStream.pipe(mp3UploadStream)
        mp3UploadStream.on("finish", resolve)
        mp3UploadStream.on("error", reject)
        mp3ReadStream.on("error", reject)
      })

      call.recording.mp3FileId = mp3UploadStream.id
      call.recording.mp3SizeBytes = convResult.sizeBytes
      call.recording.mp3Sha256 = convResult.sha256
      call.recording.conversionStatus = "completed"
      call.recording.duration = convResult.duration || duration
      call.recording.format = "mp3"
      call.recording.codec = "mp3"
    }


    // 3b. Upload to ImageKit if configured (GridFS remains primary/fallback if ImageKit rejects large files)
    let imagekitOrigSuccess = false
    let imagekitMp3Success = false
    if (mediaStorage.isImageKitConfigured()) {
      const ikMaxFileMb = parseInt(process.env.IMAGEKIT_MAX_FILE_MB, 10) || 0

      try {
        if (ikMaxFileMb > 0 && bytesWritten > ikMaxFileMb * 1024 * 1024) {
          console.warn(
            `[RecordingStorage] Skipping ImageKit original upload for call ${call._id}: ${bytesWritten} bytes exceeds IMAGEKIT_MAX_FILE_MB=${ikMaxFileMb}. GridFS remains intact.`
          )
        } else {
          const origExt = probe.format || "bin"
          const origResult = await mediaStorage.uploadFile({
            file: fs.createReadStream(tempInputPath),
            fileName: `call_${call._id}_orig.${origExt}`,
            tenantId,
            category: "recordings",
            mimeType: cleanMime,
            sizeBytes: bytesWritten,
            tags: ["recording", "original", String(call._id)],
            customMetadata: {
              callId: String(call._id),
              tenantId,
              duration: String(duration),
              codec: probe.codec || "unknown",
            },
          })

          call.recording.imagekitFileId = origResult.fileId
          call.recording.imagekitUrl = origResult.url
          call.recording.imagekitPath = origResult.filePath
          imagekitOrigSuccess = true

          if (probe.isMp3) {
            call.recording.imagekitMp3FileId = origResult.fileId
            call.recording.imagekitMp3Url = origResult.url
            imagekitMp3Success = true
          }
        }
      } catch (ikOrigErr) {
        console.warn(
          `[RecordingStorage] ImageKit original upload notice for call ${call._id} (GridFS intact):`,
          ikOrigErr.message
        )
      }

      if (!probe.isMp3 && tempOutputPath && fs.existsSync(tempOutputPath)) {
        try {
          const mp3Size = call.recording.mp3SizeBytes || fs.statSync(tempOutputPath).size
          if (ikMaxFileMb > 0 && mp3Size > ikMaxFileMb * 1024 * 1024) {
            console.warn(
              `[RecordingStorage] Skipping ImageKit MP3 upload for call ${call._id}: ${mp3Size} bytes exceeds IMAGEKIT_MAX_FILE_MB=${ikMaxFileMb}. GridFS remains intact.`
            )
          } else {
            const mp3Result = await mediaStorage.uploadFile({
              file: fs.createReadStream(tempOutputPath),
              fileName: `call_${call._id}.mp3`,
              tenantId,
              category: "recordings",
              mimeType: "audio/mpeg",
              sizeBytes: mp3Size,
              tags: ["recording", "mp3", String(call._id)],
              customMetadata: {
                callId: String(call._id),
                tenantId,
                duration: String(call.recording.duration),
                isConverted: "true",
              },
            })

            call.recording.imagekitMp3FileId = mp3Result.fileId
            call.recording.imagekitMp3Url = mp3Result.url
            imagekitMp3Success = true
          }
        } catch (ikMp3Err) {
          console.warn(
            `[RecordingStorage] ImageKit MP3 upload notice for call ${call._id} (GridFS intact):`,
            ikMp3Err.message
          )
        }
      }
    }

    const hasImageKitSuccess = Boolean(
      (imagekitOrigSuccess || imagekitMp3Success) &&
      (call.recording.imagekitUrl || call.recording.imagekitMp3Url)
    )
    call.recording.provider = hasImageKitSuccess ? "imagekit" : "gridfs"

    // 4. Update compatible metadata for frontend
    call.metadata = call.metadata || {}
    call.metadata.recordingUrl = `/api/calls/${call._id}/recording`
    call.metadata.recordingMp3Url = `/api/calls/${call._id}/recording?format=mp3`
    call.metadata.recordingMimeType = "audio/mpeg"
    call.metadata.recordingSha256 = call.recording.mp3Sha256 || computedSha256
    call.metadata.recordingSizeBytes = call.recording.mp3SizeBytes || bytesWritten
    call.metadata.recordingUploadedAt = Date.now()
    call.metadata.duration = call.recording.duration
    call.hasRecording = true

    call.markModified("metadata")
    call.markModified("recording")
    await persistCallRecordingUpdate(call)

    // Auto-delete temporary GridFS files once ImageKit upload & URLs are durably persisted on Call
    if (hasImageKitSuccess) {
      const gridIdsToDelete = new Set()
      if (originalFileId) gridIdsToDelete.add(String(originalFileId))
      if (call.recording?.mp3FileId) gridIdsToDelete.add(String(call.recording.mp3FileId))

      for (const gridIdStr of gridIdsToDelete) {
        if (mongoose.Types.ObjectId.isValid(gridIdStr)) {
          await bucket.delete(new mongoose.Types.ObjectId(gridIdStr)).catch((delErr) => {
            console.warn(
              `[RecordingStorage] Non-fatal GridFS temp cleanup notice for ${gridIdStr}:`,
              delErr.message
            )
          })
        }
      }

      call.recording.fileId = null
      call.recording.mp3FileId = null
      call.markModified("recording")
      await persistCallRecordingUpdate(call)
    }

    return {
      conversionStatus: call.recording.conversionStatus,
      duration: call.recording.duration,
      mp3FileId: call.recording.mp3FileId || null,
      imagekitUrl: call.recording.imagekitUrl || null,
      imagekitMp3Url: call.recording.imagekitMp3Url || null,
      sizeBytes: call.recording.mp3SizeBytes || bytesWritten,
    }
  } finally {
    // Safe cleanup of all temporary files
    if (fs.existsSync(tempInputPath)) {
      try {
        fs.unlinkSync(tempInputPath)
      } catch (_) {}
    }
    if (tempOutputPath && fs.existsSync(tempOutputPath)) {
      try {
        fs.unlinkSync(tempOutputPath)
      } catch (_) {}
    }
  }
}

/**
 * Streams audio upload directly into GridFS without in-memory buffering.
 * Automatically runs server-side MP3 conversion and duration extraction.
 */
async function streamUpload({
  callId,
  tenantId,
  user,
  readStream: inputReadStream,
  stream: inputStream,
  mimeType = "audio/mp4",
  filename = null,
  contentLength = 0,
  expectedSha256 = null,
  retentionDays = DEFAULT_RETENTION_DAYS,
  allowUnmatchedReview = false,
  allowOverwrite = false,
  workspaceId = null,
  uploadTaskId = null,
  asyncPostProcess = true,
}) {
  // Validate eligibility before reading any audio stream
  const readStream = inputReadStream || inputStream
  const { call } = await validateUploadEligibility({ callId, tenantId, user, allowUnmatchedReview })

  // Clean and validate mimeType
  const cleanMime = (mimeType || "audio/mp4").split(";")[0].trim().toLowerCase()
  if (!ALLOWED_MIME_TYPES.has(cleanMime)) {
    const err = new Error(`Unsupported audio format: ${cleanMime}. Allowed formats: MP4, M4A, AAC, MP3, AMR, WAV, 3GP`)
    err.statusCode = 415
    throw err
  }

  if (contentLength && contentLength > MAX_UPLOAD_BYTES) {
    const err = new Error(`Recording exceeds maximum upload limit of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB`)
    err.statusCode = 413
    throw err
  }

  // Idempotency: If this call already has a stored recording, return existing without duplication (unless allowOverwrite is requested)
  if (!allowOverwrite && call.recording && call.recording.status === "stored") {
    const existingFile = call.recording.fileId
      ? await getBucket().find({ _id: call.recording.fileId, "metadata.tenantId": tenantId }).next()
      : null
    const existingOnImageKit = Boolean(
      call.recording.provider === "imagekit" &&
      (call.recording.imagekitUrl || call.recording.imagekitMp3Url || call.recording.imagekitFileId)
    )
    if (existingFile || existingOnImageKit) {
      const normalizedExpected = expectedSha256 ? expectedSha256.trim().toLowerCase() : ""
      const knownHashes = [
        call.recording.sha256,
        call.recording.mp3Sha256,
        call.metadata?.recordingSha256,
        existingFile?.metadata?.sha256,
      ]
        .filter(Boolean)
        .map((h) => String(h).trim().toLowerCase())

      if (!normalizedExpected || knownHashes.includes(normalizedExpected)) {
        return {
          success: true,
          message: "Recording already uploaded (idempotent submission)",
          fileId: existingFile ? existingFile._id : null,
          imagekitFileId: call.recording.imagekitMp3FileId || call.recording.imagekitFileId || null,
          recordingUrl: `/api/calls/${call._id}/recording`,
          remoteRecordingUrl: `/api/calls/${call._id}/recording`,
          sizeBytes: call.recording.mp3SizeBytes || existingFile?.length || call.recording.sizeBytes || 0,
          sha256: call.recording.sha256 || call.recording.mp3Sha256 || existingFile?.metadata?.sha256 || call.metadata?.recordingSha256,
          status: "stored",
          duration: call.recording.duration || 0,
          expiresAt: existingFile?.metadata?.expiresAt || call.recording.expiresAt,
          isDuplicate: true,
        }
      }
    }
  }

  const bucket = getBucket()
  await ensureGridFSIndexes()

  const activeTaskId = uploadTaskId || call.recording?.uploadTaskId || `upload_${call._id}_${Date.now()}`
  const wasAlreadyStored = Boolean(call.recording?.status === "stored" && call.recording?.fileId)
  if (!wasAlreadyStored) {
    const uploadNow = new Date()
    call.recording = call.recording || {}
    call.recording.status = "uploading"
    call.recording.uploadTaskId = activeTaskId
    call.recording.uploadState = "uploading"
    call.recording.sourceAvailable = true
    call.recording.uploadStartedAt = call.recording.uploadStartedAt || uploadNow
    call.recording.uploadUpdatedAt = uploadNow
    call.recording.failureReason = null
    call.recording.isPermanentFailure = false
    await Call.updateOne(
      { _id: call._id, tenantId, "recording.status": { $nin: ["stored", "ready", "skipped_dnr", "expired"] } },
      {
        $set: {
          "recording.status": "uploading",
          "recording.uploadTaskId": activeTaskId,
          "recording.uploadState": "uploading",
          "recording.sourceAvailable": true,
          "recording.uploadStartedAt": call.recording.uploadStartedAt,
          "recording.uploadUpdatedAt": uploadNow,
          "recording.failureReason": null,
          "recording.isPermanentFailure": false,
        },
      },
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})
  }

  const safeFilename = filename || `call_${call._id}_${Date.now()}.m4a`
  const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000)

  // Open upload stream to GridFS for original audio
  const uploadStream = bucket.openUploadStream(safeFilename, {
    contentType: cleanMime,
    metadata: {
      tenantId,
      workspaceId: call.workspaceId || workspaceId || null,
      callId: call._id,
      leadId: call.leadId,
      agentId: call.agentId,
      mimeType: cleanMime,
      retentionDays,
      expiresAt,
      uploadedBy: user?._id || call.agentId,
    },
  })

  const hash = crypto.createHash("sha256")
  let bytesWritten = 0

  return new Promise((resolve, reject) => {
    let aborted = false

    const cleanupAndReject = async (err) => {
      if (aborted) return
      aborted = true
      try {
        uploadStream.destroy()
        await bucket.delete(uploadStream.id).catch(() => {})
      } catch (_) {}
      if (!wasAlreadyStored) {
        await Call.updateOne(
          { _id: call._id, tenantId, "recording.status": { $nin: ["stored", "ready", "skipped_dnr", "expired"] } },
          {
            $set: {
              hasRecording: false,
              "recording.status": "failed",
              "recording.uploadState": "failed",
              "recording.failureReason": err && err.message ? String(err.message).slice(0, 300) : "Upload failed",
              "recording.isPermanentFailure": Boolean(
                err?.isPermanentFailure || err?.statusCode === 413 || err?.statusCode === 415,
              ),
              "recording.uploadUpdatedAt": new Date(),
            },
          },
        )
          .setOptions({ skipTenantFilter: true })
          .catch(() => {})
      }
      reject(err)
    }

    readStream.on("data", (chunk) => {
      if (aborted) return
      bytesWritten += chunk.length
      if (bytesWritten > MAX_UPLOAD_BYTES) {
        const err = new Error(`Upload aborted: File exceeded ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB limit`)
        err.statusCode = 413
        return cleanupAndReject(err)
      }
      hash.update(chunk)
    })

    readStream.on("error", (err) => {
      cleanupAndReject(err)
    })

    uploadStream.on("error", (err) => {
      cleanupAndReject(err)
    })

    uploadStream.on("finish", async () => {
      if (aborted) return
      try {
        const computedSha256 = hash.digest("hex")

        // Verify SHA-256 integrity if client provided header
        if (expectedSha256 && expectedSha256.trim().toLowerCase() !== computedSha256.toLowerCase()) {
          const err = new Error("SHA-256 integrity mismatch. File was corrupted during transmission.")
          err.statusCode = 400
          return cleanupAndReject(err)
        }

        // Update original file metadata in recordings.files
        const db = mongoose.connection.db
        await db.collection("recordings.files").updateOne(
          { _id: uploadStream.id },
          { $set: { "metadata.sha256": computedSha256, "metadata.bytes": bytesWritten } }
        )

        const previousFileId = call.recording?.fileId
        const previousMp3FileId = call.recording?.mp3FileId
        const previousImagekitFileId = call.recording?.imagekitFileId || null
        const previousImagekitMp3FileId = call.recording?.imagekitMp3FileId || null
        const isOverwrite = Boolean(
          (previousFileId && previousFileId.toString() !== uploadStream.id.toString()) ||
          previousImagekitFileId ||
          previousImagekitMp3FileId
        )
        const uploadedAt = new Date()

        // Immediately mark recording as stored & playable in GridFS so HTTP uploads return promptly
        call.hasRecording = true
        call.recording = {
          ...(call.recording?.toObject ? call.recording.toObject() : call.recording || {}),
          fileId: uploadStream.id,
          sizeBytes: bytesWritten,
          sha256: computedSha256,
          status: "stored",
          provider: "gridfs",
          uploadTaskId: activeTaskId,
          uploadState: "completed",
          sourceAvailable: true,
          failureReason: null,
          isPermanentFailure: false,
          uploadUpdatedAt: uploadedAt,
          expiresAt,
          conversionStatus: "processing",
          ...(isOverwrite
            ? {
                mp3FileId: null,
                mp3SizeBytes: 0,
                mp3Sha256: null,
                imagekitFileId: null,
                imagekitUrl: null,
                imagekitPath: null,
                imagekitMp3FileId: null,
                imagekitMp3Url: null,
              }
            : {}),
        }
        call.metadata = call.metadata || {}
        call.metadata.recordingUrl = `/api/calls/${call._id}/recording`
        call.metadata.recordingMp3Url = `/api/calls/${call._id}/recording?format=mp3`
        call.metadata.recordingMimeType = cleanMime
        call.metadata.recordingSha256 = computedSha256
        call.metadata.recordingSizeBytes = bytesWritten
        call.metadata.recordingUploadedAt = uploadedAt.getTime()
        call.markModified("metadata")
        call.markModified("recording")
        await persistCallRecordingUpdate(call)

        // Safely clean up previous storage chunks & ImageKit assets if overwriting
        if (isOverwrite) {
          if (previousFileId) {
            await bucket.delete(previousFileId).catch(() => {})
          }
          if (previousMp3FileId && previousMp3FileId.toString() !== uploadStream.id.toString() && previousMp3FileId.toString() !== previousFileId?.toString()) {
            await bucket.delete(previousMp3FileId).catch(() => {})
          }
          if (typeof mediaStorage.isImageKitConfigured === "function" && mediaStorage.isImageKitConfigured()) {
            if (previousImagekitFileId) {
              await mediaStorage.deleteFile(previousImagekitFileId, tenantId).catch(() => {})
            }
            if (previousImagekitMp3FileId && previousImagekitMp3FileId !== previousImagekitFileId) {
              await mediaStorage.deleteFile(previousImagekitMp3FileId, tenantId).catch(() => {})
            }
          }
        }

        const runPostProcessing = async () => {
          let conversionResult = null
          try {
            if (!mongoose.connection || mongoose.connection.readyState !== 1) return null
            conversionResult = await audioConverter.runDeduplicatedConversion(`convert_${call._id}`, async () => {
              if (!mongoose.connection || mongoose.connection.readyState !== 1) return null
              const targetCall = asyncPostProcess
                ? await Call.findById(call._id).setOptions({ skipTenantFilter: true })
                : call
              if (!targetCall) return null
              return await processAndConvertGridFSRecording({
                call: targetCall,
                bucket,
                originalFileId: uploadStream.id,
                tenantId,
                cleanMime,
                bytesWritten,
                computedSha256,
                expiresAt,
              })
            })
          } catch (convErr) {
            if (mongoose.connection && mongoose.connection.readyState === 1) {
              console.warn("[RecordingStorage] Post-upload conversion warning:", convErr.message)
              await Call.updateOne(
                { _id: call._id, tenantId },
                {
                  $set: {
                    hasRecording: true,
                    "recording.fileId": uploadStream.id,
                    "recording.sizeBytes": bytesWritten,
                    "recording.sha256": computedSha256,
                    "recording.status": "stored",
                    "recording.provider": "gridfs",
                    "recording.conversionStatus": "failed",
                    "recording.uploadUpdatedAt": new Date(),
                  },
                }
              )
                .setOptions({ skipTenantFilter: true })
                .catch(() => {})
              call.recording.conversionStatus = "failed"
            }
          }

          // Phase 3: Safely enqueue AI Call Intelligence job STRICTLY AFTER storage upload & Call DB commit
          if (mongoose.connection && mongoose.connection.readyState === 1) {
            try {
              const freshCall = await Call.findById(call._id).setOptions({ skipTenantFilter: true })
              const committedUrl =
                freshCall?.recording?.imagekitMp3Url ||
                freshCall?.recording?.imagekitUrl ||
                freshCall?.recording?.url ||
                freshCall?.metadata?.recordingUrl ||
                freshCall?.recordingUrl ||
                null
              const committedFileId = freshCall?.recording?.mp3FileId || freshCall?.recording?.fileId || freshCall?.recordingFileId || null
              const committedSize =
                Number(freshCall?.recording?.mp3SizeBytes || freshCall?.recording?.sizeBytes || freshCall?.metadata?.recordingSizeBytes || 0) || 0

              const isRecordingCommitted = Boolean(
                freshCall &&
                freshCall.hasRecording &&
                freshCall.recording?.status === "stored" &&
                (committedUrl || committedFileId) &&
                committedSize > 0
              )

              if (isRecordingCommitted) {
                const { enqueueCallIntelligenceJob } = require("./aiCallProcessingPipeline")
                const enqueueRes = await enqueueCallIntelligenceJob({ callId: freshCall._id, tenantId }).catch((e) => {
                  console.warn("[RecordingStorage] AI intelligence enqueue notice:", e.message)
                  return null
                })

                // Wake the embedded worker immediately (matching manual analyze/retry flow)
                if (enqueueRes?.enqueued && process.env.DISABLE_EMBEDDED_WORKER !== "true" && process.env.NODE_ENV !== "test") {
                  try {
                    const worker = require("../worker")
                    if (typeof worker.wakeWorker === "function") {
                      setImmediate(() => worker.wakeWorker())
                    }
                  } catch (_) {}
                }
              } else {
                console.warn(
                  `[RecordingStorage] Skipping AI enqueue for call ${call._id}: recording storage URL/fileId or size not committed yet.`
                )
              }
            } catch (_) {}
          }

          return conversionResult
        }

        // Audit log recording upload
        if (audit && typeof audit.log === "function") {
          audit.log({
            tenantId,
            action: "recording.upload",
            category: "recordings",
            entity: "Call",
            entityId: call._id,
            summary: `Uploaded call recording (${bytesWritten} bytes)`,
            actor: user || { _id: call.agentId, name: "Mobile Agent", role: "agent" },
            target: { type: "Call", id: call._id },
            details: {
              fileId: uploadStream.id,
              bytes: bytesWritten,
              sha256: computedSha256,
              duration: call.recording?.duration || 0,
              conversionStatus: call.recording?.conversionStatus,
              leadId: call.leadId,
              expiresAt,
            },
          }).catch(() => {})
        }

        const callKey = String(call._id)
        if (!asyncPostProcess) {
          const conversionResult = await runPostProcessing()
          const result = {
            success: true,
            message: "Recording uploaded and stored successfully",
            fileId: uploadStream.id,
            mp3FileId: call.recording?.mp3FileId || uploadStream.id,
            recordingUrl: `/api/calls/${call._id}/recording`,
            remoteRecordingUrl: `/api/calls/${call._id}/recording`,
            sizeBytes: call.recording?.mp3SizeBytes || bytesWritten,
            sha256: call.recording?.mp3Sha256 || computedSha256,
            duration: call.recording?.duration || 0,
            status: "stored",
            conversionStatus: conversionResult?.conversionStatus || call.recording?.conversionStatus || "completed",
            expiresAt,
            isDuplicate: false,
          }
          resolve(result)
          return
        }

        const postPromise = new Promise((resolveBg) => {
          setImmediate(async () => {
            try {
              const res = await runPostProcessing()
              resolveBg(res)
            } catch (bgErr) {
              if (mongoose.connection && mongoose.connection.readyState === 1) {
                console.warn(`[RecordingStorage] Background post-processing notice for call ${callKey}:`, bgErr?.message || bgErr)
              }
              resolveBg(null)
            } finally {
              if (activePostProcessingTasks.get(callKey) === postPromise) {
                activePostProcessingTasks.delete(callKey)
              }
            }
          })
        })
        activePostProcessingTasks.set(callKey, postPromise)

        const result = {
          success: true,
          message: "Recording uploaded and stored successfully",
          fileId: uploadStream.id,
          mp3FileId: uploadStream.id,
          recordingUrl: `/api/calls/${call._id}/recording`,
          remoteRecordingUrl: `/api/calls/${call._id}/recording`,
          sizeBytes: bytesWritten,
          sha256: computedSha256,
          duration: call.recording?.duration || 0,
          status: "stored",
          conversionStatus: call.recording?.conversionStatus || "processing",
          expiresAt,
          isDuplicate: false,
        }
        Object.defineProperty(result, "postProcessingPromise", {
          value: postPromise,
          enumerable: false,
          configurable: true,
        })
        resolve(result)
      } catch (err) {
        cleanupAndReject(err)
      }
    })

    readStream.pipe(uploadStream)
  })
}

/**
 * Handles secure streaming playback from GridFS with HTTP Range support.
 * Serves converted MP3 (audio/mpeg) by default for guaranteed cross-browser compatibility.
 */
/**
 * Streams audio from a remote URL (such as ImageKit CDN) with HTTP Range support for seeking.
 */
function streamFromRemoteUrl({ url, rangeHeader, res, mimeType, expectedSize, auditDetails }) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url)
    const clientModule = parsedUrl.protocol === "https:" ? require("https") : require("http")

    const headers = {}
    if (rangeHeader) {
      headers["Range"] = rangeHeader
    }

    const request = clientModule.get(url, { headers }, (remoteRes) => {
      // Follow 3xx redirect if any
      if (remoteRes.statusCode >= 300 && remoteRes.statusCode < 400 && remoteRes.headers.location) {
        return streamFromRemoteUrl({
          url: remoteRes.headers.location,
          rangeHeader,
          res,
          mimeType,
          expectedSize,
          auditDetails,
        }).then(resolve).catch(reject)
      }

      if (remoteRes.statusCode >= 400) {
        return reject(new Error(`Remote storage returned HTTP status ${remoteRes.statusCode}`))
      }

      const statusCode = remoteRes.statusCode || 200
      const responseHeaders = {
        "Content-Type": remoteRes.headers["content-type"] || mimeType || "audio/mpeg",
        "Accept-Ranges": "bytes",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": "private, no-transform, max-age=3600",
      }

      if (remoteRes.headers["content-length"]) {
        responseHeaders["Content-Length"] = remoteRes.headers["content-length"]
      } else if (expectedSize && statusCode === 200) {
        responseHeaders["Content-Length"] = expectedSize
      }

      if (remoteRes.headers["content-range"]) {
        responseHeaders["Content-Range"] = remoteRes.headers["content-range"]
      }

      // Audit playback action
      if (audit && typeof audit.log === "function" && auditDetails) {
        audit.log({
          tenantId: auditDetails.tenantId,
          action: "recording.listen",
          category: "recordings",
          entity: "Call",
          entityId: auditDetails.callId,
          actor: auditDetails.user || { _id: "system", name: "Authenticated User", role: "agent" },
          target: { type: "Call", id: auditDetails.callId },
          details: {
            storageProvider: "imagekit",
            range: rangeHeader || "all",
          },
        }).catch(() => {})
      }

      res.writeHead(statusCode, responseHeaders)
      remoteRes.pipe(res)
      remoteRes.on("end", resolve)
      remoteRes.on("error", (err) => {
        if (!res.headersSent) {
          res.status(500).json({ success: false, error: "Remote streaming error" })
        } else {
          res.destroy(err)
        }
        reject(err)
      })
      res.on("close", () => {
        try {
          remoteRes.destroy()
          request.destroy()
        } catch (_) {}
      })
    })

    request.on("error", reject)
  })
}

async function streamPlayback({ callId, tenantId, user, rangeHeader, res, query = {} }) {
  if (!callId) {
    return res.status(400).json({ success: false, error: "Call ID parameter is required" })
  }

  const trimmedCallId = (callId || "").toString().trim()
  const isObjectId = mongoose.Types.ObjectId.isValid(trimmedCallId)

  // 1. Fetch Call with tenant & workspace isolation (support clientCallId UUID or _id)
  const { applyWorkspaceScope } = require("../middleware/tenantContext")
  const isSuperAdmin = user && user.role === "super_admin"
  const callQuery = {
    $or: [
      { clientCallId: trimmedCallId },
      ...(isObjectId ? [{ _id: trimmedCallId }] : [])
    ]
  }
  if (!isSuperAdmin) {
    if (!tenantId) {
      return res.status(401).json({ success: false, error: "Tenant context required", code: "TENANT_REQUIRED" })
    }
    callQuery.tenantId = tenantId
  }
  applyWorkspaceScope(callQuery)

  const call = await Call.findOne(callQuery)

  if (!call) {
    return res.status(404).json({
      success: false,
      error: "Call record not found",
      code: "CALL_NOT_FOUND",
    })
  }

  const effectiveTenantId = isSuperAdmin ? (call.tenantId || tenantId) : tenantId

  // 2. RBAC & ownership check
  const isPrivileged = user && (user.role === "account_admin" || user.role === "super_admin")
  const currentUserId = (user?._id || user?.id || "").toString()
  const isCallAgent = call.agentId && currentUserId && (call.agentId.toString() === currentUserId)
  if (!isPrivileged && user && !isCallAgent) {
    const { checkDirectObjectAccess } = require("../utils/rbacScope")
    const access = await checkDirectObjectAccess(user, call, "calls", "view")
    if (!access.allowed) {
      return res.status(403).json({
        success: false,
        error: "Forbidden: You do not have permission to access this recording",
        code: "FORBIDDEN_RECORDING_ACCESS",
      })
    }
  }

  // 3. Expiration / Purged check
  if (call.recording && (call.recording.status === "expired" || call.recording.status === "purged")) {
    return res.status(410).json({
      success: false,
      error: "Recording has expired and was purged per retention policy",
      code: "RECORDING_PURGED",
      status: "expired",
    })
  }

  // 4. Server-Side DNR Enforcement during playback
  if (call.leadId) {
    const lead = await Lead.findOne({ _id: call.leadId, tenantId: effectiveTenantId }).setOptions({ skipTenantFilter: true }).lean()
    const privacyService = require("./privacyService")
    const privacyCheck = await privacyService.evaluateRecordingEligibility({
      tenantId: effectiveTenantId,
      lead,
      phoneNumber: call.number,
    })
    if (!privacyCheck.allowed && privacyCheck.reason?.startsWith("RECORDING_FORBIDDEN_DNR")) {
      return res.status(403).json({
        success: false,
        error: "Playback forbidden: This contact is restricted by Do-Not-Record compliance policy",
        code: privacyCheck.reason || "RECORDING_FORBIDDEN_DNR",
      })
    }
  }

  const bucket = getBucket()
  let fileToStream = null
  let mimeType = "audio/mpeg"

  // 5a. Check if ImageKit storage is available for this call
  const wantsOriginal = query && query.format === "original"
  const wantsSignedUrl = query && (query.signedUrl === "true" || query.redirect === "true")

  const imagekitTargetUrl = wantsOriginal
    ? (call.recording?.imagekitUrl || call.recording?.imagekitMp3Url)
    : (call.recording?.imagekitMp3Url || call.recording?.imagekitUrl)

  if (imagekitTargetUrl && mediaStorage.isImageKitConfigured()) {
    if (wantsSignedUrl) {
      const signedUrl = mediaStorage.generatePrivateFileUrl({
        url: imagekitTargetUrl,
        expireSeconds: 300,
      })
      if (query.redirect === "true") {
        return res.redirect(302, signedUrl)
      }
      return res.status(200).json({
        success: true,
        url: signedUrl,
        duration: call.recording?.duration || 0,
        format: "mp3",
      })
    }

    try {
      const signedStreamUrl = mediaStorage.generatePrivateFileUrl({
        url: imagekitTargetUrl,
        expireSeconds: 300,
      })
      await streamFromRemoteUrl({
        url: signedStreamUrl,
        rangeHeader,
        res,
        mimeType: wantsOriginal ? (call.recording?.format || "audio/mp4") : "audio/mpeg",
        expectedSize: wantsOriginal ? call.recording?.sizeBytes : (call.recording?.mp3SizeBytes || call.recording?.sizeBytes),
        auditDetails: { tenantId: effectiveTenantId, callId: call._id, user },
      })
      return
    } catch (ikStreamErr) {
      console.warn(`[RecordingStorage Playback] ImageKit stream notice for call ${call._id}: ${ikStreamErr.message}. Falling back to GridFS.`)
    }
  }


  // 5b. GridFS file selection (MP3 vs original source) with safe legacy fallback when metadata.tenantId is missing
  const toGridFsId = (id) => {
    if (!id) return null
    if (id instanceof mongoose.Types.ObjectId) return id
    return mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null
  }

  const resolveOwnedRecordingFile = async (targetFileId) => {
    if (!targetFileId) return null
    const tagged = await bucket.find({ _id: targetFileId, "metadata.tenantId": effectiveTenantId }).next()
    if (tagged) return tagged

    const untagged = await bucket.find({ _id: targetFileId }).next()
    if (!untagged) return null

    if (untagged.metadata?.tenantId) {
      if (String(untagged.metadata.tenantId).trim() !== String(effectiveTenantId).trim()) {
        console.warn(`[RecordingStorage Security] Blocked cross-tenant GridFS recording ${targetFileId}: file tenant=${untagged.metadata.tenantId}, caller=${effectiveTenantId}`)
        return null
      }
      return untagged
    }

    // Legacy file missing metadata.tenantId: verify unambiguous ownership via parent Call records
    const matchingCalls = await Call.find({
      $or: [
        { "recording.fileId": targetFileId },
        { "recording.mp3FileId": targetFileId },
        { "metadata.fileId": targetFileId.toString() },
      ],
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id tenantId workspaceId")
      .lean()

    if (!matchingCalls || matchingCalls.length === 0) {
      console.warn(`[RecordingStorage Security] Orphaned legacy GridFS recording ${targetFileId} (missing metadata.tenantId and no parent Call). Failing closed.`)
      return null
    }
    const ownerTenants = [...new Set(matchingCalls.map((c) => String(c.tenantId || "").trim()).filter(Boolean))]
    if (ownerTenants.length !== 1 || ownerTenants[0] !== String(effectiveTenantId).trim()) {
      console.warn(`[RecordingStorage Security] Ambiguous/foreign legacy GridFS recording ${targetFileId}. Failing closed.`)
      return null
    }
    if (call.workspaceId) {
      const wsMismatch = matchingCalls.some((c) => c.workspaceId && String(c.workspaceId) !== String(call.workspaceId))
      if (wsMismatch) {
        console.warn(`[RecordingStorage Security] Workspace mismatch on legacy GridFS recording ${targetFileId}. Failing closed.`)
        return null
      }
    }
    return untagged
  }

  const origFileId = toGridFsId(call.recording?.fileId)
  const mp3FileId = toGridFsId(call.recording?.mp3FileId)

  if (wantsOriginal && origFileId) {
    // Client explicitly asked for original unconverted format (e.g. download)
    try {
      fileToStream = await resolveOwnedRecordingFile(origFileId)
      if (fileToStream) {
        mimeType = fileToStream.contentType || fileToStream.metadata?.mimeType || "audio/m4a"
      }
    } catch (_) {}
  } else if (mp3FileId) {
    // Converted MP3 is available
    try {
      fileToStream = await resolveOwnedRecordingFile(mp3FileId)
      if (fileToStream) mimeType = "audio/mpeg"
    } catch (_) {}
  }

  // If MP3 file not found or not yet converted, check original file in GridFS
  if (!fileToStream && origFileId) {
    try {
      const origFile = await resolveOwnedRecordingFile(origFileId)
      if (origFile && origFile.length > 0) {
        // Verify genuine MP3 format before assuming no conversion is needed
        const isKnownNonMp3 = ["wav", "amr", "webm", "opus", "pcm_mulaw", "pcm_s16le"].includes(call.recording?.codec) ||
                              ["wav", "amr", "webm", "ogg"].includes(call.recording?.format)
        const isAlreadyMp3 = !isKnownNonMp3 &&
          (call.recording?.codec === "mp3" || call.recording?.format === "mp3" ||
           ((origFile.contentType === "audio/mpeg" || origFile.contentType === "audio/mp3") && origFile.filename?.toLowerCase().endsWith(".mp3")))
        if (isAlreadyMp3) {
          fileToStream = origFile
          mimeType = "audio/mpeg"
          call.recording.mp3FileId = origFile._id
          call.recording.conversionStatus = "not_needed"
          await call.save().catch(() => {})
        } else {
          // Perform on-the-fly conversion with de-duplication
          let convertedMp3 = null
          try {
            await audioConverter.runDeduplicatedConversion(`convert_${call._id}`, async () => {
              await processAndConvertGridFSRecording({
                call,
                bucket,
                originalFileId: origFile._id,
                tenantId: effectiveTenantId,
                cleanMime: origFile.contentType || "audio/mp4",
                bytesWritten: origFile.length,
                computedSha256: origFile.metadata?.sha256 || call.recording.sha256,
                expiresAt: origFile.metadata?.expiresAt || call.recording.expiresAt,
              })
            })
            // Re-fetch converted MP3
            const updatedMp3Id = toGridFsId(call.recording?.mp3FileId)
            if (updatedMp3Id) {
              convertedMp3 = await resolveOwnedRecordingFile(updatedMp3Id)
            }
          } catch (convErr) {
            console.warn(`[RecordingStorage] On-the-fly conversion notice for call ${call._id}:`, convErr.message)
          }

          if (convertedMp3) {
            fileToStream = convertedMp3
            mimeType = "audio/mpeg"
          } else {
            // Fall back to original file if conversion was not completed (e.g. test dummy payloads)
            fileToStream = origFile
            mimeType = origFile.contentType || origFile.metadata?.mimeType || "audio/mp4"
          }
        }
      }
    } catch (lookupErr) {
      console.warn("[RecordingStorage Playback] GridFS lookup error:", lookupErr.message)
    }
  }

  // 6. Serve from GridFS
  if (fileToStream && fileToStream.length > 0) {
    // Verify that binary chunks physically exist in GridFS before sending headers / Content-Length
    const chunksColl = bucket.s.db.collection(`${bucket.s.options.bucketName || "recordings"}.chunks`)
    const chunkDoc = await chunksColl.findOne({ files_id: fileToStream._id }, { projection: { _id: 1 } })

    if (!chunkDoc) {
      // If the selected file (e.g. mp3) is missing chunks, attempt fallback to original file if it has chunks
      const alternateId = fileToStream._id.toString() === mp3FileId?.toString() ? origFileId : mp3FileId
      if (alternateId) {
        const altFile = await resolveOwnedRecordingFile(alternateId)
        if (altFile && altFile.length > 0) {
          const altChunkDoc = await chunksColl.findOne({ files_id: altFile._id }, { projection: { _id: 1 } })
          if (altChunkDoc) {
            fileToStream = altFile
            mimeType = altFile.contentType || altFile.metadata?.mimeType || "audio/mpeg"
          }
        }
      }
    }

    // Final verification: if no chunks exist, fail closed immediately with 404 rather than sending an incorrect Content-Length
    const hasFinalChunks = fileToStream ? await chunksColl.findOne({ files_id: fileToStream._id }, { projection: { _id: 1 } }) : null
    if (!hasFinalChunks) {
      console.warn(`[RecordingStorage Playback] Audio file ${fileToStream?._id} has zero binary chunks in GridFS. Returning 404.`)
      fileToStream = null
    }
  }

  if (fileToStream && fileToStream.length > 0) {
    const totalLength = fileToStream.length
    const rawMime = mimeType || fileToStream.contentType || fileToStream.metadata?.mimeType || "audio/mpeg"
    const streamMime = resolveAudioMimeType(fileToStream.filename, rawMime)

    // Audit playback action
    if (audit && typeof audit.log === "function") {
      audit.log({
        tenantId: effectiveTenantId,
        action: "recording.listen",
        category: "recordings",
        entity: "Call",
        entityId: call._id,
        summary: `Streamed playback for Call ${call._id} (${streamMime})`,
        actor: user,
        target: { type: "Call", id: call._id },
        details: { fileId: fileToStream._id, duration: call.duration },
      }).catch(() => {})
    }

    if (rangeHeader) {
      const parts = rangeHeader.replace(/bytes=/, "").split("-")
      const start = parseInt(parts[0], 10)
      const end = parts[1] ? parseInt(parts[1], 10) : totalLength - 1

      if (isNaN(start) || start < 0 || start >= totalLength || (parts[1] && end >= totalLength) || start > end) {
        res.setHeader("Content-Range", `bytes */${totalLength}`)
        return res.status(416).send("Requested Range Not Satisfiable")
      }

      const chunksize = end - start + 1
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${totalLength}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunksize,
        "Content-Type": streamMime,
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": "private, no-cache, no-transform, max-age=3600",
      })

      const downloadStream = bucket.openDownloadStream(fileToStream._id, {
        start,
        end: Math.min(end + 1, totalLength),
      })
      downloadStream.on("error", (streamErr) => {
        if (!res.headersSent) {
          res.status(500).json({ success: false, error: "Audio streaming error: " + streamErr.message })
        } else {
          res.destroy(streamErr)
        }
      })
      res.on("close", () => {
        downloadStream.destroy()
      })
      return downloadStream.pipe(res)
    } else {
      res.writeHead(200, {
        "Content-Length": totalLength,
        "Content-Type": streamMime,
        "Accept-Ranges": "bytes",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": "private, no-cache, no-transform, max-age=3600",
      })

      const downloadStream = bucket.openDownloadStream(fileToStream._id)
      downloadStream.on("error", (streamErr) => {
        if (!res.headersSent) {
          res.status(500).json({ success: false, error: "Audio streaming error: " + streamErr.message })
        } else {
          res.destroy(streamErr)
        }
      })
      res.on("close", () => {
        downloadStream.destroy()
      })
      return downloadStream.pipe(res)
    }
  }

  // 7. Backward Compatibility: Fallback to local filesystem if legacy file exists
  const rawPath = call.metadata?.recordingUrl || call.recordingUrl
  if (rawPath) {
    const safeTenantId = (effectiveTenantId || "default").replace(/[^a-zA-Z0-9_-]/g, "")
    const fileName = path.basename(rawPath)
    const baseUploadDir = path.resolve(__dirname, "../uploads/recordings")
    const resolvedPath = path.resolve(baseUploadDir, safeTenantId, fileName)

    if (resolvedPath.startsWith(baseUploadDir) && fs.existsSync(resolvedPath)) {
      const stats = fs.statSync(resolvedPath)
      if (stats.size > 0) {
        const mobileController = require("../controllers/mobileController")
        if (typeof mobileController.streamAudioFile === "function") {
          return mobileController.streamAudioFile(
            { headers: { range: rangeHeader } },
            res,
            resolvedPath,
            call.metadata?.recordingMimeType || "audio/mpeg"
          )
        }
      }
    }
  }

  // 7. Precise diagnostic return when audio bytes are unavailable
  if (call.recording?.fileId && call.recording.status === "stored") {
    return res.status(404).json({
      success: false,
      error: "Recording audio file not found in persistent storage",
      code: "GRIDFS_FILE_MISSING",
      status: "stored",
      reason: "storage_file_missing",
    })
  }

  if (call.hasRecording || call.recording?.status === "ready" || rawPath) {
    return res.status(404).json({
      success: false,
      error: "Audio recording is no longer available (legacy storage expired)",
      code: "LEGACY_FILE_EXPIRED",
      status: call.recording?.status || "ready",
      reason: "legacy_ephemeral_storage_expired",
    })
  }

  return res.status(404).json({
    success: false,
    error: "No audio recording available for this call",
    code: "NO_RECORDING_ATTACHED",
    status: call.recording?.status || "none",
  })
}

/**
 * Purges recordings older than retentionDays (default 30 days).
 * Completely deletes both original and converted GridFS files and chunks.
 */
async function purgeExpiredRecordings({ tenantId = null, retentionDays = DEFAULT_RETENTION_DAYS } = {}) {
  const bucket = getBucket()
  const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)
  const now = new Date()

  const callQuery = {
    "recording.status": "stored",
    $or: [
      { "recording.expiresAt": { $lte: now } },
      { startedAt: { $lte: cutoffDate } },
      { createdAt: { $lte: cutoffDate } },
    ],
  }
  if (tenantId && tenantId !== "__all__" && tenantId !== "__system__") {
    callQuery.tenantId = tenantId
  }

  const expiredCalls = await Call.find(callQuery)
    .setOptions({ skipTenantFilter: true })
    .select("_id tenantId recording")

  let purgedCount = 0
  const purgedFileIds = []

  const { runWithTenantContext } = require("../middleware/tenantContext")
  for (const call of expiredCalls) {
    if (!call.tenantId) continue
    await runWithTenantContext(
      {
        tenantId: call.tenantId,
        workspaceId: call.workspaceId || null,
        mode: call.workspaceId ? "single_workspace" : "standalone",
        isBackgroundJob: true,
      },
      async () => {
        const fileId = call.recording?.fileId
        const mp3FileId = call.recording?.mp3FileId
        const imagekitFileId = call.recording?.imagekitFileId || null
        const imagekitMp3FileId = call.recording?.imagekitMp3FileId || null

        if (fileId) {
          try {
            await bucket.delete(fileId)
            purgedFileIds.push(fileId.toString())
          } catch (err) {
            console.warn(`[Purge] Could not delete original GridFS file ${fileId}:`, err.message)
          }
        }

        if (mp3FileId && mp3FileId.toString() !== fileId?.toString()) {
          try {
            await bucket.delete(mp3FileId)
            purgedFileIds.push(mp3FileId.toString())
          } catch (err) {
            console.warn(`[Purge] Could not delete converted MP3 GridFS file ${mp3FileId}:`, err.message)
          }
        }

        if (typeof mediaStorage.isImageKitConfigured === "function" && mediaStorage.isImageKitConfigured()) {
          if (imagekitFileId) {
            try {
              await mediaStorage.deleteFile(imagekitFileId, call.tenantId)
              purgedFileIds.push(String(imagekitFileId))
            } catch (err) {
              console.warn(`[Purge] Could not delete ImageKit file ${imagekitFileId}:`, err.message)
            }
          }
          if (imagekitMp3FileId && imagekitMp3FileId !== imagekitFileId) {
            try {
              await mediaStorage.deleteFile(imagekitMp3FileId, call.tenantId)
              purgedFileIds.push(String(imagekitMp3FileId))
            } catch (err) {
              console.warn(`[Purge] Could not delete ImageKit MP3 file ${imagekitMp3FileId}:`, err.message)
            }
          }
        }

        call.hasRecording = false
        call.recording = {
          fileId: null,
          mp3FileId: null,
          imagekitFileId: null,
          imagekitUrl: null,
          imagekitPath: null,
          imagekitMp3FileId: null,
          imagekitMp3Url: null,
          sizeBytes: 0,
          mp3SizeBytes: 0,
          sha256: "",
          mp3Sha256: "",
          status: "expired",
          conversionStatus: "not_needed",
          expiresAt: null,
        }
        await call.save()
        purgedCount++
      }
    )
  }

  return {
    purgedCount,
    purgedFileIds,
    retentionDays,
    cutoffDate,
  }
}

/**
 * Verifies whether a legacy file is still present on local disk.
 * Returns diagnostic metadata without performing any database write or fabricating files.
 *
 * @param {Object} options
 * @param {string} options.callId - Target call ID
 * @param {string} options.tenantId - Tenant identifier
 */
async function checkLegacyRecordingAvailability({ callId, tenantId }) {
  if (!callId) {
    return { available: false, reason: "Call ID is required" }
  }
  const trimmedCallId = (callId || "").toString().trim()
  const isObjectId = mongoose.Types.ObjectId.isValid(trimmedCallId)
  const call = await Call.findOne({
    tenantId,
    $or: [
      { clientCallId: trimmedCallId },
      ...(isObjectId ? [{ _id: trimmedCallId }] : [])
    ]
  }).setOptions({ skipTenantFilter: true })

  if (!call) {
    return { available: false, reason: "Call record not found", code: "CALL_NOT_FOUND" }
  }

  const rawPath = call.metadata?.recordingUrl || call.recordingUrl
  if (!rawPath) {
    return { available: false, reason: "No legacy recording path recorded", code: "NO_RECORDING_ATTACHED" }
  }

  const path = require("path")
  const fs = require("fs")
  const safeTenantId = (tenantId || "default").replace(/[^a-zA-Z0-9_-]/g, "")
  const fileName = path.basename(rawPath)
  const baseUploadDir = path.resolve(__dirname, "../uploads/recordings")
  const resolvedPath = path.resolve(baseUploadDir, safeTenantId, fileName)

  if (!resolvedPath.startsWith(baseUploadDir) || !fs.existsSync(resolvedPath)) {
    return {
      available: false,
      reason: "Legacy recording file does not exist on disk (ephemeral storage expired)",
      code: "LEGACY_FILE_EXPIRED",
      callId: call._id.toString(),
      fileName,
    }
  }

  const stats = fs.statSync(resolvedPath)
  return {
    available: true,
    sizeBytes: stats.size,
    callId: call._id.toString(),
    fileName,
    filePath: resolvedPath,
  }
}

/**
 * Safely migrates an existing legacy recording file from local disk to GridFS.
 * Requires explicit authorized=true confirmation; will NOT fabricate or execute if file is missing.
 *
 * @param {Object} options
 * @param {string} options.callId - Target call ID
 * @param {string} options.tenantId - Tenant identifier
 * @param {Object} options.user - Actor performing migration
 * @param {boolean} [options.authorized=false] - Explicit admin authorization
 */
async function migrateLegacyFileToGridFS({ callId, tenantId, user, authorized = false }) {
  if (!authorized) {
    const authErr = new Error("Explicit authorization required to migrate legacy recording to GridFS")
    authErr.statusCode = 403
    throw authErr
  }

  const availability = await checkLegacyRecordingAvailability({ callId, tenantId })
  if (!availability.available) {
    const missingErr = new Error(`Cannot migrate legacy recording: ${availability.reason}`)
    missingErr.statusCode = 404
    missingErr.code = availability.code || "LEGACY_FILE_EXPIRED"
    throw missingErr
  }

  const fs = require("fs")
  const readStream = fs.createReadStream(availability.filePath)
  const result = await streamUpload({
    callId: availability.callId,
    tenantId,
    user,
    stream: readStream,
    filename: availability.fileName,
    mimeType: "audio/m4a",
  })

  return {
    migrated: true,
    callId: availability.callId,
    fileId: result.fileId,
    sizeBytes: result.sizeBytes,
  }
}

module.exports = {
  getBucket,
  ensureGridFSIndexes,
  validateUploadEligibility,
  processAndConvertGridFSRecording,
  streamUpload,
  streamPlayback,
  purgeExpiredRecordings,
  checkLegacyRecordingAvailability,
  migrateLegacyFileToGridFS,
  waitForPostProcessing,
  ALLOWED_MIME_TYPES,
  DEFAULT_RETENTION_DAYS,
  MAX_RECORDING_UPLOAD_MB,
  MAX_UPLOAD_BYTES,
}
