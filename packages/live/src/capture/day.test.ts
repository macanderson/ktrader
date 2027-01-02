/**
 * The capture ledger of a made-up day in a made-up store, in these parts:
 *
 * 1. the sums of the day, with a bot that took some of its signals
 * 2. the seals: what is shown of a day that is sealed, and of a series of no coin
 * 3. a store that lacks something
 */
import { planFor, SIGNAL_GENESIS } from "@ktrader/core"
import type { MarketBars, SignalEntry } from "@ktrader/core"
import type { CapturedRun } from "@ktrader/core/capture/ledger"
import type { CapturedVersion } from "@ktrader/core/capture/signals"
import type { Ending } from "@ktrader/core/market"
import { runLedger } from "@ktrader/core/records/run-ledger"
import type { LedgerFill } from "@ktrader/core/records/run-ledger"
import { ruleWith } from "@ktrader/core/sim/testing"
import { CENT, CONTRACT, DOLLAR } from "@ktrader/core/units"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import { DATASETS } from "../jobs/history"
import { keepNewsDays, newsDayDocument } from "../news-days"
import { momentOf, windowsOf } from "../testing/candidate-days"
import { DAY, placeAt, saveDays } from "../testing/gap-days"
import { newestCaptureDay, readCaptureDay } from "./day"
import type { CaptureRequest } from "./day"

const RUN = "mrun1"
const PLACE = placeAt(0)
const MINUTE = 60_000
const BITCOIN = "KXBTC15M"
const HOURLY = "KXBTCD"
const [ETHER, SOLANA] = ["KXETH15M", "KXSOL15M"]
const HOUR = 60 * MINUTE
/** One bar for each minute of an hour, at 50 cents, with our own odds. */
const minutes = (): Partial<MarketBars> => {
  const column = (value: number) => new Uint16Array(60).fill(value)
  return {
    ...{ bid: column(4_950), ask: column(5_050), low: column(0) },
    ...{ high: column(5_000), odds: column(5_000) },
    bigNet: new Float32Array(60),
    index: new Float64Array(60).fill(90_000),
  }
}

/** Buys YES at 50 cents in the first minute and in the second. */
const TWICE: CapturedVersion = {
  hash: "twice",
  rule: ruleWith({ every: 60, cooldown: 60, maxEntries: 2 }),
}

const tickerOf = (series: string, closeTs: number): string =>
  `${series}-W${closeTs / MINUTE}-00`
/** The windows of a series on the made-up day, under names of that series. */
const windows = (series: string, count = 4): MarketBars[] =>
  windowsOf(0, count, { high: new Uint16Array(15).fill(5_000) }).map((one) => ({
    ...one,
    ticker: tickerOf(series, one.closeTs),
  }))
const datasetOf = (series: string): string =>
  DATASETS.find((one) => one.series === series)?.id ?? ""

