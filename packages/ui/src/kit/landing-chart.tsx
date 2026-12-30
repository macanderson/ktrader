"use client"

import { useReading } from "@ktrader/ui/hooks/use-reading"
import {
  ChartTable,
  Crosshair,
  Dot,
  Legend,
  Plot,
  type Tick,
} from "@ktrader/ui/kit/plot"
import { linePath, type Point, scale, ticks } from "@ktrader/ui/lib/chart"
import type { Bucket } from "@ktrader/ui/lib/contract"
import { odds, percent, strike } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

function bucketName({ from, to }: Bucket, decimals: number): string {
  const level = (value: number): string => strike(value, decimals)
  if (from !== null && to !== null)
    return `${level(from)} to ${level(to).slice(1)}`
  if (from !== null) return `${level(from)} or more`
  return to === null ? "Any price" : `Below ${level(to)}`
}

const orDash = (share: number | null) => (share === null ? "–" : odds(share))

/** With more ranges than this, a dot on each would hide the line. */
const MOST_DOTS = 12

/** Which range a price is in. */
const holding = (buckets: readonly Bucket[], price: number): number =>
  buckets.findIndex(
    ({ from, to }) =>
      (from === null || price >= from) && (to === null || price < to)
  )

/** A few round prices and where along the bottom they belong. */
function priceTicks(buckets: readonly Bucket[], decimals: number): Tick[] {
  const edges = buckets.flatMap(({ from }) => (from === null ? [] : [from]))
  if (edges.length === 0) return []
  const round = ticks(Math.min(...edges), Math.max(...edges))
  // More than four would touch on a small phone.
  const shown = round.length > 4 ? round.filter((_, i) => i % 2 === 0) : round
  return shown.map((price) => {
    const i = holding(buckets, price)
    const { from = null, to = null } = buckets[i] ?? {}
    // The ranges at both ends are open, so there is nothing to measure inside them.
    const inside =
      from === null || to === null ? 0 : (price - from) / (to - from)
    return {
      at: ((i + inside) / buckets.length) * 100,
      label: strike(price, decimals),
    }
  })
}

/** Where the hour will end: Kalshi's chances as bars, ktrader's as a line over them. */
export function LandingChart({
  buckets,
  price,
  decimals = 2,
  className,
}: {
  /** Lowest price first. */
  buckets: readonly Bucket[]
  /** The Bitcoin index, or null while it is unknown. */
  price: number | null
  /** How many decimals of a dollar the hour's contracts settle on: `MarketSpec.decimals`. */
  decimals?: number
  className?: string
}) {
  const width = 100 / Math.max(1, buckets.length)
  const middle = (i: number) => (i + 0.5) * width
  const reading = useReading(buckets.map((_, i) => middle(i)))
  if (buckets.length === 0) return null

  const highest = Math.max(
    0.05,
    ...buckets.flatMap(({ model, market }) => [model ?? 0, market ?? 0])
  )
  const y = scale(highest * 1.12, 0)
  const line: Point[] = buckets.flatMap(({ model }, i) =>
    model === null ? [] : [[middle(i), y(model)] as const]
  )
  const here = price === null ? -1 : holding(buckets, price)
  const shown = buckets[reading.index ?? here]
  const hasMarket = buckets.some(({ market }) => market !== null)
  return (
    <figure className={cn("min-w-0", className)}>
      <figcaption className="mb-3 min-h-10 text-ui text-muted-foreground">
        {shown ? (
          <>
            <span className="font-medium text-foreground">
              {bucketName(shown, decimals)}
            </span>
            <br />
            Kalshi {orDash(shown.market)}, ktrader {orDash(shown.model)}
          </>
        ) : (
          "Chance of ending in each price range"
        )}
      </figcaption>
      <Plot
        {...reading.props}
        role="slider"
        aria-label="Chance of ending in each price range"
        aria-valuemin={0}
        aria-valuemax={buckets.length - 1}
        aria-valuenow={Math.max(0, reading.index ?? here)}
        aria-valuetext={
          shown
            ? `${bucketName(shown, decimals)}: Kalshi ${orDash(shown.market)}, ktrader ${orDash(shown.model)}`
            : "Use the arrow keys to read a range"
        }
        className="h-40 border-b border-border-strong"
        rows={ticks(0, highest * 1.12)
          .filter((share) => share > 0)
          .map((share) => ({ at: y(share), label: percent(share) }))}
        columns={priceTicks(buckets, decimals)}
        marks={
          <>
            {buckets.map(({ market }, i) => (
              <span
                key={i}
                aria-hidden="true"
                className={cn(
                  "absolute bottom-0 max-w-6 -translate-x-1/2",
                  i === here ? "bg-market" : "bg-market/45"
                )}
                style={{
                  left: `${middle(i)}%`,
                  width: `calc(${width}% - 0.375rem)`,
                  height: `${100 - y(market ?? 0)}%`,
                }}
              />
            ))}
            {reading.index !== null && <Crosshair at={middle(reading.index)} />}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
            >
              <path
                d={linePath(line)}
                vectorEffect="non-scaling-stroke"
                strokeWidth={2}
                strokeLinejoin="round"
                className="fill-none stroke-model-mark"
              />
            </svg>
            {buckets.map(
              ({ model }, i) =>
                model !== null &&
                (buckets.length <= MOST_DOTS || i === reading.index) && (
                  <Dot
                    key={i}
                    x={middle(i)}
                    y={y(model)}
                    className="bg-model-mark"
                  />
                )
            )}
          </>
        }
      />
      <Legend
        className="mt-2"
        items={[
          hasMarket && {
            label: "Kalshi",
            mark: <span className="size-2.5 bg-market/45" />,
          },
          hasMarket &&
            here !== -1 && {
              label: "Kalshi, where Bitcoin is now",
              mark: <span className="size-2.5 bg-market" />,
            },
          line.length > 0 && {
            label: "ktrader",
            mark: <span className="h-0.5 w-3.5 bg-model-mark" />,
          },
        ].filter((item) => item !== false)}
      />
      <ChartTable
        caption="Chance of ending in each price range"
        head={["Range", "Kalshi", "ktrader"]}
        rows={buckets.map((bucket) => [
          bucketName(bucket, decimals),
          orDash(bucket.market),
          orDash(bucket.model),
        ])}
      />
    </figure>
  )
}
