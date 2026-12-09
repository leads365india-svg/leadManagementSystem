const { Integration } = require("../models/Integration")
const User = require("../models/User")
const Team = require("../models/Team")
const Workspace = require("../models/Workspace")
const Account = require("../models/Account")
const audit = require("../services/auditService")
const directoryService = require("../services/directoryLeadFeedService")
const { hashApiKey, maskSecret } = require("../utils/cryptoUtils")

/**
 * Leads-365 CRM - Directory & Portal Lead Feeds Controller
 *
 * Handles Justdial, 99acres, Housing.com, and Yellow Pages integrations:
 * - GET  /api/integrations/:provider/status
 * - PUT  /api/integrations/:provider/config
 * - POST /api/integrations/:provider/connect
 * - POST /api/integrations/:provider/rotate-key
 * - POST /api/integrations/:provider/test
 * - GET/POST /api/integrations/webhooks/:provider/:tenantId/:webhookToken
 * - GET/POST /api/integrations/webhooks/:provider/:tenantId
 * - GET/POST /api/integrations/webhooks/:provider
 */

const ALLOWED_LEAD_STAGES = new Set(["New", "Engaged", "Proposal Sent", "Closed-Won", "Closed-Lost"])
const ALLOWED_DUPLICATE_HANDLING = new Set(["reject", "update", "allow"])

function getBaseOrigin(req) {
  const protocol = req.headers?.["x-forwarded-proto"] || req.protocol || "http"
  const host =
    req.headers?.["x-forwarded-host"] ||
    (typeof req.get === "function" ? req.get("host") : null) ||
    "localhost:5000"
  return `${protocol}://${host}`
}

function buildTokenizedWebhookUrl(req, provider, tenantId, plaintextSecret = "") {
  const base = `${getBaseOrigin(req)}/api/integrations/webhooks/${provider}/${tenantId}`
  if (plaintextSecret && typeof plaintextSecret === "string" && plaintextSecret.trim()) {
    return `${base}/${plaintextSecret.trim()}`
  }
  return base
}

function extractIncomingSecret(req) {
  const params = req.params || {}
  const headers = req.headers || {}
  const query = req.query || {}
  const body = req.body && typeof req.body === "object" ? req.body : {}

  // 1. Primary: URL-embedded webhook token (/webhooks/:provider/:tenantId/:webhookToken)
  if (typeof params.webhookToken === "string" && params.webhookToken.trim()) {
    return params.webhookToken.trim()
  }

  // 2. HTTP headers
  let secret =
    headers["x-webhook-secret"] ||
    headers["x-api-key"] ||
    headers["x-directory-secret"] ||
    null

  if (!secret && headers.authorization) {
    const authHeader = String(headers.authorization).trim()
    secret = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader
  }

  // 3. Query or body parameters
  if (!secret) {
    secret =
      query.token ||
      query.secret ||
      query.webhookSecret ||
      query.webhook_secret ||
      query.api_key ||
      query.apiKey ||
      body.token ||
      body.secret ||
      body.webhookSecret ||
      body.webhook_secret ||
      body.api_key ||
      body.apiKey ||
      null
  }

  return typeof secret === "string" ? secret.trim() : ""
}

function sanitizeInboundPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const AUTH_KEYS = new Set([
    "secret",
    "webhooksecret",
    "webhook_secret",
    "token",
    "api_key",
    "apikey",
    "tenantid",
    "tenant_id",
  ])
  const cleaned = {}
  for (const [k, v] of Object.entries(raw)) {
    if (AUTH_KEYS.has(String(k).toLowerCase())) continue
    cleaned[k] = v
  }
  return cleaned
}

