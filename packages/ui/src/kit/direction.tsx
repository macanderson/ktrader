import { cn } from "@ktrader/ui/lib/utils"

export type Direction = "up" | "down" | "flat"

const TRIANGLES = {
  up: "M5 1.2 9.4 8.6H.6z",
  down: "M5 8.8.6 1.4h8.8z",
}

/**
 * The small mark next to anything that rises or falls, so colour is never the only
 * sign. Nothing for "flat": a bar in front of $0.00 reads like a minus.
 */
export function DirectionMark({
  direction,
  className,
}: {
  direction: Direction
  className?: string
}) {
  if (direction === "flat") return null
  return (
    <svg
      viewBox="0 0 10 10"
      aria-hidden="true"
      className={cn("size-2.5 shrink-0 fill-current", className)}
    >
      <path d={TRIANGLES[direction]} />
    </svg>
  )
}

/** The arrow in front of the big word. Its strokes match the weight of the letters. */
export function HeavyArrow({
  direction,
  className,
}: {
  direction: "up" | "down"
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 100 120"
      aria-hidden="true"
      className={cn("shrink-0 fill-none stroke-current", className)}
      strokeWidth={23}
      strokeMiterlimit={10}
    >
      <g transform={direction === "down" ? "rotate(180 50 60)" : undefined}>
        <path d="M50 120V22" />
        <path d="M8 62 50 20l42 42" />
      </g>
    </svg>
  )
}

export const directionOf = (amount: number): Direction =>
  amount > 0 ? "up" : amount < 0 ? "down" : "flat"

export const DIRECTION_TEXT: Record<Direction, string> = {
  up: "text-up",
  down: "text-down",
  flat: "text-muted-foreground",
}
