/**
 * What the bots do in every market: the dashboard, the list of markets, the page of one
 * contract type, and the paper bot beside its tests on the Bot page. All on the scene
 * "trading" of `bot-trading.ts`, whose numbers are made up. Nothing is changed here.
 */
import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { ask, looksRight, openAt, panel, show } from "./bot.support"
import { expectNoSidewaysScroll } from "./news-flow.support"
import { seen, test, UP_DOWN } from "./support"

async function open(
  page: Page,
  context: BrowserContext,
  path: string
): Promise<Locator> {
  await ask(context, "trading")
  await page.goto(path)
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("heading", { level: 1 })).toHaveCount(1)
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

/** Whether all of it is on the screen before anybody scrolls. The bar at the bottom of a phone covers the last 64 pixels. */
async function expectAboveTheFold(page: Page, what: Locator): Promise<void> {
  const box = await what.boundingBox()
  const height = page.viewportSize()?.height ?? 0
  const bar = test.info().project.name === "phone" ? 64 : 0
  expect(box).not.toBeNull()
  // Only a page of samples says that its records are made up. A real one has everything that much higher.
  const note = await page.locator("[data-sample-note]").evaluate((element) => {
    const { marginBottom } = getComputedStyle(element)
    return element.getBoundingClientRect().height + parseFloat(marginBottom)
  })
  const bottom = (box?.y ?? 0) + (box?.height ?? 0) - note
  expect(bottom).toBeLessThanOrEqual(height - bar)
}

/** The line of one contract type in the table of the dashboard. */
const market = (main: Locator, asset: string, kind: string): Locator =>
  panel(main, "Markets being traded")
    .getByRole("row")
    .filter({ hasText: asset })
    .filter({ hasText: kind })