function formatIntegrationSummary(req, provider, tenantId, integration, cfg) {
  let creds = null
  if (integration && typeof integration.getDecryptedCredentials === "function") {
    try {
      creds = integration.getDecryptedCredentials()
    } catch (_e) {
      creds = null
    }
  }

  const stats = integration?.stats || {}
  const providerApiKey = creds?.providerApiKey ? String(creds.providerApiKey) : ""
  const webhookSecret = creds?.webhookSecret ? String(creds.webhookSecret) : ""
  const hasWebhookSecret = Boolean(integration?.apiKeyHash || webhookSecret)

  return {
    webhookUrl: buildTokenizedWebhookUrl(req, provider, tenantId, webhookSecret),
    webhookBaseUrl: buildTokenizedWebhookUrl(req, provider, tenantId, ""),
    config: {
      id: integration?._id ? integration._id.toString() : null,
      name: integration?.name || cfg.defaultName,
      leadSource: integration?.settings?.leadSource || cfg.defaultSource,
      defaultStatus: integration?.settings?.defaultStatus || "New",
      assignedStaffId: integration?.assignedStaffId || "unassigned",
      assignedStaffName: integration?.assignedStaffName || "Unassigned",
      defaultTeamId: integration?.settings?.defaultTeamId ? integration.settings.defaultTeamId.toString() : "",
      defaultTeamName: integration?.settings?.defaultTeamName || "",
      workspaceId: integration?.workspaceId ? integration.workspaceId.toString() : "",
      autoDeduplication: integration ? integration.settings?.autoDeduplication !== false : true,
      duplicateHandling: integration?.settings?.duplicateHandling || "reject",
      dedupWindowHours: integration?.settings?.dedupWindowHours || 24,
      parentId: integration?.settings?.parentId || creds?.parentId || "",
      username: integration?.settings?.username || creds?.username || "",
      profileId: integration?.settings?.profileId || creds?.profileId || "",
      listingId: integration?.settings?.listingId || creds?.listingId || "",
      vendorId: integration?.settings?.vendorId || creds?.vendorId || "",
      clientId: integration?.settings?.clientId || creds?.clientId || "",
      hasProviderApiKey: Boolean(providerApiKey),
      providerApiKeyMasked: providerApiKey ? maskSecret(providerApiKey) : "",
      hasWebhookSecret,
      webhookSecretMasked:
        integration?.apiKeyMasked || (webhookSecret ? maskSecret(webhookSecret) : ""),
      apiKeyLastRotatedAt: integration?.apiKeyLastRotatedAt || null,
      credentialHints: cfg.credentialHints,
    },
    stats: {
      totalReceived: stats.totalReceived || 0,
      totalSuccess: stats.totalSuccess || 0,
      totalDuplicates: stats.totalDuplicates || 0,
      totalErrors: stats.totalErrors || 0,
      lastReceivedAt: stats.lastReceivedAt || null,
      lastSuccessAt: stats.lastSuccessAt || null,
      lastEventAt: stats.lastReceivedAt || null,
      lastSyncAt: stats.lastSuccessAt || stats.lastReceivedAt || null,
      lastErrorAt: stats.lastErrorAt || null,
      lastErrorMessage: stats.lastErrorMessage || "",
    },
  }
}

/**
 * GET /api/integrations/:provider/status
 */
