/** What `Trend` says in words for the person. Pure: `trend.tsx` shows it. */
import { COMPARE_DAYS, COMPARE_TRADES } from "@ktrader/core/strategy/compare"
import {
  NEW_WEEKS,
  type Trend,
  TREND_WEEKS,
  type TrendWeek,
} from "@ktrader/core/strategy/trend"
import type { TrendOfBot } from "@ktrader/ui/kit/trend-chart"
import { signedCents } from "@ktrader/ui/lib/format"

import { SIDES } from "@/app/bot/side"
import type { OnCoin } from "@/app/strategies/load"

const LAST = `the last ${NEW_WEEKS} weeks`
const BEFORE = `the ${TREND_WEEKS - NEW_WEEKS} weeks before`

/** Both averages in one sentence: "+6.9¢ a contract in the last 4 weeks, +3.1¢ in the 8 weeks before." */
export function trendWords({ kind, recent, before }: Trend): string {
  const made = ({ trades, net }: Trend["recent"]): string =>
    trades === 0 ? "no trades" : signedCents(net)
  const both = `${made(recent)}${recent.trades === 0 ? "" : " a contract"} in ${LAST}, ${made(before)} in ${BEFORE}.`
  if (kind === "too_early")
    return `${both} It takes ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days in each to say more.`
  if (kind === "steady")
    return `${both} That is within what chance alone can do.`
  return both
}

const hasTrades = (weeks: readonly TrendWeek[]): boolean =>
  weeks.some(({ trades }) => trades > 0)

/** One contract type of the chart: its test, and the bots that traded there. */
export interface TrendOn {
  series: string
  name: string
  weeks: readonly TrendWeek[] | null
  trend: Trend | null
  bots: TrendOfBot[]
}

/** The contract types that a strategy has a chart for: those with a trade in the last weeks. */
export const trendsOf = (coins: readonly OnCoin[]): TrendOn[] =>
  coins.flatMap(({ series, name, followed, traded }) => {
    const bots = SIDES.flatMap(({ value: side, label }) => {
      const weeks = traded[side]?.weeks ?? []
      return hasTrades(weeks) ? [{ side, label, weeks }] : []
    })
    const weeks = followed && hasTrades(followed.weeks) ? followed.weeks : null
    return weeks === null && bots.length === 0
      ? []
      : [{ series, name, weeks, trend: followed?.trend ?? null, bots }]
  })
