import type { Rule } from "@ktrader/core"
import type { EngineInputs } from "@ktrader/core/live/engine"
import type { TradedLeg } from "@ktrader/core/plan-legs"
import { ruleWith } from "@ktrader/core/sim/testing"
import type { TradingHours } from "@ktrader/core/trading-hours"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it, vi } from "vitest"

import {
  createNewsReader,
  hoursNews,
  inputNews,
  learnedNews,
  seriesLearned,
  seriesOnNight,
} from "./inputs"

type Learned = EngineInputs["learned"][string]

const learned = (day: number): Learned => ({
  first: 1,
  day,
  before: [],
  today: [],
})

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 30, 12)
/** What was read about these series, each behind by so many hours. A market of the last day it came to taught it, unless `untaught` says how many days before that. */
const read = (behind: Record<string, number>, untaught = 0) => ({
  learned: Object.fromEntries(
    Object.keys(behind).map((series) => [series, learned(5)])
  ),
  through: Object.fromEntries(
    Object.entries(behind).map(([series, hours]) => [
      series,
      NOW - hours * HOUR,
    ])
  ),
  taughtDay: Object.fromEntries(
    Object.entries(behind).map(([series, hours]) => [
      series,
      Math.floor((NOW - hours * HOUR) / DAY) - untaught,
    ])
  ),
})

describe("what was learned", () => {
  it("is missed when its document is gone, until it is back", () => {
    const problemOf = learnedNews()
    const both = read({ A: 1, B: 1 })
    expect(problemOf(both, [], NOW)).toBe(null)
    expect(problemOf(read({ A: 1 }), [], NOW)).toContain(
      "about B is gone or damaged. The odds there fall back to Kalshi's price"
    )
    expect(problemOf(read({}), [], NOW)).toContain(
      "about A and B is gone or damaged"
    )
    expect(problemOf(both, [], NOW)).toBe(null)
  })

  it("is called old after a day and a half, until something new is learned", () => {
    const problemOf = learnedNews()
    expect(problemOf(read({ A: 1, B: 1 }), ["A"], NOW)).toBe(null)
    expect(problemOf(read({ A: 36, B: 1 }), ["A"], NOW)).toBe(null)
    const old = problemOf(read({ A: 37, B: 1 }), ["A"], NOW)
    expect(old).toBe(
      "Nothing new was learned about A since 2026-12-28 23:00 UTC. The web app's minute job does the learning, and the bot's server does it when that job is hours late. Until one of them has caught up, the bot trades on with the old weights. Look at the web app's scheduled jobs."
    )
    // The same words as long as it lasts.
    const later = { ...read({ A: 37, B: 1 }) }
    expect(problemOf(later, ["A"], NOW + HOUR)).toBe(old)
    expect(problemOf(read({ A: 0, B: 1 }), ["A"], NOW)).toBe(null)
  })

  it("is called untaught after a whole day without a market, although the learning goes on", () => {
    const problemOf = learnedNews()
    const series = "KXBTC15M"
    // The day under way may still bring one.
    expect(problemOf(read({ [series]: 1 }, 1), [series], NOW)).toBe(null)
    expect(problemOf(read({ [series]: 1 }, 2), [series], NOW)).toBe(
      "No finished market has taught anything about KXBTC15M since 2026-12-28, although its learning goes on. The bot trades on with the old weights. Either Kalshi has had no such market with trades, or ktrader can no longer read what it answers."
    )
    // Learning that has stopped is named as that, and once.
    expect(problemOf(read({ [series]: 37 }, 2), [series], NOW)).not.toContain(
      "No finished market"
    )
    expect(problemOf(read({ [series]: 1 }, 2), [], NOW)).toBe(null)
  })

  it("may be old where the bot does not trade", () => {
    expect(learnedNews()(read({ A: 1, B: 900 }), ["A"], NOW)).toBe(null)
  })

  it("is missed at the first read where the bot trades", () => {
    expect(learnedNews()(read({ B: 1 }), ["A"], NOW)).toContain(
      "about A is gone or damaged"
    )
  })

  it("is missed when there is none at all", () => {
    expect(learnedNews()(read({}), ["A"], NOW)).toContain(
      "Nothing that was learned"
    )
  })
})

