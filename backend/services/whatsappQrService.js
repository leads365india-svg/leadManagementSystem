const qrcode = require("qrcode")
const WhatsAppQrSession = require("../models/WhatsAppQrSession")
const WhatsAppQrAuth = require("../models/WhatsAppQrAuth")
const { WhatsAppMessage } = require("../models/WhatsAppMessage")
const Lead = require("../models/Lead")
const TenantPhoneContact = require("../models/TenantPhoneContact")
const WhatsAppSuppressedNumber = require("../models/WhatsAppSuppressedNumber")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
const { activity } = require("./activityService")

/**
 * Multi-Tenant WhatsApp QR Sync Service (using @whiskeysockets/baileys)
 * 
 * Enables tenants to scan a QR code from WhatsApp / WhatsApp Business App on their phone
 * to mirror both incoming customer messages and phone-sent outbound messages in CRM Leads.
 * 
 * Features:
 * - Multi-tenant in-memory socket registry (Map<tenantId, ...>)
 * - MongoDB-backed Baileys auth state adapter (survives container redeploys & restarts)
 * - Auto-reconnection on transient network disconnects
 * - Auto-clean on DisconnectReason.loggedOut
 * - Automatic Lead matching/creation and chronological message mirroring
 */

// In-memory active sockets registry: Map<tenantId, { sock, qrDataUrl, reconnectTimer, isConnecting, intentionalDisconnect }>
const activeSessions = new Map()

// Silent logger for Baileys to keep console clean
const silentLogger = {
  level: "silent",
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child: () => silentLogger,
}

/**
 * MongoDB-backed Baileys Auth State Adapter
 */
async function useMongoAuthState(tenantId) {
  const baileys = await import("@whiskeysockets/baileys")
  const { initAuthCreds, BufferJSON, proto } = baileys

  let creds
  const credsDoc = await WhatsAppQrAuth.findOne({ tenantId, keyId: "creds" })
    .setOptions({ skipTenantFilter: true })
    .lean()

  if (credsDoc && credsDoc.data) {
    try {
      creds = JSON.parse(credsDoc.data, BufferJSON.reviver)
    } catch (e) {
      console.warn(`[WhatsAppQR] Failed to parse stored creds for tenant ${tenantId}, re-initializing:`, e.message)
      creds = initAuthCreds()
    }
  } else {
    creds = initAuthCreds()
  }

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {}
          await Promise.all(
            ids.map(async (id) => {
              const keyId = `${type}:${id}`
              const doc = await WhatsAppQrAuth.findOne({ tenantId, keyId })
                .setOptions({ skipTenantFilter: true })
                .lean()

              if (doc && doc.data) {
                try {
                  let value = JSON.parse(doc.data, BufferJSON.reviver)
                  if (type === "app-state-sync-key" && value && proto) {
                    value = proto.Message.AppStateSyncKeyData.fromObject(value)
                  }
                  data[id] = value
                } catch (parseErr) {
                  console.warn(`[WhatsAppQR] Key parse error for ${keyId}:`, parseErr.message)
                }
              }
            })
          )
          return data
        },
        set: async (data) => {
          const tasks = []
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id]
              const keyId = `${category}:${id}`
              if (value) {
                tasks.push(
                  WhatsAppQrAuth.findOneAndUpdate(
                    { tenantId, keyId },
                    { tenantId, keyId, data: JSON.stringify(value, BufferJSON.replacer) },
                    { upsert: true, new: true }
                  ).setOptions({ skipTenantFilter: true })
                )
              } else {
                tasks.push(
                  WhatsAppQrAuth.deleteOne({ tenantId, keyId }).setOptions({ skipTenantFilter: true })
                )
              }
            }
          }
          await Promise.all(tasks)
        },
      },
    },
    saveCreds: async () => {
      await WhatsAppQrAuth.findOneAndUpdate(
        { tenantId, keyId: "creds" },
        { tenantId, keyId: "creds", data: JSON.stringify(creds, BufferJSON.replacer) },
        { upsert: true, new: true }
      ).setOptions({ skipTenantFilter: true })
    },
  }
}

/**
 * Extracts plain-text representation from Baileys message content
 */
function extractMessageContent(msg) {
  if (!msg || !msg.message) return { body: "", type: "other" }

  const m = msg.message

  if (m.conversation) {
    return { body: m.conversation, type: "text" }
  }
  if (m.extendedTextMessage?.text) {
    return { body: m.extendedTextMessage.text, type: "text" }
  }
  if (m.imageMessage) {
    return { body: m.imageMessage.caption || "[Image]", type: "image" }
  }
  if (m.videoMessage) {
    return { body: m.videoMessage.caption || "[Video]", type: "video" }
  }
  if (m.documentMessage) {
    return {
      body: m.documentMessage.fileName || m.documentMessage.caption || "[Document]",
      type: "document",
    }
  }
  if (m.audioMessage) {
    return { body: "[Voice Note / Audio]", type: "audio" }
  }
  if (m.stickerMessage) {
    return { body: "[Sticker]", type: "other" }
  }
  if (m.contactMessage || m.contactsArrayMessage) {
    return { body: "[Contact Card]", type: "contacts" }
  }
  if (m.locationMessage || m.liveLocationMessage) {
    return { body: "[Location]", type: "location" }
  }
  if (m.buttonsResponseMessage?.selectedDisplayText) {
    return { body: m.buttonsResponseMessage.selectedDisplayText, type: "interactive" }
  }
  if (m.listResponseMessage?.title) {
    return { body: m.listResponseMessage.title, type: "interactive" }
  }
  if (m.templateButtonReplyMessage?.selectedDisplayText) {
    return { body: m.templateButtonReplyMessage.selectedDisplayText, type: "template" }
  }

  // Handle ephemeral, viewOnce, or forwarded wrappers
  if (m.ephemeralMessage?.message) {
    return extractMessageContent({ message: m.ephemeralMessage.message })
  }
  if (m.viewOnceMessage?.message) {
    return extractMessageContent({ message: m.viewOnceMessage.message })
  }
  if (m.viewOnceMessageV2?.message) {
    return extractMessageContent({ message: m.viewOnceMessageV2.message })
  }

  return { body: "[WhatsApp Message]", type: "other" }
}

