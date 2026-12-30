import { defaultPlan, ruleChecksum } from "@ktrader/core"
import { expect } from "@playwright/test"
import type { BrowserContext, Locator, Page } from "@playwright/test"

import { openDesk, openKalshiDesk } from "./bot-desk"
import type { BotScene } from "./bot-samples"
import { SET_LEGS } from "./bot-set"
import { SAMPLE_COMMIT } from "./sample-commit"
import { accessibilityProblems, seen, test } from "./support"

/**
 * The Bot page on the documents a bot and its owner would have written. They
 * are made up and written by the app's own writers: see `bot-samples.ts`. A
 * test asks for them by name in a cookie, which only this test server reads.
 * No bot runs here and no order is placed anywhere.
 */
const SCREENS = "test-results/screens"
const MADE_UP = "These records are made up for a test."
const ON_PAPER =
  "No real money is involved here. The switch at the top of the page shows the bot that trades with it."
const WITH_REAL_MONEY =
  "This bot buys and sells on your Kalshi account. What it loses is your money."

/** Asks for a scene. With `own`, for documents that no other test reads or changes. */
async function ask(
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
const open = (page: Page): Promise<Locator> => openAt(page, "/bot?side=paper")
/** What the page opens on. */
const openReal = (page: Page): Promise<Locator> => openAt(page, "/bot")

/** Opens a page of the bot and waits until what was read is there in place of the placeholders. */
async function openAt(page: Page, path: string): Promise<Locator> {
  await page.goto(path)
  return settled(page)
}

async function settled(page: Page): Promise<Locator> {
  const main = seen(page.getByRole("main"))
  await expect(
    main.getByRole("heading", { name: "Bot", exact: true })
  ).toBeVisible()
  await expect(main.getByRole("status")).toHaveCount(0)
  return main
}

async function looksRight(page: Page, name: string): Promise<void> {
  expect(await accessibilityProblems(page)).toEqual([])
  // For looking at: test-results/screens/phone/bot-running.png and so on.
  await page.screenshot({
    path: `${SCREENS}/${test.info().project.name}/${name}.png`,
    fullPage: true,
  })
}

const panel = (main: Locator, name: string): Locator =>
  main.getByRole("region", { name, exact: true })

/** The switch between the two bots, and which one it says is shown. */
const sideButton = (main: Locator, name: string): Locator =>
  main
    .getByRole("group", { name: "Which bot to show" })
    .getByRole("button", { name, exact: true })

/** Opens a part of the page and waits until what was read is there. */
async function show(
  main: Locator,
  tab: "Live" | "History" | "Setup"
): Promise<void> {
  await main
    .getByRole("group", { name: "Show" })
    .getByRole("button", { name: tab, exact: true })
    .click()
  await expect(main.getByRole("status")).toHaveCount(0)
}

const isDesktop = (): boolean => test.info().project.name === "desktop"

test.describe("Bot", () => {
  test("says that file storage is missing and what to do about it", async ({
    page,
  }) => {
    const main = await open(page)
    await expect(main).toContainText("File storage is not connected")
    await expect(main).toContainText(
      "Connect a Blob store to the project on Vercel, give the bot the same store, and deploy again."
    )
    // What to set, by name.
    await expect(main).toContainText("BLOB_STORE_ID")
    // Nothing to tell a bot. Only the switch between the two is there.
    await expect(main.getByRole("button")).toHaveText(["Real money", "Paper"])
    await expect(main).not.toContainText(MADE_UP)
    await looksRight(page, "bot-no-storage")
  })

  test("says that no bot has reported yet and how to start one", async ({
    page,
    context,
  }) => {
    await ask(context, "new")
    const main = await open(page)
    await expect(main).toContainText(MADE_UP)
    const status = panel(main, "Bot status")
    await expect(status).toContainText("No bot yet")
    await expect(status).toContainText(
      "No bot has written a status to file storage yet."
    )
    await expect(status).toContainText("docs/bot-on-aws.md")
    await expect(status).toContainText("pnpm --filter bot start")
    await expect(status).toContainText(ON_PAPER)
    // Nobody has said what is held, so the page does not say "nothing" either.
    await expect(panel(main, "Holding")).toHaveCount(0)
    await expect(panel(main, "Bot's call")).toContainText(
      "The bot is not running, so it makes no call on this contract."
    )
    await looksRight(page, "bot-new")
    await show(main, "History")
    await expect(panel(main, "Signal log")).toContainText(
      "The signal log is empty"
    )
    await expect(panel(main, "Orders")).toContainText(
      "The database is not connected"
    )
    await expect(panel(main, "Commands")).toContainText("None yet")
    await looksRight(page, "bot-new-history")
    await show(main, "Setup")
    await expect(panel(main, "Distance to each stop")).toContainText(
      "Not known yet"
    )
    await looksRight(page, "bot-new-setup")
  })

  test("shows the live log, filters it and hides it", async ({
    page,
    context,
  }) => {
    await ask(context, "running")
    const main = await open(page)
    await show(main, "History")
    const log = panel(main, "Live log")
    const lines = log.getByRole("listitem")
    await expect(lines).toHaveCount(3)
    await expect(lines.first()).toContainText("Sent: buy 1 UP")
    await log.getByRole("button", { name: "Decisions" }).click()
    await expect(lines).toHaveCount(1)
    await expect(lines).toContainText("neither side is cheap enough")
    await log.getByRole("button", { name: "Problems" }).click()
    await expect(lines).toContainText("Warning")
    await log.getByRole("button", { name: "Hide" }).click()
    await expect(lines).toHaveCount(0)
  })

  test("shows the status, the rule, what is open, the history and the checked log", async ({
    page,
    context,
    request,
  }) => {
    await ask(context, "running")
    // What the server sends first is the page with placeholders.
    expect(await (await request.get("/bot?side=paper")).text()).toContain(
      'aria-label="Loading the bot"'
    )
    const main = await open(page)
    await expect(main).toContainText(MADE_UP)

    const status = panel(main, "Bot status")
    await expect(status).toContainText("Paper money")
    await expect(status).toContainText("Running")
    await expect(status).toContainText(/Last heard (just now|\d+ s ago)/)
    await expect(status).toContainText(/Positions checked \d+ s ago/)
    await expect(status).toContainText(
      "Trades Learned odds 5: favorites, pays up to 10¢ more with paper money, until Dec 29, 1:04 PM."
    )
    await expect(status).toContainText(ON_PAPER)
    // Today's result carries its sign and a mark, not a colour alone.
    const today = status.locator("div", { hasText: /^Today/ }).last()
    await expect(today).toContainText("−$4.25")
    await expect(today).toContainText("Stops for the day after losing $500.00")
    await expect(status).toContainText("Fees $0.61")
    await expect(status).toContainText("$3.87")
    // The cash, and what was paid for the open position.
    await expect(status).toContainText("Account value$995.75Cash $992.05")

    // What is open stands on the tab that opens first, in the words of the contract.
    const holding = panel(main, "Holding")
    await expect(holding).toContainText("10 DOWN")
    await expect(holding).toContainText(
      "2:15 – 2:30 PM. Pays $1 a contract if Bitcoin ends below the target."
    )
    await expect(holding).toContainText("Entry price37¢ each, $3.70 in all")
    await expect(holding).toContainText("Profit if DOWN wins+$6.13")
    await expect(holding).toContainText("Profit if UP wins−$3.87")
    await expect(panel(main, "Waiting orders")).toContainText(
      "Sell 10 DOWN at 45¢"
    )
    await looksRight(page, "bot-running")

    await show(main, "Setup")
    const stops = panel(main, "Distance to each stop")
    await expect(stops).toContainText("Loss in a day$495.75 leftLimit $500.00")
    await expect(stops).toContainText(
      "Loss in the whole run$995.75 leftLimit $1,000.00"
    )
    await expect(stops).toContainText(
      "Fall from the best point$993.54 leftLimit $1,000.00"
    )
    await expect(stops).toContainText("Ends Dec 29, 1:04 PM")

    const rule = panel(main, "Strategy")
    await expect(rule).toContainText(
      "Learned odds 5: favorites, pays up to 10¢ more"
    )
    await expect(rule).toContainText(ruleChecksum(defaultPlan().rule))
    await expect(rule).toContainText("Counts as proofNo")
    await expect(rule).toContainText("The size in this rule is not used.")
    await looksRight(page, "bot-running-setup")

    await show(main, "History")
    // Every order of the run, each with its reason.
    const orders = panel(main, "Orders")
      .getByRole("group", { name: "Orders of the run" })
      .getByRole("listitem")
    await expect(orders).toHaveCount(5)
    await expect(orders.first()).toContainText("Why: Target of 8¢")
    await expect(orders.last()).toContainText(
      "Why: The combined odds beat the price by 3.1¢ after the fee"
    )
    await expect(panel(main, "Orders")).toContainText(
      "Refused by the exchange. Nothing filled. The order would have traded at once, and it may only wait."
    )
    // What the owner changed while it traded.
    const changes = panel(main, "Orders").getByRole("region", {
      name: "Limit changes of the run",
    })
    await expect(changes.getByRole("listitem")).toHaveCount(1)
    await expect(changes).toContainText(/Waiting orders: 2, was \d+\./)
    // The run's profit over time, as the bot wrote it to the database.
    await expect(
      panel(main, "Profit").getByRole("slider", {
        name: "Profit after fees, one point at a time",
      })
    ).toHaveAttribute("aria-valuetext", /−\$4\.25$/)

    const log = panel(main, "Signal log")
    await expect(log).toContainText("The chain check passed")
    await expect(log).toContainText(
      "All 13 lines were read at 2:22:30 PM. Each follows the one before it and none was changed, and the log ends where the bot says it ends."
    )
    await expect(log.getByRole("listitem")).toHaveCount(13)
    await expect(log.getByRole("listitem").first()).toContainText("Line 13")
    await expect(log).toContainText("Signal held back by a limit")
    await expect(log).toContainText(
      "The price is 2.4 seconds old. The limit is 2 seconds."
    )

    const commands = panel(main, "Commands")
    await expect(commands.getByRole("listitem")).toHaveCount(1)
    await expect(commands).toContainText("Start for 1 day")
    await expect(commands).toContainText("Written to the bot's commands.")
    await looksRight(page, "bot-running-history")
  })

  test("says what the bot called on this contract, and what it decided each minute", async ({
    page,
    context,
  }) => {
    await ask(context, "running")
    const main = await open(page)
    const call = panel(main, "Bot's call")
    await expect(call).toContainText("DOWN called at 2:17 PM")
    await expect(call).toContainText(
      "At 2:17 PM the bot called DOWN: buy 10 at 37¢ or better. 10 filled at 37¢."
    )
    await expect(call).toContainText("The bot decides next at 2:23 PM, in 00:")
    // This browser has prices of another day only, and the page does not mix them in.
    await expect(call).toContainText(
      "There are no live prices of this contract here yet."
    )
    await expect(
      call.getByRole("link", { name: /Open the contract on Kalshi/ })
    ).toHaveAttribute("href", /^https:\/\/kalshi\.com\/.*kxbtc15m/i)
    const minutes = panel(main, "Every decision on this contract")
    const cells = minutes.getByRole("listitem")
    await expect(cells).toHaveCount(13)
    await expect(cells.nth(1)).toContainText("2:17 PM")
    await expect(cells.nth(1)).toContainText("Bought")
    await expect(cells.nth(1)).toContainText("DOWN")
    await expect(cells.last()).toContainText("To come")
    // The bot of this scene is one that tells only what it buys.
    await expect(minutes).toContainText(
      `sudo ktrader-bot update ${SAMPLE_COMMIT}`
    )
    const tiles = panel(main, "Bot status")
    await expect(tiles).toContainText("Bot's callDOWNCalled at 2:17 PM")
    await expect(tiles).toContainText("Holding10 DOWNPaid 37¢ each")
    await expect(tiles).toContainText("Waiting orders1")
    // Results of the past are one line, and the rest of them is one press away.
    const results = panel(main, "Last results")
    await expect(results).toContainText("+$2.21")
    await results.getByRole("button", { name: "Show the history" }).click()
    await expect(panel(main, "Trade record")).toBeVisible()
    await expect(call).toHaveCount(0)
  })

  test("keeps the open tab in the address", async ({ page, context }) => {
    await ask(context, "running")
    const main = await open(page)
    await show(main, "Setup")
    await expect(page).toHaveURL(/\/bot\?side=paper&tab=setup$/)
    await page.reload()
    await expect(panel(main, "Strategy")).toBeVisible()
    await expect(panel(main, "Bot's call")).toHaveCount(0)
    await show(main, "Live")
    await expect(page).toHaveURL(/\/bot\?side=paper$/)
  })

  test("keeps the price that the owner paid by hand and compares it with the bot's", async ({
    page,
    context,
  }) => {
    await ask(context, "running", true)
    const main = await open(page)
    const call = panel(main, "Bot's call")
    const price = call.getByLabel("Your own price for DOWN")
    await call.getByRole("button", { name: "Save my price" }).click()
    await expect(call).toContainText("Enter the price of one contract.")
    await price.fill("38.5")
    await call.getByRole("button", { name: "Save my price" }).click()
    await expect(call).toContainText(
      "You paid 38.5¢ for DOWN, 1.5¢ more than the bot."
    )
    // It is still there after the page is loaded again, and stands beside the bot's trade.
    const again = await open(page)
    await expect(call).toContainText("You paid 38.5¢ for DOWN")
    await show(again, "History")
    await expect(
      panel(again, "Trade record").getByRole("table", { name: "Newest trades" })
    ).toContainText("DOWN at 38.5¢1.5¢ more than the bot")
    await looksRight(page, "bot-own-price")
    await show(again, "Live")
    await call.getByRole("button", { name: "Remove my price" }).click()
    await expect(price).toBeVisible()
  })

  test("turns the alert for the bot's buys on and keeps that on this device", async ({
    page,
    context,
  }) => {
    await ask(context, "running")
    const main = await open(page)
    const alert = main.getByRole("switch", {
      name: "Alert me when the bot buys",
    })
    await expect(alert).not.toBeChecked()
    await alert.click()
    await expect(alert).toBeChecked()
    await page.reload()
    await expect(alert).toBeChecked()
  })

  test("shows the live call beside the bot's own decision", async ({
    page,
  }) => {
    await page.goto("/kit/bot")
    const main = seen(page.getByRole("main"))
    const call = panel(main, "Bot's call")
    await expect(call).toContainText("Buy UP at 55¢")
    await expect(call).toContainText("2:15 – 2:30 PM, UP wins at $50,075.22")
    await expect(call).toContainText("At 2:19 PM the bot called UP: buy 10 at")
    await expect(call).toContainText(
      "You paid 56¢ for UP, 1¢ more than the bot."
    )
    const sides = call.getByRole("table", { name: "Both sides at this moment" })
    await expect(sides.getByRole("row", { name: /UP/ })).toContainText(
      "Cheap enough"
    )
    await expect(sides.getByRole("row", { name: /DOWN/ })).toContainText(
      "Too dear"
    )
    const cells = panel(main, "Every decision on this contract").getByRole(
      "listitem"
    )
    await expect(cells).toHaveCount(13)
    await expect(cells.nth(0)).toContainText("No buy")
    await expect(cells.nth(2)).toContainText("Not sent")
    await expect(cells.nth(3)).toContainText("Bought")
    await expect(cells.nth(8)).toContainText("To come")
    await expect(panel(main, "Holding")).toContainText("Sells for now53¢")
  })

  test("keeps the room of its lists, so that a new line moves nothing", async ({
    page,
    context,
  }) => {
    test.skip(!isDesktop(), "A phone shows one column, top to bottom.")
    const heights: number[][] = []
    for (const scene of ["new", "running"] as const) {
      await ask(context, scene)
      const main = await open(page)
      await show(main, "History")
      const boxes = await Promise.all(
        ["Lines of the signal log", "Orders of the run"].map((name) =>
          main.getByRole("group", { name }).boundingBox()
        )
      )
      heights.push(boxes.map((box) => box?.height ?? 0))
    }
    // With nothing in them and with thirteen lines, the lists are equally high.
    expect(heights[0]).toEqual([480, 480])
    expect(heights[1]).toEqual(heights[0])
  })

  test("says plainly that a bot with a stale heartbeat is not running", async ({
    page,
    context,
  }) => {
    await ask(context, "silent")
    const main = await open(page)
    const status = panel(main, "Bot status")
    await expect(status).toContainText("Not running")
    await expect(status).toContainText(
      "The bot is not running. Its last sign of life was 4 min ago, and a bot that runs gives one at least every 30 seconds."
    )
    await expect(status).toContainText(
      "It was trading with paper money, so nothing real is at stake."
    )
    await expect(status).toContainText("Last heard 4 min ago")
    await expect(status).not.toContainText("Running")
    // Its last numbers are still there.
    await expect(status).toContainText("−$4.25")
    await looksRight(page, "bot-silent")
  })

  test("opens on real money, and a switch changes the page over to paper", async ({
    page,
    context,
  }) => {
    await ask(context, "live")
    const main = await openReal(page)
    await expect(sideButton(main, "Real money")).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    const status = panel(main, "Bot status")
    await expect(status).toContainText("Real money")
    await expect(status).toContainText("Running")
    await expect(status).toContainText("with real money, until you stop it.")
    await expect(status).toContainText(WITH_REAL_MONEY)
    await expect(status).toContainText("Cash at Kalshi $412.38")
    await looksRight(page, "bot-real-running")
    await show(main, "Setup")
    await expect(panel(main, "Distance to each stop")).toContainText(
      "Until you stop it"
    )
    // What is only on paper is not on this side.
    await expect(panel(main, "Paper run")).toHaveCount(0)
    await show(main, "History")
    await expect(panel(main, "Commands")).toContainText(
      "Start until you stop it"
    )

    // The same part of the page stays open.
    await sideButton(main, "Paper").click()
    await page.waitForURL("**/bot?side=paper&tab=history")
    const paper = await settled(page)
    await expect(sideButton(paper, "Paper")).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    // Nothing of the one is on the page of the other.
    await expect(panel(paper, "Bot status")).toContainText("No bot yet")
    await expect(panel(paper, "Bot status")).toContainText(ON_PAPER)
    await expect(paper).not.toContainText("$412.38")
    await expect(panel(paper, "Commands")).toContainText("None yet")

    await show(paper, "Live")
    await sideButton(paper, "Real money").click()
    await page.waitForURL("**/bot")
    await expect(panel(await settled(page), "Bot status")).toContainText(
      "Running"
    )
  })

  test("says what real money needs before the first start", async ({
    page,
    context,
  }) => {
    await ask(context, "new")
    const main = await openReal(page)
    const status = panel(main, "Bot status")
    await expect(status).toContainText("No bot yet")
    await expect(status).toContainText(
      "The bot trades with the Kalshi key that is stored on its server."
    )
    await expect(status).toContainText(
      `sudo ktrader-bot update ${SAMPLE_COMMIT}`
    )
    await expect(status).toContainText(WITH_REAL_MONEY)
    await looksRight(page, "bot-real-new")
    // Without a bot a start would wait, and trade at a moment nobody chose.
    await main.getByRole("button", { name: "Start the bot" }).click()
    const start = page.getByRole("dialog", { name: "Start the bot" })
    await expect(start).toContainText(
      "No bot for real money has reported yet, so it cannot be started."
    )
    await expect(
      start.getByRole("button", { name: "Start with real money" })
    ).toBeDisabled()
  })

  test("says plainly that the bot has no key that may trade", async ({
    page,
    context,
  }) => {
    await ask(context, "nokey")
    const main = await openReal(page)
    await expect(panel(main, "Bot status")).toContainText(
      "The bot has no Kalshi key that may trade."
    )
    await looksRight(page, "bot-real-no-key")
  })

  test("sets the size of a real trade, takes a limit away, and starts until it is stopped", async ({
    page,
    context,
  }) => {
    await ask(context, "ready", true)
    const main = await openReal(page)
    const status = panel(main, "Bot status")
    const limits = panel(main, "Limits")
    const commands = panel(main, "Commands").getByRole("listitem")
    await expect(status).toContainText("Nothing trades now.")
    await show(main, "Setup")
    await expect(limits).toContainText("Most contracts in one order10")
    await expect(limits).toContainText("Loss in a day$60.00")
    await expect(limits).toContainText("Loss in the whole runNo limit")

    // The account is the one at Kalshi, so its value is no setting.
    const settings = panel(main, "Trading settings")
    await expect(settings).toContainText("Trade size10Contracts each time")
    await expect(settings).not.toContainText("Account started with")
    // What the next trade would be, at what the account at Kalshi holds and as it grows.
    await expect(settings).toContainText("The next trade with these settings")
    await expect(settings).toContainText("The account now, $412.38")
    await expect(settings).toContainText("Ten times that, $4,123.80")
    await expect(settings).toContainText("A hundred times that, $41,238.00")
    await expect(settings).toContainText("10 contracts for")
    const measured = panel(main, "Measured edge")
    await expect(measured).toContainText(
      "The bot says what it measured once it trades a strategy."
    )
    await expect(measured).toContainText(
      "Only a size by the edge follows the measured edge. Your trades have the size you set."
    )
    await settings.getByRole("button", { name: "Change settings" }).click()
    const form = page.getByRole("dialog", { name: "Change trading settings" })
    await expect(form).toContainText("The account is the one at Kalshi.")
    await expect(form.getByLabel("Account value")).toHaveCount(0)
    const size = form.getByLabel("Contracts in each trade")
    await expect(size).toHaveValue("10")
    await size.fill("20")
    await expect(form).toContainText(
      "The limit for contracts per order is smaller than one trade."
    )
    await form.getByLabel("Most contracts in one order").fill("20")

    // An empty field is no limit.
    await expect(form).toContainText("Leave a limit empty for no limit.")
    const daily = form.getByLabel("Loss in a day, in dollars")
    await expect(daily).toHaveValue("60")
    await expect(form.getByLabel("Loss in the whole run")).toHaveValue("")
    await daily.fill("")
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-real-settings.png`,
    })
    await form.getByRole("button", { name: "Save settings" }).click()
    await expect(form).toHaveCount(0)
    await expect(settings).toContainText("Trade size20Contracts each time")
    await expect(limits).toContainText("You asked for 20")
    await expect(limits).toContainText("You asked for no limit")

    await main.getByRole("button", { name: "Start the bot" }).click()
    const start = page.getByRole("dialog", { name: "Start the bot" })
    await expect(start).toContainText(
      "The bot buys and sells on your Kalshi account by itself, with real money."
    )
    await expect(start).toContainText(
      "Each trade is for 20 contracts. An order is for 20 contracts at most. There is no limit on what it may lose in a day."
    )
    // The paper run is on paper only.
    await expect(start.getByLabel("What it trades")).toHaveCount(0)
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-real-start.png`,
    })
    // Looking is not doing.
    await start.getByRole("button", { name: "Not now" }).click()
    await expect(start).toHaveCount(0)
    await show(main, "History")
    await expect(commands).toHaveCount(1)
    await main.getByRole("button", { name: "Start the bot" }).click()
    await start.getByRole("button", { name: "Start with real money" }).click()
    await expect(start).toHaveCount(0)
    await expect(status).toContainText(
      "The bot is started. It may trade until you stop it."
    )
    await expect(commands.first()).toContainText("Start until you stop it")
    // One button at a time: what is started can only be stopped.
    await expect(
      main.getByRole("button", { name: "Start the bot" })
    ).toHaveCount(0)
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await stop.getByRole("button", { name: "Stop the bot" }).click()
    await expect(stop).toHaveCount(0)
    await expect(status).toContainText("Nothing trades now.")
  })

  test("gives the bot with real money seven strategies with one click, and leaves its settings and its start to the owner", async ({
    page,
    context,
  }) => {
    await ask(context, "choose", true)
    const main = await openReal(page)
    const best = panel(main, "Our best setup")
    const setups = best.getByRole("button", {
      name: /^Trade this setup with real money: .+$/,
    })
    await expect(setups).toHaveCount(4)
    await expect(setups.first()).toHaveText("Trade this setup")
    // The same scores and the same order as on paper.
    await expect(best.getByRole("group", { name: "K scores" })).toHaveCount(4)
    await expect(setups.first()).toHaveAttribute(
      "aria-label",
      "Trade this setup with real money: Four coins, five strategies"
    )
    await expect(best).toContainText(
      "The bot trades the setup with the trading settings of this page, which stay as they are."
    )
    await expect(best).toContainText("It begins when you start the bot.")
    // Kalshi keeps some of the cash where the bot cannot use it.
    const status = panel(main, "Bot status")
    await expect(status).toContainText(
      "Another $25.00 is in your Kalshi account, outside the part for crypto. The bot can't use it there."
    )
    await expect(
      status.getByRole("link", { name: "Move it on Kalshi" })
    ).toHaveAttribute("href", "https://kalshi.com/account/exchange-indexes")
    await looksRight(page, "bot-real-setups")
    await best
      .getByRole("button", { name: /: Four coins, seven strategies$/ })
      .click()

    // The bot has it, so the card makes room. Nothing is started.
    await expect(best).toHaveCount(0)
    await expect(main).toContainText(
      "7 strategies are assigned. The next start trades them."
    )
    await expect(status).toContainText("Nothing trades now.")
    await expect(
      main.getByRole("button", { name: "Start the bot" })
    ).toBeVisible()
    await show(main, "History")
    const commands = panel(main, "Commands").getByRole("listitem")
    await expect(commands).toHaveCount(1)
    await expect(commands).toContainText(
      "Assign 7 strategies on Bitcoin, Bitcoin (hourly levels, last 15 minutes), Ethereum, Solana, and XRP"
    )
    await show(main, "Setup")
    await expect(best).toContainText("The next start trades this.")
    await expect(setups).toHaveCount(3)
    await expect(panel(main, "Trading settings")).toContainText(
      "Trade size10Contracts each time"
    )
    await expect(panel(main, "Limits")).toContainText("Loss in a day$60.00")
    await looksRight(page, "bot-real-setups-chosen")
  })

  test("shows a bot whose saved books cannot be read as stopped, with the last numbers it knew", async ({
    page,
    context,
  }) => {
    await ask(context, "halted")
    const main = await open(page)
    const status = panel(main, "Bot status")
    await expect(status).toContainText("Stopped itself")
    await expect(status).toContainText(
      'The saved books have no "peak". The bot does not trade on books it cannot read.'
    )
    await expect(status).toContainText(
      "It trades again only after you have looked into this and started it again. The numbers below are the last ones it knew."
    )
    await expect(status).toContainText("−$4.25")
    await expect(status).toContainText("$992.05")
    await show(main, "Setup")
    await expect(panel(main, "Distance to each stop")).toContainText(
      "$495.75 left"
    )
    await looksRight(page, "bot-halted")
  })

  test("clears an order that nobody can find, after saying what that does", async ({
    page,
    context,
  }) => {
    await ask(context, "lost", true)
    const main = await open(page)
    await expect(panel(main, "Bot status")).toContainText("Stopped itself")
    const orders = panel(main, "Waiting orders")
    await expect(orders).toContainText(
      "Nobody can say what became of the order on"
    )
    await looksRight(page, "bot-lost")
    await orders.getByRole("button", { name: "Clear this order" }).click()
    const clear = page.getByRole("dialog", { name: "Clear a lost order" })
    await expect(clear).toContainText("Nothing is sent to the exchange.")
    await expect(clear).toContainText(
      "It was an order on paper, so no real money is in it."
    )
    expect(await accessibilityProblems(page)).toEqual([])
    // Looking is not doing.
    await clear.getByRole("button", { name: "Not now" }).click()
    await expect(clear).toHaveCount(0)
    await orders.getByRole("button", { name: "Clear this order" }).click()
    await clear.getByRole("button", { name: "Clear the order" }).click()
    await expect(clear).toHaveCount(0)
    await expect(orders).toContainText(
      "The bot is told to count the order as over."
    )
    await expect(
      orders.getByRole("button", { name: "Clear this order" })
    ).toHaveCount(0)
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Clear a lost order")
  })

  test("shows a signal log that was changed as broken, and where", async ({
    page,
    context,
  }) => {
    await ask(context, "broken")
    const main = await open(page)
    await show(main, "History")
    const log = panel(main, "Signal log")
    await expect(log).toContainText("The signal log is broken at line 9")
    await expect(log).toContainText(
      "From there on the log cannot be trusted. Find out what changed it before you start the bot again."
    )
    await expect(log).not.toContainText("The chain check passed")
    // Checking again reads the log again and comes to the same end.
    await log.getByRole("button", { name: "Check the chain" }).click()
    await expect(
      log.getByRole("button", { name: "Check the chain" })
    ).toBeEnabled()
    await expect(log).toContainText("The signal log is broken at line 9")
    await looksRight(page, "bot-broken")
  })

  test("says so when file storage does not answer", async ({
    page,
    context,
    problems,
  }) => {
    await ask(context, "failed")
    const main = await open(page)
    await expect(main.getByRole("alert")).toContainText(
      "File storage did not answer just now, so what is shown may be incomplete."
    )
    await expect(panel(main, "Bot status")).toContainText(
      "File storage did not answer, so the bot's status could not be read."
    )
    await show(main, "History")
    await expect(panel(main, "Signal log")).toContainText(
      "The signal log could not be read"
    )
    await expect(panel(main, "Commands")).toContainText(
      "The list could not be read"
    )
    const log = panel(main, "Live log")
    await expect(log).toContainText("The live log could not be read")
    await looksRight(page, "bot-failed")

    // The page asks for the live log again every few seconds, until it is hidden.
    await log.getByRole("button", { name: "Hide" }).click()
    // The only trouble in the browser is the answer that the storage is away.
    expect(problems).toContainEqual(
      expect.stringMatching(/^503: .*\/api\/bot\/activity\?side=paper$/)
    )
    await expect
      .poll(() =>
        problems.every((problem) =>
          /^503: .*\/api\/bot\/activity\?side=paper$|^console: Failed to load resource: .* 503 /.test(
            problem
          )
        )
      )
      .toBe(true)
    problems.length = 0
  })

  test("starts over on our best setup with one click", async ({
    page,
    context,
  }) => {
    // It is on with other limits than those of a first start.
    await ask(context, "running", true)
    const main = await open(page)
    const best = panel(main, "Our best setup")
    await expect(best).toContainText("It opens a new paper account with $100.")
    await expect(best).toContainText("at 50% of the Kelly stake")
    await expect(best).toContainText("There is no limit on a loss.")
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-best-setup.png`,
      fullPage: true,
    })
    // This bot is of before several strategies and nightly numbers, so it gets the one that it can trade.
    const setups = best.getByRole("button", { name: "Start over with $100 on" })
    await expect(setups).toHaveCount(1)
    await expect(best).toContainText(
      'A newer version of the bot trades "Four coins, seven strategies", "Four coins, five strategies", "Bitcoin, both rules", and "Learned odds 12'
    )
    await setups.click()
    // It runs from now on, so the card makes room.
    await expect(best).toHaveCount(0)
    await expect(main).toContainText(
      "The new account opens within seconds, or once everything the old one holds has its result."
    )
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
    await ask(context, "set", true)
    const main = await open(page)
    const best = panel(main, "Our best setup")
    const setups = best.getByRole("button", { name: "Start over with $100 on" })
    await expect(setups).toHaveCount(4)
    await expect(best).toContainText(
      "Ethereum, Solana, and XRP, 25% of the stake each to start with: Learned odds 12"
    )
    await expect(best).toContainText(
      "Bitcoin (hourly levels, last 15 minutes), 25% of the stake to start with: Hourly levels above 98¢ 1"
    )
    // Each one has the scores of its nightly test, and the highest K Profit Score stands first.
    await expect(best.getByRole("group", { name: "K scores" })).toHaveCount(4)
    await expect(best).toContainText(
      "These scores come from 60 days of prices, Oct 28 to Dec 27. Ethereum, Solana, and XRP are in the test only from Nov 27 on. Their data begins there."
    )
    await expect(setups.first()).toHaveAttribute(
      "aria-label",
      "Start over with $100 on Four coins, five strategies"
    )
    await looksRight(page, "bot-best-setups")
    await best
      .getByRole("button", { name: "on Four coins, seven strategies" })
      .click()
    await expect(best).toHaveCount(0)
    await expect(main).toContainText("The bot is started on 7 strategies.")
    await show(main, "History")
    const newest = panel(main, "Commands").getByRole("listitem").first()
    await expect(newest).toContainText(
      "Start over with $100 on 7 strategies on Bitcoin, Bitcoin (hourly levels, last 15 minutes), Ethereum, Solana, and XRP"
    )
    // The others stay one click away.
    await show(main, "Setup")
    await expect(best).toContainText("The bot is on with this.")
    await expect(setups).toHaveCount(3)
    await looksRight(page, "bot-best-setups-on")
    await best.getByRole("button", { name: "on Bitcoin, both rules" }).click()
    await expect(main).toContainText("The bot is started on 2 strategies.")
    await expect(setups).toHaveCount(3)
    await show(main, "History")
    await expect(newest).toContainText(
      "Start over with $100 on 2 strategies on Bitcoin"
    )
  })

  test("starts, changes limits and stops, each after saying what it will do", async ({
    page,
    context,
  }) => {
    await ask(context, "off", true)
    const main = await open(page)
    const status = panel(main, "Bot status")
    const commands = panel(main, "Commands").getByRole("listitem")
    await expect(status).toContainText("Off")
    await expect(status).toContainText(
      "Nothing trades now. A start trades Learned odds 5: favorites, pays up to 10¢ more with paper money."
    )
    await show(main, "History")
    await expect(commands).toHaveCount(0)
    // Nothing is on, so there is nothing to stop.
    await expect(
      main.getByRole("button", { name: "Stop the bot" })
    ).toHaveCount(0)

    // Start
    await main.getByRole("button", { name: "Start the bot" }).click()
    const start = page.getByRole("dialog", { name: "Start the bot" })
    await expect(start).toContainText(
      "The bot trades Learned odds 5: favorites, pays up to 10¢ more with paper money. No real money is involved."
    )
    expect(await accessibilityProblems(page)).toEqual([])
    await start.getByLabel("How long it may trade").selectOption("12 hours")
    await start.getByRole("button", { name: "Start the bot" }).click()
    await expect(start).toHaveCount(0)
    await expect(status).toContainText(
      "The bot is started. It may trade until Dec 29, 2:22 AM."
    )
    await expect(status).toContainText(
      "Your last command has not reached the bot yet. It reads its commands every five seconds."
    )
    await expect(commands).toHaveCount(1)
    await expect(commands.first()).toContainText("Start for 12 hours")
    await show(main, "Setup")
    await expect(panel(main, "Strategy")).toContainText(
      ruleChecksum(defaultPlan().rule)
    )

    // Change limits
    const limits = panel(main, "Limits")
    await limits.getByRole("button", { name: "Change limits" }).click()
    const form = page.getByRole("dialog", { name: "Change limits" })
    await expect(form).toContainText(
      "New limits apply from the bot's next look, also to a run that is under way."
    )
    const daily = form.getByLabel("Loss in a day, in dollars")
    await expect(daily).toHaveValue("25")
    await daily.fill("")
    await form.getByRole("button", { name: "Save the limits" }).click()
    await expect(form).toContainText("Enter a number.")
    await expect(daily).toHaveAttribute("aria-invalid", "true")
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-limits.png`,
    })
    await daily.fill("10")
    await form.getByRole("button", { name: "Save the limits" }).click()
    await expect(form).toHaveCount(0)
    await expect(limits).toContainText("The new limits are saved.")
    // The bot still goes by what it read last, and the page says what was asked for.
    await expect(limits).toContainText(
      "Loss in a day$25.00You asked for $10.00"
    )
    await show(main, "History")
    await expect(commands).toHaveCount(2)
    await expect(commands.first()).toContainText("Change limits")

    // Stop
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await expect(stop).toContainText(
      "The bot opens nothing new, and every waiting order is canceled."
    )
    await expect(stop).toContainText(
      "What it holds stays open until the result."
    )
    // Looking is not doing: closing the dialog gives no command.
    await stop.getByRole("button", { name: "Not now" }).click()
    await expect(stop).toHaveCount(0)
    await expect(commands).toHaveCount(2)
    await main.getByRole("button", { name: "Stop the bot" }).click()
    await stop.getByRole("button", { name: "Stop the bot" }).click()
    await expect(stop).toHaveCount(0)
    await expect(status).toContainText("The bot is told to stop.")
    await expect(status).toContainText("Nothing trades now.")
    await expect(
      main.getByRole("button", { name: "Stop the bot" })
    ).toHaveCount(0)
    await expect(commands).toHaveCount(3)
    await expect(commands.first()).toContainText("Stop")
    await expect(commands.first()).toContainText(
      "Written to the bot's commands."
    )

    // What was done is still there after the page is loaded again.
    const again = await open(page)
    await show(again, "History")
    await expect(panel(again, "Commands").getByRole("listitem")).toHaveCount(3)
    await show(again, "Setup")
    await expect(panel(again, "Limits")).toContainText("You asked for $10.00")
    await looksRight(page, "bot-after-commands")
  })

  test("changes the account, the trade size and the limits in one form", async ({
    page,
    context,
  }) => {
    await ask(context, "running", true)
    const main = await open(page)
    await show(main, "Setup")
    const settings = panel(main, "Trading settings")
    await expect(settings).toContainText("Account started with$1,000.00")
    await expect(settings).toContainText("50% of the Kelly stake")
    await expect(settings).toContainText("The account now, $995.75")
    await expect(settings).toContainText("Ten times that, $9,957.50")
    // What the strategy's own trades made, and what that does to the stakes.
    const measured = panel(main, "Measured edge")
    await expect(measured).toContainText("Trades made")
    await expect(measured).toContainText("+$10.00")
    await expect(measured).toContainText("The strategy expected $40.00")
    await expect(measured).toContainText(
      "Settled orders200Older ones count less"
    )
    await expect(measured).toContainText(
      "Stakes are at88%Of the size by your settings"
    )
    await expect(measured).toContainText(
      "The trades and the rule's own estimate together come to 88% of the edge the rule expected, so stakes are at 88%."
    )
    await expect(measured).toContainText(
      "The strategy's own estimate counts for 1,000 settled orders, and a result counts half after 30 days."
    )
    // On paper the limits are part of the settings.
    await expect(
      main.getByRole("button", { name: "Change limits" })
    ).toHaveCount(0)
    await settings.getByRole("button", { name: "Change settings" }).click()
    const form = page.getByRole("dialog", { name: "Change trading settings" })
    // A size by the edge follows the measured edge, and the form says how.
    await expect(
      form.getByRole("switch", {
        name: "Let the stake follow the measured edge",
      })
    ).toBeChecked()
    await expect(
      form.getByLabel("Orders that the strategy's estimate counts for")
    ).toHaveValue("1000")
    await expect(
      form.getByLabel("Days until a result counts half")
    ).toHaveValue("30")
    await expect(form).toContainText("The next trade with these settings")
    expect(await accessibilityProblems(page)).toEqual([])
    await form.getByLabel("Account value, in dollars").fill("5000")
    // A preset fills in shares of the account, which grow and shrink with it.
    await form.getByRole("button", { name: "All in" }).click()
    const largest = form.getByLabel("Largest trade, in dollars or percent")
    await expect(largest).toHaveValue("100%")
    await expect(
      form.getByLabel("Loss in a day, in dollars or percent")
    ).toHaveValue("100%")
    await expect(form).toContainText("The new account, $5,000.00")
    await form
      .getByLabel("How the bot picks the size")
      .selectOption({ label: "The same money each time" })
    await form.getByLabel("Money in each trade, in dollars").fill("250")
    // A sum is typed without a percent sign.
    await largest.fill("5000")
    await form.getByLabel("Smallest trade, in dollars").fill("6000")
    await form.getByRole("button", { name: "Save settings" }).click()
    await expect(form).toContainText(
      "The largest trade is below the smallest one."
    )
    await expect(largest).toHaveAttribute("aria-invalid", "true")
    expect(await accessibilityProblems(page)).toEqual([])
    await form.getByLabel("Smallest trade, in dollars").fill("1%")
    await expect(form).toContainText("This opens a new account with $5000.")
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-settings.png`,
    })
    await form.getByRole("button", { name: "Save settings" }).click()
    await expect(form).toHaveCount(0)
    await expect(settings).toContainText("Account started with$5,000.00")
    await expect(settings).toContainText("Trade size$250.00The same each time")
    await expect(settings).toContainText("Smallest trade1%Of the account")
    await expect(settings).toContainText("Largest trade$5,000.00")
    // The bot has not read the share yet, so its own sum is still the one from before.
    await expect(panel(main, "Limits")).toContainText(
      "You asked for 100% of the account when the day began"
    )
    // A bot that is started goes on with the new account by itself.
    await expect(settings).toContainText(
      "The trading settings are saved. The bot uses them within seconds."
    )
    await looksRight(page, "bot-settings-changed")
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Change trading settings")
  })

  test("shows wins, losses and orders, and where the prices come from", async ({
    page,
    context,
  }) => {
    await ask(context, "running")
    const main = await open(page)
    await expect(panel(main, "Bot status")).toContainText(
      "Live prices from Kalshi: newest"
    )
    await show(main, "History")
    const record = panel(main, "Trade record")
    await expect(record).toContainText("Win rate100.0%")
    // Every run is in the list, with its orders and markets counted apart.
    await expect(panel(main, "Runs")).toContainText("5 sent")
    await expect(record).toContainText("1 win, 100.0%")
    // A bot that never lost has a profit factor too.
    await expect(record).toContainText(
      "Profit factor∞$2.21 won, nothing lost yet"
    )
    // Five contracts at 54 cents, with a fee of 9 cents.
    await expect(record).toContainText("+$2.21")
    await expect(record).toContainText(
      "Markets with a result. 1 more waits for a result"
    )
    await expect(record).toContainText("Orders sent5")
    await record.getByRole("button", { name: "Newest run" }).click()
    await expect(record).toContainText("Orders sent5")
  })

  test("starts the paper run from the same button, after saying what that does", async ({
    page,
    context,
  }) => {
    await ask(context, "running", true)
    const main = await open(page)
    await show(main, "Setup")
    // Without a run there is no panel for it, so nothing looks like a second account.
    await expect(panel(main, "Paper run")).toHaveCount(0)
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await stop.getByRole("button", { name: "Stop the bot" }).click()
    await expect(stop).toHaveCount(0)
    await main.getByRole("button", { name: "Start the bot" }).click()
    const start = page.getByRole("dialog", { name: "Start the bot" })
    const choice = start.getByLabel("What it trades")
    // It trades the assigned strategy unless the owner picks the run.
    await expect(choice).toHaveValue("strategy")
    await choice.selectOption({ label: "The paper run" })
    await expect(start).toContainText(
      "This opens a new paper account with $10,000 in place of the one there is."
    )
    await expect(start).toContainText(
      "judged after 1,000, 2,500 and 5,000 orders"
    )
    // The run has an end of its own.
    await expect(start.getByLabel("How long it may trade")).toHaveCount(0)
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-start-paper-run.png`,
    })
    await start.getByRole("button", { name: "Start the bot" }).click()
    await expect(start).toHaveCount(0)
    await expect(panel(main, "Bot status")).toContainText(
      "On the paper run, with paper money. No order has its result yet."
    )
    await show(main, "Setup")
    const run = panel(main, "Paper run")
    await expect(run).toContainText("No verdict ends the run.")
    // Its limits and its size are fixed.
    await expect(panel(main, "Limits")).toBeVisible()
    await expect(
      main.getByRole("button", { name: "Change limits" })
    ).toHaveCount(0)
    await expect(
      main.getByRole("button", { name: "Change settings" })
    ).toHaveCount(0)
    await looksRight(page, "bot-paper-run-begun")
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Start the paper run")
  })

  test("shows how the paper run stands, and goes on with it after a stop", async ({
    page,
    context,
  }) => {
    await ask(context, "proof", true)
    const main = await open(page)
    await show(main, "Setup")
    const status = panel(main, "Bot status")
    const run = panel(main, "Paper run")
    await expect(status).toContainText(
      "On the paper run, with paper money. 1,200 of 2,500 orders for the next verdict."
    )
    await expect(run).toContainText("Next verdict at 2,500 orders")
    await expect(run).toContainText("+$600.00")
    // Half a cent a contract is less than the line.
    const verdicts = run.getByRole("list", { name: "Verdicts" })
    await expect(verdicts.getByRole("listitem")).toHaveCount(1)
    await expect(verdicts).toContainText("Missed")
    await expect(verdicts).toContainText(
      "1,000 orders on 100 days. +0.50¢ a contract"
    )
    // The page has one place to start and to stop.
    await expect(run.getByRole("button")).toHaveCount(0)
    await looksRight(page, "bot-paper-run")
    await run.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-paper-run-panel.png`,
    })
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await expect(stop).toContainText(
      "The next start can go on with the paper run."
    )
    await stop.getByRole("button", { name: "Stop the bot" }).click()
    await expect(stop).toHaveCount(0)
    await expect(status).toContainText("The paper run is waiting")
  })

  test("lists what the paper runs before this one had shown", async ({
    page,
    context,
  }) => {
    await ask(context, "proof")
    const main = await open(page)
    await show(main, "History")
    const ended = panel(main, "Paper runs that ended")
    await expect(ended).toContainText(
      "+$600.00 after fees. 1,200 orders on 120 days."
    )
    const verdicts = ended.getByRole("list", { name: "Verdicts" })
    await expect(verdicts.getByRole("listitem")).toHaveCount(1)
    await expect(verdicts).toContainText("Missed")
    await looksRight(page, "bot-ended-paper-runs")
    await ended.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-ended-paper-runs-panel.png`,
    })
  })

  test("moves both bots to a new version after saying what is in it", async ({
    page,
    context,
  }) => {
    await ask(context, "update", true)
    const main = await open(page)
    const notice = panel(main, "New version")
    await expect(notice).toContainText("A new version is ready")
    await expect(notice).toContainText(
      "It has 2 changes since the version that trades. Both bots trade on with the old one until you move them."
    )
    await looksRight(page, "bot-new-version")

    await notice.getByRole("button", { name: "See what is new" }).click()
    const window = page.getByRole("dialog", { name: "Move to the new version" })
    await expect(
      window.getByRole("region", { name: "What is new" }).getByRole("listitem")
    ).toHaveText(["Read the index once a second", "Say why a turn was missed"])
    // Both bots keep what they trade unless the owner picks something else.
    const paper = window.getByLabel("Strategy on paper")
    await expect(paper).toHaveValue("keep")
    await expect(window.getByLabel("Strategy with real money")).toHaveValue(
      "keep"
    )
    await expect(window).not.toContainText("ends a paper run")
    await paper.selectOption({ index: 1 })
    await expect(window).toContainText("ends a paper run")
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-move.png`,
    })
    await paper.selectOption("keep")

    // Looking is not doing.
    await window.getByRole("button", { name: "Not now" }).click()
    await expect(notice).toContainText("A new version is ready")
    await notice.getByRole("button", { name: "See what is new" }).click()
    await window.getByRole("button", { name: "Move both bots" }).click()
    await expect(window).toHaveCount(0)
    await expect(notice).toContainText("Moving to the new version")
    await expect(notice).toContainText("Both bots trade on until it is ready.")
    await expect(notice.getByRole("button")).toHaveCount(0)

    await show(main, "Setup")
    const version = panel(main, "Version")
    await expect(version).toContainText("Trades nowaaaaaaa from")
    await expect(
      version.getByRole("button", { name: "Go back" })
    ).toBeDisabled()
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Move both bots to version 0123456")
  })

  test("tells the owner to update a bot that ignores the settings", async ({
    page,
    context,
  }) => {
    await ask(context, "off")
    const main = await open(page)
    // The server would refuse the one click, so there is none.
    const best = panel(main, "Our best setup")
    await expect(best).toContainText(
      "The bot on your server is too old for this setup."
    )
    await expect(best.getByRole("button")).toHaveCount(0)
    await show(main, "Setup")
    const settings = panel(main, "Trading settings")
    await expect(settings).toContainText(
      `sudo ktrader-bot update ${SAMPLE_COMMIT}`
    )
    await expect(
      settings.getByRole("button", { name: "Change settings" })
    ).toHaveCount(0)
  })

  for (const [name, word, says] of [
    ["bot", "Running", ON_PAPER],
    ["bot-stopped", "Stopped itself", ON_PAPER],
  ] as const)
    test(`the gallery's sample ${name} shows the same page and sends nothing`, async ({
      page,
    }) => {
      await page.goto(`/kit/${name}`)
      const main = seen(page.getByRole("main"))
      const status = panel(main, "Bot status")
      await expect(status).toContainText(word)
      await expect(status).toContainText(says)
      await expect(panel(main, "Looks and buys")).toContainText(
        name === "bot" ? "1,248 looks, 37 buys." : "Nothing counted yet"
      )
      await looksRight(page, `kit-${name}`)
      await show(main, "History")
      await expect(panel(main, "Signal log")).toContainText(
        "The chain check passed"
      )
      await expect(
        panel(main, "Orders")
          .getByRole("group", { name: "Orders of the run" })
          .getByRole("listitem")
          .first()
      ).toContainText("Why:")
      await main.getByRole("button", { name: "Stop the bot" }).click()
      const stop = page.getByRole("dialog", { name: "Stop the bot" })
      await stop.getByRole("button", { name: "Stop the bot" }).click()
      await expect(stop.getByRole("alert")).toContainText(
        "This is a sample page. Nothing was sent."
      )
      await stop.getByRole("button", { name: "Not now" }).click()
      await expect(stop).toHaveCount(0)
      // The button is inside the panel on a phone too, so nobody has to scroll sideways for it.
      const runs = panel(main, "Runs")
      const right = async (item: Locator): Promise<number> => {
        const box = await item.boundingBox()
        if (!box) throw new Error("It is not on the page.")
        return box.x + box.width
      }
      expect(
        await right(runs.getByRole("button", { name: /^Show the run of/ }))
      ).toBeLessThanOrEqual((await right(runs)) + 1)
      await looksRight(page, `kit-${name}-history`)
      await show(main, "Setup")
      await looksRight(page, `kit-${name}-setup`)
    })

  for (const sells of [false, true])
    test(`stops a bot that holds a contract, ${sells ? "and sells it" : "and keeps it"}`, async ({
      page,
      context,
    }) => {
      const desk = await openDesk(await ask(context, "desk", true))
      try {
        const before = await open(page)
        await expect(panel(before, "Holding")).toContainText("TEST-1")
        await show(before, "History")
        await expect(panel(before, "Live log")).toContainText("Filled: bought")
        await expect(panel(before, "Bot status")).toContainText(
          "Trades a rule of your own with paper money"
        )
        await before.getByRole("button", { name: "Stop the bot" }).click()
        const stop = page.getByRole("dialog", { name: "Stop the bot" })
        const choice = stop.getByRole("switch", {
          name: "Also sell what it holds",
        })
        // Nothing is sold unless the owner says so.
        await expect(choice).not.toBeChecked()
        await expect(stop).toContainText(
          "What it holds stays open until the result."
        )
        if (sells) {
          await choice.click()
          await expect(stop).toContainText(
            "It then sells what it holds, for up to 5¢ less than the best bid."
          )
          await looksRight(page, "bot-stop-and-sell")
        }
        await stop
          .getByRole("button", {
            name: sells ? "Stop and sell" : "Stop the bot",
          })
          .click()
        await expect(stop).toHaveCount(0)
        await expect(
          panel(before, "Commands").getByRole("listitem").first()
        ).toContainText(sells ? "Stop, asked to sell what it holds" : "Stop")

        await desk.goOn()
        const after = await open(page)
        await expect(panel(after, "Holding")).toContainText(
          sells ? "No contract is open." : "TEST-1"
        )
        await show(after, "History")
        const log = panel(after, "Live log")
        await expect(log).toContainText("stopped_by_owner")
        await expect(log.getByText("Filled: sold")).toHaveCount(sells ? 1 : 0)
      } finally {
        await desk.close()
      }
    })

  test("stops a bot, moves it to another account at Kalshi and starts it again", async ({
    page,
    context,
  }) => {
    const desk = await openKalshiDesk(await ask(context, "accounts", true))
    try {
      const main = await openReal(page)
      const status = panel(main, "Bot status")
      await expect(status).toContainText("Cash at Kalshi $500.00")
      const press = async (action: string, answer: string): Promise<void> => {
        await main.getByRole("button", { name: action }).click()
        const dialog = page.getByRole("dialog", { name: action })
        await dialog.getByRole("button", { name: answer }).click()
        await expect(dialog).toHaveCount(0)
      }
      await press("Stop the bot", "Stop the bot")
      await expect(
        main.getByRole("button", { name: "Stop the bot" })
      ).toHaveCount(0)

      await show(main, "Setup")
      const account = panel(main, "Kalshi account")
      const choice = account.getByRole("combobox", { name: "Account" })
      await expect(choice.getByRole("option")).toHaveText([
        "Main account: $500.00 in cash",
        "Subaccount 3: $100.00 in cash",
      ])
      await expect(choice).toHaveValue("0")
      const change = account.getByRole("button", {
        name: "Trade in this account",
      })
      await expect(change).toBeDisabled()
      await looksRight(page, "bot-kalshi-accounts")
      await choice.selectOption({ label: "Subaccount 3: $100.00 in cash" })
      await change.click()
      await expect(account).toContainText(
        "The bot is told to trade in subaccount 3. Start it to trade there."
      )
      await expect(choice).toHaveValue("3")

      // The bot is there before it is started, and it does not start by itself.
      await show(main, "Live")
      await expect(status).toContainText("Cash at Kalshi $100.00")
      await press("Start the bot", "Start with real money")
      await expect(status).toContainText("Running")
      await expect(status).toContainText("Cash at Kalshi $100.00")
      await show(main, "History")
      await expect(panel(main, "Commands").getByRole("listitem")).toContainText(
        ["Start until you stop it", "Trade in subaccount 3 at Kalshi", "Stop"]
      )
    } finally {
      await desk.close()
    }
  })

  test("keeps the choice to sell away from real money", async ({
    page,
    context,
  }) => {
    await ask(context, "live", true)
    const main = await openReal(page)
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await expect(
      stop.getByRole("button", { name: "Stop the bot" })
    ).toBeVisible()
    await expect(stop.getByRole("switch")).toHaveCount(0)
  })

  test("says that a stop sells nothing by itself while a position is open", async ({
    page,
    context,
  }) => {
    await ask(context, "running", true)
    const main = await open(page)
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await expect(stop).toContainText(
      "What it holds stays open until the result."
    )
    await stop.getByRole("button", { name: "Stop the bot" }).click()
    await expect(stop).toHaveCount(0)
    const status = panel(main, "Bot status")
    await expect(status).toContainText("The bot is told to stop.")
    await expect(status).toContainText("The bot is switched off.")
    await expect(status).toContainText(
      "Your last command has not reached the bot yet."
    )
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Stop")
  })

  test("follows a strategy on whole hours through the last quarter, and names the level that it bought", async ({
    page,
    context,
  }) => {
    await ask(context, "hours", true)
    const main = await open(page)
    const HOURS = "Bitcoin (hourly levels, last 15 minutes)"
    const status = panel(main, "Bot status")
    await expect(status).toContainText("Trades 2 strategies with paper money")
    // The newest buy of both, by its own name: the 15-minute window closes at the same time.
    await expect(status).toContainText("3 PM above $88,100, called at 2:47 PM")
    await expect(status).toContainText("Contract 2:45 – 3:00 PM")
    const now = panel(main, "Every strategy right now").getByRole("button")
    await expect(now).toHaveCount(2)
    await expect(now.nth(0)).toContainText("No buy at 2:48 PM")
    await expect(now.nth(1)).toContainText(
      "Bitcoin, hourly levels, last 15 minutes"
    )
    await expect(now.nth(1)).toContainText("YESbought at 2:47 PM for 99¢")
    await now.nth(1).click()
    await expect(status).toContainText("Hourly levels of 3 PM")
    const call = panel(main, `Bot's call on ${HOURS}`)
    await expect(call).toContainText(
      "Hourly levels of 3 PM, traded 2:45 – 3:00 PM. YES wins at $88,100 or above"
    )
    await expect(call).toContainText("YES called at 2:47 PM")
    await expect(call).toContainText(
      "At 2:47 PM the bot called YES on 3 PM above $88,100: buy 25 at 99¢ or better."
    )
    await expect(call).toContainText("YES cost at 2:47 PM99¢")
    await expect(
      call.getByRole("link", { name: "Open the contract on Kalshi" })
    ).toHaveAttribute("href", /kxbtcd-26dec2815/i)
    // Each look names the level that was the best one. After its only buy the rule buys no more in this hour.
    const looks = panel(main, "Every decision on this hour").getByRole(
      "listitem"
    )
    await expect(looks).toHaveCount(13)
    await expect(looks.nth(0)).toContainText("No buy$88,200YES")
    await expect(looks.nth(1)).toContainText("Bought$88,100YES")
    await expect(looks.nth(2)).toContainText("No buy")
    await expect(looks.nth(3)).toContainText("To come")
    await looksRight(page, "bot-hours-live")

    await show(main, "Setup")
    const strategies = panel(main, "Strategies")
    const cards = strategies.getByRole("listitem")
    await expect(cards).toHaveCount(2)
    await expect(cards.nth(1)).toContainText("Hourly levels above 98¢ 1")
    await expect(cards.nth(1)).toContainText(
      "Bitcoin, hourly levels, last 15 minutesStake now 25%, began at 25%"
    )
    await looksRight(page, "bot-hours")
    await strategies.getByRole("button", { name: "Change strategies" }).click()
    const form = page.getByRole("dialog", { name: "Change strategies" })
    const coin = form.getByRole("listitem").nth(1).getByLabel("Coin")
    await expect(coin).toHaveValue("KXBTCD")
    await expect(coin.getByRole("option")).toHaveText([
      "Bitcoin, hourly levels, last 15 minutes",
    ])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-hours-change.png`,
    })
    await page.keyboard.press("Escape")
    await show(main, "History")
    await expect(panel(main, "Commands")).toContainText(
      `Assign 2 strategies on Bitcoin and ${HOURS}`
    )
  })

  test("shows what each of several strategies made, adds one on another coin, and goes back to one", async ({
    page,
    context,
  }) => {
    await ask(context, "set", true)
    const main = await open(page)
    const NAME = "Learned odds 5: favorites, pays up to 10¢ more"
    await expect(panel(main, "Bot status")).toContainText(
      "Trades 2 strategies with paper money"
    )
    // What each did on its contract. The first one fills the rest of the tab.
    const now = panel(main, "Every strategy right now").getByRole("button")
    await expect(now).toHaveCount(2)
    await expect(now.nth(0)).toContainText("Bitcoin")
    await expect(now.nth(0)).toContainText("No buy at 2:22 PM")
    await expect(now.nth(1)).toContainText("Ethereum")
    await expect(now.nth(1)).toContainText("UPbought at 2:21 PM for 80¢")
    await expect(panel(main, "Bot status")).toContainText(
      "Ethereum, called at 2:21 PM"
    )
    await expect(panel(main, "Bot's call on Bitcoin")).toContainText(
      "At 2:22 PM the bot passed"
    )
    await now.nth(1).click()
    await expect(now.nth(1)).toHaveAttribute("aria-pressed", "true")
    const call = panel(main, "Bot's call on Ethereum")
    await expect(call).toContainText("UP called at 2:21 PM")
    // This browser has no prices of Ethereum, so the numbers are those of the bot, with their time.
    await expect(call).toContainText("UP cost at 2:22 PM83¢")
    const decided = panel(main, "Every decision on this Ethereum contract")
    await expect(decided.getByText("Bought", { exact: true })).toHaveCount(1)
    await expect(decided.getByText("No buy", { exact: true })).toHaveCount(2)
    await looksRight(page, "bot-set-live")
    await show(main, "Setup")
    const strategies = panel(main, "Strategies")
    const cards = strategies.getByRole("listitem")
    await expect(cards).toHaveCount(2)
    const [bitcoin, ethereum] = SET_LEGS
    if (!bitcoin?.edge || !ethereum?.edge)
      throw new Error("The scene has two strategies with a measured edge.")
    // Each strategy by itself: its coin, its share, what it made in dollars, and its own edge.
    await expect(cards.nth(0)).toContainText(NAME)
    await expect(cards.nth(0)).toContainText("Bitcoin50% of the stake")
    await expect(cards.nth(0)).toContainText(
      "Since this run beganMade $3.20 after $0.42 in fees"
    )
    await expect(cards.nth(0)).toContainText(bitcoin.edge.sentence)
    await expect(cards.nth(1)).toContainText("Ethereum50% of the stake")
    await expect(cards.nth(1)).toContainText(
      "Since this run beganLost $1.10 after $0.21 in fees"
    )
    await expect(cards.nth(1)).toContainText(ethereum.edge.sentence)
    await expect(
      strategies.getByRole("link", { name: "All strategies" })
    ).toBeVisible()
    await looksRight(page, "bot-set")

    // Add a third on the next coin, with a share of its own.
    await strategies.getByRole("button", { name: "Change strategies" }).click()
    const form = page.getByRole("dialog", { name: "Change strategies" })
    await expect(form).toContainText(
      "The share is taken of what your trading settings stake on one trade: at 50% a trade is half as large."
    )
    await expect(form).toContainText(
      "The bot changes over within seconds. Each strategy goes on with what it holds, and what a removed strategy holds stays open until its result."
    )
    const rows = form.getByRole("listitem")
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0).getByLabel("Coin")).toHaveValue("KXBTC15M")
    await expect(rows.nth(0).getByLabel("Share of the stake")).toHaveValue("50")
    await expect(rows.nth(1).getByLabel("Coin")).toHaveValue("KXETH15M")
    await form.getByRole("button", { name: "Add a strategy" }).click()
    await expect(rows).toHaveCount(3)
    const third = form.getByRole("listitem", { name: "Strategy 3" })
    // The rule and the share of the one before, on a coin that it does not trade yet.
    await expect(third.getByLabel("Coin")).toHaveValue("KXSOL15M")
    const share = third.getByLabel("Share of the stake")
    await expect(share).toHaveValue("50")
    // Only the coins that a rule was tested on are offered.
    await expect(third.getByLabel("Coin").getByRole("option")).toHaveText([
      "Bitcoin",
      "Ethereum",
      "Solana",
      "XRP",
    ])
    await share.fill("")
    await form.getByRole("button", { name: "Assign these strategies" }).click()
    await expect(form).toContainText(
      "Enter a share above zero, in percent. 100 is the whole stake."
    )
    await expect(share).toHaveAttribute("aria-invalid", "true")
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-change-strategies.png`,
    })
    await share.fill("25")
    await form.getByRole("button", { name: "Assign these strategies" }).click()
    await expect(form).toHaveCount(0)
    await expect(strategies).toContainText(
      "3 strategies are assigned. The bot changes over within seconds."
    )
    await expect(cards).toHaveCount(3)
    await expect(cards.nth(2)).toContainText("Solana25% of the stake")
    // The bot has not read the command yet. What the two made stays with them, and the third has no result.
    await expect(strategies).toContainText(
      "The run under way still trades another one: 2 strategies. The bot changes over at its next look."
    )
    await expect(cards.nth(0)).toContainText("Made $3.20 after $0.42 in fees")
    await expect(cards.nth(2)).not.toContainText("Since this run began")
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Assign 3 strategies on Bitcoin, Ethereum, and Solana")

    // Back to one strategy with the whole stake on Bitcoin: a plan with one rule, as before there were several.
    await show(main, "Setup")
    await strategies.getByRole("button", { name: "Change strategies" }).click()
    await form.getByRole("button", { name: "Remove strategy 3" }).click()
    await form.getByRole("button", { name: "Remove strategy 2" }).click()
    await expect(rows).toHaveCount(1)
    await rows.nth(0).getByLabel("Share of the stake").fill("100")
    await form.getByRole("button", { name: "Assign this strategy" }).click()
    await expect(form).toHaveCount(0)
    const strategy = panel(main, "Strategy")
    await expect(strategy).toContainText(
      `${NAME} is assigned. The bot changes over within seconds.`
    )
    await expect(strategy).toContainText(ruleChecksum(defaultPlan().rule))
    await expect(strategy).toContainText(
      "The run under way still trades another one: 2 strategies."
    )
    await expect(panel(main, "Strategies")).toHaveCount(0)
    // What was assigned is still there after the page is loaded again.
    const again = await openAt(page, "/bot?side=paper&tab=setup")
    await expect(panel(again, "Strategy")).toContainText(NAME)
  })
})
