import { defineConfig, devices } from "@playwright/test"

/**
 * Tests in a real browser, on the production build. They run the app in
 * practice mode, so they need no key and no network.
 *
 *   pnpm --filter web e2e
 *
 * The tests always build and start their own server, so they never run against
 * another build. If the port is taken, set E2E_PORT to a free one.
 */
const PORT = Number(process.env.E2E_PORT ?? 3210)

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
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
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
  webServer: {
    command: `node_modules/.bin/next build && node_modules/.bin/next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    timeout: 240_000,
    reuseExistingServer: false,
    // Lets a test ask for made-up records by name: see `app/journal/sources.ts`.
    env: { KTRADER_SAMPLE_RECORDS: "1" },
  },
})
