import type {
  BacktestResult,
  KnownEvent,
  MarketBars,
  Rule,
} from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { ruleHash } from "@ktrader/core/rules/schema"
import { type AccountSettings, DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { runBacktest } from "@ktrader/core/sim/backtest"
import type { BacktestInput } from "@ktrader/core/sim/backtest"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import { runChecks } from "@ktrader/core/sim/robust"
import { ruleWith } from "@ktrader/core/sim/testing"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import { errorsForTries, triesBar } from "@ktrader/core/tries"
import { packBars } from "@ktrader/db/bars"
import { describe, expect, it } from "vitest"

import type { DayView, RunTicket } from "./api"
import { postChecks } from "./checks-run"
import { HeldDays } from "./held-days"
import type { FromWorker } from "./messages"
import { runTicket } from "./run"
import { sampleDays } from "./testing"

const DAY = 86_400_000
const FIRST_DAY = Date.UTC(2026, 9, 5)
const LOCKED_FROM = FIRST_DAY + 7 * DAY

const SAMPLE = sampleDays({ firstDay: FIRST_DAY, days: 10, perDay: 6 })
const PACKED = SAMPLE.map((markets) => packBars(markets))

const dayView = (at: number): DayView => {
  const markets = SAMPLE[at] ?? []
  const to = FIRST_DAY + (at + 1) * DAY
  return {
    name: `day-${at}.bin`,
    day: new Date(to - 1).toISOString().slice(0, 10),
    from: markets[0]?.openTs ?? 0,
    to,
    markets: markets.length,
    bytes: PACKED[at]?.length ?? 0,
    locked: to > LOCKED_FROM,
  }
}

function ticketFor(
  days: number[],
  changes: Partial<RunTicket["run"]> = {},
  tried = 1
): RunTicket {
  const rule = changes.rule ?? ruleWith()
  return {
    run: {
      id: "run-1",
      ts: FIRST_DAY + 20 * DAY,
      datasetVersion: "v1",
      ruleHash: ruleHash(rule),
      rule,
      reaction: BOT_REACTION,
      locked: false,
      from: FIRST_DAY,
      to: LOCKED_FROM,
      end: null,
      ...changes,
    },
    tried,
    dataset: {
      id: "sample-15m",
      title: "Sample contracts",
      version: "v1",
      lockedFrom: LOCKED_FROM,
      from: FIRST_DAY,
      to: FIRST_DAY + 10 * DAY,
    },
    days: days.map(dayView),
  }
}

/** Runs a ticket for the open days on these markets, one list for each day. */
async function runOn(
  days: readonly MarketBars[][],
  rule: Rule
): Promise<FromWorker[]> {
  const posted: FromWorker[] = []
  await runTicket(ticketFor(OPEN, { rule }), DEFAULT_ACCOUNT, {
    loadDay: ({ name }) =>
      Promise.resolve(packBars(days[Number(name.replace(/\D/g, ""))] ?? [])),
    post: (message) => posted.push(structuredClone(message)),
  })
  return posted
}

const OPEN = [0, 1, 2, 3, 4, 5, 6]
const ALL = [...OPEN, 7, 8, 9]

/** Hands out the packed days, and remembers how many were asked for at once. */
function loader(fail: (day: DayView) => string | null = () => null) {
  const asked: string[] = []
  let underWay = 0
  let most = 0
  return {
    asked,
    most: () => most,
    async loadDay(day: DayView): Promise<Uint8Array> {
      asked.push(day.name)
      underWay += 1
      most = Math.max(most, underWay)
      await new Promise((resolve) => setTimeout(resolve, 1))
      underWay -= 1
      const problem = fail(day)
      if (problem !== null) throw new Error(problem)
      const packed = PACKED[Number(day.name.replace(/\D/g, ""))]
      if (!packed) throw new Error("no such day")
      // A copy at an odd place in memory, as a download can be.
      return new Uint8Array(packed)
    },
  }
}

async function run(
  ticket: RunTicket,
  load = loader(),
  account = DEFAULT_ACCOUNT,
  checks?: boolean
): Promise<{ posted: FromWorker[]; load: ReturnType<typeof loader> }> {
  const posted: FromWorker[] = []
  await runTicket(ticket, account, {
    loadDay: (day) => load.loadDay(day),
    post: (message) => posted.push(structuredClone(message)),
    checks,
  })
  return { posted, load }
}

const resultOf = (posted: FromWorker[]): BacktestResult => {
  const last = posted.at(-1)
  if (last?.type !== "done") throw new Error(`ended with ${last?.type}`)
  return last.result
}

describe("runTicket", () => {
  it("loads every day, a few at a time, and says how far it is", async () => {
    const ticket = ticketFor(OPEN)
    const { posted, load } = await run(ticket)
    const total = ticket.days.reduce((sum, day) => sum + day.bytes, 0)
    const loading = posted.filter((message) => message.type === "loading")

    expect(load.asked.sort()).toEqual(ticket.days.map(({ name }) => name))
    expect(load.most()).toBe(3)
    expect(loading[0]).toEqual({
      type: "loading",
      runId: "run-1",
      loaded: 0,
      total,
      days: 0,
      ofDays: 7,
    })
    expect(loading.map(({ days }) => days)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(loading.at(-1)).toMatchObject({ loaded: total, days: 7 })
    for (const [i, { loaded }] of loading.entries())
      expect(loaded).toBeGreaterThanOrEqual(loading[i - 1]?.loaded ?? 0)
    expect(posted.map(({ type }) => type).slice(-2)).toEqual([
      "running",
      "done",
    ])
    expect(posted.every(({ runId }) => runId === "run-1")).toBe(true)
  })

  it("gives the numbers the engine gives for the same markets", async () => {
    const ticket = ticketFor(OPEN, {}, 4)
    // A size that needs no odds of ours: this data has none.
    const account = {
      ...DEFAULT_ACCOUNT,
      money: {
        ...DEFAULT_ACCOUNT.money,
        sizing: { kind: "contracts" as const, contracts: 5 },
      },
    }
    const { posted } = await run(ticket, loader(), account)
    const markets: MarketBars[] = SAMPLE.slice(0, 7).flat()
    const expected = runBacktest({
      rule: ticket.run.rule,
      reaction: BOT_REACTION,
      dataset: ticket.dataset,
      markets,
      locked: false,
      tried: 4,
      account,
    })
    const result = resultOf(posted)
    expect(result.all.trades).toBe(42)
    expect(result).toEqual(expected)
    expect(result.tried).toBe(4)
    expect(result.account?.trades).toBeGreaterThan(0)
    const last = posted.at(-1)
    expect(last?.type === "done" && last.bar).toEqual(triesBar(expected.all, 4))
    // Of the two bars after four runs, the higher one: on seven days that is the verdict's own.
    expect(expected.neededT).toBeGreaterThan(errorsForTries(4))
    expect(last?.type === "done" && last.bar.errors).toBe(expected.neededT)
  })

  it("tests the rule all the same when the size needs odds that the data lacks", async () => {
    const { posted } = await run(ticketFor(OPEN))
    const last = posted.at(-1)
    expect(last).toMatchObject({
      type: "done",
      noMoney:
        "Sizing by the edge needs ktrader's own odds, and this data comes without them. Choose another size for the trades.",
    })
    expect(resultOf(posted).account).toBeUndefined()
    expect(resultOf(posted).all.trades).toBeGreaterThan(0)
  })

  it("trades the sum of money that the page asks for", async () => {
    const { posted } = await run(ticketFor(OPEN), loader(), {
      ...DEFAULT_ACCOUNT,
      start: 250_000_000,
      money: {
        ...DEFAULT_ACCOUNT.money,
        sizing: { kind: "contracts", contracts: 5 },
      },
    })
    expect(posted.at(-1)).not.toHaveProperty("noMoney")
    const { account } = resultOf(posted)
    expect(account?.settings.start).toBe(250_000_000)
    expect(account?.trades).toBeGreaterThan(0)
  })

  it("buys no more than the ticket says the order books offered", async () => {
    const account: AccountSettings = {
      ...DEFAULT_ACCOUNT,
      money: {
        ...DEFAULT_ACCOUNT.money,
        sizing: { kind: "contracts", contracts: 5 },
      },
    }
    const series = SAMPLE[0]?.[0]?.ticker.split("-")[0] ?? ""
    const offers = { [series]: [300] }
    const ticket = { ...ticketFor(OPEN), offers }
    const { posted } = await run(ticket, loader(), account)
    const result = resultOf(posted)
    expect(result.account?.orders).toBeGreaterThan(0)
    expect(result.account?.cutToBook).toBe(result.account?.orders)
    // The looks stay out of what is kept of a run.
    expect(result.account?.settings).not.toHaveProperty("offers")
  })

  it("hands the news of each day to the engine", async () => {
    const rule = ruleWith({ filters: { skipNews: true } })
    const quiet = ticketFor(OPEN, { rule })
    expect(resultOf((await run(quiet)).posted).ignored).toEqual(["skipNews"])

    const days = quiet.days.map((day): DayView => ({ ...day, events: [] }))
    const known = resultOf((await run({ ...quiet, days })).posted)
    expect(known.ignored).toEqual([])
    expect(known.all.trades).toBe(42)

    const [first, ...others] = days
    if (!first) throw new Error("There is no day.")
    const { from, to } = first
    const event: KnownEvent = {
      id: "test",
      quietFrom: from,
      quietTo: to,
      knownFrom: from,
    }
    const busy = [{ ...first, events: [event] }, ...others]
    const result = resultOf((await run({ ...quiet, days: busy })).posted)
    expect(result.all.trades).toBe(36)
  })

  it("puts the days in order, whichever arrives first", async () => {
    const backwards = await run(ticketFor([...OPEN].reverse()))
    const forwards = await run(ticketFor(OPEN))
    expect(resultOf(backwards.posted).all).toEqual(
      resultOf(forwards.posted).all
    )
  })

  it("trades only the locked days in a look at the locked weeks", async () => {
    const look = ticketFor(ALL, { locked: true })
    const result = resultOf((await run(look)).posted)
    expect(result.locked).toBe(true)
    expect(result.all.trades).toBe(18)
    expect(
      result.trades.every(({ entryTs }) => entryTs >= LOCKED_FROM - DAY)
    ).toBe(true)
    // An open run that was handed everything still stays out of the locked days.
    const open = resultOf((await run(ticketFor(ALL))).posted)
    expect(open.all.trades).toBe(42)
  })

  it("says in words why a rule cannot run on this data", async () => {
    const needsOdds = ruleWith({
      entry: { kind: "edge", minEdge: 2, odds: "model" },
    })
    const { posted } = await run(ticketFor(OPEN, { rule: needsOdds }))
    expect(posted.at(-1)).toEqual({
      type: "failed",
      runId: "run-1",
      problem:
        "This rule needs ktrader's own odds, and this data comes without them.",
    })
    const tooQuick = ruleWith({ exit: { after: 20 } })
    expect(
      (await run(ticketFor(OPEN, { rule: tooQuick }))).posted.at(-1)
    ).toMatchObject({
      type: "failed",
      problem: expect.stringMatching(
        /^This data has one price every 60 seconds/
      ) as string,
    })
  })

  describe("a rule that goes by the nightly numbers", () => {
    const rule = ruleWith({
      entry: { kind: "edge", minEdge: 0, odds: "model", numbers: "nightly" },
    })
    /** The sample days, of which these have the odds of the nightly numbers. */
    const withNights = (ready: readonly number[]): MarketBars[][] =>
      SAMPLE.map((markets, day) =>
        !ready.includes(day)
          ? markets
          : markets.map((market) => ({
              ...market,
              nightly: {
                odds: new Uint16Array(market.bid.length).fill(9_000),
                expectedMove: null,
                lastWindowSd: null,
              },
            }))
      )
    const on = (days: MarketBars[][]) => runOn(days, rule)

    it("is tested on the days that have them, and the page says so", async () => {
      const posted = await on(withNights([4, 5, 6]))
      const result = resultOf(posted)
      expect(result.all.trades).toBeGreaterThan(0)
      // Four days without the numbers are no days without a trade.
      expect(result).toEqual(
        runBacktest({
          rule,
          reaction: BOT_REACTION,
          dataset: ticketFor(OPEN).dataset,
          markets: withNights([4, 5, 6]).slice(4, 7).flat(),
          locked: false,
          tried: 1,
          account: DEFAULT_ACCOUNT,
        })
      )
      expect(posted.at(-1)).toMatchObject({
        fewerDays:
          "This strategy goes by numbers that ktrader learns every night. 3 of these 7 days have them so far, so the test covers only those. ktrader learns the older days by itself, the newest first. A later test covers more.",
      })
    })

    it("says nothing when every day has them", async () => {
      const last = (await on(withNights(OPEN))).at(-1)
      expect(last?.type).toBe("done")
      expect(last).not.toHaveProperty("fewerDays")
    })

    it("cannot be tested before a day has them, and the page says what to do", async () => {
      expect((await on(SAMPLE)).at(-1)).toEqual({
        type: "failed",
        runId: "run-1",
        problem:
          "This strategy goes by numbers that ktrader learns every night, and none of these days has them yet. ktrader learns the older days by itself, the newest first. Pick newer days, or run the test again later.",
      })
    })

    it("is told first when the data has no market that it trades", async () => {
      const ladder = SAMPLE.map((markets) =>
        markets.map((market): MarketBars => ({ ...market, kind: "above" }))
      )
      expect((await on(ladder)).at(-1)).toMatchObject({
        type: "failed",
        problem: "There is no data for this kind of market.",
      })
    })
  })

  describe("a rule on whole hours", () => {
    const rule = LADDER_ABOVE_98
    const HOURLY = bitcoinDays({ seed: 11, days: 7, firstDay: FIRST_DAY })
    /** The levels of the open days, of which these have the start price of each hour's last 15 minutes. */
    const withStrikes = (ready: readonly number[]): MarketBars[][] =>
      HOURLY.map(({ hourly, windows }, day) =>
        ready.includes(day) ? withWindowStrikes(hourly, windows) : hourly
      )

    it("counts an hour once, with the account beside it", async () => {
      const posted = await runOn(withStrikes(OPEN), rule)
      const result = resultOf(posted)
      expect(result.all.trades).toBeGreaterThan(20)
      expect(result.all.markets).toBe(result.all.trades)
      expect(result.account?.trades).toBeGreaterThan(20)
      expect(result).toEqual(
        runBacktest({
          rule,
          reaction: BOT_REACTION,
          dataset: ticketFor(OPEN).dataset,
          markets: withStrikes(OPEN).flat(),
          locked: false,
          tried: 1,
          account: DEFAULT_ACCOUNT,
        })
      )
      expect(posted.at(-1)).not.toHaveProperty("fewerDays")
    })

    it("is tested on the days that have the start price, and the page says so", async () => {
      expect((await runOn(withStrikes([0, 1]), rule)).at(-1)).toMatchObject({
        type: "done",
        fewerDays:
          "This strategy buys around the price at which the last 15 minutes of an hour began. 2 of these 7 days have that price so far, so the test covers only those. ktrader adds it to the other days by itself. A later test covers more.",
      })
      expect((await runOn(withStrikes([]), rule)).at(-1)).toMatchObject({
        type: "failed",
        problem:
          "This data does not say yet which levels of an hour this rule looks at. The data job adds that by itself.",
      })
    })
  })

  it("gives up with the server's words when a day does not come", async () => {
    const refused = loader(({ name }) =>
      name === "day-1.bin" ? "This day is locked." : null
    )
    const { posted } = await run(ticketFor(OPEN), refused)
    expect(posted.at(-1)).toEqual({
      type: "failed",
      runId: "run-1",
      problem: "This day is locked.",
    })
    // Nothing was replayed, and nothing is said after the end.
    expect(posted.some(({ type }) => type === "running")).toBe(false)
    expect(posted.filter(({ type }) => type === "failed")).toHaveLength(1)
    // Three were under way and one more had been asked for. The rest never is.
    expect(refused.asked.length).toBeLessThanOrEqual(4)
    expect(refused.asked).not.toContain("day-6.bin")
  })

  it("gives up on a day that arrives damaged", async () => {
    const posted: FromWorker[] = []
    await runTicket(ticketFor(OPEN), DEFAULT_ACCOUNT, {
      loadDay: () => Promise.resolve(new Uint8Array(64)),
      post: (message) => posted.push(message),
    })
    expect(posted.at(-1)).toMatchObject({
      type: "failed",
      problem: "A day of the data arrived damaged. Start the run again.",
    })
  })
})

describe("the checks of a run", () => {
  /** What the worker replays for a ticket on the open days, with the default money. */
  const inputFor = (ticket: RunTicket): BacktestInput => ({
    rule: ticket.run.rule,
    reaction: ticket.run.reaction,
    dataset: {
      id: ticket.dataset.id,
      version: ticket.dataset.version,
      lockedFrom: ticket.dataset.lockedFrom,
    },
    markets: OPEN.flatMap((at) => SAMPLE[at] ?? []),
    calendar: [],
    locked: ticket.run.locked,
    tried: ticket.tried,
    account: DEFAULT_ACCOUNT,
  })

  async function heldFor({ run, dataset, days }: RunTicket): Promise<HeldDays> {
    const held = new HeldDays({ ...run, dataset })
    for (const day of days) await held.add(day.to, await loader().loadDay(day))
    return held
  }

  it("follow the result, worked out on the same days", async () => {
    const ticket = ticketFor(OPEN)
    const { posted } = await run(ticket, loader(), DEFAULT_ACCOUNT, true)
    expect(posted.map(({ type }) => type).slice(-3)).toEqual([
      "running",
      "done",
      "checks",
    ])
    const expected = structuredClone(runChecks(inputFor(ticket)))
    expect(expected.real.trades).toBe(42)
    expect(posted.at(-1)).toEqual({
      type: "checks",
      runId: "run-1",
      checks: expected,
    })
    // The checks count the trades that the result counts.
    expect(resultOf(posted.slice(0, -1)).all).toEqual(expected.real)
  })

  it("wait until whoever gets the result has written it down", async () => {
    const order: string[] = []
    await runTicket(ticketFor(OPEN), DEFAULT_ACCOUNT, {
      loadDay: (day) => loader().loadDay(day),
      async post({ type }) {
        if (type === "done")
          await new Promise((resolve) => setTimeout(resolve, 5))
        if (type === "done" || type === "checks") order.push(type)
      },
      checks: true,
    })
    expect(order).toEqual(["done", "checks"])
  })

  it("are left out unless they are asked for", async () => {
    const { posted } = await run(ticketFor(OPEN))
    expect(posted.at(-1)?.type).toBe("done")
    expect(posted.some(({ type }) => type === "checks")).toBe(false)
  })

  it("never follow a run that gave no result", async () => {
    const needsOdds = ruleWith({
      entry: { kind: "edge", minEdge: 2, odds: "model" },
    })
    const { posted } = await run(
      ticketFor(OPEN, { rule: needsOdds }),
      loader(),
      DEFAULT_ACCOUNT,
      true
    )
    expect(posted.at(-1)?.type).toBe("failed")
    expect(posted.some(({ type }) => type === "checks")).toBe(false)
  })

  it("are said to be missing when they cannot be worked out", async () => {
    const posted: FromWorker[] = []
    const needsOdds = ruleWith({
      entry: { kind: "edge", minEdge: 2, odds: "model" },
    })
    await postChecks(
      "run-1",
      { ...inputFor(ticketFor(OPEN)), rule: needsOdds },
      await heldFor(ticketFor(OPEN, { rule: needsOdds })),
      (message) => posted.push(message)
    )
    expect(posted).toEqual([{ type: "checks", runId: "run-1", checks: null }])
  })

  it("leave the page a turn to show the result first", async () => {
    const posted: FromWorker[] = []
    const ticket = ticketFor(OPEN)
    const held = await heldFor(ticket)
    const ended = postChecks("run-1", inputFor(ticket), held, (message) =>
      posted.push(message)
    )
    // Everything that was already waiting goes first.
    await Promise.resolve()
    expect(posted).toEqual([])
    await ended
    expect(posted.map(({ type }) => type)).toEqual(["checks"])
  })
})