describe("the series that the bot needs learning about", () => {
  const edge = { kind: "edge", minEdge: 1, odds: "blended" } as const
  const leg = (rule: Rule, ...series: string[]): TradedLeg => ({
    id: null,
    rule,
    markets: series.map((one) => ({ series: one, share: 1 })),
  })

  it("leave out ranges, because nothing is learned about them", () => {
    const legs = [
      leg(ruleWith(), "KXBTC", "KXETH15M", "KXBTC15M"),
      leg(ruleWith(), "KXBTC15M"),
    ]
    expect(seriesLearned(legs)).toEqual(["KXBTC15M", "KXETH15M"])
    expect(seriesLearned(legs, "nightly")).toEqual([])
  })

  it("are told apart by the numbers behind the odds", () => {
    const legs = [
      leg(ruleWith({ entry: edge }), "KXBTC15M"),
      leg(
        ruleWith({ entry: { ...edge, numbers: "nightly" } }),
        "KXBTC15M",
        "KXSOL15M"
      ),
    ]
    expect(seriesLearned(legs)).toEqual(["KXBTC15M"])
    expect(seriesLearned(legs, "nightly")).toEqual(["KXBTC15M", "KXSOL15M"])
  })

  it("leave out what a ladder rule trades, which needs the night alone", () => {
    const nightly = { ...edge, odds: "model", numbers: "nightly" } as const
    const legs = [
      leg(ruleWith({ market: "ladder", entry: nightly }), "KXBTCD"),
      leg(ruleWith({ market: "above", entry: edge }), "KXBTCD"),
      leg(ruleWith({ entry: nightly }), "KXBTC15M"),
    ]
    expect(seriesOnNight(legs)).toEqual(["KXBTCD"])
    expect(seriesLearned(legs, "nightly")).toEqual(["KXBTC15M"])
    expect(seriesLearned(legs)).toEqual(["KXBTCD"])
  })
})

describe("the news about an input", () => {
  it("is told once an hour while it fails, and once when it works again", () => {
    const lines: string[] = []
    const tell = inputNews((level, message) => {
      lines.push(`${level} ${message}`)
    }, "The news calendar")
    tell(null, 0)
    tell("No answer.", 60_000)
    tell("No answer.", 120_000)
    tell("No answer.", 3_660_000)
    tell(null, 3_720_000)
    tell(null, 3_780_000)
    expect(lines).toEqual([
      "warn The news calendar: No answer.",
      "warn The news calendar: No answer.",
      "info The news calendar can be read again.",
    ])
  })
})

describe("a coin's last hours", () => {
  const failed = {
    id: "bitstamp-history",
    label: "Bitstamp price history",
    okTs: null,
    error: "No answer",
  }
  /** One close a minute, `count` of them, the newest `ago` minutes before NOW. */
  const closes = (count: number, ago = 0) =>
    Array.from({ length: count }, (_, i) => ({
      ts: NOW - (ago + count - 1 - i) * 60_000,
      close: 60_000,
    }))
  const newsOf = (
    count: number,
    ago = 0,
    tradingHours: TradingHours = "always"
  ) =>
    hoursNews(
      { closes: closes(count, ago), statuses: [failed] },
      { tradingHours },
      NOW
    )

  it("are too little when the newest of a whole day is old", () => {
    expect(newsOf(1_440)).toBe(null)
    expect(newsOf(1_440, 6)).toBe(null)
    expect(newsOf(1_440, 7)).toContain("Bitstamp price history")
    expect(newsOf(1_439)).toContain("Bitstamp price history")
  })

  it("count only the minutes in which the price is made", () => {
    // Midnight to noon in New York, every day. NOW is 7 AM there.
    const mornings: TradingHours = {
      week: Array.from({ length: 7 }, () => [[0, 720] as const]),
      days: {},
    }
    expect(newsOf(2_000, 0, mornings)).toContain("Bitstamp price history")
    expect(newsOf(3_000, 0, mornings)).toBe(null)
  })
})

describe("the news calendar", () => {
  const write = (store: ReturnType<typeof memoryStore>, body: string) =>
    store.write("news/latest.json", new TextEncoder().encode(body))
  const whole = JSON.stringify({ ts: NOW, events: [], items: [], sources: [] })

  it("is no problem while it was never written", async () => {
    const hand = vi.fn()
    expect(await createNewsReader(memoryStore(), hand)()).toBe(null)
    expect(hand).not.toHaveBeenCalled()
  })

  it("says that no dates are known when it is damaged from the start", async () => {
    const store = memoryStore()
    const hand = vi.fn()
    await write(store, "not a calendar")
    expect(await createNewsReader(store, hand)()).toBe(
      "It is missing or cannot be read. No dates of news are known."
    )
    expect(hand).not.toHaveBeenCalled()
  })

  it("keeps the dates of one that is gone after it was read, and says so", async () => {
    const store = memoryStore()
    const hand = vi.fn()
    const read = createNewsReader(store, hand)
    await write(store, whole)
    expect(await read()).toBe(null)
    await store.remove(["news/latest.json"])
    expect(await read()).toBe(
      "It is missing or cannot be read. The dates read before still hold."
    )
    expect(hand.mock.calls).toEqual([[[]]])
  })
})
