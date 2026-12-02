/**
 * Verification Suite: Tenant Favicon Synchronization & White-Label Routing
 *
 * Tests:
 * 1. sanitizeFaviconUrl validation & security filtering
 * 2. isSvgFaviconUrl detection
 * 3. applyFaviconToDocument DOM replacement (eliminates competing /favicon.svg & /favicon.ico)
 * 4. Idempotency & fallback reset to default Leads365 icons
 * 5. White-label domain routing check for /favicon.ico rewrite
 * 6. Regression guard on app/layout.jsx metadata (no static conflicting icons)
 */

const assert = require("assert")
const fs = require("fs")
const path = require("path")

function createMockElement(tagName) {
  const attrs = new Map()
  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    setAttribute(name, val) {
      attrs.set(String(name).toLowerCase(), String(val))
    },
    getAttribute(name) {
      const k = String(name).toLowerCase()
      return attrs.has(k) ? attrs.get(k) : null
    },
  }
  Object.defineProperty(el, "rel", {
    get() {
      return el.getAttribute("rel") || ""
    },
    set(val) {
      el.setAttribute("rel", val)
    },
  })
  Object.defineProperty(el, "href", {
    get() {
      return el.getAttribute("href") || ""
    },
    set(val) {
      el.setAttribute("href", val)
    },
  })
  Object.defineProperty(el, "type", {
    get() {
      return el.getAttribute("type") || ""
    },
    set(val) {
      el.setAttribute("type", val)
    },
  })
  return el
}

function createMockDocument(initialLinks = []) {
  const children = []
  const head = {
    children,
    appendChild(child) {
      child.parentNode = head
      children.push(child)
      return child
    },
    removeChild(child) {
      const idx = children.indexOf(child)
      if (idx === -1) {
        throw new Error("Node to be removed is not a child of head")
      }
      children.splice(idx, 1)
      child.parentNode = null
      return child
    },
    querySelectorAll(selector) {
      if (selector.toLowerCase().trim() === "link") {
        return children.filter((c) => c.tagName === "LINK")
      }
      throw new Error(`Unexpected selector in mock: ${selector}`)
    },
  }

  for (const spec of initialLinks) {
    const link = createMockElement("link")
    link.rel = spec.rel
    link.href = spec.href
    if (spec.type) link.type = spec.type
    if (spec.managed) link.setAttribute("data-tenant-favicon", "true")
    head.appendChild(link)
  }

  return {
    head,
    createElement(tag) {
      return createMockElement(tag)
    },
  }
}

