const crypto = require("crypto")
const express = require("express")
const { enqueueMetaLeadJob } = require("../services/metaLeadQueue.service")

/**
 * Central Meta Lead Ads Webhook Route
 *
 * MUST be mounted at `/api/webhooks/meta` BEFORE global `express.json()` so that
 * `express.raw({ type: "application/json" })` preserves exact raw bytes for
 * HMAC-SHA256 `x-hub-signature-256` verification.
 */

const router = express.Router()

function verifyMetaSignature(rawBody, signatureHeader, appSecret = process.env.META_APP_SECRET) {
  const secret = (appSecret || "").trim()
  if (!secret || !signatureHeader || typeof signatureHeader !== "string") {
    return false
  }
  const buf = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody || ""), "utf8")

  const expected = `sha256=${crypto.createHmac("sha256", secret).update(buf).digest("hex")}`
  const receivedBuf = Buffer.from(signatureHeader.trim(), "utf8")
  const expectedBuf = Buffer.from(expected, "utf8")

  if (receivedBuf.length !== expectedBuf.length) {
    return false
  }
  return crypto.timingSafeEqual(receivedBuf, expectedBuf)
}

/**
 * GET /api/webhooks/meta
 * Meta webhook subscription verification challenge
 */
router.get("/", (req, res) => {
  const mode = req.query?.["hub.mode"]
  const token = req.query?.["hub.verify_token"]
  const challenge = req.query?.["hub.challenge"]
  const expectedToken = (process.env.META_VERIFY_TOKEN || "").trim()

  if (mode === "subscribe" && expectedToken && typeof token === "string") {
    const a = Buffer.from(token.trim(), "utf8")
    const b = Buffer.from(expectedToken, "utf8")
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return res.status(200).type("text/plain").send(String(challenge || ""))
    }
  }

  return res.sendStatus(403)
})

/**
 * POST /api/webhooks/meta
 * Verifies x-hub-signature-256 against exact raw bytes, replies 200 immediately,
 * and enqueues deduplicated leadgen jobs asynchronously.
 */
router.post("/", express.raw({ type: "application/json", limit: "2mb" }), (req, res) => {
  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : (Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(JSON.stringify(req.body || ""), "utf8"))

  const signature = req.headers["x-hub-signature-256"]
  if (!verifyMetaSignature(rawBody, signature)) {
    return res.sendStatus(401)
  }

  let payload
  try {
    payload = JSON.parse(rawBody.toString("utf8"))
  } catch (_) {
    return res.status(400).json({ success: false, error: "Invalid JSON payload" })
  }

  // Reply 200 immediately BEFORE any async DB/queue work so Meta never times out or retries unnecessarily
  res.sendStatus(200)

  setImmediate(async () => {
    try {
      const entries = Array.isArray(payload?.entry) ? payload.entry : []
      for (const entry of entries) {
        const entryPageId = entry?.id !== undefined && entry?.id !== null ? String(entry.id).trim() : ""
        const changes = Array.isArray(entry?.changes) ? entry.changes : []

        for (const change of changes) {
          if (change?.field !== "leadgen") continue
          const val = change.value || {}
          const leadgenId = val.leadgen_id !== undefined && val.leadgen_id !== null ? String(val.leadgen_id).trim() : ""
          const pageId = val.page_id !== undefined && val.page_id !== null ? String(val.page_id).trim() : entryPageId
          const formId = val.form_id !== undefined && val.form_id !== null ? String(val.form_id).trim() : null

          if (!leadgenId || !pageId) continue

          await enqueueMetaLeadJob({ leadgenId, pageId, formId }).catch((enqErr) => {
            console.warn(`[MetaWebhook] Failed enqueueing lead-${leadgenId}:`, enqErr?.message || enqErr)
          })
        }
      }
    } catch (err) {
      console.error("[MetaWebhook] Async enqueue dispatch error:", err?.message || err)
    }
  })
})

router.verifyMetaSignature = verifyMetaSignature

module.exports = router
