/**
 * What the tests of the Bot page, the Strategies page and the setups share: a scene of
 * `bot-samples.ts` by its cookie, and the parts of the Bot page by their names.
 */
import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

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

/** The paper bot's page. */
export const open = (page: Page): Promise<Locator> =>
  openAt(page, "/bot?side=paper")
/** What the page opens on. */
export const openReal = (page: Page): Promise<Locator> => openAt(page, "/bot")

/** Opens a page of the bot and waits until what was read is there in place of the placeholders. */
export async function openAt(page: Page, path: string): Promise<Locator> {
  await page.goto(path)
  return settled(page)
}

export async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  await expect(
    main.getByRole("heading", { name: "Bot", exact: true })
  ).toBeVisible()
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

/** The switch between the two bots, and which one it says is shown. */
export const sideButton = (main: Locator, name: string): Locator =>
  main
    .getByRole("group", { name: "Which bot to show" })
    .getByRole("button", { name, exact: true })

/** Opens a part of the page and waits until what was read is there. */
export async function show(
  main: Locator,
  tab: "Now" | "History" | "Settings"
): Promise<void> {
  await main
    .getByRole("group", { name: "Show" })
    .getByRole("button", { name: tab, exact: true })
    .click()
  await expect(main.getByRole("status")).toHaveCount(0)
}

/**
 * One strategy on one contract type, "Bitcoin 15-minute" for example: what it does now and
 * how it did against its test. Pressed, it opens to every decision of the contract.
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
