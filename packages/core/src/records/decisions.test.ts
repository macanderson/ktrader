import { describe, expect, it } from "vitest"

import type { BotTurn, SignalEntry, SignalLine } from "../bot"
import { SIGNAL_GENESIS } from "../bot"
import { CLOSE, OPEN, ruleWith, viewWith } from "../sim/testing"
import { judgeTurn } from "../sim/rule-engine"
import { turnReading } from "../sim/turn-reading"
import { decisionsOf } from "./decisions"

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

const NOTHING = { turns: [], log: [], everyMs: MINUTE }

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
    const told = { turns, log: log.toReversed(), everyMs: MINUTE }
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
    const found = decisionsOf(TICKER, { turns: [], log, everyMs: null })
    expect(found.map(({ turn, outcome, why }) => [turn, outcome, why])).toEqual(
      [
        [OPEN + 90_500, "bought", null],
        [OPEN + 99_000, "held_back", "Too old."],
      ]
    )
  })
})
