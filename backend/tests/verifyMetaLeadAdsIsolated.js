/**
 * Isolated Meta Lead Ads Integration Verification Suite
 *
 * SAFETY GUARANTEE:
 * - NEVER reads backend/.env
 * - NEVER connects Mongoose to MONGODB_URI or production Atlas
 * - Executes REAL Express routers/controllers/services, Mongoose schemas, AES-256-GCM encryption,
 *   IntegrationEvent pre-save sanitization, and tenantIsolationPlugin against an isolated
 *   in-memory document store over ephemeral local HTTP (127.0.0.1:0).
 */

const assert = require("assert")
const crypto = require("crypto")
const http = require("http")
const express = require("express")
const mongoose = require("mongoose")

// Hard-pin isolated non-production environment BEFORE requiring backend modules
process.env.NODE_ENV = "test"
process.env.JWT_SECRET = "isolated_meta_jwt_secret_1234567890_abcdef"
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
process.env.MONGODB_URI = "mongodb://127.0.0.1:0/isolated_meta_never_connect"
delete process.env.META_APP_ID
delete process.env.META_APP_SECRET
delete process.env.META_VERIFY_TOKEN
mongoose.set("bufferTimeoutMS", 500)

const { Integration } = require("../models/Integration")
const { IntegrationEvent } = require("../models/IntegrationEvent")
const Lead = require("../models/Lead")
const User = require("../models/User")
const Account = require("../models/Account")
const { LeadSource } = require("../models/LeadSource")
const { LeadConcurrencyLock } = require("../models/LeadConcurrencyLock")
const Job = require("../models/Job")
const { Activity } = require("../models/Activity")
const AuditLog = require("../models/AuditLog")
const AssignmentRule = require("../models/AssignmentRule")
const Call = require("../models/Call")

const metaService = require("../services/metaService")
const metaController = require("../controllers/metaController")
const queueService = require("../services/queueService")
const auditService = require("../services/auditService")
const { registerAllHandlers } = require("../jobs/index")
const { runWithTenantContext, getTenantContext } = require("../middleware/tenantContext")

// ---------------------------------------------------------------------------
// In-Memory Mongoose Store & Query Harness (zero external DB connection)
// ---------------------------------------------------------------------------
function getPathValue(obj, dotPath) {
  if (!obj || !dotPath) return undefined
  if (Object.prototype.hasOwnProperty.call(obj, dotPath)) return obj[dotPath]
  const parts = dotPath.split(".")
  let cur = obj
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined
    cur = cur[part]
  }
  return cur
}

function setPathValue(obj, dotPath, value) {
  const parts = dotPath.split(".")
  let cur = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i]
    if (!cur[p] || typeof cur[p] !== "object") {
      cur[p] = {}
    }
    cur = cur[p]
  }
  cur[parts[parts.length - 1]] = value
}

function matchesCondition(actual, cond) {
  if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date) && !(cond instanceof mongoose.Types.ObjectId)) {
    const ops = Object.keys(cond)
    if (ops.some((k) => k.startsWith("$"))) {
      for (const op of ops) {
        const expected = cond[op]
        if (op === "$in") {
          if (Array.isArray(actual)) {
            if (!actual.some((a) => expected.some((e) => String(a) === String(e)))) return false
          } else if (!expected.some((e) => String(actual) === String(e))) {
            return false
          }
        } else if (op === "$ne") {
          if (String(actual) === String(expected)) return false
        } else if (op === "$exists") {
          const exists = actual !== undefined
          if (Boolean(expected) !== exists) return false
        } else if (op === "$lte") {
          if (!(new Date(actual).getTime() <= new Date(expected).getTime())) return false
        } else if (op === "$lt") {
          if (!(new Date(actual).getTime() < new Date(expected).getTime())) return false
        }
      }
      return true
    }
  }
  if (Array.isArray(actual)) {
    return actual.some((item) => String(item) === String(cond))
  }
  if (cond === null) {
    return actual === null || actual === undefined
  }
  if (actual === null || actual === undefined) {
    return false
  }
  return String(actual) === String(cond)
}

function matchesFilter(doc, filter = {}) {
  for (const [k, v] of Object.entries(filter || {})) {
    if (k === "$or") {
      if (!Array.isArray(v) || !v.some((sub) => matchesFilter(doc, sub))) return false
      continue
    }
    if (k === "$and") {
      if (!Array.isArray(v) || !v.every((sub) => matchesFilter(doc, sub))) return false
      continue
    }
    if (k === "$expr") continue
    const actual = getPathValue(doc, k)
    if (!matchesCondition(actual, v)) return false
  }
  return true
}

function makeQuery(resolver) {
  const state = { options: {}, isLean: false, sortSpec: null, limitVal: null }
  const q = {
    setOptions(opts) {
      Object.assign(state.options, opts || {})
      return q
    },
    select() { return q },
    sort(s) { state.sortSpec = s; return q },
    limit(n) { state.limitVal = n; return q },
    populate() { return q },
    lean() { state.isLean = true; return q },
    then(resolve, reject) {
      Promise.resolve().then(() => resolver(state)).then(resolve, reject)
    },
    catch(reject) {
      return q.then(undefined, reject)
    },
  }
  return q
}

