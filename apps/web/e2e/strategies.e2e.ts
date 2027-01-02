import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"

import type { BotScene } from "./bot-samples"
import {
  ask,
  assignElsewhere,
  looksRight,
  openAt as openBot,
  openRow as openTraded,
  panel,
  show,
  refusedOnce,
  startPaperRunElsewhere,
} from "./bot.support"
import { expectNoSidewaysScroll } from "./news-flow.support"
import { explained, seen, test } from "./support"

/**
 * The Strategies page on made-up results: see `bot-samples.ts`. Every test that
 * assigns or deletes something has documents of its own. No bot runs here.
 * The setups of the page have their tests in `setups.e2e.ts`.
 */
async function open(
  page: Page,
  context: BrowserContext,
  scene: BotScene = "strategies"
): Promise<Locator> {
  await ask(context, scene, true)
  await page.goto("/strategies")
  return settled(page)
}

async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  await expect(
    main.getByRole("heading", { name: "Strategies", exact: true })
  ).toBeVisible()
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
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

const LEARNED_2 = "Learned odds 2: every minute"
const LEARNED_5 = "Learned odds 5: favorites, pays up to 10¢ more"
const LEARNED_10 =
  "Learned odds 10: favorites with nightly numbers, pays up to 10¢ more"
const LEARNED_12 =
  "Learned odds 12: favorites with nightly numbers, bid just below the offer"
const LEARNED_13 =
  "Learned odds 13: favorites with nightly numbers, edges from half a cent to 1 cent"
const NEW_ONE = "Favorites above 98¢ 2: once a window, bid just below the offer"
const HOURLY = "Hourly levels above 98¢ 1: once an hour"

/** The link of a line, inside `place`: its name goes on with the contracts and the scores. */
const pressOf = (place: Locator | Page, title: string): Locator =>
  place.getByRole("link", {
    name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  })

/** The line of one strategy, wherever it stands on the page. */
const row = (main: Locator, title: string): Locator =>
  main.getByRole("listitem").filter({ has: pressOf(main.page(), title) })

/** Presses a line, which leads to the page of its strategy, and gives what is on that. */
async function openRow(main: Locator, title: string): Promise<Locator> {
  const page = main.page()
  await pressOf(row(main, title), title).click()
  await expect(panel(seen(page.getByRole("main")), "The rule")).toBeVisible()
  const opened = seen(page.getByRole("main"))
  await expect(opened.getByRole("status")).toHaveCount(0)
  // Next sends the title of a page after its content.
  await expect(page).toHaveTitle(/\S/)
  return opened
}

/** From the page of a strategy back to the list. */
async function backToAll(page: Page): Promise<Locator> {
  await seen(page.getByRole("main"))
    .getByRole("link", { name: "All strategies" })
    .click()
  await expect(page).toHaveURL(/\/strategies$/)
  return settled(page)
}

/** The titles of an asset class in their order. */
const order = (main: Locator, name = "Crypto"): Promise<string[]> =>
  panel(main, name)
    .getByRole("listitem")
    .evaluateAll((lines) =>
      lines.map(
        (line) => line.querySelector("a span span span")?.textContent ?? ""
      )
    )

/** In the card of a proposal. A pattern, because a plain text ignores capitals and finds "No suggestion for the paper bot" too. */
const CARD = /For the paper bot/

