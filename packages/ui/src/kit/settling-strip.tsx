import type { Settling } from "@ktrader/ui/lib/contract"
import { bitcoin } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const READINGS = 60

/**
 * The last minute. The result is the average of 60 readings, so as they come in
 * less and less can still change it.
 */
export function SettlingStrip({
  settling,
  target,
  className,
}: {
  settling: Settling
  /** The strike the average is compared with. */
  target: number
  className?: string
}) {
  const { readings, average, needed } = settling
  const above = average >= target
  // A reading can get lost, so the count may stop short of 60. What tells the
  // end is that no reading is left to change anything.
  const done = needed === null
  return (
    <section
      aria-label="Final minute"
      className={cn("rounded-2xl border bg-card p-4", className)}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">Final minute</h2>
        <p className="figure text-ui text-muted-foreground">
          {readings} of {READINGS} readings in
        </p>
      </div>
      <div
        aria-hidden="true"
        className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-raised"
      >
        <div
          className={cn(
            "h-full rounded-full",
            above ? "bg-up-mark" : "bg-down-mark"
          )}
          style={{ width: `${(readings / READINGS) * 100}%` }}
        />
      </div>
      <p className="mt-3 text-ui text-soft">
        The average {done ? "is" : "so far is"}{" "}
        <span className="figure font-medium text-foreground">
          {bitcoin(average)}
        </span>
        , {above ? "above" : "below"} the target of{" "}
        <span className="figure font-medium text-foreground">
          {bitcoin(target)}
        </span>
        .
        {needed !== null && (
          <>
            {" "}
            To change the result, the rest has to average{" "}
            {above ? "below" : "above"}{" "}
            <span className="figure font-medium text-foreground">
              {bitcoin(needed)}
            </span>
            .
          </>
        )}
      </p>
    </section>
  )
}
