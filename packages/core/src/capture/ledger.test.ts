/**
 * The capture ledger on made-up markets, in these parts:
 *
 * 1. `possibleSignals`: what the engine's replay counts as a signal, and what each made
 * 2. `captureLedger`: every signal is taken or missed with one cause, and the sums add up
 * 3. the cause of a line in the log, and of a turn
 */
import { describe, expect, it } from "vitest"

import { SIGNAL_GENESIS } from "../bot"
import type { SignalEntry, SignalLine } from "../bot"
import { SHORT_OF_CASH } from "../engine"
import type { Ending } from "../market"
import type { LedgerFill, LedgerTrade } from "../records/run-ledger"
import { TURN_OUTCOMES } from "../records/turn-counts"
import type { KeptTurn, TurnOutcome } from "../records/turn-counts"
import { barsFrom, OPEN, ruleWith } from "../sim/testing"
import type { Row } from "../sim/testing"
import { CENT, CONTRACT } from "../units"
import { causeOfLine, causeOfTurn, MISS_CAUSES } from "./causes"
import { captureLedger } from "./ledger"
import type { CaptureInput, CapturedRun } from "./ledger"
import { atRecordedPrice, possibleSignals, profitOf } from "./signals"
import type { CapturedDay, CapturedVersion, PossibleSignal } from "./signals"

const MINUTE = 60_000
const RUN = "mrun1"
const SERIES = "KXMADEUP"
const TICKER = `${SERIES}-W1-00`

/** Buys YES in every minute. */
const EACH_MINUTE: CapturedVersion = {
  hash: "each-minute",
  rule: ruleWith({ every: 60, cooldown: 60, maxEntries: 13 }),
}
const FIRST_ONLY: CapturedVersion = {
  hash: "first-only",
  rule: ruleWith({ every: 60, cooldown: 60, maxEntries: 1 }),
}

const day = (
  rows: readonly Row[],
  result: Ending = "yes",
  series = SERIES
): CapturedDay => ({
  series,
  markets: [barsFrom(rows, { ticker: TICKER, result })],
  trustIn: () => [],
  isQuiet: () => false,
})

const FLAT: Row[] = Array.from({ length: 6 }, (): Row => [48, 50])
const minute = (n: number): number => OPEN + n * MINUTE
const closeTs = minute(6)

describe("possibleSignals", () => {
  it("counts each order of the engine that buys, at what one contract made", () => {
    const signals = possibleSignals(EACH_MINUTE, day(FLAT))
    expect(signals.map(({ ts, look }) => [ts, look])).toEqual(
      [1, 2, 3, 4, 5].map((n) => [minute(n), minute(n)])
    )
    // A dollar for 50 cents and a fee of 1.75 cents.
    const made = profitOf("yes", 50 * CENT, "yes")
    expect(made).toBe(482_500)
    expect(signals.map(({ profit }) => profit)).toEqual(Array(5).fill(made))
    expect(
      possibleSignals(EACH_MINUTE, day(FLAT, "no")).map(({ profit }) => profit)
    ).toEqual(Array(5).fill(-517_500))
  })

  it("keeps a signal whose price nobody sold at, without a profit", () => {
    const rule = ruleWith({
      ...{ every: 60, cooldown: 60, maxEntries: 13 },
      order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
    })
    // The bid goes out first. When its time is over the price of the bar is still there, so each turn is one signal.
    const signals = possibleSignals({ hash: "bids", rule }, day(FLAT))
    expect(signals).toHaveLength(5)
    expect(signals.every(({ profit }) => profit !== null)).toBe(true)
    // Waits at 48 cents, and nobody ever trades there.
    const waits = ruleWith({
      order: { kind: "wait", offset: 0, cancelAfter: 30, cancelOnMove: null },
    })
    const waiting = possibleSignals({ hash: "waits", rule: waits }, day(FLAT))
    expect(waiting.length).toBeGreaterThan(0)
    expect(waiting.every(({ profit }) => profit === null)).toBe(true)
  })

  it("gives a rule that sells what its trade made, and no signal for the sale", () => {
    const rule = ruleWith({ exit: { target: 10, targetStyle: "take" } })
    const rows: Row[] = [
      [48, 50],
      [48, 50],
      [70, 72],
      [70, 72],
      [70, 72],
    ]
    const [only, ...others] = possibleSignals(
      { hash: "sells", rule },
      day(rows, "no")
    )
    expect(others).toEqual([])
    expect(only?.profit).toBeGreaterThan(150_000)
  })

  it("takes the price that the recorder wrote down, and leaves a signal that it knows nothing of", () => {
    const [signal] = possibleSignals(EACH_MINUTE, day(FLAT))
    if (!signal) throw new Error("There is a signal.")
    expect(atRecordedPrice(signal, "yes", undefined)).toBe(signal)
    expect(atRecordedPrice(signal, "yes", 47 * CENT).profit).toBe(
      profitOf("yes", 47 * CENT, "yes")
    )
    expect(atRecordedPrice(signal, "yes", 51 * CENT).profit).toBeNull()
    expect(atRecordedPrice(signal, "yes", null).profit).toBeNull()
  })
})

