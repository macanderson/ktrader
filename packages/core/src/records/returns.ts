/**
 * What a bot's trades brought back, for the pages that say it in one line: today, the last
 * 7 and 30 days, and in all. And the line of its profit from day to day.
 *
 * A share is of what the contracts cost, like `returnOnPaid` in `bot-trades.ts`, and never
 * of the account. An account grows when its owner moves money in, and a paper account
 * starts again with every new one, so a share of it says nothing about the trades. For the
 * same reason paper and real money can stand side by side here, whatever the size of the
 * two accounts.
 */
import type { DayTally } from "../sim/stats"
import { newYorkDay } from "../time"
import type { Micros } from "../units"

/** How many calendar days each span holds, today among them. Null for all of them. */
export const RETURN_SPANS = { today: 1, week: 7, month: 30, all: null } as const
export type ReturnSpan = keyof typeof RETURN_SPANS

export interface Return {
  /** Trades with a result. */
  trades: number
  wins: number
  /** After fees. */
  pnl: Micros
  /** What the contracts cost, without fees. */
  paid: Micros
  /** `pnl` as a share of `paid`: 0.05 is five cents for each dollar. Null without a trade. */
  share: number | null
}

export type Returns = Record<ReturnSpan, Return>

const DAY = 86_400_000

/** The first day of a span of that many that ends with "2026-12-30". Dates, because a day in New York can have 23 or 25 hours. */
const firstOf = (last: string, count: number): string =>
  new Date(Date.parse(`${last}T00:00:00Z`) - (count - 1) * DAY)
    .toISOString()
    .slice(0, 10)

function returnOf(days: readonly DayTally[]): Return {
  const sum = { trades: 0, wins: 0, pnl: 0, paid: 0 }
  for (const { trades, wins, pnl, paid } of days) {
    sum.trades += trades
    sum.wins += wins
    sum.pnl += pnl
    sum.paid += paid
  }
  return { ...sum, share: sum.paid === 0 ? null : sum.pnl / sum.paid }
}

/**
 * @param days The days with a trade, as `boughtDays` in `strategy/compare.ts` makes them.
 * @param now Its New York day is today.
 */
export function returnsOf(days: readonly DayTally[], now: number): Returns {
  const today = newYorkDay(now)
  const over = (span: ReturnSpan): Return => {
    const count = RETURN_SPANS[span]
    const first = count === null ? "" : firstOf(today, count)
    return returnOf(days.filter(({ day }) => day >= first && day <= today))
  }
  return {
    today: over("today"),
    week: over("week"),
    month: over("month"),
    all: over("all"),
  }
}

/** The profit of all trades up to the end of each day with one, the first day first. */
export function profitByDay(
  days: readonly DayTally[]
): { day: string; pnl: Micros }[] {
  let sum = 0
  return [...days]
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .map(({ day, pnl }) => ({ day, pnl: (sum += pnl) }))
}
