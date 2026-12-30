/**
 * The dates of the bot's own orders after its clock was set back. An order keeps the
 * date that it got when it left, because the exchange goes by it. The bot counts the
 * time that has passed since, not the difference between the two dates.
 */
import type { Rule } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, LIMITS, market, OPEN, ruleWith } from "./testing/bench"
import type { Bench } from "./testing/bench"
import type { Trader } from "./trader"

const MINUTE_MS = 60_000
const BACK_MS = 5 * MINUTE_MS

/** Lets `seconds` pass with a fresh price on every one of these markets each second. */
async function pass(
  desk: Bench,
  seconds: number,
  ...tickers: string[]
): Promise<void> {
  for (let second = 0; second < seconds; second++) {
    for (const ticker of tickers) desk.quote(ticker, 48, 50)
    await desk.run(1_000)
  }
}

const statusOf = (trader: Trader): string[] =>
  Object.values(trader.state?.ledger ?? {}).map(({ order }) => order.status)

/** From now on no order that leaves gets an answer. */
function loseAnswers(desk: Bench): void {
  const [gateway] = desk.gateways
  if (!gateway) throw new Error("No gateway was opened.")
  gateway.place = () => new Promise(() => undefined)
}

/** A paper bot that may send two orders a minute and has just sent both. A third market is there, without a price so far. */
async function withTwoSent() {
  const desk = bench(OPEN + 8 * MINUTE_MS)
  const trader = desk.trader("a")
  desk.list(...["A", "B", "C"].map((ticker) => market({ ticker })))
  await desk.arm(ruleWith(), { limits: { ...LIMITS, maxOrdersPerMinute: 2 } })
  await pass(desk, 5, "A", "B")
  expect(desk.sends).toHaveLength(2)
  return { desk, trader }
}

describe("orders in a minute, once the clock was set back", () => {
  it("still count for the rest of their minute", async () => {
    const { desk } = await withTwoSent()
    desk.setBack(BACK_MS)
    await pass(desk, 45, "C")
    expect(desk.sends).toHaveLength(2)
    await pass(desk, 15, "C")
    expect(desk.sends).toHaveLength(3)
  })

  it("do not count again when the old time comes round", async () => {
    const { desk } = await withTwoSent()
    desk.setBack(BACK_MS)
    await desk.run(BACK_MS)
    await pass(desk, 5, "C")
    expect(desk.sends).toHaveLength(3)
  })

  it("count from now at the latest for a process that only knows their dates", async () => {
    const { desk, trader } = await withTwoSent()
    trader.leave()
    await desk.run(5_000)
    expect(trader.isGone).toBe(true)
    desk.kill(trader)
    desk.setBack(BACK_MS)
    const next = desk.trader("b")
    desk.list(...["A", "B", "C"].map((ticker) => market({ ticker })))
    await pass(desk, 45, "C")
    expect(next.isHolding).toBe(true)
    expect(desk.sends).toHaveLength(2)
    await pass(desk, 20, "C")
    expect(desk.sends).toHaveLength(3)
  })
})

/** Whether the clock runs on or is set back in between, the bot does the same after the same time. */
describe.each([
  ["runs on", 0],
  ["was set back", BACK_MS],
])("an order whose clock %s", (_what, backMs) => {
  const start = async (rule: Rule) => {
    const desk = bench(OPEN + 8 * MINUTE_MS)
    const trader = desk.trader("a")
    desk.list(market({ ticker: "A" }))
    await desk.arm(rule)
    return { desk, trader }
  }

  it("is asked about when it has had no answer for 15 seconds", async () => {
    const { desk, trader } = await start(ruleWith())
    await desk.run(1_000)
    loseAnswers(desk)
    await pass(desk, 2, "A")
    desk.setBack(backMs)
    await desk.run(12_000)
    expect(statusOf(trader)).toEqual(["pending"])
    await desk.run(3_000)
    expect(statusOf(trader)).toEqual(["unknown"])
  })

  it("ends the run when it has had no answer for 135 seconds and has no expiry, as a sale", async () => {
    const { desk, trader } = await start(ruleWith({ exit: { after: 10 } }))
    await pass(desk, 5, "A")
    loseAnswers(desk)
    await pass(desk, 7, "A")
    expect(statusOf(trader)).toEqual(["filled", "pending"])
    desk.setBack(backMs)
    await desk.run(130_000)
    expect(trader.state?.run?.stopReason).toBeNull()
    await desk.run(10_000)
    expect(trader.state?.run?.stopReason).toBe("unknown_order")
  })

  it("waits as long as its rule says", async () => {
    const { desk, trader } = await start(
      ruleWith({
        order: { kind: "wait", offset: 1, cancelAfter: 30, cancelOnMove: null },
      })
    )
    await pass(desk, 5, "A")
    expect(statusOf(trader)).toEqual(["resting"])
    desk.setBack(backMs)
    await pass(desk, 24, "A")
    expect(statusOf(trader)).toEqual(["resting"])
    await pass(desk, 4, "A")
    expect(statusOf(trader)[0]).toBe("canceled")
  })
})