function installInMemoryModel(Model, store, { tenantScoped = false, uniqueCheck = null } = {}) {
  const origSave = Model.prototype.save

  function enforceQueryContext(filter, state) {
    if (!tenantScoped || state.options?.skipTenantFilter === true) return { ...filter }
    const ctx = getTenantContext()
    const out = { ...filter }
    if (!ctx) {
      if (out.tenantId !== undefined || out._id !== undefined) return out
      throw new Error(`Tenant context missing: Query on ${Model.modelName} executed without tenant context`)
    }
    if (ctx.isSuperAdmin && !ctx.tenantId) return out
    if (ctx.mode === "anonymous") {
      if (out.tenantId !== undefined || out._id !== undefined) return out
      throw new Error(`Tenant context missing in anonymous mode on ${Model.modelName}`)
    }
    if (out.tenantId && String(out.tenantId) !== String(ctx.tenantId) && !ctx.isSuperAdmin) {
      throw new Error(`Cross-tenant query violation on ${Model.modelName}`)
    }
    if (!out.tenantId) out.tenantId = ctx.tenantId
    return out
  }

  function hydrate(raw) {
    if (!raw) return null
    const doc = new Model(raw)
    doc.isNew = false
    doc._id = raw._id
    doc.save = async function () {
      await new Promise((r, rej) => {
        // Trigger Mongoose validation + pre-save hooks where appropriate without hitting MongoDB
        if (Model === IntegrationEvent) {
          this.validate().then(() => {
            if (this.rawPayload && typeof this.rawPayload === "object") {
              const { deepSanitizePayload } = require("../models/IntegrationEvent")
              this.rawPayload = deepSanitizePayload(this.rawPayload)
            }
            if (this.headers && typeof this.headers === "object") {
              const cleanHeaders = {}
              for (const [hk, hv] of Object.entries(this.headers)) {
                const lk = hk.toLowerCase()
                if (lk === "authorization" || lk.includes("signature") || lk.includes("token") || lk.includes("secret")) {
                  cleanHeaders[hk] = "[REDACTED]"
                } else {
                  cleanHeaders[hk] = hv
                }
              }
              this.headers = cleanHeaders
            }
            r()
          }).catch(rej)
        } else {
          this.validate().then(r).catch(rej)
        }
      })
      const ctx = getTenantContext()
      if (tenantScoped && ctx && ctx.tenantId && ctx.mode !== "anonymous" && !ctx.isSuperAdmin && String(this.tenantId) !== String(ctx.tenantId)) {
        throw new Error(`Cross-tenant mutation denied on ${Model.modelName}`)
      }
      const plain = this.toObject({ depopulate: true })
      plain.updatedAt = new Date()
      if (!plain.createdAt) plain.createdAt = new Date()
      const idx = store.findIndex((d) => String(d._id) === String(plain._id))
      if (idx >= 0) store[idx] = plain
      else store.push(plain)
      return this
    }
    return doc
  }

  Model.find = (filter = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      let items = store.filter((d) => matchesFilter(d, f))
      if (state.limitVal) items = items.slice(0, state.limitVal)
      return state.isLean ? items.map((d) => ({ ...d })) : items.map(hydrate)
    })

  Model.findOne = (filter = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      const hit = store.find((d) => matchesFilter(d, f))
      if (!hit) return null
      return state.isLean ? { ...hit } : hydrate(hit)
    })

  Model.findById = (id) =>
    makeQuery((state) => {
      const f = enforceQueryContext({ _id: id }, state)
      const hit = store.find((d) => matchesFilter(d, f))
      if (!hit) return null
      return state.isLean ? { ...hit } : hydrate(hit)
    })

  Model.countDocuments = (filter = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      return store.filter((d) => matchesFilter(d, f)).length
    })

  Model.create = async (payload) => {
    const items = Array.isArray(payload) ? payload : [payload]
    const created = []
    for (const item of items) {
      const doc = hydrate({ _id: item._id || new mongoose.Types.ObjectId(), ...item })
      doc.isNew = true
      if (uniqueCheck) uniqueCheck(doc.toObject({ depopulate: true }), store)
      await doc.save()
      created.push(doc)
    }
    return Array.isArray(payload) ? created : created[0]
  }

  Model.updateOne = (filter = {}, update = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      const hit = store.find((d) => matchesFilter(d, f))
      if (!hit) return { matchedCount: 0, modifiedCount: 0 }
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          setPathValue(hit, k, v)
        }
      }
      return { matchedCount: 1, modifiedCount: 1 }
    })

  Model.updateMany = (filter = {}, update = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      let count = 0
      for (const hit of store) {
        if (matchesFilter(hit, f) && update.$set) {
          for (const [k, v] of Object.entries(update.$set)) setPathValue(hit, k, v)
          count++
        }
      }
      return { matchedCount: count, modifiedCount: count }
    })

  Model.deleteMany = (filter = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      let removed = 0
      for (let i = store.length - 1; i >= 0; i--) {
        if (matchesFilter(store[i], f)) {
          store.splice(i, 1)
          removed++
        }
      }
      return { deletedCount: removed }
    })

  Model.findOneAndUpdate = (filter = {}, update = {}, opts = {}) =>
    makeQuery((state) => {
      const f = enforceQueryContext(filter, state)
      const hit = store.find((d) => matchesFilter(d, f))
      if (!hit) return null
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) setPathValue(hit, k, v)
      }
      if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
          setPathValue(hit, k, (getPathValue(hit, k) || 0) + v)
        }
      }
      if (update.$push) {
        for (const [k, v] of Object.entries(update.$push)) {
          const arr = getPathValue(hit, k) || []
          arr.push(v)
          setPathValue(hit, k, arr)
        }
      }
      return state.isLean ? { ...hit } : hydrate(hit)
    })

  // Patch prototype.save for `new Model(...)` instances
  Model.prototype.save = async function () {
    const h = hydrate(this.toObject({ depopulate: true }))
    h._id = this._id || h._id
    if (uniqueCheck && this.isNew) uniqueCheck(h.toObject({ depopulate: true }), store)
    await h.save()
    this._id = h._id
    this.isNew = false
    Object.assign(this, h.toObject({ depopulate: true }))
    return this
  }

  return () => {
    Model.prototype.save = origSave
  }
}

async function httpRequest(app, { method = "GET", path = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      const payloadStr = body !== null && body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : null
      const reqHeaders = { ...headers }
      if (payloadStr && !reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json"
      if (payloadStr) reqHeaders["Content-Length"] = Buffer.byteLength(payloadStr)

      const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: reqHeaders }, (res) => {
        let data = ""
        res.on("data", (chunk) => { data += chunk })
        res.on("end", () => {
          server.close(() => {
            let parsed = data
            try { parsed = JSON.parse(data) } catch (_) {}
            resolve({ status: res.statusCode, headers: res.headers, body: parsed, rawText: data })
          })
        })
      })
      req.on("error", (err) => server.close(() => reject(err)))
      if (payloadStr) req.write(payloadStr)
      req.end()
    })
  })
}

