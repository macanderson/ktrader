import { PRICE_ONE } from "@ktrader/core/units"
import { cva } from "class-variance-authority"

import type { Price } from "@ktrader/ui/lib/contract"
import { cn } from "@ktrader/ui/lib/utils"

const oddsMark = cva("relative block w-full", {
  variants: {
    size: {
      small: "h-4 [--band-inset:0.3125rem] [--gap-inset:0.375rem] [--tick:2px]",
      large: "h-9 [--band-inset:0.625rem] [--gap-inset:0.8125rem] [--tick:3px]",
    },
  },
  defaultVariants: { size: "small" },
})

const percent = (share: number) =>
  `${Math.min(1, Math.max(0, share)) * 100}%` as const

/**
 * Two opinions on one line from 0 to 100: Kalshi's bid to ask as a grey block,
 * ktrader's odds as a violet tick, and the gap between them tinted by the side it
 * favours. The numbers are always printed beside it.
 */
export function OddsMark({
  odds,
  bid,
  ask,
  size,
  className,
}: {
  odds: number | null
  bid: Price | null
  ask: Price | null
  size?: "small" | "large"
  className?: string
}) {
  const from = (bid ?? 0) / PRICE_ONE
  const to = (ask ?? PRICE_ONE) / PRICE_ONE
  const quoted = bid !== null || ask !== null
  const cheapYes = odds !== null && ask !== null && odds > to
  const cheapNo = odds !== null && bid !== null && odds < from
  return (
    <span aria-hidden="true" className={cn(oddsMark({ size }), className)}>
      <span className="absolute inset-x-0 top-1/2 -mt-px h-px bg-border-strong" />
      {cheapYes && (
        <span
          className="absolute inset-y-(--gap-inset) bg-up-mark"
          style={{ left: percent(to), width: percent(odds - to) }}
        />
      )}
      {cheapNo && (
        <span
          className="absolute inset-y-(--gap-inset) bg-down-mark"
          style={{ left: percent(odds), width: percent(from - odds) }}
        />
      )}
      {quoted && (
        <span
          className="absolute inset-y-(--band-inset) min-w-0.5 rounded-[1px] bg-market"
          style={{ left: percent(from), width: percent(to - from) }}
        />
      )}
      {odds !== null && (
        <span
          className="absolute inset-y-0 w-(--tick) -translate-x-1/2 rounded-full bg-model-mark"
          style={{ left: percent(odds) }}
        />
      )}
    </span>
  )
}
