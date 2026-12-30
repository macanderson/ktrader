/**
 * Made-up markets for the tests that hold the bot against the backtest: Bitcoin
 * walks at random, a contract costs what its chance is worth, and odds of ours know
 * a little of the result, so that a rule finds something to buy. The same seed gives
 * the same days, and none of it is market data.
 */
import type { MarketBars } from "@ktrader/core"
import { createRandom } from "@ktrader/core/math/random"
import type { Random } from "@ktrader/core/math/random"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import { fairMarkets, OPEN } from "@ktrader/core/sim/testing"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const DAY = 24 * 60 * MINUTE
/** Midnight UTC of the day that is traded. The days before it only teach how far our odds can be trusted. */
export const TRADED_DAY = Math.floor(OPEN / DAY) * DAY
/** The trust in our odds starts after two weeks with results. */
const DAYS_BEFORE = 15

export interface Days {
  /** Every market, those of the days before included. This is what a backtest gets. */
  all: MarketBars[]
  /** The markets that are traded, the first to open first. */
  traded: MarketBars[]
}

export interface DaysOptions {
  seed: number
  /** How many of the traded day's windows there are, from midnight on. All of them unless said otherwise. */
  windows?: number
  /** How far our odds lean from the price toward the result they expect: 0.15 is a seventh of the way. */
  lean?: number
  /** How often they expect the right one. */
  right?: number
  /** `above` gives price levels that trade for an hour, 24 of them on a day. */
  kind?: "updown" | "above"
}

/** Fifteen days of markets to learn from, one after the other, and one day that is traded. */
export function madeUpDays({
  seed,
  kind = "updown",
  windows = kind === "updown" ? 96 : 24,
  lean = 0.15,
  right = 0.65,
}: DaysOptions): Days {
  /** Odds that know a little of the result. */
  const oddsOn = (market: MarketBars, random: Random): Uint16Array => {
    const isRight = random.uniform() < right
    const target = (market.result === "yes") === isRight ? 9_900 : 100
    return market.odds.map((_, bar) => {
      // The backtest has no odds at the close itself.
      if (bar === market.odds.length - 1) return 0
      const middle = ((market.bid[bar] ?? 0) + (market.ask[bar] || 10_000)) / 2
      // Now more and now less, so that one buy is seldom all that a window gives.
      const now = 2 * lean * random.uniform()
      return Math.round(middle + now * (target - middle))
    })
  }
  // The two kinds of odds know different things, so whoever reads the wrong ones buys something else.
  const [fixed, nightly] = [
    createRandom(seed + 1_000),
    createRandom(seed + 2_000),
  ]
  const bars = kind === "updown" ? 15 : 60
  const life = bars * MINUTE
  const before = (DAYS_BEFORE * DAY) / life
  const first = TRADED_DAY - DAYS_BEFORE * DAY
  const all = fairMarkets({
    seed,
    count: before + windows,
    bars,
    stepMs: MINUTE,
  }).map((market, number): MarketBars => {
    const openTs = first + number * life
    const { expectedMove, lastWindowSd } = market
    return {
      ...market,
      kind,
      openTs,
      closeTs: openTs + life,
      odds: oddsOn(market, fixed),
      nightly: { odds: oddsOn(market, nightly), expectedMove, lastWindowSd },
    }
  })
  return { all, traded: all.slice(before) }
}

export interface Hours {
  windows: Days
  /** Eight levels for each hour, each with the strike of the window that closes with it. */
  levels: Days
}

/**
 * Days for a ladder rule: the windows and the levels of the hours on one path of the price.
 * The first `hours` hours of the last day are traded, and the days before it only teach.
 */
export function madeUpHours({
  seed,
  hours = 24,
}: {
  seed: number
  hours?: number
}): Hours {
  const days = bitcoinDays({
    seed,
    days: DAYS_BEFORE + 1,
    firstDay: TRADED_DAY - DAYS_BEFORE * DAY,
    levels: 8,
  })
  const windows = days.flatMap((day) => day.windows)
  const levels = withWindowStrikes(
    days.flatMap((day) => day.hourly),
    windows
  )
  const end = TRADED_DAY + (hours / 24) * DAY
  const daysOf = (markets: readonly MarketBars[]): Days => {
    const all = markets.filter(({ closeTs }) => closeTs <= end)
    return { all, traded: all.filter(({ openTs }) => openTs >= TRADED_DAY) }
  }
  return { windows: daysOf(windows), levels: daysOf(levels) }
}
