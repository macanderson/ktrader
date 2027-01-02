import { linePath, pad, type Point, scale } from "@ktrader/ui/lib/chart"
import { cn } from "@ktrader/ui/lib/utils"

/**
 * A number over time, small enough to stand beside the number itself. It shows the shape
 * and no scale: the tile beside it says the value, so a screen reader is told nothing here.
 * The line is quiet and its last point is marked, because that is the number on the tile.
 */
export function Sparkline({
  values,
  className,
}: {
  /** The oldest first. Null where there is no value yet: nothing is drawn there. */
  values: readonly (number | null)[]
  className?: string
}) {
  const known = values.flatMap((value, at) =>
    value === null ? [] : [{ at, value }]
  )
  const last = known.at(-1)
  if (!last)
    return <span aria-hidden="true" className={cn("block", className)} />
  const numbers = known.map(({ value }) => value)
  const [low, high] = pad(Math.min(...numbers), Math.max(...numbers), 0.12)
  const x = scale(0, Math.max(1, values.length - 1))
  const y = scale(high, low)
  const points = known.map(({ at, value }): Point => [x(at), y(value)])
  // Zero is the only line that means something without a scale: above it is a profit.
  const zero = low < 0 && high > 0 ? y(0) : null
  return (
    <span aria-hidden="true" className={cn("relative block", className)}>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full overflow-visible"
      >
        {zero !== null && (
          <path
            d={`M0 ${zero}H100`}
            vectorEffect="non-scaling-stroke"
            className="fill-none stroke-border-strong [stroke-dasharray:2_3]"
          />
        )}
        <path
          d={linePath(points)}
          vectorEffect="non-scaling-stroke"
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
          className="fill-none stroke-soft"
        />
      </svg>
      <span
        className="absolute size-1.5 -translate-1/2 rounded-full bg-foreground ring-2 ring-background"
        style={{ left: `${x(last.at)}%`, top: `${y(last.value)}%` }}
      />
    </span>
  )
}
