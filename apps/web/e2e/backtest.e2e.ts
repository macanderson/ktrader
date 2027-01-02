import { BOT_REACTION } from "@ktrader/core"
import type { BacktestResult } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import type { AccountResult, AccountSettings } from "@ktrader/core/account"
import { DEFAULT_EDGE } from "@ktrader/core/edge-track"
import { isLadder } from "@ktrader/core/rules/ladder"
import { runBacktest } from "@ktrader/core/sim/backtest"
import type { BacktestInput } from "@ktrader/core/sim/backtest"
import { runChecks } from "@ktrader/core/sim/robust"
import type { Checks } from "@ktrader/core/sim/robust"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { triesBar, verdictAfterTries } from "@ktrader/core/tries"
import { DOLLAR } from "@ktrader/core/units"
import {
  dayOfYear,
  eachDollars,
  perContract,
  plainDollars,
  rangeEach,
  signedEachDollars,
  signedPlainDollars,
} from "@ktrader/ui/lib/format"
import type { CheckLine } from "@ktrader/ui/kit/check-list"
import { expect } from "@playwright/test"
import type { Locator, Page } from "@playwright/test"

import type { BacktestSetup, Refusal, RunTicket } from "../lib/backtest/api"
import { PATHS } from "../lib/backtest/api"
import { checkLines, checksSummary } from "../lib/backtest/checks"
import { edgeStory } from "../lib/backtest/edge"
import { edgeWords, strategyOf } from "../lib/backtest/results"
import { SAMPLE_DATASET } from "../lib/backtest/testing"
import {
  DATABASE,
  HOURLY_SAMPLE,
  LOCKED_DAYS,
  LOCKED_FROM,
  MISSING_EVENTS,
  OPEN_DAYS,
  PER_DAY,
  sampleLevels,
  sampleMarkets,
  test,
} from "./backtest-sample"
import { accessibilityProblems, buttons, explained, seen } from "./support"

// One after the other: every test fills the storage of its worker's app anew.
test.describe.configure({ mode: "default" })

const [strategy] = STRATEGY_VERSIONS
if (!strategy) throw new Error("the strategies are gone")
/** The rule the page opens with. */
const opening = strategy.rule

/** That rule on the open days of the sample, as the page's worker replays it. */
const inputOf = (
  tried: number,
  account: AccountSettings = DEFAULT_ACCOUNT
): BacktestInput => ({
  rule: opening,
  reaction: BOT_REACTION,
  dataset: { id: SAMPLE_DATASET, version: "any", lockedFrom: LOCKED_FROM },
  markets: sampleMarkets().slice(0, OPEN_DAYS).flat(),
  locked: false,
  tried,
  account,
})

/** What the engine makes of that rule on the open days of the sample. */
const expected = (
  tried: number,
  account: AccountSettings = DEFAULT_ACCOUNT
): BacktestResult => runBacktest(inputOf(tried, account))

/** How far that result can be trusted. */
const checksOf = (tried: number): Checks => runChecks(inputOf(tried))

/** The same in the page's words, beside the answer the page gives the result. */
function trustLines(tried: number): CheckLine[] {
  const { all, verdict } = expected(tried)
  return checkLines(
    checksOf(tried),
    verdictAfterTries(verdict, triesBar(all, tried))
  )
}

/** What the money became. The engine always says when it is given a sum. */
function moneyOf({ account }: BacktestResult): AccountResult {
  if (!account) throw new Error("the engine worked out no account")
  return account
}

const main = (page: Page): Locator => seen(page.getByRole("main"))
const settings = (page: Page): Locator =>
  main(page).getByRole("region", { name: "Test settings" })
const result = (page: Page): Locator =>
  main(page).getByRole("region", { name: "Result" })
/** One number of the result, with its name and its note. */
const tile = (page: Page, name: string): Locator =>
  result(page)
    .locator("dl > div")
    .filter({ has: page.getByText(name, { exact: true }) })
const oneContract = (page: Page): Locator =>
  main(page).getByRole("region", { name: "On one contract" })
const trust = (page: Page): Locator =>
  main(page).getByRole("region", { name: "Can it be trusted?" })
/** The bot has the same setting under the same name. */
const follows = (page: Page): Locator =>
  settings(page).getByRole("switch", {
    name: "Let the stake follow the measured edge",
  })
const edge = (page: Page): Locator =>
  main(page).getByRole("region", { name: "The edge over time" })
const runButton = (page: Page): Locator =>
  settings(page).getByRole("button", { name: "Run the test" })

/** The form opens on the newest 30 open days. The sample has a few more, and the tests run on all. */
const allDays = (page: Page): Promise<void> =>
  settings(page)
    .getByRole("button", { name: /^Use all \d+ open days$/ })
    .click()