function isLidJid(jid = "") {
  return typeof jid === "string" && (jid.endsWith("@lid") || jid.endsWith("@hosted.lid"))
}

/**
 * Resolves phone number digits from JID (rejecting raw @lid / @hosted.lid without a PN mapping)
 */
function extractPhoneFromJid(jid, altJid) {
  const candidate =
    jid && !isLidJid(jid)
      ? jid
      : altJid && !isLidJid(altJid)
      ? altJid
      : ""
  if (!candidate) return ""
  const digits = candidate.split("@")[0].split(":")[0].replace(/\D/g, "")
  if (!digits) return ""
  return normalizePhoneE164(`+${digits}`, "+91") || `+${digits}`
}

async function resolvePeerPhoneForMessage(tenantId, msg, sessionSock = null) {
  const remoteJid = msg?.key?.remoteJid || ""
  let altJid = msg?.key?.remoteJidAlt || msg?.key?.participantAlt || ""

  if (isLidJid(remoteJid) && (!altJid || isLidJid(altJid))) {
    const activeSock = sessionSock || activeSessions.get(String(tenantId).trim())?.sock
    if (activeSock?.signalRepository?.lidMapping?.getPNForLID) {
      try {
        const mappedPn = await activeSock.signalRepository.lidMapping.getPNForLID(remoteJid)
        if (mappedPn && !isLidJid(mappedPn)) {
          altJid = mappedPn
        }
      } catch (lidErr) {
        console.warn(`[WhatsAppQR] LID lookup failed for ${remoteJid} (tenant ${tenantId}):`, lidErr.message)
      }
    }
  }

  return extractPhoneFromJid(remoteJid, altJid)
}

async function resolveSessionWorkspaceId(tenantId, sessionDoc) {
  if (sessionDoc?.workspaceId) {
    return sessionDoc.workspaceId
  }
  try {
    const mongoose = require("mongoose")
    if (!mongoose.connection || mongoose.connection.readyState !== 1) return null
    const Account = mongoose.models.Account || require("../models/Account")
    const account = await Account.findOne({ accountId: tenantId }).select("workspaceModeEnabled").lean()
    if (!account || !account.workspaceModeEnabled) return null
    const Workspace = mongoose.models.Workspace || require("../models/Workspace")
    const defaultWs = await Workspace.findOne({ tenantId, status: "active" })
      .sort({ isDefault: -1, createdAt: 1 })
      .setOptions({ skipTenantFilter: true })
      .select("_id")
      .lean()
    return defaultWs?._id || null
  } catch (_) {
    return null
  }
}

const phoneProcessingLocks = new Map()

function withPhoneSyncLock(lockKey, taskFn) {
  const prev = phoneProcessingLocks.get(lockKey) || Promise.resolve()
  const current = prev.then(
    () => taskFn(),
    () => taskFn()
  )
  const tail = current
    .catch(() => {})
    .finally(() => {
      if (phoneProcessingLocks.get(lockKey) === tail) {
        phoneProcessingLocks.delete(lockKey)
      }
    })
  phoneProcessingLocks.set(lockKey, tail)
  return current
}

function getRawTimestampSeconds(rawTs) {
  if (rawTs === undefined || rawTs === null) return 0
  const numeric = typeof rawTs?.toNumber === "function" ? rawTs.toNumber() : Number(rawTs?.low ?? rawTs)
  if (!Number.isFinite(numeric) || numeric <= 0) return 0
  return numeric > 1e12 ? numeric / 1000 : numeric
}

function parseMessageTimestampDate(rawTs) {
  const sec = getRawTimestampSeconds(rawTs)
  return sec > 0 ? new Date(sec * 1000) : new Date()
}

