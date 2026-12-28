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
}

export default nextConfig
