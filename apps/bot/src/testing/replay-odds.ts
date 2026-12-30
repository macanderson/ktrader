/**
 * The live engine with the odds of finished markets. Prices, their age, the index and
 * its age are judged by the real engine. Only the two numbers that say how likely YES
 * is come from the bars, and they are combined the way the backtest combines them. So a
 * difference between the bot and the backtest is one of trading and not of pricing.
 */
import type { MarketBars } from "@ktrader/core"
import { impliedOdds, PRICE_ONE } from "@ktrader/core"
import { combine, trustOn } from "@ktrader/core/learning/trust"
import type { Night } from "@ktrader/core/learning/trust"
import { createEngine } from "@ktrader/core/live/engine"
import type { Engine } from "@ktrader/core/live/engine"
import type { Tails } from "@ktrader/core/pricing/fair-value"
import { marketsWith } from "@ktrader/core/pricing/nightly"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { withWindowTails } from "@ktrader/core/sim/ladder-hour"

import { DAY, MINUTE } from "./replay-markets"

/** A little more than the day of minutes that the engine needs before it has odds at all. */
const MINUTES_BEFORE = 1_500

/**
 * Our odds at one moment, as a price, and 0 where there are none. They hold until the
 * next bar ends, as in a backtest, or go there in a straight line. A rule that may buy
 * between two bars needs the line where the price moves too: a price that moves away
 * from odds that stand still would look like an edge.
 */
function oddsAt(
  { odds, openTs, stepMs }: MarketBars,
  at: number,
  between: "hold" | "line"
): number {
  const passed = (at - openTs) / stepMs - 1
  const bar = Math.floor(passed)
  const [from, to] = [odds[bar] ?? 0, odds[bar + 1] ?? 0]
  return between === "hold" || from === 0 || to === 0
    ? from
    : from + (to - from) * (passed - bar)
}

/** How far to trust our odds on a market, by the numbers that a strategy asks for. */
export type NightsOf = (ticker: string, numbers: Numbers) => readonly Night[]

/** @param between What our odds do between two bars. */
export function engineWithOdds(
  markets: readonly MarketBars[],
  nightsOf: NightsOf,
  now: number,
  between: "hold" | "line" = "hold"
): Pick<Engine, "push" | "view"> {
  /** Odds are saved with the tails of their own kind of contract. Whoever asks for those of the window gets them, and nobody else. */
  const withTails = (market: MarketBars, tails?: Tails): MarketBars =>
    tails === "window" && market.kind === "above"
      ? { ...market, odds: withWindowTails(market.odds) }
      : market
  const byTicker = (numbers: Numbers, tails?: Tails) =>
    new Map(
      marketsWith(numbers, markets).map((one) => [
        one.ticker,
        withTails(one, tails),
      ])
    )
  const saved = {
    ...{ fixed: byTicker(undefined), nightly: byTicker("nightly") },
    windowTails: {
      fixed: byTicker(undefined, "window"),
      nightly: byTicker("nightly", "window"),
    },
  }
  const minute = Math.floor(now / MINUTE) * MINUTE
  const price = markets[0]?.floorStrike ?? 50_000
  // One replay is about one coin. An engine of another coin has no odds for these markets.
  const coin = markets[0]?.coin
  const engine = createEngine({
    ...(coin !== undefined && { coin }),
    closes: Array.from({ length: MINUTES_BEFORE }, (_, i) => ({
      ts: minute - (MINUTES_BEFORE - 1 - i) * MINUTE,
      close: price * (i % 2 === 0 ? 1 : 1.0005),
    })),
    learned: {},
    events: [],
    settings: { bankroll: 1_000_000_000, risk: "standard" },
  })
  return {
    push: (event) => {
      engine.push(event)
    },
    view(ticker, at, numbers, tails) {
      const seen = engine.view(ticker, at, numbers, tails)
      const odds = tails === "window" ? saved.windowTails : saved
      const market =
        odds[numbers === "nightly" ? "nightly" : "fixed"].get(ticker)
      if (!seen || !market) return seen
      const price = oddsAt(market, at, between)
      // Where the real engine has no odds, because the index is silent for example, there are none here either.
      const model =
        seen.model === null || price === 0 ? null : price / PRICE_ONE
      const implied = impliedOdds(seen)
      return {
        ...seen,
        // The day of this moment has its night: without one a strategy that asks for it gets no odds.
        nightTs: numbers === "nightly" ? Math.floor(at / DAY) * DAY : null,
        lastWindowSd: market.lastWindowSd,
        model,
        blended:
          model === null || implied === null || seen.blended === null
            ? null
            : combine(
                trustOn(nightsOf(ticker, numbers), market.openTs),
                market,
                at,
                model,
                implied
              ).odds,
      }
    },
  }
}