const getDirectoryStatus = async (req, res) => {
  try {
    const provider = req.params.provider
    const cfg = directoryService.getDirectoryProviderConfig(provider)
    if (!cfg) {
      return res.status(400).json({ success: false, error: `Unsupported provider: ${provider}` })
    }

    const tenantId = req.user?.tenantId || req.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Missing tenant context" })
    }

    const [integration, staffMembers, teams, workspaces, account] = await Promise.all([
      Integration.findOne({ tenantId, type: provider }).setOptions({ skipTenantFilter: true }),
      User.find({ tenantId, status: "active" }).select("_id name email role").lean(),
      Team.find({ tenantId, isActive: { $ne: false } }).select("_id name").lean(),
      Workspace.find({
        tenantId,
        status: { $ne: "archived" },
        isSystemManaged: { $ne: true },
      })
        .select("_id name slug isDefault")
        .sort({ isDefault: -1, createdAt: 1 })
        .lean(),
      Account.findOne({ accountId: tenantId }).select("workspaceModeEnabled").lean(),
    ])

    const formatted = formatIntegrationSummary(req, provider, tenantId, integration, cfg)
    const isConfigured = Boolean(integration)
    const isEnabled = Boolean(integration && integration.status === "active")

    return res.status(200).json({
      success: true,
      provider,
      displayName: cfg.displayName,
      configured: isConfigured,
      enabled: isEnabled,
      status: isConfigured ? (isEnabled ? "active" : "inactive") : "disconnected",
      ...formatted,
      samplePayload: directoryService.buildRealisticSamplePayload(provider, "DEMO", integration),
      workspaceModeEnabled: Boolean(account?.workspaceModeEnabled),
      staff: staffMembers.map((s) => ({
        id: s._id.toString(),
        name: s.name,
        email: s.email,
        role: s.role,
      })),
      teams: teams.map((t) => ({
        id: t._id.toString(),
        name: t.name,
      })),
      workspaces: workspaces.map((w) => ({
        id: w._id.toString(),
        name: w.name,
        slug: w.slug,
        isDefault: Boolean(w.isDefault),
      })),
    })
  } catch (err) {
    console.error("[Directory Status Error]:", err)
    return res.status(500).json({
      success: false,
      error: `Failed to retrieve integration status: ${err.message}`,
    })
  }
}

/**
 * PUT /api/integrations/:provider/config
 * POST /api/integrations/:provider/connect
 */
