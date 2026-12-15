const crypto = require("crypto")

/**
 * Meta Token Vault (AES-256-GCM)
 *
 * Encrypts and decrypts sensitive Meta Page Access Tokens at rest using
 * TOKEN_ENC_KEY (base64-encoded 32-byte key).
 * Never logs plaintext tokens or secrets.
 */

const ALGORITHM = "aes-256-gcm"
const IV_BYTES = 12
const KEY_BYTES = 32

function loadEncryptionKey() {
  const raw = (process.env.TOKEN_ENC_KEY || "").trim()
  if (!raw) {
    throw new Error(
      "TOKEN_ENC_KEY environment variable is required and must be a base64-encoded 32-byte AES-256-GCM key."
    )
  }

  let keyBuf
  try {
    keyBuf = Buffer.from(raw, "base64")
  } catch (_) {
    throw new Error("TOKEN_ENC_KEY is not valid base64. Provide a base64-encoded 32-byte key.")
  }

  if (keyBuf.length !== KEY_BYTES) {
    throw new Error(
      `TOKEN_ENC_KEY must decode to exactly ${KEY_BYTES} bytes (256 bits); received ${keyBuf.length} bytes.`
    )
  }

  return keyBuf
}

/**
 * Encrypts a plaintext token into { iv, tag, data } (base64 strings).
 */
function encrypt(plaintext) {
  if (typeof plaintext !== "string" || !plaintext.trim()) {
    throw new Error("Cannot encrypt empty token value.")
  }

  const key = loadEncryptionKey()
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)

  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: encrypted.toString("base64"),
  }
}

/**
 * Decrypts { iv, tag, data } back into the plaintext string.
 */
function decrypt(payload) {
  if (!payload || typeof payload !== "object" || !payload.iv || !payload.tag || !payload.data) {
    throw new Error("Encrypted token payload must contain iv, tag, and data.")
  }

  const key = loadEncryptionKey()
  const iv = Buffer.from(payload.iv, "base64")
  const tag = Buffer.from(payload.tag, "base64")
  const data = Buffer.from(payload.data, "base64")

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)

  const decrypted = Buffer.concat([decipher.update(data), decipher.final()])
  return decrypted.toString("utf8")
}

module.exports = {
  encrypt,
  decrypt,
  loadEncryptionKey,
}
