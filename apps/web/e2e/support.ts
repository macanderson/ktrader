import AxeBuilder from "@axe-core/playwright"
import { expect, test as base } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

/** The pages that show live data, as the navigation names them. */
export const PAGES = [
  { name: "Now", path: "/", loading: "Loading prices" },
  { name: "Markets", path: "/markets", loading: "Loading contracts" },
  { name: "Levels", path: "/levels", loading: "Loading prices" },
  { name: "Flow", path: "/flow", loading: "Loading trades" },
] as const
export type LivePage = (typeof PAGES)[number]

export const SCHEMES = ["light", "dark"] as const

/**
 * Every test fails when the browser logged an error, a script threw, or a
 * request failed or was answered with an error.
 */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on("console", (message) => {
        if (message.type() === "error")
          problems.push(`console: ${message.text()}`)
      })
      page.on("pageerror", (error) => problems.push(`script: ${error.message}`))
      page.on("requestfailed", (request) => {
        const error = request.failure()?.errorText ?? ""
        // Next.js cancels the rest of a page answer that it no longer needs.
        if (
          error === "net::ERR_ABORTED" &&
          new URL(request.url()).searchParams.has("_rsc")
        )
          return
        problems.push(`request failed: ${request.url()} ${error}`)
      })
      page.on("response", (response) => {
        if (response.status() >= 400)
          problems.push(`${response.status()}: ${response.url()}`)
      })
      await use(problems)
      expect(problems, "errors in the browser").toEqual([])
    },
    { auto: true },
  ],
})

/** Kept pages stay in the document, hidden, after moving on. Only what can be seen counts. */
export const seen = (locator: Locator): Locator =>
  locator.filter({ visible: true })

/** The bar at the top of every page. */
export const statusBar = (page: Page): Locator =>
  seen(page.getByRole("banner")).first()

/** Bitcoin's price in the status bar, for example "$49,228.67". */
export const bitcoin = (page: Page): Locator =>
  statusBar(page).getByText(/^\$\d{1,3}(,\d{3})*\.\d{2}$/)

/** Opens a page on the made-up market and waits until its numbers are there. */
export async function openPractice(page: Page, path: string): Promise<void> {
  await page.goto(`${path}?practice`)
  await expectLive(page)
}

/** The page has left the connecting state and says that its prices are made up. */
export async function expectLive(page: Page): Promise<void> {
  await expect(statusBar(page).getByText("Practice mode.")).toBeVisible()
  await expect(bitcoin(page)).toBeVisible()
  await expect(statusBar(page).getByText("Connecting")).toHaveCount(0)
  // The placeholders of every page are marked as a status.
  await expect(seen(page.getByRole("main").getByRole("status"))).toHaveCount(0)
}

/** Everything the page says, without the clocks: those change by themselves. */
export const wordsOf = (page: Page): Promise<string> =>
  seen(page.getByRole("main")).evaluate((main) => {
    const copy = main.cloneNode(true) as HTMLElement
    for (const clock of copy.querySelectorAll("[role=timer]")) clock.remove()
    return copy.innerText ?? copy.textContent ?? ""
  })

/**
 * What the accessibility checker finds wrong, one line each. Empty when all is well.
 *
 * Transitions are off while it looks. A new call fades a button from one colour to
 * another, and in the middle of that the checker would measure a colour that is
 * there for a few frames only. Without the fade it measures the colours that stay.
 */
export async function accessibilityProblems(page: Page): Promise<string[]> {
  const still = await page.evaluateHandle(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync("*, ::before, ::after { transition: none !important }")
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    return sheet
  })
  const { violations } = await new AxeBuilder({ page }).analyze()
  await still.evaluate((sheet) => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (each) => each !== sheet
    )
  })
  return violations.flatMap(({ id, help, nodes }) =>
    nodes.map(
      ({ target, failureSummary }) =>
        `${id} (${help}) at ${target.join(" ")}: ${failureSummary ?? ""}`
    )
  )
}
