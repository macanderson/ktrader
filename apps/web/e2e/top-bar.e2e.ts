import { expect } from "@playwright/test"
import type { BrowserContext, Page } from "@playwright/test"

import type { BotScene } from "./bot-samples"
import {
  accessibilityProblems,
  bitcoin,
  LEVELS,
  openPractice,
  openPracticeAt,
  seen,
  statusBar,
  test,
  UP_DOWN,
} from "./support"

/**
 * The bar at the top of every page: what both accounts are worth, and on the pages about
 * Bitcoin's open 15-minute contract its likely result and whether the bot's rule would buy
 * now. The market and the bots are made up.
 */
const CALL = /^(YES|NO) (>?\d{2,3}(\.\d)?)%$/
/** About the open 15-minute contract. */
const WITH_CALL = [UP_DOWN, "/flow"]
/** About all asset classes, or about another contract. */
const WITHOUT_CALL = [
  "/",
  "/markets",
  LEVELS,
  "/markets/eth-updown-15",
  "/strategies",
  "/bots",
  "/bot",
  "/journal",
]

async function ask(context: BrowserContext, scene: BotScene): Promise<void> {
  const { baseURL } = test.info().project.use
  if (!baseURL) throw new Error("The tests need a base URL.")
  await context.addCookies([
    { name: "ktrader-sample", value: `bot-${scene}`, url: baseURL },
  ])
}

/** Early enough in a window that the chance still moves. */
const MID_WINDOW = Date.parse("2027-01-05T15:04:00Z")

/** Waits until two more pictures of the market have reached the page. */
async function afterNewPrices(page: Page): Promise<void> {
  for (let i = 0; i < 2; i++) {
    const price = await bitcoin(page).innerText()
    await expect(bitcoin(page)).not.toHaveText(price)
  }
}

const call = (page: Page) => statusBar(page).getByText(CALL)
const account = (page: Page, name: "Real-money" | "Paper") =>
  statusBar(page).getByRole("link", { name: new RegExp(`^${name} account`) })

test("the pages about the 15-minute contract say which side is more likely, and with what chance", async ({
  page,
}) => {
  for (const path of WITH_CALL) {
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

test("no other page speaks of the 15-minute contract up here", async ({
  page,
}) => {
  test.slow()
  for (const path of WITHOUT_CALL) {
    await openPractice(page, path)
    await expect(call(page), path).toHaveCount(0)
    await expect(statusBar(page).getByRole("timer"), path).toHaveCount(0)
  }
})

test("every page has the main coins with their price, prediction and quote", async ({
  page,
  context,
}) => {
  await ask(context, "running")
  for (const path of ["/", "/bot", "/strategies"]) {
    await page.goto(path)
    const coins = statusBar(page).getByRole("list", { name: "Coins" })
    await expect(coins.getByRole("listitem"), path).toHaveCount(4)
    const ether = coins.getByRole("link", { name: /^ETH/ })
    await expect(ether).toContainText("$1,500.00")
    await expect(ether).toContainText("DOWN 62%")
    await expect(ether).toContainText("at 58¢")
    await expect(ether).toHaveAttribute("href", "/markets/eth-updown-15")
    await expect(coins.getByRole("link", { name: /^SOL/ })).toContainText(
      "UP at 52¢"
    )
  }
  expect(await accessibilityProblems(page)).toEqual([])
  // The line scrolls by itself and never makes the page wider.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true)
  await page.screenshot({
    path: `test-results/screens/${test.info().project.name}/top-bar-coins.png`,
  })
})

test("the call stays for three seconds, while Bitcoin's price goes on", async ({
  page,
}) => {
  await openPracticeAt(page, UP_DOWN, MID_WINDOW)
  // From here on time only passes for the page when the test says so. The market goes on.
  await page.evaluate(() => {
    const began = performance.now()
    let passed = 0
    performance.now = () => began + passed
    window.addEventListener("pass", (event) => {
      passed += (event as CustomEvent<number>).detail
    })
  })
  const pass = (ms: number) =>
    page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent("pass", { detail }))
    }, ms)
  // The page below shows the same chance without holding it.
  const newest = seen(page.getByRole("main").getByText(/^[\d.]+% likely$/))
  const chance = async (): Promise<string> =>
    CALL.exec(await call(page).innerText())?.[2] ?? ""

  // One picture may still have been on its way when the time stopped.
  await pass(3_000)
  await afterNewPrices(page)
  const held = await chance()
  await expect(newest).not.toHaveText(`${held}% likely`, { timeout: 20_000 })
  expect(await chance()).toBe(held)

  await pass(2_999)
  await afterNewPrices(page)
  expect(await chance()).toBe(held)

  await expect(async () => {
    await pass(3_000)
    await afterNewPrices(page)
    expect(await chance()).not.toBe(held)
  }).toPass()
})

test("both accounts lead to their bot, whose page says itself what it is worth", async ({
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
  await expect(seen(page.getByRole("main"))).toContainText("$412.38")
  await expect(account(page, "Real-money")).toHaveCount(0)
  await page.goto("/flow")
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
  await openPractice(page, "/kit/up-down")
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
