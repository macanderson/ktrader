import type { NextConfig } from "next"

import { backendAddress } from "./lib/backend/address"
import { FRAME_HEADERS, SECURITY_HEADERS } from "./server/headers"

/** Null unless this build is a frontend. A wrong `BACKEND_URL` ends the build here. */
const backend = backendAddress()

const nextConfig: NextConfig = {
  // The browser tests build a frontend next to the ordinary build: see `playwright.config.ts`.
  distDir: process.env.E2E_FRONTEND_DIR || ".next",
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
  // Half of a build is the check of the types. The parts of the browser tests leave it out: the
  // same run of CI has it in "web#typecheck" and in "web#build". Every other build has it.
  typescript: { ignoreBuildErrors: process.env.E2E_NO_TYPES === "1" },
  // For good: bookmarks and old records of the agents name the addresses that research had
  // before the Lab was its one home. The query goes along by itself.
  redirects: async () => [
    {
      source: "/research",
      destination: "/lab/experiments",
      permanent: true,
    },
    {
      source: "/research/changes",
      destination: "/lab/changes",
      permanent: true,
    },
    {
      source: "/research/experiments/:id",
      destination: "/lab/experiments/:id",
      permanent: true,
    },
  ],
  headers: async () => [
    // Every page, every address under /api and every file.
    { source: "/:path*", headers: [...SECURITY_HEADERS] },
    // Every page. An answer of /api can have a policy of its own: the picture of a report.
    ...(FRAME_HEADERS.length === 0
      ? []
      : [{ source: "/((?!api/).*)", headers: [...FRAME_HEADERS] }]),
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
    // Vercel keeps answers that it passes on, unless it is told not to:
    // https://vercel.com/docs/routing/rewrites#disabling-caching-for-rewrites-to-external-origins
    ...(backend === null
      ? []
      : [
          {
            source: "/api/:path*",
            headers: [{ key: "x-vercel-enable-rewrite-caching", value: "0" }],
          },
        ]),
  ],
  // Before the files, because this build has every route under /api itself. `proxy.ts`
  // comes earlier still: it turns strangers and the scheduled jobs away.
  rewrites: async () => ({
    beforeFiles:
      backend === null
        ? []
        : [{ source: "/api/:path*", destination: `${backend}/api/:path*` }],
  }),
}

export default nextConfig
