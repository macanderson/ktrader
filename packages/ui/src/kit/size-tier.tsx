import { cva } from "class-variance-authority"

import type { SizeTier } from "@ktrader/ui/lib/contract"
import { cn } from "@ktrader/ui/lib/utils"
import { TIER_WORDS } from "@ktrader/ui/lib/words"

/** Bigger orders get a bigger and stronger dot. */
const tierDot = cva("rounded-full", {
  variants: {
    tier: {
      retail: "size-1.5 bg-size-retail",
      mid: "size-2 bg-size-mid",
      whale: "size-2.5 bg-size-whale",
      mega: "size-3.5 bg-size-mega",
    },
  },
})

/** Largest first, the order used everywhere. */
export const TIERS_BY_SIZE: readonly SizeTier[] = [
  "mega",
  "whale",
  "mid",
  "retail",
]

/** The two classes people mean by "whales". */
export const isBig = (tier: SizeTier): boolean =>
  tier === "whale" || tier === "mega"

/** The name of a size class with its dot. The class describes one order, not a person. */
export function SizeTierLabel({
  tier,
  className,
}: {
  tier: SizeTier
  className?: string
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 whitespace-nowrap",
        className
      )}
    >
      <span
        aria-hidden="true"
        className="grid size-3.5 shrink-0 place-items-center"
      >
        <span className={tierDot({ tier })} />
      </span>
      <span className="self-baseline">{TIER_WORDS[tier]}</span>
    </span>
  )
}
