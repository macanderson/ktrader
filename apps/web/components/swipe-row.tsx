"use client"

import { cn } from "@ktrader/ui/lib/utils"

type Edges = Pick<DOMRect, "left" | "right">

/** The room that stays beside the choice, so that the next one peeks out from behind it. */
const PEEK = 32

/** How far a row has to scroll so that all of `choice` is in it. 0 while it is. */
export function shiftToShow(row: Edges, choice: Edges): number {
  const over = choice.right + PEEK - row.right
  const under = choice.left - PEEK - row.left
  if (over > 0) return Math.min(over, Math.max(0, under))
  return Math.min(0, under)
}

/** When the row is drawn. Later the person scrolls it, and nothing takes that away again. */
function showChoice(row: HTMLElement | null): void {
  const choice = row?.querySelector("[aria-pressed=true]")
  if (row && choice)
    row.scrollLeft += shiftToShow(
      row.getBoundingClientRect(),
      choice.getBoundingClientRect()
    )
}

/**
 * A `Segmented` with more choices than a phone is wide. The row runs to both edges of the screen
 * and scrolls sideways, and it opens with the choice that is on in view.
 */
export const SwipeRow = ({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) => (
  <div
    ref={showChoice}
    className={cn("-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0", className)}
  >
    {children}
  </div>
)