const saveDirectoryConfig = async (req, res) => {
  try {
    const provider = req.params.provider
    const cfg = directoryService.getDirectoryProviderConfig(provider)
    if (!cfg) {
      return res.status(400).json({ success: false, error: `Unsupported provider: ${provider}` })
    }

    const tenantId = req.user?.tenantId || req.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Missing tenant context" })
    }

    const body = req.body || {}
    const {
      enabled,
      status,
      name,
      apiKey,
      password,
      providerApiKey,
      clearProviderApiKey = false,
      parentId,
      username,
      profileId,
      listingId,
      clientId,
      vendorId,
      webhookSecret,
      leadSource,
      defaultLeadSource,
      defaultStatus,
      defaultStage,
      assignedStaffId,
      defaultTeamId,
      workspaceId,
      autoDeduplication,
      duplicateHandling,
      dedupWindowHours,
    } = body

    let resolvedStaffId = "unassigned"
    let resolvedStaffName = "Unassigned"
    if (assignedStaffId && assignedStaffId !== "unassigned") {
      const staffUser = await User.findOne({
        _id: assignedStaffId,
        tenantId,
        status: "active",
      }).lean()
      if (!staffUser) {
        return res.status(400).json({
          success: false,
          error: "Selected assignee does not exist or is inactive in this account",
        })
      }
      resolvedStaffId = staffUser._id.toString()
      resolvedStaffName = staffUser.name
    }

    let resolvedTeamId = null
    let resolvedTeamName = ""
    if (defaultTeamId && defaultTeamId !== "none") {
      const teamDoc = await Team.findOne({
        _id: defaultTeamId,
        tenantId,
        isActive: { $ne: false },
      }).lean()
      if (!teamDoc) {
        return res.status(400).json({
          success: false,
          error: "Selected team does not exist or is inactive in this account",
        })
      }
      resolvedTeamId = teamDoc._id
      resolvedTeamName = teamDoc.name
    }

    let resolvedWorkspaceId = null
    if (workspaceId && workspaceId !== "all" && workspaceId !== "none") {
      const wsDoc = await Workspace.findOne({
        _id: workspaceId,
        tenantId,
        status: { $ne: "archived" },
      }).lean()
      if (!wsDoc) {
        return res.status(400).json({
          success: false,
          error: "Selected workspace does not exist or is archived in this account",
        })
      }
      resolvedWorkspaceId = wsDoc._id
    }

    let integration = await Integration.findOne({
      tenantId,
      type: provider,
    }).setOptions({ skipTenantFilter: true })

    const isNew = !integration
    let existingCreds = {}
    if (integration) {
      try {
        existingCreds = integration.getDecryptedCredentials() || {}
      } catch (_e) {
        existingCreds = {}
      }
    }

    const isEnabled =
      typeof enabled === "boolean"
        ? enabled
        : status !== undefined
        ? status === "active"
        : integration
        ? integration.status === "active"
        : true

    const resolvedLeadSource =
      typeof (leadSource || defaultLeadSource) === "string" && (leadSource || defaultLeadSource).trim()
        ? (leadSource || defaultLeadSource).trim()
        : integration?.settings?.leadSource || cfg.defaultSource

    const candidateStage = defaultStatus || defaultStage || integration?.settings?.defaultStatus || "New"
    if (!ALLOWED_LEAD_STAGES.has(candidateStage)) {
      return res.status(400).json({
        success: false,
        error: `Invalid default lead stage '${candidateStage}'. Allowed: ${Array.from(ALLOWED_LEAD_STAGES).join(", ")}`,
      })
    }

    const resolvedAutoDedup =
      typeof autoDeduplication === "boolean"
        ? autoDeduplication
        : integration
        ? integration.settings?.autoDeduplication !== false
        : true

    let resolvedDuplicateHandling =
      ALLOWED_DUPLICATE_HANDLING.has(duplicateHandling)
        ? duplicateHandling
        : integration?.settings?.duplicateHandling || "reject"

    if (!resolvedAutoDedup) {
      resolvedDuplicateHandling = "allow"
    } else if (resolvedDuplicateHandling === "allow") {
      resolvedDuplicateHandling = "reject"
    }

    const resolvedWindowHours =
      dedupWindowHours !== undefined && !isNaN(Number(dedupWindowHours))
        ? Math.min(720, Math.max(1, Number(dedupWindowHours)))
        : integration?.settings?.dedupWindowHours || 24

    const rawApiInput = providerApiKey ?? apiKey ?? password
    const incomingApiKey = typeof rawApiInput === "string" ? rawApiInput.trim() : ""
    const nextProviderApiKey = clearProviderApiKey
      ? ""
      : incomingApiKey || existingCreds.providerApiKey || ""

    const nextParentId =
      parentId !== undefined ? String(parentId || "").trim() : existingCreds.parentId || integration?.settings?.parentId || ""
    const nextUsername =
      username !== undefined ? String(username || "").trim() : existingCreds.username || integration?.settings?.username || ""
    const nextProfileId =
      profileId !== undefined ? String(profileId || "").trim() : existingCreds.profileId || integration?.settings?.profileId || ""
    const nextListingId =
      listingId !== undefined ? String(listingId || "").trim() : existingCreds.listingId || integration?.settings?.listingId || ""
    const nextClientId =
      clientId !== undefined ? String(clientId || "").trim() : existingCreds.clientId || integration?.settings?.clientId || ""
    const nextVendorId =
      vendorId !== undefined ? String(vendorId || "").trim() : existingCreds.vendorId || integration?.settings?.vendorId || ""

    let rawWebhookSecretOnce = null
    let nextWebhookSecret = existingCreds.webhookSecret || ""
    let nextKeyHash = integration?.apiKeyHash || null
    let nextKeyMasked = integration?.apiKeyMasked || ""
    let nextRotatedAt = integration?.apiKeyLastRotatedAt || null

    if (typeof webhookSecret === "string" && webhookSecret.trim()) {
      if (webhookSecret.trim().length < 8) {
        return res.status(400).json({
          success: false,
          error: "Webhook secret token must be at least 8 characters long",
        })
      }
      nextWebhookSecret = webhookSecret.trim()
      nextKeyHash = hashApiKey(nextWebhookSecret)
      nextKeyMasked = maskSecret(nextWebhookSecret)
      nextRotatedAt = new Date()
      rawWebhookSecretOnce = nextWebhookSecret
    } else if (!nextWebhookSecret || !nextKeyHash) {
      const generated = directoryService.generateDirectorySecret(provider)
      nextWebhookSecret = generated.rawSecret
      nextKeyHash = generated.keyHash
      nextKeyMasked = generated.maskedSecret
      nextRotatedAt = new Date()
      rawWebhookSecretOnce = generated.rawSecret
    }

    if (!integration) {
      integration = new Integration({
        tenantId,
        type: provider,
        name: typeof name === "string" && name.trim() ? name.trim() : cfg.defaultName,
        status: isEnabled ? "active" : "inactive",
        workspaceId: resolvedWorkspaceId,
        apiKeyHash: nextKeyHash,
        apiKeyMasked: nextKeyMasked,
        apiKeyLastRotatedAt: nextRotatedAt,
        assignedStaffId: resolvedStaffId,
        assignedStaffName: resolvedStaffName,
        settings: {
          leadSource: resolvedLeadSource,
          defaultStatus: candidateStage,
          autoDeduplication: resolvedAutoDedup,
          duplicateHandling: resolvedDuplicateHandling,
          dedupWindowHours: resolvedWindowHours,
          defaultTeamId: resolvedTeamId,
          defaultTeamName: resolvedTeamName,
          parentId: nextParentId,
          username: nextUsername,
          profileId: nextProfileId,
          listingId: nextListingId,
          vendorId: nextVendorId,
          clientId: nextClientId,
        },
      })
    } else {
      if (typeof name === "string" && name.trim()) integration.name = name.trim()
      integration.status = isEnabled ? "active" : "inactive"
      if (workspaceId !== undefined) {
        integration.workspaceId = resolvedWorkspaceId
      }
      integration.apiKeyHash = nextKeyHash
      integration.apiKeyMasked = nextKeyMasked
      if (nextRotatedAt) integration.apiKeyLastRotatedAt = nextRotatedAt
      if (assignedStaffId !== undefined) {
        integration.assignedStaffId = resolvedStaffId
        integration.assignedStaffName = resolvedStaffName
      }
      integration.settings = {
        ...(integration.settings?.toObject ? integration.settings.toObject() : integration.settings || {}),
        leadSource: resolvedLeadSource,
        defaultStatus: candidateStage,
        autoDeduplication: resolvedAutoDedup,
        duplicateHandling: resolvedDuplicateHandling,
        dedupWindowHours: resolvedWindowHours,
        parentId: nextParentId,
        username: nextUsername,
        profileId: nextProfileId,
        listingId: nextListingId,
        vendorId: nextVendorId,
        clientId: nextClientId,
        ...(defaultTeamId !== undefined
          ? { defaultTeamId: resolvedTeamId, defaultTeamName: resolvedTeamName }
          : {}),
      }
    }

    integration.setCredentials({
      webhookSecret: nextWebhookSecret,
      providerApiKey: nextProviderApiKey,
      parentId: nextParentId,
      username: nextUsername,
      profileId: nextProfileId,
      listingId: nextListingId,
      clientId: nextClientId,
      vendorId: nextVendorId,
    })

    await integration.save()

    await audit.log({
      tenantId,
      actor: req.user,
      action: isNew ? "integration.create" : audit.AUDIT_ACTIONS.INTEGRATION_CONFIG_UPDATE,
      entity: "integration",
      entityId: integration._id,
      summary: `${isNew ? "Configured" : "Updated"} ${cfg.displayName} lead feed integration`,
      details: {
        provider,
        enabled: integration.status === "active",
        leadSource: resolvedLeadSource,
        defaultStatus: candidateStage,
        assignedStaffName: integration.assignedStaffName,
        workspaceId: integration.workspaceId ? integration.workspaceId.toString() : null,
        autoDeduplication: resolvedAutoDedup,
        duplicateHandling: resolvedDuplicateHandling,
      },
      req,
    })

    const formatted = formatIntegrationSummary(req, provider, tenantId, integration, cfg)

    return res.status(200).json({
      success: true,
      message: `${cfg.displayName} configuration saved successfully`,
      provider,
      configured: true,
      enabled: integration.status === "active",
      status: integration.status,
      rawWebhookSecret: rawWebhookSecretOnce,
      ...formatted,
    })
  } catch (err) {
    console.error("[Save Directory Config Error]:", err)
    return res.status(500).json({
      success: false,
      error: `Failed to save integration configuration: ${err.message}`,
    })
  }
}

