/**
 * What the tests of the Bot page, the Strategies page and the setups share: a scene of
 * `bot-samples.ts` by its cookie, and the parts of the Bot page by their names.
 */
import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { type BotCommand, PATHS } from "../app/bot/api"
import { type BotSide, withBot } from "../app/bot/side"

import type { BotScene } from "./bot-samples"
import { accessibilityProblems, seen, test } from "./support"

export const SCREENS = "test-results/screens"

/** Asks for a scene. With `own`, for documents that no other test reads or changes. */
export async function ask(
  context: BrowserContext,
  scene: BotScene,
  own = false
): Promise<string> {
  const info = test.info()
  const { baseURL } = info.project.use
  if (!baseURL) throw new Error("The tests need a base URL.")
  const name = own
    ? `bot-${scene}.${info.project.name}-${info.testId}`
    : `bot-${scene}`
  await context.addCookies([
    { name: "ktrader-sample", value: name, url: baseURL },
  ])
  return name
}

/** Gives a bot a command the way another device or an agent does, while the page stays as it is. */
async function commandElsewhere(
  page: Page,
  side: BotSide,
  command: BotCommand
): Promise<void> {
  const answer = await page.request.post(withBot(PATHS.commands, side), {
    data: command,
    headers: { "sec-fetch-site": "same-origin" },
  })
  expect(answer.status()).toBe(200)
}

export const assignElsewhere = (
  page: Page,
  side: BotSide,
  strategy: string
): Promise<void> => commandElsewhere(page, side, { kind: "assign", strategy })

export const startPaperRunElsewhere = (page: Page): Promise<void> =>
  commandElsewhere(page, "paper", { kind: "paper_run", starts: true })

/** The one refusal of a test that changed the bot elsewhere is no error of the page. Anything else that went wrong stays one. */
export async function refusedOnce(problems: string[]): Promise<void> {
  const known = /^409: .*\/api\/bot\/commands\?|^console: .* status of 409 /
  await expect
    .poll(() => problems.filter((one) => known.test(one)))
    .toHaveLength(2)
  const others = problems.filter((one) => !known.test(one))
  problems.splice(0, problems.length, ...others)
}

/** What the paper bot does right now. The page itself opens on the profit and loss of its run. */
export const open = (page: Page): Promise<Locator> =>
  openAt(page, "/bot?side=paper&tab=live")
/** The same for the bot with real money. */
export const openReal = (page: Page): Promise<Locator> =>
  openAt(page, "/bot?tab=live")

/** Opens a page of the bot and waits until what was read is there in place of the placeholders. */
export async function openAt(page: Page, path: string): Promise<Locator> {
  await page.goto(path)
  return settled(page)
}

export async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  // It is the name of the bot.
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible()
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

export async function looksRight(page: Page, name: string): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  // For looking at: test-results/screens/phone/bot-running.png and so on.
  await page.screenshot({
    path: `${SCREENS}/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

export const panel = (main: Locator, name: string): Locator =>
  main.getByRole("region", { name, exact: true })

/**
 * Has the page ask the server again, as it does when somebody comes back to it, until `holds`
 * is true. By itself it asks every 10 or 15 seconds, and a test that waits for that costs CI as
 * much. `lib/poll.test.ts` proves the seconds, and the move to another account in `bot.e2e.ts`
 * waits for them in a real page. Not for a scene without a database on the Bot page itself: that
 * one then also asks for its runs, and the answer is an error.
 */
export async function askUntil(
  page: Page,
  holds: (soon: { timeout: number }) => Promise<void>
): Promise<void> {
  await expect(async () => {
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange"))
    )
    await holds({ timeout: 500 })
  }).toPass({ timeout: 30_000 })
}

/** The switch between the bots. Its value is the id of the one that is shown. */
export const botSwitch = (main: Locator): Locator =>
  main.getByLabel("Which bot to show", { exact: true })

/** Opens a part of the page and waits until what was read is there. */
export async function show(
  main: Locator,
  tab: "Profit and loss" | "Now" | "History" | "Settings"
): Promise<void> {
  await main
    .getByRole("group", { name: "Show" })
    .getByRole("button", { name: tab, exact: true })
    .click()
  await expect(main.getByRole("status")).toHaveCount(0)
}

/**
 * One strategy on one contract type, "Bitcoin 15-minute" for example: what it does now.
 * Pressed, it opens to every decision of the contract.
 */
export const traded = (main: Locator, name: string): Locator =>
  panel(main, "What it trades")
    .getByRole("listitem")
    .filter({
      has: main.page().getByRole("button", { name: new RegExp(`^${name}`) }),
    })

export const BITCOIN = "Bitcoin 15-minute"

/** Opens its row and gives it. */
export async function openRow(main: Locator, name = BITCOIN): Promise<Locator> {
  const row = traded(main, name)
  await row.getByRole("button", { name: new RegExp(`^${name}`) }).click()
  await expect(
    row.getByRole("link", { name: "Open this market" })
  ).toBeVisible()
  return row
}
