import { cache } from "react"
import { headers } from "next/headers"
import { Inter } from "next/font/google"
import Script from "next/script"
import "./globals.css"
import Header, { CrmMainWrapper, CrmShellProvider } from "@/components/header"
import Footer from "@/components/footer"
import { Toaster } from "react-hot-toast"
import { AuthProvider } from "@/lib/auth-context"
import { BrandingProvider } from "@/lib/branding-context"
import AuthGuard from "@/components/auth-guard"
import { buildMetadataIcons, fetchDomainBrandingServer } from "@/lib/server-branding"

const inter = Inter({ subsets: ["latin"] })

const getCachedLayoutBranding = cache(async (rawHost) => {
  return fetchDomainBrandingServer(rawHost, 2000)
})

export async function generateMetadata() {
  const headerList = await headers()
  const rawHost =
    headerList.get("x-forwarded-host") ||
    headerList.get("host") ||
    ""

  const { branding } = await getCachedLayoutBranding(rawHost)
  const isWhiteLabel = Boolean(branding?.isWhiteLabel)
  const brandTitle = isWhiteLabel
    ? branding.browserPageTitle || branding.displayName || branding.companyName || ""
    : ""

  return {
    title: brandTitle || "LeadFlow - Lead Management System",
    description:
      isWhiteLabel && brandTitle
        ? `${brandTitle} CRM Workspace`
        : "Streamline your sales process with comprehensive lead tracking and management",
    icons: buildMetadataIcons(branding),
  }
}

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.className} min-h-screen flex flex-col bg-slate-50 text-slate-800 antialiased max-w-full overflow-x-hidden`}>
        <Script id="chunk-error-recovery" strategy="beforeInteractive">
          {`
            if (typeof window !== 'undefined') {
              var autoReloadOnChunkError = function() {
                try {
                  var k = '__chunk_retry_ts';
                  var last = sessionStorage.getItem(k);
                  var now = Date.now();
                  if (!last || now - parseInt(last, 10) > 4000) {
                    sessionStorage.setItem(k, now.toString());
                    window.location.reload();
                  }
                } catch(err) {
                  window.location.reload();
                }
              };
              window.addEventListener('unhandledrejection', function(event) {
                var reason = event && event.reason;
                var msg = ((reason && (reason.message || reason.name)) || '') + '';
                if (msg.indexOf('ChunkLoadError') !== -1 || msg.indexOf('Loading chunk') !== -1 || msg.indexOf('timeout') !== -1) {
                  if (event.preventDefault) event.preventDefault();
                  autoReloadOnChunkError();
                }
              });
              window.addEventListener('error', function(e) {
                var msg = (e && (e.message || (e.error && (e.error.message || e.error.name)))) || '';
                var target = e && e.target;
                var isChunkScript = target && target.tagName === 'SCRIPT' && target.src && target.src.indexOf('/_next/static/chunks/') !== -1;
                if (msg.indexOf('ChunkLoadError') !== -1 || msg.indexOf('Loading chunk') !== -1 || isChunkScript) {
                  autoReloadOnChunkError();
                }
              }, true);
            }
          `}
        </Script>
        <AuthProvider>
          <BrandingProvider>
            <CrmShellProvider>
              <Header />
              <CrmMainWrapper>
                <AuthGuard>{children}</AuthGuard>
              </CrmMainWrapper>
              <Footer />
            </CrmShellProvider>
          </BrandingProvider>
        </AuthProvider>
        <Toaster
          position="bottom-right"
          containerClassName="!bottom-20 lg:!bottom-4"
          toastOptions={{
            duration: 4000,
            style: {
              background: "#1e293b",
              color: "#fff",
              borderRadius: "12px",
              padding: "12px 16px",
              fontSize: "13px",
              fontWeight: 500,
              boxShadow: "0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)",
            },
            success: {
              iconTheme: {
                primary: "#10b981",
                secondary: "#fff",
              },
            },
            error: {
              iconTheme: {
                primary: "#ef4444",
                secondary: "#fff",
              },
            },
          }}
        />
      </body>
    </html>
  )
}
