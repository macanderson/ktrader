/**
 * The setups on the Strategies page: strategies that were tested together in one account,
 * and that a bot takes over with one press. Every test has documents of its own. No bot
 * runs here and no order is placed anywhere.
 */
import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import type { BotScene } from "./bot-samples"
import {
  ask,
  askUntil,
  assignElsewhere,
  looksRight,
  open,
  openReal,
  panel,
  SCREENS,
  show,
  refusedOnce,
} from "./bot.support"
import { expectNoSidewaysScroll } from "./news-flow.support"
import { accessibilityProblems, explained, seen, test } from "./support"

const SEVEN = "Four coins, seven strategies"
const ALONE = "Bitcoin favorites only"
const FIVE = "Four coins, five strategies"
const BOTH = "Bitcoin, both rules"

/** The panel of the setups for the bot on paper, which it opens on. */
async function openSetups(
  page: Page,
  context: BrowserContext,
  scene: BotScene
): Promise<Locator> {
  await ask(context, scene, true)
  return backToSetups(page)
}

async function backToSetups(page: Page): Promise<Locator> {
  await page.goto("/strategies")
  const main = seen(page.getByRole("main"))
  const setups = panel(main, "Setups")
  await expect(setups).toBeVisible()
  await expect(
    setups
      .getByRole("group", { name: "For which bot" })
      .getByRole("button", { name: "Paper", exact: true })
  ).toHaveAttribute("aria-pressed", "true")
  return setups
}

const forRealMoney = (setups: Locator): Promise<void> =>
  setups
    .getByRole("group", { name: "For which bot" })
    .getByRole("button", { name: "Real money", exact: true })
    .click()

const setup = (setups: Locator, name: string): Locator =>
  setups.getByRole("listitem").filter({
    has: setups.page().getByRole("button", { name: new RegExp(`^${name}`) }),
  })

/** Opens a setup to what is in it and what its button does. */
async function openSetup(setups: Locator, name: string): Promise<Locator> {
  const found = setup(setups, name)
  const line = found.getByRole("button", { name: new RegExp(`^${name}`) })
  await line.click()
  await expect(line).toHaveAttribute("aria-expanded", "true")
  return found
}

/** The names of the setups in their order. */
const order = (setups: Locator): Promise<string[]> =>
  setups
    .getByRole("button", { name: /^(?!About )/, expanded: false })
    .evaluateAll((lines) =>
      lines.map((line) => line.querySelector("span span")?.textContent ?? "")
    )

/** Answers the question before a setup goes to the bot, once it has listed what the bot trades then. */
async function confirmSetup(page: Page, yes: string): Promise<void> {
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("table")).toContainText("Crypto")
  await dialog.getByRole("button", { name: yes, exact: true }).click()
  await expect(dialog).toBeHidden()
}

