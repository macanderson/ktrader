/** One bot, several strategies and series: who trades what. */
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith } from "./testing/bench"

/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()
/** The series for a plan that names none, as the real bot has them. */
const SERIES = { updown: "BTC15", above: "BTCHOUR" } as const

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const ether = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })

const placed = (desk: ReturnType<typeof bench>): string[] =>
  desk.trail.flatMap((step) =>
    step.startsWith("place ") ? [step.slice("place ".length)] : []
  )

describe("a plan with one rule", () => {
  it("does not buy an Ether window that it hears", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 48, 50)
    await desk.arm(TAKE)
    await desk.run(5_000)
    const orders = placed(desk)
    expect(orders).toHaveLength(1)
    expect(orders[0]).toContain("-BTC15-1-")
    expect(Object.keys(trader.state?.account.positions ?? {})).toEqual([
      bitcoin.ticker,
    ])
    // The rule never looked at the other coin, so it keeps no memory of it.
    expect(Object.keys(trader.state?.rules ?? {})).toEqual([bitcoin.ticker])
  })

  it("stays on the series of its own kind of market", async () => {
    const desk = bench()
    desk.trader("a", { series: SERIES })
    const hourly = market({
      ticker: "BTCHOUR-1",
      seriesTicker: "BTCHOUR",
      kind: "above",
    })
    // A market of the rule's kind in a series that is named for another kind.
    const stray = market({ ticker: "BTCHOUR-2", seriesTicker: "BTCHOUR" })
    desk.list(hourly, stray)
    desk.quote(hourly.ticker, 48, 50)
    desk.quote(stray.ticker, 48, 50)
    await desk.arm(TAKE)
    await desk.run(5_000)
    expect(placed(desk)).toEqual([])
  })

  it("trades every market of its kind where no series is named, as it always did", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 48, 50)
    await desk.arm(TAKE)
    await desk.run(5_000)
    expect(placed(desk)).toHaveLength(2)
  })

  it("counts the turns that it missed while it was off on its own series only", async () => {
    /** Buys in every minute. */
    const turns = ruleWith({ every: 60, maxEntries: 13 })
    const missedOn = async (spec: typeof bitcoin): Promise<number> => {
      const desk = bench()
      const trader = desk.trader("a", { series: SERIES })
      desk.list(spec)
      desk.quote(spec.ticker, 48, 50)
      await desk.arm(turns)
      await desk.run(2_000)
      await desk.control({ enabled: false })
      for (let passed = 0; passed < 150; passed += 5) {
        desk.quote(spec.ticker, 48, 50)
        await desk.run(5_000)
      }
      return trader.status?.counts?.day.off ?? 0
    }
    expect(await missedOn(bitcoin)).toBeGreaterThan(0)
    expect(await missedOn(ether)).toBe(0)
  })
})