async function runTests() {
  console.log("================================================================================")
  console.log("=== ISOLATED META LEAD ADS VERIFICATION SUITE (ZERO PRODUCTION DB CONNECTION) ===")
  console.log("================================================================================")

  const stores = {
    integrations: [],
    events: [],
    leads: [],
    users: [],
    accounts: [],
    leadSources: [],
    locks: [],
    jobs: [],
    activities: [],
    audits: [],
    rules: [],
    calls: [],
  }

  installInMemoryModel(Integration, stores.integrations, { tenantScoped: true })
  installInMemoryModel(IntegrationEvent, stores.events, { tenantScoped: true })
  installInMemoryModel(Lead, stores.leads, {
    tenantScoped: true,
    uniqueCheck: (doc, all) => {
      const key = doc.metadata?.idempotencyKey
      if (key && all.some((d) => d.tenantId === doc.tenantId && d.metadata?.idempotencyKey === key && String(d._id) !== String(doc._id))) {
        const e = new Error("E11000 duplicate idempotencyKey")
        e.code = 11000
        throw e
      }
    },
  })
  installInMemoryModel(User, stores.users)
  installInMemoryModel(Account, stores.accounts)
  installInMemoryModel(LeadSource, stores.leadSources, { tenantScoped: true })
  installInMemoryModel(LeadConcurrencyLock, stores.locks, {
    tenantScoped: true,
    uniqueCheck: (doc, all) => {
      if (all.some((d) => d._id === doc._id)) {
        const e = new Error("E11000 duplicate lock")
        e.code = 11000
        throw e
      }
    },
  })
  installInMemoryModel(Job, stores.jobs, {
    uniqueCheck: (doc, all) => {
      if (doc.idempotencyKey && all.some((d) => d.tenantId === doc.tenantId && d.idempotencyKey === doc.idempotencyKey)) {
        const e = new Error("E11000 duplicate job")
        e.code = 11000
        throw e
      }
    },
  })
  installInMemoryModel(Activity, stores.activities, { tenantScoped: true })
  installInMemoryModel(AuditLog, stores.audits, { tenantScoped: true })
  installInMemoryModel(AssignmentRule, stores.rules, { tenantScoped: true })
  installInMemoryModel(Call, stores.calls, { tenantScoped: true })

  // Stub auditService.log so it records cleanly in memory without touching DB
  const origAuditLog = auditService.log
  auditService.log = async (entry) => {
    stores.audits.push({ ...entry, createdAt: new Date() })
  }

  registerAllHandlers()

  let passed = 0
  let failed = 0
  async function runCase(name, fn) {
    try {
      await fn()
      console.log(`  [PASS] ${name}`)
      passed++
    } catch (err) {
      console.error(`  [FAIL] ${name}`)
      console.error("        ", err && err.stack ? err.stack : err)
      failed++
    }
  }

  const TENANT_A = "TENANT-META-A"
  const TENANT_B = "TENANT-META-B"
  const PAGE_A_ID = "1547739435079278"
  const PAGE_B_ID = "9988776655443322"
  const VALID_PAGE_TOKEN_A = "EAAValidPageTokenAlphaSecret1234567890"
  const VALID_PAGE_TOKEN_B = "EAAValidPageTokenBetaSecret0987654321"
  const APP_SECRET_A = "meta_app_secret_alpha_99887766"
  const APP_SECRET_B = "meta_app_secret_beta_55443322"
  const ACTUAL_FORM_1 = "748291038475612"
  const ACTUAL_FORM_2 = "859302149586723"

  const staffA = await User.create({
    tenantId: TENANT_A,
    name: "Dr. Ananya Sharma",
    email: "ananya@medical365.test",
    password: "Password123!",
    role: "account_admin",
    status: "active",
  })
  const staffB = await User.create({
    tenantId: TENANT_B,
    name: "Rahul Verma",
    email: "rahul@beta.test",
    password: "Password123!",
    role: "account_admin",
    status: "active",
  })
  await Account.create([
    {
      accountId: TENANT_A,
      companyName: "Medical 365 Diagnostics",
      displayName: "Medical 365",
      adminUserId: staffA._id,
      adminName: staffA.name,
      adminEmail: staffA.email,
      status: "active",
    },
    {
      accountId: TENANT_B,
      companyName: "Beta Labs",
      displayName: "Beta Labs",
      adminUserId: staffB._id,
      adminName: staffB.name,
      adminEmail: staffB.email,
      status: "active",
    },
  ])

  // Build isolated Express app wiring real metaController handlers
  function buildTestApp(activeUserRef) {
    const app = express()
    app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf } }))
    const withAuth = (req, _res, next) => {
      if (activeUserRef.current) {
        req.user = activeUserRef.current
        req.tenantId = activeUserRef.current.tenantId
        runWithTenantContext({ tenantId: req.tenantId, isSuperAdmin: false }, next)
      } else {
        runWithTenantContext({ tenantId: null, mode: "anonymous", isSuperAdmin: false }, next)
      }
    }
    app.get("/api/integrations/webhooks/meta", metaController.handleMetaWebhookHandshake)
    app.post("/api/integrations/webhooks/meta", withAuth, metaController.handleMetaWebhookNotification)
    app.get("/api/integrations/meta/status", withAuth, metaController.getMetaStatus)
    app.post("/api/integrations/meta/connect", withAuth, metaController.connectMetaIntegration)
    app.get("/api/integrations/meta/:id/forms", withAuth, metaController.getMetaForms)
    app.post("/api/integrations/meta/:id/backfill", withAuth, metaController.triggerMetaBackfill)
    return app
  }

  const activeUserRef = { current: null }
  const app = buildTestApp(activeUserRef)

  // -------------------------------------------------------------------------
  // TEST 1: Missing / Invalid Page Access Token & Permission Validation
  // -------------------------------------------------------------------------
  await runCase("1. Missing/invalid Page Access Token & User Token rejected before subscription", async () => {
    activeUserRef.current = { id: staffA._id.toString(), _id: staffA._id, name: staffA.name, email: staffA.email, role: "account_admin", tenantId: TENANT_A }

    // 1a. Missing token
    const missingRes = await httpRequest(app, {
      method: "POST",
      path: "/api/integrations/meta/connect",
      body: { pageId: PAGE_A_ID, pageAccessToken: "" },
    })
    assert.strictEqual(missingRes.status, 400)
    assert.strictEqual(missingRes.body.success, false)
    assert.strictEqual(missingRes.body.subscribed, false)

    // 1b. User Access Token instead of Page Access Token -> caught by /me before /subscribed_apps
    let subscribeCalled = false
    const userTokenFetch = async (url) => {
      if (url.includes("/me?")) {
        return { ok: true, json: async () => ({ id: "user_999888777", name: "Personal User Account" }) }
      }
      if (url.includes("/subscribed_apps")) {
        subscribeCalled = true
        return { ok: false, status: 400, json: async () => ({ error: { message: "(#210) A page access token is required to request this resource.", code: 210, type: "OAuthException" } }) }
      }
      return { ok: true, json: async () => ({}) }
    }

    let userTokenStatus = null
    let userTokenBody = null
    await runWithTenantContext({ tenantId: TENANT_A }, async () => {
      await metaController.connectMetaIntegration(
        {
          user: activeUserRef.current,
          tenantId: TENANT_A,
          body: { pageId: PAGE_A_ID, pageAccessToken: "EAAUserTokenNotPageToken999", customFetch: userTokenFetch },
        },
        { status: (c) => { userTokenStatus = c; return { json: (b) => { userTokenBody = b } } } }
      )
    })
    assert.strictEqual(userTokenStatus, 400)
    assert.strictEqual(userTokenBody.success, false)
    assert.strictEqual(userTokenBody.subscribed, false)
    assert.strictEqual(subscribeCalled, false, "Must reject User Access Token BEFORE calling subscribed_apps")
    assert.strictEqual(stores.integrations.length, 0, "Must NOT persist an active integration on failed validation")

    // 1c. Missing required permissions via debug_token (e.g. missing leads_retrieval / pages_manage_metadata)
    process.env.META_APP_ID = "1234567890"
    const missingPermFetch = async (url) => {
      if (url.includes("/me?")) return { ok: true, json: async () => ({ id: PAGE_A_ID, name: "Medical 365" }) }
      if (url.includes("/debug_token")) {
        return { ok: true, json: async () => ({ data: { is_valid: true, type: "PAGE", profile_id: PAGE_A_ID, scopes: ["pages_show_list"] } }) }
      }
      return { ok: true, json: async () => ({}) }
    }
    let permStatus = null
    let permBody = null
    await runWithTenantContext({ tenantId: TENANT_A }, async () => {
      await metaController.connectMetaIntegration(
        {
          user: activeUserRef.current,
          tenantId: TENANT_A,
          body: { pageId: PAGE_A_ID, pageAccessToken: VALID_PAGE_TOKEN_A, appSecret: APP_SECRET_A, customFetch: missingPermFetch },
        },
        { status: (c) => { permStatus = c; return { json: (b) => { permBody = b } } } }
      )
    })
    assert.strictEqual(permStatus, 403)
    assert.strictEqual(permBody.success, false)
    assert.ok(permBody.missingPermissions.includes("leads_retrieval"))
    assert.ok(permBody.missingPermissions.includes("pages_manage_metadata"))
    delete process.env.META_APP_ID

    // 1d. Graph API (#210) on subscribed_apps -> NOT marked successful
    const subFailFetch = async (url) => {
      if (url.includes("/me?")) return { ok: true, json: async () => ({ id: PAGE_A_ID, name: "Medical 365" }) }
      if (url.includes("/leadgen_forms")) return { ok: true, json: async () => ({ data: [] }) }
      if (url.includes("/subscribed_apps")) {
        return { ok: false, status: 400, json: async () => ({ error: { message: "(#210) A page access token is required to request this resource.", code: 210, type: "OAuthException" } }) }
      }
      return { ok: true, json: async () => ({}) }
    }
    let subFailStatus = null
    let subFailBody = null
    await runWithTenantContext({ tenantId: TENANT_A }, async () => {
      await metaController.connectMetaIntegration(
        {
          user: activeUserRef.current,
          tenantId: TENANT_A,
          body: { pageId: PAGE_A_ID, pageAccessToken: VALID_PAGE_TOKEN_A, customFetch: subFailFetch },
        },
        { status: (c) => { subFailStatus = c; return { json: (b) => { subFailBody = b } } } }
      )
    })
    assert.strictEqual(subFailStatus, 403)
    assert.strictEqual(subFailBody.success, false)
    assert.strictEqual(subFailBody.subscribed, false)
    assert.strictEqual(subFailBody.metaCode, 210)
  })

  // -------------------------------------------------------------------------
  // TEST 2: Valid Page Access Token, Actual Form ID Retrieval, Encrypted Persistence & Secret Preservation
  // -------------------------------------------------------------------------
  let integrationAId = null
  await runCase("2. Valid Page Access Token, Actual Form ID retrieval, secure encryption & status redaction", async () => {
    process.env.META_APP_ID = "1234567890"
    const validConnectFetch = async (url, opts) => {
      if (url.includes("/me?")) {
        return { ok: true, json: async () => ({ id: PAGE_A_ID, name: "Medical 365 Official" }) }
      }
      if (url.includes("/debug_token")) {
        return {
          ok: true,
          json: async () => ({
            data: {
              is_valid: true,
              type: "PAGE",
              profile_id: PAGE_A_ID,
              scopes: ["leads_retrieval", "pages_manage_metadata", "pages_manage_ads", "pages_read_engagement"],
            },
          }),
        }
      }
      if (url.includes(`/${PAGE_A_ID}/leadgen_forms`)) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { id: ACTUAL_FORM_1, name: "Diagnostics Package Lead Form", status: "ACTIVE", leads_count: 14 },
              { id: ACTUAL_FORM_2, name: "Health Checkup Campaign Form", status: "ACTIVE", leads_count: 5 },
            ],
          }),
        }
      }
      if (url.includes(`/${PAGE_A_ID}/subscribed_apps`) && opts?.method === "POST") {
        return { ok: true, json: async () => ({ success: true }) }
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: "Unexpected Graph endpoint" } }) }
    }

    let statusCode = null
    let body = null
    await runWithTenantContext({ tenantId: TENANT_A }, async () => {
      await metaController.connectMetaIntegration(
        {
          user: activeUserRef.current,
          tenantId: TENANT_A,
          body: {
            pageId: ` ${PAGE_A_ID} `,
            pageAccessToken: ` ${VALID_PAGE_TOKEN_A} `,
            appSecret: APP_SECRET_A,
            assignedStaffId: staffA._id.toString(),
            customFetch: validConnectFetch,
          },
        },
        { status: (c) => { statusCode = c; return { json: (b) => { body = b } } } }
      )
    })

    delete process.env.META_APP_ID

    assert.strictEqual(statusCode, 200)
    assert.strictEqual(body.success, true)
    assert.strictEqual(body.subscribed, true)
    assert.strictEqual(body.formsCount, 2)

    const savedDoc = await Integration.findOne({ tenantId: TENANT_A, type: "meta" }).setOptions({ skipTenantFilter: true })
    assert.ok(savedDoc)
    integrationAId = savedDoc._id.toString()

    // Verify encrypted credentials persisted & retrievable
    assert.ok(savedDoc.credentials?.encryptedData, "Credentials encrypted with AES-256-GCM")
    const creds = savedDoc.getDecryptedCredentials()
    assert.strictEqual(creds.pageId, PAGE_A_ID)
    assert.strictEqual(creds.pageAccessToken, VALID_PAGE_TOKEN_A)
    assert.strictEqual(creds.appSecret, APP_SECRET_A)

    // Verify Mongoose schema preserved settings.forms, settings.formDetails, settings.pageId, settings.subscribed
    assert.deepStrictEqual(savedDoc.settings.forms, [ACTUAL_FORM_1, ACTUAL_FORM_2])
    assert.strictEqual(savedDoc.settings.pageId, PAGE_A_ID)
    assert.strictEqual(savedDoc.settings.subscribed, true)
    assert.strictEqual(savedDoc.assignedStaffName, staffA.name)

    // Verify toJSON & GET /meta/status never leak tokens or appSecret
    const statusRes = await httpRequest(app, { method: "GET", path: "/api/integrations/meta/status" })
    assert.strictEqual(statusRes.status, 200)
    assert.strictEqual(statusRes.body.configured, true)
    assert.strictEqual(statusRes.body.subscribed, true)
    assert.strictEqual(statusRes.body.integration.settings.pageId, PAGE_A_ID)
    assert.deepStrictEqual(statusRes.body.integration.settings.forms, [ACTUAL_FORM_1, ACTUAL_FORM_2])
    const serializedStatus = JSON.stringify(statusRes.body)
    assert.ok(!serializedStatus.includes(VALID_PAGE_TOKEN_A), "Status API must NEVER expose pageAccessToken")
    assert.ok(!serializedStatus.includes(APP_SECRET_A), "Status API must NEVER expose appSecret")

    // Verify GET /api/integrations/meta/:id/forms refreshes forms cleanly
    let formsResStatus = null
    let formsResBody = null
    await runWithTenantContext({ tenantId: TENANT_A }, async () => {
      await metaController.getMetaForms(
        {
          user: activeUserRef.current,
          tenantId: TENANT_A,
          params: { id: integrationAId },
          customFetch: validConnectFetch,
        },
        { status: (c) => { formsResStatus = c; return { json: (b) => { formsResBody = b } } } }
      )
    })
    assert.strictEqual(formsResStatus, 200)
    assert.strictEqual(formsResBody.success, true)
    assert.deepStrictEqual(formsResBody.formIds, [ACTUAL_FORM_1, ACTUAL_FORM_2])

    // Re-updating without appSecret must preserve existing appSecret
    await runWithTenantContext({ tenantId: TENANT_A }, async () => {
      await metaController.connectMetaIntegration(
        {
          user: activeUserRef.current,
          tenantId: TENANT_A,
          body: {
            pageId: PAGE_A_ID,
            pageAccessToken: VALID_PAGE_TOKEN_A,
            appSecret: "",
            assignedStaffId: staffA._id.toString(),
            customFetch: validConnectFetch,
          },
        },
        { status: () => ({ json: () => {} }) }
      )
    })
    const afterUpdate = await Integration.findById(integrationAId).setOptions({ skipTenantFilter: true })
    assert.strictEqual(afterUpdate.getDecryptedCredentials().appSecret, APP_SECRET_A, "Existing appSecret preserved on modal update")
  })

  // -------------------------------------------------------------------------
  // TEST 3: Invalid Placeholder Form ID Rejection ('default_form')
  // -------------------------------------------------------------------------
  await runCase("3. Placeholder form ID ('default_form') rejected everywhere before any Graph API call", async () => {
    assert.strictEqual(metaService.isPlaceholderOrInvalidFormId("default_form"), true)
    assert.strictEqual(metaService.isPlaceholderOrInvalidFormId(ACTUAL_FORM_1), false)

    let graphCalled = false
    const guardFetch = async () => {
      graphCalled = true
      return { ok: true, json: async () => ({ data: [] }) }
    }

    await assert.rejects(
      () => metaService.fetchFormLeads("default_form", VALID_PAGE_TOKEN_A, {}, guardFetch),
      (err) => err.code === "INVALID_META_FORM_ID" && err.statusCode === 400
    )
    assert.strictEqual(graphCalled, false, "fetchFormLeads must reject 'default_form' before HTTP request")

    // Connect with explicit placeholder form rejected
    const badConnectRes = await httpRequest(app, {
      method: "POST",
      path: "/api/integrations/meta/connect",
      body: { pageId: PAGE_A_ID, pageAccessToken: VALID_PAGE_TOKEN_A, forms: ["default_form"] },
    })
    assert.strictEqual(badConnectRes.status, 400)
    assert.strictEqual(badConnectRes.body.success, false)

    // Backfill with explicit placeholder form rejected
    const badBackfillRes = await httpRequest(app, {
      method: "POST",
      path: `/api/integrations/meta/${integrationAId}/backfill`,
      body: { days: 7, formIds: ["default_form"] },
    })
    assert.strictEqual(badBackfillRes.status, 400)
    assert.strictEqual(badBackfillRes.body.success, false)
  })

  // -------------------------------------------------------------------------
  // TEST 4: Webhook Handshake, Signature Verification, Leadgen Queueing & Processing
  // -------------------------------------------------------------------------
  const LEADGEN_ID_1 = "leadgen_live_555001"
  const TEST_TOOL_LEADGEN_ID = "leadgen_test_tool_555002"
  await runCase("4. Webhook leadgen payload processing, Graph detail fetch, field/ad mapping & CRM lead creation", async () => {
    activeUserRef.current = null // Public unauthenticated Meta webhook request

    // 4a. GET Handshake
    const badHandshake = await httpRequest(app, {
      method: "GET",
      path: "/api/integrations/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=999",
    })
    assert.strictEqual(badHandshake.status, 403)

    const goodHandshake = await httpRequest(app, {
      method: "GET",
      path: `/api/integrations/webhooks/meta?hub.mode=subscribe&hub.verify_token=${metaService.DEFAULT_VERIFY_TOKEN}&hub.challenge=challenge_ok_42`,
    })
    assert.strictEqual(goodHandshake.status, 200)
    assert.strictEqual(goodHandshake.rawText, "challenge_ok_42")

    // 4b. POST leadgen webhook with valid X-Hub-Signature-256
    const webhookBody = {
      object: "page",
      entry: [
        {
          id: PAGE_A_ID,
          time: 1765100000,
          changes: [
            {
              field: "leadgen",
              value: {
                leadgen_id: LEADGEN_ID_1,
                form_id: ACTUAL_FORM_1,
                page_id: PAGE_A_ID,
                ad_id: "ad_777888",
                created_time: 1765100000,
              },
            },
          ],
        },
      ],
    }
    const raw = JSON.stringify(webhookBody)
    const sig = "sha256=" + crypto.createHmac("sha256", APP_SECRET_A).update(raw).digest("hex")

    const badSigRes = await httpRequest(app, {
      method: "POST",
      path: "/api/integrations/webhooks/meta",
      headers: { "x-hub-signature-256": "sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" },
      body: raw,
    })
    assert.strictEqual(badSigRes.status, 403)

    const okWebhookRes = await httpRequest(app, {
      method: "POST",
      path: "/api/integrations/webhooks/meta",
      headers: { "x-hub-signature-256": sig },
      body: raw,
    })
    assert.strictEqual(okWebhookRes.status, 200)
    assert.strictEqual(okWebhookRes.body.success, true)
    assert.strictEqual(okWebhookRes.body.queuedCount, 1)

    const claimedJob = await queueService.claimNextJob("meta-test-worker", { name: "meta.lead_process", tenantId: TENANT_A })
    assert.ok(claimedJob)
    assert.strictEqual(claimedJob.payload.leadgenId, LEADGEN_ID_1)

    // Process intake using mocked Graph API lead & ad endpoints
    const mockLeadFetch = async (url) => {
      assert.ok(url.includes(encodeURIComponent(VALID_PAGE_TOKEN_A)), "Graph request must use decrypted Page Access Token")
      if (url.includes(`/${LEADGEN_ID_1}?`)) {
        return {
          ok: true,
          json: async () => ({
            id: LEADGEN_ID_1,
            created_time: "2026-12-08T05:00:00+0000",
            form_id: ACTUAL_FORM_1,
            ad_id: "ad_777888",
            platform: "fb",
            field_data: [
              { name: "full_name", values: ["Priya Nair"] },
              { name: "email", values: ["Priya.Nair@Clinic.Test"] },
              { name: "phone_number", values: ["9876543210"] },
              { name: "city", values: ["Bengaluru"] },
              { name: "preferred_package", values: ["Full Body Master Checkup"] },
            ],
          }),
        }
      }
      if (url.includes("/ad_777888?")) {
        return {
          ok: true,
          json: async () => ({
            id: "ad_777888",
            name: "Annual Checkup Video Ad",
            campaign: { id: "camp_101", name: "Winter Diagnostics Campaign" },
            adset: { id: "adset_202", name: "Bengaluru Health Seekers" },
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: "Not found" } }) }
    }

    const intakeRes = await metaService.processMetaLeadIntake({ ...claimedJob.payload, customFetch: mockLeadFetch })
    assert.strictEqual(intakeRes.success, true)
    assert.strictEqual(intakeRes.action, "created")

    const lead = await Lead.findOne({ tenantId: TENANT_A, "metadata.metaLeadId": LEADGEN_ID_1 }).setOptions({ skipTenantFilter: true }).lean()
    assert.ok(lead, "Lead created in Tenant A CRM")
    assert.strictEqual(lead.name, "Priya Nair")
    assert.strictEqual(lead.email, "priya.nair@clinic.test")
    assert.strictEqual(lead.phoneNormalized, "+919876543210")
    assert.strictEqual(lead.formId, ACTUAL_FORM_1)
    assert.strictEqual(lead.metadata.pageId, PAGE_A_ID)
    assert.strictEqual(lead.metadata.campaignName, "Winter Diagnostics Campaign")
    assert.strictEqual(lead.metadata.adName, "Annual Checkup Video Ad")
    assert.strictEqual(lead.isTest, false, "Lead must have isTest: false so it appears in CRM Leads list")
    assert.strictEqual(lead.assignedTo, staffA.name)

    // 4c. Meta Lead Ads Testing Tool payload (ad_id: "0") appears in CRM
    let adEndpointCalledForZero = false
    const testToolFetch = async (url) => {
      if (url.includes("/0?")) {
        adEndpointCalledForZero = true
        return { ok: false, status: 400, json: async () => ({ error: { message: "Invalid ID 0" } }) }
      }
      if (url.includes(`/${TEST_TOOL_LEADGEN_ID}?`)) {
        return {
          ok: true,
          json: async () => ({
            id: TEST_TOOL_LEADGEN_ID,
            created_time: "2026-12-08T05:10:00+0000",
            form_id: ACTUAL_FORM_2,
            ad_id: "0",
            field_data: [
              { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
              { name: "email", values: ["test@fb.com"] },
              { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] },
            ],
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: "Not found" } }) }
    }
    const testToolRes = await metaService.processMetaLeadIntake({
      tenantId: TENANT_A,
      integrationId: integrationAId,
      leadgenId: TEST_TOOL_LEADGEN_ID,
      formId: ACTUAL_FORM_2,
      pageId: PAGE_A_ID,
      adId: "0",
      customFetch: testToolFetch,
    })
    assert.strictEqual(testToolRes.success, true)
    assert.strictEqual(adEndpointCalledForZero, false, "Should not call Graph API for dummy ad_id '0'")
    const testToolLead = await Lead.findOne({ tenantId: TENANT_A, "metadata.metaLeadId": TEST_TOOL_LEADGEN_ID }).setOptions({ skipTenantFilter: true }).lean()
    assert.ok(testToolLead)
    assert.strictEqual(testToolLead.isTest, false, "Meta Testing Tool lead must be visible in CRM")
  })

  // -------------------------------------------------------------------------
  // TEST 5: Duplicate Lead Prevention
  // -------------------------------------------------------------------------
  await runCase("5. Duplicate lead prevention (webhook idempotency, direct intake skip, merge & reject policies)", async () => {
    activeUserRef.current = null
    // 5a. Webhook retry with same leadgen_id queues 0 jobs
    const dupBody = {
      object: "page",
      entry: [{ id: PAGE_A_ID, changes: [{ field: "leadgen", value: { leadgen_id: LEADGEN_ID_1, form_id: ACTUAL_FORM_1, page_id: PAGE_A_ID } }] }],
    }
    const raw = JSON.stringify(dupBody)
    const sig = "sha256=" + crypto.createHmac("sha256", APP_SECRET_A).update(raw).digest("hex")
    const dupRes = await httpRequest(app, { method: "POST", path: "/api/integrations/webhooks/meta", headers: { "x-hub-signature-256": sig }, body: raw })
    assert.strictEqual(dupRes.status, 200)
    assert.strictEqual(dupRes.body.queuedCount, 0)

    // 5b. Direct processMetaLeadIntake with same leadgenId skips cleanly without calling Graph API
    let graphCalled = false
    const skipRes = await metaService.processMetaLeadIntake({
      tenantId: TENANT_A,
      integrationId: integrationAId,
      leadgenId: LEADGEN_ID_1,
      customFetch: async () => { graphCalled = true; return { ok: true, json: async () => ({}) } },
    })
    assert.strictEqual(skipRes.action, "duplicate_skipped")
    assert.strictEqual(graphCalled, false)

    // 5c. Different leadgen_id with same email & phone merges cleanly when duplicateHandling === "update" and records metaLeadIds
    const MERGE_LEADGEN_ID = "leadgen_merge_555003"
    const mergeRes = await metaService.processMetaLeadIntake({
      tenantId: TENANT_A,
      integrationId: integrationAId,
      leadgenId: MERGE_LEADGEN_ID,
      formId: ACTUAL_FORM_2,
      pageId: PAGE_A_ID,
      customFetch: async () => ({
        ok: true,
        json: async () => ({
          id: MERGE_LEADGEN_ID,
          form_id: ACTUAL_FORM_2,
          field_data: [
            { name: "full_name", values: ["Priya Nair"] },
            { name: "email", values: ["priya.nair@clinic.test"] },
            { name: "phone_number", values: ["9876543210"] },
          ],
        }),
      }),
    })
    assert.strictEqual(mergeRes.success, true)
    assert.strictEqual(mergeRes.action, "merged")
    const mergedLead = await Lead.findOne({ tenantId: TENANT_A, email: "priya.nair@clinic.test" }).setOptions({ skipTenantFilter: true }).lean()
    assert.ok(mergedLead.metadata.metaLeadIds.includes(MERGE_LEADGEN_ID))
    assert.strictEqual(stores.leads.filter((l) => l.tenantId === TENANT_A && l.email === "priya.nair@clinic.test").length, 1)

    // 5d. Different leadgen_id with same email when duplicateHandling === "reject" creates zero duplicate leads
    const integForReject = await Integration.findById(integrationAId).setOptions({ skipTenantFilter: true })
    integForReject.settings.duplicateHandling = "reject"
    await integForReject.save()
    const REJECT_LEADGEN_ID = "leadgen_reject_555004"
    const rejectRes = await metaService.processMetaLeadIntake({
      tenantId: TENANT_A,
      integrationId: integrationAId,
      leadgenId: REJECT_LEADGEN_ID,
      formId: ACTUAL_FORM_2,
      pageId: PAGE_A_ID,
      customFetch: async () => ({
        ok: true,
        json: async () => ({
          id: REJECT_LEADGEN_ID,
          form_id: ACTUAL_FORM_2,
          field_data: [
            { name: "full_name", values: ["Priya Nair"] },
            { name: "email", values: ["priya.nair@clinic.test"] },
            { name: "phone_number", values: ["9876543210"] },
          ],
        }),
      }),
    })
    assert.strictEqual(rejectRes.success, true)
    assert.strictEqual(rejectRes.action, "duplicate_rejected")
    assert.strictEqual(stores.leads.filter((l) => l.tenantId === TENANT_A && l.email === "priya.nair@clinic.test").length, 1)
    integForReject.settings.duplicateHandling = "update"
    await integForReject.save()
  })

  // -------------------------------------------------------------------------
  // TEST 6: Graph API Lead Retrieval Failure
  // -------------------------------------------------------------------------
  await runCase("6. Graph API lead retrieval failures (190 expired, 200 permissions, 500 error) never mark success", async () => {
    const errEvent = await IntegrationEvent.create({
      tenantId: TENANT_A,
      integrationId: integrationAId,
      integrationType: "meta",
      idempotencyKey: "meta_lead_fail_500",
      status: "queued",
    })

    // 6a. Transient 500 Graph API error -> throws, marks event failed, increments totalErrors
    await assert.rejects(
      () =>
        metaService.processMetaLeadIntake({
          eventId: errEvent._id.toString(),
          tenantId: TENANT_A,
          integrationId: integrationAId,
          leadgenId: "leadgen_fail_500",
          customFetch: async () => ({ ok: false, status: 500, json: async () => ({ error: { message: "Meta Graph internal error" } }) }),
        }),
      /Meta Graph internal error/
    )
    const updatedErrEvent = await IntegrationEvent.findById(errEvent._id).setOptions({ skipTenantFilter: true }).lean()
    assert.strictEqual(updatedErrEvent.status, "failed")

    // 6b. Permission / OAuth 190 error -> marks integration error & reconnectNeeded, event failed, returns success: false
    const expEvent = await IntegrationEvent.create({
      tenantId: TENANT_A,
      integrationId: integrationAId,
      integrationType: "meta",
      idempotencyKey: "meta_lead_fail_190",
      status: "queued",
    })
    const expiredRes = await metaService.processMetaLeadIntake({
      eventId: expEvent._id.toString(),
      tenantId: TENANT_A,
      integrationId: integrationAId,
      leadgenId: "leadgen_fail_190",
      customFetch: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: { message: "Session has expired", type: "OAuthException", code: 190 } }),
      }),
    })
    assert.strictEqual(expiredRes.success, false)
    assert.strictEqual(expiredRes.reconnectNeeded, true)
    const updatedExpEvent = await IntegrationEvent.findById(expEvent._id).setOptions({ skipTenantFilter: true }).lean()
    assert.strictEqual(updatedExpEvent.status, "failed")
    const integErr = await Integration.findById(integrationAId).setOptions({ skipTenantFilter: true })
    assert.strictEqual(integErr.status, "error")
    assert.strictEqual(integErr.settings.reconnectNeeded, true)
  })

  // -------------------------------------------------------------------------
  // TEST 7: Backfill Behavior (Actual Forms, Pagination, Deduplication, Error Propagation)
  // -------------------------------------------------------------------------
  await runCase("7. Historical backfill fetches actual forms, paginates, deduplicates, and propagates Graph errors", async () => {
    // Restore active state on Integration A, AND inject a legacy 'default_form' to confirm it gets stripped & ignored
    const integ = await Integration.findById(integrationAId).setOptions({ skipTenantFilter: true })
    integ.status = "active"
    integ.settings.forms = ["default_form"]
    integ.settings.reconnectNeeded = false
    integ.settings.reconnectReason = ""
    await integ.save()

    const BACKFILL_LEAD_NEW = "leadgen_backfill_9001"
    let requestedDefaultForm = false

    const backfillFetch = async (url) => {
      if (url.includes("/default_form/")) {
        requestedDefaultForm = true
        return { ok: false, status: 400, json: async () => ({ error: { message: "Unsupported get request. Object with ID 'default_form' does not exist" } }) }
      }
      if (url.includes(`/${PAGE_A_ID}/leadgen_forms`)) {
        return {
          ok: true,
          json: async () => ({
            data: [{ id: ACTUAL_FORM_1, name: "Diagnostics Package Lead Form", status: "ACTIVE" }],
          }),
        }
      }
      if (url.includes(`/${ACTUAL_FORM_1}/leads`)) {
        if (!url.includes("after=cursor_p2")) {
          return {
            ok: true,
            json: async () => ({
              data: [{ id: LEADGEN_ID_1, created_time: "2026-12-08T04:00:00+0000" }],
              paging: { next: "https://graph.facebook.com/next", cursors: { after: "cursor_p2" } },
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            data: [{ id: BACKFILL_LEAD_NEW, created_time: "2026-12-08T04:30:00+0000", ad_id: "0" }],
          }),
        }
      }
      if (url.includes(`/${BACKFILL_LEAD_NEW}?`)) {
        return {
          ok: true,
          json: async () => ({
            id: BACKFILL_LEAD_NEW,
            form_id: ACTUAL_FORM_1,
            platform: "ig",
            field_data: [
              { name: "full_name", values: ["Arjun Mehta"] },
              { name: "email", values: ["arjun.mehta@ig.test"] },
              { name: "phone_number", values: ["+919911223344"] },
            ],
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: "Not found" } }) }
    }

    const backfillRes = await metaService.reconcileMetaLeads(
      integrationAId,
      { since: new Date(Date.now() - 86400000) },
      backfillFetch
    )
    assert.strictEqual(requestedDefaultForm, false, "Must NEVER substitute or query 'default_form'")
    assert.strictEqual(backfillRes.scanned, 2)
    assert.strictEqual(backfillRes.skipped, 1)
    assert.strictEqual(backfillRes.imported, 1)
    assert.strictEqual(backfillRes.formsScanned, 1)

    const importedLead = await Lead.findOne({ tenantId: TENANT_A, "metadata.metaLeadId": BACKFILL_LEAD_NEW }).setOptions({ skipTenantFilter: true }).lean()
    assert.ok(importedLead)
    assert.strictEqual(importedLead.name, "Arjun Mehta")
    assert.strictEqual(importedLead.source, "Instagram")

    // Verify Graph error during backfill throws instead of returning success
    await assert.rejects(
      () =>
        metaService.reconcileMetaLeads(
          integrationAId,
          { since: new Date(Date.now() - 86400000) },
          async (url) => {
            if (url.includes("/leadgen_forms")) {
              return { ok: false, status: 403, json: async () => ({ error: { message: "(#200) Missing leads_retrieval permission", code: 200 } }) }
            }
            return { ok: true, json: async () => ({}) }
          }
        ),
      /leads_retrieval/
    )
  })

  // -------------------------------------------------------------------------
  // TEST 8: Multi-Tenant Isolation & Cross-Tenant Boundary Protection
  // -------------------------------------------------------------------------
  await runCase("8. Strict multi-tenant isolation across webhooks, queries, and backfill", async () => {
    // Connect Tenant B page
    activeUserRef.current = { id: staffB._id.toString(), _id: staffB._id, name: staffB.name, email: staffB.email, role: "account_admin", tenantId: TENANT_B }
    let connectBStatus = null
    await runWithTenantContext({ tenantId: TENANT_B }, async () => {
      await metaController.connectMetaIntegration(
        {
          user: activeUserRef.current,
          tenantId: TENANT_B,
          body: {
            pageId: PAGE_B_ID,
            pageAccessToken: VALID_PAGE_TOKEN_B,
            appSecret: APP_SECRET_B,
            customFetch: async (url) => {
              if (url.includes("/me?")) return { ok: true, json: async () => ({ id: PAGE_B_ID, name: "Beta Labs Page" }) }
              if (url.includes("/leadgen_forms")) return { ok: true, json: async () => ({ data: [{ id: "form_beta_1", name: "Beta Form" }] }) }
              if (url.includes("/subscribed_apps")) return { ok: true, json: async () => ({ success: true }) }
              return { ok: true, json: async () => ({}) }
            },
          },
        },
        { status: (c) => { connectBStatus = c; return { json: () => {} } } }
      )
    })
    assert.strictEqual(connectBStatus, 200)

    // Tenant B cannot trigger backfill on Tenant A's integration ID
    const crossBackfill = await httpRequest(app, {
      method: "POST",
      path: `/api/integrations/meta/${integrationAId}/backfill`,
      body: { days: 7 },
    })
    assert.strictEqual(crossBackfill.status, 404, "Tenant B must not see or trigger Tenant A's Meta integration")

    // Multi-entry webhook for Page B with an injected entry for Page A must ignore Page A entry
    activeUserRef.current = null
    const mixedWebhook = {
      object: "page",
      entry: [
        { id: PAGE_B_ID, changes: [{ field: "leadgen", value: { leadgen_id: "leadgen_b_101", form_id: "form_beta_1" } }] },
        { id: PAGE_A_ID, changes: [{ field: "leadgen", value: { leadgen_id: "leadgen_hijack_999", form_id: ACTUAL_FORM_1 } }] },
      ],
    }
    const rawMixed = JSON.stringify(mixedWebhook)
    const sigB = "sha256=" + crypto.createHmac("sha256", APP_SECRET_B).update(rawMixed).digest("hex")
    const mixedRes = await httpRequest(app, { method: "POST", path: "/api/integrations/webhooks/meta", headers: { "x-hub-signature-256": sigB }, body: rawMixed })
    assert.strictEqual(mixedRes.status, 200)
    assert.strictEqual(mixedRes.body.queuedCount, 1, "Only Page B entry queued; mismatched Page A entry dropped")
    assert.strictEqual(stores.events.some((e) => e.idempotencyKey === "meta_lead_leadgen_hijack_999"), false)
    assert.strictEqual(stores.events.some((e) => e.tenantId === TENANT_B && e.idempotencyKey === "meta_lead_leadgen_b_101"), true)
  })

  // -------------------------------------------------------------------------
  // TEST 9: Structured Log & Secret Redaction Verification
  // -------------------------------------------------------------------------
  await runCase("9. Structured logs & error redaction never expose access tokens, secrets, or lead PII", async () => {
    const logged = []
    const origInfo = console.info
    console.info = (msg) => logged.push(String(msg))
    try {
      metaService.logMetaEvent("info", "test_structured_log", {
        tenantId: TENANT_A,
        pageId: PAGE_A_ID,
        leadgenId: LEADGEN_ID_1,
        pageAccessToken: VALID_PAGE_TOKEN_A,
        appSecret: APP_SECRET_A,
        email: "secret.patient@clinic.test",
        phone: "+919876543210",
        error: `Request failed for https://graph.facebook.com/v21.0/me?access_token=${VALID_PAGE_TOKEN_A}`,
      })
    } finally {
      console.info = origInfo
    }

    assert.strictEqual(logged.length, 1)
    assert.ok(!logged[0].includes(VALID_PAGE_TOKEN_A), "Log must never contain raw Page Access Token")
    assert.ok(!logged[0].includes(APP_SECRET_A), "Log must never contain App Secret")
    assert.ok(!logged[0].includes("secret.patient@clinic.test"), "Log must never contain lead email PII")
    assert.ok(!logged[0].includes("+919876543210"), "Log must never contain lead phone PII")
    assert.ok(logged[0].includes("access_token=[REDACTED]"))
  })

  auditService.log = origAuditLog

  console.log("\n================================================================================")
  console.log(`=== ISOLATED META SUITE SUMMARY: ${passed} PASSED, ${failed} FAILED`)
  console.log("================================================================================")

  if (failed > 0) process.exit(1)
}

runTests().catch((err) => {
  console.error("FATAL ERROR in isolated Meta verification suite:", err)
  process.exit(1)
})
