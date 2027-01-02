"use client"

import type * as React from "react"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import {
  DIRECTION_TEXT,
  DirectionMark,
  directionOf,
} from "@ktrader/ui/kit/direction"
import { ChartTable, Crosshair, Plot } from "@ktrader/ui/kit/plot"
import { pad, scale, ticks } from "@ktrader/ui/lib/chart"
import { dayWithin, fullDate } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

export interface DayValue {
  /** As "2026-12-30", a day of New York. */
  day: string
  value: number
}

/** Noon of the day in New York by any clock of the year, so that it is named as that day. */
const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

/** More days than this share a bar: it would be thinner than a pixel on a phone. */
const MOST_BARS = 120

/** Adds neighbours up so that at most `most` are left. Each keeps the first day of its group. */
function grouped(days: readonly DayValue[], most: number): DayValue[] {
  const size = Math.ceil(days.length / most)
  if (size <= 1) return [...days]
  const found: DayValue[] = []
  for (let at = 0; at < days.length; at += size) {
    const group = days.slice(at, at + size)
    const [first] = group
    if (first)
      found.push({
        day: first.day,
        value: group.reduce((sum, { value }) => sum + value, 0),
      })
  }
  return found
}

/**
 * What each day made, as a bar above or below the line where nothing was won or lost.
 * Read one day with the pointer, a finger or the arrow keys. The bars are as high as the
 * money, so two days can be compared by eye, and the number above says it exactly.
 */
export function DayBars({
  days,
  label,
  flat,
  say,
  tick = say,
  className,
}: {
  /** Every day of the period, the first day first, also those that made nothing. */
  days: readonly DayValue[]
  /** What the bars are, for screen readers. The heading above says it to everyone else. */
  label: string
  /** How far the scale goes each way while every day made nothing. */
  flat: number
  /** A value as the reader sees it, with its sign. */
  say: (value: number) => string
  /** The same for the lines of the grid, where less is more. */
  tick?: (value: number) => string
  className?: string
}): React.ReactNode {
  const bars = grouped(days, MOST_BARS)
  const perBar = bars.length === 0 ? 1 : Math.ceil(days.length / bars.length)
  const values = bars.map(({ value }) => value)
  const lowest = Math.min(0, ...values)
  const highest = Math.max(0, ...values)
  const [low, high] =
    lowest === highest
      ? [-flat, flat]
      : pad(lowest, highest, 0.1).map((edge, at) =>
          // Nothing lost needs no room below the line, and nothing won none above it.
          at === 0 ? (lowest === 0 ? 0 : edge) : highest === 0 ? 0 : edge
        )
  const y = scale(high ?? flat, low ?? -flat)
  const step = bars.length === 0 ? 100 : 100 / bars.length
  const centers = bars.map((_, at) => (at + 0.5) * step)
  const reading = useReading(centers)
  const first = bars[0]
  const last = bars.at(-1)
  if (!first || !last) return null

  const at = reading.index ?? bars.length - 1
  const shown = bars[at] ?? last
  const span = noonOf(last.day) - noonOf(first.day)
  const name = dayWithin(span)
  const when = ({ day }: DayValue): string =>
    perBar === 1
      ? name(noonOf(day))
      : `${perBar} days from ${name(noonOf(day))}`
  const text = say(shown.value)
  const direction = /[1-9]/.test(text) ? directionOf(shown.value) : "flat"
  const zero = y(0)
  const middle = bars[Math.floor((bars.length - 1) / 2)] ?? first
  const marked = [...new Set([first, middle, last])]
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-3 flex items-baseline justify-between gap-4">
        <span className={cn("text-2xl display", DIRECTION_TEXT[direction])}>
          {!/^[+−]/.test(text) && (
            <DirectionMark
              direction={direction}
              className="mr-1.5 inline-block align-middle"
            />
          )}
          {text}
        </span>
        <span className="text-xs text-muted-foreground">{when(shown)}</span>
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label={`${label}, one day at a time`}
        aria-valuemin={0}
        aria-valuemax={bars.length - 1}
        aria-valuenow={at}
        aria-valuetext={`${when(shown)}: ${text}`}
        rows={ticks(low ?? -flat, high ?? flat).map((value) => ({
          at: y(value),
          label: value === 0 ? "$0" : tick(value),
        }))}
        columns={marked.map((bar) => ({
          at: (bars.indexOf(bar) + 0.5) * step,
          label: name(noonOf(bar.day)),
        }))}
        marks={
          <>
            {reading.index !== null && <Crosshair at={centers[at] ?? 50} />}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 h-px bg-faint"
              style={{ top: `${zero}%` }}
            />
            {bars.map(({ day, value }, index) => {
              if (value === 0) return null
              const top = Math.min(zero, y(value))
              // A thin bar keeps a gap of the page's own colour to its neighbours.
              const width = Math.max(step * 0.72, Math.min(step, 0.35))
              return (
                <div
                  key={day}
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute min-h-px",
                    value > 0
                      ? "rounded-t-[3px] bg-up-mark"
                      : "rounded-b-[3px] bg-down-mark",
                    reading.index !== null &&
                      reading.index !== index &&
                      "opacity-45"
                  )}
                  style={{
                    left: `${(index + 0.5) * step - width / 2}%`,
                    width: `${width}%`,
                    top: `${top}%`,
                    height: `${Math.abs(y(value) - zero)}%`,
                  }}
                />
              )
            })}
          </>
        }
      />
      <ChartTable
        caption={`${label}, day by day`}
        head={["Day", "Made"]}
        rows={[...days]
          .reverse()
          .filter(({ value }) => value !== 0)
          .slice(0, 90)
          .map(({ day, value }) => [fullDate(noonOf(day)), say(value)])}
      />
    </figure>
  )
}