test.describe("What the bots do in every market", () => {
  test("opens on what both bots made and every market that they trade", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "/")
    const account = (name: string): Locator =>
      main.getByRole("region", { name, exact: true })
    /** One number of an account, with its name and what stands below it. */
    const number = (of: string, name: string): Locator =>
      account(of).locator("dl > div", {
        has: page.getByText(name, { exact: true }),
      })
    // What each account is worth, what today made and what is open, each account by itself.
    for (const [of, state, worth, today, open] of [
      ["Real money", "Off", "$412.38", "−$0.88", "0"],
      ["Paper", "Running", "$1,337.60", "−$4.00", "2"],
    ] as const) {
      await expect(account(of)).toContainText(state)
      await expect(number(of, "Account")).toContainText(worth)
      await expect(number(of, "Today")).toContainText(today)
      await expect(number(of, "Today")).toContainText(/[+−][\d.]+%/)
      await expect(number(of, "Open trades")).toContainText(open)
    }
    await expect(
      account("Real money").getByRole("link", { name: "Real money" })
    ).toHaveAttribute("href", "/bot")

    // It opens on the last seven days: each number with its line, against the seven days before.
    const period = main.getByRole("group", { name: "Period" })
    await expect(
      period.getByRole("button", { name: "7 days", exact: true })
    ).toHaveAttribute("aria-pressed", "true")
    await expect(number("Real money", "Profit")).toContainText(
      /\+\$5\.84\s*Better\s*\+\$1\.60 (than )?vs the 7 days before/
    )
    await expect(number("Paper", "Win rate")).toContainText(
      /68\.4%\s*Worse\s*−3\.6 points/
    )
    for (const name of [
      "Profit",
      "Return",
      "Win rate",
      "Trades",
      "Profit per trade",
      "Fees",
      "Largest fall",
    ])
      for (const of of ["Real money", "Paper"])
        await expect(number(of, name)).toBeVisible()
    await expectAboveTheFold(page, number("Real money", "Profit"))

    // One press shows another period for both accounts.
    for (const [days, real, paper] of [
      ["30 days", "+$10.08", "+$337.60"],
      ["All time", "+$10.08", "+$337.60"],
      ["7 days", "+$5.84", "+$172.60"],
    ] as const) {
      await period.getByRole("button", { name: days, exact: true }).click()
      await expect(number("Real money", "Profit")).toContainText(real)
      await expect(number("Paper", "Profit")).toContainText(paper)
      // Money in dollars, and what that is for each dollar that the contracts cost.
      await expect(number("Paper", "Return")).toContainText(/[+−][\d.]+%/)
    }

    // The profit as it added up and day by day, a chart with its own scale for each account.
    for (const of of ["Real money", "Paper"]) {
      await expect(
        account(of).getByRole("slider", {
          name: /in the last 7 days, one point/,
        })
      ).toBeVisible()
    }
    const days = account("Real money").getByRole("slider", {
      name: /of each day in the last 7 days/,
    })
    await expect(days).toHaveAttribute("aria-valuetext", "Dec 28: −$0.88")
    await days.focus()
    // The first press reads the newest day, the next one the day before.
    await page.keyboard.press("ArrowLeft")
    await page.keyboard.press("ArrowLeft")
    await expect(days).toHaveAttribute("aria-valuetext", /^Dec 27: \+\$/)
    await expect(
      main.getByRole("link", { name: "Reports", exact: true })
    ).toHaveAttribute("href", "/reports")

    // One line for each contract type, under its asset class, with the verdict in words.
    for (const [asset, kind, real, paper] of [
      ["Bitcoin", "15-minute", "Bot is off", "Worse than tested"],
      ["Ethereum", "15-minute", "not traded", "Better than tested"],
      ["Solana", "15-minute", "not traded", "As tested"],
      ["Bitcoin", "Hourly levels", "not traded", "Too early to tell"],
      ["S&P 500", "Hourly levels", "not traded", "Not tested yet"],
    ] as const) {
      const line = market(main, asset, kind)
      await expect(line).toContainText(real)
      await expect(line).toContainText(paper)
    }
    const markets = panel(main, "Markets being traded")
    await expect(markets).toContainText("Crypto")
    await expect(markets).toContainText("Stock indexes")
    await expectNoSidewaysScroll(page)
    await looksRight(page, "dashboard")
    await market(main, "S&P 500", "Hourly levels").getByRole("link").click()
    await expect(page).toHaveURL(/\/markets\/spx-above-60$/)
    await expect(page).toHaveTitle(/^S&P 500, hourly levels/)
  })

  test("lists every market by asset class, and says where a bot trades", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "/markets")
    for (const name of [
      "Crypto",
      "Currencies",
      "Stock indexes",
      "Commodities",
      "Interest rates",
    ])
      await expect(
        main.getByRole("heading", { name, exact: true })
      ).toBeVisible()
    const line = (name: RegExp): Locator =>
      main
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name }) })
        .last()
    const bitcoin = line(/^Bitcoin.*15-minute up or down/)
    await expect(bitcoin).toContainText("Paper trades it now")
    await expect(bitcoin).toContainText(/\d+ strategies tested/)
    // One asset class at a time.
    await main
      .getByRole("group", { name: "Asset class" })
      .getByRole("button", { name: "Stock indexes" })
      .click()
    await expect(bitcoin).toHaveCount(0)
    await expect(line(/^S&P 500.*Hourly levels/)).toContainText(
      "Paper trades it now"
    )
    await expectNoSidewaysScroll(page)
    await looksRight(page, "markets")
  })

  test("shows one contract type with both bots, its strategies and its trades", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, UP_DOWN)
    await expect(
      main.getByRole("heading", { level: 1, name: /Bitcoin.*15-minute/ })
    ).toBeVisible()
    const strategies = panel(main, "Strategies here")
    await expect(strategies).toContainText("K Profit Score 58")
    await expect(strategies).toContainText("Paper: trades it")
    await expect(strategies).toContainText("Real money: assigned")
    await expect(
      panel(main, "Latest trades").getByRole("listitem")
    ).not.toHaveCount(0)
    await expectNoSidewaysScroll(page)

    // The same page for another asset class, one press away.
    await main
      .getByRole("button", { name: "Show another contract type" })
      .click()
    await page.getByRole("menuitem", { name: /S&P 500.*Hourly levels/ }).click()
    await expect(page).toHaveURL(/\/markets\/spx-above-60$/)
    const other = seen(page.getByRole("main"))
    await expect(other).toContainText("Does not trade this")
    await expect(other).toContainText("Not tested yet")
    await expect(panel(other, "Latest trades")).toContainText("+$7.80")
    await expect(panel(other, "Strategies here")).not.toContainText("Bitcoin")
    await expectNoSidewaysScroll(page)
    await looksRight(page, "contract-spx-hourly")
  })

  test("says on the Bot page whether the run and each strategy of it does better or worse than its test", async ({
    page,
    context,
  }) => {
    await ask(context, "trading")
    const main = await openAt(page, "/bot?side=paper")
    // The profit of the run is the first thing on the page.
    await expectAboveTheFold(
      page,
      panel(main, "Profit and loss").getByText("+$337.60").first()
    )
    await expect(panel(main, "Against the tests")).toContainText(
      /Profit, over or under.*\+\$330\.80 against \+\$202\.80As tested/
    )
    const parts = panel(main, "By strategy").getByRole("row")
    for (const [contracts, verdict] of [
      ["Learned odds 12", "Worse than tested"],
      ["Ethereum", "Better than tested"],
      ["Solana", "As tested"],
      ["Bitcoin, hourly levels", "Too early to tell"],
      ["S&P 500, hourly levels", "Not tested yet"],
    ] as const)
      await expect(parts.filter({ hasText: contracts })).toContainText(verdict)
    await expectNoSidewaysScroll(page)
    await looksRight(page, "bot-trading-run")

    await show(main, "Now")
    const trades = panel(main, "Open trades")
    await expect(trades).toContainText("2 open, 1 order waiting")
    // What the first trade is, what was paid and what it makes if sold now are there before anybody
    // scrolls. A row also has both sides, the book, the coin and the strike, and on a phone all of
    // that is longer than the screen. The first row of the table is its headings.
    const first = trades.getByRole("row").nth(1)
    await expect(first.getByRole("rowheader")).toContainText("12 UPEthereum")
    await expectAboveTheFold(page, first.getByRole("rowheader"))
    await expectAboveTheFold(page, first.getByRole("cell").nth(1))
    await expect(first.getByRole("cell").nth(1)).toContainText("If sold now")
    await expectNoSidewaysScroll(page)
    await looksRight(page, "bot-trading")
  })

  test("keeps a record of what each bot made beside what the tests had promised", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "/strategies")
    const record = panel(main, "Live against the tests")
    // It opens on real money, which has traded one strategy.
    await expect(
      record.getByLabel("Real money against the tests, one day at a time", {
        exact: true,
      })
    ).toBeVisible()
    await expect(record.getByRole("listitem")).toHaveCount(1)
    await expect(record.getByRole("listitem")).toContainText(
      /made [+−]\$[\d.]+, promised [+−]\$[\d.]+/
    )
    await record.getByRole("button", { name: "Paper", exact: true }).click()
    const lines = record.getByRole("listitem")
    await expect(lines).toHaveCount(5)
    await expect(
      lines.filter({ hasText: "S&P 500 Hourly levels" })
    ).toContainText("no test at the time")
    // The strategy stands under each asset class that a bot trades it in.
    await expect(panel(main, "Stock indexes")).toContainText("Paper trades it")
    await expectNoSidewaysScroll(page)
    await looksRight(page, "strategies-record")
  })
})
