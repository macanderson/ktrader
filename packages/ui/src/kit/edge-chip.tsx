import { cva } from "class-variance-authority"

import type { Price, Side } from "@ktrader/ui/lib/contract"
import { signedCentsValue } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const edgeChip = cva(
  "inline-block min-w-[3.25rem] rounded-md px-1.5 py-0.5 text-right font-medium",
  {
    variants: {
      look: {
        yes: "bg-up-solid text-up-ink",
        no: "bg-down-solid text-down-ink",
        gain: "text-foreground",
        loss: "font-normal text-muted-foreground",
      },
    },
  }
)

/** Whether an edge is more than nothing once it is rounded to a tenth of a cent, as it is shown. */
export const isGain = (edge: Price): boolean => Math.round(edge / 10) > 0

/** Expected profit per contract after the fee, in cents. Filled only when it is worth a trade. */
export function EdgeChip({
  edge,
  side,
  call = false,
  className,
}: {
  edge: Price | null
  side: Side
  /** True when this side is the call. */
  call?: boolean
  className?: string
}) {
  if (edge === null)
    return (
      <span className={cn(edgeChip({ look: "loss" }), className)}>
        <span aria-hidden="true">–</span>
        <span className="sr-only">no price</span>
      </span>
    )
  return (
    <span
      className={cn(
        edgeChip({ look: call ? side : isGain(edge) ? "gain" : "loss" }),
        className
      )}
    >
      {signedCentsValue(edge)}
    </span>
  )
}
