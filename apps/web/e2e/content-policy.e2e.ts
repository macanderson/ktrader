import { expect, test } from "@playwright/test"
import type { Page, Worker } from "@playwright/test"

import { LEVELS, openPractice, UP_DOWN } from "./support"

/**
 * The content policy (`server/headers.ts`) as it blocks. Every other test runs under it too, and
 * the shared `test` of `support.ts` fails when the browser logs that something was blocked.
 * What a library catches by itself, as zod does, shows only here: in the reports.
 */

/** Builds code out of text. Says "ran", or the name of the error. */
const buildCode = (): string => {
  try {
    return String(new Function("return 'ran'")())
  } catch (error) {
    return error instanceof Error ? error.name : "unknown"
  }
}

/** What the browser reports as blocked from now on, one line each. */
function reportsOf(page: Page): string[] {
  const reports: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/session/csp")
      reports.push(request.postData() ?? "")
  })
  return reports
}

test("neither a page nor its worker may build code out of text, and the browser reports it", async ({
  page,
}) => {
  const started = page.waitForEvent("worker")
  await openPractice(page, UP_DOWN)
  const worker: Worker = await started

  const answered = page.waitForResponse("**/api/session/csp")
  expect(await page.evaluate(buildCode)).toBe("EvalError")
  expect((await answered).status()).toBe(204)
  expect(await worker.evaluate(buildCode)).toBe("EvalError")
})

test("no page needs anything that the policy does not list", async ({
  page,
}) => {
  const reports = reportsOf(page)
  for (const path of [UP_DOWN, LEVELS, "/flow", "/news"])
    await openPractice(page, path)
  for (const path of [
    "/",
    "/markets",
    "/bots",
    "/bot",
    "/strategies",
    "/backtest",
    "/journal",
    "/lab",
    "/research",
    "/shepherd",
    "/settings/alerts",
    "/sign-in",
  ])
    await page.goto(`${path}?practice`, { waitUntil: "load" })
  expect(reports).toEqual([])
})
