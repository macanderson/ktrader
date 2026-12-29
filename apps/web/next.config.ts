import type { NextConfig } from "next"

import { SECURITY_HEADERS } from "./server/headers"

const nextConfig: NextConfig = {
  // Static shell first, live islands streamed in (Partial Prerendering).
  cacheComponents: true,
  partialPrefetching: true,
  // Automatic memoisation. The Rust port runs inside Turbopack, so no Babel
  // plugin is needed.
  reactCompiler: true,
  experimental: {
    turbopackRustReactCompiler: true,
  },
  typedRoutes: true,
  headers: async () => [
    // Every page, every address under /api and every file.
    { source: "/:path*", headers: [...SECURITY_HEADERS] },
    // A browser must always ask for the newest service worker, never a kept copy.
    {
      source: "/sw.js",
      headers: [
        {
          key: "Cache-Control",
          value: "no-cache, no-store, must-revalidate",
        },
      ],
    },
  ],
}

export default nextConfig
