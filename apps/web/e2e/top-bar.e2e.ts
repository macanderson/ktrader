import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { sampleCoins } from "../app/coins/samples"
import type { BotScene } from "./bot-samples"
import {
  accessibilityProblems,
  bitcoin,
  explained,
  LEVELS,
  openPractice,
  openPracticeAt,
  seen,
  statusBar,
  test,
  UP_DOWN,
} from "./support"

/**
 * The bar at the top of every page: what both accounts are worth, and a chip with Bitcoin's
 * open 15-minute contract that opens the list of all open markets. On the pages about that
 * contract also whether the bot's rule would buy now. The market and the bots are made up.
 */
const CALL = /predicts (UP|DOWN) (>?\d{2,3}(\.\d)?)%/
const RULE = /^(No buy|Buy (YES|NO) [\d.]+¢)/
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

const chip = (page: Page) =>
  statusBar(page).getByRole("button", { name: /^BTC 15 min/ })
const openMarkets = (page: Page) =>
  page.getByRole("dialog", { name: "Open markets" })
const account = (page: Page, name: "Real-money" | "Paper") =>
  statusBar(page).getByRole("link", { name: new RegExp(`^${name} account`) })

/** Whether the page can be scrolled sideways, which it never may. */
const isTooWide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

test("every page says which side of the 15-minute contract is more likely, with what chance", async ({
  page,
}) => {
  test.slow()
  for (const path of [...WITH_CALL, ...WITHOUT_CALL]) {
    await openPractice(page, path)
    await expect(chip(page), path).toContainText(CALL)
    const [, , chance] = CALL.exec((await chip(page).textContent()) ?? "") ?? []
    // It names the side that is more likely.
    expect(Number(chance?.replace(">", "")), path).toBeGreaterThanOrEqual(50)
    // Only a page about that contract has its clock, and what the bot's rule would do.
    const isAbout = WITH_CALL.includes(path) ? 1 : 0
    await expect(statusBar(page).getByRole("timer"), path).toHaveCount(isAbout)
    await expect(statusBar(page).getByText(RULE), path).toHaveCount(isAbout)
    // Made-up prices have nothing to do with the accounts.
    await expect(
      statusBar(page).getByRole("list", { name: "Accounts" })
    ).toHaveCount(0)
  }
})

test("the chip opens the list of open markets, by hand and by keyboard", async ({
  page,
}) => {
  await openPracticeAt(page, "/", MID_WINDOW)
  await chip(page).focus()
  await page.keyboard.press("Enter")
  const list = openMarkets(page)
  await expect(list).toBeVisible()
  await expect(chip(page)).toHaveAttribute("aria-expanded", "true")
  // Practice has made-up prices for Bitcoin alone.
  await expect(list.getByRole("listitem")).toHaveCount(3)
  const windows = list.getByRole("region", { name: "15-minute up or down" })
  await expect(windows.getByRole("timer")).toContainText(/1[01]:\d{2}/)
  await expect(windows.getByRole("listitem")).toContainText(
    /Bitcoin\s*\$[\d,.]+\s*ktrader predicts (UP|DOWN) [\d.]+%\s*UP [\d.]+¢ · DOWN [\d.]+¢/
  )
  await expect(
    list.getByRole("region", { name: "Hourly levels" })
  ).toContainText(/Nearest level: above \$[\d,]+/)
  await page.keyboard.press("Escape")
  await expect(list).toHaveCount(0)
  await expect(chip(page)).toBeFocused()
  await chip(page).click()
  await list
    .getByRole("region", { name: "Hourly ranges" })
    .getByRole("link", { name: "Bitcoin" })
    .click()
  await expect(page).toHaveURL(/\/markets\/btc-range-60$/)
  await expect(list).toHaveCount(0)
})

