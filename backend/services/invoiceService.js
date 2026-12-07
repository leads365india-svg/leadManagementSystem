const BusinessProduct = require("../models/BusinessProduct")
const Invoice = require("../models/Invoice")
const {
  INVOICE_STATUSES,
  INVOICE_TAX_MODES,
  PAYMENT_METHODS,
} = require("../models/Invoice")
const SalesOrder = require("../models/SalesOrder")
const Lead = require("../models/Lead")
const { TenantBusinessProfile } = require("../models/TenantBusinessProfile")
const Account = require("../models/Account")
const TenantEmailConfig = require("../models/TenantEmailConfig")
const { Integration } = require("../models/Integration")
const { getNextInventoryNumber } = require("../models/InventoryCounter")
const { adjustProductStock, createInventoryError } = require("./inventoryStockHelper")
const {
  toObjectId,
  extractActorObjectId,
  escapeRegex,
  roundMoney,
  parsePagination,
} = require("./inventoryCatalogService")
const salesOrderService = require("./salesOrderService")
const emailProvider = require("./emailProvider.service")
const whatsappService = require("./whatsappService")
const whatsappQrService = require("./whatsappQrService")
const { normalizePhoneE164 } = require("../utils/phoneNormalizer")
const { activity } = require("./activityService")
const audit = require("./auditService")

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Official 2-digit Indian GST State & UT codes mapped from common state names / abbreviations
const INDIAN_STATE_CODES = {
  "jammu and kashmir": "01",
  "jammu & kashmir": "01",
  jk: "01",
  "himachal pradesh": "02",
  hp: "02",
  punjab: "03",
  pb: "03",
  chandigarh: "04",
  ch: "04",
  uttarakhand: "05",
  uk: "05",
  haryana: "06",
  hr: "06",
  delhi: "07",
  "new delhi": "07",
  dl: "07",
  rajasthan: "08",
  rj: "08",
  "uttar pradesh": "09",
  up: "09",
  bihar: "10",
  br: "10",
  sikkim: "11",
  sk: "11",
  "arunachal pradesh": "12",
  ar: "12",
  nagaland: "13",
  nl: "13",
  manipur: "14",
  mn: "14",
  mizoram: "15",
  mz: "15",
  tripura: "16",
  tr: "16",
  meghalaya: "17",
  ml: "17",
  assam: "18",
  as: "18",
  "west bengal": "19",
  wb: "19",
  jharkhand: "20",
  jh: "20",
  odisha: "21",
  orissa: "21",
  od: "21",
  chhattisgarh: "22",
  cg: "22",
  "madhya pradesh": "23",
  mp: "23",
  gujarat: "24",
  gj: "24",
  "daman and diu": "25",
  "dadra and nagar haveli": "26",
  "dadra & nagar haveli and daman & diu": "26",
  maharashtra: "27",
  mh: "27",
  "andhra pradesh": "37",
  ap: "37",
  karnataka: "29",
  ka: "29",
  goa: "30",
  ga: "30",
  lakshadweep: "31",
  ld: "31",
  kerala: "32",
  kl: "32",
  "tamil nadu": "33",
  tn: "33",
  puducherry: "34",
  pondicherry: "34",
  py: "34",
  "andaman and nicobar islands": "35",
  "andaman & nicobar": "35",
  telangana: "36",
  ts: "36",
  tg: "36",
  ladakh: "38",
  la: "38",
}

