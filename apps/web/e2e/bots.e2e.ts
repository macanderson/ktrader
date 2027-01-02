/**
 * Many bots at once: the list of them, how those with real money share the capital, a new
 * one, the profit and loss of one run, and the page of a strategy version with every run it
 * took part in. All on the scene "many" of `bot-many.ts`, whose numbers are made up.
 */
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import { ask, looksRight, openAt, panel, settled, show } from "./bot.support"
import { expectNoSidewaysScroll } from "./news-flow.support"
import { test } from "./support"

const rowOf = (within: Locator, name: string): Locator =>
  within
    .getByRole("row")
    .filter({ has: within.page().getByRole("link", { name, exact: true }) })

/** Unfolds the paper bots beside the main one. */
const showOthers = (main: Locator) =>
  main.getByRole("button", { name: /^Other paper bots/ }).click()

/** Opens the settings of a bot in the row of the list with its name. */
async function openBot(page: Page, main: Locator, name: string) {
  await rowOf(main, name).getByRole("link", { name, exact: true }).click()
  await expect(
    page.getByRole("heading", { level: 1, name, exact: true })
  ).toBeVisible()
  return settled(page)
}

test.describe("Bots", () => {
  test("lists every bot with its share, its trades against the tests, and its profit", async ({
    page,
    context,
  }) => {
    await ask(context, "many")
    const main = await openAt(page, "/bots")
    const real = panel(main, "Real money")
    await expect(real).toContainText("$640.00 to trade with")
    await expect(rowOf(real, "Real money")).toContainText(
      /60%\$384\.00.*1\.47×.*44 of 30.*\+\$48\.24/
    )
    await expect(rowOf(real, "Ether")).toContainText(
      /Running, Ethereum.*40%\$256\.00.*0\.60×.*9 of 15.*−\$0\.80/
    )
    const paper = panel(main, "Paper")
    // Only the main paper bot shows what it made, until somebody asks for the others.
    await expect(rowOf(paper, "Paper")).toHaveCount(1)
    await expect(rowOf(paper, "Solana")).toHaveCount(0)
    await showOthers(main)
    for (const name of ["Paper", "Above 98¢ once", "Solana"])
      await expect(rowOf(paper, name)).toHaveCount(1)
    await expectNoSidewaysScroll(page)
    await looksRight(page, "bots")

    // One that was put away keeps its page and its runs.
    await expect(main).not.toContainText("First try")
    await main.getByRole("button", { name: "Put away (1)" }).click()
    const away = await openBot(page, main, "First try")
    await expect(panel(away, "Profit and loss")).toContainText("−$43.50")
  })

  test("shares out the capital only when it comes to 100%", async ({
    page,
    context,
  }) => {
    await ask(context, "many", true)
    const main = await openAt(page, "/bots")
    await main.getByRole("button", { name: "Change shares" }).click()
    const form = page.getByRole("dialog", { name: "Share out the capital" })
    await expect(form.getByText("Together")).toBeVisible()
    await form.getByLabel("Real money", { exact: true }).fill("75")
    await expect(form).toContainText("115%, 15% too much")
    await form.getByRole("button", { name: "Share it out" }).click()
    await expect(form.getByRole("alert")).toContainText("100%")
    await looksRight(page, "bots-shares")
    await form.getByLabel("Ether", { exact: true }).fill("25")
    await form.getByRole("button", { name: "Share it out" }).click()
    await expect(form).toHaveCount(0)
    const real = panel(main, "Real money")
    await expect(rowOf(real, "Real money")).toContainText("75%")
    await expect(rowOf(real, "Ether")).toContainText("25%")
  })

  test("makes a paper bot, renames it, and puts it away", async ({
    page,
    context,
  }) => {
    await ask(context, "many", true)
    const main = await openAt(page, "/bots")
    await main.getByRole("button", { name: "New bot" }).click()
    const form = page.getByRole("dialog", { name: "New bot" })
    await form
      .getByLabel("Strategy", { exact: true })
      .selectOption({ label: "Favorites above 98¢ 1: once a window" })
    await form.getByLabel("Name", { exact: true }).fill("Tryout")
    await looksRight(page, "bots-new")
    await form.getByRole("button", { name: "Make and start it" }).click()
    // What it will trade is shown once more, with both scores, before the bot is made.
    const question = page.getByRole("dialog", {
      name: 'Make the bot "Tryout"?',
    })
    await expect(question).toContainText("Favorites above 98¢ 1")
    await looksRight(page, "bots-new-question")
    await question.getByRole("button", { name: "Make and start it" }).click()
    await expect(form).toHaveCount(0)
    await showOthers(main)
    await expect(rowOf(panel(main, "Paper"), "Tryout")).toContainText(
      "Favorites above 98¢ 1"
    )

    const bot = await openBot(page, main, "Tryout")
    await show(bot, "Settings")
    const about = panel(bot, "This bot")
    await about.getByRole("button", { name: "Rename" }).click()
    const rename = page.getByRole("dialog", { name: "Rename the bot" })
    await rename.getByLabel("Name", { exact: true }).fill("Keeper")
    await rename.getByRole("button", { name: "Rename it" }).click()
    await expect(rename).toHaveCount(0)
    await expect(
      bot.getByRole("heading", { level: 1, name: "Keeper" })
    ).toBeVisible()

    await about.getByRole("button", { name: "Put away" }).click()
    await page.getByRole("button", { name: "Stop and put away" }).click()
    await expect(about.getByRole("button", { name: "Put away" })).toHaveCount(0)
    const list = await openAt(page, "/bots")
    await showOthers(list)
    await expect(rowOf(panel(list, "Paper"), "Keeper")).toHaveCount(0)
    await expect(
      list.getByRole("button", { name: "Put away (2)" })
    ).toBeVisible()
  })

  test("makes the paper bots of the versions that have none, after one question", async ({
    page,
    context,
  }) => {
    await ask(context, "many", true)
    const main = await openAt(page, "/bots")
    const paper = panel(main, "Paper")
    const names = STRATEGY_VERSIONS.filter(
      ({ id, rule }) =>
        // What the paper bots of the scene trade alone, and the versions that wait for a test of two bots.
        !["learned-odds@12", "learned-odds@13", "above-98@1"].includes(id) &&
        rule.pace === undefined
    )
    await expect(paper).toContainText(
      `${names.length} strategy versions have no paper bot`
    )
    const makes = `Make ${names.length} paper bots`
    await paper.getByRole("button", { name: makes }).click()
    const question = page.getByRole("dialog", { name: `${makes}?` })
    await expect(question).toContainText("Learned odds 1")
    await expect(question).toContainText("Favorites above 98¢ 2")
    await looksRight(page, "bots-each-version")
    await question.getByRole("button", { name: "Make and start" }).click()
    await expect(question).toHaveCount(0, { timeout: 60_000 })
    await showOthers(main)
    await expect(rowOf(paper, "Favorites above 98¢ 2")).toHaveCount(1)
    await expect(paper).not.toContainText("no paper bot")
    await expect(paper.getByRole("button", { name: /^Make/ })).toHaveCount(0)
  })

  test("goes on with the other paper bots when the answer for one that was made is lost", async ({
    page,
    context,
    problems,
  }) => {
    await ask(context, "many", true)
    const asked: string[] = []
    await page.route("**/api/bots", async (route) => {
      if (route.request().method() !== "POST") return route.continue()
      const { name } = route.request().postDataJSON() as { name: string }
      asked.push(name)
      if (asked.length !== 2) return route.continue()
      // The server makes it, and its answer does not arrive.
      await route.fetch()
      return route.abort()
    })
    const main = await openAt(page, "/bots")
    const paper = panel(main, "Paper")
    await paper.getByRole("button", { name: /^Make \d+ paper bots$/ }).click()
    const question = page.getByRole("dialog")
    const title = question.getByRole("heading")
    const count = Number(/\d+/.exec((await title.textContent()) ?? "")?.[0])
    const yes = question.getByRole("button", { name: "Make and start" })
    await yes.click()
    await expect(question.getByRole("alert")).toBeVisible()
    // The two that are on the list are no longer part of the question.
    await expect(title).toHaveText(`Make ${count - 2} paper bots?`)
    await yes.click()
    await expect(question).toHaveCount(0, { timeout: 60_000 })
    expect(asked).toHaveLength(count)
    expect(new Set(asked).size).toBe(count)
    // The browser logs the answer that was lost, and nothing else.
    expect(problems).toHaveLength(2)
    expect(problems.join()).toMatch(/api\/bots .*ERR_FAILED/)
    problems.length = 0
    await expect(paper).not.toContainText("no paper bot")
  })

  test("asks a new bot with real money for one contract type and a share of the capital", async ({
    page,
    context,
  }) => {
    await ask(context, "many", true)
    const main = await openAt(page, "/bots")
    await main.getByRole("button", { name: "New bot" }).click()
    const form = page.getByRole("dialog", { name: "New bot" })
    await form.getByRole("button", { name: "Real money", exact: true }).click()
    // Kalshi nets YES and NO of one market in an account, so no two bots trade the same contracts.
    const offered = form
      .getByLabel("Contracts", { exact: true })
      .getByRole("option")
    await expect(offered.filter({ hasText: "Solana" })).toHaveCount(1)
    for (const taken of ["Bitcoin", "Ethereum"])
      await expect(offered.filter({ hasText: taken })).toHaveCount(0)
    await form.getByLabel("Share of the capital", { exact: true }).fill("20")
    // The two others give it up in proportion, so that all of them still have 100%.
    await expect(form).toContainText("48%")
    await expect(form).toContainText("32%")
    await looksRight(page, "bots-new-real")
    await form.getByRole("switch", { name: "Start it now" }).click()
    await form.getByLabel("Name", { exact: true }).fill("Third")
    await form.getByRole("button", { name: "Make it" }).click()
    await page
      .getByRole("dialog", { name: 'Make the bot "Third"?' })
      .getByRole("button", { name: "Make it" })
      .click()
    await expect(form).toHaveCount(0)
    const real = panel(main, "Real money")
    await expect(rowOf(real, "Third")).toContainText("20%")
    await expect(rowOf(real, "Real money")).toContainText("48%")
    await expect(rowOf(real, "Ether")).toContainText("32%")
  })

  test("shows how each trade of a run began and ended, its edge, and an earlier run", async ({
    page,
    context,
  }) => {
    await ask(context, "many")
    const main = await openAt(page, "/bot?bot=paper")
    const run = panel(main, "Profit and loss")
    await expect(run).toContainText("−$260.40")
    const against = panel(main, "Against the tests")
    await expect(against).toContainText("0.92×")
    await expect(against).toContainText("33 of 36 expected")
    await expect(against).toContainText("−$260.40 against +$82.15")
    const trades = panel(main, "Trades").getByRole("row")
    await expect(trades.nth(1)).toContainText(
      /60 at 72¢.*Held to the close, won.*\+2\.5¢.*\+\$16\.20/
    )
    await expect(
      trades.filter({ hasText: "Held to the close, lost: it ended DOWN" })
    ).not.toHaveCount(0)
    // Sold before the close: the sale stands where the result would.
    const sold = trades.filter({ hasNotText: "Held to the close" })
    await expect(sold.nth(1)).toContainText(/60 at \d+¢.*60 at \d+¢/)
    await expectNoSidewaysScroll(page)
    await looksRight(page, "bot-run")

    await panel(main, "Runs")
      .getByRole("button", { name: /^Show the run of Dec 20/ })
      .click()
    await expect(run).toContainText("+$126.00")
    await expect(against).toContainText("30 of 30 expected")
    await expect(page).toHaveURL(/[?&]run=/)
  })

  test("shows on the page of a strategy version every run it took part in, and opens one", async ({
    page,
    context,
  }) => {
    await ask(context, "many")
    const main = await openAt(page, "/strategies/learned-odds@13")
    await expect(
      main.getByRole("heading", { level: 1, name: "Learned odds 13" })
    ).toBeVisible()
    const runs = panel(main, "Its runs")
    await expect(runs.getByRole("row")).toHaveCount(3)
    await expect(runs).toContainText(/Ether, Ethereum.*9 of 15.*−\$0\.80/)
    await expect(runs).toContainText(/Solana, Solana.*6 of 10.*−\$40\.00/)
    await expect(panel(main, "Its tests")).toBeVisible()
    await expect(panel(main, "The rule")).toContainText("Never early")
    await expectNoSidewaysScroll(page)
    await looksRight(page, "strategy-version")

    await runs.getByRole("row").nth(2).getByRole("link").click()
    await expect(page).toHaveURL(/\/bot\?.*bot=b00003/)
    const bot = await settled(page)
    await expect(panel(bot, "Profit and loss")).toContainText("−$40.00")
  })
})