test("the list has every followed coin, with its prediction and both prices", async ({
  page,
  context,
}) => {
  await ask(context, "choose")
  // At a fixed time, because Kalshi rests on Thursday mornings. The worker would bring the real
  // time, so it never gets to hear that it should start.
  await page.clock.install({ time: MID_WINDOW })
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      override postMessage(): void {}
    }
  })
  await page.route("/api/coins", (route) =>
    route.fulfill({ json: sampleCoins(MID_WINDOW) })
  )
  await page.goto("/strategies")
  await expect(chip(page)).toContainText("UP 64%")
  await expect(chip(page)).toContainText("at 63¢")
  const looks = (name: string) =>
    page.screenshot({
      path: `test-results/screens/${test.info().project.name}/${name}.png`,
    })
  await expect(account(page, "Real-money")).toContainText("$437.38")
  await looks("top-bar-closed")
  await chip(page).click()
  const list = openMarkets(page)
  await expect(list.getByRole("listitem")).toHaveCount(11)
  const row = (name: string) =>
    list.getByRole("listitem").filter({ hasText: name })
  await expect(row("Ethereum")).toContainText("$1,500.00")
  await expect(row("Ethereum")).toContainText("DOWN 62%")
  await expect(row("Ethereum")).toContainText("UP 44¢ · DOWN 58¢")
  await expect(row("Ethereum").getByRole("link")).toHaveAttribute(
    "href",
    "/markets/eth-updown-15"
  )
  await expect(row("Solana")).toContainText("No prediction")
  await expect(row("XRP")).toContainText("No offer")
  await expect(row("Dogecoin")).toContainText("No price now")
  expect(await accessibilityProblems(page)).toEqual([])
  expect(await isTooWide(page)).toBe(false)
  await looks("top-bar-open")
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
    CALL.exec((await chip(page).textContent()) ?? "")?.[2] ?? ""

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

test("every page has both accounts, and each leads to its bot", async ({
  page,
  context,
}) => {
  test.slow()
  await ask(context, "ready")
  // The Journal has no made-up trades of this bot.
  const paths = [...WITH_CALL, ...WITHOUT_CALL].filter((p) => p !== "/journal")
  for (const path of paths) {
    await page.goto(path)
    await expect(account(page, "Real-money"), path).toContainText("$412.38")
    // No bot on paper has reported yet.
    await expect(account(page, "Paper"), path).toContainText("not known yet")
    for (const word of ["Real", "Paper"])
      await expect(
        statusBar(page).getByText(word, { exact: true }),
        path
      ).toBeVisible()
    expect(await isTooWide(page), path).toBe(false)
  }
  await account(page, "Real-money").click()
  await expect(page).toHaveURL(/\/bot$/)
  await account(page, "Paper").click()
  await expect(page).toHaveURL(/\/bot\?side=paper$/)
})

test("the real account is one number, and its icon says which part the bot cannot use yet", async ({
  page,
  context,
}) => {
  await ask(context, "choose")
  await page.goto("/")
  await expect(account(page, "Real-money")).toContainText("$437.38")
  expect(await explained(statusBar(page), "Real-money account")).toContain(
    "$437.38 in all. $25.00 of it is in another part of your predictions account, where the bot can’t use it yet."
  )
  // Nothing of the paper account is anywhere else.
  await expect(
    statusBar(page).getByRole("button", { name: "About Paper account" })
  ).toHaveCount(0)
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

/** With the clock and the rule, with the price alone, and with neither. */
for (const sample of ["up-down", "hour", "news"])
  test(`the bar of ${sample} holds everything without cutting any of it off`, async ({
    page,
  }) => {
    await openPractice(page, `/kit/${sample}`)
    const bar = seen(page.getByRole("main")).locator("header").first()
    await expect(bar).toContainText("$212.40")
    await expect(bar).toContainText("$1,036.72")
    await expect(bar).toContainText("BTC 15 min")
    if (sample === "up-down")
      await expect(bar).toContainText(/Buy (YES|NO) \d+¢/)
    const { project } = test.info()
    const widths =
      project.name === "phone"
        ? [360, 412]
        : [768, 1024, 1280, 1440, 1536, 1920]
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
      // The chip and the accounts share a line.
      const middleOf = async (part: Locator) => {
        const box = await part.boundingBox()
        return box && box.y + box.height / 2
      }
      expect(
        await middleOf(bar.getByRole("list", { name: "Accounts" })),
        `${width} pixels wide: one line`
      ).toBeCloseTo(
        (await middleOf(bar.getByRole("button", { name: /^BTC/ }))) ?? 0,
        0
      )
      // Nor does one part lie over another.
      const parts = await bar
        .locator("p, a, li, button")
        .filter({ visible: true })
        .evaluateAll((all) =>
          all
            .filter((one) => !one.querySelector("p, a, li, button"))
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
        path: `test-results/screens/${project.name}/top-bar-${sample}-${width}.png`,
      })
    }
    expect(await accessibilityProblems(page)).toEqual([])
  })
