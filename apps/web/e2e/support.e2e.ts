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
