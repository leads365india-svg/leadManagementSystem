const crypto = require("crypto")
const mongoose = require("mongoose")
const MetaConnection = require("../models/MetaConnection")
const { decrypt } = require("../utils/metaVault")
const { graph } = require("../utils/metaGraph")
const { saveMetaLead } = require("./metaLeadIngestion.service")
const { LEAD_GRAPH_FIELDS, LEADS_ACCESS_CODES } = require("./metaLeadQueue.service")

/**
 * Meta Safety-Net Poller Service
 *
 * Polls enabled Lead Gen forms for active MetaConnection documents to ensure zero dropped leads
 * even if webhooks were delayed or if a tenant uses Method 2 (BYO polling).
 *
 * Guardrails:
 * - Distributed lock (Redis SET NX EX when REDIS_URL + ioredis are available, else MongoDB lease collection).
 * - Per-tenant failure isolation: each connection runs inside its own try/catch.
 * - 500ms spacing between connections to respect Graph API rate limits.
 */

const STANDARD_INTERVAL_MS = 20 * 60 * 1000 // 20 minutes (method !== 'byo')
const BYO_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes (method === 'byo')
const OVERLAP_MS = 10 * 60 * 1000 // 10-minute overlap window
const CONNECTION_SPACING_MS = 500

let standardTimer = null
let byoTimer = null
let redisClient = null
let redisChecked = false

function getRedisClient() {
  if (redisChecked) return redisClient
  redisChecked = true
  const redisUrl = (process.env.REDIS_URL || "").trim()
  if (!redisUrl || process.env.NODE_ENV === "test") return null
  try {
    const IORedis = require("ioredis")
    redisClient = new IORedis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false })
    redisClient.on("error", () => {})
  } catch (_) {
    redisClient = null
  }
  return redisClient
}

/**
 * Acquires a distributed lock via Redis SET NX EX or MongoDB lease document.
 */
async function acquireDistributedLock(lockKey, ttlSeconds = 240) {
  const ownerId = `poller_${process.pid}_${crypto.randomBytes(4).toString("hex")}`
  const client = getRedisClient()

  if (client && client.status === "ready") {
    try {
      const ok = await client.set(lockKey, ownerId, "EX", ttlSeconds, "NX")
      if (ok === "OK") {
        return {
          acquired: true,
          release: async () => {
            try {
              const current = await client.get(lockKey)
              if (current === ownerId) await client.del(lockKey)
            } catch (_) {}
          },
        }
      }
      return { acquired: false, release: async () => {} }
    } catch (_) {
      // Fall through to MongoDB lease lock
    }
  }

  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    return { acquired: false, release: async () => {} }
  }

  const col = mongoose.connection.db.collection("meta_poller_locks")
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000)

  try {
    const updated = await col.findOneAndUpdate(
      {
        _id: lockKey,
        $or: [{ expiresAt: { $lte: now } }, { expiresAt: { $exists: false } }],
      },
      {
        $set: { ownerId, acquiredAt: now, expiresAt },
      },
      { upsert: true, returnDocument: "after" }
    )
    const doc = updated?.value || updated
    if (doc && doc.ownerId === ownerId) {
      return {
        acquired: true,
        release: async () => {
          await col.deleteOne({ _id: lockKey, ownerId }).catch(() => {})
        },
      }
    }
  } catch (err) {
    // Upsert race collision (11000) means another instance holds the lock
    if (err?.code !== 11000) {
      console.warn(`[MetaPoller] Lock notice for ${lockKey}:`, err.message)
    }
  }

  return { acquired: false, release: async () => {} }
}

/**
 * Polls all active & enabled leadgen forms for a single MetaConnection since `sinceUnix`.
 */
