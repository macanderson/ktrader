import { expect } from "@playwright/test"
import type { Locator } from "@playwright/test"

import { openDesk, openKalshiDesk } from "./bot-desk"
import { SET_LEGS } from "./bot-set"
import {
  ask,
  assignElsewhere,
  botSwitch,
  BITCOIN,
  looksRight,
  open,
  openAt,
  openReal,
  openRow,
  panel,
  SCREENS,
  settled,
  show,
  traded,
  refusedOnce,
  startPaperRunElsewhere,
} from "./bot.support"
import { SAMPLE_COMMIT } from "./sample-commit"
import {
  accessibilityProblems,
  buttons,
  explained,
  seen,
  test,
} from "./support"

/**
 * The Bot page on the documents a bot and its owner would have written. They
 * are made up and written by the app's own writers: see `bot-samples.ts`. A
 * test asks for them by name in a cookie, which only this test server reads.
 * No bot runs here, except in the tests that call `openDesk` or `openKalshiDesk`: they
 * start one next to the browser, on paper or on a stand-in for Kalshi (`bot-desk.ts`).
 * No order reaches an exchange.
 */
const MADE_UP = "These records are made up for a test."

const isDesktop = (): boolean => test.info().project.name === "desktop"

test.describe("Bot", () => {
  test("says that file storage is missing and what to do about it", async ({
    page,
  }) => {
    const main = await open(page)
    await expect(main).toContainText("File storage is not connected")
    await expect(main).toContainText(
      "Set DOCUMENTS_BUCKET on the server, give the bot the same store, and restart the server."
    )
    // What to set, by name.
    await expect(main).toContainText("BLOB_STORE_ID")
    // Nothing to tell a bot. Only the switch to another one is there.
    await expect(buttons(main)).toHaveCount(0)
    await expect(botSwitch(main).getByRole("option")).toHaveText([
      "Real money",
      "Paper",
    ])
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
    await expect(status).toContainText("Paper money")
    // Nobody has said what is held, so the page does not say "nothing" either.
    await expect(panel(main, "Open trades")).toContainText(
      "No bot has said what it holds."
    )
    await expect(await openRow(main)).toContainText(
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
    await show(main, "Settings")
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
    await expect(status).toContainText(
      "Trades Learned odds 5: favorites, pays up to 10¢ more with paper money, until Dec 29, 1:04 PM."
    )
    // Today's result carries its sign and a mark, not a colour alone.
    const today = status.locator("div", { hasText: /^Today/ }).last()
    await expect(today).toContainText("−$4.25")
    await expect(today).toContainText("Stops at −$500.00")
    await expect(status).toContainText("$3.87")
    // The cash, and what was paid for the open position.
    await expect(status).toContainText("Account$995.75$992.05 in cash")

    // What is open stands right below, in the words of the contract.
    const trades = panel(main, "Open trades")
    await expect(trades).toContainText("1 open, 1 order waiting")
    // The first row of the table is its headings.
    const holding = trades.getByRole("row").nth(1)
    const waiting = trades
      .getByRole("list", { name: "Orders that wait" })
      .getByRole("listitem")
    await expect(holding).toContainText("10 DOWNBitcoin, 2:15 – 2:30 PM")
    expect(await explained(holding, "this trade")).toContain(
      "Pays $1 a contract if Bitcoin ends below the target."
    )
    await expect(holding).toContainText("Paid37¢ each$3.70 in all")
    await expect(holding).toContainText("DOWN wins +$6.13")
    await expect(holding).toContainText("UP wins −$3.87")
    // Both sides of the market, each with what waits in the order book. The server reads them,
    // here from made-up markets, and this browser has no price of its own for the contract.
    await expect(holding).toContainText(
      "UPBid 61¢ · 2,000 at 3 pricesAsk 63¢ · 600 at 2 prices"
    )
    await expect(holding).toContainText(
      "DOWN, heldBid 37¢ · 600 at 2 pricesAsk 39¢ · 2,000 at 3 prices"
    )
    await expect(holding).toContainText("If sold now−$0.33Sells for 37¢")
    // What the coin costs now and what it cost at the buy, and how far each is from the strike.
    await expect(holding).toContainText(
      "BitcoinNow $88,420.00At the buy $88,455.90"
    )
    await expect(holding).toContainText(
      "$88,208.30Now +$211.70, +0.24% UPAt the buy +$247.60, +0.28% UP"
    )
    expect(await explained(trades, "Open trades")).toContain(
      "The distance is the coin’s price minus the strike"
    )
    await expect(waiting).toContainText("Sell 10 DOWN at 45¢, waiting")
    await looksRight(page, "bot-running")

    await show(main, "Settings")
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
    // What the strategy does is on its own page.
    await expect(
      rule.getByRole("link", { name: /^Learned odds 5/ })
    ).toHaveAttribute("href", "/strategies/learned-odds@5")
    await expect(rule).not.toContainText("Buys when")
    await looksRight(page, "bot-running-setup")

    await show(main, "History")
    const reads = main.getByRole("list", { name: "What the bot reads" })
    await expect(reads).toContainText("Live prices from Kalshi: newest")
    await expect(reads).toContainText(/Positions checked \d+ s ago/)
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
    expect(await explained(log, "the check")).toContain(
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

    // Every trade of the run says where the coin stood when the bot bought.
    await show(main, "Profit and loss")
    const bought = panel(main, "Trades").getByRole("row")
    await expect(bought.nth(1)).toContainText("10 at 37¢")
    await expect(bought.nth(1)).toContainText("$88,455.90")
    await expect(bought.nth(2)).toContainText(
      "$88,412.50+$12.50, +0.01% from $88,400.00"
    )
  })

  test("says what the bot called on this contract, and what it decided each minute", async ({
    page,
    context,
  }) => {
    await ask(context, "running")
    const main = await open(page)
    const call = traded(main, BITCOIN)
    // Closed, the row says what the bot did here. The rest is one press away.
    await expect(call).toContainText("DOWNbought at 2:17 PM for 37¢")
    await expect(call).not.toContainText("DOWN called at 2:17 PM")
    await openRow(main)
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
    const minutes = panel(call, "Every decision on this contract")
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
    // Results of the past are one line, and the rest of them is one press away.
    await expect(panel(main, "Last results")).toContainText("+$2.21")
    await panel(main, "Open trades")
      .getByRole("button", { name: "All trades" })
      .click()
    await expect(panel(main, "Trade record")).toBeVisible()
    await expect(call).toHaveCount(0)
  })

  test("keeps the open tab in the address", async ({ page, context }) => {
    await ask(context, "running")
    const main = await open(page)
    await show(main, "Settings")
    await expect(page).toHaveURL(/\/bot\?side=paper&tab=setup$/)
    await page.reload()
    await expect(panel(main, "Strategy")).toBeVisible()
    await expect(panel(main, "What it trades")).toHaveCount(0)
    await show(main, "Now")
    await expect(page).toHaveURL(/\/bot\?side=paper&tab=live$/)
    await show(main, "Profit and loss")
    await expect(page).toHaveURL(/\/bot\?side=paper$/)
  })

  test("keeps the price that the owner paid by hand and compares it with the bot's", async ({
    page,
    context,
  }) => {
    await ask(context, "running", true)
    const call = await openRow(await open(page))
    const price = call.getByLabel("Your own price for DOWN", { exact: true })
    await call.getByRole("button", { name: "Save my price" }).click()
    await expect(call).toContainText("Enter the price of one contract.")
    await price.fill("38.5")
    await call.getByRole("button", { name: "Save my price" }).click()
    await expect(call).toContainText(
      "You paid 38.5¢ for DOWN, 1.5¢ more than the bot."
    )
    // It is still there after the page is loaded again, and stands beside the bot's trade.
    const again = await open(page)
    await openRow(again)
    await expect(call).toContainText("You paid 38.5¢ for DOWN")
    await show(again, "History")
    await expect(
      panel(again, "Trade record").getByRole("table", { name: "Newest trades" })
    ).toContainText("DOWN at 38.5¢1.5¢ more than the bot")
    await looksRight(page, "bot-own-price")
    await show(again, "Now")
    // The row that was open is open still.
    await call.getByRole("button", { name: "Remove my price" }).click()
    await expect(price).toBeVisible()
  })

  test("turns the alert for the bot's buys on and keeps that on this device", async ({
    page,
    context,
  }) => {
    await ask(context, "running")
    const main = await open(page)
    await show(main, "Settings")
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
    await show(main, "Now")
    const call = await openRow(main)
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
    const cells = panel(call, "Every decision on this contract").getByRole(
      "listitem"
    )
    await expect(cells).toHaveCount(13)
    await expect(cells.nth(0)).toContainText("No buy")
    await expect(cells.nth(2)).toContainText("Not sent")
    await expect(cells.nth(3)).toContainText("Bought")
    await expect(cells.nth(8)).toContainText("To come")
    const trades = panel(main, "Open trades")
    await expect(trades).toContainText("If sold now−$0.55Sells for 53¢")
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
    await expect(botSwitch(main)).toHaveValue("real")
    const status = panel(main, "Bot status")
    await expect(status).toContainText("Real money")
    await expect(status).toContainText("Running")
    await expect(status).toContainText("with real money, until you stop it.")
    await expect(status).toContainText("Account$416.08$412.38 in cash")
    await looksRight(page, "bot-real-running")
    await show(main, "Settings")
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
    await botSwitch(main).selectOption({ label: "Paper" })
    await page.waitForURL("**/bot?side=paper&tab=history")
    const paper = await settled(page)
    await expect(botSwitch(paper)).toHaveValue("paper")
    // Nothing of the one is on the page of the other.
    await expect(panel(paper, "Bot status")).toContainText("No bot yet")
    await expect(panel(paper, "Bot status")).toContainText("Paper money")
    await expect(paper).not.toContainText("$412.38")
    await expect(panel(paper, "Commands")).toContainText("None yet")

    await show(paper, "Now")
    await botSwitch(paper).selectOption({ label: "Real money" })
    await page.waitForURL("**/bot?tab=live")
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
    await expect(status).toContainText("Real money")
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
    await show(main, "Settings")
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
    expect(await explained(measured, "Measured edge")).toContain(
      "Only a size by the edge follows the measured edge. Your trades have the size you set."
    )
    await settings.getByRole("button", { name: "Change settings" }).click()
    const form = page.getByRole("dialog", { name: "Change trading settings" })
    await expect(form).toContainText("The account is the one at Kalshi.")
    await expect(
      form.getByLabel("Account value, in dollars", { exact: true })
    ).toHaveCount(0)
    const size = form.getByLabel("Contracts in each trade", { exact: true })
    await expect(size).toHaveValue("10")
    await size.fill("20")
    await expect(form).toContainText(
      "The limit for contracts per order is smaller than one trade."
    )
    await form
      .getByLabel("Most contracts in one order", { exact: true })
      .fill("20")

    // An empty field is no limit.
    await expect(form).toContainText("Leave a limit empty for no limit.")
    const daily = form.getByLabel("Loss in a day, in dollars or percent", {
      exact: true,
    })
    await expect(daily).toHaveValue("60")
    await expect(
      form.getByLabel("Loss in the whole run, in dollars or percent", {
        exact: true,
      })
    ).toHaveValue("")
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
    await expect(
      start.getByLabel("What it trades", { exact: true })
    ).toHaveCount(0)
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
    await show(main, "Settings")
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
    const orders = panel(main, "Open trades")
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
      expect.stringMatching(/^503: .*\/api\/bot\/activity\?bot=paper$/)
    )
    await expect
      .poll(() =>
        problems.every((problem) =>
          /^503: .*\/api\/bot\/activity\?bot=paper$|^console: Failed to load resource: .* 503 /.test(
            problem
          )
        )
      )
      .toBe(true)
    problems.length = 0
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
    await start
      .getByLabel("How long it may trade", { exact: true })
      .selectOption("12 hours")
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
    await show(main, "Settings")
    await expect(panel(main, "Strategy")).toContainText("Learned odds 5")

    // Change limits
    const limits = panel(main, "Limits")
    await limits.getByRole("button", { name: "Change limits" }).click()
    const form = page.getByRole("dialog", { name: "Change limits" })
    await expect(form).toContainText(
      "New limits apply from the bot's next look, also to a run that is under way."
    )
    const daily = form.getByLabel("Loss in a day, in dollars", {
      exact: true,
    })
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
    await show(again, "Settings")
    await expect(panel(again, "Limits")).toContainText("You asked for $10.00")
    await looksRight(page, "bot-after-commands")
  })

  for (const [scene, tab, button, dialog, save] of [
    ["off", "Limits", "Change limits", "Change limits", "Save the limits"],
    [
      ...["running", "Trading settings", "Change settings"],
      ...["Change trading settings", "Save settings"],
    ],
  ] as const)
    test(`does not save "${dialog}" over what somebody else changed meanwhile`, async ({
      page,
      context,
      problems,
    }) => {
      await ask(context, scene, true)
      const main = await open(page)
      await show(main, "Settings")
      await panel(main, tab).getByRole("button", { name: button }).click()
      const form = page.getByRole("dialog", { name: dialog })
      await expect(form).toBeVisible()
      // By an agent, or in another tab.
      const stop = { kind: "stop", sells: true }
      const other = await page.evaluate(async (body) => {
        const answer = await fetch("/api/bot/commands?bot=paper", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
        return answer.status
      }, stop)
      expect(other).toBe(200)
      // The page reads the bot again meanwhile. The form still names what it was opened on.
      await page.waitForResponse((answer) =>
        new URL(answer.url()).pathname.endsWith("/api/bot")
      )
      await form.getByRole("button", { name: save }).click()
      await expect(form).toContainText(
        "The settings of this bot have changed since this was opened, so nothing was changed."
      )
      // The browser notes every answer that is a no.
      expect(problems).not.toEqual([])
      expect(problems.filter((one) => !one.includes("409"))).toEqual([])
      problems.length = 0
    })

  test("changes the account, the trade size and the limits in one form", async ({
    page,
    context,
  }) => {
    await ask(context, "running", true)
    const main = await open(page)
    await show(main, "Settings")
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
    expect(await explained(measured, "Measured edge")).toContain(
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
      form.getByLabel("Orders that the strategy's estimate counts for", {
        exact: true,
      })
    ).toHaveValue("1000")
    await expect(
      form.getByLabel("Days until a result counts half", { exact: true })
    ).toHaveValue("30")
    await expect(form).toContainText("The next trade with these settings")
    expect(await accessibilityProblems(page)).toEqual([])
    await form
      .getByLabel("Account value, in dollars", { exact: true })
      .fill("5000")
    // A preset fills in shares of the account, which grow and shrink with it.
    await form.getByRole("button", { name: "All in" }).click()
    const largest = form.getByLabel("Largest trade, in dollars or percent", {
      exact: true,
    })
    await expect(largest).toHaveValue("100%")
    await expect(
      form.getByLabel("Loss in a day, in dollars or percent", { exact: true })
    ).toHaveValue("100%")
    await expect(form).toContainText("The new account, $5,000.00")
    await form
      .getByLabel("How the bot picks the size", { exact: true })
      .selectOption({ label: "The same money each time" })
    await form
      .getByLabel("Money in each trade, in dollars", { exact: true })
      .fill("250")
    // A sum is typed without a percent sign.
    await largest.fill("5000")
    await form
      .getByLabel("Smallest trade, in dollars or percent", { exact: true })
      .fill("6000")
    await form.getByRole("button", { name: "Save settings" }).click()
    await expect(form).toContainText(
      "The largest trade is below the smallest one."
    )
    await expect(largest).toHaveAttribute("aria-invalid", "true")
    expect(await accessibilityProblems(page)).toEqual([])
    await form
      .getByLabel("Smallest trade, in dollars or percent", { exact: true })
      .fill("1%")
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

  test("shows wins, losses and orders", async ({ page, context }) => {
    await ask(context, "running")
    const main = await open(page)
    await show(main, "History")
    const record = panel(main, "Trade record")
    await expect(record).toContainText("Win rate100.0%")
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
    await show(main, "Settings")
    // Without a run there is no panel for it, so nothing looks like a second account.
    await expect(panel(main, "Paper run")).toHaveCount(0)
    await main.getByRole("button", { name: "Stop the bot" }).click()
    const stop = page.getByRole("dialog", { name: "Stop the bot" })
    await stop.getByRole("button", { name: "Stop the bot" }).click()
    await expect(stop).toHaveCount(0)
    await main.getByRole("button", { name: "Start the bot" }).click()
    const start = page.getByRole("dialog", { name: "Start the bot" })
    const choice = start.getByLabel("What it trades", { exact: true })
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
    await expect(
      start.getByLabel("How long it may trade", { exact: true })
    ).toHaveCount(0)
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-start-paper-run.png`,
    })
    await start.getByRole("button", { name: "Start the bot" }).click()
    await expect(start).toHaveCount(0)
    await expect(panel(main, "Bot status")).toContainText(
      "On the paper run, with paper money. No order has its result yet."
    )
    await show(main, "Settings")
    const run = panel(main, "Paper run")
    expect(await explained(run, "Paper run")).toContain(
      "No verdict ends the run."
    )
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
    await show(main, "Settings")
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
    await expect(buttons(run)).toHaveCount(0)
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
    const paper = window.getByLabel("Strategy on paper", { exact: true })
    await expect(paper).toHaveValue("keep")
    await expect(
      window.getByLabel("Strategy with real money", { exact: true })
    ).toHaveValue("keep")
    await expect(window).not.toContainText("ends a paper run")
    // What a pick would replace stands beside it, for each bot.
    for (const name of ["bot on paper", "bot with real money"])
      await expect(
        window.getByRole("region", { name: `What the ${name} trades now` })
      ).toBeVisible()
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

    await show(main, "Settings")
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

  test("asks again when the strategies changed while the window of the new version was open", async ({
    page,
    context,
    problems,
  }) => {
    await ask(context, "update", true)
    const main = await open(page)
    const notice = panel(main, "New version")
    await notice.getByRole("button", { name: "See what is new" }).click()
    const window = page.getByRole("dialog", { name: "Move to the new version" })
    const paper = window.getByLabel("Strategy on paper", { exact: true })
    await paper.selectOption({ index: 1 })
    const now = window.getByRole("region", {
      name: "What the bot on paper trades now",
    })
    const other = "Learned odds 2: every minute"
    await expect(now).not.toContainText(other)
    await assignElsewhere(page, "paper", "version:learned-odds@2")

    const move = window.getByRole("button", { name: "Move both bots" })
    await move.click()
    await expect(window.getByRole("alert")).toContainText(
      "The strategies of the bot on paper have changed since this was prepared, so nothing was moved."
    )
    await expect(now).toContainText(other)
    await expect(paper).not.toHaveValue("keep")
    await expect(notice).toContainText("A new version is ready")
    expect(await accessibilityProblems(page)).toEqual([])
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-move-changed.png`,
    })
    // The next press is for the plan that the window shows by now.
    await move.click()
    await expect(window).toHaveCount(0)
    await expect(notice).toContainText("Moving to the new version")
    await refusedOnce(problems)
  })

  test("tells the owner to update a bot that ignores the settings", async ({
    page,
    context,
  }) => {
    await ask(context, "off")
    const main = await open(page)
    await show(main, "Settings")
    const settings = panel(main, "Trading settings")
    await expect(settings).toContainText(
      `sudo ktrader-bot update ${SAMPLE_COMMIT}`
    )
    await expect(
      settings.getByRole("button", { name: "Change settings" })
    ).toHaveCount(0)
  })

  for (const [name, word, says] of [
    ["bot", "Running", "1 open, 1 order waiting"],
    ["bot-stopped", "Stopped itself", "Nothing is open."],
  ] as const)
    test(`the gallery's sample ${name} shows the same page and sends nothing`, async ({
      page,
    }) => {
      await page.goto(`/kit/${name}`)
      const main = seen(page.getByRole("main"))
      const status = panel(main, "Bot status")
      await expect(status).toContainText(word)
      await expect(panel(main, "Against the tests")).toContainText(
        "Trades found"
      )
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
      await looksRight(page, `kit-${name}-run`)
      await show(main, "Now")
      await expect(panel(main, "Open trades")).toContainText(says)
      await looksRight(page, `kit-${name}`)
      await show(main, "History")
      await expect(panel(main, "Checks and orders")).toContainText(
        name === "bot"
          ? "1,248 minutes checked, 37 cheap enough."
          : "Nothing counted yet"
      )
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
      await looksRight(page, `kit-${name}-history`)
      await show(main, "Settings")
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
        await expect(panel(before, "Open trades")).toContainText("TEST-1")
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
        await expect(panel(after, "Open trades")).toContainText(
          sells ? "Nothing is open." : "TEST-1"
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
      await expect(status).toContainText("$500.00 in cash")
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

      await show(main, "Settings")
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
      await show(main, "Now")
      await expect(status).toContainText("$100.00 in cash")
      await press("Start the bot", "Start with real money")
      await expect(status).toContainText("Running")
      await expect(status).toContainText("$100.00 in cash")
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
    await expect(panel(main, "Bot status")).toContainText(
      "Trades 2 strategies with paper money"
    )
    const held = panel(main, "Open trades")
    await expect(held).toContainText("25 YESBitcoin, 3 PM above $88,100")
    // An hourly contract says YES and NO, and its strike is the level.
    await expect(held).toContainText("YES wins +$0.23NO wins −$24.77")
    await expect(held).toContainText("$88,100Now +$320.01, +0.36% YES")
    await expect(traded(main, BITCOIN)).toContainText("No buy at 2:48 PM")
    const call = traded(main, "Bitcoin Hourly levels")
    await expect(call).toContainText("YESbought at 2:47 PM for 99¢")
    await openRow(main, "Bitcoin Hourly levels")
    await expect(call).toContainText(
      "Hourly levels of 3 PM, traded 2:45 – 3:00 PM. YES wins at $88,100 or above"
    )
    await expect(call).toContainText("YES called at 2:47 PM")
    await expect(call).toContainText(
      "At 2:47 PM the bot called YES on Bitcoin, 3 PM above $88,100: buy 25 at 99¢ or better."
    )
    await expect(call).toContainText("YES cost at 2:47 PM99¢")
    await expect(
      call.getByRole("link", { name: "Open the contract on Kalshi" })
    ).toHaveAttribute("href", /kxbtcd-26dec2815/i)
    // Each look names the level that was the best one. After its only buy the rule buys no more in this hour.
    const looks = panel(call, "Every decision on this hour").getByRole(
      "listitem"
    )
    await expect(looks).toHaveCount(13)
    await expect(looks.nth(0)).toContainText("No buy$88,200YES")
    await expect(looks.nth(1)).toContainText("Bought$88,100YES")
    await expect(looks.nth(2)).toContainText("No buy")
    await expect(looks.nth(3)).toContainText("To come")
    await looksRight(page, "bot-hours-live")

    await show(main, "Settings")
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
    const coin = form
      .getByRole("listitem")
      .nth(1)
      .getByLabel("Coin", { exact: true })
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

  test("keeps what was entered when the strategies changed elsewhere, and shows what the bot trades now", async ({
    page,
    context,
    problems,
  }) => {
    await ask(context, "set", true)
    const main = await openAt(page, "/bot?side=paper&tab=setup")
    await main.getByRole("button", { name: "Change strategies" }).click()
    const form = page.getByRole("dialog", { name: "Change strategies" })
    await form.getByRole("button", { name: "Add a strategy" }).click()
    const share = form
      .getByRole("listitem", { name: "Strategy 3" })
      .getByLabel("Share of the stake", { exact: true })
    await share.fill("15")
    await assignElsewhere(page, "paper", "version:learned-odds@12")
    const assign = { name: "Assign these strategies" }
    const asks = page.getByRole("dialog", { name: "Trade these strategies?" })
    await form.getByRole("button", assign).click()
    await asks.getByRole("button", assign).click()
    // Back in the editor, with the plan of now above the button.
    await expect(asks).toHaveCount(0)
    await expect(form.getByRole("alert")).toContainText(
      "have changed since this was prepared, so nothing was changed"
    )
    const now = form.getByRole("region", { name: "What the bot trades now" })
    await expect(now.getByRole("listitem")).toHaveText([/Learned odds 12/])
    await expect(share).toHaveValue("15")
    await looksRight(page, "bot-plan-changed")
    await form.getByRole("button", assign).click()
    await asks.getByRole("button", assign).click()
    await expect(form).toHaveCount(0)
    await expect(panel(main, "Strategies").getByRole("listitem")).toHaveCount(3)
    await refusedOnce(problems)
  })

  test("says in the editor that the next press ends a paper run that began elsewhere", async ({
    page,
    context,
    problems,
  }) => {
    await ask(context, "set", true)
    const main = await openAt(page, "/bot?side=paper&tab=setup")
    await main.getByRole("button", { name: "Change strategies" }).click()
    const form = page.getByRole("dialog", { name: "Change strategies" })
    await startPaperRunElsewhere(page)
    const assign = { name: "Assign these strategies" }
    await form.getByRole("button", assign).click()
    await page
      .getByRole("dialog", { name: "Trade these strategies?" })
      .getByRole("button", assign)
      .click()
    const now = form.getByRole("region", { name: "What the bot trades now" })
    await expect(now).toContainText("It is on the paper run.")
    // At once, and not after the next poll of the page.
    expect(await form.textContent()).toContain(
      "This ends the paper run, which cannot be taken up again"
    )
    await form.getByRole("button", { name: "Not now" }).click()
    await expect(form).toHaveCount(0)
    // The editor opens on the plan of now.
    await main.getByRole("button", { name: "Change strategies" }).click()
    await expect(form.getByRole("listitem")).toHaveCount(1)
    await refusedOnce(problems)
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
    // What each did on its contract, one row each. A row opens to its decisions.
    const first = traded(main, BITCOIN)
    await expect(first).toContainText("No buy at 2:22 PM")
    await openRow(main)
    await expect(first).toContainText("At 2:22 PM the bot passed")
    const call = traded(main, "Ethereum 15-minute")
    await expect(call).toContainText("UPbought at 2:21 PM for 80¢")
    // One row is open at a time.
    await openRow(main, "Ethereum 15-minute")
    await expect(first).not.toContainText("At 2:22 PM the bot passed")
    await expect(call).toContainText("UP called at 2:21 PM")
    // This browser has no prices of Ethereum, so the numbers are those of the bot, with their time.
    await expect(call).toContainText("UP cost at 2:22 PM83¢")
    const decided = panel(call, "Every decision on this Ethereum contract")
    await expect(decided.getByText("Bought", { exact: true })).toHaveCount(1)
    await expect(decided.getByText("No buy", { exact: true })).toHaveCount(2)
    await looksRight(page, "bot-set-live")
    await show(main, "Settings")
    const strategies = panel(main, "Strategies")
    const cards = strategies.getByRole("listitem")
    await expect(cards).toHaveCount(2)
    const [bitcoin, ethereum] = SET_LEGS
    if (!bitcoin?.edge || !ethereum?.edge)
      throw new Error("The scene has two strategies with a measured edge.")
    // Each strategy by itself: its coin, its share, and its own edge. What it made is in the tab of the run.
    await expect(cards.nth(0)).toContainText(NAME)
    await expect(cards.nth(0)).toContainText("Bitcoin50% of the stake")
    expect(await explained(cards.nth(0), "its measured edge")).toContain(
      bitcoin.edge.sentence
    )
    await expect(cards.nth(1)).toContainText("Ethereum50% of the stake")
    expect(await explained(cards.nth(1), "its measured edge")).toContain(
      ethereum.edge.sentence
    )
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
    await expect(rows.nth(0).getByLabel("Coin", { exact: true })).toHaveValue(
      "KXBTC15M"
    )
    await expect(
      rows.nth(0).getByLabel("Share of the stake", { exact: true })
    ).toHaveValue("50")
    await expect(rows.nth(1).getByLabel("Coin", { exact: true })).toHaveValue(
      "KXETH15M"
    )
    await form.getByRole("button", { name: "Add a strategy" }).click()
    await expect(rows).toHaveCount(3)
    const third = form.getByRole("listitem", { name: "Strategy 3" })
    // The rule and the share of the one before, on a coin that it does not trade yet.
    await expect(third.getByLabel("Coin", { exact: true })).toHaveValue(
      "KXSOL15M"
    )
    const share = third.getByLabel("Share of the stake", { exact: true })
    await expect(share).toHaveValue("50")
    // Only the coins that a rule was tested on are offered.
    await expect(
      third.getByLabel("Coin", { exact: true }).getByRole("option")
    ).toHaveText(["Bitcoin", "Ethereum", "Solana", "XRP"])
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
    const asks = page.getByRole("dialog", { name: "Trade these strategies?" })
    await expect(
      asks.getByRole("rowheader", { name: /^Solana/ })
    ).toContainText("25% of the stake")
    await page.screenshot({
      path: `${SCREENS}/${test.info().project.name}/bot-confirm-strategies.png`,
    })
    await asks.getByRole("button", { name: "Assign these strategies" }).click()
    await expect(form).toHaveCount(0)
    await expect(strategies).toContainText(
      "3 strategies are assigned. The bot changes over within seconds."
    )
    await expect(cards).toHaveCount(3)
    await expect(cards.nth(2)).toContainText("Solana25% of the stake")
    // The bot has not read the command yet.
    await expect(strategies).toContainText(
      "The run under way still trades another one: 2 strategies. The bot changes over at its next look."
    )
    await show(main, "History")
    await expect(
      panel(main, "Commands").getByRole("listitem").first()
    ).toContainText("Assign 3 strategies on Bitcoin, Ethereum, and Solana")

    // Back to one strategy with the whole stake on Bitcoin: a plan with one rule, as before there were several.
    await show(main, "Settings")
    await strategies.getByRole("button", { name: "Change strategies" }).click()
    await form.getByRole("button", { name: "Remove strategy 3" }).click()
    await form.getByRole("button", { name: "Remove strategy 2" }).click()
    await expect(rows).toHaveCount(1)
    await rows
      .nth(0)
      .getByLabel("Share of the stake", { exact: true })
      .fill("100")
    await form.getByRole("button", { name: "Assign this strategy" }).click()
    await asks.getByRole("button", { name: "Assign this strategy" }).click()
    await expect(form).toHaveCount(0)
    const strategy = panel(main, "Strategy")
    await expect(strategy).toContainText(
      `${NAME} is assigned. The bot changes over within seconds.`
    )
    await expect(strategy).toContainText(
      "The run under way still trades another one: 2 strategies."
    )
    await expect(panel(main, "Strategies")).toHaveCount(0)
    // What was assigned is still there after the page is loaded again.
    const again = await openAt(page, "/bot?side=paper&tab=setup")
    await expect(panel(again, "Strategy")).toContainText(NAME)
  })
})