function isPlaceholderLeadName(name = "") {
  const cleaned = String(name || "").trim()
  if (!cleaned) return true
  return (
    /^WhatsApp Lead(?:\s|\(|$)/i.test(cleaned) ||
    /^Unknown Caller(?:\s|\(|$)/i.test(cleaned) ||
    /^Unknown$/i.test(cleaned)
  )
}

/**
 * Handles incoming and phone-sent messages (upsert event)
 */
async function handleMessagesUpsert(tenantId, messages, sessionDoc, sessionSock = null) {
  if (!Array.isArray(messages) || messages.length === 0) return

  // Process inbound (fromMe: false) messages before outbound (fromMe: true) in the same batch
  // so an instant WhatsApp Business auto-greeting never creates/names the Lead ahead of the customer.
  const orderedMessages = [...messages].sort((a, b) => {
    const dirDiff = Number(Boolean(a?.key?.fromMe)) - Number(Boolean(b?.key?.fromMe))
    if (dirDiff !== 0) return dirDiff
    return getRawTimestampSeconds(a?.messageTimestamp) - getRawTimestampSeconds(b?.messageTimestamp)
  })

  for (const msg of orderedMessages) {
    try {
      if (!msg.key || !msg.message) continue

      const remoteJid = msg.key.remoteJid || ""

      // Filter out groups, broadcasts, newsletters, status updates, and protocol messages
      if (
        !remoteJid ||
        remoteJid.endsWith("@g.us") ||
        remoteJid === "status@broadcast" ||
        remoteJid.endsWith("@newsletter") ||
        msg.message.protocolMessage ||
        msg.message.reactionMessage ||
        msg.message.senderKeyDistributionMessage
      ) {
        continue
      }

      const externalMessageId = msg.key.id
      if (!externalMessageId) continue

      // Direction: fromMe === true means outbound from phone; false means inbound from customer
      const direction = msg.key.fromMe ? "outbound" : "inbound"
      const isInbound = direction === "inbound"
      const { body: messageBody, type: messageType } = extractMessageContent(msg)

      if (!messageBody || !messageBody.trim()) continue

      // Resolve peer phone number (supporting Baileys v7 @lid -> PN mapping) and generate search variants
      const peerPhone = await resolvePeerPhoneForMessage(tenantId, msg, sessionSock)
      if (!peerPhone) {
        if (isLidJid(remoteJid)) {
          console.warn(
            `[WhatsAppQR] Skipping message ${externalMessageId} for tenant ${tenantId}: unresolved @lid JID (${remoteJid}) without PN mapping (remoteJidAlt=${msg.key.remoteJidAlt || "none"}, participantAlt=${msg.key.participantAlt || "none"}).`
          )
        }
        continue
      }

      const normalizedPeerPhone = normalizePhoneE164(peerPhone) || peerPhone.trim()
      const peerDigits = normalizedPeerPhone.replace(/\D/g, "")
      const last10Digits = peerDigits.length >= 10 ? peerDigits.slice(-10) : peerDigits
      const isIndianOrLocal10 = normalizedPeerPhone.startsWith("+91") || peerDigits.length === 10
      const phoneVariants = Array.from(new Set([
        normalizedPeerPhone,
        ...(isIndianOrLocal10 && last10Digits ? [`+91${last10Digits}`, last10Digits] : []),
        peerDigits,
        peerPhone,
      ])).filter(Boolean)

      const connectedPhone = sessionDoc?.phoneNumber || ""
      const senderPhone = isInbound ? normalizedPeerPhone : connectedPhone
      const recipientPhone = isInbound ? connectedPhone : normalizedPeerPhone

      const timestamp = parseMessageTimestampDate(msg.messageTimestamp)
      // Never use msg.pushName on outbound (fromMe: true) messages because WhatsApp sets our own profile name
      const cleanedPushName = isInbound && typeof msg.pushName === "string" ? msg.pushName.trim() : ""

      const targetWorkspaceId = await resolveSessionWorkspaceId(tenantId, sessionDoc)
      const { runWithTenantContext } = require("../middleware/tenantContext")

      await withPhoneSyncLock(`${tenantId}:${normalizedPeerPhone}`, async () => {
        await runWithTenantContext(
          {
            tenantId,
            workspaceId: targetWorkspaceId,
            mode: targetWorkspaceId ? "single_workspace" : "standalone",
            isSuperAdmin: false,
          },
          async () => {
            // Proactively delete any stale suppression record when an inbound customer message arrives
            if (isInbound) {
              try {
                await WhatsAppSuppressedNumber.deleteMany({
                  tenantId,
                  normalizedPhone: { $in: phoneVariants },
                }).setOptions({ skipTenantFilter: true })
              } catch (_) {}
            }

            // 1. Check if an active (non-deleted) Lead already exists in this tenant/workspace
            let lead = await Lead.findOne({
              tenantId,
              ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
              $or: [
                { phoneNormalized: { $in: phoneVariants } },
                { phone: { $in: phoneVariants } },
              ],
              deletedAt: null,
            }).setOptions({ skipTenantFilter: true })

            const interactionAt = timestamp || new Date()

            if (lead) {
              lead.lastContactedAt = interactionAt
              lead.lastInteractionAt = interactionAt
              lead.lastActivityAt = interactionAt
              if (
                isInbound &&
                cleanedPushName.length >= 2 &&
                !isPlaceholderLeadName(cleanedPushName) &&
                isPlaceholderLeadName(lead.name)
              ) {
                lead.name = cleanedPushName.slice(0, 100)
              }
              if (targetWorkspaceId && !lead.workspaceId) {
                lead.workspaceId = targetWorkspaceId
              }
              await lead.save({ skipTenantFilter: true })
            } else {
              // 1. Outbound-only messages check suppression; inbound customer messages NEVER get blocked
              if (!isInbound) {
                const isSuppressed = await WhatsAppSuppressedNumber.findOne({
                  tenantId,
                  normalizedPhone: { $in: phoneVariants },
                }).setOptions({ skipTenantFilter: true }).lean()

                if (isSuppressed) {
                  console.warn(
                    `[WhatsAppQR] Skipping outbound message ${externalMessageId} for tenant ${tenantId}: number ${normalizedPeerPhone} is in WhatsAppSuppressedNumber.`
                  )
                  return
                }
              }

              // 2. Check TenantPhoneContact (synced from Android app): if present -> IGNORE (saved contact)
              const isPhoneContact = await TenantPhoneContact.findOne({
                tenantId,
                normalizedPhone: { $in: phoneVariants },
              }).setOptions({ skipTenantFilter: true }).lean()

              if (isPhoneContact) {
                console.warn(
                  `[WhatsAppQR] Skipping message ${externalMessageId} for tenant ${tenantId}: number ${normalizedPeerPhone} matched saved TenantPhoneContact.`
                )
                return
              }

              // 3. Otherwise (unknown or previously deleted unsaved number) -> Create new Lead
              const fallbackSuffix = (last10Digits || peerDigits || "").slice(-4) || "Unknown"
              const callerName =
                isInbound && cleanedPushName.length >= 2 && !isPlaceholderLeadName(cleanedPushName)
                  ? cleanedPushName.slice(0, 100)
                  : `WhatsApp Lead (${fallbackSuffix})`

              let routing = null
              try {
                const assignmentService = require("./assignmentService")
                routing = await assignmentService.resolveLeadAssignment({ source: "WhatsApp" }, tenantId)
              } catch (assignErr) {
                console.warn(`[WhatsAppQR] Assignment lookup notice for tenant ${tenantId}:`, assignErr.message)
              }

              lead = new Lead({
                name: callerName,
                phone: normalizedPeerPhone,
                phoneNormalized: normalizedPeerPhone,
                tenantId,
                ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
                ...(routing?.ownerId
                  ? {
                      ownerId: routing.ownerId,
                      assignedStaffId: routing.assignedStaffId,
                      assignedTo: routing.assignedTo,
                      teamId: routing.teamId || null,
                      assignmentHistory: [
                        {
                          fromOwnerId: null,
                          fromOwnerName: "Unassigned Pool",
                          toOwnerId: routing.ownerId,
                          toOwnerName: routing.assignedTo,
                          teamId: routing.teamId || null,
                          assignedBy: null,
                          assignedByName: "System",
                          assignedAt: interactionAt,
                          reason: routing.reason || "WhatsApp QR auto-assignment",
                        },
                      ],
                    }
                  : {}),
                source: "WhatsApp",
                status: "New",
                lastContactedAt: interactionAt,
                lastInteractionAt: interactionAt,
                lastActivityAt: interactionAt,
              })
              await lead.save({ skipTenantFilter: true })

              // Re-link any historical messages unlinked from deleted leads in this tenant/workspace
              try {
                await WhatsAppMessage.updateMany(
                  {
                    tenantId,
                    ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
                    leadId: null,
                    normalizedPhone: { $in: phoneVariants },
                  },
                  {
                    $set: {
                      leadId: lead._id,
                      normalizedPhone: normalizedPeerPhone,
                      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
                    },
                  }
                ).setOptions({ skipTenantFilter: true })
              } catch (_) {}
            }

            // Upsert into WhatsAppMessage with tenantId, workspaceId, and externalMessageId idempotency
            await WhatsAppMessage.findOneAndUpdate(
              { tenantId, externalMessageId },
              {
                $setOnInsert: {
                  tenantId,
                  ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
                  leadId: lead ? lead._id : null,
                  normalizedPhone: normalizedPeerPhone,
                  phoneNumberId: connectedPhone || "qr-sync",
                  externalMessageId,
                  direction,
                  senderPhone,
                  recipientPhone,
                  messageType,
                  body: messageBody,
                  status: direction === "outbound" ? "sent" : "received",
                  timestamp,
                  rawPayload: {
                    key: msg.key,
                    pushName: msg.pushName,
                    messageTimestamp: msg.messageTimestamp,
                  },
                },
              },
              { upsert: true, new: true }
            ).setOptions({ skipTenantFilter: true })

            // Record Activity Timeline event for lead if lead exists
            if (lead) {
              try {
                await activity.record({
                  tenantId,
                  workspaceId: targetWorkspaceId || lead.workspaceId || null,
                  leadId: lead._id,
                  type: isInbound ? "whatsapp.message_received" : "whatsapp.message_sent",
                  actor: {
                    name: isInbound ? (cleanedPushName || "WhatsApp Customer") : "WhatsApp Phone Sync",
                    role: "system",
                  },
                  payload: {
                    externalMessageId,
                    direction,
                    body: messageBody.length > 100 ? `${messageBody.slice(0, 97)}...` : messageBody,
                    messageType,
                    peerPhone: normalizedPeerPhone,
                    timestamp,
                    syncType: "baileys_qr",
                  },
                })
              } catch (actErr) {
                // Non-blocking activity recording
              }
            }
          }
        )
      })
    } catch (msgErr) {
      console.warn(`[WhatsAppQR] Error processing message for tenant ${tenantId}:`, msgErr.message)
    }
  }
}

/**
 * Starts or retrieves WhatsApp Baileys session for a tenant
 */
const FALLBACK_BAILEYS_VERSION = [2, 3000, 1056491763]
const VERSION_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const MAX_RESTART_ATTEMPTS = 3
const sessionEpochs = new Map()

let cachedBaileysVersion = null
let cachedVersionFetchedAt = 0

/**
 * Fetches and caches the latest WA Web client version from Baileys with a safe fallback
 * so stale hardcoded versions do not trigger 405 Connection Failure handshakes.
 */
async function getCachedBaileysVersion(baileys, { forceRefresh = false } = {}) {
  const now = Date.now()
  if (!forceRefresh && cachedBaileysVersion && now - cachedVersionFetchedAt < VERSION_CACHE_TTL_MS) {
    return cachedBaileysVersion
  }

  try {
    if (typeof baileys?.fetchLatestBaileysVersion === "function") {
      const result = await Promise.race([
        baileys.fetchLatestBaileysVersion(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("WA Web version lookup timed out")), 5000)),
      ])
      if (Array.isArray(result?.version) && result.version.length === 3) {
        cachedBaileysVersion = result.version
        cachedVersionFetchedAt = now
        console.log(
          `[WhatsAppQR] Using WA Web version ${result.version.join(".")} (isLatest=${Boolean(result.isLatest)})`
        )
        return cachedBaileysVersion
      }
    }
  } catch (err) {
    console.warn(
      `[WhatsAppQR] fetchLatestBaileysVersion failed (${err.message}); falling back to ${(cachedBaileysVersion || FALLBACK_BAILEYS_VERSION).join(".")}`
    )
  }

  return cachedBaileysVersion || FALLBACK_BAILEYS_VERSION
}

