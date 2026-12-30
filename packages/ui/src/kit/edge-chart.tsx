"use client"

import { CENT, PRICE_ONE } from "@ktrader/core/units"
import type * as React from "react"

import { type TimeValue, ZeroLineChart } from "@ktrader/ui/kit/zero-line-chart"
import { stretches, ticks } from "@ktrader/ui/lib/chart"
import {
  dayWithin,
  fullDate,
  rangeEach,
  signedEachDollars,
} from "@ktrader/ui/lib/format"

const DAY = 86_400_000

/** What a contract made over the days that end with one day. */
export interface EdgeChartPoint {
  /** The same moment of each day. */
  ts: number
  /** The average per contract after fees, and how far off it can be to be 95% sure. Price units. */
  net: number
  margin: number
}

/** The amounts beside the plot, with the decimals it takes to tell two of them apart. */
function amounts(low: number, high: number) {
  const values = ticks(low, high)
  const decimals =
    [2, 3].find((places) =>
      values.every((value) => value % (PRICE_ONE / 10 ** places) === 0)
    ) ?? 4
  return values.map((value) => ({
    value,
    label: value === 0 ? "$0" : signedEachDollars(value, decimals),
  }))
}

/**
 * What a contract made over the `days` up to each day. An edge that fades comes
 * down to the dashed line, where a contract breaks even. Days without a point
 * leave a gap.
 */
export function EdgeChart({
  points,
  days,
  className,
}: {
  /** Oldest first. */
  points: readonly EdgeChartPoint[]
  /** How many days each point looks back over. */
  days: number
  className?: string
}): React.ReactNode {
  const label = `What a contract made over the ${days} days up to each day`
  const day = dayWithin((points.at(-1)?.ts ?? 0) - (points[0]?.ts ?? 0))
  return (
    <ZeroLineChart
      lines={stretches(
        points.map(({ ts, net, margin }) => ({ ts, value: net, margin })),
        DAY
      )}
      label={label}
      unit="a contract"
      flat={CENT}
      grid={amounts}
      say={(net) => signedEachDollars(net)}
      when={(ts) => `${days} days up to ${day(ts)}`}
      mark={day}
      table={{
        caption: label,
        head: [`${days} days up to`, "Profit a contract", "Most likely"],
        rowOf: ({ ts, value, margin }: TimeValue & { margin: number }) => [
          fullDate(ts),
          signedEachDollars(value),
          rangeEach(value, margin),
        ],
      }}
      className={className}
    />
  )
}
