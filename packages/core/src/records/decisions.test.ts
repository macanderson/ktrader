import { describe, expect, it } from "vitest"

import type { BotTurn, SignalEntry, SignalLine } from "../bot"
import { SIGNAL_GENESIS } from "../bot"
import { WAITING_AT_TARGET } from "../orders"
import { CLOSE, OPEN, ruleWith, viewWith } from "../sim/testing"
import { judgeTurn } from "../sim/rule-engine"
import { turnReading } from "../sim/turn-reading"
import { decisionsOf, isOfMarket } from "./decisions"

const MINUTE = 60_000
const RULE = ruleWith({
  every: 60,
  maxEntries: 13,
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  filters: { secondsLeft: { min: 120, max: 840 } },
})

/** What the bot told of its turn `n` minutes after the open. */
const turnAt = (
  n: number,
  model: number,
  refused: string | null = null
): BotTurn => {
  const turn = OPEN + n * MINUTE
  const view = viewWith({ ts: turn, ask: 5_100, model })
  return {
    ...turnReading(RULE, view, turn, judgeTurn(RULE, view, turn)),
    refused,
  }
}
const { ticker: TICKER } = turnAt(1, 0.9)

const logged = (lines: SignalLine[]): SignalEntry[] =>
  lines.map((line, i) => ({
    seq: i + 1,
    prev: SIGNAL_GENESIS,
    hash: SIGNAL_GENESIS,
    line,
  }))

const signal = (
  ts: number,
  changes: Partial<Extract<SignalLine, { kind: "signal" }>> = {}
): SignalLine => ({
  kind: "signal",
  ts,
  runId: "run-1",
  ticker: TICKER,
  closeTs: CLOSE,
  side: "no",
  reason: "The odds beat the price",
  quote: { ts, bid: 6_300, bidQty: 100, ask: 6_500, askQty: 100 },
  book: null,
  model: 0.4,
  blended: 0.55,
  index: null,
  order: {
    clientId: "run-1-1",
    book: "ask",
    price: 6_200,
    qty: 1_000,
    expiresTs: null,
  },
  refused: null,
  ...changes,
})

const fill = (signalSeq: number, price: number, qty: number): SignalLine => ({
  kind: "fill",
  ts: OPEN + 2 * MINUTE,
  signal: signalSeq,
  clientId: "run-1-1",
  price,
  qty,
  fee: 0,
  maker: false,
  fillTs: OPEN + 2 * MINUTE,
})

const over = (signalSeq: number, filledQty: number): SignalLine => ({
  kind: "order",
  ts: OPEN + 2 * MINUTE,
  signal: signalSeq,
  clientId: "run-1-1",
  status: filledQty > 0 ? "filled" : "canceled",
  filledQty,
  error: null,
})

const NOTHING = { turns: [], log: [], everyMs: MINUTE, leg: null }

describe("the bot's decisions on one hour", () => {
  const HOUR = "KXBTCD-26DEC2815"
  const [LOW, HIGH] = [`${HOUR}-T49999.99`, `${HOUR}-T50099.99`]

  it("are those on every strike of it, from the status and from the log, and no others", () => {
    const other = "KXBTCD-26DEC2816-T49999.99"
    const turns = [
      { ...turnAt(1, 0.52), ticker: LOW },
      { ...turnAt(2, 0.9), ticker: HIGH },
      { ...turnAt(3, 0.9), ticker: other },
    ]
    const log = logged([
      signal(OPEN + 2 * MINUTE + 700, { ticker: HIGH }),
      fill(1, 6_300, 1_000),
      signal(OPEN + 4 * MINUTE + 700, { ticker: LOW }),
      signal(OPEN + 5 * MINUTE + 700, { ticker: other }),
    ])
    expect(
      decisionsOf(HOUR, { ...NOTHING, turns, log }).map(
        ({ ticker, turn, filled }) => [ticker, (turn - OPEN) / MINUTE, filled]
      )
    ).toEqual([
      [LOW, 1, null],
      [HIGH, 2, 1_000],
      [LOW, 4, null],
    ])
    // One strike alone, as a rule on single contracts asks.
    expect(
      decisionsOf(LOW, { ...NOTHING, turns, log }).map(({ ticker }) => ticker)
    ).toEqual([LOW, LOW])
  })

  it("belong to an event only by its whole name", () => {
    expect(isOfMarket(LOW, HOUR)).toBe(true)
    expect(isOfMarket(LOW, LOW)).toBe(true)
    expect(isOfMarket(LOW, "KXBTCD-26DEC28")).toBe(false)
    expect(isOfMarket(HOUR, LOW)).toBe(false)
  })
})