async function runTests() {
  const {
    DEFAULT_FAVICON_SVG,
    DEFAULT_FAVICON_ICO,
    sanitizeFaviconUrl,
    isSvgFaviconUrl,
    applyFaviconToDocument,
  } = await import("../lib/favicon.js")
  const { isWhiteLabelDomain, normalizeHostname } = await import("../lib/domain.js")

  let passed = 0
  let failed = 0

  function test(name, fn) {
    try {
      fn()
      console.log(`  PASS: ${name}`)
      passed += 1
    } catch (err) {
      console.error(`  FAIL: ${name} -> ${err.message}`)
      failed += 1
    }
  }

  console.log("=== TENANT FAVICON VERIFICATION SUITE ===\n")

  test("sanitizeFaviconUrl accepts https/http/relative/data:image URLs", () => {
    assert.strictEqual(
      sanitizeFaviconUrl("  https://cdn.example.com/logo.png  "),
      "https://cdn.example.com/logo.png"
    )
    assert.strictEqual(
      sanitizeFaviconUrl("http://localhost:5000/uploads/logo.png"),
      "http://localhost:5000/uploads/logo.png"
    )
    assert.strictEqual(sanitizeFaviconUrl("/custom/logo.svg"), "/custom/logo.svg")
    assert.strictEqual(
      sanitizeFaviconUrl("//cdn.example.com/logo.png"),
      "https://cdn.example.com/logo.png"
    )
    assert.strictEqual(
      sanitizeFaviconUrl("data:image/png;base64,iVBORw0KGgo="),
      "data:image/png;base64,iVBORw0KGgo="
    )
  })

  test("sanitizeFaviconUrl rejects dangerous or non-image URLs", () => {
    assert.strictEqual(sanitizeFaviconUrl("javascript:alert(1)"), "")
    assert.strictEqual(sanitizeFaviconUrl("vbscript:msgbox(1)"), "")
    assert.strictEqual(sanitizeFaviconUrl("data:text/html,<script>alert(1)</script>"), "")
    assert.strictEqual(sanitizeFaviconUrl(""), "")
    assert.strictEqual(sanitizeFaviconUrl(null), "")
  })

  test("isSvgFaviconUrl identifies SVG URLs accurately", () => {
    assert.strictEqual(isSvgFaviconUrl("https://cdn.example.com/logo.svg?v=2"), true)
    assert.strictEqual(isSvgFaviconUrl("data:image/svg+xml;utf8,<svg></svg>"), true)
    assert.strictEqual(isSvgFaviconUrl("https://cdn.example.com/logo.png"), false)
  })

  test("applyFaviconToDocument removes competing /favicon.svg and applies tenant logo", () => {
    const mockDoc = createMockDocument([
      { rel: "shortcut icon", href: "/favicon.ico" },
      { rel: "icon", href: "/favicon.svg" },
    ])

    const tenantLogo = "https://ik.imagekit.io/medical365/logo.png"
    const result = applyFaviconToDocument(tenantLogo, mockDoc)

    assert.strictEqual(result, tenantLogo)
    const links = mockDoc.head.children
    assert.strictEqual(links.length, 3, "Should emit icon, shortcut icon, and apple-touch-icon")
    assert.strictEqual(
      links.some((l) => l.href.includes("/favicon.svg") || l.href.includes("/favicon.ico")),
      false,
      "Must remove competing Leads365 default favicon links"
    )
    assert.strictEqual(links[0].rel, "icon")
    assert.strictEqual(links[0].href, tenantLogo)
    assert.strictEqual(links[0].getAttribute("data-tenant-favicon"), "true")
    assert.strictEqual(links[1].rel, "shortcut icon")
    assert.strictEqual(links[1].href, tenantLogo)
    assert.strictEqual(links[2].rel, "apple-touch-icon")
    assert.strictEqual(links[2].href, tenantLogo)
  })

  test("applyFaviconToDocument sets image/svg+xml type for SVG tenant logos", () => {
    const mockDoc = createMockDocument([])
    const svgLogo = "https://cdn.example.com/medical365.svg"
    applyFaviconToDocument(svgLogo, mockDoc)

    assert.strictEqual(mockDoc.head.children[0].type, "image/svg+xml")
    assert.strictEqual(mockDoc.head.children[0].href, svgLogo)
  })

  test("applyFaviconToDocument is idempotent when logo matches", () => {
    const mockDoc = createMockDocument([])
    const tenantLogo = "https://cdn.example.com/logo.png"
    applyFaviconToDocument(tenantLogo, mockDoc)
    const firstNodeRef = mockDoc.head.children[0]

    applyFaviconToDocument(tenantLogo, mockDoc)
    assert.strictEqual(mockDoc.head.children[0], firstNodeRef, "Should reuse existing node when unchanged")
  })

  test("applyFaviconToDocument switches tenants and restores default Leads365 icons on clear", () => {
    const mockDoc = createMockDocument([])
    applyFaviconToDocument("https://cdn.example.com/tenant-a.png", mockDoc)
    assert.strictEqual(mockDoc.head.children[0].href, "https://cdn.example.com/tenant-a.png")

    applyFaviconToDocument("https://cdn.example.com/tenant-b.png", mockDoc)
    assert.strictEqual(mockDoc.head.children[0].href, "https://cdn.example.com/tenant-b.png")

    const fallbackResult = applyFaviconToDocument("", mockDoc)
    assert.strictEqual(fallbackResult, DEFAULT_FAVICON_SVG)
    assert.strictEqual(mockDoc.head.children.length, 2)
    assert.strictEqual(mockDoc.head.children[0].href, DEFAULT_FAVICON_SVG)
    assert.strictEqual(mockDoc.head.children[1].href, DEFAULT_FAVICON_ICO)
  })

  test("White-label domain classification supports tenant favicon rewrite", () => {
    assert.strictEqual(isWhiteLabelDomain(normalizeHostname("crm.medical365.in:443")), true)
    assert.strictEqual(isWhiteLabelDomain("admin.leads365.in"), false)
    assert.strictEqual(isWhiteLabelDomain("localhost"), false)
  })

  test("Root layout metadata does not emit conflicting static icons", () => {
    const layoutSource = fs.readFileSync(
      path.join(__dirname, "..", "app", "layout.jsx"),
      "utf8"
    )
    assert.strictEqual(
      /icons\s*:\s*\{[\s\S]*favicon\.svg/.test(layoutSource),
      false,
      "app/layout.jsx must not hardcode static icons in metadata"
    )
  })

  console.log(`\nSummary: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    process.exit(1)
  }
}

runTests().catch((err) => {
  console.error("Test runner crashed:", err)
  process.exit(1)
})
