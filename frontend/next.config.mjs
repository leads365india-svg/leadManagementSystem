const defaultBackendUrl =
  process.env.NODE_ENV === "production"
    ? "https://leadmanagementsystem-ji6g.onrender.com"
    : "http://localhost:5000"
const rawApiUrl = (process.env.NEXT_PUBLIC_API_URL || "").trim().replace(/\/+$/, "")
const backendUrl = process.env.INTERNAL_BACKEND_URL
  ? process.env.INTERNAL_BACKEND_URL.trim().replace(/\/+$/, "")
  : (rawApiUrl ? rawApiUrl.replace(/\/api\/?$/, "") : defaultBackendUrl)

const nextConfig = {
  devIndicators: false,
  deploymentId: process.env.VERCEL_GIT_COMMIT_SHA || process.env.RENDER_GIT_COMMIT || undefined,
  eslint: {
    ignoreDuringBuilds: true,
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "www.leads365.in",
        pathname: "/assets/images/**",
      },
    ],
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "date-fns", "recharts"],
  },
  webpack: (config, { dev, isServer }) => {
    if (!isServer) {
      config.output.chunkLoadTimeout = 60000
    }
    if (dev) {
      config.watchOptions = {
        poll: false,
        aggregateTimeout: 300,
        ignored: /node_modules|\.git|\.next/,
      }
    }
    return config
  },
  onDemandEntries: {
    maxInactiveAge: 120 * 1000,
    pagesBufferLength: 8,
  },
  async rewrites() {
    return [
      {
        source: '/api/calls/:callId/recording',
        destination: `${backendUrl}/api/calls/:callId/recording`,
      },
      {
        source: '/api/mobile/v1/:path*',
        destination: `${backendUrl}/api/mobile/v1/:path*`,
      },
      {
        source: '/uploads/recordings/:tenantId/:fileName',
        destination: `${backendUrl}/uploads/recordings/:tenantId/:fileName`,
      },
    ]
  },
}

export default nextConfig