describe("a turn that sent a bid and then an order for the rest", () => {
  const at = OPEN + 2 * MINUTE
  const sent = (
    ts: number,
    clientId: string,
    price: number,
    qty: number
  ): SignalLine =>
    signal(ts, {
      side: "yes",
      order: { clientId, book: "bid", price, qty, expiresTs: null },
    })
  const bid = [sent(at + 700, "run-1-1", 6_300, 1_000), over(1, 600)]
  const rest = sent(at + 5_700, "run-1-2", 6_500, 400)
  const filled = logged([
    ...bid,
    rest,
    fill(1, 6_300, 600),
    fill(3, 6_500, 400),
    over(3, 400),
  ])
  const expired = logged([...bid, rest, fill(1, 6_300, 600), over(3, 0)])
  const turn: BotTurn = { ...turnAt(2, 0.9), qty: 1_000, limit: 6_500 }

  it("is one decision with the fills of both, from the log alone and with the status", () => {
    for (const turns of [[], [turn]]) {
      expect(
        decisionsOf(TICKER, { ...NOTHING, turns, log: filled })
      ).toMatchObject([
        { turn: at, qty: 1_000, limit: 6_500, filled: 1_000, paid: 6_380 },
      ])
      expect(
        decisionsOf(TICKER, { ...NOTHING, turns, log: expired })
      ).toMatchObject([{ turn: at, qty: 1_000, filled: 600, paid: 6_300 }])
    }
  })

  it("counts what is known while the rest is on its way", () => {
    expect(
      decisionsOf(TICKER, {
        ...NOTHING,
        log: logged([...bid, rest, fill(1, 6_300, 600)]),
      })
    ).toMatchObject([{ qty: 1_000, filled: 600, paid: 6_300 }])
    expect(
      decisionsOf(TICKER, {
        ...NOTHING,
        log: logged([sent(at + 700, "run-1-1", 6_300, 1_000), rest]),
      })
    ).toMatchObject([{ qty: 1_000, filled: null, paid: null }])
  })
})

