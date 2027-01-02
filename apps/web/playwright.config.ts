import { defineConfig, devices } from "@playwright/test"

import {
  addressOf,
  ALONE_PORT,
  BARE_PORT,
  FRONTEND_DIR,
  FRONTEND_PORT,
  LOCKED_PORT,
  MADE_UP_KEY,
  MADE_UP_TOKEN,
  NO_KEY_PORT,
  NO_LOCK,
  NOBODY,
  NOT_ON_VERCEL,
  PORT,
  withoutTheShell,
} from "./e2e/servers"

/**
 * Tests in a real browser, on the production build. None needs a
 * key. Most run the app in practice mode, which needs no network. The others read
 * Kalshi's public API through the server.
 *
 *   pnpm --filter web e2e
 *
 * The tests always build and start their own servers, so they never run
 * against another build. Only .github/workflows/ci.yml sets E2E_BUILT: it has built the app
 * in the step before. If the port is taken, set E2E_PORT to a free one. The
 * other five take the next five ports, or the ones that `e2e/servers.ts` names.
 */
const next = "node_modules/.bin/next"
const build = process.env.E2E_BUILT ? "" : `${next} build && `

/** Set by `e2e/part.mjs` for a part that has no test of `e2e/frontend.e2e.ts`: it saves a build. */
const isWithFrontend = !process.env.E2E_NO_FRONTEND

/**
 * What all servers have in common. They start one after the other. Both builds block what the
 * content policy does not list (`server/headers.ts`), so a page that needs more fails its test here.
 */
const server = (port: number, env: Record<string, string>) => ({
  url: addressOf(port),
  timeout: 240_000,
  reuseExistingServer: false,
  env: { ...withoutTheShell(process.env), CONTENT_POLICY: "block", ...env },
})

/** All that a frontend has: the key, and no place to keep or read anything. */
const FRONTEND = {
  E2E_FRONTEND_DIR: FRONTEND_DIR,
  OWNER_ACCESS_KEY: MADE_UP_KEY,
  ...NOT_ON_VERCEL,
}

export default defineConfig({
  testDir: "./e2e",
  // Not *.test.ts: those are the unit tests.
  testMatch: "**/*.e2e.ts",
  outputDir: "./test-results",
  fullyParallel: true,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: addressOf(PORT),
    // What a failed test did: every step with the page as it was, and a picture of the end. A film
    // of the page as well takes a quarter of the processor time of every test, also in those that pass.
    trace: { mode: "retain-on-failure", screenshots: false },
    screenshot: "only-on-failure",
    // Its own test allows it: see `e2e/offline.e2e.ts`.
    serviceWorkers: "block",
    // The browser in CI rounds the width of every letter, and one on another machine may not.
    // The same line then has another width, and a page that fits here is too wide in CI. So all
    // of them round.
    launchOptions: { args: ["--font-render-hinting=full"] },
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: [
    {
      ...server(PORT, {
        // Lets a test ask for made-up records by name: see `app/journal/sources.ts`.
        KTRADER_SAMPLE_RECORDS: "1",
        // No key, and the lock taken off: the tests of the pages need no sign-in.
        ...NO_LOCK,
      }),
      command: `${build}${next} start -p ${PORT}`,
    },
    {
      // The same build behind the owner lock: see `e2e/lock.e2e.ts`.
      ...server(LOCKED_PORT, {
        KTRADER_SAMPLE_RECORDS: "1",
        OWNER_ACCESS_KEY: MADE_UP_KEY,
        AGENT_ACCESS_TOKEN: MADE_UP_TOKEN,
        VERCEL: "",
      }),
      // Longer than the frontend holds its connections. Otherwise one ends while a request is on its way.
      command: `${next} start -p ${LOCKED_PORT} --keepAliveTimeout 75000`,
    },
    {
      // As on Vercel when the key was forgotten: locked for everybody.
      ...server(NO_KEY_PORT, { OWNER_ACCESS_KEY: "", VERCEL: "1" }),
      command: `${next} start -p ${NO_KEY_PORT}`,
    },
    {
      // As on any other host when the key was forgotten: no key, no sign of Vercel, no switch.
      ...server(BARE_PORT, {
        OWNER_ACCESS_KEY: "",
        OWNER_LOCK: "",
        ...NOT_ON_VERCEL,
      }),
      command: `${next} start -p ${BARE_PORT}`,
    },
    ...(isWithFrontend
      ? [
          {
            // A frontend in front of the locked server: see `e2e/frontend.e2e.ts`.
            ...server(FRONTEND_PORT, {
              ...FRONTEND,
              BACKEND_URL: addressOf(LOCKED_PORT),
            }),
            command: `${next} build && ${next} start -p ${FRONTEND_PORT}`,
          },
          {
            ...server(ALONE_PORT, { ...FRONTEND, BACKEND_URL: NOBODY }),
            command: `${next} start -p ${ALONE_PORT}`,
          },
        ]
      : []),
  ],
})