/** A line for a purchase of YES in the turn of minute `n`, two seconds into it. */
const line = (
  n: number,
  over: Partial<Extract<SignalLine, { kind: "signal" }>> = {},
  ticker = TICKER
): SignalLine => {
  const ts = minute(n) + 2_000
  return {
    ...{ kind: "signal", ts, runId: RUN, ticker, closeTs, side: "yes" },
    reason: "Cheap.",
    quote: {
      ...{ ts, bid: 48 * CENT, bidQty: 1_000, ask: 50 * CENT, askQty: 1_000 },
    },
    ...{ book: null, model: null, blended: null, index: null },
    order: {
      ...{ clientId: `${RUN}-${ticker}-${n}`, book: "bid", price: 50 * CENT },
      ...{ qty: 3 * CONTRACT, expiresTs: ts + 2_000 },
    },
    refused: null,
    ...over,
  }
}
const chained = (lines: readonly SignalLine[]): SignalEntry[] =>
  lines.map((one, at) => ({
    ...{ seq: at + 1, prev: SIGNAL_GENESIS, hash: SIGNAL_GENESIS },
    line: one,
  }))

const fillOf = (n: number, cents = 50): LedgerFill => ({
  ...{ runId: RUN, clientId: `${RUN}-${TICKER}-${n}`, ticker: TICKER },
  ...{ book: "bid", price: cents * CENT, qty: 3 * CONTRACT, fee: 0 },
  ...{ ts: minute(n) + 2_100, isSale: false },
})
const turn = (n: number, outcome: TurnOutcome): KeptTurn => ({
  ...{ leg: null, ticker: TICKER, turn: minute(n), outcome },
})

const kept = (list: KeptTurn[], sinceTs = 0): CapturedRun["turns"] => ({
  ...{ sinceTs, list },
})

const run = (
  over: Partial<CapturedRun> = {},
  version = EACH_MINUTE
): CapturedRun => ({
  ...{ fromTs: 0, toTs: Infinity, trades: [], fills: [], signals: [] },
  legs: [{ id: null, version, trades: (series) => series === SERIES }],
  turns: kept([]),
  ...over,
})
const ledger = (
  runs: CapturedRun[],
  {
    versions = [EACH_MINUTE],
    result = "yes",
    ...over
  }: Partial<CaptureInput> & { result?: Ending } = {}
) =>
  captureLedger({
    versions,
    possible: versions.flatMap((one) =>
      possibleSignals(one, day(FLAT, result))
    ),
    runs,
    results: new Map([[TICKER, result]]),
    seriesOf: (ticker) => ticker.split("-")[0] ?? "",
    isReplayed: () => true,
    ...over,
  })
type Ledger = ReturnType<typeof ledger>