describe("the bot's decisions on one contract", () => {
  it("tells a buy from a turn without one and from one that a limit held back", () => {
    const turns = [
      turnAt(1, 0.52),
      turnAt(2, 0.9),
      turnAt(3, 0.9, "The day's loss is at its limit."),
    ]
    const [passed, bought, held] = decisionsOf(TICKER, { ...NOTHING, turns })
    expect(passed).toMatchObject({
      outcome: "passed",
      side: "yes",
      price: 5_100,
      odds: 0.52,
      limit: null,
      why: "neither side is cheap enough",
    })
    expect(passed?.edge).toBeLessThan(0)
    expect(bought).toMatchObject({
      turn: OPEN + 2 * MINUTE,
      outcome: "bought",
      side: "yes",
      odds: 0.9,
      why: null,
      filled: null,
    })
    expect(bought?.limit).not.toBeNull()
    expect(held).toMatchObject({
      outcome: "held_back",
      side: "yes",
      why: "The day's loss is at its limit.",
    })
  })

  it("reads a buy from the log when the bot did not tell its turns, in the side's own prices", () => {
    const log = logged([
      signal(OPEN + 2 * MINUTE + 700),
      fill(1, 6_300, 400),
      fill(1, 6_200, 400),
      over(1, 800),
    ])
    expect(decisionsOf(TICKER, { ...NOTHING, log })).toEqual([
      {
        ticker: TICKER,
        leg: null,
        turn: OPEN + 2 * MINUTE,
        outcome: "bought",
        side: "no",
        price: 3_700,
        limit: 3_800,
        odds: 1 - 0.55,
        edge: null,
        qty: 1_000,
        filled: 800,
        paid: 3_750,
        why: null,
      },
    ])
  })

  it("shows no sale that waits at the target as a purchase of the other side", () => {
    const buy = signal(OPEN + MINUTE)
    const sale = signal(OPEN + MINUTE + 5_000, {
      side: "yes",
      reason: WAITING_AT_TARGET,
    })
    const log = logged([buy, sale, fill(2, 5_800, 1_000)])
    for (const everyMs of [MINUTE, null])
      expect(decisionsOf(TICKER, { ...NOTHING, log, everyMs })).toMatchObject([
        { side: "no", outcome: "bought", filled: null },
      ])
  })

  it("says that nothing was bought only once the order is over", () => {
    const sent = [signal(OPEN + 2 * MINUTE)]
    const [open] = decisionsOf(TICKER, { ...NOTHING, log: logged(sent) })
    expect(open).toMatchObject({ filled: null, paid: null })
    const ended = logged([...sent, over(1, 0)])
    const [none] = decisionsOf(TICKER, { ...NOTHING, log: ended })
    expect(none).toMatchObject({ outcome: "bought", filled: 0, paid: null })
  })

  it("joins both for one turn, whatever the order of the log", () => {
    const log = logged([
      signal(OPEN + 2 * MINUTE + 700, { side: "yes" }),
      fill(1, 5_100, 1_000),
    ])
    const turns = [turnAt(2, 0.9)]
    const told = { ...NOTHING, turns, log: log.toReversed() }
    const [both, ...rest] = decisionsOf(TICKER, told)
    expect(rest).toEqual([])
    expect(both).toMatchObject({ odds: 0.9, filled: 1_000, paid: 5_100 })
    expect(both?.edge).not.toBeNull()
  })

  it("leaves out other contracts, and keeps the time of a rule without turns", () => {
    const log = logged([
      signal(OPEN + 90_500),
      signal(OPEN + 95_000, { ticker: "TEST-2" }),
      signal(OPEN + 99_000, { order: null, refused: "Too old." }),
    ])
    const found = decisionsOf(TICKER, { ...NOTHING, log, everyMs: null })
    expect(found.map(({ turn, outcome, why }) => [turn, outcome, why])).toEqual(
      [
        [OPEN + 90_500, "bought", null],
        [OPEN + 99_000, "held_back", "Too old."],
      ]
    )
  })

  it("keeps apart what two strategies decided on one contract, in the status and in the log", () => {
    const turns = [
      { ...turnAt(2, 0.9), leg: "btc" },
      { ...turnAt(2, 0.52), leg: "btc2" },
    ]
    const log = logged([
      signal(OPEN + 2 * MINUTE + 700, { side: "yes", leg: "btc" }),
      fill(1, 5_100, 1_000),
      signal(OPEN + 3 * MINUTE + 700, { leg: "btc2" }),
    ])
    const outcomes = (asked: string | null) =>
      decisionsOf(TICKER, { ...NOTHING, turns, log, leg: asked }).map(
        ({ leg, turn, outcome, filled }) => [
          leg,
          (turn - OPEN) / MINUTE,
          outcome,
          filled,
        ]
      )
    expect(outcomes("btc")).toEqual([["btc", 2, "bought", 1_000]])
    expect(outcomes("btc2")).toEqual([
      ["btc2", 2, "passed", null],
      ["btc2", 3, "bought", null],
    ])
    // The plan is one rule by now: the set's last contract is shown whole, and of one turn the buy.
    expect(outcomes(null)).toEqual([
      ["btc", 2, "bought", 1_000],
      ["btc2", 3, "bought", null],
    ])
  })

  it("gives what an older bot told without a name to every strategy", () => {
    const told = { ...NOTHING, turns: [turnAt(2, 0.9)] }
    for (const leg of ["btc", "btc2", null])
      expect(decisionsOf(TICKER, { ...told, leg })).toMatchObject([
        { leg: null },
      ])
  })
})
