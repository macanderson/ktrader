import { cva } from "class-variance-authority"
import {
  EqualIcon,
  HourglassIcon,
  MinusIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react"

import { Badge } from "@ktrader/ui/components/badge"
import { cn } from "@ktrader/ui/lib/utils"

/** The kinds of `Comparison` in `@ktrader/core/strategy/compare`. */
export type EdgeVerdictKind =
  "ahead" | "in_line" | "behind" | "too_few" | "no_trades" | "no_test"

/** What each verdict says, short for a badge and whole for a sentence of its own. */
export const VERDICT_WORDS: Record<
  EdgeVerdictKind,
  { short: string; whole: string }
> = {
  ahead: { short: "Better", whole: "Better than tested" },
  in_line: { short: "As tested", whole: "As tested" },
  behind: { short: "Worse", whole: "Worse than tested" },
  too_few: { short: "Too early", whole: "Too early to tell" },
  no_trades: { short: "No trades", whole: "No trades yet" },
  no_test: { short: "No test", whole: "Not tested yet" },
}

const ICONS = {
  ahead: TrendingUpIcon,
  in_line: EqualIcon,
  behind: TrendingDownIcon,
  too_few: HourglassIcon,
  no_trades: MinusIcon,
  no_test: MinusIcon,
} as const

const look = cva("", {
  variants: {
    kind: {
      ahead: "bg-up-wash text-up",
      in_line: "bg-secondary text-secondary-foreground",
      behind: "bg-down-wash text-down",
      too_few: "border-border text-muted-foreground",
      no_trades: "border-border text-muted-foreground",
      no_test: "border-border text-muted-foreground",
    },
  },
})

/** Whether a bot makes more or less with a strategy than its test did. The icon and the word say it, not only the colour. */
export function EdgeVerdict({
  kind,
  words = "whole",
  className,
}: {
  kind: EdgeVerdictKind
  /** `short` where a heading beside it says what is compared. The whole words are then read out. */
  words?: "short" | "whole"
  className?: string
}) {
  const Icon = ICONS[kind]
  const { short, whole } = VERDICT_WORDS[kind]
  return (
    <Badge variant="secondary" className={cn(look({ kind }), className)}>
      <Icon aria-hidden="true" data-icon="inline-start" />
      {words === "whole" || short === whole ? (
        whole
      ) : (
        <>
          <span aria-hidden="true">{short}</span>
          <span className="sr-only">{whole}</span>
        </>
      )}
    </Badge>
  )
}
