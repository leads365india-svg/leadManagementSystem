"use client"

import React, { useState, useEffect, useCallback } from "react"
import { apiClient } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import { toast } from "react-hot-toast"
import TrialUpgradeModal from "@/components/trial-upgrade-modal"
import {
  Mail,
  Shield,
  Key,
  Server,
  Send,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Lock,
  Globe,
  FileCheck,
  Sparkles,
} from "lucide-react"

export default function EmailIntegrationClient() {
  const { user, accountEntitlements } = useAuth()
  const isSmtpLocked =
    user?.role !== "super_admin" && accountEntitlements?.features?.smtpIntegration === false
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false)
  const [config, setConfig] = useState(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testEmail, setTestEmail] = useState("")
  const [testResult, setTestResult] = useState(null)

  // Form Fields
  const [formData, setFormData] = useState({
    provider: "smtp",
    smtpHost: "",
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: "",
    smtpPassword: "",
    senderName: "",
    senderEmail: "",
    replyToEmail: "",
    isActive: true,
  })

  const hydrateConfigState = useCallback((res) => {
    const cfg = res?.data?.config || res?.data || null
    if (!cfg) return null
    setConfig(cfg)
    const resolvedActive =
      cfg.isActive !== undefined
        ? Boolean(cfg.isActive)
        : cfg.enabled !== undefined
        ? Boolean(cfg.enabled)
        : true
    setFormData({
      provider: cfg.provider || "smtp",
      smtpHost: cfg.smtpHost ?? cfg.host ?? "",
      smtpPort: Number(cfg.smtpPort ?? cfg.port) || 587,
      smtpSecure: Boolean(cfg.smtpSecure ?? cfg.secure),
      smtpUser: cfg.smtpUser ?? cfg.username ?? "",
      smtpPassword: "", // Never populate encrypted password
      senderName: cfg.senderName || "",
      senderEmail: cfg.senderEmail || "",
      replyToEmail: cfg.replyToEmail ?? cfg.replyTo ?? "",
      isActive: resolvedActive,
    })
    return cfg
  }, [])

  const fetchEmailConfig = useCallback(async () => {
    try {
      setLoading(true)
      const res = await apiClient.getEmailConfig()
      if (res && res.success && res.data) {
        hydrateConfigState(res)
      }
    } catch (err) {
      console.error("Failed to load email config:", err)
      toast.error(err.message || "Failed to load email integration settings")
    } finally {
      setLoading(false)
    }
  }, [hydrateConfigState])

  useEffect(() => {
    fetchEmailConfig()
  }, [fetchEmailConfig])

  const hasSavedPassword = Boolean(config?.hasPassword || config?.hasPasswordConfigured)

  const handleSaveConfig = async (e) => {
    e.preventDefault()
    if (isSmtpLocked) {
      setUpgradeModalOpen(true)
      return
    }
    if (!formData.senderEmail.trim()) {
      toast.error("Sender email is required")
      return
    }

    try {
      setSaving(true)
      const payload = {
        ...formData,
        smtpHost: formData.smtpHost.trim(),
        smtpPort: Number(formData.smtpPort) || 587,
        smtpUser: formData.smtpUser.trim(),
        senderName: formData.senderName.trim(),
        senderEmail: formData.senderEmail.trim(),
        replyToEmail: formData.replyToEmail.trim(),
      }
      // If password was left blank, preserve existing encrypted password in DB
      if (!payload.smtpPassword || !payload.smtpPassword.trim()) {
        delete payload.smtpPassword
      }

      const res = await apiClient.updateEmailConfig(payload)
      if (res && res.success) {
        toast.success("Email configuration saved securely (AES-256-GCM encrypted)")
        hydrateConfigState(res)
      } else {
        toast.error(res?.error || "Failed to save email settings")
        if (res?.code === "FEATURE_LOCKED_PLAN") setUpgradeModalOpen(true)
      }
    } catch (err) {
      toast.error(err.message || "Failed to save settings")
      if (err?.code === "FEATURE_LOCKED_PLAN") setUpgradeModalOpen(true)
    } finally {
      setSaving(false)
    }
  }

  const handleTestConnection = async (e) => {
    e.preventDefault()
    if (isSmtpLocked) {
      setUpgradeModalOpen(true)
      return
    }
    if (!testEmail.trim()) {
      toast.error("Please enter a test recipient email address")
      return
    }

    try {
      setTesting(true)
      setTestResult(null)
      const res = await apiClient.testEmailConnection({
        recipientEmail: testEmail.trim(),
        smtpHost: formData.smtpHost || undefined,
        smtpPort: Number(formData.smtpPort) || undefined,
        smtpSecure: formData.smtpSecure,
        smtpUser: formData.smtpUser || undefined,
        smtpPassword: formData.smtpPassword || undefined,
        senderName: formData.senderName || undefined,
        senderEmail: formData.senderEmail || undefined,
        isActive: formData.isActive,
      })

      if (res && res.success) {
        toast.success("Test email dispatched successfully!")
        setTestResult({
          success: true,
          message: res.message || "Test email sent successfully",
          messageId: res.data?.messageId,
          simulated: res.data?.simulated,
        })
      } else {
        toast.error(res?.error || "Email delivery failed")
        setTestResult({
          success: false,
          error: res?.error || "Failed to send test email",
        })
      }
    } catch (err) {
      toast.error(err.message || "Test failed")
      setTestResult({
        success: false,
        error: err.message || "Network error",
      })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Mail className="w-6 h-6 text-indigo-600" />
            <span>Email & SMTP Integration</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Configure tenant-isolated outgoing SMTP credentials. Used for sending manual lead quotations and autonomous product brochure dispatches.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchEmailConfig}
          disabled={loading}
          className="inline-flex items-center space-x-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg shadow-2xs transition self-start cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-indigo-600" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {isSmtpLocked && (
        <div className="p-4 rounded-2xl bg-indigo-50/90 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-xl bg-indigo-600 text-white shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <p className="text-sm font-bold text-indigo-950">
                Custom Email &amp; SMTP Integration is locked in the 15-Day Free Trial
              </p>
              <p className="text-xs text-indigo-800 mt-0.5">
                Preview the SMTP setup layout below. Upgrade to the Professional Plan to configure custom mail credentials and send test dispatches.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setUpgradeModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs transition-colors shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Upgrade to Professional</span>
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Form: SMTP Configuration */}
        <div className="lg:col-span-2 space-y-4">
          <form onSubmit={handleSaveConfig} className="p-6 bg-white border border-slate-200 rounded-2xl shadow-2xs space-y-5 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <Server className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900">SMTP Server Configuration</h2>
              </div>
              <span className="inline-flex items-center space-x-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                <Shield className="w-3 h-3 text-emerald-600" />
                <span>AES-256-GCM Encrypted</span>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2 space-y-1">
                <label className="font-semibold text-slate-700 block">SMTP Host</label>
                <input
                  type="text"
                  value={formData.smtpHost}
                  onChange={(e) => setFormData({ ...formData, smtpHost: e.target.value })}
                  placeholder="e.g. smtp.gmail.com or smtp.sendgrid.net"
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-slate-700 block">Port</label>
                <input
                  type="number"
                  value={formData.smtpPort}
                  onChange={(e) => setFormData({ ...formData, smtpPort: e.target.value })}
                  placeholder="587"
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                />
              </div>
            </div>

            <div className="flex items-center space-x-2 pt-1">
              <input
                type="checkbox"
                id="smtp-secure-toggle"
                checked={formData.smtpSecure}
                onChange={(e) => setFormData({ ...formData, smtpSecure: e.target.checked })}
                className="w-4 h-4 rounded text-indigo-600 border-slate-300 focus:ring-indigo-500 cursor-pointer"
              />
              <label htmlFor="smtp-secure-toggle" className="text-xs text-slate-700 cursor-pointer select-none">
                Use SSL / TLS (recommended for port 465; leave unchecked for STARTTLS port 587)
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              <div className="space-y-1">
                <label className="font-semibold text-slate-700 block">SMTP Username</label>
                <input
                  type="text"
                  value={formData.smtpUser}
                  onChange={(e) => setFormData({ ...formData, smtpUser: e.target.value })}
                  placeholder="e.g. apikey or user@domain.com"
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-slate-700 block">
                    SMTP Password / API Key
                  </label>
                  {hasSavedPassword && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                      <span>Password Saved</span>
                    </span>
                  )}
                </div>
                <div className="relative">
                  <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-3" />
                  <input
                    type="password"
                    value={formData.smtpPassword}
                    onChange={(e) => setFormData({ ...formData, smtpPassword: e.target.value })}
                    placeholder={hasSavedPassword ? "•••••••• (Password stored securely)" : "Enter SMTP password or API token"}
                    className="w-full pl-8 pr-3 py-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                  />
                </div>
                {hasSavedPassword && (
                  <span className="text-[10px] text-slate-500 block">
                    Password Saved in AES-256-GCM vault. Leave blank to keep existing password.
                  </span>
                )}
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-4">
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-indigo-600" />
                <span>Sender Identity</span>
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="font-semibold text-slate-700 block">
                    Sender Display Name
                  </label>
                  <input
                    type="text"
                    value={formData.senderName}
                    onChange={(e) => setFormData({ ...formData, senderName: e.target.value })}
                    placeholder="e.g. Leads365 Sales Team"
                    className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-slate-700 block">
                    Sender Email Address <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="email"
                    required
                    value={formData.senderEmail}
                    onChange={(e) => setFormData({ ...formData, senderEmail: e.target.value })}
                    placeholder="e.g. sales@mycompany.com"
                    className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-slate-700 block">
                  Reply-To Email Address (Optional)
                </label>
                <input
                  type="email"
                  value={formData.replyToEmail}
                  onChange={(e) => setFormData({ ...formData, replyToEmail: e.target.value })}
                  placeholder="e.g. support@mycompany.com"
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-slate-100">
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="email-integration-active"
                  checked={formData.isActive}
                  onChange={(e) => setFormData({ ...formData, isActive: e.target.checked })}
                  className="w-4 h-4 rounded text-indigo-600 border-slate-300 focus:ring-indigo-500 cursor-pointer"
                />
                <label htmlFor="email-integration-active" className="text-xs font-semibold text-slate-700 cursor-pointer select-none">
                  Enable Outgoing Email Dispatches
                </label>
              </div>

              {isSmtpLocked ? (
                <button
                  type="button"
                  onClick={() => setUpgradeModalOpen(true)}
                  className="inline-flex items-center space-x-1.5 px-5 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg font-semibold shadow-2xs transition cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-amber-600" />
                  <span>Save Configuration</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center space-x-1.5 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer"
                >
                  {saving ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Saving Settings...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Save Configuration</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </form>
        </div>

        {/* Right Column: Connection Test & Security */}
        <div className="space-y-4">
          {/* Test Email Card */}
          <div className="p-5 bg-white border border-slate-200 rounded-2xl shadow-2xs space-y-4 text-xs">
            <div className="flex items-center space-x-2">
              <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
                <Send className="w-4 h-4" />
              </div>
              <h2 className="text-sm font-bold text-slate-900">Test SMTP Connection</h2>
            </div>
            <p className="text-slate-500 text-[11px] leading-relaxed">
              Dispatch a test email to verify that your SMTP credentials, host, and port connect properly.
            </p>

            <form onSubmit={handleTestConnection} className="space-y-3">
              <div className="space-y-1">
                <label className="font-semibold text-slate-700 block">Recipient Email</label>
                <input
                  type="email"
                  required
                  value={testEmail}
                  onChange={(e) => setTestEmail(e.target.value)}
                  placeholder="test@example.com"
                  className="w-full p-2.5 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-600 font-mono"
                />
              </div>

              {isSmtpLocked ? (
                <button
                  type="button"
                  onClick={() => setUpgradeModalOpen(true)}
                  className="w-full inline-flex items-center justify-center space-x-2 py-2 px-4 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg font-semibold shadow-2xs transition cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-amber-600" />
                  <span>Send Test Email</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={testing || !testEmail.trim()}
                  className="w-full inline-flex items-center justify-center space-x-2 py-2 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer"
                >
                  {testing ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Connecting & Dispatching...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>Send Test Email</span>
                    </>
                  )}
                </button>
              )}
            </form>

            {testResult && (
              <div className={`p-3.5 rounded-xl border space-y-1.5 ${
                testResult.success
                  ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                  : "bg-rose-50 border-rose-200 text-rose-900"
              }`}>
                <div className="flex items-center space-x-1.5 font-bold">
                  {testResult.success ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{testResult.success ? "Connection Verified!" : "Connection Failed"}</span>
                </div>
                <p className="text-[11px] leading-relaxed">
                  {testResult.message || testResult.error}
                </p>
                {testResult.messageId && (
                  <span className="text-[10px] font-mono block opacity-80">
                    Message ID: {testResult.messageId}
                  </span>
                )}
                {testResult.simulated && (
                  <span className="text-[10px] font-mono block opacity-80 text-amber-700">
                    [Simulated development fallback mode]
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Security & Multi-Tenant Isolation Info */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-2.5 text-xs text-slate-600">
            <div className="flex items-center space-x-1.5 text-slate-900 font-bold">
              <Shield className="w-4 h-4 text-indigo-600" />
              <span>Multi-Tenant Security Guarantee</span>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">
              Each tenant&apos;s SMTP credentials and outgoing emails are strictly isolated in the database. SMTP passwords are encrypted using AES-256-GCM authenticated cipher before persistence. No tenant can ever view or use another tenant&apos;s email configuration.
            </p>
          </div>
        </div>
      </div>
      <TrialUpgradeModal
        open={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        reason="Upgrade to the Professional Plan to configure custom Email & SMTP credentials and automated dispatches."
        targetPlan="Professional Plan"
      />
    </div>
  )
}
