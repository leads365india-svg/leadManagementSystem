require("dotenv").config({ path: require("path").join(__dirname, "../.env") })

const mongoose = require("mongoose")
const connectDB = require("../db/connection")
const { backfillLeadLastActivityAt } = require("../services/leadService")

async function main() {
  const tenantArg = process.argv.find((arg) => arg.startsWith("--tenantId="))
  const tenantId = tenantArg ? tenantArg.split("=")[1].trim() : null

  await connectDB()
  try {
    const result = await backfillLeadLastActivityAt({ tenantId: tenantId || null })
    console.log(
      `[Backfill] Lead.lastActivityAt complete (scope=${tenantId || "all"}): matched=${result.matched}, modified=${result.modified}`,
    )
  } finally {
    await mongoose.disconnect()
  }
}

main().catch((err) => {
  console.error("[Backfill] Failed:", err)
  process.exit(1)
})
