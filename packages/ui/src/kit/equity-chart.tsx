"use client"

import { DOLLAR } from "@ktrader/core/units"
import * as React from "react"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { ChartTable, Crosshair, Dot, Plot } from "@ktrader/ui/kit/plot"
import {
  areaPath,
  linePath,
  pad,
  type Point,
  scale,
  thin,
  ticks,
} from "@ktrader/ui/lib/chart"
import type { EquityPoint } from "@ktrader/ui/lib/contract"
import {
  dayOfYear,
  dollars,
  fullDate,
  signedCompactDollars,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const DAY = 86_400_000

/** From here on the same day of the year can come up twice. */
const LONG = 330 * DAY

/** More points than this only repeat pixels. */
const MOST_POINTS = 400

/** The lines are at round amounts, so "$5.00K" says no more than "$5K". */
const roundDollars = (amount: number): string =>
  signedCompactDollars(amount).replace(/\.?0+(?=[KM])/, "")

/**
 * The amounts beside the plot. A curve of a few dollars needs its cents, or two lines get the same label.
 * With a `start` they say what the account was worth, which carries no sign.
 */
function amounts(low: number, high: number, start: number | undefined) {
  const from = start ?? 0
  const values = ticks(low + from, high + from)
  const whole = values.every((value) => value % DOLLAR === 0)
  const text = whole ? roundDollars : signedDollars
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
  const day = span < LONG ? dayOfYear : fullDate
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
  className?: string
}) {
  const id = React.useId()
  const kept = thin(points, MOST_POINTS, (point) => point.pnl)
  const first = kept[0]
  const last = kept.at(-1)
  const values = kept.map((point) => point.pnl)
  const lowest = Math.min(0, ...values)
  const highest = Math.max(0, ...values)
  // While nothing is won or lost there is nothing to measure, so any scale will do.
  const [low, high] =
    lowest === highest ? [-DOLLAR, DOLLAR] : pad(lowest, highest)
  const x = scale(first?.ts ?? 0, last?.ts ?? 0)
  const y = scale(high, low)
  const line: Point[] = kept.map((point) => [x(point.ts), y(point.pnl)])
  const reading = useReading(line.map(([at]) => at))
  if (!first || !last) return null

  const worth = (pnl: number): string =>
    start === undefined ? signedDollars(pnl) : dollars(start + pnl)
  const shown = kept[reading.index ?? kept.length - 1] ?? last
  const { when, mark } = moments(last.ts - first.ts)
  const zero = y(0)
  const middle = first.ts + (last.ts - first.ts) / 2
  // The start, the middle and the end, which are one and the same for a single point.
  const times = [...new Set([first.ts, middle, last.ts])]
  const single = kept.length === 1
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-3 flex items-baseline justify-between gap-4">
        <span
          className={cn(
            "text-2xl display",
            DIRECTION_TEXT[directionOf(shown.pnl)]
          )}
        >
          {worth(shown.pnl)}
        </span>
        <span className="text-xs text-muted-foreground">{when(shown.ts)}</span>
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label={`${label}, one point at a time`}
        aria-valuemin={0}
        aria-valuemax={kept.length - 1}
        aria-valuenow={reading.index ?? kept.length - 1}
        aria-valuetext={`${when(shown.ts)}: ${worth(shown.pnl)}`}
        rows={amounts(low, high, start).map(({ value, label }) => ({
          at: y(value),
          label,
        }))}
        columns={times.map((ts) => ({
          at: x(ts),
          label: mark(ts),
        }))}
        marks={
          <>
            {reading.index !== null && <Crosshair at={x(shown.ts)} />}
            {(reading.index !== null || single) && (
              <Dot x={x(shown.ts)} y={y(shown.pnl)} className="bg-foreground" />
            )}
          </>
        }
      >
        <clipPath id={`${id}-won`}>
          <rect x="0" y="0" width="100" height={zero} />
        </clipPath>
        <clipPath id={`${id}-lost`}>
          <rect x="0" y={zero} width="100" height={100 - zero} />
        </clipPath>
        <path
          d={areaPath(line, zero)}
          clipPath={`url(#${id}-won)`}
          className="fill-up-wash"
        />
        <path
          d={areaPath(line, zero)}
          clipPath={`url(#${id}-lost)`}
          className="fill-down-wash"
        />
        <path
          d={`M0 ${zero}H100`}
          vectorEffect="non-scaling-stroke"
          className="fill-none stroke-faint [stroke-dasharray:4_4]"
        />
        {(["won", "lost"] as const).map((part) => (
          <path
            key={part}
            d={linePath(line)}
            clipPath={`url(#${id}-${part})`}
            vectorEffect="non-scaling-stroke"
            strokeWidth={2.5}
            strokeLinejoin="miter"
            className={cn(
              "fill-none",
              part === "won" ? "stroke-up-mark" : "stroke-down-mark"
            )}
          />
        ))}
      </Plot>
      {table && (
        <ChartTable
          caption={`${label} over time`}
          head={["When", start === undefined ? "Total" : "Worth"]}
          rows={thin(points, 60, (point) => point.pnl).map((point) => [
            `${fullDate(point.ts)}, ${timeOfDay(point.ts)}`,
            worth(point.pnl),
          ])}
        />
      )}
    </figure>
  )
}