/**
 * Deletes all persisted Baileys credentials/keys for a tenant from MongoDB
 * and cleans up any legacy local disk auth folder if one exists.
 */
async function purgeTenantAuthState(tenantId) {
  const cleanTenantId = String(tenantId).trim()
  if (!cleanTenantId) return

  await WhatsAppQrAuth.deleteMany({ tenantId: cleanTenantId }).setOptions({ skipTenantFilter: true })

  const pathMod = require("path")
  const fsMod = require("fs")
  const candidateDirs = [
    pathMod.resolve(__dirname, "..", "whatsapp_auth", cleanTenantId),
    pathMod.resolve(__dirname, "..", "baileys_auth", cleanTenantId),
    pathMod.resolve(__dirname, "..", ".wwebjs_auth", `session-${cleanTenantId}`),
    pathMod.resolve(process.cwd(), "whatsapp_auth", cleanTenantId),
    pathMod.resolve(process.cwd(), "baileys_auth", cleanTenantId),
  ]

  for (const dirPath of candidateDirs) {
    try {
      if (fsMod.existsSync(dirPath)) {
        await fsMod.promises.rm(dirPath, { recursive: true, force: true })
        console.log(`[WhatsAppQR] Removed local auth directory for tenant ${cleanTenantId}: ${dirPath}`)
      }
    } catch (diskErr) {
      console.warn(`[WhatsAppQR] Could not remove local auth directory ${dirPath}:`, diskErr.message)
    }
  }
}