async function pollConnection(conn, sinceUnix, deps = {}) {
  if (!conn || !conn._id) return { polled: false, fetched: 0, saved: 0 }

  const MetaConnModel = deps.MetaConnection || MetaConnection
  const decryptFn = deps.decrypt || decrypt
  const graphFn = deps.graph || graph
  const saveMetaLeadFn = deps.saveMetaLead || saveMetaLead

  const since = Number.isFinite(Number(sinceUnix))
    ? Math.max(0, Math.floor(Number(sinceUnix)))
    : Math.floor((Date.now() - 30 * 60 * 1000) / 1000)

  let token
  try {
    token = decryptFn(conn.pageTokenEnc)
  } catch (_) {
    await MetaConnModel.updateOne(
      { _id: conn._id },
      { $set: { status: "needs_reconnect", lastError: "Stored Page token could not be decrypted. Please reconnect." } }
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})
    return { polled: false, error: "vault_decrypt_failed" }
  }

  // Refresh newly created active forms on the connected page while preserving existing enabled/disabled choices
  let effectiveFormsList = Array.isArray(conn.forms) ? [...conn.forms] : []
  if (conn.pageId && deps.discoverForms !== false) {
    try {
      const formsResp = await graphFn(`${conn.pageId}/leadgen_forms`, token, {
        method: "GET",
        params: { fields: "id,name,status", limit: 100 },
      })
      const remoteForms = Array.isArray(formsResp?.data) ? formsResp.data : []
      if (remoteForms.length > 0) {
        const existingById = new Map(effectiveFormsList.map((f) => [String(f.id), f]))
        let changed = false
        const merged = remoteForms.map((rf) => {
          const id = String(rf.id)
          const prev = existingById.get(id)
          if (!prev || prev.name !== (rf.name || "") || prev.status !== (rf.status || "ACTIVE")) {
            changed = true
          }
          return {
            id,
            name: rf.name || prev?.name || "",
            status: rf.status || "ACTIVE",
            enabled: prev ? prev.enabled !== false : true,
          }
        })
        // Retain any locally known forms not returned in this page slice
        for (const prev of effectiveFormsList) {
          if (prev?.id && !merged.some((m) => m.id === String(prev.id))) {
            merged.push(prev)
          }
        }
        effectiveFormsList = merged
        if (changed) {
          await MetaConnModel.updateOne({ _id: conn._id }, { $set: { forms: effectiveFormsList } })
            .setOptions({ skipTenantFilter: true })
            .catch(() => {})
        }
      }
    } catch (_) {
      // Non-fatal: continue polling known forms even if form discovery briefly fails
    }
  }

  const forms = effectiveFormsList.filter(
    (f) => f && f.id && f.enabled !== false && (!f.status || String(f.status).toUpperCase() === "ACTIVE")
  )

  let fetched = 0
  let saved = 0
  let duplicates = 0
  let skipped = 0

  try {
    const filtering = JSON.stringify([
      {
        field: "time_created",
        operator: "GREATER_THAN",
        value: since,
      },
    ])

    for (const form of forms) {
      let nextUrl = `${form.id}/leads`
      let params = {
        fields: LEAD_GRAPH_FIELDS,
        filtering,
        limit: 50,
      }
      let pageGuard = 0

      while (nextUrl && pageGuard < 20) {
        pageGuard++
        const resp = await graphFn(nextUrl, token, { method: "GET", params })
        const leads = Array.isArray(resp?.data) ? resp.data : []

        for (const rawLead of leads) {
          fetched++
          if (!rawLead.form_id) rawLead.form_id = String(form.id)
          const res = await saveMetaLeadFn(conn, rawLead)
          if (res?.saved) saved++
          else if (res?.duplicate) duplicates++
          else skipped++
        }

        nextUrl = resp?.paging?.next || null
        params = {}
      }
    }

    await MetaConnModel.updateOne(
      { _id: conn._id },
      {
        $set: {
          lastPollAt: new Date(),
          lastError: null,
        },
      }
    )
      .setOptions({ skipTenantFilter: true })
      .catch(() => {})

    return { polled: true, fetched, saved, duplicates, skipped }
  } catch (err) {
    const code = Number(err?.code)
    const msg = String(err?.message || "Meta poll failed").slice(0, 400)

    if (code === 190) {
      await MetaConnModel.updateOne(
        { _id: conn._id },
        { $set: { status: "needs_reconnect", lastError: `Meta token expired or revoked (190): ${msg}` } }
      )
        .setOptions({ skipTenantFilter: true })
        .catch(() => {})
    } else if (LEADS_ACCESS_CODES.has(code)) {
      await MetaConnModel.updateOne(
        { _id: conn._id },
        { $set: { lastError: "Assign Leads Access to Leads 365 in Business Settings" } }
      )
        .setOptions({ skipTenantFilter: true })
        .catch(() => {})
    } else {
      await MetaConnModel.updateOne(
        { _id: conn._id },
        { $set: { lastError: msg } }
      )
        .setOptions({ skipTenantFilter: true })
        .catch(() => {})
    }

    return { polled: false, code, error: msg }
  }
}

