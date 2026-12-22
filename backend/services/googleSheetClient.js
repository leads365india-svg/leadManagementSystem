const { google } = require("googleapis")

let cachedSheetsClient = null
let cachedCredSignature = ""

/**
 * Returns the configured central Service Account email shown to tenant admins for Sheet sharing.
 */
function getServiceAccountEmail() {
  return String(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || "").trim()
}

/**
 * Returns an authenticated Google Sheets API v4 singleton using spreadsheets.readonly scope.
 */
function getSheetsClient() {
  const email = getServiceAccountEmail()
  const rawKey = String(process.env.GOOGLE_PRIVATE_KEY || "")
  const privateKey = rawKey.replace(/\\n/g, "\n").trim()

  if (!email || !privateKey) {
    const err = new Error(
      "Google Service Account credentials are not configured (GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY)."
    )
    err.statusCode = 500
    err.code = "GOOGLE_SERVICE_ACCOUNT_NOT_CONFIGURED"
    throw err
  }

  const signature = `${email}::${privateKey.length}`
  if (cachedSheetsClient && cachedCredSignature === signature) {
    return cachedSheetsClient
  }

  const auth = new google.auth.GoogleAuth({
    credentials: {
      client_email: email,
      private_key: privateKey,
    },
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  })

  cachedSheetsClient = google.sheets({ version: "v4", auth })
  cachedCredSignature = signature
  return cachedSheetsClient
}

/**
 * Reset cached singleton (useful in tests or credential rotation).
 */
function resetSheetsClientCache() {
  cachedSheetsClient = null
  cachedCredSignature = ""
}

/**
 * Normalize googleapis / Gaxios errors into structured status codes & friendly UI messages.
 */
function extractGoogleError(err) {
  const rawStatus =
    err?.statusCode ||
    err?.status ||
    err?.code ||
    err?.response?.status ||
    500
  const numericStatus = Number(rawStatus)
  const statusCode = Number.isFinite(numericStatus) && numericStatus >= 100 ? numericStatus : 500

  const apiError = err?.response?.data?.error || {}
  const googleStatus = apiError?.status || err?.errors?.[0]?.reason || null
  const rawMessage = apiError?.message || err?.message || "Google Sheets API request failed"

  let googleCode = googleStatus || `HTTP_${statusCode}`
  let message = rawMessage

  if (statusCode === 403 || googleStatus === "PERMISSION_DENIED") {
    googleCode = "AUTH_REVOKED"
    message =
      "Access denied by Google Sheets. Please share this spreadsheet with the CRM service account email as Viewer."
  } else if (statusCode === 404 || googleStatus === "NOT_FOUND") {
    googleCode = "NOT_FOUND"
    message = "Google Spreadsheet or tab was not found or has been deleted."
  } else if (statusCode === 429 || googleStatus === "RATE_LIMIT_EXCEEDED" || googleStatus === "QUOTA_EXCEEDED") {
    googleCode = "RATE_LIMITED"
    message = "Google Sheets API rate limit exceeded. Sync will retry automatically with backoff."
  }

  return {
    statusCode,
    googleCode,
    message,
  }
}

module.exports = {
  getSheetsClient,
  getServiceAccountEmail,
  extractGoogleError,
  resetSheetsClientCache,
}