function detachAndCloseSocket(sock) {
  if (!sock) return
  try {
    if (sock.ev && typeof sock.ev.removeAllListeners === "function") {
      sock.ev.removeAllListeners("connection.update")
      sock.ev.removeAllListeners("creds.update")
      sock.ev.removeAllListeners("messages.upsert")
    }
  } catch (_) {}

  try {
    if (typeof sock.end === "function") {
      sock.end(undefined)
    }
  } catch (_) {}

  try {
    if (sock.ws && typeof sock.ws.close === "function") {
      sock.ws.close()
    }
  } catch (_) {}
}

async function cleanupSessionEntry(cleanTenantId, entry, { logout = false } = {}) {
  if (!entry) return
  entry.superseded = true
  if (logout) {
    entry.intentionalDisconnect = true
  }
  if (entry.reconnectTimer) {
    clearTimeout(entry.reconnectTimer)
    entry.reconnectTimer = null
  }

  const sock = entry.sock
  entry.sock = null

  if (activeSessions.get(cleanTenantId) === entry) {
    activeSessions.delete(cleanTenantId)
  }

  if (!sock) return

  // Remove listeners first so closing/logging out a superseded socket cannot fire stale handlers
  try {
    if (sock.ev && typeof sock.ev.removeAllListeners === "function") {
      sock.ev.removeAllListeners("connection.update")
      sock.ev.removeAllListeners("creds.update")
      sock.ev.removeAllListeners("messages.upsert")
    }
  } catch (_) {}

  if (logout && typeof sock.logout === "function") {
    try {
      await Promise.race([
        sock.logout().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ])
    } catch (_) {}
  }

  detachAndCloseSocket(sock)
}

function formatTerminalDisconnectMessage({ statusCode, reasonText, retriesExhausted }) {
  if (statusCode === 405) {
    return "Connection Failure (405): WhatsApp rejected the handshake or stale credentials. Session reset — click Regenerate QR to generate a fresh QR code."
  }
  if (statusCode === 401) {
    return "WhatsApp device logged out (401). Click Regenerate QR to link again."
  }
  if (statusCode === 403) {
    return "WhatsApp connection forbidden (403). Click Regenerate QR to try again."
  }
  if (statusCode === 411) {
    return "WhatsApp multi-device session mismatch (411). Click Regenerate QR to try again."
  }
  if (statusCode === 440) {
    return "WhatsApp connection replaced by another session (440). Click Regenerate QR to reconnect."
  }
  if (statusCode === 500) {
    return "Bad WhatsApp session (500). Credentials were reset — click Regenerate QR to try again."
  }
  if (retriesExhausted) {
    return `Unable to generate WhatsApp QR after multiple attempts (${reasonText}${statusCode ? ` [${statusCode}]` : ""}). Click Regenerate QR to try again.`
  }
  return `WhatsApp connection failed${statusCode ? ` (${statusCode})` : ""}: ${reasonText}. Click Regenerate QR to try again.`
}