/**
 * POST /api/integrations/:provider/rotate-key
 */
const rotateDirectoryKey = async (req, res) => {
  try {
    const provider = req.params.provider
    const cfg = directoryService.getDirectoryProviderConfig(provider)
    if (!cfg) {
      return res.status(400).json({ success: false, error: `Unsupported provider: ${provider}` })
    }

    const tenantId = req.user?.tenantId || req.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Missing tenant context" })
    }

    const { rawSecret, keyHash, maskedSecret } = directoryService.generateDirectorySecret(provider)
    const rotatedAt = new Date()

    let integration = await Integration.findOne({
      tenantId,
      type: provider,
    }).setOptions({ skipTenantFilter: true })

    let existingCreds = {}
    if (integration) {
      try {
        existingCreds = integration.getDecryptedCredentials() || {}
      } catch (_e) {
        existingCreds = {}
      }
      integration.apiKeyHash = keyHash
      integration.apiKeyMasked = maskedSecret
      integration.apiKeyLastRotatedAt = rotatedAt
    } else {
      integration = new Integration({
        tenantId,
        type: provider,
        name: cfg.defaultName,
        status: "active",
        apiKeyHash: keyHash,
        apiKeyMasked: maskedSecret,
        apiKeyLastRotatedAt: rotatedAt,
        settings: {
          leadSource: cfg.defaultSource,
          defaultStatus: "New",
          autoDeduplication: true,
          duplicateHandling: "reject",
        },
      })
    }

    integration.setCredentials({
      ...existingCreds,
      webhookSecret: rawSecret,
    })
    await integration.save()

    await audit.log({
      tenantId,
      actor: req.user,
      action: audit.AUDIT_ACTIONS.INTEGRATION_KEY_ROTATE,
      entity: "integration",
      entityId: integration._id,
      summary: `Regenerated ${cfg.displayName} webhook secret (${maskedSecret})`,
      details: { provider, maskedSecret, rotatedAt },
      req,
    })

    return res.status(200).json({
      success: true,
      message: `${cfg.displayName} webhook token regenerated. Previous URL token is now invalid.`,
      rawWebhookSecret: rawSecret,
      webhookSecretMasked: maskedSecret,
      webhookUrl: buildTokenizedWebhookUrl(req, provider, tenantId, rawSecret),
      apiKeyLastRotatedAt: rotatedAt,
    })
  } catch (err) {
    console.error("[Rotate Directory Key Error]:", err)
    return res.status(500).json({
      success: false,
      error: `Failed to regenerate webhook token: ${err.message}`,
    })
  }
}