/** The rule of the ledger: taken and missed by cause are all signals, and their money is all money. */
function expectWhole({ parts, ...all }: Ledger): void {
  for (const sums of [all, ...parts]) {
    const { signals, taken, missed, profit, possible } = sums
    expect(missed.map(({ cause }) => cause)).toEqual([...MISS_CAUSES])
    expect(missed.reduce((sum, one) => sum + one.signals, taken)).toBe(signals)
    expect(missed.reduce((sum, one) => sum + one.cost, profit)).toBe(possible)
  }
  expect(parts.reduce((sum, one) => sum + one.signals, 0)).toBe(all.list.length)
}
const causesOf = ({ list }: Ledger) => list.map(({ cause }) => cause)

describe("captureLedger", () => {
  /** One turn of each kind in the five minutes, and a purchase that only the bot saw. */
  const mixed = (): CapturedRun =>
    run({
      signals: chained([
        line(1),
        line(2, { order: null, refused: "$0.10 in cash does not cover this." }),
        line(3),
      ]),
      fills: [fillOf(1, 49)],
      turns: kept([turn(4, "no_odds"), turn(3, "bought")]),
    })

  it("finds taken + missed by cause = all signals, for all strategies and for each", () => {
    const made = ledger([mixed()], { versions: [EACH_MINUTE, FIRST_ONLY] })
    expectWhole(made)
    expect(made.parts).toMatchObject([
      { version: "each-minute", series: SERIES, signals: 5, taken: 1 },
      { version: "first-only", series: SERIES, signals: 1, taken: 0 },
    ])
    // The first signal is the same for both, and it can be bought once.
    expect(made).toMatchObject({ signals: 5, taken: 1 })
    expect(made.list).toHaveLength(6)
    expect(
      made.list.filter(({ version }) => version === "each-minute")
    ).toMatchObject([
      { ts: minute(1), cause: null, profit: 510_000 },
      { ts: minute(2), cause: "no_cash" },
      { ts: minute(3), cause: "too_slow" },
      { ts: minute(4), cause: "no_model" },
      { ts: minute(5), cause: "not_watched" },
    ])
  })

  it("gives the same ledger the second time, whatever the order of the runs", () => {
    const again = (runs: CapturedRun[]) =>
      ledger(runs, { versions: [EACH_MINUTE, FIRST_ONLY] })
    const first = again([mixed(), run({ turns: null })])
    expect(again([mixed(), run({ turns: null })])).toEqual(first)
    expect(again([run({ turns: null }), mixed()])).toEqual(first)
  })

  it("says what each cause cost, which cost most, and what part was taken", () => {
    const won = ledger([mixed()])
    const each = profitOf("yes", 50 * CENT, "yes")
    expect(won.profit).toBe(510_000)
    expect(won.possible).toBe(510_000 + 4 * each)
    expect(won.capture).toBeCloseTo(510_000 / (510_000 + 4 * each), 12)
    // They cost the same, and the first one is named.
    expect(won.largest).toBe("not_watched")
    // It was good to miss these.
    const lost = ledger([mixed()], { result: "no" })
    expect(lost.possible).toBeLessThan(0)
    expect(lost).toMatchObject({ capture: null, largest: null })
    expectWhole(lost)
  })

  it("calls a strategy that nobody ran not watched, and one that ran at another time or place too", () => {
    const legs = [
      { id: null, version: EACH_MINUTE, trades: () => false } as const,
    ]
    for (const runs of [
      [],
      [run({ toTs: OPEN })],
      [run({}, FIRST_ONLY)],
      [run({ legs })],
    ])
      expect(causesOf(ledger(runs))).toEqual(Array(5).fill("not_watched"))
  })

  it("says so when an older bot kept no turns", () => {
    const made = ledger([run({ turns: null })])
    expect(causesOf(made)).toEqual(Array(5).fill("filtered_out"))
    expect(
      made.missed.find(({ cause }) => cause === "filtered_out")
    ).toMatchObject({ signals: 5, assumed: 5 })
    // And when it began to keep them in the middle of the day.
    const later = ledger([run({ turns: kept([], minute(3)) })])
    expect(causesOf(later)).toEqual([
      ...["filtered_out", "filtered_out"],
      ...["not_watched", "not_watched", "not_watched"],
    ])
    expect(later.list.map(({ isAssumed }) => isAssumed)).toEqual([
      ...[true, true, false, false, false],
    ])
  })

  /** Buys YES whenever it may, and looks all the time. */
  const ALWAYS: CapturedVersion = {
    hash: "always",
    rule: ruleWith({ maxEntries: 9, exit: { after: 60 } }),
  }
  const looked = (
    list: KeptTurn[],
    over: Partial<CapturedRun> = {},
    isWhole = true
  ) =>
    ledger([run({ looks: { list: looks(list), isWhole }, ...over }, ALWAYS)], {
      versions: [ALWAYS],
    })
  /** Each began at the moment of `line` in that minute. */
  const looks = (list: KeptTurn[]) =>
    list.map((one) => ({ ...one, ts: one.turn + 2_000 }))

  it("knows of a strategy without turns why each signal was missed, by its look in that minute", () => {
    const times = possibleSignals(ALWAYS, day(FLAT)).map(({ ts }) => ts)
    expect(times.length).toBeGreaterThan(2)
    const [first = 0, second = 0, ...others] = times.map(
      (ts) => (ts - OPEN) / MINUTE
    )
    const made = looked([turn(first, "no_odds"), turn(second, "no_signal")])
    expectWhole(made)
    expect(causesOf(made)).toEqual([
      ...["no_model", "filtered_out"],
      // The bot looked before and not at this market then.
      ...others.map(() => "not_watched"),
    ])
    expect(made.list.some(({ isAssumed }) => isAssumed)).toBe(false)
  })

  it("assumes as before where nobody has its looks, where they begin later and where some were lost", () => {
    const assumed = (made: Ledger) => made.list.map((one) => one.isAssumed)
    const without = ledger([run({}, ALWAYS)], { versions: [ALWAYS] })
    expect(new Set(causesOf(without))).toEqual(new Set(["filtered_out"]))
    expect(new Set(assumed(without))).toEqual(new Set([true]))
    expect(causesOf(looked([]))).toEqual(causesOf(without))
    expect(assumed(looked([]))).toEqual(assumed(without))
    const last = without.list.at(-1)?.ts ?? 0
    const at = (last - OPEN) / MINUTE
    const late = looked([turn(at, "no_signal")])
    expect(assumed(late)).toEqual(without.list.map(({ ts }) => ts < last))
    const begun = [turn(0, "no_signal")]
    expect(new Set(assumed(looked(begun)))).toEqual(new Set([false]))
    expect(new Set(assumed(looked(begun, {}, false)))).toEqual(new Set([true]))
  })

  it("goes by the last refusal when such a strategy still wanted to buy", () => {
    const list = [1, 2, 3, 4, 5].map((n) => turn(n, "bought"))
    // One line for all tries: the bot writes the same refusal once.
    const refused = line(1, {
      ...{ order: null, refused: "$0.10 in cash does not cover this order." },
    })
    const made = looked(list, { signals: chained([refused]) })
    expect(new Set(causesOf(made))).toEqual(new Set(["no_cash"]))
    // Without one it waited after its last try.
    expect(new Set(causesOf(looked(list)))).toEqual(new Set(["filtered_out"]))
    // A refusal of the other side says nothing about this one.
    const other = line(1, { order: null, refused: "No cash.", side: "no" })
    const own = looked(list, { signals: chained([other]) }).list
    expect(
      own.filter(({ side }) => side === "yes").map(({ cause }) => cause)
    ).toEqual(causesOf(looked(list)))
    // Nor does a sale that waits at the target, which is an offer of this side.
    const sale = line(1, {
      ...{ order: null, refused: "No cash." },
      reason: "Waiting at the profit target.",
    })
    const sold = looked(list, { signals: chained([sale]) })
    expect(new Set(causesOf(sold))).toEqual(new Set(["filtered_out"]))
  })

  describe("when such a strategy was refused and nothing says since when it was not", () => {
    const list = [1, 2, 3, 4, 5].map((n) => turn(n, "bought"))
    const NO_CASH = "$0.10 in cash does not cover this order."
    const OLD = "The last price is 9.0 seconds old. The limit is 5."
    const refusedAt = (n: number, refused: string) =>
      line(n, { order: null, refused })
    /** The signals of minutes 1, 3 and 5. The log has lines for the first two at most. */
    const last = (lines: SignalLine[]) => {
      const all = looked(list, {
        ...{ signals: chained(lines), fills: [fillOf(2)] },
      }).list.filter((one) => one.side === "yes" && one.ticker === TICKER)
      expect(all.map(({ ts }) => ts)).toEqual([minute(1), minute(3), minute(5)])
      return all.at(-1)
    }
    const PAUSED = { cause: "filtered_out", isAssumed: false }

    it("goes by no refusal from before an order, because the bot would have written it again", () => {
      expect(last([refusedAt(1, NO_CASH), line(2)])).toMatchObject(PAUSED)
      expect(last([line(1), refusedAt(2, NO_CASH)])).toMatchObject({
        ...{ cause: "no_cash", isAssumed: false },
      })
      // An order of another strategy or for the other side ends it too.
      for (const over of [{ leg: "other" }, { side: "no" as const }])
        expect(last([refusedAt(1, NO_CASH), line(2, over)])).toMatchObject(
          PAUSED
        )
      // One on another market does not.
      expect(
        last([refusedAt(1, NO_CASH), line(2, {}, `${SERIES}-W2-00`)])
      ).toMatchObject({ cause: "no_cash" })
    })

    it("goes by what stood in the log when it looked, and not by what came later in that minute", () => {
      const after = line(5, { ts: minute(5) + 30_000, leg: "other" })
      const signals = chained([refusedAt(1, NO_CASH), after])
      const made = looked(list, { signals })
      expect(made.list.at(-1)).toMatchObject({ cause: "no_cash" })
    })

    it("assumes the last of several refusals with other causes, and is sure of several with one", () => {
      expect(last([refusedAt(1, OLD), refusedAt(2, NO_CASH)])).toMatchObject({
        ...{ cause: "no_cash", isAssumed: true },
      })
      const other = "Kalshi refuses the order for lack of money."
      expect(last([refusedAt(1, other), refusedAt(2, NO_CASH)])).toMatchObject({
        ...{ cause: "no_cash", isAssumed: false },
      })
    })
  })

  it("says of which parts it has only what the bot wrote down", () => {
    const made = ledger([mixed()], {
      possible: [],
      isReplayed: (version) => version !== "each-minute",
    })
    expect(made.parts).toMatchObject([
      { version: "each-minute", signals: 3, isReplayed: false },
    ])
  })

  it("counts a signal that only the bot saw, on a strategy that the catalog has not", () => {
    const own: CapturedVersion = { ...EACH_MINUTE, hash: "of the owner" }
    const other = `${SERIES}-W2-00`
    const made = ledger(
      [
        run(
          {
            signals: chained([line(2), line(3, {}, other)]),
            fills: [fillOf(2)],
          },
          own
        ),
      ],
      { possible: [], results: new Map([[TICKER, "no"]]) }
    )
    expectWhole(made)
    expect(made.list).toMatchObject([
      {
        version: "of the owner",
        series: SERIES,
        cause: null,
        profit: -500_000,
      },
      // Nobody knows its result yet.
      { ticker: other, cause: "too_slow", profit: null },
    ])
    expect(made.unsettled).toBe(1)
  })

  it("takes the bid and the order for the rest of one turn as one signal", () => {
    const bid = line(1)
    const rest = { ...line(1), ts: minute(1) + 5_000 }
    if (bid.kind !== "signal" || !bid.order) throw new Error("It is a signal.")
    const first = { ...bid.order, price: 49 * CENT, clientId: "first" }
    const made = ledger([
      run({
        signals: chained([{ ...bid, order: first }, rest]),
        fills: [fillOf(1)],
      }),
    ])
    expect(made).toMatchObject({ signals: 5, taken: 1 })
  })

  it("leaves out a sale, and counts what was sold by the average of its trade", () => {
    const rule = ruleWith({ exit: { target: 10, targetStyle: "wait" } })
    const sells: CapturedVersion = { hash: "sells", rule }
    const sale = line(3, {
      side: "no",
      reason: "Waiting at the profit target.",
    })
    const side = { qty: 300, price: 0, value: 0, fees: 0, fromTs: 0, toTs: 0 }
    const trade: LedgerTrade = {
      ...{ ticker: TICKER, leg: null, side: "yes", bought: side, sold: side },
      ...{ held: 0, end: "sold", closeTs, result: "no", payout: 0, fees: 0 },
      ...{ pnl: 330_000, odds: null, edge: null, gain3m: null },
      ...{ spot: null, strike: null, gap: null },
    }
    const made = ledger(
      [
        run(
          {
            signals: chained([line(1), sale]),
            fills: [fillOf(1)],
            trades: [trade],
          },
          sells
        ),
      ],
      { possible: [] }
    )
    expect(made.list).toMatchObject([{ cause: null, profit: 110_000 }])
  })

  it("finds the look at an hour of price levels again when the bot bought another level", () => {
    const ladder: CapturedVersion = {
      hash: "ladder",
      rule: { ...EACH_MINUTE.rule, market: "ladder" },
    }
    const possible: PossibleSignal = {
      ...{ version: "ladder", series: SERIES, ticker: `${SERIES}-W1-99` },
      ...{ closeTs, ts: minute(1), look: minute(1), side: "yes" },
      ...{ limit: 50 * CENT, profit: 1 },
    }
    const made = ledger(
      [run({ signals: chained([line(1)]), fills: [fillOf(1)] }, ladder)],
      { versions: [ladder], possible: [possible] }
    )
    expect(made.list).toMatchObject([{ ticker: TICKER, cause: null }])
  })
})