/** What a bot left that bought YES at 50 cents, ten contracts, in the first minute of these windows, with $100 in the account. */
function botIn(
  bought: readonly MarketBars[],
  refused: readonly MarketBars[] = []
): CaptureRequest["runs"][number] & { results: Map<string, Ending> } {
  const results = new Map<string, Ending>()
  const fills: LedgerFill[] = []
  const all = [...bought, ...refused].sort((a, b) => a.closeTs - b.closeTs)
  const signals = all.map(({ ticker, openTs, closeTs, result }, at) => {
    const ts = openTs + MINUTE + 500
    const isBought = bought.some((one) => one.ticker === ticker)
    const clientId = `${RUN}-${ticker}-${at}`
    const [price, qty] = [50 * CENT, 10 * CONTRACT]
    if (isBought) {
      results.set(ticker, result)
      fills.push({
        ...{ runId: RUN, clientId, ticker, book: "bid", price, qty, fee: 0 },
        ...{ ts, isSale: false },
      })
    }
    const entry: SignalEntry = {
      ...{ seq: at + 1, prev: SIGNAL_GENESIS, hash: SIGNAL_GENESIS },
      line: {
        ...{ kind: "signal", ts, runId: RUN, ticker, closeTs, side: "yes" },
        reason: "Cheap.",
        quote: { ts, bid: 49 * CENT, bidQty: qty, ask: price, askQty: qty },
        ...{ book: null, model: null, blended: null, index: null },
        worth: 100 * DOLLAR,
        order: isBought
          ? { clientId, book: "bid", price, qty, expiresTs: ts + 2_000 }
          : null,
        refused: isBought ? null : "$0.10 in cash does not cover this order.",
      },
    }
    return entry
  })
  const plan = planFor(TWICE.rule)
  const trades = runLedger({
    ...{ runId: RUN, fills, signals, results },
    plans: new Map([[RUN, plan]]),
  })
  const run: CapturedRun = {
    ...{ fromTs: 0, toTs: Infinity, signals, fills, trades },
    turns: { sinceTs: 0, list: [] },
    legs: [{ id: null, version: TWICE, trades: () => true }],
  }
  return { ...run, legName: () => "twice", results }
}

let store: DocumentStore
beforeEach(async () => {
  store = memoryStore()
  for (const series of [ETHER, SOLANA])
    await saveDays(store, datasetOf(series), [windows(series)])
})
const read = (
  bot = botIn([]),
  over: Partial<CaptureRequest> = {}
): ReturnType<typeof readCaptureDay> =>
  readCaptureDay({
    ...{ store, place: PLACE, versions: [TWICE], runs: [bot] },
    ...{ caller: "agent", now: momentOf(40) },
    results: bot.results,
    ...over,
  })

