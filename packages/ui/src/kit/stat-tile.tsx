import { cva } from "class-variance-authority"

import {
  DIRECTION_TEXT,
  type Direction,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

const statValue = cva("leading-none display", {
  variants: {
    size: {
      default: "text-2xl",
      /** Shrinks to its column: three amounts fit side by side on a phone. */
      compact: "text-[clamp(1rem,15cqi,1.5rem)]",
      large: "text-[clamp(1.75rem,9cqi,2.5rem)]",
    },
  },
  defaultVariants: { size: "default" },
})

/** One number with its name. `value` is already formatted; null means it is not known yet. */
export function StatTile({
  label,
  value,
  unit,
  note,
  explain,
  direction,
  size,
  className,
}: {
  label: string
  value: string | null
  unit?: string
  /** A second number that belongs to it: "Breaks even at 71%". */
  note?: React.ReactNode
  /** What the number means, behind an icon. Only where its name does not say it. */
  explain?: React.ReactNode
  /** Colours the value and adds the matching mark. The value should carry its own sign as well. */
  direction?: Direction
  size?: "default" | "compact" | "large"
  className?: string
}) {
  return (
    <div className={cn("@container/stat min-w-0", className)}>
      <dt className="flex items-center gap-0.5 eyebrow text-muted-foreground">
        <span className="truncate">{label}</span>
        {explain && <Explain about={label}>{explain}</Explain>}
      </dt>
      <dd className="mt-2">
        <span
          className={cn(
            "flex items-baseline gap-1.5",
            statValue({ size }),
            value !== null && direction && DIRECTION_TEXT[direction]
          )}
        >
          {value === null ? (
            <span className="text-faint">
              <span aria-hidden="true">–</span>
              <span className="sr-only">not known yet</span>
            </span>
          ) : (
            <>
              {direction && (
                <DirectionMark
                  direction={direction}
                  className="size-[0.45em] -translate-y-[0.12em]"
                />
              )}
              <span>
                {value}
                {unit && <span className="ml-0.5 text-[0.62em]">{unit}</span>}
              </span>
            </>
          )}
        </span>
        {note && (
          <span className="mt-1.5 block text-ui text-muted-foreground">
            {note}
          </span>
        )}
      </dd>
    </div>
  )
}

/** Stat tiles side by side, as many as fit. */
export function StatRow({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-x-5 gap-y-6",
        className
      )}
    >
      {children}
    </dl>
  )
}