/**
 * POST /api/integrations/:provider/test
 */
const sendDirectoryTestLead = async (req, res) => {
  try {
    const provider = req.params.provider
    const cfg = directoryService.getDirectoryProviderConfig(provider)
    if (!cfg) {
      return res.status(400).json({ success: false, error: `Unsupported provider: ${provider}` })
    }

    const tenantId = req.user?.tenantId || req.tenantId
    if (!tenantId) {
      return res.status(400).json({ success: false, error: "Missing tenant context" })
    }

    const integration = await Integration.findOne({
      tenantId,
      type: provider,
    }).setOptions({ skipTenantFilter: true })

    const createRealLead = req.body?.createRealLead === true || req.body?.isTest === false
    const customPayload = req.body?.payload && typeof req.body.payload === "object" ? req.body.payload : null
    const samplePayload =
      customPayload || directoryService.buildRealisticSamplePayload(provider, Date.now(), integration)
    if (!createRealLead) {
      samplePayload.is_test = true
    } else {
      delete samplePayload.is_test
      delete samplePayload.isTest
    }

    const result = await directoryService.processDirectoryLead({
      provider,
      payload: samplePayload,
      integration,
      tenantId,
      headers: { ...(req.headers || {}), "x-test-simulation": "true" },
      ip: req.ip || "127.0.0.1",
      isSimulatedTest: !createRealLead,
      createRealLead,
    })

    const { httpStatus, ...publicResult } = result
    return res.status(httpStatus || 200).json({
      ...publicResult,
      sampleDispatched: samplePayload,
    })
  } catch (err) {
    console.error("[Send Directory Test Lead Error]:", err)
    return res.status(500).json({
      success: false,
      error: `Failed to execute ${req.params.provider} test submission: ${err.message}`,
    })
  }
}

