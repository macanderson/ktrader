/**
 * The numbers to watch, each for a period and held against the period of the same length
 * right before it: whether the trading gets better, worse or stays the same. And each of
 * them day by day, for the small line beside the number.
 *
 * It counts days with trades, as `periodDays` and `boughtDays` make them, so it is the same
 * for a bot's own books and for the account at Kalshi. A day is one of New York's. A share
 * is of what the contracts cost and never of the account (`returns.ts` says why).
 *
 * `PULSE_KEYS` is the order on every page. `pulseOf` is the one function.
 */
import { CENT, CONTRACT } from "../units"
import type { Micros } from "../units"

/** One day with a trade. Trades without a result are in none of these. */
export interface PulseDay {
  /** As "2026-12-30". */
  day: string
  trades: number
  wins: number
  losses: number
  /** What the contracts cost, without fees. */
  paid: Micros
  fees: Micros
  /** After fees. */
  pnl: Micros
}

/**
 * - `profit`: after fees.
 * - `return`: profit for each dollar that the contracts cost, 0.05 is five cents.
 * - `winRate`: the share of trades that made money, 0 to 1.
 * - `trades`: how many had a result.
 * - `perTrade`: what one trade made on average, after fees.
 * - `fees`: what the exchange took.
 * - `fall`: the most that the profit fell from a high of its own, from the end of one day
 *   to the end of a later one. Above zero, and zero when it never fell.
 */
export const PULSE_KEYS = [
  "profit",
  "return",
  "winRate",
  "trades",
  "perTrade",
  "fees",
  "fall",
] as const
export type PulseKey = (typeof PULSE_KEYS)[number]

/** Which way is the good one. Null where more is neither good nor bad. */
export const PULSE_GOOD: Record<PulseKey, "more" | "less" | null> = {
  profit: "more",
  return: "more",
  winRate: "more",
  trades: null,
  perTrade: "more",
  fees: null,
  fall: "less",
}

/** One cent in micro-dollars: less of a difference does not show in "$1.23". */
const MONEY_GRAIN: Micros = CENT * CONTRACT
/** A tenth of a percent: less does not show in "61.4%". */
const SHARE_GRAIN = 0.001

/** The smallest difference that shows on a page. Two values that are no further apart are the same. */
export const PULSE_GRAIN: Record<PulseKey, number> = {
  profit: MONEY_GRAIN,
  return: SHARE_GRAIN,
  winRate: SHARE_GRAIN,
  trades: 1,
  perTrade: MONEY_GRAIN,
  fees: MONEY_GRAIN,
  fall: MONEY_GRAIN,
}

/**
 * `better` and `worse` where one way is the good one, `more` and `less` where none is.
 * Null when one of the two periods has nothing to say.
 */
export type PulseVerdict = "better" | "worse" | "same" | "more" | "less"

export interface PulseMetric {
  /** Null without a trade, for the numbers that need one. */
  value: number | null
  /** The same for the period before. Null when there is none, or it has no trade. */
  before: number | null
  /** `value` minus `before`. */
  change: number | null
  verdict: PulseVerdict | null
  /**
   * For each day of the period, the first day first: the number for the period up to the
   * end of that day. `trades` and `fees` are those of the day alone. Null before the
   * first trade, for the numbers that need one.
   */
  line: (number | null)[]
}

/** Days as "2026-12-30", both inside. */
export interface PulsePeriod {
  from: string
  to: string
}

export interface Pulse {
  period: PulsePeriod
  /** The period of the same length that ends the day before `period` begins. Null for a period that began with the first trade. */
  before: PulsePeriod | null
  metrics: Record<PulseKey, PulseMetric>
}

const DAY_MS = 86_400_000

const dayAt = (day: string, offset: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS)
    .toISOString()
    .slice(0, 10)

/** How many days a period holds. Dates, because a day in New York can have 23 or 25 hours. */
export const daysIn = ({ from, to }: PulsePeriod): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS
  ) + 1

/** The last `count` days that end with `today`. */
export const lastDays = (today: string, count: number): PulsePeriod => ({
  from: dayAt(today, 1 - count),
  to: today,
})

/** The period of the same length right before. */
export function periodBefore(period: PulsePeriod): PulsePeriod {
  const count = daysIn(period)
  return { from: dayAt(period.from, -count), to: dayAt(period.from, -1) }
}

interface Sums {
  trades: number
  wins: number
  paid: Micros
  fees: Micros
  pnl: Micros
  /** The highest that `pnl` stood at the end of a day, and the most that it fell from one. */
  top: Micros
  fall: Micros
}

