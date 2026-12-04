/**
 * Verification Suite: Tenant Favicon Synchronization, White-Label Routing & Super Admin Isolation
 *
 * Tests:
 * 1. sanitizeFaviconUrl validation & security filtering
 * 2. isSvgFaviconUrl, isDefaultFaviconUrl & isSuperAdminPathname helpers
 * 3. resolveTenantFaviconUrl (Super Admin isolation + no-logo fallback + custom logo preservation)
 * 4. applyFaviconToDocument DOM replacement (switches to custom logo and resets immediately to /default-favicon.png?v=2)
 * 5. buildMetadataIcons SSR fallback & white-label metadata checks
 * 6. Asset presence & layout/branding-context integration checks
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
    DEFAULT_FAVICON_PATH,
    DEFAULT_FAVICON_URL,
    DEFAULT_APPLE_ICON_URL,
    DEFAULT_PLATFORM_LOGO_URL,
    isSuperAdminPathname,
    isDefaultFaviconUrl,
    sanitizeFaviconUrl,
    isSvgFaviconUrl,
    resolveTenantFaviconUrl,
    applyFaviconToDocument,
  } = await import("../lib/favicon.js")
  const { buildMetadataIcons } = await import("../lib/server-branding.js")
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

  test("isSuperAdminPathname and isDefaultFaviconUrl match expected paths", () => {
    assert.strictEqual(isSuperAdminPathname("/super-admin"), true)
    assert.strictEqual(isSuperAdminPathname("/super-admin/login"), true)
    assert.strictEqual(isSuperAdminPathname("/super-admin/roles-permissions"), true)
    assert.strictEqual(isSuperAdminPathname("/portal"), false)
    assert.strictEqual(isSuperAdminPathname("/leads"), false)

    assert.strictEqual(isDefaultFaviconUrl("/default-favicon.png"), true)
    assert.strictEqual(isDefaultFaviconUrl("/default-favicon.png?v=2"), true)
    assert.strictEqual(isDefaultFaviconUrl("https://cdn.example.com/logo.png"), false)
  })

  test("resolveTenantFaviconUrl isolates Super Admin and falls back for no-logo tenants", () => {
    const customBrand = { accountId: "ACC-1", logoUrl: "https://cdn.example.com/tenant.png" }
    assert.strictEqual(
      resolveTenantFaviconUrl(customBrand, "/portal"),
      "https://cdn.example.com/tenant.png"
    )
    assert.strictEqual(resolveTenantFaviconUrl(customBrand, "/super-admin"), "")
    assert.strictEqual(resolveTenantFaviconUrl(customBrand, "/super-admin/login"), "")
    assert.strictEqual(resolveTenantFaviconUrl(customBrand, "/super-admin/roles-permissions"), "")
    assert.strictEqual(resolveTenantFaviconUrl({ accountId: "ACC-2", logoUrl: "" }, "/portal"), "")
    assert.strictEqual(resolveTenantFaviconUrl({ accountId: "ACC-2", logoUrl: null }, "/portal"), "")
    assert.strictEqual(resolveTenantFaviconUrl(null, "/portal"), "")
  })

  test("applyFaviconToDocument syncs competing icons in-place without detaching React-managed nodes", () => {
    const mockDoc = createMockDocument([
      { rel: "shortcut icon", href: "/favicon.ico" },
      { rel: "icon", href: "/icon.png" },
    ])
    const reactManagedShortcut = mockDoc.head.children[0]
    const reactManagedIcon = mockDoc.head.children[1]

    const tenantLogo = "https://ik.imagekit.io/medical365/logo.png"
    const result = applyFaviconToDocument(tenantLogo, mockDoc)

    assert.strictEqual(result, tenantLogo)
    const links = mockDoc.head.children
    assert.strictEqual(
      links.some((l) => l.href.includes("/icon.png") || l.href.includes("/favicon.ico")),
      false,
      "Must update competing default favicon links away from /icon.png and /favicon.ico"
    )
    assert.strictEqual(reactManagedShortcut.parentNode, mockDoc.head, "Must preserve React-managed shortcut link in <head>")
    assert.strictEqual(reactManagedIcon.parentNode, mockDoc.head, "Must preserve React-managed icon link in <head>")
    const managedLinks = links.filter((l) => l.getAttribute("data-tenant-favicon") === "true")
    assert.strictEqual(managedLinks.length, 3, "Should emit managed icon, shortcut icon, and apple-touch-icon")
    assert.strictEqual(managedLinks.find((l) => l.rel === "icon")?.href, tenantLogo)
    assert.strictEqual(managedLinks.find((l) => l.rel === "shortcut icon")?.href, tenantLogo)
    assert.strictEqual(managedLinks.find((l) => l.rel === "apple-touch-icon")?.href, tenantLogo)
    // Simulate React 19 HostHoistable unmount removing its own links during navigation
    mockDoc.head.removeChild(reactManagedShortcut)
    mockDoc.head.removeChild(reactManagedIcon)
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

  test("applyFaviconToDocument switches tenants and restores /default-favicon.png on clear or Super Admin", () => {
    const mockDoc = createMockDocument([])
    applyFaviconToDocument("https://cdn.example.com/tenant-a.png", mockDoc)
    assert.strictEqual(mockDoc.head.children[0].href, "https://cdn.example.com/tenant-a.png")

    applyFaviconToDocument("https://cdn.example.com/tenant-b.png", mockDoc)
    assert.strictEqual(mockDoc.head.children[0].href, "https://cdn.example.com/tenant-b.png")

    const fallbackResult = applyFaviconToDocument(
      resolveTenantFaviconUrl({ accountId: "ACC-A", logoUrl: "https://cdn.example.com/tenant-a.png" }, "/super-admin"),
      mockDoc
    )
    assert.strictEqual(fallbackResult, DEFAULT_FAVICON_URL)
    assert.strictEqual(mockDoc.head.children.length, 3)
    for (const link of mockDoc.head.children) {
      assert.strictEqual(link.getAttribute("data-tenant-favicon"), "true")
      assert.strictEqual(link.href, DEFAULT_FAVICON_URL)
      assert.strictEqual(link.href.startsWith(DEFAULT_FAVICON_PATH), true)
    }
  })

  test("buildMetadataIcons resolves custom white-label logo or /default-favicon.png fallback", () => {
    const defaultIcons = buildMetadataIcons(null)
    assert.strictEqual(defaultIcons.icon[0].url, DEFAULT_FAVICON_URL)
    assert.strictEqual(defaultIcons.shortcut[0].url, DEFAULT_FAVICON_URL)
    assert.strictEqual(defaultIcons.apple[0].url, DEFAULT_APPLE_ICON_URL)

    const noLogoTenantIcons = buildMetadataIcons({ isWhiteLabel: true, logoUrl: "" })
    assert.strictEqual(noLogoTenantIcons.icon[0].url, DEFAULT_FAVICON_URL)
    assert.strictEqual(noLogoTenantIcons.apple[0].url, DEFAULT_APPLE_ICON_URL)

    const customLogoIcons = buildMetadataIcons({
      isWhiteLabel: true,
      logoUrl: "https://cdn.example.com/custom-logo.png",
    })
    assert.strictEqual(customLogoIcons.icon[0].url, "https://cdn.example.com/custom-logo.png")
    assert.strictEqual(customLogoIcons.shortcut[0].url, "https://cdn.example.com/custom-logo.png")
    assert.strictEqual(customLogoIcons.apple[0].url, "https://cdn.example.com/custom-logo.png")

    const svgIcons = buildMetadataIcons({
      isWhiteLabel: true,
      logoUrl: "https://cdn.example.com/custom-logo.svg",
    })
    assert.strictEqual(svgIcons.icon[0].type, "image/svg+xml")
  })

  test("White-label domain classification supports tenant favicon rewrite", () => {
    assert.strictEqual(isWhiteLabelDomain(normalizeHostname("crm.medical365.in:443")), true)
    assert.strictEqual(isWhiteLabelDomain("admin.leads365.in"), false)
    assert.strictEqual(isWhiteLabelDomain("localhost"), false)
  })

  test("Generated favicon assets exist and stale favicon.svg / app/favicon.ico are absent", () => {
    const frontendRoot = path.join(__dirname, "..")
    for (const relPath of [
      "public/default-favicon.png",
      "public/favicon.ico",
      "app/icon.png",
      "app/apple-icon.png",
    ]) {
      const fullPath = path.join(frontendRoot, relPath)
      assert.strictEqual(fs.existsSync(fullPath), true, `${relPath} must exist`)
      assert.ok(fs.statSync(fullPath).size > 0, `${relPath} must be non-empty`)
    }
    assert.strictEqual(
      fs.existsSync(path.join(frontendRoot, "public/favicon.svg")),
      false,
      "Stale public/favicon.svg must be removed"
    )
    assert.strictEqual(
      fs.existsSync(path.join(frontendRoot, "app/favicon.ico")),
      false,
      "Stale app/favicon.ico must not exist"
    )
  })

  test("Root layout, branding context, and Super Admin layout implement required SSR & isolation hooks", () => {
    const frontendRoot = path.join(__dirname, "..")
    const layoutSource = fs.readFileSync(path.join(frontendRoot, "app", "layout.jsx"), "utf8")
    const brandingSource = fs.readFileSync(path.join(frontendRoot, "lib", "branding-context.jsx"), "utf8")
    const superAdminLayoutSource = fs.readFileSync(
      path.join(frontendRoot, "app", "super-admin", "layout.jsx"),
      "utf8"
    )

    assert.strictEqual(
      /favicon\.svg/.test(layoutSource),
      false,
      "app/layout.jsx must not reference stale favicon.svg"
    )
    assert.ok(
      /generateMetadata/.test(layoutSource) && /buildMetadataIcons/.test(layoutSource),
      "app/layout.jsx must resolve dynamic SSR favicon metadata via buildMetadataIcons"
    )
    assert.ok(
      /isSuperAdminPathname/.test(brandingSource) && /resolveTenantFaviconUrl/.test(brandingSource),
      "branding-context.jsx must enforce Super Admin isolation and tenant fallback resolution"
    )
    assert.ok(
      /applyFaviconToDocument\(""\)/.test(superAdminLayoutSource),
      "super-admin/layout.jsx must enforce default Leads365 favicon"
    )
  })

  test("Default Leads365 platform logo, image config, and safe 404 lookup safeguards are configured", () => {
    const frontendRoot = path.join(__dirname, "..")
    assert.strictEqual(
      DEFAULT_PLATFORM_LOGO_URL,
      "https://www.leads365.in/assets/images/LEADS365_Logo.png"
    )

    const superAdminLoginSource = fs.readFileSync(
      path.join(frontendRoot, "app", "super-admin", "login", "page.jsx"),
      "utf8"
    )
    const superAdminLayoutSource = fs.readFileSync(
      path.join(frontendRoot, "app", "super-admin", "layout.jsx"),
      "utf8"
    )
    const portalLoginSource = fs.readFileSync(
      path.join(frontendRoot, "app", "portal", "login", "portal-login-client.jsx"),
      "utf8"
    )
    const nextConfigSource = fs.readFileSync(
      path.join(frontendRoot, "next.config.mjs"),
      "utf8"
    )
    const apiSource = fs.readFileSync(path.join(frontendRoot, "lib", "api.js"), "utf8")

    assert.ok(
      /DEFAULT_PLATFORM_LOGO_URL/.test(superAdminLoginSource) && /onError/.test(superAdminLoginSource),
      "super-admin/login/page.jsx must render DEFAULT_PLATFORM_LOGO_URL with onError fallback"
    )
    assert.ok(
      /DEFAULT_PLATFORM_LOGO_URL/.test(superAdminLayoutSource) && /onError/.test(superAdminLayoutSource),
      "super-admin/layout.jsx must render DEFAULT_PLATFORM_LOGO_URL with onError fallback"
    )
    assert.ok(
      /tenantInfo\?\.logoUrl/.test(portalLoginSource) &&
        /DEFAULT_PLATFORM_LOGO_URL/.test(portalLoginSource) &&
        /if\s*\(\s*domainIsCandidate\s*\)/.test(portalLoginSource),
      "portal-login-client.jsx must keep custom logoUrl priority, render DEFAULT_PLATFORM_LOGO_URL fallback, and guard getBranding by domainIsCandidate"
    )
    assert.ok(
      /www\.leads365\.in/.test(nextConfigSource),
      "next.config.mjs must allow www.leads365.in in images.remotePatterns"
    )
    assert.ok(
      /suppressExpected404/.test(apiSource) &&
        /execRequest\(\)\.finally\(/.test(apiSource),
      "lib/api.js must handle expected 404s cleanly and avoid dangling .finally() rejections"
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