/**
 * GET/POST /api/integrations/webhooks/:provider/:tenantId/:webhookToken
 * GET/POST /api/integrations/webhooks/:provider/:tenantId
 * GET/POST /api/integrations/webhooks/:provider
 *
 * Public tenant-scoped webhook receiver supporting:
 * - URL-embedded webhook tokens (no custom headers needed)
 * - GET query params (Justdial)
 * - POST application/json & application/x-www-form-urlencoded (99acres, Housing.com, Yellow Pages)
 */
const handleDirectoryWebhook = async (req, res) => {
  try {
    const provider = req.params.provider
    const cfg = directoryService.getDirectoryProviderConfig(provider)
    if (!cfg) {
      return res.status(404).json({ success: false, error: `Unknown integration provider: ${provider}` })
    }

    const incomingSecret = extractIncomingSecret(req)
    if (!incomingSecret) {
      return res.status(401).json({
        success: false,
        status: "UNAUTHORIZED",
        error: `Unauthorized: Missing ${cfg.displayName} webhook token or API key.`,
      })
    }

    const requestedTenantId =
      req.params.tenantId ||
      req.query?.tenantId ||
      req.query?.tenant_id ||
      (req.body && typeof req.body === "object" ? req.body.tenantId || req.body.tenant_id : null) ||
      null

    const cleanTenantId = requestedTenantId ? String(requestedTenantId).trim() : null
    let integration = null

    if (cleanTenantId) {
      integration = await Integration.findOne({
        tenantId: cleanTenantId,
        type: provider,
      }).setOptions({ skipTenantFilter: true })

      if (!integration || !directoryService.verifyWebhookRequestSecret(incomingSecret, integration)) {
        return res.status(401).json({
          success: false,
          status: "UNAUTHORIZED",
          error: `Unauthorized: Invalid ${cfg.displayName} webhook token for tenant.`,
        })
      }
    } else {
      const keyHash = hashApiKey(incomingSecret)
      integration = await Integration.findOne({
        type: provider,
        apiKeyHash: keyHash,
      }).setOptions({ skipTenantFilter: true })

      if (!integration || !directoryService.verifyWebhookRequestSecret(incomingSecret, integration)) {
        return res.status(401).json({
          success: false,
          status: "UNAUTHORIZED",
          error: `Unauthorized: Invalid or revoked ${cfg.displayName} webhook token.`,
        })
      }
    }

    const queryObj = req.query && typeof req.query === "object" ? req.query : {}
    const bodyObj =
      req.method !== "GET" && req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {}
    const mergedRaw = req.method === "GET" ? queryObj : { ...queryObj, ...bodyObj }

    const payload = sanitizeInboundPayload(mergedRaw)
    if (!payload || Object.keys(payload).length === 0) {
      return res.status(400).json({
        success: false,
        status: "INVALID_PAYLOAD",
        error: `Bad Request: Empty ${cfg.displayName} webhook payload.`,
      })
    }

    const result = await directoryService.processDirectoryLead({
      provider,
      payload,
      integration,
      tenantId: integration.tenantId,
      headers: req.headers || {},
      ip: req.ip || req.headers?.["x-forwarded-for"] || "unknown",
    })

    const { httpStatus, ...publicBody } = result
    return res.status(httpStatus || (result.success ? 200 : 400)).json(publicBody)
  } catch (err) {
    console.error("[Directory Webhook Error]:", err)
    return res.status(500).json({
      success: false,
      error: `Failed to process webhook: ${err.message}`,
    })
  }
}

module.exports = {
  getDirectoryStatus,
  saveDirectoryConfig,
  rotateDirectoryKey,
  sendDirectoryTestLead,
  handleDirectoryWebhook,
}