const NOTHING: Sums = {
  ...{ trades: 0, wins: 0, paid: 0, fees: 0, pnl: 0 },
  ...{ top: 0, fall: 0 },
}

function withDay(sums: Sums, day: PulseDay | undefined): Sums {
  if (!day) return sums
  const pnl = sums.pnl + day.pnl
  const top = Math.max(sums.top, pnl)
  return {
    trades: sums.trades + day.trades,
    wins: sums.wins + day.wins,
    paid: sums.paid + day.paid,
    fees: sums.fees + day.fees,
    pnl,
    top,
    fall: Math.max(sums.fall, top - pnl),
  }
}

const share = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole

const valueOf = (key: PulseKey, sums: Sums): number | null => {
  switch (key) {
    case "profit":
      return sums.pnl
    case "return":
      return share(sums.pnl, sums.paid)
    case "winRate":
      return share(sums.wins, sums.trades)
    case "trades":
      return sums.trades
    case "perTrade":
      return sums.trades === 0 ? null : Math.round(sums.pnl / sums.trades)
    case "fees":
      return sums.fees
    case "fall":
      return sums.fall
  }
}

/** Every day of a period, the first first. */
function calendar({ from, to }: PulsePeriod): string[] {
  const days: string[] = []
  for (let day = from; day <= to; day = dayAt(day, 1)) days.push(day)
  return days
}

/** The sums at the end of each day of a period. */
function running(
  days: ReadonlyMap<string, PulseDay>,
  period: PulsePeriod
): Sums[] {
  let sums = NOTHING
  return calendar(period).map((day) => (sums = withDay(sums, days.get(day))))
}

function verdictOf(
  key: PulseKey,
  value: number | null,
  before: number | null
): PulseVerdict | null {
  if (value === null || before === null) return null
  const grain = PULSE_GRAIN[key]
  const steps = Math.round(value / grain) - Math.round(before / grain)
  if (steps === 0) return "same"
  const good = PULSE_GOOD[key]
  if (good === null) return steps > 0 ? "more" : "less"
  return steps > 0 === (good === "more") ? "better" : "worse"
}

/** The days of the numbers that count a day alone. */
const OF_THE_DAY: ReadonlySet<PulseKey> = new Set(["trades", "fees"])

/**
 * @param days The days with a trade, in any order. Two rows of one day are added up.
 * @param period `from` null begins with the first day that has a trade, and then nothing
 *   is held against it.
 */
export function pulseOf(
  days: readonly PulseDay[],
  { from, to }: { from: string | null; to: string }
): Pulse {
  const byDay = new Map<string, PulseDay>()
  for (const one of days) {
    const known = byDay.get(one.day)
    byDay.set(
      one.day,
      known
        ? {
            day: one.day,
            trades: known.trades + one.trades,
            wins: known.wins + one.wins,
            losses: known.losses + one.losses,
            paid: known.paid + one.paid,
            fees: known.fees + one.fees,
            pnl: known.pnl + one.pnl,
          }
        : one
    )
  }
  const first = [...byDay.keys()].filter((day) => day <= to).sort()[0]
  const period: PulsePeriod = { from: from ?? first ?? to, to }
  const before = from === null ? null : periodBefore(period)
  const now = running(byDay, period)
  const end = now.at(-1) ?? NOTHING
  const earlier = before && (running(byDay, before).at(-1) ?? NOTHING)
  const metricOf = (key: PulseKey): PulseMetric => {
    const value = valueOf(key, end)
    // A period without a trade has no profit to hold anything against. How much was traded can always be compared.
    const past =
      earlier && (OF_THE_DAY.has(key) || (earlier.trades > 0 && end.trades > 0))
        ? valueOf(key, earlier)
        : null
    return {
      value,
      before: past,
      change: value === null || past === null ? null : value - past,
      verdict: verdictOf(key, value, past),
      line: now.map((sums, at) => {
        if (!OF_THE_DAY.has(key))
          return sums.trades === 0 ? null : valueOf(key, sums)
        const last = now[at - 1] ?? NOTHING
        return key === "trades"
          ? sums.trades - last.trades
          : sums.fees - last.fees
      }),
    }
  }
  return {
    period,
    before,
    metrics: Object.fromEntries(
      PULSE_KEYS.map((key) => [key, metricOf(key)])
    ) as Record<PulseKey, PulseMetric>,
  }
}