async function startSession(tenantId, options = {}) {
  const cleanTenantId = String(tenantId).trim()
  if (!cleanTenantId) throw new Error("A valid tenantId is required")

  const forceNew = Boolean(options.forceNew)

  // Return existing active connection if already connected and not forcing a reset
  const existing = activeSessions.get(cleanTenantId)
  if (existing?.sock && existing.status === "connected" && !forceNew) {
    const sessionDoc = await WhatsAppQrSession.findOne({ tenantId: cleanTenantId })
      .setOptions({ skipTenantFilter: true })
      .lean()
    return sessionDoc || {
      tenantId: cleanTenantId,
      status: "connected",
      phoneNumber: existing.phoneNumber || "",
      pushName: existing.pushName || "",
      connectedAt: existing.connectedAt || new Date(),
    }
  }

  const myEpoch = (sessionEpochs.get(cleanTenantId) || 0) + 1
  sessionEpochs.set(cleanTenantId, myEpoch)

  if (existing) {
    await cleanupSessionEntry(cleanTenantId, existing, {
      logout: forceNew && existing.status === "connected",
    })
  }

  const existingDoc = await WhatsAppQrSession.findOne({ tenantId: cleanTenantId })
    .setOptions({ skipTenantFilter: true })
    .lean()

  // Purge stale auth before socket creation unless restoring an already-connected session or continuing a 515 restart
  const shouldPurgeAuth =
    !options._preserveAuth &&
    !options.isAutoRestore &&
    (forceNew || !existingDoc || existingDoc.status !== "connected")

  if (shouldPurgeAuth) {
    await purgeTenantAuthState(cleanTenantId)
  }

  const updateFields = {
    status: "connecting",
    qrDataUrl: "",
    lastError: null,
  }
  if (shouldPurgeAuth) {
    updateFields.phoneNumber = ""
    updateFields.pushName = ""
    updateFields.connectedAt = null
  }
  if (options.workspaceId) {
    updateFields.workspaceId = options.workspaceId
  }

  const sessionDoc = await WhatsAppQrSession.findOneAndUpdate(
    { tenantId: cleanTenantId },
    { $set: updateFields },
    { upsert: true, new: true }
  )
    .setOptions({ skipTenantFilter: true })
    .lean()

  if (sessionEpochs.get(cleanTenantId) !== myEpoch) {
    return getSessionStatus(cleanTenantId)
  }

  let sock
  let DisconnectReason
  let saveCreds
  let sessionEntry

  try {
    const baileys = options._baileys || (await import("@whiskeysockets/baileys"))
    const { makeWASocket, Browsers } = baileys
    DisconnectReason = baileys.DisconnectReason
    const createSocket = makeWASocket || baileys.default

    const authState = await useMongoAuthState(cleanTenantId)
    saveCreds = authState.saveCreds
    const version = await getCachedBaileysVersion(baileys, { forceRefresh: forceNew })
    const browser = Browsers?.ubuntu ? Browsers.ubuntu("Chrome") : ["Ubuntu", "Chrome", "22.04.4"]

    if (sessionEpochs.get(cleanTenantId) !== myEpoch) {
      return getSessionStatus(cleanTenantId)
    }

    sock = createSocket({
      version,
      browser,
      auth: authState.state,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      connectTimeoutMs: 60000,
      logger: silentLogger,
    })

    sessionEntry = {
      sock,
      status: "connecting",
      qrDataUrl: "",
      phoneNumber: shouldPurgeAuth ? "" : sessionDoc.phoneNumber || "",
      pushName: shouldPurgeAuth ? "" : sessionDoc.pushName || "",
      wasConnected: !shouldPurgeAuth && existingDoc?.status === "connected",
      intentionalDisconnect: false,
      superseded: false,
      reconnectTimer: null,
      restartAttempt: Number(options._restartAttempt || 0),
    }

    if (sessionEpochs.get(cleanTenantId) !== myEpoch) {
      detachAndCloseSocket(sock)
      return getSessionStatus(cleanTenantId)
    }

    activeSessions.set(cleanTenantId, sessionEntry)
  } catch (initErr) {
    console.error(`[WhatsAppQR] Socket initialization failed for tenant ${cleanTenantId}:`, initErr)
    await WhatsAppQrSession.findOneAndUpdate(
      { tenantId: cleanTenantId },
      {
        $set: {
          status: "failed",
          qrDataUrl: "",
          lastError: `Failed to start WhatsApp session: ${initErr.message}`,
        },
      }
    ).setOptions({ skipTenantFilter: true })
    throw initErr
  }

  const isStaleEntry = () =>
    sessionEntry.superseded ||
    sessionEntry.intentionalDisconnect ||
    sessionEpochs.get(cleanTenantId) !== myEpoch ||
    activeSessions.get(cleanTenantId) !== sessionEntry

  // Listen for credential updates and persist to MongoDB
  sock.ev.on("creds.update", async () => {
    if (isStaleEntry()) return
    await saveCreds()
  })

  // Connection update event (QR, open, close)
  sock.ev.on("connection.update", async (update) => {
    try {
      if (isStaleEntry()) return
      const { connection, lastDisconnect, qr } = update

      // 1. QR Code generated
      if (qr) {
        try {
          const qrDataUrl = await qrcode.toDataURL(qr, {
            margin: 2,
            width: 300,
            color: { dark: "#0f172a", light: "#ffffff" },
          })

          if (isStaleEntry()) return

          sessionEntry.restartAttempt = 0
          sessionEntry.status = "qr_ready"
          sessionEntry.qrDataUrl = qrDataUrl

          await WhatsAppQrSession.findOneAndUpdate(
            { tenantId: cleanTenantId },
            {
              $set: {
                status: "qr_ready",
                qrDataUrl,
                lastError: null,
              },
            }
          ).setOptions({ skipTenantFilter: true })

          console.log(`[WhatsAppQR] QR generated and ready for tenant: ${cleanTenantId}`)
        } catch (qrErr) {
          console.error(`[WhatsAppQR] QR conversion error for tenant ${cleanTenantId}:`, qrErr.message)
        }
      }

      // 2. Connected successfully
      if (connection === "open") {
        if (isStaleEntry()) return

        sessionEntry.restartAttempt = 0
        sessionEntry.wasConnected = true
        sessionEntry.status = "connected"
        sessionEntry.qrDataUrl = ""

        const rawJid = sock.user?.id || ""
        const rawDigits = rawJid.split("@")[0].split(":")[0].replace(/\D/g, "")
        const phoneNumber = rawDigits ? `+${rawDigits}` : ""
        const pushName = sock.user?.name || sock.user?.notify || ""

        sessionEntry.phoneNumber = phoneNumber
        sessionEntry.pushName = pushName
        sessionEntry.connectedAt = new Date()

        await WhatsAppQrSession.findOneAndUpdate(
          { tenantId: cleanTenantId },
          {
            $set: {
              status: "connected",
              qrDataUrl: "",
              phoneNumber,
              pushName,
              connectedAt: sessionEntry.connectedAt,
              lastError: null,
            },
          }
        ).setOptions({ skipTenantFilter: true })

        console.log(`✅ [WhatsAppQR] Connected successfully for tenant: ${cleanTenantId} (${phoneNumber} - ${pushName})`)
      }

      // 3. Connection closed
      if (connection === "close") {
        if (isStaleEntry()) return

        const error = lastDisconnect?.error
        const rawCode = error?.output?.statusCode ?? error?.statusCode
        const statusCode =
          rawCode !== undefined && rawCode !== null && !Number.isNaN(Number(rawCode))
            ? Number(rawCode)
            : null
        const reasonText =
          error?.output?.payload?.message ||
          error?.output?.payload?.error ||
          error?.message ||
          "Unknown disconnect reason"

        console.warn(
          `[WhatsAppQR] Connection closed for tenant ${cleanTenantId}. statusCode=${statusCode ?? "unknown"}, reason=${reasonText}`
        )

        const restartCode = DisconnectReason?.restartRequired ?? 515
        if (statusCode === restartCode && sessionEntry.restartAttempt < MAX_RESTART_ATTEMPTS) {
          const nextAttempt = sessionEntry.restartAttempt + 1
          console.log(
            `[WhatsAppQR] Restart required (status ${restartCode}) for tenant ${cleanTenantId}; restarting cleanly (attempt ${nextAttempt}/${MAX_RESTART_ATTEMPTS})`
          )

          sessionEntry.superseded = true
          sessionEntry.status = "connecting"
          detachAndCloseSocket(sock)
          sessionEntry.sock = null

          await WhatsAppQrSession.findOneAndUpdate(
            { tenantId: cleanTenantId },
            {
              $set: {
                status: "connecting",
                lastError: null,
              },
            }
          ).setOptions({ skipTenantFilter: true })

          sessionEntry.reconnectTimer = setTimeout(() => {
            if (
              sessionEntry.intentionalDisconnect ||
              sessionEpochs.get(cleanTenantId) !== myEpoch ||
              activeSessions.get(cleanTenantId) !== sessionEntry
            ) {
              return
            }
            sessionEntry.reconnectTimer = null
            activeSessions.delete(cleanTenantId)
            startSession(cleanTenantId, {
              workspaceId: options.workspaceId,
              _preserveAuth: true,
              _restartAttempt: nextAttempt,
              _baileys: options._baileys,
            }).catch((reErr) => {
              console.warn(`[WhatsAppQR] Restart after ${restartCode} failed for tenant ${cleanTenantId}:`, reErr.message)
            })
          }, 400)
          return
        }

        const loggedOutCode = DisconnectReason?.loggedOut ?? 401
        const forbiddenCode = DisconnectReason?.forbidden ?? 403
        const mismatchCode = DisconnectReason?.multideviceMismatch ?? 411
        const replacedCode = DisconnectReason?.connectionReplaced ?? 440
        const badSessionCode = DisconnectReason?.badSession ?? 500
        const isTerminalCode =
          statusCode === 405 ||
          statusCode === loggedOutCode ||
          statusCode === forbiddenCode ||
          statusCode === mismatchCode ||
          statusCode === replacedCode ||
          statusCode === badSessionCode

        const retriesExhausted = sessionEntry.restartAttempt >= MAX_RESTART_ATTEMPTS

        if (isTerminalCode || retriesExhausted) {
          if (statusCode === 405) {
            cachedVersionFetchedAt = 0
          }

          await cleanupSessionEntry(cleanTenantId, sessionEntry)
          if (isTerminalCode || !sessionEntry.wasConnected) {
            await purgeTenantAuthState(cleanTenantId)
          }

          const failureMessage = formatTerminalDisconnectMessage({
            statusCode,
            reasonText,
            retriesExhausted: !isTerminalCode && retriesExhausted,
          })

          console.error(
            `[WhatsAppQR] Terminal failure for tenant ${cleanTenantId} (statusCode=${statusCode ?? "unknown"}): ${failureMessage}`
          )

          await WhatsAppQrSession.findOneAndUpdate(
            { tenantId: cleanTenantId },
            {
              $set: {
                status: "failed",
                qrDataUrl: "",
                phoneNumber: "",
                pushName: "",
                connectedAt: null,
                lastError: failureMessage,
              },
            }
          ).setOptions({ skipTenantFilter: true })
          return
        }

        // Transient disconnect -> bounded reconnection attempt
        const nextAttempt = sessionEntry.restartAttempt + 1
        sessionEntry.superseded = true
        sessionEntry.status = "connecting"
        detachAndCloseSocket(sock)
        sessionEntry.sock = null

        await WhatsAppQrSession.findOneAndUpdate(
          { tenantId: cleanTenantId },
          {
            $set: {
              status: "connecting",
              lastError: null,
            },
          }
        ).setOptions({ skipTenantFilter: true })

        sessionEntry.reconnectTimer = setTimeout(() => {
          if (
            sessionEntry.intentionalDisconnect ||
            sessionEpochs.get(cleanTenantId) !== myEpoch ||
            activeSessions.get(cleanTenantId) !== sessionEntry
          ) {
            return
          }
          sessionEntry.reconnectTimer = null
          activeSessions.delete(cleanTenantId)
          startSession(cleanTenantId, {
            workspaceId: options.workspaceId,
            _preserveAuth: true,
            _restartAttempt: nextAttempt,
            _baileys: options._baileys,
          }).catch((reErr) => {
            console.warn(`[WhatsAppQR] Auto-reconnect failed for tenant ${cleanTenantId}:`, reErr.message)
          })
        }, 2000)
      }
    } catch (updateErr) {
      console.error(`[WhatsAppQR] Error handling connection.update for tenant ${cleanTenantId}:`, updateErr)
    }
  })

  // Listen for messages.upsert
  sock.ev.on("messages.upsert", async (upsert) => {
    try {
      if (isStaleEntry()) return
      const currentSessionDoc = await WhatsAppQrSession.findOne({ tenantId: cleanTenantId })
        .setOptions({ skipTenantFilter: true })
        .lean()
      await handleMessagesUpsert(cleanTenantId, upsert.messages, currentSessionDoc, sock)
    } catch (upsertErr) {
      console.error(`[WhatsAppQR] messages.upsert processing error for tenant ${cleanTenantId}:`, upsertErr)
    }
  })

  return WhatsAppQrSession.findOne({ tenantId: cleanTenantId })
    .setOptions({ skipTenantFilter: true })
    .lean()
}

