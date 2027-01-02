/**
 * The predictions that a bot on paper writes down, in these parts:
 *
 * 1. `PredictionLog`: when it saves, and what it counts
 * 2. what the trader hands over, and that no order waits for it or changes by it
 * 3. a whole process on paper: what is in the store in the end
 */
import type { SignalEntry } from "@ktrader/core"
import {
  predictionRow,
  type PredictionSeen,
  rebuildProblem,
} from "@ktrader/core/records/prediction-row"
import {
  type DocumentStore,
  memoryStore,
  readPredictions,
  readSignals,
  type RunTurn,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { LONGEST_WAIT_MS } from "./line-log"
import {
  BEFORE_CLOSE_MS,
  MOST_WAITING,
  PredictionLog,
  predictionLogOf,
  ROWS_AT_ONCE,
  SHORTEST_WAIT_MS,
} from "./prediction-log"
import { bench, market, OPEN, OWNER, ruleWith } from "./testing/bench"
import { processWith, sharedStore, START, TICKER } from "./testing/bot-process"

const MINUTE = 60_000
const spec = market()
const edgeRule = ruleWith({
  ...{ every: 60, maxEntries: 13 },
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  filters: { price: { min: 1, max: 99 } },
})
/** What a bot decided by at this moment. */
const seenAt = (ts: number): PredictionSeen => ({
  ...{ runId: "run", leg: null, rule: edgeRule, use: "turn", outcome: "fair" },
  ...{ decisionOf: [], turn: ts },
  view: {
    ...{ ts, spec, bid: 4_800, ask: 5_000, bidQty: 1, askQty: 1 },
    ...{ quoteAgeMs: 100, model: 0.7, blended: 0.6, lastWindowSd: null },
    ...{ newsWindow: false, orders: [] },
    position: { ticker: spec.ticker, qty: 0, cost: 0, realized: 0, fees: 0 },
    past: { mid: () => null, index: () => null, bigNet: () => 0 },
  },
})
const everything = (store: DocumentStore) =>
  readPredictions(store, OWNER, {
    ...{ fromTs: OPEN - 1, toTs: spec.closeTs + 3_600_000 },
    ...{ mayRead: () => true, deletedRuns: new Set() },
  })

function logging(now = OPEN) {
  const clock = { now }
  const store = memoryStore()
  const log = new PredictionLog({
    ...{ store, viewer: OWNER },
    now: () => clock.now,
  })
  const goOn = (ms: number): Promise<void> => log.flush((clock.now += ms))
  return { clock, store, log, goOn }
}

describe("PredictionLog", () => {
  it("puts rows together, and has them in the store before their market closes", async () => {
    const { clock, store, log, goOn } = logging(
      spec.closeTs - BEFORE_CLOSE_MS - 60_000
    )
    log.add(seenAt(clock.now))
    await goOn(0)
    await goOn(59_999)
    expect((await everything(store)).rows).toEqual([])
    await goOn(1)
    const [first] = (await everything(store)).rows
    expect(first?.row).toMatchObject({
      kind: "prediction",
      ticker: spec.ticker,
    })
    expect(first?.savedTs).toBe(spec.closeTs - BEFORE_CLOSE_MS)
    // One that is made after that waits for a moment only.
    log.add(seenAt(clock.now))
    await goOn(0)
    await goOn(SHORTEST_WAIT_MS)
    expect((await everything(store)).rows.at(-1)?.savedTs).toBe(
      spec.closeTs - BEFORE_CLOSE_MS + SHORTEST_WAIT_MS
    )
  })

  it("says of a file that came after the close that it did, when the store was away before", async () => {
    const { clock, store, log, goOn } = logging(spec.closeTs - MINUTE)
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = (...about) =>
      clock.now < spec.closeTs + 10 * MINUTE
        ? Promise.reject(new Error("No answer."))
        : swap(...about)
    log.add(seenAt(clock.now))
    while (clock.now < spec.closeTs + 12 * MINUTE) await goOn(5_000)
    const { rows } = await everything(store)
    expect(rows).toHaveLength(1)
    // The first try was before the close, and nothing came of it.
    expect(rows[0]?.row.madeAt).toBe(spec.closeTs - MINUTE)
    expect(rows[0]?.savedTs).toBeGreaterThanOrEqual(spec.closeTs + 10 * MINUTE)
  })

  it("makes no more than a few rows after one look", async () => {
    const { store, log, goOn } = logging()
    for (let n = 0; n < ROWS_AT_ONCE + 1; n++) log.add(seenAt(OPEN + n))
    await goOn(0)
    await goOn(LONGEST_WAIT_MS)
    // The last one came into the same file, one look later.
    expect((await everything(store)).rows).toHaveLength(ROWS_AT_ONCE + 1)
    const { rows } = await everything(store)
    expect(new Set(rows.map(({ savedTs }) => savedTs)).size).toBe(1)
  })

  it("counts what it cannot write down, and goes on", async () => {
    const { store, log } = logging()
    log.add({ ...seenAt(OPEN), view: null as never })
    log.add(seenAt(OPEN + 1))
    await log.close()
    const { rows, lost } = await everything(store)
    expect(rows).toHaveLength(1)
    expect(lost).toEqual({ lines: 0, faults: 1 })
  })

  it("counts what it drops when more comes than it can write", async () => {
    const { store, log } = logging()
    for (let n = 0; n < MOST_WAITING + 2; n++) log.add(seenAt(OPEN + n))
    await log.close()
    const { rows, lost } = await everything(store)
    expect(rows).toHaveLength(MOST_WAITING)
    expect(rows[0]?.row.madeAt).toBe(OPEN + 2)
    expect(lost).toEqual({ lines: 2, faults: 0 })
  })
})

/** A bot that trades for two minutes, and what was decided, in order. */
async function traded(
  rule: ReturnType<typeof ruleWith>,
  predictions: (seen: PredictionSeen, trail: readonly string[]) => void = () =>
    undefined
) {
  const desk = bench(OPEN + 30_000)
  const turns: RunTurn[] = []
  const seen: { one: PredictionSeen; placed: string[] }[] = []
  const trader = desk.trader("a", {
    turns: (one) => turns.push(one),
    predictions: (one) => {
      seen.push({ one, placed: desk.sends.map(({ clientId }) => clientId) })
      predictions(one, desk.trail)
    },
  })
  desk.list(spec)
  desk.setOdds(spec.ticker, 0.7)
  await desk.arm(rule)
  for (let step = 0; step < 240; step++) {
    const isDear = desk.now >= OPEN + 90_000
    desk.quote(spec.ticker, isDear ? 68 : 48, isDear ? 72 : 50)
    await desk.run(500)
  }
  return { desk, turns, seen, state: trader.state }
}

describe("what the trader hands over", () => {
  it("is one prediction for every turn that the ledger counts, and names the orders, which have left by then", async () => {
    const { desk, turns, seen } = await traded(edgeRule)
    expect(turns.map(({ outcome }) => outcome)).toEqual(["bought", "fair"])
    expect(seen.map(({ one }) => one.outcome)).toEqual(["bought", "fair"])
    expect(seen.map(({ one }) => one.use)).toEqual(["turn", "turn"])
    const [bought, none] = seen
    expect(bought?.one.decisionOf).toEqual(
      desk.sends.map(({ clientId }) => clientId)
    )
    expect(bought?.one.decisionOf).toHaveLength(1)
    // Not one of them was still to be sent.
    expect(bought?.placed).toEqual(bought?.one.decisionOf)
    expect(none?.one.decisionOf).toEqual([])
  })

  /** The second of its turn that a look is in. */
  const secondOf = (ts: number): number => ((ts - OPEN) % MINUTE) / 1_000
  /** Every prediction of a rule that buys at every change, while the price goes by the seconds since the market opened. */
  async function atEveryChange(
    priceAt: (second: number) => [bid: number, ask: number],
    /** What the rule does besides. */
    more: Partial<ReturnType<typeof ruleWith>> = {}
  ) {
    const desk = bench(OPEN + 30_000)
    const turns: RunTurn[] = []
    const seen: { one: PredictionSeen; toldTs: number }[] = []
    desk.trader("a", {
      turns: (one) => turns.push(one),
      predictions: (one) => seen.push({ one, toldTs: desk.now }),
    })
    desk.list(spec)
    desk.setOdds(spec.ticker, 0.7)
    await desk.arm({
      ...edgeRule,
      entry: { kind: "edge", minEdge: 3, odds: "model" },
      pace: { entries: "change", exits: "change", perMinute: 20 },
      ...more,
    })
    while (desk.now < OPEN + 3 * MINUTE) {
      // The price of the moment that the next look is at.
      desk.quote(spec.ticker, ...priceAt((desk.now + 500 - OPEN) / 1_000))
      await desk.run(500)
    }
    return { desk, turns, seen }
  }

  it("has what a turn was decided by, and not what there was when it was told", async () => {
    // Too dear in every turn, and cheap once the turn is over.
    const { turns, seen } = await atEveryChange((second) =>
      second % 60 > 55 ? [48, 50] : [68, 72]
    )
    const told = seen.filter(({ one }) => one.outcome === "fair")
    expect(told.length).toBeGreaterThanOrEqual(2)
    for (const { one, toldTs } of told) {
      expect(one).toMatchObject({ use: "turn", decisionOf: [] })
      expect(one.view).toMatchObject({ bid: 6_800, ask: 7_200 })
      expect(secondOf(one.view.ts)).toBeLessThanOrEqual(55)
      expect(secondOf(toldTs)).toBeGreaterThan(55)
    }
    // By its own beginning each is found in the ledger of the turns.
    expect(seen.map(({ one }) => one.turn)).toEqual(
      turns.map(({ turn }) => turn)
    )
  })

  it("keeps a sale apart from the turn that was over when the bot sold", async () => {
    const { desk, seen } = await atEveryChange(
      (second) =>
        second < 90 ? [58, 60] : second < 175.5 ? [68, 72] : [20, 22],
      {
        exit: { ...edgeRule.exit, stopLine: 50 },
        filters: { ...edgeRule.filters, price: { min: 55, max: 99 } },
      }
    )
    const sale = desk.sends.at(-1)?.clientId
    const last = seen.slice(-2).map(({ one }) => one)
    expect(last).toMatchObject([
      { use: "turn", outcome: "fair", decisionOf: [], view: { bid: 6_800 } },
      { use: "order", outcome: null, turn: null, decisionOf: [sale] },
    ])
    expect(last[1]?.view.bid).toBe(2_000)
    const names = last.map((one) => predictionRow(one).id)
    expect(new Set(names).size).toBe(2)
  })

  it("has the look that a turn was missed at, and not the one after it", async () => {
    const desk = bench(OPEN + 30_000)
    const seen: PredictionSeen[] = []
    desk.trader("a", {
      predictions: (one) => seen.push(one),
      seriesProblem: () => "Nobody knows the price of the coin.",
    })
    desk.list(spec)
    await desk.arm(edgeRule)
    while (desk.now < OPEN + 90_000) {
      const isOver = desk.now >= OPEN + 65_000
      desk.setOdds(spec.ticker, isOver ? 0.2 : 0.7)
      desk.quote(spec.ticker, isOver ? 18 : 48, isOver ? 20 : 50)
      await desk.run(500)
    }
    const missed = seen.filter(({ turn }) => turn === OPEN + MINUTE)
    expect(missed).toMatchObject([
      { outcome: "no_odds", view: { bid: 4_800, ask: 5_000, model: 0.7 } },
    ])
  })

  it("is every order of a rule without turns, and one look a minute besides", async () => {
    const { desk, seen } = await traded(
      ruleWith({
        entry: { kind: "edge", minEdge: 1, odds: "model" },
        filters: { price: { min: 1, max: 99 } },
      })
    )
    expect(desk.sends.length).toBeGreaterThan(0)
    expect(seen.flatMap(({ one }) => one.decisionOf)).toEqual(
      desk.sends.map(({ clientId }) => clientId)
    )
    const samples = seen.filter(({ one }) => one.use === "sample")
    const minutes = samples.map(({ one }) => Math.floor(one.view.ts / MINUTE))
    expect(minutes.length).toBeGreaterThanOrEqual(2)
    expect(new Set(minutes).size).toBe(minutes.length)
  })

  it("changes no order and no moment of one, also when whoever hears it fails", async () => {
    const silent = bench(OPEN + 30_000)
    const plain = silent.trader("a")
    silent.list(spec)
    silent.setOdds(spec.ticker, 0.7)
    await silent.arm(edgeRule)
    for (let step = 0; step < 240; step++) {
      const isDear = silent.now >= OPEN + 90_000
      silent.quote(spec.ticker, isDear ? 68 : 48, isDear ? 72 : 50)
      await silent.run(500)
    }
    const { desk, seen, state } = await traded(edgeRule, () => {
      throw new Error("Broken.")
    })
    expect(seen).toHaveLength(2)
    expect(desk.sends).toEqual(silent.sends)
    expect(desk.trail).toEqual(silent.trail)
    expect(state?.account).toEqual(plain.state?.account)
    expect((await desk.status())?.state).toBe("running")
  })
})

/** What a line of the signal log says and when, without the names that every process makes up for itself. */
const timesOf = ({ kind, ts }: SignalEntry["line"]) => ({ kind, ts })

describe("a whole process", () => {
  const goThrough = async (bot: ReturnType<typeof processWith>) => {
    await bot.arm()
    await bot.run(70_000)
    bot.signals.emit("SIGTERM")
    // Long enough for the process to stop waiting for its last lines.
    await bot.run(20_000)
    await bot.ended
  }

  it("leaves the predictions of a bot on paper in the store, and each can be made again", async () => {
    const bot = processWith({})
    await goThrough(bot)
    const { rows, lost } = await readPredictions(bot.store, OWNER, {
      ...{ fromTs: START, toTs: bot.now() + 1 },
      ...{ mayRead: () => true, deletedRuns: new Set() },
    })
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(lost).toEqual({ lines: 0, faults: 0 })
    for (const { row, savedTs } of rows) {
      expect(row).toMatchObject({ ticker: TICKER, role: "champion" })
      expect(rebuildProblem(row)).toBeNull()
      expect(savedTs).toBeLessThan(row.closeTs)
    }
  })

  it("trades the same at the same moments while the store takes no predictions", async () => {
    const wellBot = processWith({})
    await goThrough(wellBot)
    const store = sharedStore()
    const swap = store.compareAndSwap.bind(store)
    let asked = 0
    store.compareAndSwap = (name, ...about) => {
      if (!name.includes("/predictions/")) return swap(name, ...about)
      asked++
      // It never answers.
      return new Promise(() => undefined)
    }
    const stuckBot = processWith({}, {}, { store })
    await goThrough(stuckBot)
    expect(asked).toBeGreaterThan(0)
    const [well, stuck] = await Promise.all(
      [wellBot, stuckBot].map((bot) => readSignals(bot.store, OWNER))
    )
    expect(well?.length).toBeGreaterThan(0)
    expect(stuck?.map(({ line }) => timesOf(line))).toEqual(
      well?.map(({ line }) => timesOf(line))
    )
  })

  it("keeps none for a bot with real money", () => {
    const options = { store: memoryStore(), viewer: OWNER, now: () => 0 }
    expect(predictionLogOf({ side: "real" }, options)).toBeNull()
    expect(predictionLogOf({ side: "paper" }, options)).not.toBeNull()
  })
})
