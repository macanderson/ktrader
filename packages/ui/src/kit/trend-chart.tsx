"use client"

import { CENT } from "@ktrader/core/units"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { ChartTable, Crosshair, Dot, Legend, Plot } from "@ktrader/ui/kit/plot"
import type { TrendWeek } from "@ktrader/ui/kit/trend"
import { pad, scale, ticks } from "@ktrader/ui/lib/chart"
import { dayOfYear, signedCents } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

/** What the line of a bot is drawn with. A filled and an empty dot, so that nobody needs the colour. */
const DOTS = {
  paper: "size-2.5 border-2 border-foreground bg-background",
  real: "size-2.5 bg-foreground",
} as const

export interface TrendOfBot {
  side: keyof typeof DOTS
  /** "Paper", "Real money". */
  label: string
  /** The same weeks as those of the test. */
  weeks: readonly TrendWeek[]
}

/** The part of its week that a bar covers. */
const COVERS = 0.64

const ended = ({ last }: TrendWeek): string =>
  dayOfYear(Date.parse(`${last}T17:00:00Z`))

const madeIn = (week: TrendWeek | undefined): string =>
  week && week.trades > 0 ? signedCents(week.net) : "–"

/** Whole cents where they tell the lines of the grid apart. */
const grid = (low: number, high: number) => {
  const values = ticks(low, high)
  const isWhole = values.every((value) => value % CENT === 0)
  return values.map((value) => ({
    value,
    label: value === 0 ? "0¢" : signedCents(value, isWhole ? 0 : 1),
  }))
}

interface Made {
  trades: number
  net: number
}

/**
 * What one contract made in each of the last weeks, after fees: the test as bars, each bot
 * as dots. Two lines draw what `trendOf` compares: the average of the last weeks and that of
 * the weeks before them, so one look says whether the strategy got better.
 */