function normalizeStateKey(rawState = "") {
  if (typeof rawState !== "string") return ""
  return rawState
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9&\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function extractStateIdentity({ state = "", gstin = "" } = {}) {
  const cleanGstin = typeof gstin === "string" ? gstin.trim().toUpperCase() : ""
  let code = null
  if (/^\d{2}[A-Z0-9]{5,}$/.test(cleanGstin)) {
    code = cleanGstin.slice(0, 2)
  }

  const rawStateStr = typeof state === "string" ? state.trim() : ""
  if (!code && /^\d{2}\b/.test(rawStateStr)) {
    code = rawStateStr.slice(0, 2)
  }

  const normalizedName = normalizeStateKey(rawStateStr.replace(/^\d{2}[\s-]*/, ""))
  if (!code && normalizedName && INDIAN_STATE_CODES[normalizedName]) {
    code = INDIAN_STATE_CODES[normalizedName]
  }

  return {
    code,
    name: normalizedName,
  }
}

function resolveTaxMode({
  explicitTaxMode = null,
  sellerSnapshot = {},
  customerSnapshot = {},
  placeOfSupply = "",
}) {
  if (
    typeof explicitTaxMode === "string" &&
    explicitTaxMode.trim() !== ""
  ) {
    const clean = explicitTaxMode.trim().toLowerCase()
    if (!INVOICE_TAX_MODES.includes(clean)) {
      throw createInventoryError(
        `Invalid taxMode '${explicitTaxMode}'. Must be one of: ${INVOICE_TAX_MODES.join(", ")}`,
        400,
      )
    }
    return clean
  }

  const sellerId = extractStateIdentity({
    state: sellerSnapshot.state,
    gstin: sellerSnapshot.gstin,
  })
  const buyerId = extractStateIdentity({
    state: placeOfSupply || customerSnapshot.state || "",
    gstin: customerSnapshot.gstin,
  })

  if (sellerId.code && buyerId.code) {
    return sellerId.code === buyerId.code ? "cgst_sgst" : "igst"
  }
  if (sellerId.name && buyerId.name) {
    return sellerId.name === buyerId.name ? "cgst_sgst" : "igst"
  }

  return "cgst_sgst"
}

function formatProfileAddress(address = {}) {
  if (!address || typeof address !== "object") return ""
  return [
    address.street,
    address.city,
    address.state,
    address.postalCode,
    address.country,
  ]
    .filter((part) => typeof part === "string" && part.trim())
    .map((part) => part.trim())
    .join(", ")
}

async function buildSellerSnapshot({ tenantId, payloadSeller = {} }) {
  const [profile, account] = await Promise.all([
    TenantBusinessProfile.findOne({ tenantId })
      .setOptions({ skipTenantFilter: true })
      .lean(),
    Account.findOne({ accountId: tenantId }).lean(),
  ])

  const override = payloadSeller && typeof payloadSeller === "object" ? payloadSeller : {}
  const meta = account?.metadata && typeof account.metadata === "object" ? account.metadata : {}

  const gstin = String(
    override.gstin || profile?.gstin || meta.gstin || "",
  )
    .trim()
    .toUpperCase()

  const pan = String(
    override.pan ||
      profile?.pan ||
      meta.pan ||
      (gstin.length >= 12 ? gstin.slice(2, 12) : ""),
  )
    .trim()
    .toUpperCase()

  return {
    businessName: String(
      override.businessName ||
        profile?.businessName ||
        account?.companyName ||
        account?.displayName ||
        tenantId,
    ).trim(),
    gstin,
    pan,
    state: String(
      override.state || profile?.address?.state || meta.state || "",
    ).trim(),
    address: String(
      override.address ||
        formatProfileAddress(profile?.address) ||
        meta.address ||
        "",
    ).trim(),
    phone: String(
      override.phone || profile?.contactPhone || account?.contactNumber || "",
    ).trim(),
    email: String(
      override.email || profile?.contactEmail || account?.adminEmail || "",
    )
      .trim()
      .toLowerCase(),
    bankDetails: String(
      override.bankDetails || meta.bankDetails || "",
    ).trim(),
  }
}

function normalizeCustomerSnapshot(raw = {}, lead = null, fallbackState = "") {
  const snap = raw && typeof raw === "object" ? raw : {}
  return {
    name:
      typeof snap.name === "string" && snap.name.trim()
        ? snap.name.trim()
        : lead?.name || "",
    phone:
      typeof snap.phone === "string" && snap.phone.trim()
        ? snap.phone.trim()
        : lead?.phone || "",
    email:
      typeof snap.email === "string" && snap.email.trim()
        ? snap.email.trim().toLowerCase()
        : (lead?.email || "").toLowerCase(),
    company:
      typeof snap.company === "string" && snap.company.trim()
        ? snap.company.trim()
        : lead?.company || "",
    gstin:
      typeof snap.gstin === "string" && snap.gstin.trim()
        ? snap.gstin.trim().toUpperCase()
        : "",
    state:
      typeof snap.state === "string" && snap.state.trim()
        ? snap.state.trim()
        : typeof fallbackState === "string" && fallbackState.trim()
          ? fallbackState.trim()
          : lead?.state || lead?.city || "",
  }
}

async function buildInvoiceItemsAndTotals({
  tenantId,
  rawItems,
  taxMode = "cgst_sgst",
  shippingCharges = 0,
  roundOff = 0,
  amountPaid = 0,
}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw createInventoryError("Invoice must contain at least one line item", 400)
  }

  const productIds = []
  for (const row of rawItems) {
    if (!row || typeof row !== "object") {
      throw createInventoryError("Invalid line item format", 400)
    }
    const rawProdId = row.productId?._id || row.productId
    const pId = toObjectId(rawProdId, "items.productId")
    if (!pId) {
      throw createInventoryError("Every invoice line item requires productId", 400)
    }
    productIds.push(pId)
  }

  const productDocs = await BusinessProduct.find({
    _id: { $in: productIds },
    tenantId,
    isDeleted: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .lean()

  const productMap = new Map(productDocs.map((p) => [p._id.toString(), p]))

  const normalizedItems = []
  let subtotal = 0
  let discountTotal = 0
  let cgstTotal = 0
  let sgstTotal = 0
  let igstTotal = 0
  let taxTotal = 0

  for (const row of rawItems) {
    const prodIdStr = toObjectId(row.productId?._id || row.productId, "items.productId").toString()
    const prod = productMap.get(prodIdStr)
    if (!prod) {
      throw createInventoryError(`Product '${prodIdStr}' not found in this tenant`, 404, "PRODUCT_NOT_FOUND")
    }

    const qty = Number(row.qty ?? row.quantity)
    if (!Number.isFinite(qty) || qty < 1) {
      throw createInventoryError(`qty must be at least 1 for product '${prod.name}'`, 400)
    }

    const unitPrice =
      row.unitPrice !== undefined && row.unitPrice !== null
        ? Number(row.unitPrice)
        : Number(prod.price?.amount || 0)
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw createInventoryError(`unitPrice cannot be negative for product '${prod.name}'`, 400)
    }

    const rawDiscount = row.discountAmount !== undefined ? row.discountAmount : row.discount
    const discountAmount = rawDiscount !== undefined && rawDiscount !== null ? Number(rawDiscount) : 0
    if (!Number.isFinite(discountAmount) || discountAmount < 0) {
      throw createInventoryError(`discountAmount cannot be negative for product '${prod.name}'`, 400)
    }

    const gross = roundMoney(qty * unitPrice)
    if (discountAmount > gross) {
      throw createInventoryError(`discountAmount cannot exceed line amount for product '${prod.name}'`, 400)
    }

    const gstRate =
      row.gstRate !== undefined && row.gstRate !== null
        ? Number(row.gstRate)
        : Number(prod.gstRate ?? 18)
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) {
      throw createInventoryError(`gstRate must be 0..100 for product '${prod.name}'`, 400)
    }

    const taxableAmount = roundMoney(gross - discountAmount)

    let cgstRate = 0
    let sgstRate = 0
    let igstRate = 0
    let cgstAmount = 0
    let sgstAmount = 0
    let igstAmount = 0

    if (taxMode === "cgst_sgst") {
      cgstRate = roundMoney(gstRate / 2)
      sgstRate = roundMoney(gstRate - cgstRate)
      cgstAmount = roundMoney((taxableAmount * cgstRate) / 100)
      sgstAmount = roundMoney((taxableAmount * sgstRate) / 100)
    } else if (taxMode === "igst") {
      igstRate = gstRate
      igstAmount = roundMoney((taxableAmount * igstRate) / 100)
    }

    const taxAmount = roundMoney(cgstAmount + sgstAmount + igstAmount)
    const lineTotal = roundMoney(taxableAmount + taxAmount)

    subtotal = roundMoney(subtotal + gross)
    discountTotal = roundMoney(discountTotal + discountAmount)
    cgstTotal = roundMoney(cgstTotal + cgstAmount)
    sgstTotal = roundMoney(sgstTotal + sgstAmount)
    igstTotal = roundMoney(igstTotal + igstAmount)
    taxTotal = roundMoney(taxTotal + taxAmount)

    normalizedItems.push({
      productId: prod._id,
      productName:
        typeof row.productName === "string" && row.productName.trim()
          ? row.productName.trim()
          : prod.name,
      sku: prod.sku || row.sku || "",
      hsnCode:
        typeof row.hsnCode === "string" && row.hsnCode.trim()
          ? row.hsnCode.trim()
          : prod.hsnCode || "",
      unit:
        typeof row.unit === "string" && row.unit.trim()
          ? row.unit.trim()
          : prod.unit || "pcs",
      qty,
      unitPrice: roundMoney(unitPrice),
      discountAmount: roundMoney(discountAmount),
      taxableAmount,
      gstRate,
      cgstRate,
      sgstRate,
      igstRate,
      cgstAmount,
      sgstAmount,
      igstAmount,
      taxAmount,
      lineTotal,
    })
  }

  const shippingNum = Number(shippingCharges) || 0
  if (!Number.isFinite(shippingNum) || shippingNum < 0) {
    throw createInventoryError("Shipping charges cannot be negative", 400)
  }
  const cleanShipping = roundMoney(shippingNum)
  const cleanRoundOff = Number.isFinite(Number(roundOff)) ? roundMoney(Number(roundOff)) : 0

  const grandTotal = roundMoney(
    Math.max(0, subtotal - discountTotal + taxTotal + cleanShipping + cleanRoundOff),
  )
  const paidNum = roundMoney(Math.max(0, Number(amountPaid) || 0))
  const balanceDue = roundMoney(Math.max(0, grandTotal - paidNum))

  return {
    items: normalizedItems,
    subtotal,
    discountTotal,
    cgstTotal,
    sgstTotal,
    igstTotal,
    taxTotal,
    shippingCharges: cleanShipping,
    roundOff: cleanRoundOff,
    grandTotal,
    amountPaid: paidNum,
    balanceDue,
  }
}

async function aggregateTrackedInvoiceQuantities(items, tenantId) {
  const qtyByProduct = new Map()
  const orderedIds = []

  for (const item of items || []) {
    const pIdStr = (item.productId?._id || item.productId || "").toString()
    if (!pIdStr) continue
    if (!qtyByProduct.has(pIdStr)) {
      qtyByProduct.set(pIdStr, 0)
      orderedIds.push(pIdStr)
    }
    qtyByProduct.set(pIdStr, qtyByProduct.get(pIdStr) + Number(item.qty || 0))
  }

  const products = await BusinessProduct.find({
    _id: { $in: orderedIds },
    tenantId,
    isDeleted: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id trackInventory purchasePrice")
    .lean()

  const productMap = new Map(products.map((p) => [p._id.toString(), p]))
  const trackedEntries = []

  for (const pIdStr of orderedIds) {
    const totalQty = qtyByProduct.get(pIdStr)
    if (totalQty <= 0) continue
    const prod = productMap.get(pIdStr)
    if (!prod || prod.trackInventory === false) continue

    trackedEntries.push({
      productId: prod._id,
      totalQty,
      purchasePrice: Number(prod.purchasePrice || 0),
    })
  }

  return trackedEntries
}

/**
 * Atomic multi-item stock deduction helper for standalone direct invoices.
 * Compensates all deducted products in reverse order if any line fails.
 */
async function deductInvoiceStockAtomically({ tenantId, workspaceId = null, invoice, user = null }) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)

  const claimedInv = await Invoice.findOneAndUpdate(
    {
      _id: invoice._id,
      tenantId: cleanTenantId,
      isDeleted: { $ne: true },
      stockDeducted: { $ne: true },
      status: { $ne: "void" },
    },
    { $set: { stockDeducted: true } },
    { new: true },
  ).setOptions({ skipTenantFilter: true })

  if (!claimedInv) {
    throw createInventoryError(
      `Invoice '${invoice.invoiceNumber}' stock has already been deducted or cannot be issued`,
      409,
    )
  }

  const trackedEntries = await aggregateTrackedInvoiceQuantities(claimedInv.items, cleanTenantId)
  const deductedLog = []

  try {
    for (const entry of trackedEntries) {
      await adjustProductStock({
        tenantId: cleanTenantId,
        workspaceId: workspaceId ?? claimedInv.workspaceId ?? null,
        productId: entry.productId,
        quantityDelta: -entry.totalQty,
        movementType: "sales_order_out",
        unitCost: entry.purchasePrice,
        referenceType: "invoice",
        referenceId: claimedInv._id,
        referenceNumber: claimedInv.invoiceNumber,
        notes: `Stock deducted on standalone invoice ${claimedInv.invoiceNumber}`,
        performedBy: actorId,
      })
      deductedLog.push({
        productId: entry.productId,
        qty: entry.totalQty,
        unitCost: entry.purchasePrice,
      })
    }
  } catch (deductErr) {
    for (let i = deductedLog.length - 1; i >= 0; i--) {
      const prev = deductedLog[i]
      try {
        await adjustProductStock({
          tenantId: cleanTenantId,
          workspaceId: workspaceId ?? claimedInv.workspaceId ?? null,
          productId: prev.productId,
          quantityDelta: prev.qty,
          movementType: "sales_order_cancel",
          unitCost: prev.unitCost,
          referenceType: "invoice",
          referenceId: claimedInv._id,
          referenceNumber: claimedInv.invoiceNumber,
          notes: `Rollback failed invoice ${claimedInv.invoiceNumber}`,
          performedBy: actorId,
        })
      } catch (rollbackErr) {
        console.error(
          `[Invoice] Rollback error for product ${prev.productId} on ${claimedInv.invoiceNumber}:`,
          rollbackErr.message,
        )
      }
    }

    await Invoice.updateOne(
      { _id: claimedInv._id, tenantId: cleanTenantId },
      { $set: { stockDeducted: false } },
    ).setOptions({ skipTenantFilter: true })

    throw deductErr
  }

  return claimedInv
}

