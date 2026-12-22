import { isPublicCompliancePath, isWhiteLabelDomain, buildPortalLoginRedirectUrl } from "@/lib/domain"

const DEFAULT_API_BASE_URL =
  process.env.NODE_ENV === "production"
    ? "https://leadmanagementsystem-ji6g.onrender.com/api"
    : "http://localhost:5000/api"

// Robust API base URL normalization: trims whitespace, strips trailing slashes, ensures /api suffix
const normalizeApiBase = (url) => {
  const clean = (url || DEFAULT_API_BASE_URL).trim().replace(/\/+$/, "")
  return clean.endsWith("/api") ? clean : `${clean}/api`
}

export const API_BASE_URL = normalizeApiBase(process.env.NEXT_PUBLIC_API_URL)

class ApiClient {
  constructor() {
    this.inFlightRequests = new Map()
  }

  _buildQueryString(params = {}) {
    const query = new URLSearchParams()
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        query.append(key, String(value))
      }
    })
    const qs = query.toString()
    return qs ? `?${qs}` : ""
  }

  _resolveContextHeaders(options = {}) {
    const precomputedHeaders = {
      ...options.headers,
    }

    if (typeof window !== "undefined") {
      try {
        const currentHost = window.location?.hostname || ""
        const sessionTenant = localStorage.getItem("leadflow_session_tenant") || ""

        // Attach active tenant ID header on administrative / non-white-label platforms ONLY for super_admin sessions
        if (!precomputedHeaders["x-tenant-id"] && !precomputedHeaders["X-Tenant-Id"] && !isWhiteLabelDomain(currentHost)) {
          const activeTenant = localStorage.getItem("leadflow_active_tenant")
          const storedRole = localStorage.getItem("leadflow_user_role") || ""
          if (activeTenant && activeTenant.trim()) {
            if (!storedRole || storedRole === "super_admin") {
              precomputedHeaders["x-tenant-id"] = activeTenant.trim()
            } else {
              // Non-super-admin must never send stale x-tenant-id overrides
              localStorage.removeItem("leadflow_active_tenant")
            }
          }
        }

        // Attach active workspace header ONLY if it belongs to the current active session tenant and is not skipped
        if (!options.skipWorkspaceHeader && !precomputedHeaders["x-workspace-id"] && !precomputedHeaders["X-Workspace-Id"]) {
          const activeWsTenant = localStorage.getItem("leadflow_active_workspace_tenant") || ""
          const effectiveTenant = precomputedHeaders["x-tenant-id"] || sessionTenant
          let activeWs = null
          if (effectiveTenant && localStorage.getItem(`leadflow_active_workspace:${effectiveTenant}`)) {
            activeWs = localStorage.getItem(`leadflow_active_workspace:${effectiveTenant}`)
          } else if (!activeWsTenant || !effectiveTenant || activeWsTenant === effectiveTenant) {
            activeWs = localStorage.getItem("leadflow_active_workspace")
          } else {
            // Clear stale cross-tenant workspace selection immediately
            localStorage.removeItem("leadflow_active_workspace")
            localStorage.removeItem("leadflow_active_workspace_tenant")
          }
          if (activeWs && activeWs.trim()) {
            precomputedHeaders["x-workspace-id"] = activeWs.trim()
          }
        }
      } catch (_) {}
    }

    return precomputedHeaders
  }

  async request(endpoint, options = {}) {
    const cleanEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`
    const finalEndpoint = cleanEndpoint.startsWith("/api/") ? cleanEndpoint.slice(4) : cleanEndpoint
    const url = `${API_BASE_URL}${finalEndpoint}`
    const method = (options.method || "GET").toUpperCase()

    // Deduplicate simultaneous in-flight GET requests (skip when caller passes AbortSignal)
    const isGet = method === "GET"
    const shouldDeduplicateGet = isGet && !options.signal

    // Resolve tenant & workspace context headers BEFORE deduplicating GET requests
    const precomputedHeaders = this._resolveContextHeaders(options)

    const reqKey = shouldDeduplicateGet
      ? `${url}:${precomputedHeaders["x-tenant-id"] || ""}:${precomputedHeaders["x-workspace-id"] || ""}:${typeof window !== "undefined" ? localStorage.getItem("leadflow_session_tenant") || "" : ""}`
      : null

    if (shouldDeduplicateGet && this.inFlightRequests.has(reqKey)) {
      return this.inFlightRequests.get(reqKey)
    }

    const execRequest = async () => {
      // Include credentials so HTTP-only session cookies are sent across origins
      const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData
      const headers = {
        ...(isFormData ? {} : { "Content-Type": "application/json" }),
        ...precomputedHeaders,
      }

      // Attach Authorization Bearer token as a reliable cross-origin fallback
      if (!headers.Authorization && !headers.authorization && typeof window !== "undefined") {
        try {
          const storedToken = localStorage.getItem("leadflow_token")
          if (storedToken) {
            headers["Authorization"] = `Bearer ${storedToken}`
          }
        } catch (_) {}
      }

      // Attach current portal domain header for white-label tenant boundary verification
      if (!headers["x-tenant-domain"] && typeof window !== "undefined" && window.location?.hostname) {
        headers["x-tenant-domain"] = window.location.hostname
      }

      // Attach portal identifier header to prevent Safari Referer truncation from misidentifying Super Admin routes
      if (!headers["x-auth-portal"] && typeof window !== "undefined" && window.location?.pathname?.startsWith("/super-admin")) {
        headers["x-auth-portal"] = "super_admin"
      }

      const {
        skipWorkspaceHeader: _skipWs,
        headers: _optionHeaders,
        suppressExpected404 = false,
        timeoutMs: rawTimeoutMs,
        signal: callerSignal,
        ...fetchOptions
      } = options
      const timeoutMs =
        rawTimeoutMs !== undefined
          ? rawTimeoutMs
          : isFormData
          ? 0
          : 20000

      const timeoutController = new AbortController()
      let didTimeout = false
      const onCallerAbort = () => timeoutController.abort()
      if (callerSignal) {
        if (callerSignal.aborted) {
          timeoutController.abort()
        } else {
          callerSignal.addEventListener("abort", onCallerAbort, { once: true })
        }
      }
      const timeoutTimer =
        timeoutMs > 0
          ? setTimeout(() => {
              didTimeout = true
              timeoutController.abort()
            }, timeoutMs)
          : null

      const config = {
        method,
        credentials: "include",
        ...fetchOptions,
        signal: timeoutController.signal,
        headers,
      }

      try {
        const response = await fetch(url, config)
        const data = await response.json().catch(() => ({}))

        if (!response.ok) {
          if (suppressExpected404 && response.status === 404) {
            return {
              success: false,
              status: 404,
              notFound: true,
              data: null,
              error: data?.error || "Not found",
            }
          }

          if (response.status === 402 && data?.code === "TRIAL_EXPIRED") {
            if (typeof window !== "undefined") {
              try {
                window.dispatchEvent(
                  new CustomEvent("leadflow_trial_expired", {
                    detail: {
                      code: "TRIAL_EXPIRED",
                      trialEndsAt: data?.trialEndsAt || null,
                      planType: data?.planType || "trial",
                      message: data?.message || data?.error || "Your 15-day free trial has expired.",
                    },
                  })
                )
              } catch (_) {}
            }
            return {
              success: false,
              status: 402,
              isTrialExpired: true,
              code: "TRIAL_EXPIRED",
              trialEndsAt: data?.trialEndsAt || null,
              planType: data?.planType || "trial",
              error: data?.error || data?.message || "Your 15-day free trial has expired.",
              message: data?.message || data?.error || "Your 15-day free trial has expired.",
              data: null,
            }
          }

          if (response.status === 429) {
            console.warn(`[RateLimit 429] Request to ${endpoint} throttled:`, data?.error)
            return {
              success: false,
              status: 429,
              isRateLimit: true,
              error: data?.error || "Too many dashboard requests. Please slow down and try again shortly.",
              retryAfter: response.headers?.get ? response.headers.get("retry-after") : null,
            }
          }

          if ((response.status === 401 || data?.code === "CROSS_TENANT_SESSION_MISMATCH") && typeof window !== "undefined") {
            const isAuthEndpoint =
              endpoint === "/auth/me" ||
              endpoint === "/auth/login" ||
              endpoint.startsWith("/auth/tenant-info")
            const currentPath = window.location.pathname || ""
            const isPublicCompliance = isPublicCompliancePath(currentPath)
            const isLoginPage = currentPath.includes("/login") || currentPath.startsWith("/trial-welcome")
            const isRootEntry = currentPath === "/"
            // Never clear session or redirect on public compliance routes (/privacy, /data-deletion).
            // Only redirect and clear tokens on core auth endpoint failures or cross-tenant mismatches,
            // NOT on arbitrary secondary background API 401s (e.g. unassigned workspace features).
            if (!isPublicCompliance && (isAuthEndpoint || data?.code === "CROSS_TENANT_SESSION_MISMATCH")) {
              try {
                localStorage.removeItem("token")
                localStorage.removeItem("leadflow_token")
                localStorage.removeItem("leadflow_active_workspace")
                localStorage.removeItem("leadflow_active_workspace_tenant")
                localStorage.removeItem("leadflow_session_tenant")
                localStorage.removeItem("leadflow_active_tenant")
                localStorage.removeItem("leadflow_account_entitlements")
              } catch (_) {}
              if (!isLoginPage && (!isRootEntry || data?.code === "CROSS_TENANT_SESSION_MISMATCH")) {
                const redirectUrl = currentPath.startsWith("/super-admin")
                  ? "/super-admin/login?session=expired"
                  : data?.code === "CROSS_TENANT_SESSION_MISMATCH"
                  ? buildPortalLoginRedirectUrl({ session: "mismatch" })
                  : buildPortalLoginRedirectUrl({ session: "expired" })
                window.location.href = redirectUrl
              }
            }
          }
          const reqErr = new Error(data.error || data.message || `HTTP ${response.status}`)
          if (data?.code) reqErr.code = data.code
          if (data?.status || response.status) reqErr.status = data?.status || response.status
          if (data?.feature) reqErr.feature = data.feature
          if (data?.planSlug) reqErr.planSlug = data.planSlug
          if (data?.details) reqErr.details = data.details
          throw reqErr
        }

        return data
      } catch (error) {
        if (error instanceof Error) {
          if (error.name === "AbortError") {
            const abortErr = new Error(
              didTimeout ? "Request timed out. Please try again." : "Request aborted"
            )
            abortErr.name = "AbortError"
            abortErr.isTimeout = didTimeout
            throw abortErr
          }
          // Safe, clear error reporting for browser network disconnections
          if (error.name === "TypeError" && error.message.toLowerCase().includes("fetch")) {
            throw new Error("Unable to connect to the backend server. Please verify your internet connection or check backend service availability.")
          }
          throw error
        } else {
          throw new Error("API request failed with an unexpected error")
        }
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer)
        if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort)
      }
    }

    const requestPromise = shouldDeduplicateGet
      ? execRequest().finally(() => {
          this.inFlightRequests.delete(reqKey)
        })
      : execRequest()

    if (shouldDeduplicateGet) {
      this.inFlightRequests.set(reqKey, requestPromise)
    }

    return requestPromise
  }

  // --- Lead Endpoints ---
  async getLeads(query = {}, requestOptions = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/leads${queryString ? `?${queryString}` : ""}`, requestOptions)
  }

  async createLead(lead) {
    return this.request("/leads", {
      method: "POST",
      body: JSON.stringify(lead),
    })
  }

  async getLeadStats() {
    return this.request("/leads/stats")
  }

  async deleteLead(id) {
    return this.request(`/leads/${id}`, {
      method: "DELETE",
    })
  }

  async updateLead(id, data) {
    return this.request(`/leads/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    })
  }

  async updateLeadStatus(id, status) {
    return this.request(`/leads/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    })
  }

  async getLeadById(id) {
    return this.request(`/leads/${id}`)
  }

  async getLeadCalls(id) {
    return this.request(`/leads/${id}/calls`)
  }

  async getLeadActivities(leadId, query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/leads/${leadId}/activities${queryString ? `?${queryString}` : ""}`)
  }

  // --- Lead WhatsApp Cloud API Messaging & Tenant Config ---
  async getLeadWhatsAppMessages(leadId) {
    return this.request(`/leads/${leadId}/whatsapp-messages`)
  }

  async sendLeadWhatsAppMessage(leadId, message) {
    return this.request(`/leads/${leadId}/whatsapp-messages`, {
      method: "POST",
      body: JSON.stringify({ message }),
    })
  }

  async getWhatsAppCloudStatus() {
    return this.request("/integrations/whatsapp-cloud/status")
  }

  async connectWhatsAppCloud(payload) {
    return this.request("/integrations/whatsapp-cloud/connect", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async disconnectWhatsAppCloud() {
    return this.request("/integrations/whatsapp-cloud/disconnect", {
      method: "POST",
      body: JSON.stringify({}),
    })
  }

  // --- Free Multi-Tenant WhatsApp Web QR Sync (Baileys) ---
  async getWhatsAppQrStatus(tenantId) {
    const q = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ""
    return this.request(`/integrations/whatsapp-qr/status${q}`)
  }

  async connectWhatsAppQr(tenantId, options = {}) {
    const payload = {}
    if (tenantId) payload.tenantId = tenantId
    if (options && typeof options === "object" && options.forceNew) {
      payload.forceNew = true
    }
    return this.request("/integrations/whatsapp-qr/connect", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async disconnectWhatsAppQr(tenantId) {
    return this.request("/integrations/whatsapp-qr/disconnect", {
      method: "POST",
      body: JSON.stringify(tenantId ? { tenantId } : {}),
    })
  }

  // --- Follow-ups Management Endpoints ---
  async getFollowUps(query = {}, requestOptions = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/follow-ups${queryString ? `?${queryString}` : ""}`, requestOptions)
  }

  async getFollowUpStats() {
    return this.request("/follow-ups/stats")
  }

  async getFollowUpById(id) {
    return this.request(`/follow-ups/${id}`)
  }

  async createFollowUp(data) {
    return this.request("/follow-ups", {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  async updateFollowUp(id, data) {
    return this.request(`/follow-ups/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    })
  }

  async completeFollowUp(id, data = {}) {
    return this.request(`/follow-ups/${id}/complete`, {
      method: "PATCH",
      body: JSON.stringify(data),
    })
  }

  async deleteFollowUp(id) {
    return this.request(`/follow-ups/${id}`, {
      method: "DELETE",
    })
  }

  // --- Authentication Endpoints ---
  async login(credentials) {
    this.inFlightRequests.clear()
    if (typeof window !== "undefined") {
      try {
        // Always wipe stale token/tenant/workspace headers before logging into a new session
        localStorage.removeItem("token")
        localStorage.removeItem("leadflow_token")
        localStorage.removeItem("leadflow_active_tenant")
        localStorage.removeItem("leadflow_session_tenant")
        localStorage.removeItem("leadflow_active_workspace")
        localStorage.removeItem("leadflow_active_workspace_tenant")
        localStorage.removeItem("leadflow_user_role")
      } catch (_) {}
    }
    const res = await this.request("/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    })
    if (res?.data?.token && typeof window !== "undefined") {
      try {
        localStorage.setItem("leadflow_token", res.data.token)
        if (res?.data?.user?.role) {
          localStorage.setItem("leadflow_user_role", res.data.user.role)
        }
        if (res?.data?.accountEntitlements) {
          localStorage.setItem("leadflow_account_entitlements", JSON.stringify(res.data.accountEntitlements))
        }
      } catch (_) {}
    }
    return res
  }

  async exchangeTrialHandoff(code) {
    this.inFlightRequests.clear()
    if (typeof window !== "undefined") {
      try {
        localStorage.removeItem("token")
        localStorage.removeItem("leadflow_token")
        localStorage.removeItem("leadflow_session_tenant")
        localStorage.removeItem("leadflow_active_tenant")
        localStorage.removeItem("leadflow_active_workspace")
        localStorage.removeItem("leadflow_active_workspace_tenant")
        localStorage.removeItem("leadflow_user_role")
        localStorage.removeItem("leadflow_account_entitlements")
        Object.keys(localStorage)
          .filter((k) => k.startsWith("leadflow_active_workspace:"))
          .forEach((k) => localStorage.removeItem(k))
      } catch (_) {}
    }
    const res = await this.request("/auth/trial-handoff", {
      method: "POST",
      skipWorkspaceHeader: true,
      body: JSON.stringify({ code }),
    })
    if (res?.data?.token && typeof window !== "undefined") {
      try {
        localStorage.setItem("leadflow_token", res.data.token)
        if (res?.data?.user?.role) {
          localStorage.setItem("leadflow_user_role", res.data.user.role)
        }
        if (res?.data?.accountEntitlements) {
          localStorage.setItem("leadflow_account_entitlements", JSON.stringify(res.data.accountEntitlements))
        }
      } catch (_) {}
    }
    return res
  }

  async logout() {
    this.inFlightRequests.clear()
    try {
      return await this.request("/auth/logout", {
        method: "POST",
      })
    } finally {
      try {
        if (typeof window !== "undefined") {
          localStorage.removeItem("leadflow_token")
          localStorage.removeItem("token")
          localStorage.removeItem("leadflow_active_tenant")
          localStorage.removeItem("leadflow_session_tenant")
          localStorage.removeItem("leadflow_active_workspace")
          localStorage.removeItem("leadflow_active_workspace_tenant")
          localStorage.removeItem("leadflow_user_role")
          localStorage.removeItem("leadflow_account_entitlements")
        }
      } catch (_) {}
    }
  }

  // --- Audit Log Endpoints ---
  async getAuditLogs(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/audit-logs${queryString ? `?${queryString}` : ""}`)
  }

  async getAuditLogFilters() {
    return this.request("/audit-logs/filters")
  }

  async getAuditLogById(id) {
    return this.request(`/audit-logs/${id}`)
  }

  async getMe() {
    return this.request("/auth/me")
  }

  async getTenantInfo(identifier, workspace = "", options = {}) {
    if (!identifier) return { success: false, error: "Identifier required" }
    const clean = identifier.toString().trim()
    const wsParam = workspace ? `&workspace=${encodeURIComponent(workspace.toString().trim())}` : ""
    const suppressExpected404 = options?.suppressExpected404 !== false
    return this.request(`/auth/tenant-info?tenantId=${encodeURIComponent(clean)}${wsParam}`, {
      suppressExpected404,
    })
  }

  async getBranding(domain, options = {}) {
    const query = domain ? `?domain=${encodeURIComponent(domain)}` : ""
    const { suppressExpected404: rawSuppress, ...restOptions } = options || {}
    const suppressExpected404 = rawSuppress !== false
    return this.request(`/auth/branding${query}`, { ...restOptions, suppressExpected404 })
  }

  // --- Super Admin Endpoints ---
  async switchTenant(tenantId) {
    return this.request("/super-admin/switch-tenant", {
      method: "POST",
      body: JSON.stringify({ tenantId }),
    })
  }

  async getSuperAdminStats() {
    return this.request("/super-admin/stats")
  }

  async getSuperAdminAccounts(params = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/super-admin/accounts${queryString ? `?${queryString}` : ""}`)
  }

  // Alias for backward compatibility across Super Admin components
  async getAccounts(params = {}) {
    return this.getSuperAdminAccounts(params)
  }

  async getSuperAdminAccountById(id) {
    return this.request(`/super-admin/accounts/${id}`)
  }

  async createSuperAdminAccount(payload) {
    return this.request("/super-admin/accounts", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async createAccount(payload) {
    return this.createSuperAdminAccount(payload)
  }

  async updateSuperAdminAccount(accountId, payload) {
    return this.request(`/super-admin/accounts/${accountId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async updateAccountStatus(accountId, status) {
    return this.request(`/super-admin/accounts/${accountId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    })
  }

  async updateAccountTrialStatus(tenantId, payload) {
    return this.request(`/superadmin/accounts/${encodeURIComponent(tenantId)}/trial-status`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async getSuperAdminPlans() {
    return this.request("/superadmin/plans")
  }

  async assignAccountPlan(tenantId, payload) {
    return this.request(`/superadmin/accounts/${encodeURIComponent(tenantId)}/assign-plan`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async updateAccountQuotas(tenantId, payload) {
    return this.request(`/superadmin/accounts/${encodeURIComponent(tenantId)}/quotas`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async verifySuperAdminAccountDomain(accountId) {
    return this.request(`/super-admin/accounts/${accountId}/verify-domain`, {
      method: "POST",
    })
  }

  async deleteSuperAdminAccount(accountId, payload = {}) {
    return this.request(`/super-admin/accounts/${accountId}`, {
      method: "DELETE",
      body: JSON.stringify(payload),
    })
  }

  async getPermissions() {
    return this.request("/super-admin/permissions", { cache: "no-store" })
  }

  async updatePermissions(permissions) {
    return this.request("/super-admin/permissions", {
      method: "PUT",
      body: JSON.stringify({ permissions }),
    })
  }

  // --- Super Admin WhatsApp Cloud API Integration ---
  async getSuperAdminWhatsAppConfig() {
    return this.request("/super-admin/whatsapp/config")
  }

  async updateSuperAdminWhatsAppConfig(payload) {
    return this.request("/super-admin/whatsapp/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async getSuperAdminWhatsAppTenants() {
    return this.request("/super-admin/whatsapp/tenants")
  }

  async getSuperAdminTenantWhatsAppConfig(tenantId) {
    return this.request(`/super-admin/whatsapp/tenants/${tenantId}`)
  }

  async saveSuperAdminTenantWhatsAppConfig(tenantId, payload) {
    return this.request(`/super-admin/whatsapp/tenants/${tenantId}`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async deleteSuperAdminTenantWhatsAppConfig(tenantId) {
    return this.request(`/super-admin/whatsapp/tenants/${tenantId}`, {
      method: "DELETE",
    })
  }

  // --- Lead Feeds & Website Integration Endpoints ---
  async getLeadFeedSettings() {
    return this.request("/integrations/settings/website")
  }

  async updateLeadFeedSettings(payload) {
    return this.request("/integrations/settings/website", {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async rotateLeadFeedApiKey() {
    return this.request("/integrations/settings/website/rotate-key", {
      method: "POST",
    })
  }

  async rotateLeadFeedSiteKey() {
    return this.request("/integrations/settings/website/rotate-site-key", {
      method: "POST",
    })
  }

  async sendLeadFeedTest(options = {}) {
    return this.request("/integrations/settings/website/test", {
      method: "POST",
      body: JSON.stringify(options),
    })
  }

  // --- Phase 11 Integration Core & Source Registry ---
  async getIntegrations(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/integrations${queryString ? `?${queryString}` : ""}`)
  }

  async createIntegration(payload) {
    return this.request("/integrations", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getIntegrationById(id) {
    return this.request(`/integrations/${id}`)
  }

  async getIntegrationSnippets(id) {
    return this.request(`/integrations/${id}/snippets`)
  }

  async testIntegration(id, payload = {}, options = {}) {
    return this.request(`/integrations/${id}/test`, {
      method: "POST",
      body: JSON.stringify({ payload, ...options }),
    })
  }

  async updateIntegration(id, payload) {
    return this.request(`/integrations/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async rotateIntegrationApiKey(id) {
    return this.request(`/integrations/${id}/rotate-key`, {
      method: "POST",
    })
  }

  async deleteIntegration(id) {
    return this.request(`/integrations/${id}`, {
      method: "DELETE",
    })
  }

  async getLeadSources() {
    return this.request("/integrations/sources")
  }

  async upsertLeadSource(payload) {
    return this.request("/integrations/sources", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getIntegrationEvents(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/integrations/events${queryString ? `?${queryString}` : ""}`)
  }

  async replayIntegrationEvent(id) {
    return this.request(`/integrations/events/${id}/replay`, {
      method: "POST",
    })
  }

  async syncLegacyIntegrations() {
    return this.request("/integrations/sync-legacy", {
      method: "POST",
    })
  }

  // --- Phase 12: Meta (Facebook + Instagram) Lead Ads Endpoints (v2 Multi-Tenant) ---
  async connectMetaIntegration(payload) {
    return this.connectMetaManual({
      pageId: payload?.pageId,
      accessToken: payload?.accessToken || payload?.pageAccessToken,
      method: payload?.method || "partner",
    })
  }

  async getMetaAuthUrl(returnOrigin = undefined) {
    return this.getMetaOAuthUrl(returnOrigin)
  }

  async triggerMetaBackfill(pageId, days = 7) {
    return this.syncMetaConnectionNow(pageId, days)
  }

  async getMetaStatus() {
    return this.request("/integrations/meta/status")
  }

  async getMetaOAuthUrl(returnOrigin = undefined) {
    const resolvedOrigin =
      returnOrigin || (typeof window !== "undefined" ? window.location.origin : "")
    const qs = resolvedOrigin ? `?returnOrigin=${encodeURIComponent(resolvedOrigin)}` : ""
    return this.request(`/integrations/meta/oauth/url${qs}`)
  }

  async exchangeMetaOAuth(code, state) {
    return this.request("/integrations/meta/oauth/exchange", {
      method: "POST",
      body: JSON.stringify({ code, state }),
    })
  }

  async selectMetaOAuthPage({ state, pageId, accessToken }) {
    return this.request("/integrations/meta/oauth/select-page", {
      method: "POST",
      body: JSON.stringify({ state, pageId, accessToken }),
    })
  }

  async connectMetaManual({ pageId, accessToken, method = "partner" }) {
    return this.request("/integrations/meta/connect/manual", {
      method: "POST",
      body: JSON.stringify({ pageId, accessToken, method }),
    })
  }

  async updateMetaConnectionFilters(pageId, payload) {
    return this.request(`/integrations/meta/connections/${encodeURIComponent(pageId)}/filters`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  async syncMetaConnectionNow(pageId, days = 7) {
    return this.request(`/integrations/meta/connections/${encodeURIComponent(pageId)}/sync-now`, {
      method: "POST",
      body: JSON.stringify({ days }),
    })
  }

  async disconnectMetaConnection(pageId) {
    return this.request(`/integrations/meta/connections/${encodeURIComponent(pageId)}`, {
      method: "DELETE",
    })
  }

  async regenerateMetaInboundWebhookKey() {
    return this.request("/integrations/meta/inbound-webhook/regenerate", {
      method: "POST",
    })
  }

  // --- Phase 13: IndiaMART Integration Endpoints ---
  async connectIndiaMartIntegration(payload) {
    return this.request("/integrations/indiamart/connect", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getIndiaMartStatus() {
    return this.request("/integrations/indiamart/status")
  }

  async getIndiaMARTStatus() {
    return this.request("/integrations/indiamart/status")
  }

  async triggerIndiaMartSync(id, options = {}) {
    return this.request(`/integrations/indiamart/${id}/sync`, {
      method: "POST",
      body: JSON.stringify(options),
    })
  }

  // --- Phase 23: Google Ads Lead Form Webhook Endpoints ---
  async getGoogleAdsStatus() {
    return this.request("/integrations/google/status")
  }

  async connectGoogleAdsIntegration(payload) {
    return this.request("/integrations/google/connect", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async rotateGoogleAdsKey() {
    return this.request("/integrations/google/rotate-key", {
      method: "POST",
    })
  }

  async sendGoogleAdsTestLead() {
    return this.request("/integrations/google/test", {
      method: "POST",
    })
  }

  // --- Multi-Tenant Google Sheets Lead Sync ---
  async getGoogleSheetServiceAccount() {
    return this.request("/integrations/google-sheets/service-account")
  }

  async inspectGoogleSheet(payload) {
    return this.request("/integrations/google-sheets/inspect", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async connectGoogleSheet(payload) {
    return this.request("/integrations/google-sheets", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async listGoogleSheets() {
    return this.request("/integrations/google-sheets")
  }

  async getGoogleSheet(id) {
    return this.request(`/integrations/google-sheets/${encodeURIComponent(id)}`)
  }

  async updateGoogleSheet(id, payload) {
    return this.request(`/integrations/google-sheets/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async syncGoogleSheetNow(id) {
    return this.request(`/integrations/google-sheets/${encodeURIComponent(id)}/sync-now`, {
      method: "POST",
    })
  }

  async rescanGoogleSheet(id) {
    return this.request(`/integrations/google-sheets/${encodeURIComponent(id)}/rescan`, {
      method: "POST",
    })
  }

  async getGoogleSheetLogs(id) {
    return this.request(`/integrations/google-sheets/${encodeURIComponent(id)}/logs`)
  }

  async disconnectGoogleSheet(id) {
    return this.request(`/integrations/google-sheets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
  }

  // --- Phase 24: Generic Connector (Zapier, Make, n8n, Pabbly) Endpoints ---
  async getGenericConnectorStatus() {
    return this.request("/integrations/generic/status")
  }

  async connectGenericConnector(payload) {
    return this.request("/integrations/generic/connect", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async rotateGenericConnectorKey() {
    return this.request("/integrations/generic/rotate-key", {
      method: "POST",
    })
  }

  async sendGenericConnectorTestLead() {
    return this.request("/integrations/generic/test", {
      method: "POST",
    })
  }

  // --- Directory & Portal Lead Feeds (Justdial, 99acres, Housing.com, Yellow Pages) ---
  async getDirectoryIntegrationStatus(provider) {
    return this.request(`/integrations/${encodeURIComponent(provider)}/status`)
  }

  async saveDirectoryIntegrationConfig(provider, payload) {
    return this.request(`/integrations/${encodeURIComponent(provider)}/config`, {
      method: "PUT",
      body: JSON.stringify(payload || {}),
    })
  }

  async rotateDirectoryIntegrationSecret(provider) {
    return this.request(`/integrations/${encodeURIComponent(provider)}/rotate-key`, {
      method: "POST",
    })
  }

  async sendDirectoryIntegrationTest(provider, payload = {}) {
    return this.request(`/integrations/${encodeURIComponent(provider)}/test`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  // --- Staff & Team Management Endpoints (Phase 4) ---
  async getStaff(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    const explicitTenant = typeof query?.tenantId === "string" ? query.tenantId.trim() : ""
    return this.request(`/staff${queryString ? `?${queryString}` : ""}`, {
      cache: "no-store",
      ...(explicitTenant ? { headers: { "x-tenant-id": explicitTenant } } : {}),
    })
  }

  async createStaff(payload) {
    const explicitTenant = typeof payload?.tenantId === "string" ? payload.tenantId.trim() : ""
    return this.request("/staff", {
      method: "POST",
      ...(explicitTenant ? { headers: { "x-tenant-id": explicitTenant } } : {}),
      body: JSON.stringify(payload),
    })
  }

  async getStaffById(id) {
    return this.request(`/staff/${id}`)
  }

  async updateStaff(id, payload) {
    return this.request(`/staff/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async toggleStaffStatus(id) {
    return this.request(`/staff/${id}/deactivate`, {
      method: "PATCH",
    })
  }

  async resetStaffPassword(id, payload = {}) {
    return this.request(`/staff/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getTeams() {
    return this.request("/teams")
  }

  async createTeam(payload) {
    return this.request("/teams", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async updateTeam(id, payload) {
    return this.request(`/teams/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async deleteTeam(id) {
    return this.request(`/teams/${id}`, {
      method: "DELETE",
    })
  }

  // --- Roles & Scoped Permissions Endpoints (Phase 5: RBAC v2) ---
  async getRoles(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    const explicitTenant = typeof query?.tenantId === "string" ? query.tenantId.trim() : ""
    return this.request(`/roles${queryString ? `?${queryString}` : ""}`, {
      cache: "no-store",
      ...(explicitTenant ? { skipWorkspaceHeader: true, headers: { "x-tenant-id": explicitTenant } } : {}),
    })
  }

  async getAvailableRolePermissions() {
    return this.request("/roles/permissions/available", { cache: "no-store" })
  }

  async getRoleById(id, query = {}) {
    const explicitTenant = typeof query?.tenantId === "string" ? query.tenantId.trim() : ""
    const qs = explicitTenant ? `?tenantId=${encodeURIComponent(explicitTenant)}` : ""
    return this.request(`/roles/${id}${qs}`, {
      cache: "no-store",
      ...(explicitTenant ? { skipWorkspaceHeader: true, headers: { "x-tenant-id": explicitTenant } } : {}),
    })
  }

  async createRole(payload) {
    const explicitTenant = typeof payload?.tenantId === "string" ? payload.tenantId.trim() : ""
    return this.request("/roles", {
      method: "POST",
      ...(explicitTenant ? { skipWorkspaceHeader: true, headers: { "x-tenant-id": explicitTenant } } : {}),
      body: JSON.stringify(payload),
    })
  }

  async updateRole(id, payload) {
    const explicitTenant = typeof payload?.tenantId === "string" ? payload.tenantId.trim() : ""
    return this.request(`/roles/${id}`, {
      method: "PUT",
      ...(explicitTenant ? { skipWorkspaceHeader: true, headers: { "x-tenant-id": explicitTenant } } : {}),
      body: JSON.stringify(payload),
    })
  }

  async deleteRole(id, query = {}) {
    const explicitTenant = typeof query?.tenantId === "string" ? query.tenantId.trim() : ""
    const qs = explicitTenant ? `?tenantId=${encodeURIComponent(explicitTenant)}` : ""
    return this.request(`/roles/${id}${qs}`, {
      method: "DELETE",
      ...(explicitTenant ? { skipWorkspaceHeader: true, headers: { "x-tenant-id": explicitTenant } } : {}),
    })
  }

  // --- Lead Assignment & Rules Endpoints (Phase 7: Lead Ownership & Assignment) ---
  async assignLead(leadId, payload) {
    return this.request(`/leads/${leadId}/assign`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  async bulkAssignLeads(payload) {
    return this.request("/leads/bulk-assign", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getUnassignedPoolStats() {
    return this.request("/leads/pool/stats")
  }

  async getAssignmentRules() {
    return this.request("/assignment-rules")
  }

  async createAssignmentRule(payload) {
    return this.request("/assignment-rules", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async updateAssignmentRule(id, payload) {
    return this.request(`/assignment-rules/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async deleteAssignmentRule(id) {
    return this.request(`/assignment-rules/${id}`, {
      method: "DELETE",
    })
  }

  async reorderAssignmentRules(ruleIds) {
    return this.request("/assignment-rules/reorder", {
      method: "POST",
      body: JSON.stringify({ ruleIds }),
    })
  }

  async getStaffOpenLeads(staffId) {
    return this.request(`/staff/${staffId}/open-leads`)
  }

  // --- Phase 14: Call, Device & Recording Endpoints ---
  async getCalls(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/calls${queryString ? `?${queryString}` : ""}`)
  }

  async getCallById(id) {
    return this.request(`/calls/${id}`)
  }

  async logCall(payload) {
    return this.request("/calls", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async updateCall(id, payload) {
    return this.request(`/calls/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  async getCallMetrics(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/calls/metrics${queryString ? `?${queryString}` : ""}`)
  }

  async getDevices(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/devices${queryString ? `?${queryString}` : ""}`)
  }

  async registerDevice(payload) {
    return this.request("/devices", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async updateDeviceStatus(id, status) {
    return this.request(`/devices/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    })
  }

  // --- Mobile API Endpoints (Phase 15: Device Authentication & Mobile Sync) ---
  async mobileLogin(payload) {
    return this.request("/mobile/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async mobileRefresh(payload) {
    return this.request("/mobile/auth/refresh", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async mobileLogout() {
    return this.request("/mobile/auth/logout", {
      method: "POST",
    })
  }

  async mobileGetStatus() {
    return this.request("/mobile/status")
  }

  async mobileUpdatePushToken(pushToken) {
    return this.request("/mobile/push-token", {
      method: "POST",
      body: JSON.stringify({ pushToken }),
    })
  }

  async mobileSyncLeads(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/mobile/leads${queryString ? `?${queryString}` : ""}`)
  }

  async mobileReportCall(payload) {
    return this.request("/mobile/calls", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async mobileGetRecordingTicket(callId) {
    return this.request(`/mobile/calls/${callId}/recording-ticket`, {
      method: "POST",
    })
  }

  // --- Phase 18: Privacy & Do-Not-Record Endpoints ---
  async getDnrRules() {
    return this.request("/privacy/dnr")
  }

  async addDnrRule(payload) {
    return this.request("/privacy/dnr", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async removeDnrRule(ruleId) {
    return this.request(`/privacy/dnr/${ruleId}`, {
      method: "DELETE",
    })
  }

  async updateLeadPrivacy(leadId, payload) {
    return this.request(`/privacy/leads/${leadId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  // --- Phase 21: Call Ingestion (Manual Upload) Endpoints ---
  async ingestAudioCall(audioBlob, customHeaders = {}) {
    const url = `${API_BASE_URL}/calls/ingestion/audio`
    const contextHeaders = this._resolveContextHeaders({})
    let authHeader = {}
    if (typeof window !== "undefined") {
      try {
        const storedToken = localStorage.getItem("leadflow_token") || localStorage.getItem("token")
        if (storedToken) {
          authHeader = { Authorization: `Bearer ${storedToken}` }
        }
      } catch (_) {}
    }

    const response = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: {
        ...contextHeaders,
        ...authHeader,
        "Content-Type": audioBlob.type || "audio/mp4",
        ...customHeaders,
      },
      body: audioBlob,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.error || data.message || `Upload failed with status ${response.status}`)
    }
    return data
  }

  async ingestCsvCalls(payload) {
    return this.request("/calls/ingestion/csv", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getIngestionReviewQueue(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/calls/ingestion/review${queryString ? `?${queryString}` : ""}`)
  }

  async matchIngestionCall(payload) {
    return this.request("/calls/ingestion/match", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getIngestionStats() {
    return this.request("/calls/ingestion/stats")
  }

  // ==============================================================================
  // Cloud Media Storage (ImageKit) Integration
  // ==============================================================================

  async uploadMediaFile(file, options = {}) {
    const formData = new FormData()
    formData.append("file", file)
    if (options.category) formData.append("category", options.category)
    if (options.relatedEntityType) formData.append("relatedEntityType", options.relatedEntityType)
    if (options.relatedEntityId) formData.append("relatedEntityId", options.relatedEntityId)
    if (options.isPrivate !== undefined) formData.append("isPrivate", String(options.isPrivate))

    const headers = {
      ...this._resolveContextHeaders({}),
    }
    if (typeof window !== "undefined") {
      try {
        const storedToken = localStorage.getItem("leadflow_token") || localStorage.getItem("token")
        if (storedToken) {
          headers["Authorization"] = `Bearer ${storedToken}`
        }
      } catch (_) {}
    }

    const res = await fetch(`${API_BASE_URL}/media/upload`, {
      method: "POST",
      credentials: "include",
      headers,
      body: formData,
    })

    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data.error || data.message || `Media upload failed with status ${res.status}`)
    }
    return data
  }

  async getMediaDetails(mediaId) {
    return this.request(`/media/${mediaId}`)
  }

  async getMediaSignedUrl(mediaId) {
    return this.request(`/media/${mediaId}/signed-url`)
  }

  async deleteMedia(mediaId) {
    return this.request(`/media/${mediaId}`, {
      method: "DELETE",
    })
  }

  async getLeadMedia(leadId) {
    return this.request(`/media/lead/${leadId}`)
  }

  // ==============================================================================
  // Custom Fields Endpoints (Phase 5)
  // ==============================================================================

  async getCustomFields(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/custom-fields${queryString ? `?${queryString}` : ""}`)
  }

  async getCustomFieldById(id) {
    return this.request(`/custom-fields/${id}`)
  }

  async createCustomField(payload) {
    return this.request("/custom-fields", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async updateCustomField(id, payload) {
    return this.request(`/custom-fields/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async deleteCustomField(id) {
    return this.request(`/custom-fields/${id}`, {
      method: "DELETE",
    })
  }

  async createImportCustomFields(payload) {
    return this.request("/leads/import/custom-fields", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  // ========================================================
  // AI Call Intelligence: Business Profile, Products & Knowledge (Phase 1)
  // ========================================================
  async getBusinessProfile() {
    return this.request("/ai-knowledge/profile")
  }

  async updateBusinessProfile(payload) {
    return this.request("/ai-knowledge/profile", {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async getBusinessProducts(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-knowledge/products${queryString ? `?${queryString}` : ""}`)
  }

  async createBusinessProduct(payload) {
    return this.request("/ai-knowledge/products", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getBusinessProductById(id) {
    return this.request(`/ai-knowledge/products/${id}`)
  }

  async updateBusinessProduct(id, payload) {
    return this.request(`/ai-knowledge/products/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async toggleBusinessProductStatus(id) {
    return this.request(`/ai-knowledge/products/${id}/status`, {
      method: "PATCH",
    })
  }

  async deleteBusinessProduct(id, hardDelete = false) {
    return this.request(`/ai-knowledge/products/${id}${hardDelete ? "?hardDelete=true" : ""}`, {
      method: "DELETE",
    })
  }

  async getKnowledgeSources(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-knowledge/sources${queryString ? `?${queryString}` : ""}`)
  }

  async getKnowledgeSourceById(id) {
    return this.request(`/ai-knowledge/sources/${id}`)
  }

  async getKnowledgeSourcePreview(id, maxLength = 500) {
    return this.request(`/ai-knowledge/sources/${id}/preview?maxLength=${maxLength}`)
  }

  async uploadKnowledgeDocument(formData) {
    return this.request("/ai-knowledge/sources/upload", {
      method: "POST",
      body: formData,
    })
  }

  async addKnowledgeWebsite(payload) {
    return this.request("/ai-knowledge/sources/website", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async addKnowledgeManual(payload) {
    return this.request("/ai-knowledge/sources/manual", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async retryKnowledgeSource(id) {
    return this.request(`/ai-knowledge/sources/${id}/retry`, {
      method: "POST",
    })
  }

  async deleteKnowledgeSource(id) {
    return this.request(`/ai-knowledge/sources/${id}`, {
      method: "DELETE",
    })
  }

  // ========================================================
  // AI Call Intelligence: Keyword Generation & Admin Approval (Phase 2)
  // ========================================================
  async generateAIKeywords(payload = {}) {
    return this.request("/ai-keywords/generate", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getAIKeywords(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-keywords${queryString ? `?${queryString}` : ""}`)
  }

  async getAIKeywordById(id) {
    return this.request(`/ai-keywords/${id}`)
  }

  async updateAIKeyword(id, payload) {
    return this.request(`/ai-keywords/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async approveAIKeyword(id) {
    return this.request(`/ai-keywords/${id}/approve`, {
      method: "PATCH",
    })
  }

  async rejectAIKeyword(id, reason = "") {
    return this.request(`/ai-keywords/${id}/reject`, {
      method: "PATCH",
      body: JSON.stringify({ reason }),
    })
  }

  async bulkApproveAIKeywords(ids = []) {
    return this.request("/ai-keywords/bulk-approve", {
      method: "POST",
      body: JSON.stringify({ ids }),
    })
  }

  async archiveAIKeyword(id) {
    return this.request(`/ai-keywords/${id}/archive`, {
      method: "PATCH",
    })
  }

  async deleteAIKeyword(id) {
    return this.request(`/ai-keywords/${id}`, {
      method: "DELETE",
    })
  }

  // ========================================================
  // AI Call Intelligence: Recording Analysis & Reports (Phase 3)
  // ========================================================
  async getAICallDashboard() {
    return this.request("/ai-calls/dashboard")
  }

  async listAICalls(query = {}, requestOptions = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-calls${queryString ? `?${queryString}` : ""}`, requestOptions)
  }

  async getAICallStatus(callId) {
    return this.request(`/ai-calls/${callId}/status`)
  }

  async getAICallTranscript(callId) {
    return this.request(`/ai-calls/${callId}/transcript`)
  }

  async getAICallAnalysis(callId) {
    return this.request(`/ai-calls/${callId}/analysis`)
  }

  async getAICallLinkedFollowUps(callId) {
    return this.request(`/ai-calls/${callId}/analysis/linked-followups`)
  }

  async getLinkedFollowUps(callId) {
    return this.getAICallLinkedFollowUps(callId)
  }

  async deleteAICallAnalysis(callIdOrReportId, payload = {}) {
    return this.request(`/ai-calls/${callIdOrReportId}/analysis`, {
      method: "DELETE",
      body: JSON.stringify(payload),
    })
  }

  async deleteAIReport(reportId, payload = {}) {
    return this.request(`/ai-calls/reports/${reportId}`, {
      method: "DELETE",
      body: JSON.stringify(payload),
    })
  }

  async triggerAICallAnalysis(callId, payload = {}) {
    return this.request(`/ai-calls/${callId}/analyze`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async reprocessAICall(callId, payload = {}) {
    return this.request(`/ai-calls/${callId}/reprocess`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getAICallUsage(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-calls/usage${queryString ? `?${queryString}` : ""}`)
  }

  // ========================================================
  // AI Sales Intelligence & Coaching (Phase 4)
  // ========================================================
  async getSalesIntelligenceDashboard(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-sales-intelligence/dashboard${queryString ? `?${queryString}` : ""}`)
  }

  async getTopicIntelligence() {
    return this.request("/ai-sales-intelligence/topics")
  }

  async getCallCoaching(callId) {
    return this.request(`/ai-sales-intelligence/coaching/${callId}`)
  }

  async listAgentScorecards(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-sales-intelligence/scorecards${queryString ? `?${queryString}` : ""}`)
  }

  async getAgentScorecard(agentId, query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-sales-intelligence/scorecards/${agentId}${queryString ? `?${queryString}` : ""}`)
  }

  async recomputeAgentScorecard(agentId, payload = {}) {
    return this.request(`/ai-sales-intelligence/scorecards/${agentId}/recompute`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async listLeadPriorities(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-sales-intelligence/lead-priorities${queryString ? `?${queryString}` : ""}`)
  }

  async evaluateLeadPriority(leadId) {
    return this.request(`/ai-sales-intelligence/lead-priorities/${leadId}/evaluate`, {
      method: "POST",
    })
  }

  async acceptLeadPriority(leadId, payload = {}) {
    return this.request(`/ai-sales-intelligence/lead-priorities/${leadId}/accept`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async dismissLeadPriority(leadId, payload = {}) {
    return this.request(`/ai-sales-intelligence/lead-priorities/${leadId}/dismiss`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async listManagerRecommendations(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-sales-intelligence/recommendations${queryString ? `?${queryString}` : ""}`)
  }

  async updateRecommendationStatus(id, payload = {}) {
    return this.request(`/ai-sales-intelligence/recommendations/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  async listCoachingReviews(query = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const queryString = searchParams.toString()
    return this.request(`/ai-sales-intelligence/coaching-reviews${queryString ? `?${queryString}` : ""}`)
  }

  async createCoachingReview(payload = {}) {
    return this.request("/ai-sales-intelligence/coaching-reviews", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async completeCoachingReview(id) {
    return this.request(`/ai-sales-intelligence/coaching-reviews/${id}/complete`, {
      method: "PATCH",
    })
  }

  // --- Telephony & AI Receptionist Endpoints (Phase 1) ---
  async getTelephonyConfig() {
    return this.request("/telephony/config")
  }

  async updateTelephonyConfig(payload = {}) {
    return this.request("/telephony/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  // --- Quotations & Document Communication Endpoints (Phase 1 & 4) ---
  async uploadQuotation(leadId, formData) {
    return this.request(`/quotations/upload/${leadId}`, {
      method: "POST",
      body: formData,
    })
  }

  async sendQuotation(quotationId, payload = {}) {
    return this.request(`/quotations/${quotationId}/send`, {
      method: "POST",
      body: JSON.stringify(payload),
      timeoutMs: 20000,
    })
  }

  async getLeadQuotations(leadId) {
    return this.request(`/quotations/lead/${leadId}`)
  }

  async getLeadCommunicationHistory(leadId) {
    return this.request(`/quotations/lead/${leadId}/timeline`)
  }

  async deleteQuotation(quotationId) {
    return this.request(`/quotations/${quotationId}`, {
      method: "DELETE",
    })
  }

  getQuotationDownloadUrl(quotationId) {
    let token = ""
    if (typeof window !== "undefined") {
      try {
        token = localStorage.getItem("leadflow_token") || localStorage.getItem("token") || ""
      } catch (_) {}
    }
    const tokenParam = token ? `?token=${encodeURIComponent(token)}` : ""
    return `${API_BASE_URL}/quotations/${quotationId}/download${tokenParam}`
  }

  // --- Tenant Global Brochure Endpoints (Phase 2) ---
  async uploadBrochure(formData) {
    return this.request("/brochures/upload", {
      method: "POST",
      body: formData,
    })
  }

  async getBrochures(params = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const qs = searchParams.toString()
    return this.request(`/brochures${qs ? `?${qs}` : ""}`)
  }

  async toggleBrochureStatus(id, payload = {}) {
    return this.request(`/brochures/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  getBrochureDownloadUrl(brochureId) {
    return `${API_BASE_URL}/brochures/${brochureId}/download`
  }

  async downloadBrochure(brochureId, fallbackFilename = "brochure.pdf") {
    const url = this.getBrochureDownloadUrl(brochureId)
    const headers = {
      ...this._resolveContextHeaders({}),
    }
    if (typeof window !== "undefined") {
      try {
        const storedToken = localStorage.getItem("leadflow_token") || localStorage.getItem("token")
        if (storedToken) {
          headers["Authorization"] = `Bearer ${storedToken}`
        }
      } catch (_) {}
    }

    const response = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers,
    })

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}))
      throw new Error(errData.error || errData.message || `Download failed with status ${response.status}`)
    }

    const blob = await response.blob()
    const blobUrl = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = blobUrl
    link.download = fallbackFilename || `brochure_${brochureId}.pdf`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000)
    return { success: true }
  }

  // --- Tenant Email Configuration Endpoints (Phase 3) ---
  async getEmailConfig() {
    return this.request("/email-config")
  }

  async updateEmailConfig(payload = {}) {
    return this.request("/email-config", {
      method: "PUT",
      body: JSON.stringify(payload),
    })
  }

  async testEmailConnection(payload = {}) {
    return this.request("/email-config/test", {
      method: "POST",
      body: JSON.stringify(payload),
      timeoutMs: 20000,
    })
  }

  // --- Deal Revenue Analytics Endpoints (Phase 5) ---
  async getDealAnalytics(params = {}) {
    const searchParams = new URLSearchParams()
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        searchParams.append(key, value.toString())
      }
    })
    const qs = searchParams.toString()
    return this.request(`/deal-analytics${qs ? `?${qs}` : ""}`)
  }

  // --- Multi-Workspace & Project Administration Endpoints (Wave 1-3) ---
  async getWorkspaces({ force = false } = {}) {
    if (!force && typeof window !== "undefined") {
      const pathname = window.location.pathname || ""
      if (pathname.includes("/login") || pathname.startsWith("/super-admin")) {
        return { success: true, data: [], workspaceModeEnabled: false }
      }
    }
    return this.request("/workspaces")
  }

  async createWorkspace(data) {
    return this.request("/workspaces", {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  async getWorkspace(workspaceId) {
    return this.request(`/workspaces/${workspaceId}`)
  }

  async updateWorkspace(workspaceId, data) {
    return this.request(`/workspaces/${workspaceId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    })
  }

  async archiveWorkspace(workspaceId) {
    return this.request(`/workspaces/${workspaceId}`, {
      method: "DELETE",
    })
  }

  async getWorkspaceMembers(workspaceId) {
    return this.request(`/workspaces/${workspaceId}/members`)
  }

  async addWorkspaceMember(workspaceId, data) {
    return this.request(`/workspaces/${workspaceId}/members`, {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  async removeWorkspaceMember(workspaceId, userId) {
    return this.request(`/workspaces/${workspaceId}/members/${userId}`, {
      method: "DELETE",
    })
  }

  async toggleWorkspaceMode(enabled) {
    return this.request("/workspaces/mode/toggle", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    })
  }

  async getMasterDashboard() {
    return this.request("/workspaces/dashboard/master")
  }

  async getUnassignedQueue() {
    return this.request("/workspaces/unassigned/queue")
  }

  async assignUnassignedItem(data) {
    return this.request("/workspaces/unassigned/assign", {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  // --- Workspace Custom Domains (Wave 4) ---
  async getWorkspaceDomain(workspaceId) {
    return this.request(`/workspaces/${workspaceId}/domain`)
  }

  async setWorkspaceDomain(workspaceId, data) {
    return this.request(`/workspaces/${workspaceId}/domain`, {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  async verifyWorkspaceDomain(workspaceId, data = {}) {
    return this.request(`/workspaces/${workspaceId}/domain/verify`, {
      method: "POST",
      body: JSON.stringify(data),
    })
  }

  async removeWorkspaceDomain(workspaceId) {
    return this.request(`/workspaces/${workspaceId}/domain`, {
      method: "DELETE",
    })
  }

  // Support Tickets
  async getTicketStats(requestOptions = {}) {
    return this.request("/tickets/stats", {
      method: "GET",
      ...requestOptions,
    })
  }

  async getTickets(params = {}, requestOptions = {}) {
    const query = new URLSearchParams()
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        query.append(key, String(value))
      }
    })
    const queryString = query.toString()
    return this.request(`/tickets${queryString ? `?${queryString}` : ""}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async createTicket(payload) {
    return this.request("/tickets", {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async getTicketById(id, requestOptions = {}) {
    return this.request(`/tickets/${encodeURIComponent(id)}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async updateTicket(id, payload) {
    return this.request(`/tickets/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    })
  }

  async addTicketMessage(id, payload) {
    return this.request(`/tickets/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    })
  }

  async deleteTicket(id) {
    return this.request(`/tickets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
  }

  // Public Support Portal (unauthenticated — custom domain or tenantSlug)
  async getPublicTicketPortalConfig({ tenantSlug = "", workspaceSlug = "" } = {}, requestOptions = {}) {
    const query = new URLSearchParams()
    if (tenantSlug && String(tenantSlug).trim()) {
      query.set("tenant", String(tenantSlug).trim())
    }
    if (workspaceSlug && String(workspaceSlug).trim()) {
      query.set("workspace", String(workspaceSlug).trim())
    }
    const qs = query.toString()
    const response = await fetch(`${API_BASE_URL}/public/tickets/config${qs ? `?${qs}` : ""}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: requestOptions?.signal,
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      const err = new Error(data?.message || data?.error || "Support portal not found")
      err.status = response.status
      throw err
    }
    return data
  }

  async submitPublicTicket(payload) {
    const response = await fetch(`${API_BASE_URL}/public/tickets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload || {}),
    })
    const data = await response.json().catch(() => ({}))
    if (response.status === 429) {
      const retryAfter = response.headers?.get ? response.headers.get("retry-after") : null
      return {
        success: false,
        status: 429,
        isRateLimit: true,
        retryAfter: retryAfter || data?.retryAfterSeconds || null,
        error: data?.message || data?.error || "Too many support requests. Please try again later.",
      }
    }
    if (!response.ok) {
      const err = new Error(data?.message || data?.error || `HTTP ${response.status}`)
      err.status = response.status
      throw err
    }
    return data
  }

  // Inventory Management, Purchase Orders, Sales Orders & GST Invoices
  async getInventoryStats(requestOptions = {}) {
    return this.request("/inventory/stats", {
      method: "GET",
      ...requestOptions,
    })
  }

  async getInventoryProducts(params = {}, requestOptions = {}) {
    const qs = this._buildQueryString(params)
    return this.request(`/inventory/products${qs}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async createInventoryProduct(payload) {
    return this.request("/inventory/products", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async updateInventoryProduct(id, payload) {
    return this.request(`/inventory/products/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async adjustInventoryProductStock(id, payload) {
    return this.request(`/inventory/products/${encodeURIComponent(id)}/adjust-stock`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async getInventoryProductLedger(id, params = {}, requestOptions = {}) {
    const qs = this._buildQueryString(params)
    return this.request(`/inventory/products/${encodeURIComponent(id)}/ledger${qs}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async getInventoryVendors(params = {}, requestOptions = {}) {
    const qs = this._buildQueryString(params)
    return this.request(`/inventory/vendors${qs}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async createInventoryVendor(payload) {
    return this.request("/inventory/vendors", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async updateInventoryVendor(id, payload) {
    return this.request(`/inventory/vendors/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async deleteInventoryVendor(id) {
    return this.request(`/inventory/vendors/${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
  }

  async getPurchaseOrders(params = {}, requestOptions = {}) {
    const qs = this._buildQueryString(params)
    return this.request(`/inventory/purchase-orders${qs}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async getPurchaseOrderById(id, requestOptions = {}) {
    return this.request(`/inventory/purchase-orders/${encodeURIComponent(id)}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async createPurchaseOrder(payload) {
    return this.request("/inventory/purchase-orders", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async updatePurchaseOrder(id, payload) {
    return this.request(`/inventory/purchase-orders/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async receivePurchaseOrder(id, payload) {
    return this.request(`/inventory/purchase-orders/${encodeURIComponent(id)}/receive`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async getSalesOrders(params = {}, requestOptions = {}) {
    const qs = this._buildQueryString(params)
    return this.request(`/inventory/sales-orders${qs}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async getSalesOrderById(id, requestOptions = {}) {
    return this.request(`/inventory/sales-orders/${encodeURIComponent(id)}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async createSalesOrder(payload) {
    return this.request("/inventory/sales-orders", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async convertQuotationToSalesOrder(quotationId, payload = {}) {
    return this.request(`/inventory/sales-orders/from-quotation/${encodeURIComponent(quotationId)}`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async updateSalesOrder(id, payload) {
    return this.request(`/inventory/sales-orders/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload || {}),
    })
  }

  async getInvoices(params = {}, requestOptions = {}) {
    const qs = this._buildQueryString(params)
    return this.request(`/inventory/invoices${qs}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async getInvoiceById(id, requestOptions = {}) {
    return this.request(`/inventory/invoices/${encodeURIComponent(id)}`, {
      method: "GET",
      ...requestOptions,
    })
  }

  async createInvoice(payload) {
    return this.request("/inventory/invoices", {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async createInvoiceFromSalesOrder(salesOrderId, payload = {}) {
    return this.request(`/inventory/invoices/from-sales-order/${encodeURIComponent(salesOrderId)}`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async downloadInvoicePdf(id, { triggerDownload = true, filename = null } = {}) {
    const headers = this._resolveContextHeaders({})
    if (!headers.Authorization && !headers.authorization && typeof window !== "undefined") {
      try {
        const storedToken = localStorage.getItem("leadflow_token")
        if (storedToken) {
          headers["Authorization"] = `Bearer ${storedToken}`
        }
      } catch (_) {}
    }
    if (!headers["x-tenant-domain"] && typeof window !== "undefined" && window.location?.hostname) {
      headers["x-tenant-domain"] = window.location.hostname
    }

    const url = `${API_BASE_URL}/inventory/invoices/${encodeURIComponent(id)}/pdf`
    const response = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers,
    })

    if (!response.ok) {
      const errJson = await response.json().catch(() => ({}))
      const err = new Error(errJson?.error || `Failed to download invoice PDF (HTTP ${response.status})`)
      err.status = response.status
      throw err
    }

    const blob = await response.blob()
    const contentDisposition = response.headers?.get ? response.headers.get("content-disposition") || "" : ""
    const match = contentDisposition.match(/filename="?([^"]+)"?/i)
    const resolvedFilename = filename || (match && match[1]) || `Invoice-${id}.pdf`
    const objectUrl = typeof URL !== "undefined" ? URL.createObjectURL(blob) : ""

    if (triggerDownload && typeof document !== "undefined" && objectUrl) {
      const link = document.createElement("a")
      link.href = objectUrl
      link.download = resolvedFilename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setTimeout(() => {
        try {
          URL.revokeObjectURL(objectUrl)
        } catch (_) {}
      }, 15000)
    }

    return { blob, objectUrl, filename: resolvedFilename }
  }

  async recordInvoicePayment(id, payload) {
    return this.request(`/inventory/invoices/${encodeURIComponent(id)}/payments`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    })
  }

  async voidInvoice(id, reason = "") {
    return this.request(`/inventory/invoices/${encodeURIComponent(id)}/void`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    })
  }

  async sendInvoice(id, channel = "email", extra = {}) {
    return this.request(`/inventory/invoices/${encodeURIComponent(id)}/send`, {
      method: "POST",
      body: JSON.stringify({ channel, ...(extra || {}) }),
      timeoutMs: 20000,
    })
  }

}

export const apiClient = new ApiClient()

export function apiFetch(endpoint, options = {}) {
  return apiClient.request(endpoint, options)
}

export function exchangeTrialHandoff(code) {
  return apiClient.exchangeTrialHandoff(code)
}

export function updateAccountTrialStatus(tenantId, payload) {
  return apiClient.updateAccountTrialStatus(tenantId, payload)
}

export function getSuperAdminPlans() {
  return apiClient.getSuperAdminPlans()
}

export function assignAccountPlan(tenantId, payload) {
  return apiClient.assignAccountPlan(tenantId, payload)
}

export function updateAccountQuotas(tenantId, payload) {
  return apiClient.updateAccountQuotas(tenantId, payload)
}
