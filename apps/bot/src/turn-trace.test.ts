import { describe, expect, it } from "vitest"

import { bench, LIMITS, market, OPEN, ruleWith } from "./testing/bench"
import type { TraceLine } from "./trader"

const TICKER = "TEST-1"
const TURNS = ruleWith({
  every: 60,
  maxEntries: 13,
  filters: { secondsLeft: { min: 120, max: 840 } },
})

/** A paper bot 30 seconds into a window, and what it tells. */
function told(start = OPEN + 30_000) {
  const desk = bench(start)
  const lines: TraceLine[] = []
  const runs = new Set<string | null>()
  const trader = desk.trader("a", {
    trace: (line, runId) => {
      lines.push(line)
      runs.add(runId)
    },
  })
  desk.list(market())
  const pass = async (seconds: number, priced = true): Promise<void> => {
    for (let passed = 0; passed < seconds; passed += 5) {
      if (priced) desk.quote(TICKER, 48, 50)
      await desk.run(5_000)
    }
  }
  const of = (kind: TraceLine["kind"]): string[] =>
    lines.filter((line) => line.kind === kind).map(({ text }) => text)
  return { desk, trader, lines, runs, pass, of }
}

describe("the bot's live log of its turns", () => {
  it("tells of every turn once, and of what became of its order", async () => {
    const { desk, pass, of } = told()
    await desk.arm(TURNS)
    await pass(100)
    expect(of("minute")).toEqual([
      "14 min left. Wants to buy 1 UP at 50.0¢. No odds. UP costs 50.0¢. DOWN costs 52.0¢.",
      "13 min left. Wants to buy 1 UP at 50.0¢. No odds. UP costs 50.0¢. DOWN costs 52.0¢.",
    ])
    expect(of("order").slice(0, 2)).toEqual([
      "Sent: buy 1 UP at 50.0¢ or better. The rule always wants this side.",
      "Filled: bought 1 UP at 50.0¢, fee $0.02.",
    ])
  })

  it("tells of a turn that was missed, and why", async () => {
    const { desk, pass, of } = told()
    await desk.arm(TURNS)
    await pass(60, false)
    expect(of("minute")).toEqual([
      "14 min left. Turn missed. There was no price.",
    ])
  })

  it("tells of an order that the limits refused, as a warning", async () => {
    const { desk, lines, pass } = told()
    await desk.arm(TURNS, { limits: { ...LIMITS, maxMarketLoss: 1_200_000 } })
    await pass(220)
    const refused = lines.filter(({ level }) => level === "warn")
    expect(refused).toHaveLength(1)
    expect(refused[0]?.text).toMatch(/^Not sent: buy 1 UP at 50\.0¢\. /)
    expect(refused[0]?.ticker).toBe(TICKER)
  })

  it("names the run with every line", async () => {
    const { desk, trader, runs, pass } = told()
    await desk.arm(TURNS)
    await pass(100)
    expect([...runs]).toEqual([trader.state?.run?.id])
  })

  it("tells of no turn while a run may only close what it holds", async () => {
    const { desk, trader, pass } = told()
    await desk.arm(TURNS)
    await pass(60)
    expect(trader.state?.account.positions[TICKER]?.qty).toBeGreaterThan(0)
    trader.leave()
    await desk.run(2_000)
    const later: TraceLine[] = []
    const after = desk.trader("b", {
      checksumLike: (frozen) => `${frozen.slice(0, 3)}${"0".repeat(28)}`,
      trace: (line) => {
        later.push(line)
      },
    })
    desk.list(market())
    await pass(100)
    expect((await desk.status())?.note).toContain("The bot's code has changed")
    expect(after.state?.account.positions[TICKER]?.qty).toBeGreaterThan(0)
    expect(later.filter(({ kind }) => kind === "minute")).toEqual([])
  })

  it("says nothing while no run is on", async () => {
    const { lines, pass } = told()
    await pass(100)
    expect(lines).toEqual([])
  })
})
