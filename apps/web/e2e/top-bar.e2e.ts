import { expect } from "@playwright/test"
import type { BrowserContext, Page } from "@playwright/test"

import type { BotScene } from "./bot-samples"
import {
  accessibilityProblems,
  openPractice,
  seen,
  statusBar,
  test,
} from "./support"

/**
 * The bar at the top of every page: the likely result of the open 15-minute
 * contract, whether the bot's rule would buy now, and what both accounts are
 * worth. The market and the bots are made up.
 */
const CALL = /^(YES|NO) (>?\d{2,3}(\.\d)?)%$/
const PAGES = [
  "/",
  "/levels",
  "/flow",
  "/markets",
  "/strategies",
  "/backtest",
  "/bot",
  "/news",
  "/journal",
  "/lab",
]

async function ask(context: BrowserContext, scene: BotScene): Promise<void> {
  const { baseURL } = test.info().project.use
  if (!baseURL) throw new Error("The tests need a base URL.")
  await context.addCookies([
    { name: "ktrader-sample", value: `bot-${scene}`, url: baseURL },
  ])
}

const call = (page: Page) => statusBar(page).getByText(CALL)
const account = (page: Page, name: "Real-money" | "Paper") =>
  statusBar(page).getByRole("link", { name: new RegExp(`^${name} account`) })

test("every page says which side is more likely, and with what chance", async ({
  page,
}) => {
  test.slow()
  for (const path of PAGES) {
    await openPractice(page, path)
    await expect(call(page), path).toBeVisible()
    const [, , chance] = CALL.exec(await call(page).innerText()) ?? []
    // It names the side that is more likely.
    expect(Number(chance?.replace(">", "")), path).toBeGreaterThanOrEqual(50)
    await expect(
      statusBar(page).getByText(/^(No buy|Buy (YES|NO) [\d.]+¢)/),
      path
    ).toBeVisible()
    // Made-up prices have nothing to do with the accounts.
    await expect(
      statusBar(page).getByRole("list", { name: "Accounts" })
    ).toHaveCount(0)
  }
})

test("the call stays for three seconds, while Bitcoin's price goes on", async ({
  page,
}) => {
  await openPractice(page, "/")
  await expect(call(page)).toBeVisible()
  const times = await statusBar(page).evaluate(async (bar) => {
    const words = () =>
      [...bar.querySelectorAll("p")].find((p) =>
        /chance that/.test(p.innerText)
      )?.innerText ?? ""
    const changes: number[] = []
    let before = words()
    const until = performance.now() + 20_000
    while (performance.now() < until && changes.length < 4) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      if (words() !== before) changes.push(performance.now())
      before = words()
    }
    return changes
  })
  expect(times.length).toBeGreaterThan(1)
  const gaps = times.slice(1).map((time, i) => time - (times[i] ?? 0))
  // A little less than three seconds between two looks of this test.
  expect(Math.min(...gaps)).toBeGreaterThan(2_800)
})

test("both accounts are there on every page and lead to their bot", async ({
  page,
  context,
}) => {
  await ask(context, "ready")
  await page.goto("/flow")
  await expect(account(page, "Real-money")).toContainText("$412.38")
  // No bot on paper has reported yet.
  await expect(account(page, "Paper")).toContainText("not known yet")
  await account(page, "Real-money").click()
  await expect(page).toHaveURL(/\/bot$/)
  await expect(account(page, "Real-money")).toContainText("$412.38")
  await account(page, "Paper").click()
  await expect(page).toHaveURL(/\/bot\?side=paper$/)
})

test("a bot that has gone quiet leaves its last total with the time of it", async ({
  page,
  context,
}) => {
  await ask(context, "silent")
  await page.goto("/flow")
  await expect(account(page, "Paper")).toContainText(
    /\$[\d,]+\.\d{2}\s*at \d{1,2}:\d{2} [AP]M/
  )
})

test("a bot without a key has no total to show", async ({ page, context }) => {
  await ask(context, "nokey")
  await page.goto("/flow")
  await expect(account(page, "Real-money")).toContainText("not known yet")
})

test("the bar holds everything without cutting any of it off", async ({
  page,
}) => {
  await openPractice(page, "/kit/now")
  const bar = seen(page.getByRole("main")).locator("header").first()
  await expect(bar).toContainText("$212.40")
  await expect(bar).toContainText("$1,036.72")
  await expect(bar).toContainText(/Buy (YES|NO) \d+¢/)
  const { project } = test.info()
  const widths =
    project.name === "phone" ? [360, 412] : [768, 1024, 1280, 1440, 1536, 1920]
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 })
    const over = await bar.evaluate((header) => {
      const edge = header.getBoundingClientRect().right
      return [...header.querySelectorAll("*")]
        .filter((one) => !one.closest(".sr-only"))
        .filter((one) => one.getBoundingClientRect().right > edge + 1)
        .map((one) => one.textContent)
    })
    expect(over, `${width} pixels wide`).toEqual([])
    // Nor does one part lie over another.
    const parts = await bar
      .locator("p, a, li")
      .filter({ visible: true })
      .evaluateAll((all) =>
        all
          .filter((one) => !one.querySelector("p, a, li"))
          .map((one) => one.getBoundingClientRect())
          .filter(({ width }) => width > 1)
          .map(({ left, right, top, bottom }) => ({
            left,
            right,
            middle: (top + bottom) / 2,
          }))
      )
    for (const one of parts)
      for (const other of parts)
        if (one !== other && Math.abs(one.middle - other.middle) < 12)
          expect(
            one.right <= other.left + 1 || other.right <= one.left + 1,
            `${width} pixels wide: parts do not overlap`
          ).toBe(true)
    await bar.screenshot({
      path: `test-results/screens/${project.name}/top-bar-${width}.png`,
    })
  }
  expect(await accessibilityProblems(page)).toEqual([])
})
