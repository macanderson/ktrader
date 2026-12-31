import { defineConfig, devices } from "@playwright/test"

import {
  addressOf,
  BARE_PORT,
  LOCKED_PORT,
  MADE_UP_KEY,
  NO_KEY_PORT,
  NO_LOCK,
  NOT_ON_VERCEL,
  PORT,
} from "./e2e/servers"

/**
 * Tests in a real browser, on the production build. None needs a
 * key. Most run the app in practice mode, which needs no network. The others read
 * Kalshi's public API through the server.
 *
 *   pnpm --filter web e2e
 *
 * The tests always build and start their own servers, so they never run
 * against another build. If the port is taken, set E2E_PORT to a free one. The
 * three servers for the owner lock take the next three ports, or
 * E2E_LOCKED_PORT, E2E_NO_KEY_PORT and E2E_BARE_PORT.
 */
const next = "node_modules/.bin/next"

/** What all four servers have in common. They start one after the other. */
const server = (port: number, env: Record<string, string>) => ({
  url: addressOf(port),
  timeout: 240_000,
  reuseExistingServer: false,
  env,
})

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
    trace: "retain-on-failure",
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
      command: `${next} build && ${next} start -p ${PORT}`,
    },
    {
      // The same build behind the owner lock: see `e2e/lock.e2e.ts`.
      ...server(LOCKED_PORT, {
        KTRADER_SAMPLE_RECORDS: "1",
        OWNER_ACCESS_KEY: MADE_UP_KEY,
        VERCEL: "",
      }),
      command: `${next} start -p ${LOCKED_PORT}`,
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
  ],
})
