import {
  DIRECTION_TEXT,
  DirectionMark,
  directionOf,
} from "@ktrader/ui/kit/direction"
import { cn } from "@ktrader/ui/lib/utils"

import { signedPaidDollars } from "@/app/bot/small-money"

/** What was won or lost, in a line of a list. */
export function Money({ amount }: { amount: number }) {
  const direction = directionOf(amount)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 whitespace-nowrap tabular-nums",
        DIRECTION_TEXT[direction]
      )}
    >
      <DirectionMark direction={direction} className="size-2" />
      {signedPaidDollars(amount)}
    </span>
  )
}
