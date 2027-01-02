import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { expect } from "@playwright/test"

import { accessibilityProblems, test } from "./support"

const PAGE = `<!doctype html><html lang="en"><head><title>Here</title></head>
  <body><main><h1>Here</h1></main></body></html>`

/** Takes the title away in the moment in which the checker starts, `back` ms long. */
async function losesItsTitle(back: number | null): Promise<void> {
  await new Promise<void>((done) => {
    const watch = setInterval(() => {
      if (!("axe" in window)) return
      clearInterval(watch)
      document.title = ""
      if (back !== null) setTimeout(() => (document.title = "Here"), back)
      done()
    }, 1)
  })
}

test.describe("The check of a page", () => {
  test("looks again when the title was away only while it ran", async ({
    page,
  }) => {
    await page.setContent(PAGE)
    const lost = page.evaluate(losesItsTitle, 2_000)
    expect(await accessibilityProblems(page)).toEqual([])
    await lost
  })

  test("fails for a page that does not get its title back", async ({
    page,
  }) => {
    await page.setContent(PAGE)
    const lost = page.evaluate(losesItsTitle, null)
    await expect(accessibilityProblems(page)).rejects.toThrow("toHaveTitle")
    await lost
  })
})

test("a request that ends with its page is no fault, and one that the page drops is", async ({
  page,
  problems,
}) => {
  // Answers everything but `/open`, which stays open until the browser ends it. `/slow` waits for `/late`.
  let answerSlow = (): void => undefined
  const server = createServer(({ url }, answer) => {
    answer.writeHead(200, { "content-type": "text/html" })
    if (url === "/open" || url === "/late") answer.write("more follows")
    else if (url === "/slow") answerSlow = () => void answer.end(PAGE)
    else answer.end(PAGE)
    if (url === "/late") answerSlow()
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await page.goto(origin)
    await page.evaluate(async () => void (await fetch("/open")))
    await page.reload()
    // The old document changes its address and begins a request while the next one is on its way.
    await page.evaluate(() => {
      addEventListener("beforeunload", () =>
        setTimeout(() => {
          history.replaceState(null, "", "/moved")
          void fetch("/late")
        }, 100)
      )
    })
    await page.goto(`${origin}/slow`)
    await page.evaluate(async () => {
      const control = new AbortController()
      await fetch("/open", { signal: control.signal })
      control.abort()
    })
    await expect
      .poll(() => problems)
      .toEqual([`request failed: ${origin}/open net::ERR_ABORTED`])
    problems.length = 0
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