export function TrendChart({
  weeks,
  trend,
  newest,
  bots,
  label,
  className,
}: {
  /** The test, the oldest week first. Null for a strategy that only bots have traded. */
  weeks: readonly TrendWeek[] | null
  /** The averages of the last `newest` weeks and of those before them. */
  trend: { recent: Made; before: Made } | null
  newest: number
  bots: readonly TrendOfBot[]
  /** What the chart is about, for screen readers. */
  label: string
  className?: string
}) {
  const known = [...(weeks ? [weeks] : []), ...bots.map((one) => one.weeks)]
  const traded = known.flat().filter(({ trades }) => trades > 0)
  const nets = traded.map(({ net }) => net)
  const [lowest, highest] = [Math.min(0, ...nets), Math.max(0, ...nets)]
  const [low, high] = lowest === highest ? [-CENT, CENT] : pad(lowest, highest)
  const y = scale(high, low)
  const days = known[0]
  const count = days?.length ?? 0
  const width = 100 / count
  const middleOf = (at: number): number => (at + 0.5) * width
  const reading = useReading(
    Array.from({ length: count }, (_, at) => middleOf(at))
  )
  if (!days || traded.length === 0) return null
  const at = reading.index ?? count - 1
  const read = [
    ...(weeks ? [{ label: "Test", week: weeks[at] }] : []),
    ...bots.map((one) => ({ label: one.label, week: one.weeks[at] })),
  ]
  const week = days[at]
  const sides = trend && [
    { made: trend.before, from: 0, to: count - newest },
    { made: trend.recent, from: count - newest, to: count },
  ]
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-3 flex flex-wrap items-end gap-x-6 gap-y-1">
        {read.map(({ label: name, week: one }) => (
          <span key={name} className="grid">
            <span className="text-xs text-muted-foreground">{name}</span>
            <span
              className={cn(
                "text-xl display",
                DIRECTION_TEXT[directionOf(one?.trades ? one.net : 0)]
              )}
            >
              {madeIn(one)}
            </span>
            <span className="text-2xs text-muted-foreground tabular-nums">
              {one?.trades ?? 0} {one?.trades === 1 ? "trade" : "trades"}
            </span>
          </span>
        ))}
        <span className="ml-auto text-xs text-muted-foreground">
          Week to {week && ended(week)}
        </span>
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label={`${label}, one week at a time`}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={at}
        aria-valuetext={`Week to ${week && ended(week)}: ${read
          .map(({ label: name, week: one }) =>
            one && one.trades > 0
              ? `${name} ${madeIn(one)} a contract`
              : `${name} no trades`
          )
          .join(", ")}`}
        rows={grid(low, high).map(({ value, label: name }) => ({
          at: y(value),
          label: name,
        }))}
        columns={[0, count - newest, count - 1].flatMap((one) => {
          const there = days[one]
          return there ? [{ at: middleOf(one), label: ended(there) }] : []
        })}
        marks={
          <>
            {reading.index !== null && <Crosshair at={middleOf(at)} />}
            {weeks?.map((one, index) => (
              <Bar
                key={one.last}
                week={one}
                middle={middleOf(index)}
                width={width * COVERS}
                isPale={index < count - newest}
                y={y}
              />
            ))}
            {sides?.map(
              ({ made: { trades, net }, from, to }) =>
                trades > 0 && (
                  <span
                    key={from}
                    aria-hidden="true"
                    className="pointer-events-none absolute h-0.5 -translate-y-1/2 bg-foreground"
                    style={{
                      left: `${from * width + 1}%`,
                      width: `${(to - from) * width - 2}%`,
                      top: `${y(net)}%`,
                    }}
                  />
                )
            )}
            {bots.map(({ side, weeks: its }) =>
              its.map(
                ({ last, trades, net }, index) =>
                  trades > 0 && (
                    <Dot
                      key={`${side} ${last}`}
                      x={middleOf(index)}
                      y={y(net)}
                      className={DOTS[side]}
                    />
                  )
              )
            )}
          </>
        }
      >
        <path
          d={`M0 ${y(0)}H100`}
          vectorEffect="non-scaling-stroke"
          className="fill-none stroke-faint"
        />
      </Plot>
      <Legend
        className="mt-3"
        items={[
          ...(weeks
            ? [
                {
                  label: "Test, week by week",
                  mark: (
                    <span className="flex items-end gap-px">
                      <span className="h-3 w-1.5 rounded-t-xs bg-up-mark" />
                      <span className="h-2 w-1.5 rounded-b-xs bg-down-mark" />
                    </span>
                  ),
                },
                {
                  label: `Average of the last ${newest} weeks, and of the ${count - newest} before`,
                  mark: <span className="h-0.5 w-4 bg-foreground" />,
                },
              ]
            : []),
          ...bots.map(({ side, label: name }) => ({
            label: name,
            mark: <span className={cn("rounded-full", DOTS[side])} />,
          })),
        ]}
      />
      <ChartTable
        caption={label}
        head={[
          "Week to",
          ...read.flatMap((one) => [one.label, `${one.label}: trades`]),
        ]}
        rows={days.map((one, index) => [
          ended(one),
          ...known.flatMap((its) => [
            madeIn(its[index]),
            String(its[index]?.trades ?? 0),
          ]),
        ])}
      />
    </figure>
  )
}

/** One week of the test, from the line of zero up or down. */
function Bar({
  week: { trades, net },
  middle,
  width,
  isPale,
  y,
}: {
  week: TrendWeek
  middle: number
  width: number
  /** One of the weeks that the newest are held against. */
  isPale: boolean
  y: (value: number) => number
}) {
  if (trades === 0) return null
  const [top, bottom] = [y(Math.max(net, 0)), y(Math.min(net, 0))]
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute min-h-0.5",
        net >= 0 ? "rounded-t-sm bg-up-mark" : "rounded-b-sm bg-down-mark",
        isPale && "opacity-40"
      )}
      style={{
        left: `${middle - width / 2}%`,
        width: `${width}%`,
        top: `${top}%`,
        height: `${bottom - top}%`,
      }}
    />
  )
}
