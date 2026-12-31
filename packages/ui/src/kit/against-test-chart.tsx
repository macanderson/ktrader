"use client"

import { DOLLAR } from "@ktrader/core/units"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { ChartTable, Crosshair, Dot, Plot } from "@ktrader/ui/kit/plot"
import { linePath, pad, scale, thin, ticks } from "@ktrader/ui/lib/chart"
import {
  dayOfYear,
  signedCompactDollars,
  signedDollars,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

/** More points than this only repeat pixels. */
const MOST_POINTS = 400

export interface AgainstTestPoint {
  /** A moment of the day that the sums end with. */
  ts: number
  /** What the bot made up to then, in micro-dollars. */
  made: number
  /** What the tests had promised for the same trades. */
  promised: number
}

const LINES = [
  { key: "made", label: "Made", stroke: "stroke-foreground", dash: "" },
  {
    key: "promised",
    label: "Its tests promised",
    stroke: "stroke-muted-foreground",
    dash: "[stroke-dasharray:6_4]",
  },
] as const

/** The amounts beside the plot. A curve of a few dollars needs its cents, or two lines get the same label. */
function amounts(low: number, high: number) {
  const values = ticks(low, high)
  const isWhole = values.every((value) => value % DOLLAR === 0)
  return values.map((value) => ({
    value,
    label:
      value === 0
        ? "$0"
        : isWhole
          ? signedCompactDollars(value).replace(/\.?0+(?=[KM])/, "")
          : signedDollars(value),
  }))
}

/**
 * What was made over time beside what the tests had promised for the same trades: the gap
 * between the two lines is what live trading adds or takes. The whole line is what
 * happened, the dashed one what was expected.
 */
export function AgainstTestChart({
  points,
  label,
  className,
}: {
  /** One for each day, oldest first. */
  points: readonly AgainstTestPoint[]
  /** What the lines are about, for screen readers: "Paper money". */
  label: string
  className?: string
}) {
  const kept = thin(points, MOST_POINTS, ({ made }) => made)
  const [first, last] = [kept[0], kept.at(-1)]
  const values = kept.flatMap(({ made, promised }) => [made, promised])
  const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)]
  const [low, high] =
    lowest === highest ? [-DOLLAR, DOLLAR] : pad(lowest, highest)
  const x = scale(first?.ts ?? 0, last?.ts ?? 0)
  const y = scale(high, low)
  const reading = useReading(kept.map(({ ts }) => x(ts)))
  if (!first || !last) return null
  const at = reading.index ?? kept.length - 1
  const shown = kept[at] ?? last
  const middle = first.ts + (last.ts - first.ts) / 2
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-3 flex flex-wrap items-end gap-x-6 gap-y-1">
        {LINES.map(({ key, label: name, stroke, dash }) => (
          <span key={key} className="grid">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <svg aria-hidden="true" viewBox="0 0 16 2" className="h-0.5 w-4">
                <path
                  d="M0 1H16"
                  strokeWidth={2}
                  className={cn(stroke, dash && "[stroke-dasharray:4_2]")}
                />
              </svg>
              {name}
            </span>
            <span
              className={cn(
                "text-xl display",
                key === "made" && DIRECTION_TEXT[directionOf(shown.made)]
              )}
            >
              {signedDollars(shown[key])}
            </span>
          </span>
        ))}
        <span className="ml-auto text-xs text-muted-foreground">
          {dayOfYear(shown.ts)}
        </span>
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label={`${label}, one day at a time`}
        aria-valuemin={0}
        aria-valuemax={kept.length - 1}
        aria-valuenow={at}
        aria-valuetext={`${dayOfYear(shown.ts)}: made ${signedDollars(shown.made)}, the tests promised ${signedDollars(shown.promised)}`}
        rows={amounts(low, high).map(({ value, label }) => ({
          at: y(value),
          label,
        }))}
        columns={[...new Set([first.ts, middle, last.ts])].map((ts) => ({
          at: x(ts),
          label: dayOfYear(ts),
        }))}
        marks={
          <>
            {reading.index !== null && <Crosshair at={x(shown.ts)} />}
            {/* One day alone has no line to show it. */}
            {(reading.index !== null || kept.length === 1) && (
              <>
                <Dot
                  x={x(shown.ts)}
                  y={y(shown.promised)}
                  className="bg-muted-foreground"
                />
                <Dot
                  x={x(shown.ts)}
                  y={y(shown.made)}
                  className="bg-foreground"
                />
              </>
            )}
          </>
        }
      >
        <path
          d={`M0 ${y(0)}H100`}
          vectorEffect="non-scaling-stroke"
          className="fill-none stroke-faint"
        />
        {[...LINES].reverse().map(({ key, stroke, dash }) => (
          <path
            key={key}
            d={linePath(kept.map((point) => [x(point.ts), y(point[key])]))}
            vectorEffect="non-scaling-stroke"
            strokeWidth={2}
            className={cn("fill-none", stroke, dash)}
          />
        ))}
      </Plot>
      <ChartTable
        caption={label}
        head={["Day", "Made", "Its tests promised", "Difference"]}
        rows={kept.map(({ ts, made, promised }) => [
          dayOfYear(ts),
          signedDollars(made),
          signedDollars(promised),
          signedDollars(made - promised),
        ])}
      />
    </figure>
  )
}
