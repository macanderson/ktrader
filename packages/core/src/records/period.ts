/**
 * What a bot's trades made between two days: which trades belong to the period, what
 * each day made, and the largest fall on the way.
 *
 * A trade belongs to the New York day of its last fill, as in `tallyDays` of the
 * simulator, so a day here is the same day as on every page. A market has one day, also
 * when several runs or strategies bought there. So the parts of a period
 * (`strategy/traded-parts.ts`) add up to the whole.
 */
import { newYorkDay } from "../time"
import type { Micros } from "../units"
import type { BotTrade, TradeTally } from "./bot-trades"

/** Days as "2026-12-30", both inside the period. Null is no end on that side. */
export interface Period {
  from: string | null
  to: string | null
}

export interface PeriodDay {
  day: string
  /** Trades with a result. */
  trades: number
  wins: number
  losses: number
  /** Trades without a result yet. They are in no other number here. */
  waiting: number
  /** What the contracts cost, without fees. */
  paid: Micros
  fees: Micros
  /** After fees. */
  net: Micros
  /** `net` of the period up to the end of this day. */
  soFar: Micros
}

export interface Fall {
  /** Above zero. */
  amount: Micros
  /** The last fill of the trade at the top. Null when the period began with the fall. */
  fromTs: number | null
  /** The last fill of the trade at the bottom. */
  toTs: number
}

/** Whether a text is a day of the calendar: "2026-02-31" is not. */
export function isDay(text: string): boolean {
  const ts = Date.parse(`${text}T00:00:00Z`)
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(text) &&
    !Number.isNaN(ts) &&
    new Date(ts).toISOString().startsWith(text)
  )
}

/** The tallies of every market whose last fill was in the period. */
export function talliesOfPeriod<T extends TradeTally>(
  tallies: readonly T[],
  { from, to }: Period
): T[] {
  const last = new Map<string, number>()
  for (const { ticker, ts } of tallies)
    last.set(ticker, Math.max(last.get(ticker) ?? ts, ts))
  return tallies.filter(({ ticker, ts }) => {
    const day = newYorkDay(last.get(ticker) ?? ts)
    return (from === null || day >= from) && (to === null || day <= to)
  })
}

/** Every day with a trade, the first day first. */
export function periodDays(trades: readonly BotTrade[]): PeriodDay[] {
  const days = new Map<string, Omit<PeriodDay, "soFar">>()
  for (const { ts, pnl, paid, fees } of trades) {
    const day = newYorkDay(ts)
    const one = days.get(day) ?? {
      ...{ day, trades: 0, wins: 0, losses: 0, waiting: 0 },
      ...{ paid: 0, fees: 0, net: 0 },
    }
    days.set(day, one)
    if (pnl === null) {
      one.waiting += 1
      continue
    }
    one.trades += 1
    if (pnl > 0) one.wins += 1
    if (pnl < 0) one.losses += 1
    one.paid += paid
    one.fees += fees
    one.net += pnl
  }
  let soFar = 0
  return [...days.values()]
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .map((one) => ({ ...one, soFar: (soFar += one.net) }))
}

/**
 * The most that the profit of these trades fell from a high of its own, trade by trade in
 * the order of their last fills. It starts at nothing. Null when it never fell.
 */
export function largestFall(trades: readonly BotTrade[]): Fall | null {
  let made = 0
  let top: { made: Micros; ts: number | null } = { made: 0, ts: null }
  let largest: Fall | null = null
  for (const { ts, pnl } of [...trades].sort((a, b) => a.ts - b.ts)) {
    if (pnl === null) continue
    made += pnl
    if (made >= top.made) top = { made, ts }
    else if (top.made - made > (largest?.amount ?? 0))
      largest = { amount: top.made - made, fromTs: top.ts, toTs: ts }
  }
  return largest
}
