const MetaConnection = require("../models/MetaConnection")
const { decrypt } = require("../utils/metaVault")
const { graph } = require("../utils/metaGraph")
const { saveMetaLead } = require("./metaLeadIngestion.service")
const queueService = require("./queueService")
const { runWithTenantContext } = require("../middleware/tenantContext")

/**
 * Meta Lead Queue & Worker Service (Dual-Mode: BullMQ + Redis OR MongoDB queueService)
 *
 * - If REDIS_URL is set and `bullmq` + `ioredis` are installed, uses BullMQ (`meta-leads`, concurrency 5).
 * - Otherwise falls back cleanly to the existing MongoDB `queueService.js` + embedded `worker.wakeWorker()`
 *   so Render Free Tier works immediately without Redis.
 */

const MONGO_JOB_NAME = "meta_v2.lead_fetch"
const BULL_QUEUE_NAME = "meta-leads"
const LEAD_GRAPH_FIELDS =
  "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data,platform,is_organic"

const RETRYABLE_META_CODES = new Set([1, 2, 4, 17, 32, 613])
const LEADS_ACCESS_CODES = new Set([10, 100, 200])

let bullQueue = null
let bullWorker = null
let bullConnection = null
let bullQueueInitialized = false
let bullWorkerInitialized = false
let queueMode = "mongodb"

/**
 * Core processor for a single Meta leadgen webhook job.
 * Per-tenant isolated: token revocations (190) and Leads Access errors (200/10/100)
 * update only that tenant's MetaConnection without blocking any other tenant.
 */
async function processMetaLeadJob(jobData, deps = {}) {
  const { leadgenId, pageId, formId } = jobData || {}
  if (!leadgenId || !pageId) {
    return { skipped: true, reason: "missing_leadgen_or_page_id" }
  }

  const MetaConnModel = deps.MetaConnection || MetaConnection
  const decryptFn = deps.decrypt || decrypt
  const graphFn = deps.graph || graph
  const saveMetaLeadFn = deps.saveMetaLead || saveMetaLead

  const conn = await MetaConnModel.findOne({
    pageId: String(pageId).trim(),
    status: { $ne: "paused" },
  }).setOptions({ skipTenantFilter: true })

  if (!conn) {
    return { skipped: true, reason: "no_active_connection" }
  }

  let pageToken
  try {
    pageToken = decryptFn(conn.pageTokenEnc)
  } catch (vaultErr) {
    await MetaConnModel.updateOne(
      { _id: conn._id },
      { $set: { status: "needs_reconnect", lastError: "Stored Page token could not be decrypted. Please reconnect." } }
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})
    return { skipped: true, reason: "vault_decrypt_failed" }
  }

  try {
    const leadData = await graphFn(String(leadgenId).trim(), pageToken, {
      method: "GET",
      params: { fields: LEAD_GRAPH_FIELDS },
    })

    if (formId && !leadData.form_id) {
      leadData.form_id = String(formId)
    }

    const result = await runWithTenantContext(
      {
        tenantId: conn.tenantId,
        workspaceId: conn.workspaceId || null,
        mode: conn.workspaceId ? "single_workspace" : "standalone",
        isSuperAdmin: false,
      },
      () => saveMetaLeadFn(conn, leadData)
    )

    await MetaConnModel.updateOne(
      { _id: conn._id },
      {
        $set: {
          lastWebhookAt: new Date(),
          lastError: null,
        },
      }
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})

    return {
      processed: true,
      tenantId: conn.tenantId,
      pageId: conn.pageId,
      leadgenId,
      ...result,
    }
  } catch (err) {
    const code = Number(err?.code)
    const msg = String(err?.message || "Meta Graph API error").slice(0, 400)

    if (code === 190) {
      // Revoked or expired Page token -> mark needs_reconnect, do NOT retry
      await MetaConnModel.updateOne(
        { _id: conn._id },
        { $set: { status: "needs_reconnect", lastError: `Meta token expired or revoked (190): ${msg}` } }
      )
        .setOptions({ skipTenantFilter: true })
        .catch(() => {})
      return { failed: true, retryable: false, code: 190 }
    }

    if (LEADS_ACCESS_CODES.has(code)) {
      // Missing Leads Access / permissions -> save actionable error, do NOT retry infinitely
      await MetaConnModel.updateOne(
        { _id: conn._id },
        { $set: { lastError: "Assign Leads Access to Leads 365 in Business Settings" } }
      )
        .setOptions({ skipTenantFilter: true })
        .catch(() => {})
      return { failed: true, retryable: false, code }
    }

    if (RETRYABLE_META_CODES.has(code) || (err?.status && err.status >= 500)) {
      // Transient Meta API / rate limit error -> rethrow so queue retries with exponential backoff
      await MetaConnModel.updateOne(
        { _id: conn._id },
        { $set: { lastError: `Temporary Meta API error (${code || err?.status}): ${msg}` } }
      )
        .setOptions({ skipTenantFilter: true })
        .catch(() => {})
      throw err
    }

    // Other non-retryable client error -> log and stop
    await MetaConnModel.updateOne(
      { _id: conn._id },
      { $set: { lastError: msg } }
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})
    return { failed: true, retryable: false, error: msg }
  }
}