async function restoreInvoiceStockOnVoid({ tenantId, workspaceId = null, invoice, user = null, reason = "" }) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)
  const trackedEntries = await aggregateTrackedInvoiceQuantities(invoice.items, cleanTenantId)

  for (const entry of trackedEntries) {
    await adjustProductStock({
      tenantId: cleanTenantId,
      workspaceId: workspaceId ?? invoice.workspaceId ?? null,
      productId: entry.productId,
      quantityDelta: entry.totalQty,
      movementType: "sales_order_cancel",
      unitCost: entry.purchasePrice,
      referenceType: "invoice",
      referenceId: invoice._id,
      referenceNumber: invoice.invoiceNumber,
      notes: reason
        ? `Voided invoice ${invoice.invoiceNumber}: ${reason}`
        : `Stock restored on voiding ${invoice.invoiceNumber}`,
      performedBy: actorId,
    })
  }
}

function populateInvoiceQuery(query) {
  return query
    .populate("leadId", "name phone email company")
    .populate("salesOrderId", "soNumber status grandTotal")
    .populate("createdBy", "name email")
}

function populateInvoiceById(invoiceId, tenantId) {
  return populateInvoiceQuery(
    Invoice.findOne({ _id: invoiceId, tenantId, isDeleted: { $ne: true } }),
  ).setOptions({ skipTenantFilter: true })
}

function formatInvoice(doc) {
  if (!doc) return null
  const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc }
  const idStr = (plain._id || plain.id || "").toString()
  return {
    ...plain,
    _id: idStr,
    id: idStr,
    workspaceId: plain.workspaceId ? plain.workspaceId.toString() : null,
    salesOrderId:
      plain.salesOrderId && typeof plain.salesOrderId === "object" && plain.salesOrderId._id
        ? {
            _id: plain.salesOrderId._id.toString(),
            id: plain.salesOrderId._id.toString(),
            soNumber: plain.salesOrderId.soNumber || "",
            status: plain.salesOrderId.status || "",
            grandTotal: plain.salesOrderId.grandTotal ?? 0,
          }
        : plain.salesOrderId
          ? plain.salesOrderId.toString()
          : null,
    leadId:
      plain.leadId && typeof plain.leadId === "object" && plain.leadId._id
        ? {
            _id: plain.leadId._id.toString(),
            id: plain.leadId._id.toString(),
            name: plain.leadId.name || "",
            phone: plain.leadId.phone || "",
            email: plain.leadId.email || "",
            company: plain.leadId.company || "",
          }
        : plain.leadId
          ? plain.leadId.toString()
          : null,
    quotationId: plain.quotationId ? plain.quotationId.toString() : null,
    createdBy:
      plain.createdBy && typeof plain.createdBy === "object" && plain.createdBy._id
        ? {
            _id: plain.createdBy._id.toString(),
            id: plain.createdBy._id.toString(),
            name: plain.createdBy.name || "",
            email: plain.createdBy.email || "",
          }
        : plain.createdBy
          ? plain.createdBy.toString()
          : null,
    items: Array.isArray(plain.items)
      ? plain.items.map((item) => ({
          ...item,
          _id: item._id ? item._id.toString() : undefined,
          id: item._id ? item._id.toString() : undefined,
          productId:
            item.productId && typeof item.productId === "object" && item.productId._id
              ? item.productId._id.toString()
              : item.productId
                ? item.productId.toString()
                : null,
        }))
      : [],
    payments: Array.isArray(plain.payments)
      ? plain.payments.map((pay) => ({
          ...pay,
          _id: pay._id ? pay._id.toString() : undefined,
          id: pay._id ? pay._id.toString() : undefined,
          recordedBy: pay.recordedBy ? pay.recordedBy.toString() : null,
        }))
      : [],
  }
}

async function recordInvoiceLeadActivity({
  tenantId,
  workspaceId = null,
  leadId,
  type,
  user,
  invoice,
  extraPayload = {},
  req = null,
}) {
  if (!leadId) return
  try {
    await activity.record(
      {
        tenantId,
        workspaceId: workspaceId || undefined,
        leadId,
        type,
        actor: {
          id: user?._id || user?.id || null,
          name: user?.name || user?.email || "System",
          email: user?.email || "",
          role: user?.role || "agent",
        },
        payload: {
          invoiceId: invoice._id.toString(),
          invoiceNumber: invoice.invoiceNumber,
          salesOrderId: invoice.salesOrderId ? invoice.salesOrderId.toString() : null,
          status: invoice.status,
          taxMode: invoice.taxMode,
          grandTotal: invoice.grandTotal,
          amountPaid: invoice.amountPaid,
          balanceDue: invoice.balanceDue,
          ...extraPayload,
        },
      },
      req,
    )
  } catch (err) {
    console.warn(`Non-fatal invoice activity (${type}) failed:`, err.message)
  }
}

async function listInvoices({ tenantId, workspaceId = null, query = {} }) {
  const cleanTenantId = String(tenantId || "").trim()
  const { page, limit, skip } = parsePagination(query)

  const filter = { tenantId: cleanTenantId, isDeleted: { $ne: true } }
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  if (workspaceObjId) {
    filter.workspaceId = workspaceObjId
  }

  if (query.status && typeof query.status === "string" && query.status !== "all") {
    const cleanStatuses = query.status
      .split(",")
      .map((s) => s.trim())
      .filter((s) => INVOICE_STATUSES.includes(s))
    if (cleanStatuses.length === 1) {
      filter.status = cleanStatuses[0]
    } else if (cleanStatuses.length > 1) {
      filter.status = { $in: cleanStatuses }
    }
  }

  if (query.overdueOnly === "true" || query.overdueOnly === true) {
    filter.$and = [
      { status: { $in: ["issued", "partially_paid", "overdue"] } },
      {
        $or: [
          { status: "overdue" },
          { dueDate: { $lt: new Date(), $ne: null } },
        ],
      },
    ]
  }

  if (query.leadId) {
    filter.leadId = toObjectId(query.leadId, "leadId")
  }
  if (query.salesOrderId) {
    filter.salesOrderId = toObjectId(query.salesOrderId, "salesOrderId")
  }

  if (query.search && typeof query.search === "string" && query.search.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i")
    filter.$or = [
      { invoiceNumber: rx },
      { "customerSnapshot.name": rx },
      { "customerSnapshot.phone": rx },
      { "customerSnapshot.company": rx },
    ]
  }

  const [rows, total] = await Promise.all([
    populateInvoiceQuery(Invoice.find(filter))
      .setOptions({ skipTenantFilter: true })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Invoice.countDocuments(filter).setOptions({ skipTenantFilter: true }),
  ])

  const formatted = rows.map(formatInvoice)
  return {
    items: formatted,
    invoices: formatted,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  }
}

