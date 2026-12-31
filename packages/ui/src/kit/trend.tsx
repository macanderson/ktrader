import {
  HourglassIcon,
  MoveRightIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react"

import { cn } from "@ktrader/ui/lib/utils"

/** The kinds of `Trend` in `@ktrader/core/strategy/trend`. */
export type TrendKind = "improving" | "fading" | "steady" | "too_early"

/** One week of a strategy, as `trendWeeks` makes them. */
export interface TrendWeek {
  /** The New York day that it ends with, as "2026-12-30". */
  last: string
  trades: number
  /** What one contract made on average, in price units. 0 without a trade. */
  net: number
}

export const TREND_WORDS: Record<TrendKind, string> = {
  improving: "Improving",
  fading: "Getting worse",
  steady: "No clear change",
  too_early: "Too early to say",
}

const LOOKS = {
  improving: { Icon: TrendingUpIcon, className: "text-up" },
  fading: { Icon: TrendingDownIcon, className: "text-down" },
  steady: { Icon: MoveRightIcon, className: "text-soft" },
  too_early: { Icon: HourglassIcon, className: "text-muted-foreground" },
} as const

/** Whether a strategy gets better. The icon and the word say it, not only the colour. */
export function TrendWord({
  kind,
  className,
}: {
  kind: TrendKind
  className?: string
}) {
  const { Icon, className: look } = LOOKS[kind]
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 font-medium whitespace-nowrap",
        look,
        className
      )}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {TREND_WORDS[kind]}
    </span>
  )
}

const BAR = 5
const STEP = 8
const HEIGHT = 32
/** So that a week that made next to nothing is not taken for one without a trade. */
const LEAST = 1.5

/**
 * What a contract made week by week, small enough for a row: above the line it won, below it
 * lost. The last weeks are dark and those that they are held against pale. The row says the
 * same with `TrendWord`, so a screen reader hears that alone.
 */
export function TrendBars({
  weeks,
  newest,
  className,
}: {
  /** The oldest first. */
  weeks: readonly TrendWeek[]
  /** How many of them are the last ones that the others are held against. */
  newest: number
  className?: string
}) {
  const nets = weeks.map(({ net }) => net)
  const high = Math.max(0, ...nets)
  const low = Math.min(0, ...nets)
  const perUnit = high === low ? 0 : (HEIGHT - 2 * LEAST) / (high - low)
  const zero = high === low ? HEIGHT / 2 : LEAST + high * perUnit
  const width = weeks.length * STEP - (STEP - BAR)
  return (
    <svg
      viewBox={`0 0 ${width} ${HEIGHT}`}
      aria-hidden="true"
      className={cn("h-8 w-auto shrink-0", className)}
    >
      <path d={`M0 ${zero}H${width}`} className="stroke-border-strong" />
      {weeks.map(({ net, trades }, at) => {
        if (trades === 0) return null
        const tall = Math.max(LEAST, Math.abs(net) * perUnit)
        return (
          <rect
            key={at}
            x={at * STEP}
            y={net >= 0 ? zero - tall : zero}
            width={BAR}
            height={tall}
            rx={1}
            className={cn(
              net >= 0 ? "fill-up-mark" : "fill-down-mark",
              at < weeks.length - newest && "opacity-40"
            )}
          />
        )
      })}
    </svg>
  )
}
