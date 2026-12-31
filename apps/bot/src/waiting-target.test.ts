/**
 * A rule with a profit target sells in one of two ways: at the best price once the
 * target is there, or by an order that waits at the target. Kalshi takes `reduceOnly`
 * only for orders that fill at once, so the one that waits goes without it. It is a
 * sale all the same, and both ways have to be counted and told alike.
 */
import type { Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openPaperRecord } from "@ktrader/core/go-live/paper-record"
import { describe, expect, it } from "vitest"

import { recordWith } from "./paper-record"
import { bench, market, OPEN, ruleWith } from "./testing/bench"
import type { TraderOptions } from "./trader"

const TICKER = "TEST-1"

/** Buys 1 YES at 50 cents, sells it 20 cents higher, and sees the market end. */
async function traded(targetStyle: Rule["exit"]["targetStyle"]) {
  const desk = bench(OPEN + 30_000)
  const told: string[] = []
  const trace: TraderOptions["trace"] = ({ text }) => void told.push(text)
  const trader = desk.trader("a", { trace })
  desk.list(market())
  desk.setOdds(TICKER, 0.6)
  const rule = ruleWith({
    entry: { kind: "edge", odds: "blended", minEdge: 1 },
    exit: { target: 20, targetStyle },
  })
  await desk.arm(rule)
  desk.quote(TICKER, 48, 50)
  await desk.run(3_000)
  for (let second = 0; second < 5; second += 1) {
    desk.quote(TICKER, 71, 73)
    await desk.run(1_000)
  }
  const before = trader.state
  if (!before) throw new Error("The bot has no books.")
  const orders = Object.values(before.ledger).map(({ order }) => order)
  expect(orders.map((order) => order.filledQty)).toEqual([CONTRACT, CONTRACT])
  const paperRecord = openPaperRecord(desk.now)
  const paper = recordWith({ ...before, paperRecord }, TICKER, desk.now)
  desk.list(market({ status: "settled", result: "yes" }))
  await desk.run(5_000)
  const { state } = trader
  if (!state) throw new Error("The bot has no books.")
  const status = await desk.status()
  return {
    tallies: Object.values(state.edge.tallies),
    counts: status?.counts?.run,
    paper: paper?.tallies,
    told,
  }
}

describe("a sale that waits at the profit target", () => {
  it("counts to the measure of the edge, the turns and the paper record as a sale at once does", async () => {
    const waits = await traded("wait")
    const takes = await traded("take")
    for (const { tallies, counts, paper } of [waits, takes]) {
      const [tally] = tallies
      expect(tally).toMatchObject({ orders: 1, contracts: 1 })
      expect(tally?.expected).toBeGreaterThan(0)
      expect(paper).toMatchObject([{ orders: 1, qty: CONTRACT }])
      expect(counts).toEqual(takes.counts)
    }
  })

  it("is told as a sale", async () => {
    const { told } = await traded("wait")
    const orders = told.filter((text) => /^(Sent|Filled)/.test(text))
    expect(orders).toEqual([
      expect.stringMatching(/^Sent: buy 1 UP at 50\.0¢/),
      expect.stringMatching(/^Filled: bought 1 UP at 50\.0¢/),
      expect.stringMatching(/^Sent: sell 1 UP at 70\.0¢/),
      expect.stringMatching(/^Filled: sold 1 UP at 70\.0¢/),
    ])
  })
})
