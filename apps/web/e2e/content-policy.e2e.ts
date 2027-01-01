import { expect, test } from "@playwright/test"

import { blockedBy, openPractice, UP_DOWN } from "./support"

/**
 * The content policy (`server/headers.ts`) as it blocks. Every other test runs under it too, and
 * the shared `test` of `support.ts` fails with the first report. This one shows that a report
 * comes, from a page and from a worker, so that no report there means that nothing was blocked.
 */

/**
 * Builds code out of text. Says "ran", or the name of the error. It waits for a timer, because
 * the browser lets what a test itself runs in a page do what the policy forbids.
 */
const buildCode = (): Promise<string> =>
  new Promise((resolve) =>
    setTimeout(() => {
      try {
        resolve(String(new Function("return 'ran'")()))
      } catch (error) {
        resolve(error instanceof Error ? error.name : "unknown")
      }
    })
  )

test("neither a page nor its worker may build code out of text, and the browser reports it", async ({
  page,
}) => {
  const reports: string[] = []
  page.on("request", (request) => {
    const report = blockedBy(request)
    if (report !== null) reports.push(report)
  })
  const started = page.waitForEvent("worker")
  await openPractice(page, UP_DOWN)
  const worker = await started
  expect(reports).toEqual([])

  const answered = page.waitForResponse("**/api/session/csp")
  expect(await page.evaluate(buildCode)).toBe("EvalError")
  expect((await answered).status()).toBe(204)
  expect(reports).toHaveLength(1)
  expect(await worker.evaluate(buildCode)).toBe("EvalError")
  await expect.poll(() => reports.length).toBe(2)
  for (const report of reports) expect(report).toContain('"blocked-uri":"eval"')
})
