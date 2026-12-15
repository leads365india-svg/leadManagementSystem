const crypto = require("crypto")

/**
 * Meta Graph API Helper
 *
 * Executes authenticated requests against https://graph.facebook.com/${GRAPH_VERSION}/${path}
 * with `Authorization: Bearer <token>` and `appsecret_proof` when META_APP_SECRET is set.
 * Enriches Meta error objects with `.code`, `.subcode`, and `.status`.
 */

function getGraphVersion() {
  return (process.env.GRAPH_VERSION || "v22.0").trim()
}

function buildAppSecretProof(token, appSecret = process.env.META_APP_SECRET) {
  const secret = (appSecret || "").trim()
  if (!secret || !token) return null
  return crypto.createHmac("sha256", secret).update(String(token)).digest("hex")
}

/**
 * Executes a Meta Graph API call.
 *
 * @param {string} apiPath - Graph path (e.g. "me/accounts", "{pageId}/leadgen_forms")
 * @param {string|null} token - Access token (Page or User token); optional for /oauth/access_token
 * @param {object} [options]
 * @param {string} [options.method="GET"]
 * @param {object} [options.params={}]
 * @param {number} [options.timeoutMs=15000]
 * @param {Function} [options.fetchImpl=global.fetch]
 * @returns {Promise<object>}
 */
async function graph(apiPath, token, { method = "GET", params = {}, timeoutMs = 15000, fetchImpl = null } = {}) {
  const fetchFn = fetchImpl || global.fetch
  if (typeof fetchFn !== "function") {
    throw new Error("Global fetch is not available in this Node runtime.")
  }

  const version = getGraphVersion()
  const cleanPath = String(apiPath || "").replace(/^\/+/, "")
  const baseUrl = cleanPath.startsWith("http://") || cleanPath.startsWith("https://")
    ? cleanPath
    : `https://graph.facebook.com/${version}/${cleanPath}`

  const url = new URL(baseUrl)
  const upperMethod = String(method || "GET").toUpperCase()
  const mergedParams = { ...(params || {}) }

  if (token) {
    const proof = buildAppSecretProof(token)
    if (proof && !url.searchParams.has("appsecret_proof") && !mergedParams.appsecret_proof) {
      mergedParams.appsecret_proof = proof
    }
  }

  const headers = {
    Accept: "application/json",
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const fetchOpts = {
    method: upperMethod,
    headers,
  }

  if (upperMethod === "GET" || upperMethod === "DELETE") {
    for (const [k, v] of Object.entries(mergedParams)) {
      if (v !== undefined && v !== null) {
        url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v))
      }
    }
  } else {
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries(mergedParams)) {
      if (v !== undefined && v !== null) {
        form.set(k, typeof v === "object" ? JSON.stringify(v) : String(v))
      }
    }
    headers["Content-Type"] = "application/x-www-form-urlencoded"
    fetchOpts.body = form.toString()
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  fetchOpts.signal = controller.signal

  let res
  let rawText = ""
  try {
    res = await fetchFn(url.toString(), fetchOpts)
    rawText = await res.text()
  } catch (networkErr) {
    const err = new Error(`Meta Graph API network error: ${networkErr.message || "request failed"}`)
    err.code = 2
    err.status = 503
    throw err
  } finally {
    clearTimeout(timer)
  }

  let data = {}
  try {
    data = rawText ? JSON.parse(rawText) : {}
  } catch (_) {
    data = { raw: rawText }
  }

  if (!res.ok || data?.error) {
    const metaErr = data?.error || {}
    const msg = metaErr.message || `Meta Graph API HTTP ${res.status}`
    const err = new Error(msg)
    err.code = metaErr.code !== undefined ? Number(metaErr.code) : undefined
    err.subcode = metaErr.error_subcode !== undefined ? Number(metaErr.error_subcode) : undefined
    err.status = res.status
    err.type = metaErr.type || undefined
    throw err
  }

  return data
}

module.exports = {
  graph,
  getGraphVersion,
  buildAppSecretProof,
}