/**
 * Disconnects and logs out a tenant's WhatsApp Web session cleanly
 */
async function disconnectSession(tenantId) {
  const cleanTenantId = String(tenantId).trim()
  if (!cleanTenantId) return { success: false, error: "tenantId required" }

  sessionEpochs.set(cleanTenantId, (sessionEpochs.get(cleanTenantId) || 0) + 1)

  const entry = activeSessions.get(cleanTenantId)
  await cleanupSessionEntry(cleanTenantId, entry, { logout: true })

  // Delete all auth state from MongoDB & disk
  await purgeTenantAuthState(cleanTenantId)

  // Update session document
  const updatedSession = await WhatsAppQrSession.findOneAndUpdate(
    { tenantId: cleanTenantId },
    {
      $set: {
        status: "disconnected",
        qrDataUrl: "",
        phoneNumber: "",
        pushName: "",
        connectedAt: null,
        lastError: null,
      },
    },
    { upsert: true, new: true }
  ).setOptions({ skipTenantFilter: true }).lean()

  console.log(`[WhatsAppQR] Session cleanly disconnected for tenant: ${cleanTenantId}`)

  return {
    success: true,
    data: updatedSession,
  }
}

/**
 * Retrieves the connection status and QR code for a tenant
 */
async function getSessionStatus(tenantId) {
  const cleanTenantId = String(tenantId).trim()
  if (!cleanTenantId) return { status: "disconnected" }

  const sessionDoc = await WhatsAppQrSession.findOne({ tenantId: cleanTenantId })
    .setOptions({ skipTenantFilter: true })
    .lean()

  if (!sessionDoc) {
    return {
      tenantId: cleanTenantId,
      status: "disconnected",
      qrDataUrl: "",
      phoneNumber: "",
      pushName: "",
      connectedAt: null,
      lastError: null,
    }
  }

  return {
    tenantId: cleanTenantId,
    status: sessionDoc.status || "disconnected",
    qrDataUrl: sessionDoc.qrDataUrl || "",
    phoneNumber: sessionDoc.phoneNumber || "",
    pushName: sessionDoc.pushName || "",
    connectedAt: sessionDoc.connectedAt || null,
    lastError: sessionDoc.lastError || null,
  }
}

