import { expect } from "@playwright/test"

import { addressOf, LOCKED_PORT, MADE_UP_KEY } from "./servers"
import { openPractice, UP_DOWN, watched as test } from "./support"

/**
 * The content policy (`server/headers.ts`) as it blocks. Every other test runs under it too, and
 * fails with the first report (`watched` in `support.ts`). These show that a report comes, from a
 * page and from a worker, so that no report there means that nothing was blocked. Each takes the
 * reports it asked for out of `blocked`.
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
  blocked,
}) => {
  const started = page.waitForEvent("worker")
  await openPractice(page, UP_DOWN)
  const worker = await started
  expect(blocked).toEqual([])

  const answered = page.waitForResponse("**/api/session/csp")
  expect(await page.evaluate(buildCode)).toBe("EvalError")
  expect((await answered).status()).toBe(204)
  expect(blocked).toHaveLength(1)
  expect(await worker.evaluate(buildCode)).toBe("EvalError")
  await expect.poll(() => blocked.length).toBe(2)
  for (const report of blocked.splice(0))
    expect(report).toContain('"blocked-uri":"eval"')
})

test.describe("behind the lock", () => {
  test.use({ baseURL: addressOf(LOCKED_PORT) })

  test("an image of another site on the sign-in page is stopped, and the test hears of it", async ({
    page,
    context,
    blocked,
  }) => {
    await page.goto("/sign-in")
    // In a second page of the test, which counts as the first does.
    const second = await context.newPage()
    await second.goto("/sign-in")
    for (const one of [page, second])
      await one.evaluate(() => {
        new Image().src = "https://images.example/logo.png"
      })
    await expect.poll(() => blocked.length).toBe(2)
    for (const report of blocked.splice(0)) {
      expect(report).toContain('"effective-directive":"img-src"')
      expect(report).toContain("https://images.example/logo.png")
    }
  })

  test("the worker of a page with real prices may open the sockets of both exchanges", async ({
    page,
    blocked,
  }) => {
    const signedIn = await page.request.post("/api/session", {
      data: { key: MADE_UP_KEY },
    })
    expect(signedIn.ok()).toBe(true)
    const started = page.waitForEvent("worker")
    // `worker/live-source.ts` opens the sockets right after it asks for this.
    const stream = page.waitForRequest("**/api/stream")
    await page.goto("/flow")
    await stream
    // Reports come in order, so one of a socket would stand before this one.
    expect(await (await started).evaluate(buildCode)).toBe("EvalError")
    await expect.poll(() => blocked.length).toBeGreaterThan(0)
    const reports = blocked.splice(0)
    expect(reports).toHaveLength(1)
    expect(reports[0]).toContain('"blocked-uri":"eval"')
  })
})