describe("how long the orders took", () => {
  type OrderLine = Extract<SignalLine, { kind: "order" }>
  /** How the order of `line(n)` ended, `ms` after it was sent. Its times are made up. */
  const end = (
    n: number,
    ms: number,
    over: Partial<OrderLine> = {}
  ): SignalLine => {
    const sentTs = minute(n) + 2_010
    return {
      ...{ kind: "order", ts: sentTs + ms, signal: n, filledQty: 0 },
      ...{ clientId: `${RUN}-${TICKER}-${n}`, status: "canceled", error: null },
      times: {
        ...{ indexTs: sentTs - 700, indexHeardTs: sentTs - 400 },
        ...{ sentTs, answeredTs: sentTs + ms },
      },
      ...over,
    }
  }
  const delay = (orderToAnswerMs: number) => ({
    ...{ tickToOrderMs: 700, heardToOrderMs: 400, orderToAnswerMs },
  })

  it("stands on each signal, and beside each other for what was taken and what was too slow", () => {
    const made = ledger([
      run({
        signals: chained([
          ...[line(1), end(1, 20, { status: "filled" })],
          ...[line(2), end(2, 300)],
          // An older bot wrote no times.
          ...[line(3), end(3, 50, { times: undefined })],
        ]),
        fills: [fillOf(1)],
      }),
    ])
    expectWhole(made)
    expect(made.list.slice(0, 4)).toMatchObject([
      { cause: null, delays: [delay(20)] },
      { cause: "too_slow", delays: [delay(300)] },
      { cause: "too_slow", delays: [] },
      { cause: "not_watched", delays: [] },
    ])
    expect(made.delays).toMatchObject({
      taken: { timed: 1, orderToAnswer: { orders: 1, middleMs: 20 } },
      tooSlow: { timed: 1, orderToAnswer: { orders: 1, middleMs: 300 } },
    })
  })

  /** A bid of `line(1)` and, five seconds later, the order for the rest. */
  const bidThenRest = (
    ...[ofBid, ofRest]: [Partial<OrderLine>, Partial<OrderLine>]
  ): SignalEntry[] => {
    const [bid, rest] = [line(1), line(1)]
    if (bid.kind !== "signal" || rest.kind !== "signal") throw new Error("Two.")
    if (!bid.order || !rest.order) throw new Error("Both left.")
    return chained([
      { ...bid, order: { ...bid.order, price: 48 * CENT } },
      end(1, 20, ofBid),
      {
        ...{ ...rest, ts: rest.ts + 5_000 },
        order: { ...rest.order, clientId: "rest" },
      },
      end(1, 100, { ...ofRest, clientId: "rest" }),
    ])
  }

  it("is that of the order for the rest, which also says why nothing was bought after a bid", () => {
    const made = ledger([run({ signals: bidThenRest({}, {}) })])
    expect(made.list[0]).toMatchObject({
      ...{ ts: minute(1), cause: "too_slow", delays: [delay(100)] },
    })
  })

  it("has every order that bought, and none that did not", () => {
    const filled = { status: "filled" } as const
    const rest = { ...fillOf(1), clientId: "rest" }
    const both = ledger([
      run({
        signals: bidThenRest({}, filled),
        fills: [fillOf(1, 48), rest],
      }),
    ])
    expect(both.list[0]).toMatchObject({
      ...{ cause: null, delays: [delay(20), delay(100)] },
    })
    expect(both.delays).toMatchObject({
      taken: { timed: 2, orderToAnswer: { orders: 2, slowMs: 100 } },
      tooSlow: { timed: 0 },
    })
    const bidOnly = ledger([
      run({ signals: bidThenRest({}, {}), fills: [fillOf(1, 48)] }),
    ])
    expect(bidOnly.list[0]).toMatchObject({ cause: null, delays: [delay(20)] })
    const restOnly = ledger([
      run({ signals: bidThenRest({}, filled), fills: [rest] }),
    ])
    expect(restOnly.list[0]).toMatchObject({
      ...{ cause: null, delays: [delay(100)] },
    })
  })
})