/**
 * Restores previously connected WhatsApp sessions on server startup
 */
async function restoreConnectedSessions() {
  try {
    const connectedSessions = await WhatsAppQrSession.find({ status: "connected" })
      .setOptions({ skipTenantFilter: true })
      .lean()

    if (!connectedSessions || connectedSessions.length === 0) {
      console.log("ℹ️ [WhatsAppQR] No active WhatsApp QR sessions to restore on startup.")
      return
    }

    console.log(`ℹ️ [WhatsAppQR] Restoring ${connectedSessions.length} active WhatsApp QR session(s)...`)

    for (const session of connectedSessions) {
      try {
        console.log(`ℹ️ [WhatsAppQR] Reconnecting session for tenant: ${session.tenantId} (${session.phoneNumber})`)
        await startSession(session.tenantId, { isAutoRestore: true })
      } catch (sessErr) {
        console.warn(`⚠️ [WhatsAppQR] Failed to restore session for tenant ${session.tenantId}:`, sessErr.message)
      }
    }
  } catch (err) {
    console.error("⚠️ [WhatsAppQR] Error restoring connected sessions:", err.message)
  }
}

module.exports = {
  startSession,
  disconnectSession,
  getSessionStatus,
  restoreConnectedSessions,
  handleMessagesUpsert,
  extractMessageContent,
  extractPhoneFromJid,
  resolvePeerPhoneForMessage,
  useMongoAuthState,
  purgeTenantAuthState,
  getCachedBaileysVersion,
  activeSessions,
}