describe("the capture ledger of a day", () => {
  it("has every signal once: taken, or missed with one cause", async () => {
    const [first, second, ...others] = windows(ETHER)
    if (!first || !second) throw new Error("There are four windows.")
    const { ledger, coverage, growth, day } = await read(
      botIn([first], [second])
    )
    expect(day).toBe(new Date(momentOf(0)).toISOString().slice(0, 10))
    // Two series with four windows, and two signals in each.
    expect(others).toHaveLength(2)
    expect(ledger.signals).toBe(16)
    expect(ledger.taken).toBe(1)
    expect(
      ledger.missed.flatMap(({ cause, signals }) =>
        signals > 0 ? [[cause, signals]] : []
      )
    ).toEqual([
      ["not_watched", 14],
      ["no_cash", 1],
    ])
    expect(
      ledger.missed.reduce((sum, one) => sum + one.signals, ledger.taken)
    ).toBe(ledger.signals)
    expect(
      ledger.missed.reduce((sum, one) => sum + one.cost, ledger.profit)
    ).toBe(ledger.possible)
    // Our odds are there in every window, and this strategy does not read them.
    expect(coverage).toEqual({ traded: 8, priced: 0, untested: 0, share: 0 })
    const won = first.result === "yes" ? 1.05 : 0.95
    expect(growth.log).toBeCloseTo(Math.log(won), 12)
  })

  it("is the same the second time, and writes nothing", async () => {
    const bot = botIn(windows(ETHER).slice(0, 2))
    const first = await read(bot)
    const documents = async () => (await store.list("")).documents
    const before = await documents()
    expect(await read(bot)).toEqual(first)
    expect(await documents()).toEqual(before)
  })

  it("covers a market only by odds that results had tested", async () => {
    const byOdds = (numbers?: "nightly"): CapturedVersion => ({
      hash: `by odds ${numbers ?? ""}`,
      rule: ruleWith({
        every: 60,
        cooldown: 60,
        // Reads our odds alone, so it can be replayed without any trust.
        entry: {
          ...{ kind: "edge", minEdge: 1, odds: "model" },
          ...(numbers && { numbers }),
        },
      }),
    })
    const covered = async (versions: CapturedVersion[]) => {
      const { coverage, series } = await read(undefined, { versions })
      return { coverage, ether: series.find((one) => one.series === ETHER) }
    }
    const trusted = (share: number) => ({
      ...{ through: (PLACE + 1) * DAY, learned: null },
      nights: [
        {
          ts: (PLACE - 1) * DAY,
          trust: Array.from({ length: 5 }, () => ({ share, error: 0.1 })),
        },
      ],
    })
    const learn = (folder: string, share: number) =>
      store.write(
        `trust/${folder}${ETHER}.json`,
        JSON.stringify(trusted(share))
      )
    const none = { traded: 8, priced: 0, untested: 8, share: 0 }
    expect((await covered([byOdds()])).coverage).toEqual(none)
    // Nothing was learned in the first two weeks.
    await learn("", 0)
    expect((await covered([byOdds()])).coverage).toEqual(none)
    await learn("", 0.2)
    const found = await covered([byOdds()])
    expect(found.coverage).toEqual({
      ...none,
      priced: 4,
      untested: 4,
      share: 0.5,
    })
    expect(found.ether).toMatchObject({ traded: 4, priced: 4, untested: 0 })
    // The other odds are others, and no window here has any.
    await learn("nightly/", 0.2)
    expect((await covered([byOdds("nightly")])).coverage).toEqual({
      ...{ traded: 8, priced: 0, untested: 0, share: 0 },
    })
    // A strategy that reads no odds prices nothing.
    expect((await covered([TWICE])).coverage.priced).toBe(0)
  })

  it("takes the price of the recorder where there is one", async () => {
    const asked: number[] = []
    const { ledger, atRecordedPrice } = await read(undefined, {
      offerAt: (ticker, _side, ts) => {
        asked.push(ts)
        return Promise.resolve(ticker.startsWith(ETHER) ? null : undefined)
      },
    })
    expect(asked).toHaveLength(16)
    // A quarter of a second after the turn: that is when an order arrives.
    expect(asked[0]).toBe(momentOf(0) + MINUTE + 250)
    expect(atRecordedPrice).toBe(8)
    // Nobody sold Ether there.
    for (const { series, profit } of ledger.list)
      expect(profit === 0).toBe(series === ETHER)
  })

  it("leaves out markets that closed on another day", async () => {
    const other = windows(ETHER).map((one) => ({
      ...one,
      ticker: `${one.ticker}-later`,
      openTs: one.openTs + DAY,
      closeTs: one.closeTs + DAY,
    }))
    const { growth, ledger } = await read(botIn(other))
    expect(growth).toMatchObject({ results: 0, pnl: 0 })
    expect(ledger.taken).toBe(0)
  })
})

