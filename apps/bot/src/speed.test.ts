/** How late the numbers were that a turn was decided on: in the signal log, in the turn and in the counts. */
import type { SignalLine } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, LIMITS, market, OPEN, ruleWith } from "./testing/bench"

const TICKER = "TEST-1"
const TURNS = ruleWith({
  every: 60,
  maxEntries: 13,
  filters: { secondsLeft: { min: 120, max: 840 } },
})
const BY_EDGE = ruleWith({
  every: 60,
  maxEntries: 13,
  entry: { kind: "edge", odds: "blended", minEdge: 1 },
  filters: { secondsLeft: { min: 120, max: 840 } },
})

type Signal = Extract<SignalLine, { kind: "signal" }>

/** A paper bot 30 seconds into a window. */
function measured() {
  const desk = bench(OPEN + 30_000)
  const trader = desk.trader("a")
  desk.list(market())
  const pass = async (seconds: number, priced = true): Promise<void> => {
    for (let passed = 0; passed < seconds; passed += 1) {
      if (priced) desk.quote(TICKER, 48, 50)
      await desk.run(1_000)
    }
  }
  const signals = async () =>
    (await desk.signals()).flatMap(({ line }): Signal[] =>
      line.kind === "signal" ? [line] : []
    )
  const day = async () => (await desk.status())?.speed?.day
  return { desk, trader, pass, signals, day }
}

describe("how late the numbers of a decision were", () => {
  it("stands in the line of the signal, in the turn and in the counts", async () => {
    const { desk, trader, pass, signals, day } = measured()
    await desk.arm(TURNS)
    desk.setLate({ indexDelayMs: 2_340, minuteAgeMs: 58_700 })
    await pass(60)
    const late = { indexDelayMs: 2_340, minuteAgeMs: 58_700 }
    expect(await signals()).toMatchObject([late])
    expect((await desk.status())?.turns).toMatchObject([late])
    expect(await day()).toEqual({
      index: { count: 1, middleMs: 2_300, slowMs: 2_300 },
      minute: { count: 1, middleMs: 59_000, slowMs: 59_000 },
    })
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("is counted for a turn that buys nothing, too", async () => {
    const { desk, pass, signals, day } = measured()
    await desk.arm(BY_EDGE)
    desk.setOdds(TICKER, 0.49)
    desk.setLate({ indexDelayMs: 400, minuteAgeMs: 0 })
    await pass(60)
    expect(await signals()).toEqual([])
    expect((await day())?.index).toEqual({
      count: 1,
      middleMs: 400,
      slowMs: 400,
    })
  })

  it("stands in the line of a signal that a limit turned down", async () => {
    const { desk, pass, signals } = measured()
    await desk.arm(TURNS, { limits: { ...LIMITS, maxMarketLoss: 100_000 } })
    desk.setLate({ indexDelayMs: -200, minuteAgeMs: 1_000 })
    await pass(60)
    const [signal] = await signals()
    expect(signal?.refused).not.toBeNull()
    expect(signal).toMatchObject({ indexDelayMs: -200, minuteAgeMs: 1_000 })
  })

  it("is measured at the buy for a rule without turns", async () => {
    const { desk, pass, signals, day } = measured()
    await desk.arm(ruleWith({}))
    desk.setLate({ indexDelayMs: 700, minuteAgeMs: 30_000 })
    await pass(20)
    expect((await day())?.index?.count).toBe((await signals()).length)
    expect((await signals()).length).toBeGreaterThan(0)
  })

  it("is left out when nobody can tell", async () => {
    const { desk, pass, signals } = measured()
    await desk.arm(TURNS)
    desk.setLate({ indexDelayMs: null, minuteAgeMs: null })
    await pass(60)
    const [signal] = await signals()
    expect(signal).toBeDefined()
    expect(signal).not.toHaveProperty("indexDelayMs")
    expect(signal).not.toHaveProperty("minuteAgeMs")
    expect(await desk.status()).not.toHaveProperty("speed")
  })

  it("goes on being counted in the next process", async () => {
    const { desk, trader, pass, day } = measured()
    await desk.arm(TURNS)
    desk.setLate({ indexDelayMs: 500, minuteAgeMs: 0 })
    await pass(60)
    trader.leave()
    await desk.run(2_000)
    desk.trader("b")
    desk.list(market())
    await pass(60)
    expect((await day())?.index?.count).toBe(2)
  })
})
