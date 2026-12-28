import type { NextConfig } from "next"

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
  // A browser must always ask for the newest service worker, never a kept copy.
  headers: async () => [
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
