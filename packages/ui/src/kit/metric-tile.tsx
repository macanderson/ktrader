import {
  EqualIcon,
  MoveDownRightIcon,
  MoveUpRightIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react"

import { Explain } from "@ktrader/ui/kit/explain"
import { Sparkline } from "@ktrader/ui/kit/sparkline"
import { cn } from "@ktrader/ui/lib/utils"

/** The verdicts of `PulseVerdict` in `@ktrader/core/records/pulse`. */
export type PulseVerdict = "better" | "worse" | "same" | "more" | "less"

/** The icon and the word say which way it went. The colour only repeats whether that is good. */
const VERDICTS = {
  better: { word: "Better", Icon: TrendingUpIcon, look: "text-up" },
  worse: { word: "Worse", Icon: TrendingDownIcon, look: "text-down" },
  same: { word: "Same", Icon: EqualIcon, look: "text-muted-foreground" },
  more: { word: "More", Icon: MoveUpRightIcon, look: "text-soft" },
  less: { word: "Less", Icon: MoveDownRightIcon, look: "text-soft" },
} as const

/** "Better" with its icon, for a number that is held against an earlier one. */
export function VerdictMark({
  verdict,
  className,
}: {
  verdict: PulseVerdict
  className?: string
}) {
  const { word, Icon, look } = VERDICTS[verdict]
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 font-medium whitespace-nowrap",
        look,
        className
      )}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {word}
    </span>
  )
}

/**
 * One number to watch: what it is now, its line over the period, and how it stands against
 * the period before. `value` and `change` are already formatted.
 */
export function MetricTile({
  label,
  value,
  explain,
  verdict,
  change,
  against,
  line,
  className,
}: {
  label: string
  /** Null when it is not known. */
  value: string | null
  /** What the number means, behind an icon. */
  explain?: React.ReactNode
  /** Null when there is nothing to hold it against. */
  verdict: PulseVerdict | null
  /** By how much it changed, with its sign: "+$4.12". */
  change: string | null
  /** What it is held against: "the 7 days before". */
  against: string
  /** The oldest first: `PulseMetric.line`. */
  line: readonly (number | null)[]
  className?: string
}) {
  return (
    <div
      className={cn(
        "@container/stat grid min-w-0 gap-2 rounded-xl border bg-card p-4",
        className
      )}
    >
      <dt className="flex items-center gap-0.5 eyebrow text-muted-foreground">
        <span className="truncate">{label}</span>
        {explain && <Explain about={label}>{explain}</Explain>}
      </dt>
      <dd className="grid gap-2">
        {/* Where the number leaves no room beside it, the line goes below it. */}
        <span className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
          <span className="text-2xl leading-none display whitespace-nowrap">
            {value ?? (
              <span className="text-faint">
                <span aria-hidden="true">–</span>
                <span className="sr-only">not known yet</span>
              </span>
            )}
          </span>
          <Sparkline values={line} className="h-8 w-20 shrink-0" />
        </span>
        <span className="flex min-h-5 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {verdict === null ? (
            <span>Nothing to compare with</span>
          ) : (
            <>
              <VerdictMark verdict={verdict} />
              <span className="tabular-nums">
                {verdict !== "same" && change !== null && `${change} `}
                <span className="sr-only">than </span>
                <span aria-hidden="true">vs </span>
                {against}
              </span>
            </>
          )}
        </span>
      </dd>
    </div>
  )
}

/** Metric tiles side by side, as many as fit. */
export function MetricRow({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3",
        className
      )}
    >
      {children}
    </dl>
  )
}