async function getInvoiceById({ tenantId, workspaceId = null, invoiceId }) {
  const cleanTenantId = String(tenantId || "").trim()
  const invObjId = toObjectId(invoiceId, "invoiceId")

  const findFilter = { _id: invObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const doc = await populateInvoiceQuery(Invoice.findOne(findFilter)).setOptions({
    skipTenantFilter: true,
  })
  if (!doc) {
    throw createInventoryError("Invoice not found", 404, "INVOICE_NOT_FOUND")
  }

  return formatInvoice(doc)
}

async function createInvoiceFromSalesOrder({
  tenantId,
  workspaceId = null,
  user = null,
  salesOrderId,
  payload = {},
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)
  const soObjId = toObjectId(salesOrderId, "salesOrderId")

  const findSoFilter = { _id: soObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  if (workspaceObjId) findSoFilter.workspaceId = workspaceObjId

  let so = await SalesOrder.findOne(findSoFilter)
    .setOptions({ skipTenantFilter: true })
    .lean()
  if (!so) {
    throw createInventoryError("Sales order not found", 404, "SO_NOT_FOUND")
  }

  if (so.status === "cancelled") {
    throw createInventoryError("Cannot generate invoice for a cancelled sales order", 400, "INVALID_SO_STATUS")
  }

  // Prevent duplicate active non-void invoice for the same SalesOrder
  const existingInv = await Invoice.findOne({
    tenantId: cleanTenantId,
    salesOrderId: soObjId,
    status: { $ne: "void" },
    isDeleted: { $ne: true },
  })
    .setOptions({ skipTenantFilter: true })
    .select("_id invoiceNumber")
    .lean()

  if (existingInv) {
    const dupErr = createInventoryError(
      `Sales order is already invoiced (${existingInv.invoiceNumber})`,
      409,
      "ALREADY_INVOICED",
    )
    dupErr.invoiceNumber = existingInv.invoiceNumber
    dupErr.invoiceId = existingInv._id.toString()
    throw dupErr
  }

  // Auto-confirm draft Sales Order before invoicing so stock is guaranteed deducted once
  if (so.status === "draft" && so.stockDeducted !== true) {
    await salesOrderService.updateSalesOrder({
      tenantId: cleanTenantId,
      workspaceId: workspaceObjId ?? so.workspaceId ?? null,
      user,
      soId: so._id.toString(),
      updates: { status: "confirmed" },
      req,
    })

    so = await SalesOrder.findOne({ _id: so._id, tenantId: cleanTenantId, isDeleted: { $ne: true } })
      .setOptions({ skipTenantFilter: true })
      .lean()
  }

  const lead = so.leadId
    ? await Lead.findOne({ _id: so.leadId, tenantId: cleanTenantId })
        .setOptions({ skipTenantFilter: true })
        .lean()
    : null

  const sellerSnapshot = await buildSellerSnapshot({
    tenantId: cleanTenantId,
    payloadSeller: payload.sellerSnapshot,
  })

  const placeOfSupply = String(
    payload.placeOfSupply ||
      payload.customerSnapshot?.state ||
      lead?.state ||
      lead?.city ||
      "",
  ).trim()

  const customerSnapshot = normalizeCustomerSnapshot(
    { ...(so.customerSnapshot || {}), ...(payload.customerSnapshot || {}) },
    lead,
    placeOfSupply,
  )

  const taxMode = resolveTaxMode({
    explicitTaxMode: payload.taxMode,
    sellerSnapshot,
    customerSnapshot,
    placeOfSupply,
  })

  const calculated = await buildInvoiceItemsAndTotals({
    tenantId: cleanTenantId,
    rawItems: so.items,
    taxMode,
    shippingCharges: payload.shippingCharges ?? so.shippingCharges ?? 0,
    roundOff: payload.roundOff ?? 0,
    amountPaid: 0,
  })

  const requestedStatus =
    payload.status === "draft" ? "draft" : "issued"

  const invoiceDate = payload.invoiceDate ? new Date(payload.invoiceDate) : new Date()
  const dueDate = payload.dueDate ? new Date(payload.dueDate) : null
  if (Number.isNaN(invoiceDate.getTime())) {
    throw createInventoryError("Invalid invoiceDate format", 400)
  }
  if (dueDate && Number.isNaN(dueDate.getTime())) {
    throw createInventoryError("Invalid dueDate format", 400)
  }

  const invoiceNumber = await getNextInventoryNumber(cleanTenantId, "INV")

  let invoice
  try {
    invoice = await Invoice.create({
      tenantId: cleanTenantId,
      workspaceId: workspaceObjId ?? so.workspaceId ?? null,
      invoiceNumber,
      salesOrderId: so._id,
      leadId: so.leadId || null,
      quotationId: so.quotationId || null,
      sellerSnapshot,
      customerSnapshot,
      billingAddress:
        typeof payload.billingAddress === "string" && payload.billingAddress.trim()
          ? payload.billingAddress.trim()
          : so.billingAddress || "",
      shippingAddress:
        typeof payload.shippingAddress === "string" && payload.shippingAddress.trim()
          ? payload.shippingAddress.trim()
          : so.shippingAddress || "",
      placeOfSupply,
      taxMode,
      status: requestedStatus,
      stockDeducted: false, // SO already handled stock deduction; never double-deduct
      invoiceDate,
      dueDate,
      notes: typeof payload.notes === "string" ? payload.notes : so.notes || "",
      termsAndConditions:
        typeof payload.termsAndConditions === "string" ? payload.termsAndConditions : "",
      createdBy: actorId,
      ...calculated,
    })
  } catch (createErr) {
    if (createErr?.code === 11000) {
      const existingRace = await Invoice.findOne({
        tenantId: cleanTenantId,
        salesOrderId: soObjId,
        status: { $ne: "void" },
        isDeleted: { $ne: true },
      })
        .setOptions({ skipTenantFilter: true })
        .select("_id invoiceNumber")
        .lean()
      const err = createInventoryError(
        `Sales order is already invoiced${existingRace?.invoiceNumber ? ` (${existingRace.invoiceNumber})` : ""}`,
        409,
        "ALREADY_INVOICED",
      )
      if (existingRace) {
        err.invoiceNumber = existingRace.invoiceNumber
        err.invoiceId = existingRace._id.toString()
      }
      throw err
    }
    throw createErr
  }

  await SalesOrder.updateOne(
    { _id: so._id, tenantId: cleanTenantId },
    { $set: { invoiceId: invoice._id } },
  ).setOptions({ skipTenantFilter: true })

  await recordInvoiceLeadActivity({
    tenantId: cleanTenantId,
    workspaceId: invoice.workspaceId,
    leadId: invoice.leadId,
    type: "invoice.created",
    user,
    invoice,
    req,
  })

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_INV_CREATE,
      entity: "Invoice",
      entityId: invoice._id,
      summary: `Created GST invoice ${invoice.invoiceNumber} from sales order ${so.soNumber}`,
      details: {
        invoiceNumber: invoice.invoiceNumber,
        salesOrderId: so._id.toString(),
        soNumber: so.soNumber,
        taxMode: invoice.taxMode,
        grandTotal: invoice.grandTotal,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal invoice create audit log error:", auditErr.message)
  }

  const populated = await populateInvoiceById(invoice._id, cleanTenantId)
  return formatInvoice(populated || invoice)
}

async function createStandaloneInvoice({
  tenantId,
  workspaceId = null,
  user = null,
  payload = {},
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)
  const workspaceObjId = toObjectId(workspaceId ?? payload.workspaceId, "workspaceId")

  const leadObjId = toObjectId(payload.leadId, "leadId")
  const quotationObjId = toObjectId(payload.quotationId, "quotationId")

  let lead = null
  if (leadObjId) {
    lead = await Lead.findOne({ _id: leadObjId, tenantId: cleanTenantId })
      .setOptions({ skipTenantFilter: true })
      .lean()
    if (!lead) {
      throw createInventoryError("Referenced lead not found in this tenant", 404, "LEAD_NOT_FOUND")
    }
  }

  const requestedStatus = payload.status === "draft" ? "draft" : "issued"
  if (
    typeof payload.status === "string" &&
    !["draft", "issued"].includes(payload.status)
  ) {
    throw createInventoryError(
      "New standalone invoice can only be created as 'draft' or 'issued'",
      400,
    )
  }

  const sellerSnapshot = await buildSellerSnapshot({
    tenantId: cleanTenantId,
    payloadSeller: payload.sellerSnapshot,
  })

  const placeOfSupply = String(
    payload.placeOfSupply ||
      payload.customerSnapshot?.state ||
      lead?.state ||
      lead?.city ||
      "",
  ).trim()

  const customerSnapshot = normalizeCustomerSnapshot(
    payload.customerSnapshot,
    lead,
    placeOfSupply,
  )

  const taxMode = resolveTaxMode({
    explicitTaxMode: payload.taxMode,
    sellerSnapshot,
    customerSnapshot,
    placeOfSupply,
  })

  const calculated = await buildInvoiceItemsAndTotals({
    tenantId: cleanTenantId,
    rawItems: payload.items,
    taxMode,
    shippingCharges: payload.shippingCharges ?? 0,
    roundOff: payload.roundOff ?? 0,
    amountPaid: 0,
  })

  const invoiceDate = payload.invoiceDate ? new Date(payload.invoiceDate) : new Date()
  const dueDate = payload.dueDate ? new Date(payload.dueDate) : null
  if (Number.isNaN(invoiceDate.getTime())) {
    throw createInventoryError("Invalid invoiceDate format", 400)
  }
  if (dueDate && Number.isNaN(dueDate.getTime())) {
    throw createInventoryError("Invalid dueDate format", 400)
  }

  const shouldDeductStock =
    payload.deductStock !== false && requestedStatus !== "draft"

  const invoiceNumber = await getNextInventoryNumber(cleanTenantId, "INV")

  const invoice = await Invoice.create({
    tenantId: cleanTenantId,
    workspaceId: workspaceObjId ?? lead?.workspaceId ?? null,
    invoiceNumber,
    salesOrderId: null,
    leadId: lead?._id || null,
    quotationId: quotationObjId || null,
    sellerSnapshot,
    customerSnapshot,
    billingAddress: typeof payload.billingAddress === "string" ? payload.billingAddress.trim() : "",
    shippingAddress: typeof payload.shippingAddress === "string" ? payload.shippingAddress.trim() : "",
    placeOfSupply,
    taxMode,
    status: requestedStatus,
    stockDeducted: false,
    invoiceDate,
    dueDate,
    notes: typeof payload.notes === "string" ? payload.notes : "",
    termsAndConditions:
      typeof payload.termsAndConditions === "string" ? payload.termsAndConditions : "",
    createdBy: actorId,
    ...calculated,
  })

  if (shouldDeductStock) {
    try {
      await deductInvoiceStockAtomically({
        tenantId: cleanTenantId,
        workspaceId: invoice.workspaceId,
        invoice,
        user,
      })
      invoice.stockDeducted = true
    } catch (deductErr) {
      await Invoice.deleteOne({ _id: invoice._id, tenantId: cleanTenantId }).setOptions({
        skipTenantFilter: true,
      })
      throw deductErr
    }
  }

  await recordInvoiceLeadActivity({
    tenantId: cleanTenantId,
    workspaceId: invoice.workspaceId,
    leadId: invoice.leadId,
    type: "invoice.created",
    user,
    invoice,
    req,
  })

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_INV_CREATE,
      entity: "Invoice",
      entityId: invoice._id,
      summary: `Created standalone GST invoice ${invoice.invoiceNumber} (${invoice.taxMode})`,
      details: {
        invoiceNumber: invoice.invoiceNumber,
        taxMode: invoice.taxMode,
        stockDeducted: invoice.stockDeducted,
        grandTotal: invoice.grandTotal,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal standalone invoice audit log error:", auditErr.message)
  }

  const populated = await populateInvoiceById(invoice._id, cleanTenantId)
  return formatInvoice(populated || invoice)
}

async function recordInvoicePayment({
  tenantId,
  workspaceId = null,
  user = null,
  invoiceId,
  payload = {},
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const actorId = extractActorObjectId(user)
  const invObjId = toObjectId(invoiceId, "invoiceId")

  const findFilter = { _id: invObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const invoice = await Invoice.findOne(findFilter).setOptions({ skipTenantFilter: true })
  if (!invoice) {
    throw createInventoryError("Invoice not found", 404, "INVOICE_NOT_FOUND")
  }

  if (invoice.status === "void") {
    throw createInventoryError("Cannot record payment on a voided invoice", 400, "INVOICE_VOIDED")
  }
  if (invoice.status === "paid" || Number(invoice.balanceDue || 0) <= 0) {
    throw createInventoryError("Invoice is already fully paid", 400, "INVOICE_ALREADY_PAID")
  }

  const rawAmount = Number(payload.amount)
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    throw createInventoryError("Payment amount must be greater than 0", 400, "INVALID_PAYMENT_AMOUNT")
  }
  const paymentAmount = roundMoney(rawAmount)
  if (paymentAmount < 0.01) {
    throw createInventoryError("Payment amount must be at least 0.01", 400, "INVALID_PAYMENT_AMOUNT")
  }

  const currentBalance = roundMoney(Number(invoice.balanceDue || 0))
  if (paymentAmount > currentBalance + 0.01) {
    throw createInventoryError(
      `Payment amount (${paymentAmount}) exceeds remaining balance due (${currentBalance})`,
      400,
      "OVERPAYMENT_NOT_ALLOWED",
    )
  }

  const method =
    typeof payload.method === "string" && payload.method.trim()
      ? payload.method.trim().toLowerCase()
      : "upi"
  if (!PAYMENT_METHODS.includes(method)) {
    throw createInventoryError(
      `Invalid payment method '${payload.method}'. Must be one of: ${PAYMENT_METHODS.join(", ")}`,
      400,
    )
  }

  const paidAt = payload.paidAt ? new Date(payload.paidAt) : new Date()
  if (Number.isNaN(paidAt.getTime())) {
    throw createInventoryError("Invalid paidAt date format", 400)
  }

  const grandTotal = roundMoney(Number(invoice.grandTotal || 0))
  const currentPaid = roundMoney(Number(invoice.amountPaid || 0))
  const nextPaidRaw = roundMoney(currentPaid + paymentAmount)
  const nextPaid = Math.min(grandTotal, nextPaidRaw)
  const nextBalance = roundMoney(Math.max(0, grandTotal - nextPaid))
  const isNowPaid = nextBalance === 0
  const nextStatus = isNowPaid ? "paid" : "partially_paid"

  const paymentEntry = {
    amount: paymentAmount,
    method,
    reference: typeof payload.reference === "string" ? payload.reference.trim() : "",
    notes: typeof payload.notes === "string" ? payload.notes.trim() : "",
    paidAt,
    recordedBy: actorId,
  }

  const updated = await Invoice.findOneAndUpdate(
    {
      _id: invoice._id,
      tenantId: cleanTenantId,
      isDeleted: { $ne: true },
      status: invoice.status,
      amountPaid: invoice.amountPaid,
    },
    {
      $push: { payments: paymentEntry },
      $set: {
        amountPaid: nextPaid,
        balanceDue: nextBalance,
        status: nextStatus,
        ...(isNowPaid ? { paidAt } : {}),
      },
    },
    { new: true },
  ).setOptions({ skipTenantFilter: true })

  if (!updated) {
    throw createInventoryError("Concurrent invoice payment detected; please retry", 409, "CONCURRENT_PAYMENT")
  }

  await recordInvoiceLeadActivity({
    tenantId: cleanTenantId,
    workspaceId: updated.workspaceId,
    leadId: updated.leadId,
    type: "invoice.paid",
    user,
    invoice: updated,
    extraPayload: {
      paymentAmount,
      method,
      reference: paymentEntry.reference,
      fullyPaid: isNowPaid,
    },
    req,
  })

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_INV_PAYMENT,
      entity: "Invoice",
      entityId: updated._id,
      summary: `Recorded payment of ${paymentAmount} (${method}) on ${updated.invoiceNumber} (${nextStatus})`,
      details: {
        invoiceNumber: updated.invoiceNumber,
        paymentAmount,
        method,
        reference: paymentEntry.reference,
        amountPaid: updated.amountPaid,
        balanceDue: updated.balanceDue,
        status: updated.status,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal invoice payment audit log error:", auditErr.message)
  }

  const populated = await populateInvoiceById(updated._id, cleanTenantId)
  return formatInvoice(populated || updated)
}

async function voidInvoice({
  tenantId,
  workspaceId = null,
  user = null,
  invoiceId,
  reason = "",
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const invObjId = toObjectId(invoiceId, "invoiceId")

  const findFilter = { _id: invObjId, tenantId: cleanTenantId, isDeleted: { $ne: true } }
  const workspaceObjId = toObjectId(workspaceId, "workspaceId")
  if (workspaceObjId) findFilter.workspaceId = workspaceObjId

  const existing = await Invoice.findOne(findFilter)
    .setOptions({ skipTenantFilter: true })
    .lean()
  if (!existing) {
    throw createInventoryError("Invoice not found", 404, "INVOICE_NOT_FOUND")
  }

  if (existing.status === "void") {
    throw createInventoryError("Invoice is already voided", 400, "INVOICE_ALREADY_VOIDED")
  }

  if (Number(existing.amountPaid || 0) > 0 || existing.status === "paid" || existing.status === "partially_paid") {
    throw createInventoryError(
      "Cannot void an invoice with recorded payments. Please issue a refund or credit note first.",
      400,
      "CANNOT_VOID_PAID_INVOICE",
    )
  }

  const cleanReason = typeof reason === "string" ? reason.trim() : ""
  const claimed = await Invoice.findOneAndUpdate(
    {
      _id: invObjId,
      tenantId: cleanTenantId,
      isDeleted: { $ne: true },
      status: { $nin: ["void", "paid", "partially_paid"] },
      amountPaid: { $lte: 0 },
    },
    {
      $set: {
        status: "void",
        stockDeducted: false,
        voidedAt: new Date(),
        voidReason: cleanReason,
      },
    },
    { new: false },
  ).setOptions({ skipTenantFilter: true })

  if (!claimed) {
    throw createInventoryError("Invoice cannot be voided in its current state", 400)
  }

  if (claimed.stockDeducted === true) {
    await restoreInvoiceStockOnVoid({
      tenantId: cleanTenantId,
      workspaceId: claimed.workspaceId,
      invoice: claimed,
      user,
      reason: cleanReason,
    })
  }

  if (claimed.salesOrderId) {
    await SalesOrder.updateOne(
      { _id: claimed.salesOrderId, tenantId: cleanTenantId, invoiceId: claimed._id },
      { $set: { invoiceId: null } },
    ).setOptions({ skipTenantFilter: true })
  }

  const updated = await populateInvoiceById(claimed._id, cleanTenantId)

  await recordInvoiceLeadActivity({
    tenantId: cleanTenantId,
    workspaceId: claimed.workspaceId,
    leadId: claimed.leadId,
    type: "invoice.voided",
    user,
    invoice: updated || { ...claimed, status: "void" },
    extraPayload: { voidReason: cleanReason },
    req,
  })

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_INV_VOID,
      entity: "Invoice",
      entityId: claimed._id,
      summary: `Voided invoice ${claimed.invoiceNumber}`,
      details: {
        invoiceNumber: claimed.invoiceNumber,
        stockRestored: claimed.stockDeducted === true,
        voidReason: cleanReason,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal invoice void audit log error:", auditErr.message)
  }

  return formatInvoice(updated)
}

// ============================================================================
// Pure-Node Zero-Dependency Lightweight A4 GST Tax Invoice PDF Builder
// Safe for Render 512MB RAM (no Chromium/Puppeteer processes spawned).
// ============================================================================

function toAsciiPdfText(value) {
  if (value === null || value === undefined) return ""
  return String(value)
    .replace(/\u20B9/g, "Rs. ")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function escapePdfLiteral(str) {
  return toAsciiPdfText(str)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
}

function wrapPdfLines(text, maxChars = 48) {
  const clean = toAsciiPdfText(text)
  if (!clean) return []
  const words = clean.split(" ")
  const lines = []
  let current = ""
  for (const word of words) {
    if (!current) {
      current = word.slice(0, maxChars)
    } else if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`
    } else {
      lines.push(current)
      current = word.slice(0, maxChars)
    }
  }
  if (current) lines.push(current)
  return lines
}

function formatMoneyForPdf(amount) {
  const num = Number(amount || 0)
  return `Rs. ${num.toFixed(2)}`
}

function formatDateForPdf(dateVal) {
  if (!dateVal) return "-"
  const d = new Date(dateVal)
  if (Number.isNaN(d.getTime())) return "-"
  return d.toISOString().slice(0, 10)
}

function buildGstInvoicePdfBuffer(invoice) {
  const PAGE_W = 595
  const PAGE_H = 842
  const MARGIN_X = 40
  const CONTENT_W = PAGE_W - MARGIN_X * 2

  const pages = []
  let cmds = []
  let cursorY = 800

  function addText(x, y, text, { bold = false, size = 9 } = {}) {
    const fontKey = bold ? "F2" : "F1"
    cmds.push(`BT /${fontKey} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${escapePdfLiteral(text)}) Tj ET`)
  }

  function addLine(x1, y1, x2, y2, width = 0.6) {
    cmds.push(`${width} w ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`)
  }

  function addRectFill(x, y, w, h, gray = 0.94) {
    cmds.push(`q ${gray} g ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f Q 0 g`)
  }

  function pushPage() {
    pages.push(cmds.join("\n"))
    cmds = []
    cursorY = 800
  }

  function drawTableHeader() {
    addRectFill(MARGIN_X, cursorY - 14, CONTENT_W, 18, 0.92)
    addLine(MARGIN_X, cursorY + 4, MARGIN_X + CONTENT_W, cursorY + 4, 0.8)
    addLine(MARGIN_X, cursorY - 14, MARGIN_X + CONTENT_W, cursorY - 14, 0.8)

    addText(44, cursorY - 8, "#", { bold: true, size: 8 })
    addText(62, cursorY - 8, "Description / HSN", { bold: true, size: 8 })
    addText(245, cursorY - 8, "Qty", { bold: true, size: 8 })
    addText(280, cursorY - 8, "Rate", { bold: true, size: 8 })
    addText(340, cursorY - 8, "Taxable", { bold: true, size: 8 })
    addText(405, cursorY - 8, invoice.taxMode === "igst" ? "IGST" : "CGST + SGST", { bold: true, size: 8 })
    addText(500, cursorY - 8, "Total", { bold: true, size: 8 })
    cursorY -= 24
  }

  // Header Banner
  const seller = invoice.sellerSnapshot || {}
  const customer = invoice.customerSnapshot || {}
  const title = invoice.status === "void" ? "TAX INVOICE (VOID)" : "TAX INVOICE"

  addText(MARGIN_X, cursorY, seller.businessName || "Leads365 CRM", { bold: true, size: 15 })
  addText(400, cursorY, title, { bold: true, size: 14 })
  cursorY -= 16

  if (seller.gstin) {
    addText(MARGIN_X, cursorY, `GSTIN: ${seller.gstin}${seller.pan ? `  |  PAN: ${seller.pan}` : ""}`, { size: 8.5 })
  }
  addText(400, cursorY, `Invoice #: ${invoice.invoiceNumber || ""}`, { bold: true, size: 9.5 })
  cursorY -= 12

  const sellerAddrLines = wrapPdfLines(seller.address || seller.state || "", 52)
  for (const line of sellerAddrLines.slice(0, 2)) {
    addText(MARGIN_X, cursorY, line, { size: 8.5 })
    cursorY -= 11
  }
  if (seller.phone || seller.email) {
    addText(
      MARGIN_X,
      cursorY,
      [seller.phone ? `Ph: ${seller.phone}` : "", seller.email ? `Email: ${seller.email}` : ""]
        .filter(Boolean)
        .join("  |  "),
      { size: 8.5 },
    )
    cursorY -= 11
  }

  // Right-side dates / place of supply
  let metaY = 772
  addText(400, metaY, `Date: ${formatDateForPdf(invoice.invoiceDate)}`, { size: 8.5 })
  metaY -= 11
  addText(400, metaY, `Due Date: ${formatDateForPdf(invoice.dueDate)}`, { size: 8.5 })
  metaY -= 11
  addText(400, metaY, `Status: ${String(invoice.status || "issued").toUpperCase()}`, { size: 8.5 })
  metaY -= 11
  addText(
    400,
    metaY,
    `Tax Mode: ${invoice.taxMode === "igst" ? "IGST" : invoice.taxMode === "none" ? "NONE" : "CGST + SGST"}`,
    { size: 8.5 },
  )

  cursorY = Math.min(cursorY, metaY) - 10
  addLine(MARGIN_X, cursorY, MARGIN_X + CONTENT_W, cursorY, 0.8)
  cursorY -= 16

  // Bill To & Supply Info
  addText(MARGIN_X, cursorY, "BILL TO:", { bold: true, size: 9 })
  addText(320, cursorY, "SUPPLY & ORDER DETAILS:", { bold: true, size: 9 })
  cursorY -= 13

  let leftY = cursorY
  addText(MARGIN_X, leftY, customer.name || customer.company || "Customer", { bold: true, size: 9.5 })
  leftY -= 12
  if (customer.company && customer.name && customer.company !== customer.name) {
    addText(MARGIN_X, leftY, customer.company, { size: 8.5 })
    leftY -= 11
  }
  if (customer.gstin) {
    addText(MARGIN_X, leftY, `Customer GSTIN: ${customer.gstin}`, { size: 8.5 })
    leftY -= 11
  }
  if (customer.phone || customer.email) {
    addText(MARGIN_X, leftY, [customer.phone, customer.email].filter(Boolean).join(" | "), { size: 8.5 })
    leftY -= 11
  }
  for (const addrLine of wrapPdfLines(invoice.billingAddress || "", 44).slice(0, 2)) {
    addText(MARGIN_X, leftY, addrLine, { size: 8 })
    leftY -= 10
  }

  let rightY = cursorY
  if (invoice.placeOfSupply || customer.state) {
    addText(320, rightY, `Place of Supply: ${invoice.placeOfSupply || customer.state}`, { size: 8.5 })
    rightY -= 11
  }
  if (invoice.salesOrderId?.soNumber) {
    addText(320, rightY, `Sales Order: ${invoice.salesOrderId.soNumber}`, { size: 8.5 })
    rightY -= 11
  }
  for (const shipLine of wrapPdfLines(invoice.shippingAddress || "", 40).slice(0, 2)) {
    addText(320, rightY, `Ship To: ${shipLine}`, { size: 8 })
    rightY -= 10
  }

  cursorY = Math.min(leftY, rightY) - 12
  drawTableHeader()

  const items = Array.isArray(invoice.items) ? invoice.items : []
  items.forEach((item, idx) => {
    const descLines = wrapPdfLines(
      `${item.productName || "Item"}${item.hsnCode ? ` (HSN: ${item.hsnCode})` : ""}`,
      34,
    )
    const rowHeight = Math.max(18, descLines.length * 10 + 6)

    if (cursorY - rowHeight < 120) {
      pushPage()
      addText(MARGIN_X, cursorY, `${invoice.invoiceNumber || "Invoice"} (Continued)`, { bold: true, size: 10 })
      cursorY -= 18
      drawTableHeader()
    }

    addText(44, cursorY, String(idx + 1), { size: 8.5 })
    descLines.forEach((line, lIdx) => {
      addText(62, cursorY - lIdx * 10, line, { size: 8.5 })
    })
    addText(245, cursorY, `${item.qty} ${item.unit || ""}`.trim(), { size: 8.5 })
    addText(280, cursorY, formatMoneyForPdf(item.unitPrice), { size: 8.5 })
    addText(340, cursorY, formatMoneyForPdf(item.taxableAmount), { size: 8.5 })

    if (invoice.taxMode === "igst") {
      addText(405, cursorY, `${formatMoneyForPdf(item.igstAmount)} (${item.igstRate || 0}%)`, { size: 8 })
    } else if (invoice.taxMode === "cgst_sgst") {
      addText(405, cursorY, `C:${Number(item.cgstAmount || 0).toFixed(2)} S:${Number(item.sgstAmount || 0).toFixed(2)}`, { size: 8 })
    } else {
      addText(405, cursorY, "Rs. 0.00", { size: 8 })
    }
    addText(500, cursorY, formatMoneyForPdf(item.lineTotal), { bold: true, size: 8.5 })

    cursorY -= rowHeight - 4
    addLine(MARGIN_X, cursorY, MARGIN_X + CONTENT_W, cursorY, 0.3)
    cursorY -= 12
  })

  if (cursorY < 165) {
    pushPage()
  }

  // Summary Block
  cursorY -= 6
  const summaryRows = [
    ["Subtotal:", formatMoneyForPdf(invoice.subtotal)],
    ...(Number(invoice.discountTotal || 0) > 0
      ? [["Discount:", `- ${formatMoneyForPdf(invoice.discountTotal)}`]]
      : []),
    ...(invoice.taxMode === "cgst_sgst"
      ? [
          ["CGST Total:", formatMoneyForPdf(invoice.cgstTotal)],
          ["SGST Total:", formatMoneyForPdf(invoice.sgstTotal)],
        ]
      : invoice.taxMode === "igst"
        ? [["IGST Total:", formatMoneyForPdf(invoice.igstTotal)]]
        : [["Tax Total:", formatMoneyForPdf(invoice.taxTotal)]]),
    ...(Number(invoice.shippingCharges || 0) > 0
      ? [["Shipping Charges:", formatMoneyForPdf(invoice.shippingCharges)]]
      : []),
    ...(Number(invoice.roundOff || 0) !== 0
      ? [["Round Off:", formatMoneyForPdf(invoice.roundOff)]]
      : []),
  ]

  const bankStartY = cursorY
  if (seller.bankDetails) {
    addText(MARGIN_X, cursorY, "BANK & PAYMENT DETAILS:", { bold: true, size: 8.5 })
    let by = cursorY - 12
    for (const bLine of wrapPdfLines(seller.bankDetails, 45).slice(0, 4)) {
      addText(MARGIN_X, by, bLine, { size: 8 })
      by -= 10
    }
  }

  for (const [label, val] of summaryRows) {
    addText(355, cursorY, label, { size: 8.5 })
    addText(475, cursorY, val, { size: 8.5 })
    cursorY -= 13
  }

  addRectFill(350, cursorY - 4, CONTENT_W - 310, 16, 0.92)
  addText(355, cursorY, "GRAND TOTAL:", { bold: true, size: 9.5 })
  addText(475, cursorY, formatMoneyForPdf(invoice.grandTotal), { bold: true, size: 9.5 })
  cursorY -= 16

  addText(355, cursorY, "Amount Paid:", { size: 8.5 })
  addText(475, cursorY, formatMoneyForPdf(invoice.amountPaid), { size: 8.5 })
  cursorY -= 13

  addText(355, cursorY, "Balance Due:", { bold: true, size: 9.5 })
  addText(475, cursorY, formatMoneyForPdf(invoice.balanceDue), { bold: true, size: 9.5 })

  const footerY = Math.min(cursorY, bankStartY - 45) - 18
  if (footerY > 55 && (invoice.notes || invoice.termsAndConditions)) {
    addLine(MARGIN_X, footerY + 8, MARGIN_X + CONTENT_W, footerY + 8, 0.4)
    let ny = footerY - 4
    if (invoice.notes) {
      addText(MARGIN_X, ny, `Notes: ${toAsciiPdfText(invoice.notes).slice(0, 95)}`, { size: 8 })
      ny -= 11
    }
    if (invoice.termsAndConditions) {
      addText(MARGIN_X, ny, `Terms: ${toAsciiPdfText(invoice.termsAndConditions).slice(0, 95)}`, { size: 8 })
    }
  }

  addText(MARGIN_X, 28, "Computer generated GST Tax Invoice - Leads365 CRM", { size: 7.5 })
  pushPage()

  // Assemble PDF 1.4 objects cleanly
  const objects = []
  const pageCount = pages.length
  const pageObjIds = []
  for (let i = 0; i < pageCount; i++) {
    pageObjIds.push(5 + i * 2)
  }

  // 1: Catalog
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`)
  // 2: Pages
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>\nendobj\n`,
  )
  // 3: Helvetica
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`,
  )
  // 4: Helvetica-Bold
  objects.push(
    `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`,
  )

  for (let i = 0; i < pageCount; i++) {
    const pageObjId = 5 + i * 2
    const contentObjId = pageObjId + 1
    const streamData = pages[i]
    const streamBytes = Buffer.byteLength(streamData, "latin1")
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    )
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamBytes} >>\nstream\n${streamData}\nendstream\nendobj\n`,
    )
  }

  const header = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n"
  const chunks = [Buffer.from(header, "latin1")]
  let offset = Buffer.byteLength(header, "latin1")
  const offsets = [0]

  for (const objStr of objects) {
    offsets.push(offset)
    const buf = Buffer.from(objStr, "latin1")
    chunks.push(buf)
    offset += buf.length
  }

  const xrefStart = offset
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`
  }
  const trailer = `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  chunks.push(Buffer.from(xref + trailer, "latin1"))

  return Buffer.concat(chunks)
}

async function generateInvoicePdfBuffer({ tenantId, workspaceId = null, invoiceId }) {
  const invoice = await getInvoiceById({ tenantId, workspaceId, invoiceId })
  const buffer = buildGstInvoicePdfBuffer(invoice)
  return {
    invoice,
    buffer,
    filename: `${invoice.invoiceNumber || "Invoice"}.pdf`,
  }
}

async function sendInvoiceToCustomer({
  tenantId,
  workspaceId = null,
  user = null,
  invoiceId,
  channel = "email",
  payload = {},
  req = null,
}) {
  const cleanTenantId = String(tenantId || "").trim()
  const cleanChannel = typeof channel === "string" ? channel.trim().toLowerCase() : "email"
  if (!["email", "whatsapp"].includes(cleanChannel)) {
    throw createInventoryError("Invalid send channel. Must be 'email' or 'whatsapp'", 400)
  }

  const { invoice, buffer, filename } = await generateInvoicePdfBuffer({
    tenantId: cleanTenantId,
    workspaceId,
    invoiceId,
  })

  if (invoice.status === "void") {
    throw createInventoryError("Cannot dispatch a voided invoice", 400, "INVOICE_VOIDED")
  }

  const sellerName = invoice.sellerSnapshot?.businessName || cleanTenantId
  const customerName = invoice.customerSnapshot?.name || invoice.customerSnapshot?.company || "Customer"

  let dispatchResult
  if (cleanChannel === "email") {
    const recipientEmail = String(
      payload.to || payload.email || invoice.customerSnapshot?.email || invoice.leadId?.email || "",
    )
      .trim()
      .toLowerCase()

    if (!recipientEmail || !EMAIL_REGEX.test(recipientEmail)) {
      throw createInventoryError("A valid customer email address is required to send invoice", 400)
    }

    const activeConfig = await TenantEmailConfig.findOne({
      tenantId: cleanTenantId,
      isActive: true,
      smtpHost: { $exists: true, $nin: ["", null] },
      senderEmail: { $exists: true, $nin: ["", null] },
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id")
      .lean()

    if (!activeConfig) {
      dispatchResult = {
        sent: false,
        channel: "email",
        status: "skipped_unconfigured",
        recipient: recipientEmail,
      }
    } else {
      const subject =
        typeof payload.subject === "string" && payload.subject.trim()
          ? payload.subject.trim()
          : `${sellerName} - Tax Invoice ${invoice.invoiceNumber}`
      const body =
        typeof payload.body === "string" && payload.body.trim()
          ? payload.body.trim()
          : `Dear ${customerName},\n\nPlease find attached GST Tax Invoice ${invoice.invoiceNumber}.\n\nGrand Total: Rs. ${Number(invoice.grandTotal || 0).toFixed(2)}\nBalance Due: Rs. ${Number(invoice.balanceDue || 0).toFixed(2)}\nDue Date: ${formatDateForPdf(invoice.dueDate)}\n\nRegards,\n${sellerName}`

      try {
        const res = await emailProvider.sendEmail({
          tenantId: cleanTenantId,
          to: recipientEmail,
          subject,
          body,
          attachments: [
            {
              filename,
              content: buffer,
              contentType: "application/pdf",
            },
          ],
          requireLiveSmtp: false,
        })
        dispatchResult = {
          sent: Boolean(res?.success),
          channel: "email",
          status: res?.success ? "sent" : "failed",
          provider: res?.provider || "smtp",
          messageId: res?.messageId || null,
          recipient: recipientEmail,
        }
      } catch (emailErr) {
        console.warn("Non-fatal invoice email dispatch failed:", emailErr.message)
        dispatchResult = {
          sent: false,
          channel: "email",
          status: "failed",
          recipient: recipientEmail,
          error: emailErr.message,
        }
      }
    }
  } else {
    const rawPhone = String(
      payload.phone || invoice.customerSnapshot?.phone || invoice.leadId?.phone || "",
    ).trim()
    const normalizedPhone = normalizePhoneE164(rawPhone, "+91") || rawPhone
    const recipientDigits = normalizedPhone.replace(/\D/g, "")

    if (recipientDigits.length < 8) {
      throw createInventoryError("A valid customer phone number is required for WhatsApp dispatch", 400)
    }

    const waText =
      typeof payload.message === "string" && payload.message.trim()
        ? payload.message.trim()
        : `Hello ${customerName}, your Tax Invoice *${invoice.invoiceNumber}* from *${sellerName}* is ready.\nTotal: Rs. ${Number(invoice.grandTotal || 0).toFixed(2)}\nAmount Paid: Rs. ${Number(invoice.amountPaid || 0).toFixed(2)}\nBalance Due: Rs. ${Number(invoice.balanceDue || 0).toFixed(2)}${invoice.dueDate ? `\nDue Date: ${formatDateForPdf(invoice.dueDate)}` : ""}`

    const waIntegration = await Integration.findOne({
      tenantId: cleanTenantId,
      type: "whatsapp",
      status: "active",
    })
      .setOptions({ skipTenantFilter: true })
      .select("_id phoneNumberId")
      .lean()

    const leadObjectId = invoice.leadId?._id || invoice.leadId || null
    if (waIntegration && leadObjectId) {
      try {
        await whatsappService.sendOutboundMessage({
          tenantId: cleanTenantId,
          leadId: leadObjectId,
          text: waText,
          userId: extractActorObjectId(user),
          userName: user?.name || "Billing Team",
          userEmail: user?.email || "",
        })
        dispatchResult = {
          sent: true,
          channel: "whatsapp",
          status: "sent",
          provider: "whatsapp_cloud",
          recipient: normalizedPhone,
        }
      } catch (cloudErr) {
        console.warn("Non-fatal WhatsApp Cloud invoice dispatch failed:", cloudErr.message)
        dispatchResult = {
          sent: false,
          channel: "whatsapp",
          status: "failed",
          provider: "whatsapp_cloud",
          recipient: normalizedPhone,
          error: cloudErr.message,
        }
      }
    } else {
      const qrSessionEntry = whatsappQrService.activeSessions?.get(cleanTenantId)
      if (qrSessionEntry?.sock && typeof qrSessionEntry.sock.sendMessage === "function") {
        try {
          await qrSessionEntry.sock.sendMessage(`${recipientDigits}@s.whatsapp.net`, {
            text: waText,
          })
          dispatchResult = {
            sent: true,
            channel: "whatsapp",
            status: "sent",
            provider: "whatsapp_qr",
            recipient: normalizedPhone,
          }
        } catch (qrErr) {
          console.warn("Non-fatal WhatsApp QR invoice dispatch failed:", qrErr.message)
          dispatchResult = {
            sent: false,
            channel: "whatsapp",
            status: "failed",
            provider: "whatsapp_qr",
            recipient: normalizedPhone,
            error: qrErr.message,
          }
        }
      } else {
        dispatchResult = {
          sent: false,
          channel: "whatsapp",
          status: "skipped_unconfigured",
          recipient: normalizedPhone,
        }
      }
    }
  }

  if (dispatchResult.sent) {
    await recordInvoiceLeadActivity({
      tenantId: cleanTenantId,
      workspaceId: invoice.workspaceId,
      leadId: invoice.leadId?._id || invoice.leadId || null,
      type: "invoice.sent",
      user,
      invoice: {
        _id: invoice._id,
        invoiceNumber: invoice.invoiceNumber,
        salesOrderId: invoice.salesOrderId?._id || invoice.salesOrderId || null,
        status: invoice.status,
        taxMode: invoice.taxMode,
        grandTotal: invoice.grandTotal,
        amountPaid: invoice.amountPaid,
        balanceDue: invoice.balanceDue,
      },
      extraPayload: {
        channel: dispatchResult.channel,
        provider: dispatchResult.provider || null,
        recipient: dispatchResult.recipient || "",
      },
      req,
    })
  }

  try {
    await audit.log({
      tenantId: cleanTenantId,
      actor: user,
      action: audit.AUDIT_ACTIONS.INVENTORY_INV_SENT,
      entity: "Invoice",
      entityId: invoice._id,
      summary: `Invoice ${invoice.invoiceNumber} ${dispatchResult.channel} dispatch: ${dispatchResult.status}`,
      details: {
        invoiceNumber: invoice.invoiceNumber,
        ...dispatchResult,
      },
      req,
    })
  } catch (auditErr) {
    console.warn("Non-fatal invoice send audit log error:", auditErr.message)
  }

  return dispatchResult
}

module.exports = {
  listInvoices,
  getInvoiceById,
  createInvoiceFromSalesOrder,
  createStandaloneInvoice,
  recordInvoicePayment,
  voidInvoice,
  generateInvoicePdfBuffer,
  sendInvoiceToCustomer,
  resolveTaxMode,
}
