/**
 * The numbers to watch of one bot, for each period that the dashboard offers: `pulseOf`
 * of `@ktrader/core/records/pulse` once for each, and what every day of the period made.
 * The page and `trading_overview` only pick one of them, so they never disagree.
 *
 * Pure: `tradingOf` in `model.ts` gives it the days and today.
 */
import {
  daysIn,
  lastDays,
  type Pulse,
  type PulseDay,
  type PulsePeriod,
  pulseOf,
} from "@ktrader/core/records/pulse"
import { RETURN_SPANS, type ReturnSpan } from "@ktrader/core/records/returns"
import type { Micros } from "@ktrader/core/units"

/** The periods to choose from, the shortest first. A day alone says too little to watch. */
export const PULSE_SPANS = [
  "week",
  "month",
  "all",
] as const satisfies readonly ReturnSpan[]
export type PulseSpan = (typeof PULSE_SPANS)[number]

export interface SpanPulse extends Pulse {
  /** What each day of the period made after fees: every day of it, the first day first, also those without a trade. */
  made: { day: string; value: Micros }[]
}

export type Pulses = Record<PulseSpan, SpanPulse>

/** Noon in New York, give or take an hour: a moment that every clock puts on that day. */
export const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

/** Every day of a period, the first first. */
const everyDay = (period: PulsePeriod): string[] => {
  const count = daysIn(period)
  return Array.from(
    { length: count },
    (_, at) => lastDays(period.to, count - at).from
  )
}

function spanPulse(
  days: readonly PulseDay[],
  today: string,
  span: PulseSpan
): SpanPulse {
  const count = RETURN_SPANS[span]
  const pulse = pulseOf(days, {
    from: count === null ? null : lastDays(today, count).from,
    to: today,
  })
  const made = new Map<string, Micros>()
  for (const { day, pnl } of days) made.set(day, (made.get(day) ?? 0) + pnl)
  return {
    ...pulse,
    made: everyDay(pulse.period).map((day) => ({
      day,
      value: made.get(day) ?? 0,
    })),
  }
}

/**
 * @param days The days with a trade, as `boughtDays` makes them.
 * @param today A day of New York, as "2026-12-30". Every period ends with it.
 */
export const pulsesOf = (days: readonly PulseDay[], today: string): Pulses => ({
  week: spanPulse(days, today, "week"),
  month: spanPulse(days, today, "month"),
  all: spanPulse(days, today, "all"),
})
