import { describe, expect, it } from "vitest"
import type { BacktestTrade } from "../backtest"
import { createRandom } from "../testing/random"
import { CONTRACT } from "../units"
import type { PlaybookSettings } from "./choose"
import { follow, newMemory, pickFor } from "./memory"
import type { PastWindow } from "../strategy/window"
import { replayPlaybook } from "./replay"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const DAY = 96
/** Midnight in New York. */
const START = Date.UTC(2026, 8, 1, 4)

const set: PlaybookSettings = {
  start: [-200, 0],
  spread: [125, 100],
  halfLife: 14,
  noise: 1_000,
  noiseWorth: 100,
  trust: 0.9,
}

/** A trade of ten contracts that made `net` price units on each. */
const trade = (ruleId: string, openTs: number, net: number): BacktestTrade => ({
  ticker: `${ruleId}-${openTs}`,
  side: "yes",
  entryTs: openTs + MINUTE,
  entryPrice: 5_000,
  exitTs: openTs + 2 * MINUTE,
  exitPrice: 5_000 + net,
  exit: "time",
  qty: 10 * CONTRACT,
  fees: 0,
  pnl: 10 * CONTRACT * net,
  waited: false,
})

/** Back-to-back windows in which each rule trades once and makes what `net` says. */
const windowsOf = (
  count: number,
  rules: readonly string[],
  net: (ruleId: string, i: number) => number
): PastWindow[] =>
  Array.from({ length: count }, (_, i) => {
    const openTs = START + i * WINDOW
    return {
      openTs,
      closeTs: openTs + WINDOW,
      expectedMove: 0.002,
      trades: new Map(
        rules.map((id) => [id, [trade(id, openTs, Math.round(net(id, i)))]])
      ),
    }
  })

const average = (trades: readonly BacktestTrade[]): number =>
  trades.reduce((sum, one) => sum + one.pnl / one.qty, 0) /
  Math.max(1, trades.length)

describe("replayPlaybook", () => {
  it("finds the rule that works, and moves on when that changes", () => {
    const random = createRandom(11)
    const change = 60 * DAY
    const windows = windowsOf(120 * DAY, ["first", "second"], (id, i) => {
      const isGood = (id === "first") === i < change
      return (isGood ? 250 : -350) + 1_000 * random.normal()
    })
    const { picks, trades } = replayPlaybook(["first", "second"], windows, set)
    const share = (from: number, to: number, id: string | null): number =>
      picks.slice(from, to).filter((one) => one.ruleId === id).length /
      (to - from)
    expect(picks[0]?.ruleId).toBeNull()
    expect(share(10 * DAY, change, "first")).toBeGreaterThan(0.95)
    expect(share(change + 20 * DAY, 120 * DAY, "second")).toBeGreaterThan(0.95)
    expect(share(change + 20 * DAY, 120 * DAY, "first")).toBe(0)
    expect(average(trades)).toBeGreaterThan(150)
  })

  it("mostly stays out when no rule works", () => {
    const random = createRandom(12)
    const rules = Array.from({ length: 12 }, (_, i) => `rule-${i}`)
    const windows = windowsOf(
      90 * DAY,
      rules,
      () => -200 + 1_000 * random.normal()
    )
    const { picks } = replayPlaybook(rules, windows, set)
    const traded = picks.filter(({ ruleId }) => ruleId !== null).length
    expect(traded / picks.length).toBeLessThan(0.02)
  })

  it("never uses a result before it is known", () => {
    const random = createRandom(13)
    const nets = Array.from({ length: 20 * DAY }, () => 1_000 * random.normal())
    const at = 12 * DAY
    const before = windowsOf(nets.length, ["rule"], (_, i) => 200 + nets[i]!)
    const after = windowsOf(nets.length, ["rule"], (_, i) =>
      i < at ? 200 + nets[i]! : -9_000
    )
    const [a, b] = [before, after].map(
      (windows) => replayPlaybook(["rule"], windows, set).picks
    )
    // The window that closes when the next one opens is still being settled then.
    expect(b?.slice(0, at + 2)).toEqual(a?.slice(0, at + 2))
    expect(b?.slice(at + 2)).not.toEqual(a?.slice(at + 2))
  })

  it("counts a window once, however often a rule went in and out", () => {
    const [window] = windowsOf(1, ["rule"], () => 300)
    const twice = {
      ...window!,
      trades: new Map([
        [
          "rule",
          [trade("rule", START, 500), trade("rule", START + MINUTE, -100)],
        ],
      ]),
    }
    const once = replayPlaybook(
      ["rule"],
      [
        {
          ...window!,
          trades: new Map([["rule", [trade("rule", START, 200)]]]),
        },
      ],
      set
    )
    const both = replayPlaybook(["rule"], [twice], set)
    expect(both.beliefs.get("rule")).toEqual(once.beliefs.get("rule"))
    expect(both.beliefs.get("rule")?.results).toBe(1)
  })

  it("shows how the rules stood at the start of every day", () => {
    const windows = windowsOf(3 * DAY + 1, ["a", "b"], () => 0)
    const { days } = replayPlaybook(["a", "b"], windows, set)
    expect(days.map(({ ts }) => (ts - START) / WINDOW)).toEqual([
      0,
      DAY,
      2 * DAY,
      3 * DAY,
    ])
    expect(days[3]?.standings.map(({ results }) => results)).toEqual([
      3 * DAY - 1,
      3 * DAY - 1,
    ])
  })

  it("picks the same live, a window at a time, as in a replay of everything", () => {
    const random = createRandom(14)
    const rules = ["a", "b"]
    const windows = windowsOf(30 * DAY, rules, (id) =>
      id === "a" ? 250 + 1_000 * random.normal() : -200
    ).map((window, i) =>
      i % 3 === 0 ? { ...window, trades: new Map() } : window
    )
    const { picks, beliefs } = replayPlaybook(rules, windows, set)
    expect(picks.some(({ ruleId }) => ruleId === "a")).toBe(true)

    let memory = newMemory(rules, set)
    windows.forEach((window, i) => {
      // The bot asks when the window opens, the job adds it once it is over.
      const { ruleId, share } = pickFor(
        memory,
        set,
        window.openTs,
        window.expectedMove
      )
      expect({ ts: window.openTs, ruleId, share }).toEqual(picks[i])
      const step = follow(memory, window, set)
      expect(step.choice.ruleId).toBe(ruleId)
      memory = step.memory
    })
    expect(memory.news.length).toBeGreaterThan(0)
    expect(beliefs.get("b")?.results).toBe(20 * DAY)
  })

  it("sends a rule in only in the market it is good at", () => {
    const random = createRandom(15)
    const wild = (i: number): boolean => i % (2 * DAY) >= DAY
    const windows = windowsOf(
      120 * DAY,
      ["rule"],
      (_, i) => (wild(i) ? 300 : -500) + 1_000 * random.normal()
    ).map((window, i) => ({ ...window, expectedMove: wild(i) ? 0.004 : 0.002 }))
    const { picks } = replayPlaybook(["rule"], windows, set)
    const late = picks.slice(60 * DAY)
    const traded = late.filter(({ ruleId }) => ruleId !== null)
    const inWild = traded.filter(({ ts }) => wild((ts - START) / WINDOW))
    expect(traded.length).toBeGreaterThan(0.45 * late.length)
    expect(inWild.length / traded.length).toBeGreaterThan(0.98)
  })
})
