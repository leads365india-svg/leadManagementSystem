const cron = require("node-cron")
const { runDueSheetSyncs } = require("../services/googleSheetSync")

let cronTask = null
let tickRunning = false

/**
 * Start in-process Google Sheets sync scheduler when ENABLE_IN_PROCESS_CRON === "true".
 */
function startSheetSyncCron() {
  if (process.env.ENABLE_IN_PROCESS_CRON !== "true") {
    return null
  }
  if (cronTask) {
    return cronTask
  }

  const expr = String(process.env.SHEET_SYNC_CRON_EXPR || "*/2 * * * *").trim()
  if (!cron.validate(expr)) {
    console.warn(`[SheetSyncCron] Invalid SHEET_SYNC_CRON_EXPR '${expr}'; scheduler not started.`)
    return null
  }

  cronTask = cron.schedule(expr, async () => {
    if (tickRunning) {
      return
    }
    tickRunning = true
    try {
      await runDueSheetSyncs()
    } catch (err) {
      console.error("[SheetSyncCron] Scheduled tick error:", err.message)
    } finally {
      tickRunning = false
    }
  })

  console.log(`✅ [SheetSyncCron] Google Sheets sync scheduler started (${expr}).`)
  return cronTask
}

function stopSheetSyncCron() {
  if (cronTask) {
    try {
      cronTask.stop()
    } catch (_) {}
    cronTask = null
  }
}

module.exports = {
  startSheetSyncCron,
  stopSheetSyncCron,
}