test.describe("Strategies", () => {
  test("lists every strategy by asset class, best first, and which bot has it", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const crypto = panel(main, "Crypto")
    await expect(crypto).toContainText(
      `${STRATEGY_VERSIONS.length} strategies, tested Dec 28`
    )
    // The one that a night has scored stands first, with its scores.
    const titles = await order(main)
    expect(titles[0]).toBe(LEARNED_12)
    expect(titles).toHaveLength(STRATEGY_VERSIONS.length)
    await expect(row(main, LEARNED_12)).toContainText(
      "K Profit Score: 31 out of 100"
    )
    for (const title of [LEARNED_2, LEARNED_5, LEARNED_13, NEW_ONE, HOURLY])
      expect(titles).toContain(title)
    // Every line names its contract, and a bot stands with what it has.
    await expect(row(main, HOURLY)).toContainText("Bitcoin Hourly levels")
    const held = row(main, LEARNED_5)
    await expect(held).toContainText("Real money has it, not running")
    await expect(held).toContainText("Paper has it, not running")
    // What a night could not test says why.
    await expect(row(main, NEW_ONE)).toContainText(
      "This data does not say how large orders were."
    )
    expect(await explained(main, "Strategies")).toContain(
      "Each night tests every strategy again with $100 and the newest days."
    )
    await looksRight(page, "strategies")
    await expectNoSidewaysScroll(page)
  })

  test("shows in a chart whether a strategy improves, week by week", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const line = row(main, LEARNED_5)
    // In the list a word stands beside the bars, not only a colour.
    await expect(line).toContainText(
      /Improving|Getting worse|No clear change|Too early/
    )
    // On a wide screen the longest of these words stands clear of the scores beside it.
    if (test.info().project.name === "desktop") {
      const scored = row(main, LEARNED_12)
      const word = await scored.getByText("No clear change").boundingBox()
      const score = await scored
        .getByText("Profit", { exact: true })
        .boundingBox()
      expect(word && score && score.x - word.x - word.width).toBeGreaterThan(8)
    }
    const opened = await openRow(main, LEARNED_5)
    const chart = opened.getByRole("region", { name: /^Is it improving/ })
    await expect(chart).toContainText("in the last 4 weeks")
    // The arrow keys read out one week after the other.
    const weeks = chart.getByRole("slider")
    const newest = await weeks.getAttribute("aria-valuetext")
    expect(newest).toMatch(/^Week to /)
    await weeks.focus()
    await page.keyboard.press("Home")
    await expect(weeks).not.toHaveAttribute("aria-valuetext", newest ?? "")
    // One coin at a time.
    await chart.getByRole("button", { name: "Ethereum" }).click()
    await expect(
      chart.getByRole("slider", { name: /on Ethereum/ })
    ).toHaveCount(1)
    await looksRight(page, "strategies-trend")
    await expectNoSidewaysScroll(page)
    const all = await backToAll(page)
    const sort = all.getByRole("group", { name: "Sort by" })
    for (const name of await sort.getByRole("button").allTextContents()) {
      await sort.getByRole("button", { name }).click()
      expect(await order(all)).toHaveLength(STRATEGY_VERSIONS.length)
    }
  })

  test("deletes strategies at once, and puts them back", async ({
    page,
    context,
  }) => {
    // One from its page. The bots that have it keep it.
    const held = await openRow(await open(page, context), LEARNED_5)
    await held.getByRole("button", { name: `Delete ${LEARNED_5}` }).click()
    await expect(
      page.getByText(/^Deleted Learned odds 5.* keep it\.$/)
    ).toBeVisible()
    await expect(
      held.getByRole("button", { name: `Put back ${LEARNED_5}` })
    ).toBeVisible()
    // Nobody makes a new bot with a deleted one.
    await expect(
      held.getByRole("link", { name: "New bot with it" })
    ).toHaveCount(0)
    await expect(row(await backToAll(page), LEARNED_5)).toHaveCount(0)
    await page.goBack()
    await held.getByRole("button", { name: `Put back ${LEARNED_5}` }).click()
    await expect(
      held.getByRole("link", { name: "New bot with it" })
    ).toHaveCount(1)
    const main = await backToAll(page)
    await expect(row(main, LEARNED_5)).toHaveCount(1)
    // Several from the list.
    await main.getByRole("button", { name: "Select" }).click()
    for (const title of [LEARNED_2, LEARNED_13])
      await panel(main, "Crypto")
        .getByRole("listitem")
        .filter({ hasText: title })
        .getByRole("checkbox")
        .click()
    await looksRight(page, "strategies-select")
    await expectNoSidewaysScroll(page)
    await page.getByRole("button", { name: "Delete 2" }).click()
    await expect(page.getByText(/^Deleted 2 strategies\./)).toBeVisible()
    await page.reload()
    const again = await settled(page)
    expect(await order(again)).toHaveLength(STRATEGY_VERSIONS.length - 2)
    await again.getByRole("button", { name: "Deleted (2)" }).click()
    await again.getByRole("button", { name: `Put back ${LEARNED_2}` }).click()
    await expect(row(again, LEARNED_2)).toHaveCount(1)
    await expect(
      again.getByRole("button", { name: "Deleted (1)" })
    ).toBeVisible()
    // A deleted one is no choice for a bot either.
    const settings = await openBot(page, "/bot?tab=setup")
    await expect(panel(settings, "Strategy")).toContainText("Learned odds 5")
  })

  test("shows the contracts that were chosen, which the address keeps", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const bar = main.getByRole("group", { name: "Show only" })
    await bar.getByRole("button", { name: "Hourly levels" }).click()
    await expect(page).toHaveURL(/[?&]kind=/)
    await expect(row(main, HOURLY)).toHaveCount(1)
    await expect(row(main, LEARNED_12)).toHaveCount(0)
    await page.reload()
    const again = await settled(page)
    await expect(row(again, LEARNED_12)).toHaveCount(0)
    await bar.getByRole("button", { name: "Show all" }).click()
    await expect(row(again, LEARNED_12)).toHaveCount(1)
    await expect(page).toHaveURL(/\/strategies$/)
  })

  test("leads to what a strategy made in its tests and with bots", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    // The paper bot trades what nobody chose: version 5.
    const held = await openRow(main, LEARNED_5)
    await expect(held).toContainText("Profit a contract")
    await expect(held).toContainText("Trades a day")
    await expect(held).toContainText("Assigned to the paper bot")
    await expect(held).toContainText("on each contract after fees")
    await expect(held).toContainText("1 trade on 1 day so far")
    await expect(page).toHaveURL(/\/strategies\/learned-odds@5$/)
    // Every line names its coin: the test on each one, and the bot where it traded.
    for (const coin of ["Bitcoin", "Ethereum", "Solana", "XRP"])
      await expect(
        held.getByRole("rowheader", { name: `${coin} test`, exact: true })
      ).toHaveCount(1)
    await expect(
      held.getByRole("rowheader", { name: "Bitcoin on paper" })
    ).toHaveCount(1)
    await expect(held).toContainText("its test on Bitcoin made")
    await expect(held).toContainText(
      "Too few paper trades on Bitcoin to compare"
    )
    await reachedByKeyboard(
      held.getByRole("group", { name: "Results of Learned odds 5" })
    )
    // Money is in dollars, and a range is said in words.
    await expect(held).not.toContainText("±")
    await held
      .getByRole("button", { name: "The last 7, 28, and 90 days" })
      .click()
    const recent = held.getByRole("group", {
      name: "The last 7, 28, and 90 days",
    })
    for (const days of [7, 28, 90])
      await expect(
        recent.getByRole("columnheader", { name: `Last ${days} days` })
      ).toHaveCount(1)
    await expect(
      recent.getByRole("row").filter({ hasText: "Paper" })
    ).toHaveCount(1)
    await expect(
      held.getByRole("term").filter({ hasText: "Buys" })
    ).toHaveCount(1)
    await looksRight(page, "strategy-version")
    await expectNoSidewaysScroll(page)
    // New in the list: the night could not test it, the page says why, and it can be assigned all the same.
    const fresh = await openRow(await backToAll(page), NEW_ONE)
    await expect(fresh).toContainText(
      "No test. This data does not say how large orders were."
    )
    await expect(
      fresh.getByRole("button", { name: /^Assign to the real-money bot/ })
    ).toBeEnabled()
    // The scores of a night with what they mean in money.
    const scored = await openRow(await backToAll(page), LEARNED_12)
    await expect(scored).toContainText(
      "In 90 days $100 became between $40 and $900"
    )
    await expect(scored.getByRole("link", { name: "Test it" })).toHaveAttribute(
      "href",
      "/backtest?rule=version%3Alearned-odds%4012"
    )
    await looksRight(page, "strategy-scored")
    await expectNoSidewaysScroll(page)
  })

  test("keeps the owner's own rules in a list of their own", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    const yours = panel(main, "Your own")
    await expect(row(yours, "A rule of your own")).toHaveCount(1)
    const own = await openRow(yours, "My patient one")
    await expect(own).toContainText("The newest of its 2 backtests")
    await expect(own).toContainText("K Profit Score")
    await expect(own).toContainText(
      "In 90 days $100 became between $30 and $4,000"
    )
  })

  test("proposes what did better in the last days, and moves a bot by one press", async ({
    page,
    context,
  }) => {
    const main = await open(page, context)
    await main.getByRole("button", { name: /^Suggestions/ }).click()
    const proposal = main.getByRole("listitem").filter({ hasText: CARD })
    await expect(proposal).toContainText("in place of Learned odds 5")
    await looksRight(page, "strategies-proposal")
    // Nobody pressed yet, so the bot still has version 5.
    await expect(row(main, LEARNED_5)).toContainText(
      "Paper has it, not running"
    )
    await proposal.getByRole("button", { name: /^Move the paper bot/ }).click()
    const dialog = page.getByRole("dialog", { name: "Trade this version?" })
    await expect(dialog.getByRole("table")).toContainText(LEARNED_10)
    await dialog.getByRole("button", { name: /^Move the paper bot/ }).click()
    await expect(row(main, LEARNED_10)).toContainText(
      "Paper has it, not running"
    )
    await expect(row(main, LEARNED_5)).not.toContainText("Paper has it")
    // The better version is on duty: nothing is left to propose for this bot.
    await expect(proposal).toHaveCount(0)
    await expect(
      main.getByRole("list", { name: "Bots without a suggestion" })
    ).toContainText(
      /No suggestion for the paper bot\. None of the \d+ (other )?versions/
    )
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
    const favorites = await openRow(main, LEARNED_12)
    await favorites
      .getByRole("button", {
        name: `Assign to the real-money bot: ${LEARNED_12}`,
      })
      .click()
    // First every asset class with what the bot trades then, each with both scores.
    const dialog = page.getByRole("dialog", { name: "Trade this strategy?" })
    const picked = dialog.getByRole("table")
    await expect(picked).toContainText("Crypto")
    await expect(picked).toContainText(LEARNED_12)
    await expect(picked).toContainText(/\d+ out of 100, (Good|Fair|Bad)/)
    await looksRight(page, "strategies-confirm")
    await dialog.getByRole("button", { name: "Not now" }).click()
    await expect(dialog).toBeHidden()
    await expect(favorites).not.toContainText("Assigned to the real-money bot")
    await favorites
      .getByRole("button", { name: /^Assign to the real-money bot/ })
      .click()
    await dialog.getByRole("button", { name: "Trade this strategy" }).click()
    await expect(dialog).toBeHidden()
    await expect(favorites).toContainText(
      "is assigned. The next start trades it."
    )
    await expect(favorites).toContainText("Assigned to the real-money bot")
    const all = await backToAll(page)
    await expect(row(all, LEARNED_12)).toContainText(
      "Real money has it, not running"
    )
    // The paper bot keeps its own.
    await expect(row(all, LEARNED_5)).toContainText("Paper has it, not running")
    await expect(row(all, LEARNED_5)).not.toContainText("Real money has it")
    const settings = await openBot(page, "/bot?tab=setup")
    const strategy = panel(settings, "Strategy")
    await expect(strategy).toContainText("Learned odds 12")
    await strategy.getByRole("link", { name: "All strategies" }).click()
    await expect(page).toHaveURL(/\/strategies$/)
  })

  test("puts what a bot made beside its test on the Bot page", async ({
    page,
    context,
  }) => {
    await ask(context, "strategies", true)
    const bot = await openBot(page, "/bot?side=paper")
    const against = panel(bot, "Against the tests")
    await expect(against).toContainText(/Trades found.*\d×2 of [\d.]+ expected/)
    await expect(against).toContainText("Too early to tell")
    await expect(against).toContainText(/[+−][\d.]+¢ in the tests/)
    await expect(against).toContainText(
      "It takes 30 trades on 5 days to tell luck from a difference."
    )
    await looksRight(page, "bot-strategy")
    // What the strategy is stands on its own page, one press away.
    await show(bot, "Settings")
    await panel(bot, "Strategy").getByRole("link", { name: LEARNED_5 }).click()
    await expect(page).toHaveURL(/\/strategies\/learned-odds@5$/)
  })

  test("shows each strategy of a bot that trades two at once with its own trades", async ({
    page,
    context,
  }) => {
    let main = await open(page, context, "several")
    const paperOn = (place: Locator, coin: string): Locator =>
      place.getByRole("rowheader", { name: `${coin} on paper` })
    // What the one bought on Bitcoin and the other on Ethereum stays apart.
    for (const [title, coin, other] of [
      [LEARNED_5, "Bitcoin", "Ethereum"],
      [LEARNED_2, "Ethereum", "Bitcoin"],
    ] as const) {
      // The line names every coin of its tests, and its page the one that the bot trades.
      await expect(pressOf(main, title)).toContainText(coin)
      const held = await openRow(main, title)
      await expect(held).toContainText("Assigned to the paper bot")
      await expect(paperOn(held, coin)).toHaveCount(1)
      await expect(paperOn(held, other)).toHaveCount(0)
      main = await backToAll(page)
    }
    await looksRight(page, "strategies-several")
    const bot = await openBot(page, "/bot?side=paper")
    const parts = panel(bot, "By strategy").getByRole("row")
    for (const [coin, title] of [
      ["Bitcoin", LEARNED_5],
      ["Ethereum", LEARNED_2],
    ] as const) {
      const line = parts.filter({ hasText: title })
      await expect(line).toContainText(coin)
      await expect(line).toContainText(/1 of [\d.]+/)
    }
    await looksRight(page, "bot-several")
  })

  test("shows a strategy on whole hours with its test, its scores and the bot that trades it", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "hours")
    const HOURS = "Bitcoin (hourly levels, last 15 minutes)"
    expect((await order(main))[0]).toBe(HOURLY)
    await expect(row(main, HOURLY)).toContainText("Paper trades it")
    const hours = await openRow(main, HOURLY)
    await expect(hours).toContainText("Assigned to the paper bot")
    await expect(
      hours.getByRole("rowheader", { name: `${HOURS} test`, exact: true })
    ).toHaveCount(1)
    await expect(hours).toContainText("K Profit Score")
    await expect(hours).toContainText(
      "In 90 days $100 became between $120 and $540"
    )
    await expect(hours.getByRole("link", { name: "Test it" })).toHaveAttribute(
      "href",
      "/backtest?rule=version%3Aladder-above-98%401"
    )
    await looksRight(page, "strategies-hours")
    const bot = await openBot(page, "/bot?side=paper&tab=live")
    const line = await openTraded(bot, "Bitcoin Hourly levels")
    await expect(line).toContainText("YES called at 2:47 PM")
    await show(bot, "Settings")
    await expect(
      panel(bot, "Strategies").getByRole("link", { name: HOURLY })
    ).toHaveAttribute("href", "/strategies/ladder-above-98@1")
  })

  test("asks before another strategy ends the paper run", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "proof")
    const wanted = await openRow(main, LEARNED_12)
    const button = wanted.getByRole("button", {
      name: `Assign to the paper bot: ${LEARNED_12}`,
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
    await expect(wanted).toContainText("Assigned to the paper bot")
  })

  test("asks before a proposal ends the paper run, and says what goes with it", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "proof")
    await main.getByRole("button", { name: /^Suggestions/ }).click()
    const proposal = main.getByRole("listitem").filter({ hasText: CARD })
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
    const assign = async (from: Locator, name: string): Promise<void> =>
      (await openRow(from, name))
        .getByRole("button", { name: `Assign to the real-money bot: ${name}` })
        .click()
    const its = seen(page.getByRole("main")).getByText(
      "Assigned to the real-money bot"
    )
    const dialog = page.getByRole("dialog")
    // Nobody chose a strategy for this bot yet, so there is none to lose.
    await assign(main, LEARNED_12)
    await dialog.getByRole("button", { name: "Trade this strategy" }).click()
    await expect(dialog).toBeHidden()
    await expect(its.first()).toBeVisible()
    await assign(await backToAll(page), LEARNED_10)
    await expect(dialog).toContainText(
      "The real-money bot has a strategy already. This one takes its place."
    )
    await expect(
      dialog.getByRole("link", { name: "Change the strategies" })
    ).toHaveAttribute("href", "/bot?tab=setup")
    await looksRight(page, "strategies-in-place-of-one")
    await dialog.getByRole("button", { name: "Trade only this one" }).click()
    await expect(dialog).toBeHidden()
    await expect(its.first()).toBeVisible()
    const all = await backToAll(page)
    const has = (name: string): Locator =>
      row(all, name).getByText("Real money has it, not running")
    await expect(has(LEARNED_10)).toHaveCount(1)
    await expect(has(LEARNED_12)).toHaveCount(0)
  })

  test("does not undo a change that came after the page, and shows it", async ({
    page,
    context,
    problems,
  }) => {
    const main = await open(page, context)
    const wanted = await openRow(main, LEARNED_12)
    await wanted
      .getByRole("button", {
        name: `Assign to the real-money bot: ${LEARNED_12}`,
      })
      .click()
    await assignElsewhere(page, "real", "version:learned-odds@10")
    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: /^Trade/ }).click()
    await expect(dialog.getByRole("alert")).toContainText(
      "have changed since this was prepared, so nothing was changed"
    )
    const now = dialog.getByRole("region", { name: "What the bot trades now" })
    await expect(now).toContainText(LEARNED_10)
    await looksRight(page, "strategies-plan-changed")
    // The question now is about that plan, and the same press goes through.
    await expect(dialog).toContainText(
      "The real-money bot has a strategy already. This one takes its place."
    )
    await dialog.getByRole("button", { name: /^Trade/ }).click()
    await expect(dialog).toBeHidden()
    await expect(wanted).toContainText("Assigned to the real-money bot")
    await refusedOnce(problems)
  })

  test("asks before it ends a paper run that began after the page was loaded", async ({
    page,
    context,
    problems,
  }) => {
    const main = await open(page, context, "set")
    const wanted = await openRow(main, LEARNED_12)
    await wanted
      .getByRole("button", { name: `Assign to the paper bot: ${LEARNED_12}` })
      .click()
    const dialog = page.getByRole("dialog")
    await startPaperRunElsewhere(page)
    await dialog.getByRole("button", { name: "Trade only this one" }).click()
    // The button that ends the run is never there without the question about it.
    await expect(
      dialog.getByRole("button", { name: "End the run and assign" })
    ).toBeEnabled()
    await expect(dialog).toContainText("End the paper run?")
    await expect(dialog).toContainText("which cannot be taken up again")
    await expect(
      dialog.getByRole("region", { name: "What the bot trades now" })
    ).toContainText("It is on the paper run.")
    await looksRight(page, "strategies-paper-run-elsewhere")
    await dialog.getByRole("button", { name: "Not now" }).click()
    await expect(dialog).toBeHidden()
    await expect(wanted).not.toContainText("Assigned to the paper bot")
    await refusedOnce(problems)
  })

  test("says why a proposal moved nothing and what that bot trades now, also when no other is left", async ({
    page,
    context,
    problems,
  }) => {
    const main = await open(page, context)
    await main.getByRole("button", { name: /^Suggestions/ }).click()
    const proposal = main.getByRole("listitem").filter({ hasText: CARD })
    await proposal.getByRole("button", { name: /^Move the paper bot/ }).click()
    // An agent was faster. It gave each bot one for which nothing better is known.
    await assignElsewhere(page, "real", "version:learned-odds@10")
    await assignElsewhere(page, "paper", "version:above-98@2")
    const dialog = page.getByRole("dialog", { name: "Trade this version?" })
    await dialog.getByRole("button", { name: /^Move the paper bot/ }).click()
    await expect(dialog).toBeHidden()
    await expect(row(main, NEW_ONE)).toContainText("Paper")
    await expect(proposal).toHaveCount(0)
    await expect(
      main.getByRole("button", { name: "Suggestions", exact: true })
    ).toBeVisible()
    await expect(
      main.getByText("have changed since this was prepared")
    ).toBeVisible()
    await expect(
      main.getByRole("region", { name: "What the paper bot trades now" })
    ).toContainText(NEW_ONE)
    await looksRight(page, "strategies-proposal-refused")
    await refusedOnce(problems)
  })

  test("asks before one strategy takes the place of several", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "set")
    const wanted = await openRow(main, LEARNED_12)
    const button = wanted.getByRole("button", {
      name: `Assign to the paper bot: ${LEARNED_12}`,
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
    await expect(wanted).toContainText("Assigned to the paper bot")
  })

  test("deletes a saved rule after asking", async ({ page, context }) => {
    const main = await open(page, context)
    const own = await openRow(main, "My patient one")
    await own.getByRole("button", { name: "Delete My patient one" }).click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete the strategy" })
      .click()
    // Its page is gone, so the list comes next.
    await expect(page).toHaveURL(/\/strategies$/)
    await expect(row(await settled(page), "My patient one")).toHaveCount(0)
    await page.reload()
    await expect(row(await settled(page), "My patient one")).toHaveCount(0)
  })

  test("still lists the strategies when nothing answers", async ({
    page,
    context,
  }) => {
    const main = await open(page, context, "failed")
    await expect(main.getByRole("alert")).toContainText("did not answer")
    await expect(row(main, LEARNED_12)).toHaveCount(1)
    // What could not be read is not "nothing".
    await expect(panel(main, "Live against the tests")).toContainText(
      "The record could not be read"
    )
  })
})