describe("the seals", () => {
  it("shows a sealed window that the bot did not trade nowhere", async () => {
    await saveDays(store, datasetOf(BITCOIN), [windows(BITCOIN)])
    const reads: string[] = []
    const load = store.read.bind(store)
    store.read = (name) => {
      reads.push(name)
      return load(name)
    }
    const [bought, turnedDown, never] = windows(BITCOIN)
    if (!bought || !turnedDown || !never) throw new Error("There are four.")
    const bot = botIn([bought], [turnedDown])
    const list = [
      {
        ...{ leg: null, ticker: never.ticker, turn: never.openTs + MINUTE },
        outcome: "fair" as const,
      },
    ]
    const turns = { sinceTs: 0, list }
    const looks = {
      list: list.map((one) => ({ ...one, ts: one.turn })),
      isWhole: true,
    }
    const found = await read({ ...bot, turns, looks })
    const text = JSON.stringify(found)
    // Not one name of a window, not even of the one that was bought.
    expect(text).not.toContain(`${BITCOIN}-`)
    expect(found.ownTrades).toEqual([
      {
        ...{ series: BITCOIN, why: "sealed", trades: 1, unsettled: 0 },
        pnl: (bought.result === "yes" ? 5 : -5) * DOLLAR,
      },
    ])
    expect(found.growth.results).toBe(1)
    expect(found.series.map(({ series }) => series)).not.toContain(BITCOIN)
    // Nobody even looked at its saved day.
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter((name) => name.includes(datasetOf(BITCOIN)))).toEqual(
      []
    )
    // Without the trade, the day is as if Bitcoin had no windows.
    const without = await read({ ...botIn([], [turnedDown]), turns })
    expect(without).toEqual(await read())
  })

  it("shows of a series of no coin its name and nothing else", async () => {
    const shut = "KXMADEUP15M"
    const found = await read(botIn(windows(shut)))
    expect(found).toEqual({ ...(await read()), shut: [shut] })
  })

  it("asks the app's seal: a person gets the day, and an agent every day before the sealed weeks", async () => {
    await saveDays(store, datasetOf(BITCOIN), [windows(BITCOIN)])
    const agent = await read()
    expect(agent.sealed).toEqual([BITCOIN])
    const person = await read(undefined, { caller: "person" })
    expect(person.sealed).toEqual([])
    expect(person.ledger.signals).toBe(agent.ledger.signals + 8)
    const before = Date.UTC(2026, 11, 5) / DAY
    expect((await read(undefined, { place: before })).sealed).toEqual([])
    expect((await read(undefined, { place: before + 1 })).sealed).toEqual([
      BITCOIN,
    ])
  })

  it("replays Bitcoin's hourly levels while its windows are sealed", async () => {
    const level: CapturedVersion = {
      hash: "level",
      rule: ruleWith({ market: "above", every: 60, cooldown: 60 }),
    }
    const ladder: CapturedVersion = {
      hash: "ladder",
      rule: { ...level.rule, market: "ladder" },
    }
    // Two levels of one hour, which trade side by side.
    const levels = ["T90000", "T91000"].map((strike): MarketBars => ({
      ...windowsOf(0, 1, {
        kind: "above",
        openTs: momentOf(0),
        closeTs: momentOf(0, HOUR),
        ...minutes(),
      })[0]!,
      ticker: `${HOURLY}-26DEC2001-${strike}`,
    }))
    await saveDays(store, datasetOf(HOURLY), [levels])
    const found = await read(undefined, { versions: [level, ladder] })
    expect(found.notReplayed).toEqual([])
    const hourly = found.series.find(({ series }) => series === HOURLY)
    expect(hourly).toMatchObject({
      ...{ why: null, traded: 2, priced: 0 },
      leftOut: [{ version: "ladder", why: "no_strikes" }],
    })
    expect(new Set(found.ledger.list.map(({ ticker }) => ticker))).toEqual(
      new Set(levels.map(({ ticker }) => ticker))
    )
    // A day with a level that lacks bars is damaged, and nothing of it counts.
    const short = levels.map((one) => ({ ...one, closeTs: one.closeTs + HOUR }))
    await saveDays(store, datasetOf(HOURLY), [short])
    const damaged = await read(undefined, { versions: [level] })
    expect(damaged.series.find(({ series }) => series === HOURLY)?.why).toBe(
      "lost_days"
    )
    expect(damaged.ledger.signals).toBe(0)
  })
})

