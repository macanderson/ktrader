import { pad, scale } from "@ktrader/ui/lib/chart"
import { cn } from "@ktrader/ui/lib/utils"

/** An average for one contract and how far it can be off, both in price units. */
export interface GaugeValue {
  net: number
  margin: number
}

/**
 * One scale for several gauges under each other, so that their dots can be compared.
 * Zero is always on it. `cap` bounds how far a margin may stretch it: the first few trades
 * of a bot can be off by so much that every other gauge would shrink to a dot.
 */
export function gaugeRange(
  values: readonly (GaugeValue | null)[],
  cap = 2_000
): readonly [low: number, high: number] {
  const ends = values.flatMap((one) =>
    one === null
      ? []
      : [
          one.net,
          one.net - Math.min(one.margin, cap),
          one.net + Math.min(one.margin, cap),
        ]
  )
  return ends.length === 0
    ? [-1, 1]
    : pad(Math.min(0, ...ends), Math.max(0, ...ends))
}

/**
 * What a bot makes on one contract against what the test made: the dot is the bot, the
 * line through it how far that can be off, and the upright bar the test. Left of the
 * dashed line something is lost. The numbers have to stand in words beside it.
 */
export function EdgeGauge({
  live,
  test,
  range,
  className,
}: {
  live: GaugeValue | null
  test: GaugeValue | null
  /** From `gaugeRange`, the same for every gauge of a list. */
  range: readonly [low: number, high: number]
  className?: string
}) {
  const at = scale(...range)
  const within = (value: number) => Math.min(100, Math.max(0, at(value)))
  return (
    <div
      aria-hidden="true"
      data-slot="edge-gauge"
      className={cn("relative h-4 min-w-0", className)}
    >
      <div className="absolute inset-x-0 top-1/2 h-px bg-border" />
      <div
        className="absolute inset-y-0 border-l border-dashed border-faint"
        style={{ left: `${within(0)}%` }}
      />
      {live && (
        <div
          className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-faint"
          style={{
            left: `${within(live.net - live.margin)}%`,
            right: `${100 - within(live.net + live.margin)}%`,
          }}
        />
      )}
      {test && (
        <div
          className="absolute top-1/2 h-3.5 w-1 -translate-1/2 rounded-full bg-model-mark ring-2 ring-background"
          style={{ left: `${within(test.net)}%` }}
        />
      )}
      {live && (
        <div
          className={cn(
            "absolute top-1/2 size-2.5 -translate-1/2 rounded-full ring-2 ring-background",
            live.net > 0
              ? "bg-up-mark"
              : live.net < 0
                ? "bg-down-mark"
                : "bg-foreground"
          )}
          style={{ left: `${within(live.net)}%` }}
        />
      )}
    </div>
  )
}

/** What the marks of a gauge mean, once for a list of them. */
export const GAUGE_LEGEND = [
  {
    label: "The bot, and how far that can be off",
    mark: (
      <span className="relative inline-block h-2.5 w-6">
        <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-faint" />
        <span className="absolute top-0 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-foreground" />
      </span>
    ),
  },
  {
    label: "Its test",
    mark: (
      <span className="inline-block h-3.5 w-1 rounded-full bg-model-mark" />
    ),
  },
] as const
