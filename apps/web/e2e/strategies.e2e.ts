import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { expectNoSidewaysScroll } from "./news-flow.support"
import { accessibilityProblems, seen, test } from "./support"

/**
 * The Strategies page on made-up results: see `bot-samples.ts`. Every test that
 * assigns or deletes something has documents of its own. No bot runs here.
 */
const SCREENS = "test-results/screens"

async function open(
  page: Page,
  context: BrowserContext,
  scene = "strategies"
): Promise<Locator> {
  const info = test.info()
  const { baseURL } = info.project.use
  if (!baseURL) throw new Error("The tests need a base URL.")
  await context.addCookies([
    {
      name: "ktrader-sample",
      value: `bot-${scene}.${info.project.name}-${info.testId}`,
      url: baseURL,
    },
  ])
  await page.goto("/strategies")
  return settled(page)
}

async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  await expect(main.getByRole("heading", { name: "Strategies" })).toBeVisible()
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

async function looksRight(page: Page, name: string): Promise<void> {
  await expectNoSidewaysScroll(page)
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: `${SCREENS}/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

/**
 * The numbers of a strategy scroll sideways where the screen is narrow. While they
 * do, the keyboard has to reach them: the box is a stop for the Tab key and the
 * arrow keys move it. A box that shows everything is no stop.
 */
async function reachedByKeyboard(numbers: Locator): Promise<void> {
  const scrolls = await numbers.evaluate(
    (box) => box.scrollWidth > box.clientWidth
  )
  // Eight columns never fit on a phone.
  if (test.info().project.name === "phone") expect(scrolls).toBe(true)
  if (!scrolls) {
    await expect(numbers).not.toHaveAttribute("tabindex")
    return
  }
  await expect(numbers).toHaveAttribute("tabindex", "0")
  await numbers.focus()
  await expect(numbers).toBeFocused()
  await numbers.page().keyboard.press("ArrowRight")
  await expect
    .poll(() => numbers.evaluate((box) => box.scrollLeft))
    .toBeGreaterThan(0)
  // Back to where a reader starts, for the picture.
  await numbers.evaluate((box) => {
    box.scrollLeft = 0
    box.blur()
  })
}

/** The card whose heading begins with `title`: "3." is not in "13. Favorites". */
const card = (main: Locator, title: string): Locator =>
  main.getByRole("listitem").filter({
    has: main.page().getByRole("heading", {
      name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    }),
  })

test.describe("Strategies", () => {
  test("shows what every strategy made, and which bot trades it", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    // The paper bot trades what nobody chose: version 5.
    const traded = card(main, "5. Favorites, pays up to 10¢ more")
    await expect(traded).toContainText("Profit a contract")
    await expect(traded).toContainText("Trades a day")
    await expect(traded).toContainText("Assigned to the paper bot")
    await expect(traded).toContainText("on each contract after fees")
    await expect(traded).toContainText("1 trade on 1 day so far")
    // Every line names its coin: the test on each one, and the bot where it traded.
    for (const coin of ["Bitcoin", "Ethereum", "Solana", "XRP"])
      await expect(
        traded.getByRole("rowheader", { name: `${coin} test`, exact: true })
      ).toHaveCount(1)
    await expect(
      traded.getByRole("rowheader", { name: "Bitcoin paper bot" })
    ).toHaveCount(1)
    await expect(traded).toContainText("its test on Bitcoin made")
    await expect(traded).toContainText("Too few trades on Bitcoin to compare")
    await reachedByKeyboard(
      traded.getByRole("group", { name: "Results of Learned odds 5" })
    )
    // Money is in dollars, and a range is said in words.
    await expect(main).not.toContainText("±")
    // New in the list: nothing is known about it yet, and it can be assigned all the same.
    const fresh = card(main, "3.")
    await expect(fresh).toContainText("No test of the last weeks yet.")
    await expect(
      fresh.getByRole("button", { name: /^Assign to the real-money bot/ })
    ).toBeEnabled()
    await traded.getByRole("button", { name: "The rule" }).click()
    await expect(
      traded.getByRole("term").filter({ hasText: "Buys" })
    ).toHaveCount(1)
    const own = card(main, "My patient one")
    await expect(own).toContainText("The newest of its 2 backtests")
    await expect(card(main, "A rule that a bot traded")).toHaveCount(1)
    // The money leads with its range, from no edge to all of it, and says what it rests on.
    await expect(own).toContainText(
      "In 90 days $100 became between $12 and $4,000"
    )
    await expect(own).toContainText("$71 with no edge")
    await expect(own).toContainText("It rests on 120 trades on 28 days")
    // Its newest backtest has scores: they stand with it, and first in the table.
    await expect(own).toContainText("K Profit Score")
    await expect(own).toContainText("$100 became $1,740 in 90 days")
    const ranking = main.getByRole("group", {
      name: "Every strategy, best first",
    })
    const first = ranking.getByRole("row").nth(1)
    await expect(first).toContainText("My patient one")
    await expect(first).toContainText("$12 to $4,000")
    await expect(first).toContainText("120 trades, 30 days")
    await expect(first).toContainText("47%")
    // What the night tested stands there too, and what it could not test says why.
    await expect(ranking).toContainText("$40 to $900")
    await expect(ranking).toContainText(
      "This data does not say how large orders were."
    )
    await expect(main).toContainText(
      "ktrader tests every strategy again each night, with $100 to start and the newest days."
    )
    // Every strategy is in it, the ones that nothing has scored too.
    await expect(ranking).toContainText("Not tested yet")
    await ranking.getByRole("button", { name: "K Safety Score" }).click()
    await expect(
      ranking.getByRole("columnheader", { name: "K Safety Score" })
    ).toHaveAttribute("aria-sort", "descending")
    await looksRight(page, "strategies")
  })

  test("shows the last days beside what the bots bought, and moves a bot by one press", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const recent = main.getByRole("group", {
      name: "The last 7, 28, and 90 days",
    })
    for (const days of [7, 28, 90])
      await expect(
        recent.getByRole("columnheader", { name: `Last ${days} days` })
      ).toHaveCount(1)
    await expect(
      recent.getByRole("row").filter({ hasText: "Paper bot" })
    ).not.toHaveCount(0)
    const before = await recent.getByRole("row").count()
    await main.getByRole("button", { name: /^Show all \d+$/ }).click()
    expect(await recent.getByRole("row").count()).toBeGreaterThan(before)
    await main.getByRole("button", { name: /^Show the first \d+$/ }).click()
    await expect(recent.getByRole("row")).toHaveCount(before)
    const proposal = main
      .getByRole("listitem")
      .filter({ hasText: "For the paper bot" })
    await expect(proposal).toContainText("in place of Learned odds 5")
    await looksRight(page, "strategies-proposal")
    // Nobody pressed yet, so the bot still trades version 5.
    const onDuty = card(main, "5. Favorites, pays up to 10¢ more")
    await expect(onDuty).toContainText("Assigned to the paper bot")
    await proposal.getByRole("button", { name: /^Move the paper bot/ }).click()
    await expect(onDuty).not.toContainText("Assigned to the paper bot")
    // The better version is on duty: nothing is left to propose for this bot.
    await expect(proposal).toHaveCount(0)
    // What the press did stays in view after its card is gone.
    await expect(
      main.getByText("is assigned. The next start trades it.")
    ).toBeVisible()
  })

  test("assigns a version to the bot with real money, which the Bot page then names", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const favorites = card(main, "4.")
    await favorites
      .getByRole("button", {
        name: "Assign to the real-money bot: Learned odds 4",
      })
      .click()
    await expect(favorites).toContainText(
      "is assigned. The next start trades it."
    )
    await expect(favorites).toContainText("Assigned to the real-money bot")
    // The paper bot keeps its own.
    await expect(card(main, "5. Favorites, pays up to 10¢ more")).toContainText(
      "Assigned to the paper bot"
    )
    await page.goto("/bot?tab=setup")
    const strategy = seen(page.getByRole("main")).getByRole("region", {
      name: "Strategy",
      exact: true,
    })
    await expect(strategy).toContainText("Learned odds 4")
    await strategy.getByRole("link", { name: "All strategies" }).click()
    await expect(page).toHaveURL(/\/strategies$/)
  })

  test("puts the strategy of a bot with its test at the top of the Live tab", async ({
    page,
    context,
  }) => {
    await open(page, context)
    await page.goto("/bot?side=paper")
    const strategy = seen(page.getByRole("main")).getByRole("region", {
      name: "Learned odds 5: favorites, pays up to 10¢ more",
    })
    await expect(strategy).toContainText("Too few trades on Bitcoin to compare")
    await expect(
      strategy.getByRole("rowheader", { name: "Ethereum test", exact: true })
    ).toHaveCount(1)
    await reachedByKeyboard(
      strategy.getByRole("group", {
        name: "Results of Learned odds 5: favorites, pays up to 10¢ more",
      })
    )
    await expect(
      strategy.getByRole("link", { name: "Test it" })
    ).toHaveAttribute("href", "/backtest?rule=version%3Alearned-odds%405")
    await looksRight(page, "bot-strategy")
  })

  test("shows each strategy of a bot that trades two at once with its own trades", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "several")
    const paperOn = (place: Locator, coin: string): Locator =>
      place.getByRole("rowheader", { name: `${coin} paper bot` })
    // What the one bought on Bitcoin and the other on Ethereum stays apart.
    for (const [title, coin, other] of [
      ["5. Favorites, pays up to 10¢ more", "Bitcoin", "Ethereum"],
      ["2. Every minute", "Ethereum", "Bitcoin"],
    ] as const) {
      const traded = card(main, title)
      await expect(traded).toContainText("Assigned to the paper bot")
      await expect(paperOn(traded, coin)).toHaveCount(1)
      await expect(paperOn(traded, other)).toHaveCount(0)
    }
    await looksRight(page, "strategies-several")
    await page.goto("/bot?side=paper")
    const bot = seen(page.getByRole("main"))
    for (const [title, coin, other] of [
      ["Learned odds 5: favorites, pays up to 10¢ more", "Bitcoin", "Ethereum"],
      ["Learned odds 2: every minute", "Ethereum", "Bitcoin"],
    ] as const) {
      const strategy = bot.getByRole("region", { name: title })
      await expect(paperOn(strategy, coin)).toHaveCount(1)
      await expect(paperOn(strategy, other)).toHaveCount(0)
    }
    await expect(bot.getByRole("status")).toHaveCount(0)
    await looksRight(page, "bot-several")
  })

  test("shows a strategy on whole hours with its test, its scores and the bot that trades it", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "hours")
    const HOURS = "Bitcoin (hourly levels, last 15 minutes)"
    const hours = main
      .getByRole("listitem")
      .filter({ hasText: "Once an hour" })
      .last()
    await expect(hours).toContainText("Assigned to the paper bot")
    await expect(
      hours.getByRole("rowheader", { name: `${HOURS} test`, exact: true })
    ).toHaveCount(1)
    await expect(hours).toContainText("K Profit Score")
    await expect(hours).toContainText("$100 became $260 in 90 days")
    await expect(hours.getByRole("link", { name: "Test it" })).toHaveAttribute(
      "href",
      "/backtest?rule=version%3Aladder-above-98%401"
    )
    const ranking = main.getByRole("group", {
      name: "Every strategy, best first",
    })
    const first = ranking.getByRole("row").nth(1)
    await expect(first).toContainText("Hourly levels above 98¢")
    await expect(first).toContainText("Bitcoin, hourly levels, last 15 minutes")
    await looksRight(page, "strategies-hours")
    await page.goto("/bot?side=paper")
    const strategy = seen(page.getByRole("main")).getByRole("region", {
      name: "Hourly levels above 98¢ 1: once an hour",
    })
    await expect(
      strategy.getByRole("rowheader", { name: `${HOURS} test`, exact: true })
    ).toHaveCount(1)
  })

  test("asks before another strategy ends the paper run", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "proof")
    const button = card(main, "4.").getByRole("button", {
      name: "Assign to the paper bot: Learned odds 4",
    })
    await button.click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("End the paper run?")
    await expect(dialog).toContainText(
      "The result of the run and the trade record stay under History."
    )
    await dialog.getByRole("button", { name: "Not now" }).click()
    await expect(dialog).toBeHidden()
    await button.click()
    await dialog.getByRole("button", { name: "End the run and assign" }).click()
    await expect(dialog).toBeHidden()
    await expect(card(main, "4.")).toContainText("Assigned to the paper bot")
  })

  test("asks before a proposal ends the paper run, and says what goes with it", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "proof")
    const proposal = main
      .getByRole("listitem")
      .filter({ hasText: "For the paper bot" })
    await expect(proposal).toContainText("This ends the paper run")
    await expect(proposal).not.toContainText("Everything else stays")
    const move = proposal.getByRole("button", { name: /^Move the paper bot/ })
    await move.click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("End the paper run?")
    await dialog.getByRole("button", { name: "Not now" }).click()
    await expect(dialog).toBeHidden()
    await expect(proposal).toContainText("This ends the paper run")
    await move.click()
    await dialog.getByRole("button", { name: "End the run and move" }).click()
    await expect(dialog).toBeHidden()
    await expect(proposal).toHaveCount(0)
  })

  test("asks before a strategy takes the place of the only one that a bot was given", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const assign = (place: string, name: string) =>
      card(main, place).getByRole("button", {
        name: `Assign to the real-money bot: ${name}`,
      })
    const dialog = page.getByRole("dialog")
    // Nobody chose a strategy for this bot yet, so there is nothing to ask.
    await assign("4.", "Learned odds 4").click()
    await expect(card(main, "4.")).toContainText(
      "Assigned to the real-money bot"
    )
    await expect(dialog).toBeHidden()
    await assign("2. Every minute", "Learned odds 2").click()
    await expect(dialog).toContainText(
      "The real-money bot has a strategy already. This one takes its place."
    )
    await expect(
      dialog.getByRole("link", { name: "Change the strategies" })
    ).toHaveAttribute("href", "/bot?tab=setup")
    await looksRight(page, "strategies-in-place-of-one")
    await dialog.getByRole("button", { name: "Trade only this one" }).click()
    await expect(dialog).toBeHidden()
    await expect(card(main, "2. Every minute")).toContainText(
      "Assigned to the real-money bot"
    )
    await expect(card(main, "4.")).not.toContainText(
      "Assigned to the real-money bot"
    )
  })

  test("asks before one strategy takes the place of several", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "set")
    const button = card(main, "4.").getByRole("button", {
      name: "Assign to the paper bot: Learned odds 4",
    })
    await button.click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("Trade only this strategy?")
    await expect(dialog).toContainText(/The paper bot has \d strategies\./)
    // The way to keep them all leads to where they are changed.
    await expect(
      dialog.getByRole("link", { name: "Change the strategies" })
    ).toHaveAttribute("href", "/bot?side=paper&tab=setup")
    await looksRight(page, "strategies-in-place-of-several")
    await dialog.getByRole("button", { name: "Not now" }).click()
    await expect(dialog).toBeHidden()
    await button.click()
    await dialog.getByRole("button", { name: "Trade only this one" }).click()
    await expect(dialog).toBeHidden()
    await expect(card(main, "4.")).toContainText("Assigned to the paper bot")
  })

  test("deletes a saved rule after asking", async ({ page, context }) => {
    const main = await open(page, context)
    await card(main, "My patient one")
      .getByRole("button", { name: "Delete My patient one" })
      .click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete the strategy" })
      .click()
    await expect(card(main, "My patient one")).toHaveCount(0)
    await page.reload()
    await expect(card(await settled(page), "My patient one")).toHaveCount(0)
  })

  test("still lists the strategies when nothing answers", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "failed")
    await expect(main.getByRole("alert")).toContainText("did not answer")
    await expect(card(main, "2. Every minute")).toHaveCount(1)
  })
})
