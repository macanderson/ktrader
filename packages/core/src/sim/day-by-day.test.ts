/**
 * A backtest and its checks get their markets one day after another, so that a run over years
 * never holds more than a few days. However the markets are cut, every number has to be the one
 * that they give when all of them are at hand at once.
 */
import { describe, expect, it } from "vitest"

import { DEFAULT_ACCOUNT } from "../account"
import type { AccountSettings } from "../account"
import type { CalendarDay, MarketBars } from "../backtest"
import { DEFAULT_EDGE } from "../edge-track"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import { bitcoinDays } from "../testing/bitcoin-days"
import { CONTRACT } from "../units"
import {
  factsOf,
  joinFacts,
  problemWith,
  backtestProblem,
  runBacktest,
  startBacktest,
} from "./backtest"
import type { BacktestSetup } from "./backtest"
import { withWindowStrikes } from "./ladder-hour"
import { runChecks, startChecks } from "./robust"
import { ruleWith } from "./testing"

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 9, 5)
/** Long enough that a run has learned to trust odds (14 days) well before the lock. */
const DAYS = bitcoinDays({ seed: 5, days: 26, firstDay: FIRST, levels: 6 })
/** Odds that know a little of the result, so that the days before teach a run to trust them. */
const informed = (markets: readonly MarketBars[]): MarketBars[] =>
  markets.map((one) => ({
    ...one,
    odds: one.odds.map((odds) =>
      odds === 0
        ? 0
        : Math.min(
            9_900,
            Math.max(100, odds + (one.result === "yes" ? 2_000 : -2_000))
          )
    ),
  }))
const WINDOWS = DAYS.map(({ windows }) => informed(windows))
const LEVELS = DAYS.map(({ hourly, windows }) =>
  withWindowStrikes(informed(hourly), windows)
)

const calendar = DAYS.map((_, at): CalendarDay => {
  const from = FIRST + at * DAY
  const quietFrom = from + 13 * 3_600_000
  return {
    from: from - DAY,
    to: from + 2 * DAY,
    events: [
      {
        id: `made-up-${at}`,
        knownFrom: from,
        quietFrom,
        quietTo: quietFrom + 3_600_000,
      },
    ],
  }
})

const kelly = (offers?: AccountSettings["offers"]): AccountSettings => ({
  ...DEFAULT_ACCOUNT,
  money: {
    ...DEFAULT_ACCOUNT.money,
    sizing: { kind: "kelly", fraction: 0.5 },
    edge: { ...DEFAULT_EDGE, priorOrders: 10 },
  },
  ...(offers && { offers }),
})

const byBlend = (market: Rule["market"]): Rule =>
  ruleWith({
    market,
    entry: { kind: "edge", minEdge: 1, odds: "blended" },
  })

const CASES: [
  what: string,
  days: MarketBars[][],
  setup: Partial<BacktestSetup> & Pick<BacktestSetup, "rule">,
][] = [
  ["a rule by the price", WINDOWS, { rule: ruleWith() }],
  [
    "odds that are trusted as far as the days before allow",
    WINDOWS,
    { rule: byBlend("updown"), account: kelly() },
  ],
  [
    "hourly levels, which share the cash of an hour",
    LEVELS,
    { rule: byBlend("above"), account: kelly() },
  ],
  [
    "looks at the order book, drawn by chance",
    WINDOWS,
    {
      rule: ruleWith({ every: 60, maxEntries: 5 }),
      account: kelly({ KXBTC15M: [5 * CONTRACT, 40 * CONTRACT, CONTRACT] }),
    },
  ],
  [
    "a ladder rule",
    LEVELS,
    { rule: LADDER_ABOVE_98, account: DEFAULT_ACCOUNT },
  ],
  [
    "quiet times around news",
    WINDOWS,
    {
      rule: ruleWith({ filters: { skipNews: true } }),
      calendar,
      account: DEFAULT_ACCOUNT,
    },
  ],
  [
    "the locked days, with the open ones to learn from",
    WINDOWS,
    { rule: byBlend("updown"), locked: true, account: kelly() },
  ],
]

const setupOf = (changes: (typeof CASES)[number][2]): BacktestSetup => ({
  reaction: BOT_REACTION,
  dataset: { id: "made-up", version: "1", lockedFrom: FIRST + 20 * DAY },
  locked: false,
  tried: 3,
  ...changes,
})

/** Calls `add` for each day, with the first open of what comes after it. */
function feed(
  days: readonly MarketBars[][],
  add: (markets: MarketBars[], opensFrom: number) => void
): void {
  for (const [at, markets] of days.entries()) {
    const later = days.slice(at + 1).flat()
    add(markets, Math.min(...later.map(({ openTs }) => openTs)))
  }
}

describe("markets that come day by day", () => {
  it.each(CASES)("give the same backtest and checks: %s", (_, days, about) => {
    const setup = setupOf(about)
    const whole = { ...setup, markets: days.flat() }
    const facts = joinFacts(days.map((markets) => factsOf(setup, markets)))
    expect(facts).toEqual(factsOf(setup, whole.markets))

    const backtest = startBacktest(setup, facts)
    feed(days, backtest.add)
    const result = backtest.end()
    expect(result).toEqual(runBacktest(whole))
    expect(result.all.trades).toBeGreaterThan(20)

    const settings = { runs: 50, daysBack: [1, 3] }
    const checks = startChecks(setup, facts, settings)
    feed(days, checks.add)
    expect(checks.end()).toEqual(runChecks(whole, settings))
  })

  it("say the same of a rule that the data cannot answer", () => {
    const bare = WINDOWS.map((markets) =>
      markets.map((one) => ({ ...one, odds: new Uint16Array(one.odds.length) }))
    )
    const [first = [], ...rest] = WINDOWS
    for (const days of [bare, [...bare.slice(1), first], [first, ...rest], []])
      for (const rule of [byBlend("updown"), byBlend("above"), ruleWith()]) {
        const setup = setupOf({ rule })
        const facts = joinFacts(days.map((markets) => factsOf(setup, markets)))
        const open = days
          .flat()
          .filter(({ closeTs }) => closeTs <= setup.dataset.lockedFrom)
        for (const account of [undefined, kelly()])
          expect(problemWith(rule, facts, account)).toBe(
            backtestProblem(rule, open, account)
          )
      }
  })
})