test.describe("Setups", () => {
  test("does not undo a change with real money that came after the page, and shows it", async ({
    page,
    context,
    problems,
  }) => {
    const setups = await openSetups(page, context, "choose")
    await forRealMoney(setups)
    const alone = await openSetup(setups, ALONE)
    await alone
      .getByRole("button", { name: /^Trade this setup with real money/ })
      .click()
    await assignElsewhere(page, "real", "version:learned-odds@5")
    const dialog = page.getByRole("dialog")
    const yes = dialog.getByRole("button", { name: "Trade this setup" })
    await yes.click()
    await expect(dialog.getByRole("alert")).toContainText(
      "have changed since this was prepared, so nothing was changed"
    )
    await expect(
      dialog.getByRole("region", { name: "What the bot trades now" })
    ).toContainText("Learned odds 5")
    await looksRight(page, "setups-plan-changed")
    await yes.click()
    await expect(dialog).toBeHidden()
    await expect(alone).toContainText("The next start trades this.")
    await refusedOnce(problems)
  })

  test("gives the bot with real money seven strategies with one click, and leaves its settings and its start to the owner", async ({
    page,
    context,
  }) => {
    const setups = await openSetups(page, context, "choose")
    await forRealMoney(setups)
    // The same scores and the same order as on paper.
    expect(await order(setups)).toEqual([FIVE, SEVEN, BOTH, ALONE])
    await expect(setup(setups, FIVE)).toContainText(
      "K Profit Score: 40 out of 100"
    )
    const seven = await openSetup(setups, SEVEN)
    await expect(seven.getByRole("group", { name: "K scores" })).toHaveCount(1)
    const button = await explained(seven, "What the button does")
    expect(button).toContain(
      "The bot trades the setup with the trading settings of the Bot page, which stay as they are."
    )
    expect(button).toContain("It begins when you start the bot.")
    await looksRight(page, "setups-real")
    await expectNoSidewaysScroll(page)
    const press = seven.getByRole("button", {
      name: `Trade this setup with real money: ${SEVEN}`,
    })
    await expect(press).toHaveText("Trade this setup")
    await press.click()
    const dialog = page.getByRole("dialog", {
      name: "Trade these strategies with real money?",
    })
    await expect(dialog).toContainText("All of them in one account")
    // The head of the asset class, and a line for each strategy.
    await expect(dialog.getByRole("rowheader")).toHaveCount(8)
    // The list is longer than a phone, and the question and the buttons are in view all the same.
    await expect(dialog.getByRole("heading")).toBeInViewport()
    await expect(
      dialog.getByRole("button", { name: "Trade this setup" })
    ).toBeInViewport()
    await looksRight(page, "setups-confirm")
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/setups-confirm-view.png`,
    })
    await confirmSetup(page, "Trade this setup")

    await expect(setups).toContainText(
      "7 strategies are assigned. The next start trades them."
    )
    await askUntil(page, (soon) =>
      expect(seven).toContainText("The next start trades this.", soon)
    )
    await expect(press).toHaveCount(0)
    // The others stay one press away.
    const five = await openSetup(setups, FIVE)
    await expect(
      five.getByRole("button", { name: /^Trade this setup with real money/ })
    ).toHaveCount(1)
    await looksRight(page, "setups-real-chosen")

    // Nothing is started, and nothing else has changed.
    const main = await openReal(page)
    const status = panel(main, "Bot status")
    await expect(status).toContainText("Nothing trades now.")
    // The account is all predictions cash, also what the bot can't use yet.
    await expect(status).toContainText("Account$437.38$437.38 in cash")
    await expect(status).toContainText(
      "The bot can't use $25.00 of your balance yet: Kalshi keeps it ready for other contracts. The bot moves it once it trades."
    )
    await expect(
      status.getByRole("link", { name: "Move it on Kalshi" })
    ).toHaveAttribute("href", "https://kalshi.com/account/exchange-indexes")
    await expect(
      main.getByRole("button", { name: "Start the bot" })
    ).toBeVisible()
    await show(main, "History")
    const commands = panel(main, "Commands").getByRole("listitem")
    await expect(commands).toHaveCount(1)
    await expect(commands).toContainText(
      "Assign 7 strategies on Bitcoin, Bitcoin (hourly levels, last 15 minutes), Ethereum, Solana, and XRP"
    )
    await show(main, "Settings")
    await expect(panel(main, "Trading settings")).toContainText(
      "Trade size10Contracts each time"
    )
    await expect(panel(main, "Limits")).toContainText("Loss in a day$60.00")

    // The bot moves that cash by itself, until somebody switches it off.
    const change = panel(main, "Trading settings").getByRole("button", {
      name: "Change settings",
    })
    const form = page.getByRole("dialog", { name: "Change trading settings" })
    const moves = form.getByRole("switch", {
      name: "Use the cash in every part of the account",
    })
    await change.click()
    await expect(moves).toBeChecked()
    await moves.click()
    expect(await accessibilityProblems(page)).toEqual([])
    await form.getByRole("button", { name: "Save settings" }).click()
    await expect(form).toHaveCount(0)
    // What was saved stands beside the button, and a phone has room for it too.
    await expect(panel(main, "Trading settings")).toContainText(
      "The trading settings are saved."
    )
    await expectNoSidewaysScroll(page)
    await looksRight(page, "settings-saved")
    await change.click()
    await expect(moves).not.toBeChecked()
  })

  test("starts over with one click on the setup that an older bot can trade", async ({
    page,
    context,
  }) => {
    // It is on with other limits than those of a first start.
    const setups = await openSetups(page, context, "running")
    // This bot is of before several strategies and nightly numbers, so it gets the one that it can trade.
    expect(await order(setups)).toEqual(["Bitcoin favorites only"])
    await expect(setups).toContainText(
      'A newer version of the bot trades "Four coins, seven strategies", "Four coins, five strategies", "Bitcoin, both rules", and "Learned odds 12'
    )
    const only = await openSetup(setups, "Bitcoin favorites only")
    const start = await explained(only, "What a start does")
    expect(start).toContain("It opens a new paper account with $100.")
    expect(start).toContain("at 50% of the Kelly stake")
    expect(start).toContain("There is no limit on a loss.")
    await looksRight(page, "setups-older-bot")
    await only
      .getByRole("button", { name: /^Start over with \$100 on/ })
      .click()
    await confirmSetup(page, "Start over with $100")
    await askUntil(page, (soon) =>
      expect(only).toContainText("The bot is on with this.", soon)
    )
    const main = await open(page)
    await expect(
      main.getByRole("button", { name: "Stop the bot" })
    ).toBeVisible()
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Start over with $100 on Learned odds")
  })

  test("starts over on seven strategies with one click, and on another setup from there", async ({
    page,
    context,
  }) => {
    const setups = await openSetups(page, context, "set")
    // Each one has the scores of its nightly test, and the highest K Profit Score stands first.
    expect(await order(setups)).toEqual([FIVE, SEVEN, BOTH, ALONE])
    expect(await explained(setups, "Setups")).toContain(
      "the highest K Profit Score first"
    )
    const seven = await openSetup(setups, SEVEN)
    await expect(seven).toContainText(
      "Ethereum, Solana, and XRP, 25% of the stake each to start with: Learned odds 12"
    )
    await expect(seven).toContainText(
      "Bitcoin (hourly levels, last 15 minutes), 25% of the stake to start with: Hourly levels above 98¢ 1"
    )
    await expect(seven).toContainText(
      "These scores come from 60 days of prices, Oct 28 to Dec 27. Ethereum, Solana, and XRP are in the test only from Nov 27 on. Their data begins there."
    )
    await looksRight(page, "setups")
    await expectNoSidewaysScroll(page)
    const over = (name: string): Locator =>
      setup(setups, name).getByRole("button", {
        name: `Start over with $100 on ${name}`,
      })
    await over(SEVEN).click()
    await confirmSetup(page, "Start over with $100")
    await expect(setups).toContainText("The bot is started on 7 strategies.")
    await askUntil(page, (soon) =>
      expect(setup(setups, SEVEN)).toContainText(
        "The bot is on with this.",
        soon
      )
    )
    await expect(over(SEVEN)).toHaveCount(0)
    const newest = async (): Promise<Locator> => {
      const main = await open(page)
      await show(main, "History")
      return panel(main, "Commands").getByRole("listitem").first()
    }
    await expect(await newest()).toContainText(
      "Start over with $100 on 7 strategies on Bitcoin, Bitcoin (hourly levels, last 15 minutes), Ethereum, Solana, and XRP"
    )
    // The others stay one click away.
    await backToSetups(page)
    await expect(setup(setups, SEVEN)).toContainText("The bot is on with this.")
    await openSetup(setups, BOTH)
    await over(BOTH).click()
    await confirmSetup(page, "Start over with $100")
    await expect(setups).toContainText("The bot is started on 2 strategies.")
    await expect(await newest()).toContainText(
      "Start over with $100 on 2 strategies on Bitcoin"
    )
  })

  test("follows a bot that was changed somewhere else while the page is open", async ({
    page,
    context,
  }) => {
    const setups = await openSetups(page, context, "set")
    const both = setup(setups, BOTH)
    await expect(both).not.toContainText("The bot is on with this.")
    const other = await context.newPage()
    const elsewhere = await backToSetups(other)
    await openSetup(elsewhere, BOTH)
    await setup(elsewhere, BOTH)
      .getByRole("button", { name: `Start over with $100 on ${BOTH}` })
      .click()
    await confirmSetup(other, "Start over with $100")
    await expect(elsewhere).toContainText("The bot is started on 2 strategies.")
    await other.close()
    await askUntil(page, (soon) =>
      expect(both).toContainText("The bot is on with this.", soon)
    )
  })

  test("says that a bot is too old for a setup, and offers no button that the server would refuse", async ({
    page,
    context,
  }) => {
    const setups = await openSetups(page, context, "off")
    await expect(setups).toContainText(
      "The bot on your server is too old for this setup."
    )
    for (const name of await order(setups))
      await expect(
        (await openSetup(setups, name)).getByRole("button", {
          name: /^Start over/,
        })
      ).toHaveCount(0)
  })
})
