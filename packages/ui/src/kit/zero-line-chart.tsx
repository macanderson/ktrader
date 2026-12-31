"use client"

import * as React from "react"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import {
  DIRECTION_TEXT,
  DirectionMark,
  directionOf,
} from "@ktrader/ui/kit/direction"
import { ChartTable, Crosshair, Dot, Plot } from "@ktrader/ui/kit/plot"
import {
  areaPath,
  linePath,
  pad,
  type Point,
  scale,
  thin,
} from "@ktrader/ui/lib/chart"
import { cn } from "@ktrader/ui/lib/utils"

/** More points than this only repeat pixels. */
const MOST_POINTS = 400

/** More rows than this nobody reads. */
const MOST_ROWS = 60

export interface TimeValue {
  ts: number
  value: number
}

const valueOf = ({ value }: TimeValue): number => value

/**
 * One value over time against zero: above the dashed line something was won, below
 * it lost. The frame of `EquityChart` and `EdgeChart`, which bring the words.
 */
export function ZeroLineChart<P extends TimeValue>({
  lines,
  label,
  unit,
  flat,
  grid,
  say,
  when,
  mark,
  table,
  className,
}: {
  /** Oldest first, one line for each stretch. Nothing is drawn between two stretches. */
  lines: readonly (readonly P[])[]
  /** What the line is, for screen readers. */
  label: string
  /** What the number above the plot counts for: "a contract". */
  unit?: string
  /** How far the scale goes each way while every value is zero. */
  flat: number
  /** The lines of the grid between two values, and what stands beside them. */
  grid: (low: number, high: number) => { value: number; label: string }[]
  /** A value as the reader sees it. */
  say: (value: number) => string
  /** A moment in words, and the shorter form for below the plot. */
  when: (ts: number) => string
  mark: (ts: number) => string
  /** The numbers behind the line, one click away. Null where a table stands next to the chart. */
  table: {
    caption: string
    head: string[]
    rowOf: (point: P) => string[]
  } | null
  className?: string
}) {
  const id = React.useId()
  const kept = lines.map((line) => thin(line, MOST_POINTS, valueOf))
  const points = kept.flat()
  const first = points[0]
  const last = points.at(-1)
  const values = points.map(valueOf)
  const lowest = Math.min(0, ...values)
  const highest = Math.max(0, ...values)
  // While nothing is won or lost there is nothing to measure, so any scale will do.
  const [low, high] = lowest === highest ? [-flat, flat] : pad(lowest, highest)
  const x = scale(first?.ts ?? 0, last?.ts ?? 0)
  const y = scale(high, low)
  const reading = useReading(points.map(({ ts }) => x(ts)))
  if (!first || !last) return null

  const drawn = kept.map((line) =>
    line.map(({ ts, value }): Point => [x(ts), y(value)])
  )
  const zero = y(0)
  const path = drawn.map((line) => linePath(line)).join("")
  const area = drawn.map((line) => areaPath(line, zero)).join("")
  // A stretch of one point has no line to show it.
  const lone = kept.flatMap((line) => (line.length === 1 ? line : []))

  const at = reading.index ?? points.length - 1
  const shown = points[at] ?? last
  const text = say(shown.value)
  // A value that rounds to nothing is no win and no loss.
  const direction = /[1-9]/.test(text) ? directionOf(shown.value) : "flat"
  const number = (
    <span className={cn("text-2xl display", DIRECTION_TEXT[direction])}>
      {/* What an account was worth has no sign, and colour is never the only one. */}
      {!/^[+−]/.test(text) && (
        <DirectionMark
          direction={direction}
          className="mr-1.5 inline-block align-middle"
        />
      )}
      {text}
    </span>
  )
  const middle = first.ts + (last.ts - first.ts) / 2
  // The start, the middle and the end, which are one and the same for a single point.
  const times = [...new Set([first.ts, middle, last.ts])]
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-3 flex items-baseline justify-between gap-4">
        {unit ? (
          <span className="flex items-baseline gap-1.5">
            {number}
            <span className="text-ui text-muted-foreground">{unit}</span>
          </span>
        ) : (
          number
        )}
        <span className="text-xs text-muted-foreground">{when(shown.ts)}</span>
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label={`${label}, one point at a time`}
        aria-valuemin={0}
        aria-valuemax={points.length - 1}
        aria-valuenow={at}
        aria-valuetext={`${when(shown.ts)}: ${text}${unit ? ` ${unit}` : ""}`}
        rows={grid(low, high).map(({ value, label }) => ({
          at: y(value),
          label,
        }))}
        columns={times.map((ts) => ({ at: x(ts), label: mark(ts) }))}
        marks={
          <>
            {reading.index !== null && <Crosshair at={x(shown.ts)} />}
            {[...new Set(reading.index === null ? lone : [...lone, shown])].map(
              ({ ts, value }) => (
                <Dot
                  key={ts}
                  x={x(ts)}
                  y={y(value)}
                  className="bg-foreground"
                />
              )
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
        <path d={area} clipPath={`url(#${id}-won)`} className="fill-up-wash" />
        <path
          d={area}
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
            d={path}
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
          caption={table.caption}
          head={table.head}
          rows={thin(lines.flat(), MOST_ROWS, valueOf).map(table.rowOf)}
        />
      )}
    </figure>
  )
}