/**
 * Runs one sweep for either standard (non-BYO, 20-min) or BYO (5-min) connections.
 * Each connection is isolated in its own try/catch with 500ms spacing.
 */
async function runPollCycle({ byoOnly = false, deps = {} } = {}) {
  const lockKey = byoOnly ? "meta_poller:byo_5m" : "meta_poller:standard_20m"
  const lockTtl = byoOnly ? 240 : 900
  const lock = await acquireDistributedLock(lockKey, lockTtl)
  if (!lock.acquired) {
    return { skipped: true, reason: "lock_held" }
  }

  try {
    const MetaConnModel = deps.MetaConnection || MetaConnection
    const query = byoOnly
      ? { status: "active", method: "byo" }
      : { status: "active", method: { $ne: "byo" } }

    const connections = await MetaConnModel.find(query).setOptions({ skipTenantFilter: true })
    const defaultWindowMs = byoOnly ? BYO_INTERVAL_MS + OVERLAP_MS : STANDARD_INTERVAL_MS + OVERLAP_MS
    let processedCount = 0

    for (let i = 0; i < connections.length; i++) {
      const conn = connections[i]
      try {
        const lastAnchorMs = conn.lastPollAt ? conn.lastPollAt.getTime() : Date.now() - defaultWindowMs
        const sinceUnix = Math.floor(Math.max(0, lastAnchorMs - OVERLAP_MS) / 1000)
        await pollConnection(conn, sinceUnix, deps)
        processedCount++
      } catch (connErr) {
        // Strict per-tenant failure isolation: never interrupt other tenants
        console.warn(`[MetaPoller] Isolated failure for page ${conn.pageId} (tenant=${conn.tenantId}):`, connErr.message)
      }

      if (i < connections.length - 1 && CONNECTION_SPACING_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, CONNECTION_SPACING_MS))
      }
    }

    return { skipped: false, total: connections.length, processedCount }
  } finally {
    await lock.release()
  }
}

function startMetaPollers() {
  if (process.env.NODE_ENV === "test") return
  stopMetaPollers()

  standardTimer = setInterval(() => {
    runPollCycle({ byoOnly: false }).catch((err) => {
      console.warn("[MetaPoller] 20m poll cycle warning:", err.message)
    })
  }, STANDARD_INTERVAL_MS)
  if (standardTimer.unref) standardTimer.unref()

  byoTimer = setInterval(() => {
    runPollCycle({ byoOnly: true }).catch((err) => {
      console.warn("[MetaPoller] 5m BYO poll cycle warning:", err.message)
    })
  }, BYO_INTERVAL_MS)
  if (byoTimer.unref) byoTimer.unref()

  console.log("✅ [MetaPoller] Scheduled safety-net pollers active (standard=20m, byo=5m).")
}

function stopMetaPollers() {
  if (standardTimer) {
    clearInterval(standardTimer)
    standardTimer = null
  }
  if (byoTimer) {
    clearInterval(byoTimer)
    byoTimer = null
  }
}

module.exports = {
  STANDARD_INTERVAL_MS,
  BYO_INTERVAL_MS,
  OVERLAP_MS,
  pollConnection,
  runPollCycle,
  acquireDistributedLock,
  startMetaPollers,
  stopMetaPollers,
}