describe("the cause", () => {
  it("is one of six for every reason that the bot has", () => {
    for (const outcome of TURN_OUTCOMES)
      expect(MISS_CAUSES).toContain(causeOfTurn(outcome))
  })

  it("is read off a refusal, and off where the limit of an order lay", () => {
    const told = line(1)
    if (told.kind !== "signal" || !told.order) throw new Error("A signal.")
    const { order } = told
    const refused = (words: string, outcome?: TurnOutcome) =>
      causeOfLine({ ...told, order: null, refused: words }, outcome)
    expect(refused("Kalshi refuses the order for lack of money.")).toBe(
      "no_cash"
    )
    expect(
      refused("$0.02 is there. The smallest order, one contract, costs $0.52.")
    ).toBe("no_cash")
    expect(refused("The last price is 9.0 seconds old. The limit is 5.")).toBe(
      "too_slow"
    )
    expect(refused("The limit is 3.", "limit")).toBe("filtered_out")
    expect(refused("No connection.", "exchange")).toBe("not_filled")
    expect(causeOfLine(told)).toBe("too_slow")
    expect(
      causeOfLine({ ...told, order: { ...order, price: 49 * CENT } })
    ).toBe("not_filled")
  })

  it("is read off how an order was turned down, whatever was on offer", () => {
    const told = line(1)
    if (told.kind !== "signal" || !told.order) throw new Error("A signal.")
    const overTs = told.order.expiresTs ?? 0
    const turnedDown = (error: string, ts: number, answeredTs?: number) =>
      causeOfLine(told, undefined, {
        ...{ ts, status: "rejected", error },
        ...(answeredTs !== undefined && {
          times: { sentTs: told.ts, answeredTs },
        }),
      })
    expect(turnedDown("Trading is paused.", told.ts + 30)).toBe("not_filled")
    expect(turnedDown(`${SHORT_OF_CASH} 400`, told.ts + 30)).toBe("no_cash")
    expect(turnedDown("It expired.", overTs)).toBe("too_slow")
    // The bot gives it up a second before its time is over, because it could not get it out.
    const neverSent = (why: string) =>
      turnedDown(`It was never sent: ${why}.`, overTs - 1_000)
    expect(neverSent("the log could not be written in time")).toBe("too_slow")
    expect(neverSent("its run had ended")).toBe("not_filled")
    // The line can be written later than the answer came.
    expect(turnedDown("Paused.", overTs, overTs - 1)).toBe("not_filled")
    expect(
      causeOfLine(told, undefined, {
        ...{ ts: overTs, status: "canceled", error: null },
      })
    ).toBe("too_slow")
  })
})