/**
 * Optionally initializes BullMQ queue & worker if REDIS_URL is configured and bullmq/ioredis are installed.
 * Falls back transparently to MongoDB queueService.
 */
function initMetaLeadQueue({ startWorker = true } = {}) {
  // Always register MongoDB queue handler so fallback works in all environments
  queueService.registerHandler(MONGO_JOB_NAME, async (job) => {
    return await processMetaLeadJob(job?.payload || {})
  })

  const redisUrl = (process.env.REDIS_URL || "").trim()
  if (!redisUrl || process.env.NODE_ENV === "test") {
    queueMode = "mongodb"
    return { mode: queueMode }
  }

  try {
    const { Queue, Worker } = require("bullmq")
    const IORedis = require("ioredis")

    if (!bullQueueInitialized) {
      bullConnection = new IORedis(redisUrl, { maxRetriesPerRequest: null })
      bullQueue = new Queue(BULL_QUEUE_NAME, {
        connection: bullConnection,
        defaultJobOptions: {
          attempts: 6,
          backoff: { type: "exponential", delay: 5000 },
          removeOnComplete: 500,
          removeOnFail: 1000,
        },
      })
      bullQueueInitialized = true
      queueMode = "bullmq"
    }

    if (startWorker && !bullWorkerInitialized && bullConnection) {
      bullWorker = new Worker(
        BULL_QUEUE_NAME,
        async (job) => await processMetaLeadJob(job.data),
        { connection: bullConnection.duplicate(), concurrency: 5 }
      )
      bullWorker.on("failed", (job, err) => {
        console.warn(`[MetaLeadQueue] BullMQ job ${job?.id} failed:`, err?.message || err)
      })
      bullWorkerInitialized = true
      console.log("✅ [MetaLeadQueue] BullMQ + Redis worker active (concurrency=5).")
    }
  } catch (_) {
    // bullmq or ioredis not installed — fall back cleanly to MongoDB queueService
    bullQueue = null
    bullWorker = null
    bullConnection = null
    bullQueueInitialized = false
    bullWorkerInitialized = false
    queueMode = "mongodb"
  }

  return { mode: queueMode }
}

/**
 * Enqueues a deduplicated Meta leadgen job (`lead-${leadgenId}`) with 6 attempts & 5s exponential backoff.
 */
async function enqueueMetaLeadJob({ leadgenId, pageId, formId = null }) {
  const cleanLeadgenId = String(leadgenId || "").trim()
  const cleanPageId = String(pageId || "").trim()
  if (!cleanLeadgenId || !cleanPageId) {
    return { enqueued: false, reason: "missing_ids" }
  }

  const jobId = `lead-${cleanLeadgenId}`
  const data = {
    leadgenId: cleanLeadgenId,
    pageId: cleanPageId,
    formId: formId ? String(formId).trim() : null,
  }

  if (queueMode === "bullmq" && bullQueue) {
    await bullQueue.add("fetch-lead", data, {
      jobId,
      attempts: 6,
      backoff: { type: "exponential", delay: 5000 },
    })
    return { enqueued: true, mode: "bullmq", jobId }
  }

  // MongoDB queueService fallback (works on Render Free Tier without Redis)
  const res = await queueService.addJob({
    name: MONGO_JOB_NAME,
    payload: data,
    tenantId: "__system__",
    idempotencyKey: jobId,
    maxAttempts: 6,
    backoffType: "exponential",
    backoffDelayMs: 5000,
    lockTimeoutMs: 60000,
  })

  if (process.env.DISABLE_EMBEDDED_WORKER !== "true" && process.env.NODE_ENV !== "test") {
    try {
      const worker = require("../worker")
      if (typeof worker.wakeWorker === "function") {
        setImmediate(() => worker.wakeWorker())
      }
    } catch (_) {}
  }

  return {
    enqueued: true,
    mode: "mongodb",
    jobId: res.job?.jobId || jobId,
    duplicate: Boolean(res.duplicate),
  }
}

module.exports = {
  MONGO_JOB_NAME,
  BULL_QUEUE_NAME,
  LEAD_GRAPH_FIELDS,
  RETRYABLE_META_CODES,
  LEADS_ACCESS_CODES,
  initMetaLeadQueue,
  enqueueMetaLeadJob,
  processMetaLeadJob,
  getQueueMode: () => queueMode,
}
