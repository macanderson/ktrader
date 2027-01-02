"use client"

import { DOLLAR } from "@ktrader/core/units"
import type * as React from "react"

import { ZeroLineChart } from "@ktrader/ui/kit/zero-line-chart"
import { ticks } from "@ktrader/ui/lib/chart"
import type { EquityPoint } from "@ktrader/ui/lib/contract"
import {
  dayOfYear,
  dayWithin,
  dollars,
  fullDate,
  signedCompactDollars,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"

const DAY = 86_400_000

/** The lines are at round amounts, so "$5.00K" says no more than "$5K". */
const roundDollars = (amount: number): string =>
  signedCompactDollars(amount).replace(/\.?0+(?=[KM])/, "")

/** Whether `compact` drops no digit of these whole dollars: it keeps three, and four from $10K to $1M. */
function isRound(amount: number): boolean {
  const size = Math.abs(amount) / DOLLAR
  const step = size < 1e3 ? 1 : size < 1e4 ? 10 : size < 1e6 ? 100 : 1e4
  return size % step === 0
}

/**
 * The amounts beside the plot. A curve of a few dollars needs its cents, or two lines get the same label.
 * With a `start` they say what the account was worth, which carries no sign.
 */
function amounts(low: number, high: number, start: number | undefined) {
  const from = start ?? 0
  const values = ticks(low + from, high + from)
  const whole = values.every((value) => value % DOLLAR === 0)
  const text = !whole
    ? signedDollars
    : values.every(isRound)
      ? roundDollars
      : (value: number) => signedDollars(value, 0)
  return values.map((value) => ({
    value: value - from,
    label:
      value === 0
        ? "$0"
        : start === undefined
          ? text(value)
          : text(value).replace(/^\+/, ""),
  }))
}

/** A moment in words, and the shorter form for below the plot. Both say as much as it takes to tell two points apart. */
function moments(span: number) {
  if (span < 2 * DAY)
    return {
      when: (ts: number) => `${dayOfYear(ts)}, ${timeOfDay(ts)}`,
      mark: timeOfDay,
    }
  const day = dayWithin(span)
  return { when: day, mark: day }
}

/**
 * Profit after fees over time, against the line where nothing was won or lost.
 * With a `start` the same line reads as what an account was worth.
 */
export function EquityChart({
  points,
  start,
  label = "Profit after fees",
  table = true,
  isDaily = false,
  className,
}: {
  /** Oldest first. */
  points: readonly EquityPoint[]
  /** What the account began with, in micro-dollars. Every number then says what it was worth, not what was won. */
  start?: number
  /** What the line is, for screen readers. The heading above says it to everyone else. */
  label?: string
  /** Whether the numbers can be opened below. Not needed where a table stands next to the chart. */
  table?: boolean
  /** Whether each point is the end of a whole day. Its time of day then says nothing, and no label has one. */
  isDaily?: boolean
  className?: string
}): React.ReactNode {
  const worth = (pnl: number): string =>
    start === undefined ? signedDollars(pnl) : dollars(start + pnl)
  const span = (points.at(-1)?.ts ?? 0) - (points[0]?.ts ?? 0)
  const { when, mark } =
    isDaily && span < 2 * DAY
      ? { when: dayOfYear, mark: dayOfYear }
      : moments(span)
  return (
    <ZeroLineChart
      lines={[points.map(({ ts, pnl }) => ({ ts, value: pnl }))]}
      label={label}
      flat={DOLLAR}
      grid={(low, high) => amounts(low, high, start)}
      say={worth}
      when={when}
      mark={mark}
      table={
        table
          ? {
              caption: `${label} over time`,
              head: ["When", start === undefined ? "Total" : "Worth"],
              rowOf: ({ ts, value }) => [
                isDaily ? fullDate(ts) : `${fullDate(ts)}, ${timeOfDay(ts)}`,
                worth(value),
              ],
            }
          : null
      }
      className={className}
    />
  )
}