describe("a store that lacks something", () => {
  it("names a series whose day is not there, and keeps the bot's trades on it apart", async () => {
    const missing = "KXXRP15M"
    const { series, ledger, ownTrades } = await read(
      botIn(windows(missing).slice(0, 1))
    )
    expect(
      series.filter(({ why }) => why === null).map((one) => one.series)
    ).toEqual([ETHER, SOLANA])
    expect(series).toContainEqual(
      expect.objectContaining({ series: missing, why: "no_days" })
    )
    expect(ledger.taken).toBe(0)
    expect(ownTrades).toMatchObject([
      { series: missing, why: "not_read", trades: 1 },
    ])
  })

  it("names a strategy whose odds or news are not there, and one that the bars cannot answer", async () => {
    const quiet: CapturedVersion = {
      hash: "stays out",
      rule: ruleWith({ filters: { skipNews: true } }),
    }
    const between: CapturedVersion = {
      hash: "between two bars",
      rule: ruleWith({ filters: { secondsLeft: { min: 10, max: 20 } } }),
    }
    const found = await read(undefined, { versions: [TWICE, quiet, between] })
    const ether = found.series.find(({ series }) => series === ETHER)
    expect(ether?.leftOut).toEqual([
      { version: "stays out", why: "no_calendar" },
    ])
    expect(found.notReplayed).toMatchObject([
      {
        ...{ version: "between two bars", own: { signals: 0, taken: 0 } },
        why: expect.stringContaining("one price every 60 seconds") as string,
      },
    ])
    expect(found.ledger.signals).toBe(16)
    expect(found.ledger.parts.every((one) => one.isReplayed)).toBe(true)
  })

  it("has of a strategy that the bars cannot answer what the bot wrote down", async () => {
    const between: CapturedVersion = {
      hash: "between two bars",
      rule: ruleWith({ filters: { secondsLeft: { min: 10, max: 20 } } }),
    }
    const [first, second] = windows(ETHER)
    if (!first || !second) throw new Error("There are four windows.")
    const bot = botIn([first], [second])
    const legs = [{ id: null, version: between, trades: () => true }]
    const found = await read({ ...bot, legs }, { versions: [TWICE, between] })
    expect(found.notReplayed).toMatchObject([
      { version: "between two bars", own: { signals: 2, taken: 1 } },
    ])
    expect(
      found.ledger.parts.filter(({ isReplayed }) => !isReplayed)
    ).toMatchObject([
      { version: "between two bars", series: ETHER, signals: 2, taken: 1 },
    ])
    // They are in the totals as well.
    expect(found.ledger.taken).toBe(1)
    // Of one that trades only what is sealed there is no reason in the prices.
    await saveDays(store, datasetOf(BITCOIN), [windows(BITCOIN)])
    const hourly: CapturedVersion = {
      hash: "ranges",
      rule: ruleWith({ market: "range" }),
    }
    const shut = await read(undefined, { versions: [hourly] })
    expect(shut.notReplayed).toMatchObject([{ version: "ranges", why: null }])
  })

  it("replays a strategy that skips news as soon as the calendar of the day is there", async () => {
    const quiet: CapturedVersion = {
      hash: "stays out",
      rule: ruleWith({ filters: { skipNews: true } }),
    }
    const leftOut = async () => {
      const { series } = await read(undefined, { versions: [quiet] })
      return series.find((one) => one.series === ETHER)?.leftOut
    }
    const unknown = [{ version: "stays out", why: "no_calendar" }]
    expect(await leftOut()).toEqual(unknown)
    // A reading from after the day began does not say what held before it.
    await keepNewsDays(store, PLACE * DAY + 1, [])
    expect(await leftOut()).toEqual(unknown)
    const readings = [{ ts: PLACE * DAY - HOUR, events: [] }]
    await newsDayDocument(PLACE).save(store, { readings })
    expect(await leftOut()).toEqual([])
    const { ledger } = await read(undefined, { versions: [quiet] })
    expect(ledger.signals).toBeGreaterThan(0)
  })

  it("asks for the newest day that half of the series have", () => {
    const ids = DATASETS.map(({ id }) => id)
    const through = (days: readonly number[]) => ({
      through: Object.fromEntries(
        days.map((day, at) => [ids[at] ?? "", day * DAY])
      ),
    })
    expect(newestCaptureDay({ through: {} })).toBeNull()
    expect(newestCaptureDay(through([9, 9, 9, 9]))).toBeNull()
    expect(newestCaptureDay(through([9, 9, 9, 9, 8]))).toBe(7)
    expect(newestCaptureDay(through(Array<number>(7).fill(9)))).toBe(8)
  })
})