async function open(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/backtest`)
  await expect(runButton(page)).toBeEnabled()
  await allDays(page)
}

/** Runs the test and waits until the server has the result. */
async function run(page: Page): Promise<void> {
  await runButton(page).click()
  await expect(result(page)).toBeVisible()
  await expect(runButton(page)).toBeEnabled()
  await expect(settings(page).getByText("Saving the result.")).toHaveCount(0)
  await expect(settings(page).getByRole("alert")).toHaveCount(0)
}

test("says what is missing when there is no storage", async ({
  page,
  bare,
}, testInfo) => {
  await page.goto(`${bare.origin}/backtest`)
  await expect(main(page).getByText("No data to test on")).toBeVisible()
  await expect(
    main(page).getByText(/Set DOCUMENTS_BUCKET on the server and restart it/)
  ).toBeVisible()
  const setup = main(page).getByRole("region", { name: "Setup" })
  await expect(setup.getByText("File storage")).toBeVisible()
  await expect(setup.getByText("DATABASE_URL")).toBeVisible()
  // Nothing to run, and nothing that pretends to.
  await expect(buttons(main(page))).toHaveCount(0)
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("no-storage.png"),
    fullPage: true,
  })
})

test("runs a rule on the sample and shows the engine's numbers", async ({
  page,
  sample,
}, testInfo) => {
  await page.goto(`${sample.origin}/backtest`)
  await expect(runButton(page)).toBeEnabled()
  const form = settings(page)
  const firstDay = form.getByLabel("First day", { exact: true })
  await expect(firstDay).toHaveValue("2026-09-12")
  await allDays(page)
  await expect(
    form.getByRole("button", { name: `Use all ${OPEN_DAYS} open days` })
  ).toHaveCount(0)
  await expect(form.getByLabel("Data", { exact: true })).toHaveValue(
    SAMPLE_DATASET
  )
  await expect(form.getByLabel("Rule", { exact: true })).toHaveValue(
    `version:${strategy.id}`
  )
  await expect(form.getByLabel("Start with", { exact: true })).toHaveValue(
    "100"
  )
  // Empty when the account has no largest order.
  await expect(form.getByLabel("Largest order", { exact: true })).toHaveValue(
    String(DEFAULT_ACCOUNT.mostContracts ?? "")
  )
  await expect(follows(page)).toBeChecked()
  await expect(
    form.getByLabel("Orders that the strategy's estimate counts for", {
      exact: true,
    })
  ).toHaveValue(String(DEFAULT_EDGE.priorOrders))
  await expect(
    form.getByLabel("Days until a result counts half", { exact: true })
  ).toHaveValue(String(DEFAULT_EDGE.halfLifeDays))
  await expect(firstDay).toHaveValue("2026-09-07")
  await expect(form.getByLabel("Last day", { exact: true })).toHaveValue(
    "2026-10-11"
  )
  await expect(
    form.getByText(`${OPEN_DAYS} open days, ${LOCKED_DAYS} locked`)
  ).toBeVisible()
  await expect(
    form.getByText(`${OPEN_DAYS} days, ${OPEN_DAYS * PER_DAY} contracts`, {
      exact: false,
    })
  ).toContainText("Run 1 on this data.")
  // A day with holes says so before the run, beside its result and in the list of runs.
  const holes = `${MISSING_EVENTS} events are missing from these days, because Kalshi gave no result or no prices for them in time: Sep 8, 2026 (${MISSING_EVENTS}).`
  expect(await explained(form, "the missing events")).toContain(holes)
  await expect(main(page).getByText("No test yet")).toBeVisible()
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("before.png"),
    fullPage: true,
  })

  await run(page)
  const first = expected(1)
  const bar = triesBar(first.all, 1)
  if (bar.margin === null) throw new Error("the sample has one day only")
  expect(first.all.trades).toBeGreaterThan(100)
  const verdict = result(page)
  const money = moneyOf(first)
  await expect(
    verdict.getByRole("heading", { name: strategyOf(opening).title })
  ).toBeVisible()
  await expect(verdict.getByText("$100 became", { exact: true })).toBeVisible()
  await expect(
    verdict.getByText(plainDollars(money.end), { exact: true })
  ).toBeVisible()
  await expect(
    verdict.getByText(signedPlainDollars(money.end - money.settings.start), {
      exact: true,
    })
  ).toBeVisible()
  await expect(verdict.getByText("Deepest fall")).toBeVisible()
  await expect(verdict).toContainText("9 of 10 replays ended")
  const followed = edgeWords(money)
  if (followed === null) throw new Error("no stake followed the measured edge")
  const sure = await explained(verdict, "how sure the end is")
  expect(sure).toContain("In 9 of 10 reshuffled histories")
  expect(sure).toContain(followed)
  // What it rests on, as numbers.
  await expect(tile(page, "Days of data")).toContainText(
    `${OPEN_DAYS}Sep 7 to Oct 11, 2026`
  )
  await expect(tile(page, "Days without data")).toContainText(
    "0Every day has some"
  )
  await expect(tile(page, "Tries so far")).toContainText("1On this data")
  await expect(tile(page, "Needed each")).toContainText(
    `${eachDollars(bar.margin)}To be more than luck. It made ${signedEachDollars(first.all.net)}`
  )
  const leftOut = await explained(verdict, "what this test leaves out")
  expect(leftOut).toContain(holes)
  expect(leftOut).toContain("The newest weeks are locked and not part of this.")
  // One contract at a time, for comparing rules.
  const each = oneContract(page)
  await expect(
    each.getByText(signedEachDollars(first.all.net), { exact: true })
  ).toBeVisible()
  await expect(each).toContainText(
    `95% sure: ${rangeEach(first.all.net, first.all.margin)}`
  )
  await expect(
    each.getByText(first.all.trades.toLocaleString("en-US"), { exact: true })
  ).toBeVisible()
  const tries = await explained(verdict, "Needed each")
  expect(tries).toContain("No run came before this one.")
  expect(tries).toContain(
    `After 1 try, a result has to make ${perContract(bar.margin)} to be more than luck.`
  )
  await expect(main(page)).not.toContainText("±")

  // How far to trust it: the engine's own answers, a moment after the result.
  const lines = trustLines(1)
  expect(lines.length).toBeGreaterThanOrEqual(5)
  await expect(trust(page)).toContainText(checksSummary(lines))
  const questions = trust(page).getByRole("listitem")
  await expect(questions).toHaveCount(lines.length)
  for (const [at, { name, title, detail }] of lines.entries()) {
    const question = questions.nth(at)
    await expect(question).toContainText(name)
    await expect(question).toContainText(title)
    expect(await explained(question, `the question "${name}"`)).toContain(
      detail
    )
  }

  // What a contract made as the days went by, from the same checks.
  const story = edgeStory(checksOf(1))
  const newest = story?.points.at(-1)
  if (!story || !newest) throw new Error("the sample has too few days")
  await expect(edge(page)).toContainText(story.sentence)
  if (story.fall) await expect(edge(page)).toContainText(story.fall)
  await expect(edge(page).getByRole("slider")).toHaveAttribute(
    "aria-valuetext",
    `30 days up to ${dayOfYear(newest.ts)}: ${signedEachDollars(newest.net)} a contract`
  )

  // The line of the chart, and the same points as a table next to it.
  await expect(
    main(page).getByRole("slider", { name: /What the account was worth/ })
  ).toBeVisible()
  const months = main(page).getByRole("table", {
    name: "The account month by month",
  })
  await expect(months.getByRole("row")).toHaveCount(money.byMonth.length + 1)
  await expect(
    main(page).getByText(/^Sample contracts, Sep 7 to Oct 11, 2026$/)
  ).toBeVisible()

  // It is counted, and the next one knows.
  const tried = main(page).getByRole("region", { name: "Rules tried" })
  await expect(tried.getByRole("listitem")).toHaveCount(1)
  await expect(tried).toContainText(`${MISSING_EVENTS} events missing`)
  // The range is a whole sentence. It takes no room from the name, and nothing sticks out.
  const range = tried.getByText(/ trades a month, as in /)
  await expect(range).toBeVisible()
  expect(
    await tried.getByRole("listitem").evaluate((row) => {
      const edge = row.getBoundingClientRect().right
      const name = row.querySelector("p")?.getBoundingClientRect().width ?? 0
      return {
        hasName: name >= 80,
        past: [...row.querySelectorAll("p, div")].filter(
          (part) => part.getBoundingClientRect().right > edge + 1
        ).length,
      }
    })
  ).toEqual({ hasName: true, past: 0 })
  await expect(form).toContainText("Run 2 on this data.")
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("result.png"),
    fullPage: true,
  })

  await run(page)
  const again = triesBar(expected(2).all, 2)
  const later = await explained(verdict, "Needed each")
  expect(later).toContain("1 run came before this one.")
  expect(later).toContain(
    `After 2 tries, a result has to make ${perContract(again.margin ?? 0)} to be more than luck.`
  )
  await expect(tried.getByRole("listitem")).toHaveCount(2)

  await page.emulateMedia({ colorScheme: "dark" })
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("result-dark.png"),
    fullPage: true,
  })
})

test("takes the rule of a second link while the page is still in memory", async ({
  page,
  sampleWithHours,
}) => {
  const hourly = STRATEGY_VERSIONS.find(({ rule }) => isLadder(rule))
  if (!hourly) throw new Error("no strategy trades whole hours")
  const rule = settings(page).getByLabel("Rule", { exact: true })
  await page.goto(`${sampleWithHours.origin}/backtest`)
  await expect(rule).toHaveValue(`version:${strategy.id}`)
  // What a link in the app does. A full load would start the page anew.
  for (const { id } of [hourly, strategy, hourly]) {
    await page.evaluate(
      (address) => {
        const { next } = window as unknown as {
          next: { router: { push(address: string): void } }
        }
        next.router.push(address)
      },
      `/backtest?rule=${encodeURIComponent(`version:${id}`)}`
    )
    await expect(rule).toHaveValue(`version:${id}`)
  }
})

test("tests a strategy on whole hours, one trade for all levels of an hour", async ({
  page,
  sampleWithHours,
}, testInfo) => {
  const version = STRATEGY_VERSIONS.find(({ rule }) => isLadder(rule))
  if (!version) throw new Error("no strategy trades whole hours")
  // The link of the Strategies page. It names the strategy, and the page finds the data that goes with it.
  const link = `/backtest?rule=${encodeURIComponent(`version:${version.id}`)}`
  await page.goto(`${sampleWithHours.origin}${link}`)
  await expect(runButton(page)).toBeEnabled()
  const form = settings(page)
  await expect(form.getByLabel("Data", { exact: true })).toHaveValue(
    HOURLY_SAMPLE
  )
  await expect(form.getByLabel("Rule", { exact: true })).toHaveValue(
    `version:${version.id}`
  )
  await allDays(page)
  await expect(form).toContainText(`${OPEN_DAYS} days`)
  await form.getByRole("button", { name: "Change the rule" }).click()
  await expect(form.getByLabel("Times per hour", { exact: true })).toHaveValue(
    "1"
  )
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("hours-rule.png"),
    fullPage: true,
  })

  await run(page)
  const input: BacktestInput = {
    ...inputOf(1),
    rule: version.rule,
    dataset: { id: HOURLY_SAMPLE, version: "any", lockedFrom: LOCKED_FROM },
    markets: sampleLevels().slice(0, OPEN_DAYS).flat(),
  }
  const { all, verdict, ...rest } = runBacktest(input)
  // One trade in an hour, although every hour has ten levels here.
  expect(all.trades).toBeGreaterThan(100)
  expect(all.markets).toBe(all.trades)
  const { end } = moneyOf({ all, verdict, ...rest })
  await expect(
    result(page).getByRole("heading", { name: strategyOf(version.rule).title })
  ).toBeVisible()
  await expect(
    result(page).getByText("$100 became", { exact: true })
  ).toBeVisible()
  await expect(
    result(page).getByText(plainDollars(end), { exact: true })
  ).toBeVisible()
  const each = oneContract(page)
  await expect(
    each.getByText(signedEachDollars(all.net), { exact: true })
  ).toBeVisible()
  await expect(
    each.getByText(all.trades.toLocaleString("en-US"), { exact: true })
  ).toBeVisible()
  await expect(trust(page)).toContainText(
    checksSummary(
      checkLines(runChecks(input), verdictAfterTries(verdict, triesBar(all, 1)))
    )
  )
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("hours-result.png"),
    fullPage: true,
  })

  // The other data goes with other rules, and the list of rules says which.
  await form.getByLabel("Data", { exact: true }).selectOption(SAMPLE_DATASET)
  await expect(
    form
      .getByLabel("Rule", { exact: true })
      .getByRole("option", { name: /Hourly levels/ })
  ).toHaveCount(0)
})

test("works the same result out for other money, and counts no new try", async ({
  page,
  sample,
}, testInfo) => {
  await open(page, sample.origin)
  const form = settings(page)
  const again = form.getByRole("button", {
    name: "Use this money on the last result",
  })
  await expect(again).toHaveCount(0)
  await run(page)
  await expect(again).toHaveCount(0)

  await form.getByLabel("Start with", { exact: true }).fill("0")
  await expect(form.getByLabel("Start with", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true"
  )
  await form.getByLabel("Start with", { exact: true }).fill("2500")
  await again.click()
  const verdict = result(page)
  await expect(
    verdict.getByText("$2,500 became", { exact: true })
  ).toBeVisible()
  const { end } = moneyOf(
    expected(1, { ...DEFAULT_ACCOUNT, start: 2_500 * DOLLAR })
  )
  await expect(
    verdict.getByText(plainDollars(end), { exact: true })
  ).toBeVisible()
  await expect(form).toContainText("Run 2 on this data.")
  await expect(
    main(page)
      .getByRole("region", { name: "Rules tried" })
      .getByRole("listitem")
  ).toHaveCount(1)
  // Other money changes no trade, so the checks of the result stay as they are.
  await expect(trust(page)).toContainText(checksSummary(trustLines(1)))

  // With the measured edge off its two numbers go away, and the same result is worked out with full stakes.
  const sure = () => explained(verdict, "how sure the end is")
  expect(await sure()).toContain("Stakes followed the measured edge")
  await follows(page).click()
  await expect(
    form.getByLabel("Days until a result counts half", { exact: true })
  ).toHaveCount(0)
  await again.click()
  await expect.poll(sure).not.toContain("Stakes followed the measured edge")
  await expect(
    verdict.getByText("$2,500 became", { exact: true })
  ).toBeVisible()
  await expect(form).toContainText("Run 2 on this data.")
  await page.screenshot({
    path: testInfo.outputPath("other-money.png"),
    fullPage: true,
  })
})

test("practices on made-up contracts without storage", async ({
  page,
  bare,
}, testInfo) => {
  await page.goto(`${bare.origin}/backtest?practice`)
  await allDays(page)
  await expect(main(page).getByText(/are made up for a test/)).toBeVisible()
  await runButton(page).click()
  await expect(
    result(page).getByText("$100 became", { exact: true })
  ).toBeVisible()
  await expect(settings(page).getByRole("alert")).toHaveCount(0)
  await expect(settings(page)).toContainText("Run 2 on this data.")
  // The practice has no worker: the page works the checks out itself, after the result.
  await expect(trust(page)).toContainText(/\d of \d checks hold/)
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("practice.png"),
    fullPage: true,
  })

  // The keyboard reads the edge day by day.
  const line = edge(page).getByRole("slider")
  await line.press("Home")
  await expect(line).toHaveAttribute(
    "aria-valuetext",
    /^30 days up to Oct 6: [+−]?\$0\.\d+ a contract$/
  )
  await line.press("ArrowRight")
  await expect(line).toHaveAttribute("aria-valuetext", /^30 days up to Oct 7:/)

  // The numbers behind a chart open below it, in a box that scrolls. The keyboard has to get there too.
  for (const [panel, name] of [
    ["What the account was worth", "What the account was worth over time"],
    [
      "The edge over time",
      "What a contract made over the 30 days up to each day",
    ],
  ] as const) {
    const chart = main(page).getByRole("region", { name: panel })
    const numbers = chart.getByRole("group", { name })
    await expect(numbers).toBeHidden()
    await chart.getByText("Show as a table").press("Enter")
    await expect(numbers).toBeVisible()
    expect(await accessibilityProblems(page)).toEqual([])
    await page.keyboard.press("Tab")
    await expect(numbers).toBeFocused()
    // The browser drops a key that comes before it has laid out the box, so one press is not enough on a slow machine.
    await expect
      .poll(async () => {
        await page.keyboard.press("End")
        return numbers.evaluate((box) => box.scrollTop)
      })
      .toBeGreaterThan(0)
  }
})

test("stays usable while a run is under way, and stops it", async ({
  page,
  sample,
  problems,
}, testInfo) => {
  await open(page, sample.origin)
  // The days are held back, so the run stays where it can be looked at.
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/backtest/shards/**", async (route) => {
    await held
    await route.continue().catch(() => undefined)
  })

  await runButton(page).click()
  const form = settings(page)
  const progress = form.getByRole("progressbar")
  await expect(progress).toBeVisible()
  await expect(form).toContainText(`Loading the data: 0 of ${OPEN_DAYS} days`)
  await expect(runButton(page)).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath("running.png"),
    fullPage: true,
  })

  // The page answers while the worker waits: the rule's settings open and take a number.
  await form.getByRole("button", { name: "Change the rule" }).click()
  const least = form.getByLabel("Price, at least", { exact: true })
  await least.fill("75")
  await expect(least).toHaveValue("75")
  await expect(form.getByLabel("Rule", { exact: true })).toHaveValue("changed")
  await expect(progress).toBeVisible()

  await form.getByRole("button", { name: "Stop" }).click()
  await expect(form.getByRole("status")).toContainText("The run was stopped")
  await expect(form.getByRole("status")).toContainText(
    "It showed no result, so it does not count as a try."
  )
  await expect(progress).toHaveCount(0)
  await expect(runButton(page)).toBeEnabled()
  // A run that showed no result is no try.
  await expect(form).toContainText("Run 1 on this data.")
  await expect(result(page)).toHaveCount(0)
  release()

  // The only trouble in the browser is the days that were cut off with the worker.
  await expect
    .poll(() =>
      problems.every((problem) => /shards.*ERR_ABORTED/.test(problem))
    )
    .toBe(true)
  problems.length = 0
})

test("checks the rule as it is typed, and passes on why a rule cannot run", async ({
  page,
  sample,
}, testInfo) => {
  await open(page, sample.origin)
  const form = settings(page)
  await form.getByRole("button", { name: "Change the rule" }).click()
  const least = form.getByLabel("Price, at least", { exact: true })
  await least.fill("98")
  await expect(least).toHaveAttribute("aria-invalid", "true")
  await expect(least).toHaveAccessibleDescription(
    "The lowest price has to be below the highest."
  )
  await expect(runButton(page)).toBeDisabled()
  await expect(form).toContainText("The rule cannot run yet.")
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("rule-form.png"),
    fullPage: true,
  })
  await least.fill("70")
  await expect(runButton(page)).toBeEnabled()

  // A rule that looks back ten seconds, on data with one price a minute.
  await form
    .getByLabel("Signal", { exact: true })
    .selectOption({ label: "Bitcoin moved" })
  await form.getByLabel("Within", { exact: true }).fill("10")
  await runButton(page).click()
  await expect(form.getByRole("alert")).toContainText(
    "This data has one price every 60 seconds, too few for this rule. Its signal looks back 10 seconds."
  )
  await expect(result(page)).toHaveCount(0)
  // It could not run, so it is no try either.
  await expect(form).toContainText("Run 1 on this data.")
})

test("counts the runs of a second tab", async ({ page, context, sample }) => {
  await open(page, sample.origin)
  const second = await context.newPage()
  await open(second, sample.origin)

  await run(page)
  expect(await explained(result(page), "Needed each")).toContain(
    "No run came before this one."
  )
  // The second tab was opened before that run, and still its own run is the second.
  await expect(settings(second)).toContainText("Run 1 on this data.")
  await run(second)
  const tries = await explained(result(second), "Needed each")
  expect(tries).toContain("1 run came before this one.")
  expect(tries).toContain("After 2 tries,")

  await page.reload()
  await expect(settings(page)).toContainText("Run 3 on this data.")
  await expect(
    main(page)
      .getByRole("region", { name: "Rules tried" })
      .getByRole("listitem")
  ).toHaveCount(2)
})

test("hands a test to the server, which goes on without the page", async ({
  page,
  sample,
}, testInfo) => {
  const form = settings(page)
  const onServer = form.getByRole("button", { name: "Run on the server" })
  const tried = main(page).getByRole("region", { name: "Rules tried" })
  await open(page, sample.origin)
  // The first questions get the answer that it is at work, as a longer test gives.
  const job = "**/api/backtest/jobs/*"
  await page.route(job, (route) =>
    route.fulfill({
      json: {
        ...{ state: "running", run: "any" },
        ...{ startedTs: Date.now(), endsBy: Date.now() + 800_000 },
      },
    })
  )
  await onServer.click()
  await expect(form).toContainText("Running on the server since")
  await expect(form).toContainText("You can close this page")
  await expect(tried.getByRole("button", { name: /^Open / })).toBeDisabled()
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("on-the-server.png"),
    fullPage: true,
  })
  await form.getByRole("button", { name: "Stop waiting" }).click()
  await expect(form).toContainText("The test goes on without this page")
  await page.unroute(job)

  await page.reload()
  await expect(form).toContainText("Run 2 on this data.")
  await expect(result(page)).toHaveCount(0)
  await tried.getByRole("button", { name: /^Open / }).click()
  // The same numbers as in the browser, with the chart and the checks.
  const { end } = moneyOf(expected(1))
  await expect(
    result(page).getByText(plainDollars(end), { exact: true })
  ).toBeVisible()
  await expect(trust(page)).toContainText(checksSummary(trustLines(1)))
  await expect(
    main(page).getByRole("slider", { name: /What the account was worth/ })
  ).toBeVisible()
  await expect(form.getByRole("alert")).toHaveCount(0)
  // Reading it is no new try.
  await expect(form).toContainText("Run 2 on this data.")
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({
    path: testInfo.outputPath("opened.png"),
    fullPage: true,
  })

  // Whoever waits gets the result without another click.
  await allDays(page)
  await onServer.click()
  await expect(tile(page, "Tries so far")).toContainText("2On this data")
  await expect(form).toContainText("Run 3 on this data.")
})

test("keeps the locked weeks shut, whatever the browser's clock says", async ({
  page,
  sample,
}, testInfo) => {
  // Years after the locked weeks would have opened.
  await page.clock.setFixedTime(new Date("2031-06-01T12:00:00Z"))
  await open(page, sample.origin)
  expect(await page.evaluate(() => new Date().getUTCFullYear())).toBe(2031)

  const lock = main(page).getByRole("region", { name: "Locked weeks" })
  await expect(lock).toContainText(
    `Oct 12 to Oct 15, 2026: ${LOCKED_DAYS} days, ${LOCKED_DAYS * PER_DAY} contracts`
  )
  const about = await explained(lock, "Locked weeks")
  expect(about).toContain("The oldest of them opens on Nov 16, 2026")
  expect(about).toContain(
    "The look is used up as soon as its run starts, even when you stop the run."
  )
  // Without a database no rule can be committed, so nothing opens them.
  await expect(lock).toContainText(
    "A committed rule is kept in the database, and there is none."
  )
  await expect(buttons(lock)).toHaveCount(0)
  await lock.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("locked-weeks.png") })

  // Asking for the locked days by date gets the open ones only.
  const form = settings(page)
  await form.getByLabel("Last day", { exact: true }).fill("2026-10-15")
  await expect(form).toContainText(
    `${OPEN_DAYS} days, ${OPEN_DAYS * PER_DAY} contracts`
  )
  await run(page)
  await expect(
    main(page).getByText(/^Sample contracts, Sep 7 to Oct 11, 2026$/)
  ).toBeVisible()
  await expect(
    oneContract(page).getByText(
      expected(1).all.trades.toLocaleString("en-US"),
      {
        exact: true,
      }
    )
  ).toBeVisible()

  // Past the page, the server says the same.
  const { origin } = sample
  const setup = (await (
    await page.request.get(origin + PATHS.setup)
  ).json()) as BacktestSetup
  const [dataset] = setup.datasets
  const locked = dataset?.days.filter((day) => day.locked) ?? []
  expect(locked).toHaveLength(LOCKED_DAYS)
  const openRun = dataset?.runs[0]?.id ?? null
  expect(openRun).not.toBeNull()
  for (const day of locked)
    for (const runId of [null, openRun, "made-up"]) {
      const answer = await page.request.get(
        origin + PATHS.shard(SAMPLE_DATASET, day.name, runId)
      )
      expect(answer.status()).toBe(403)
      expect(((await answer.json()) as Refusal).reason).toBe("locked")
    }

  // A request that claims another time and another lock is given the open days and no more.
  const forged = await page.request.post(origin + PATHS.runs, {
    data: {
      datasetId: SAMPLE_DATASET,
      locked: false,
      rule: opening,
      reaction: BOT_REACTION,
      from: 0,
      to: Date.UTC(2040, 0, 1),
      now: Date.UTC(2040, 0, 1),
      lockedFrom: Date.UTC(2040, 0, 1),
    },
  })
  expect(forged.status()).toBe(200)
  const ticket = (await forged.json()) as RunTicket
  expect(ticket.days).toHaveLength(OPEN_DAYS)
  expect(ticket.days.every((day) => !day.locked)).toBe(true)
  expect(ticket.dataset.lockedFrom).toBe(LOCKED_FROM)

  // And the one way in needs a committed rule, which needs the database.
  const look = await page.request.post(origin + PATHS.runs, {
    data: {
      datasetId: SAMPLE_DATASET,
      locked: true,
      ruleId: "rule-made-up",
      reaction: BOT_REACTION,
    },
  })
  expect(look.status()).toBe(503)
  expect(((await look.json()) as Refusal).reason).toBe("no_database")
})

test("takes a committed rule to the locked weeks once, and no second time", async ({
  page,
  context,
  sampleWithDatabase,
}, testInfo) => {
  test.skip(
    DATABASE === "",
    "A committed rule is kept in a database. Set E2E_DATABASE_URL to one that may be thrown away."
  )
  const { origin } = sampleWithDatabase
  if (opening.entry.kind !== "edge") throw new Error("it buys without an edge")
  // A rule of its own for every run of this test and for each project: the database remembers the
  // looks of earlier ones. The least edge counts to a hundredth of a cent. A pause would not do:
  // it is rounded up to whole turns, so most pauses are the same rule.
  const least =
    (101 + (Date.now() % 300) + (testInfo.project.name === "phone" ? 0 : 300)) /
    100
  const rule = { ...opening, entry: { ...opening.entry, minEdge: least } }
  const name = `Learned odds, at least ${least}¢`

  await open(page, origin)
  const form = settings(page)
  const lock = main(page).getByRole("region", { name: "Locked weeks" })
  const look = lock.getByRole("button", { name: "Open the locked weeks" })
  await form.getByRole("button", { name: "Change the rule" }).click()
  const leastField = form.getByLabel("By at least, after the fee", {
    exact: true,
  })
  await leastField.fill(String(least))

  // Not tested and not committed: there is no way in yet.
  await expect(lock).toContainText("Run it on the open days: not yet")
  await expect(look).toHaveCount(0)
  await run(page)
  await expect(lock).toContainText("Run it on the open days: done")
  await expect(look).toHaveCount(0)

  await lock.getByRole("button", { name: "Commit this rule" }).click()
  const commit = page.getByRole("dialog", { name: "Commit this rule" })
  await expect(commit).toContainText("A committed rule is final.")
  await commit.getByLabel("Name", { exact: true }).fill(name)
  expect(await accessibilityProblems(page)).toEqual([])
  await page.screenshot({ path: testInfo.outputPath("commit.png") })
  await commit.getByRole("button", { name: "Commit the rule" }).click()
  await expect(commit).toHaveCount(0)
  await expect(lock).toContainText(`Committed as "${name}"`)
  await expect(look).toBeVisible()

  // A changed rule is another rule: it has done neither step.
  await leastField.fill(String(least + 10))
  await expect(look).toHaveCount(0)
  await expect(lock).toContainText("Run it on the open days: not yet")
  await leastField.fill(String(least))
  await expect(look).toBeVisible()

  // A second tab gets as far as the same button.
  const second = await context.newPage()
  await open(second, origin)
  await settings(second)
    .getByLabel("Rule", { exact: true })
    .selectOption({ label: name })
  const secondLock = main(second).getByRole("region", { name: "Locked weeks" })
  const secondLook = secondLock.getByRole("button", {
    name: "Open the locked weeks",
  })
  await expect(secondLook).toBeVisible()

  await look.click()
  const confirm = page.getByRole("dialog", {
    name: "Use this rule's one look?",
  })
  await expect(confirm).toContainText(
    `The committed rule runs on the ${LOCKED_DAYS} locked days, Oct 12 to Oct 15, 2026.`
  )
  await page.screenshot({ path: testInfo.outputPath("confirm.png") })
  await confirm.getByRole("button", { name: "Open the locked weeks" }).click()
  await expect(result(page)).toContainText(
    "This was the one look at the locked weeks."
  )
  await expect(settings(page).getByText("Saving the result.")).toHaveCount(0)

  // The engine's numbers for the locked days alone, as the second run on this data.
  const expectedLook = runBacktest({
    rule,
    reaction: BOT_REACTION,
    dataset: { id: SAMPLE_DATASET, version: "any", lockedFrom: LOCKED_FROM },
    markets: sampleMarkets().flat(),
    locked: true,
    tried: 2,
    account: DEFAULT_ACCOUNT,
  })
  expect(expectedLook.all.trades).toBeGreaterThan(0)
  await expect(
    result(page).getByText(plainDollars(moneyOf(expectedLook).end), {
      exact: true,
    })
  ).toBeVisible()
  await expect(
    oneContract(page).getByText(signedEachDollars(expectedLook.all.net), {
      exact: true,
    })
  ).toBeVisible()
  await expect(
    oneContract(page).getByText(
      expectedLook.all.trades.toLocaleString("en-US"),
      {
        exact: true,
      }
    )
  ).toBeVisible()
  expect(await explained(result(page), "Needed each")).toContain(
    "1 run came before this one."
  )
  await expect(
    main(page).getByText(
      /^Sample contracts, the locked weeks, Oct 12 to Oct 15, 2026$/
    )
  ).toBeVisible()
  await expect(lock).toContainText("This rule has no second look.")
  await expect(look).toHaveCount(0)
  await page.screenshot({
    path: testInfo.outputPath("look.png"),
    fullPage: true,
  })

  // The second tab still shows the button. The server says no.
  await secondLook.click()
  await second
    .getByRole("dialog")
    .getByRole("button", { name: "Open the locked weeks" })
    .click()
  await expect(settings(second).getByRole("alert")).toContainText(
    "This rule has had its look at the locked weeks."
  )
  await expect(settings(second).getByRole("alert")).toBeInViewport()
  await expect(result(second)).toHaveCount(0)
  await second.screenshot({ path: testInfo.outputPath("second-tab.png") })

  // The same request sent again, and the days of the look asked for after it: both refused.
  const setup = (await (
    await page.request.get(origin + PATHS.setup)
  ).json()) as BacktestSetup
  const [dataset] = setup.datasets
  const [used] = dataset?.looks ?? []
  expect(dataset?.looks).toHaveLength(1)
  expect(used?.end?.kind).toBe("result")
  const committed = setup.rules.find((saved) => saved.name === name)
  const replayed = await page.request.post(origin + PATHS.runs, {
    data: {
      datasetId: SAMPLE_DATASET,
      locked: true,
      ruleId: committed?.id,
      reaction: BOT_REACTION,
    },
  })
  expect(replayed.status()).toBe(409)
  expect(((await replayed.json()) as Refusal).reason).toBe("already_looked")
  const lockedDay = dataset?.days.find((day) => day.locked)
  const late = await page.request.get(
    origin + PATHS.shard(SAMPLE_DATASET, lockedDay?.name ?? "", used?.id ?? "")
  )
  expect(late.status()).toBe(403)

  // After a reload the page knows it too.
  await page.reload()
  await settings(page)
    .getByLabel("Rule", { exact: true })
    .selectOption({ label: name })
  await expect(lock).toContainText("This rule has no second look.")
  await expect(look).toHaveCount(0)
})
