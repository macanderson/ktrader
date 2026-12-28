"use client"

import type { IndexTick, PathPoint } from "@ktrader/core"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { Legend } from "@ktrader/ui/kit/plot"
import {
  bitcoin,
  odds,
  signedBitcoin,
  timeOfDay,
  timeWithSeconds,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { useTheme } from "next-themes"
import * as React from "react"

import type { PriceChart as Chart } from "@/lib/price-chart"
import type { Landing } from "@/lib/price-path"

const MINUTE = 60_000

const orDash = (share: number | null) => (share === null ? "–" : odds(share))

/** Bitcoin against the strike since the window opened, with both sets of odds underneath. */
export function PriceChart({
  path,
  strike,
  openTs,
  closeTs,
  source,
  landing = null,
  className,
}: {
  /** Oldest first. */
  path: readonly PathPoint[]
  strike: number | null
  openTs: number
  closeTs: number
  source: IndexTick["source"]
  landing?: Landing | null
  className?: string
}) {
  const { resolvedTheme } = useTheme()
  const container = React.useRef<HTMLDivElement>(null)
  const chart = React.useRef<Chart | null>(null)
  const [ready, setReady] = React.useState(false)
  const [readTs, setReadTs] = React.useState<number | null>(null)

  const showLatest = React.useEffectEvent(() =>
    chart.current?.show(path, landing)
  )

  // The library is loaded on demand and drawn again for another window or theme.
  React.useEffect(() => {
    const element = container.current
    if (!element) return
    let left = false
    void import("@/lib/price-chart").then(({ createPriceChart }) => {
      if (left) return
      chart.current = createPriceChart({
        container: element,
        openTs,
        closeTs,
        strike,
        onRead: setReadTs,
      })
      showLatest()
      setReady(true)
    })
    return () => {
      left = true
      chart.current?.remove()
      chart.current = null
      // The pointer may still rest on a moment of the window that has ended.
      setReadTs(null)
    }
  }, [openTs, closeTs, strike, resolvedTheme])

  React.useEffect(() => {
    showLatest()
  }, [path, landing])

  const read =
    readTs === null ? undefined : path.find((point) => point.ts >= readTs)
  const shown = read ?? path.at(-1)
  const distance = shown && strike !== null ? shown.index - strike : null
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="flex items-baseline gap-2">
          <span className="text-ui text-muted-foreground">
            {source === "official" ? "Bitcoin index" : "Bitcoin, estimate"}
          </span>
          <span className="text-2xl display">
            {shown ? bitcoin(shown.index) : "–"}
          </span>
        </span>
        <span className="flex min-w-0 items-baseline gap-2 text-ui whitespace-nowrap">
          {distance !== null && (
            <span
              className={cn(
                "flex items-baseline gap-1.5 font-medium tabular-nums",
                DIRECTION_TEXT[directionOf(distance)]
              )}
            >
              <DirectionMark direction={directionOf(distance)} />
              {signedBitcoin(distance)}
            </span>
          )}
          {read ? (
            <span className="figure text-muted-foreground">
              at {timeWithSeconds(read.ts)}
            </span>
          ) : (
            strike !== null && (
              <span className="text-muted-foreground">
                from {bitcoin(strike)}
              </span>
            )
          )}
        </span>
      </figcaption>
      <div className="relative">
        <div
          ref={container}
          aria-hidden="true"
          className="h-64 figure sm:h-72"
        />
        {!ready && <Skeleton className="absolute inset-0 rounded-xl" />}
      </div>
      <Legend
        className="mt-2"
        items={[
          {
            label: `ktrader ${orDash(shown?.model ?? null)}`,
            mark: <span className="h-0.5 w-3.5 rounded-full bg-model-mark" />,
          },
          {
            label: `Kalshi ${orDash(shown?.market ?? null)}`,
            mark: <span className="h-0.5 w-3.5 rounded-full bg-market" />,
          },
          ...(landing
            ? [
                {
                  label: "Likely range at the close",
                  mark: (
                    <span className="h-2.5 w-3.5 rounded-[2px] border border-faint/80 bg-faint/15" />
                  ),
                },
              ]
            : []),
          {
            label: "The last minute decides",
            mark: <span className="h-2.5 w-2 bg-faint/25" />,
          },
        ]}
      />
      <p className="mt-1 text-2xs text-muted-foreground">
        <a
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noopener noreferrer"
          // The text stays small and quiet, the area to press does not.
          className="relative rounded-sm after:absolute after:-inset-x-2 after:-inset-y-1.5 hover:text-foreground hover:underline pointer-coarse:after:-inset-y-4"
        >
          Chart by TradingView
        </a>
      </p>
      <MinuteTable path={path} strike={strike} />
    </figure>
  )
}

/** The chart is a drawing, so its numbers are here for screen readers, one row per minute. */
function MinuteTable({
  path,
  strike,
}: {
  path: readonly PathPoint[]
  strike: number | null
}) {
  const rows = path.filter(
    (point, i) =>
      i === path.length - 1 ||
      Math.floor(point.ts / MINUTE) !==
        Math.floor((path[i - 1]?.ts ?? 0) / MINUTE)
  )
  return (
    // A table ignores the tiny height that hides it, so a wrapper has to do the hiding.
    <div className="sr-only">
      <table>
        <caption>
          Bitcoin by the minute
          {strike === null ? "" : `, against a target of ${bitcoin(strike)}`}
        </caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Bitcoin</th>
            <th scope="col">ktrader</th>
            <th scope="col">Kalshi</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((point) => (
            <tr key={point.ts}>
              <th scope="row">{timeOfDay(point.ts)}</th>
              <td>{bitcoin(point.index)}</td>
              <td>{orDash(point.model)}</td>
              <td>{orDash(point.market)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
