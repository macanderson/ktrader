import { Countdown, FINAL_MINUTE } from "@ktrader/ui/kit/countdown"
import type { Settling } from "@ktrader/ui/lib/contract"
import { bitcoin } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const READINGS = 60

const WIDEST = bitcoin(1_000_000)
/**
 * Wider than any text below while Bitcoin costs less than a million. It is never
 * seen or read out: it only keeps the room for as many lines as it takes.
 */
const LONGEST = `The average so far is ${WIDEST}, above the target of ${WIDEST}. To change the result, the rest has to average above ${WIDEST}.`

/**
 * The last minute. The result is the average of 60 readings, so as they come in
 * less and less can still change it.
 *
 * It is there for the whole window and keeps one height, so that nothing under it
 * moves when the minute starts or ends. Until then it says what will count.
 */
export function SettlingStrip({
  settling,
  target,
  closeTs,
  now,
  className,
}: {
  /** Null before the first reading, and while too many are missing. */
  settling: Settling | null
  /** The strike the average is compared with. Null while it is not known. */
  target: number | null
  closeTs: number
  /** The current time. Null while it is still unknown. */
  now: number | null
  className?: string
}) {
  const startTs = closeTs - FINAL_MINUTE
  const readings = settling?.readings ?? 0
  const above = settling && target !== null ? settling.average >= target : null
  return (
    <section
      aria-label="Final minute"
      className={cn("rounded-xl border bg-card p-4", className)}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">Final minute</h2>
        <p className="figure text-ui text-muted-foreground">
          {settling ? (
            `${readings} of ${READINGS} readings in`
          ) : now !== null && now >= startTs ? (
            "Waiting for readings"
          ) : (
            <>
              Starts in <Countdown until={startTs} now={now} />
            </>
          )}
        </p>
      </div>
      <div
        aria-hidden="true"
        className="mt-2.5 h-1.5 overflow-hidden bg-raised"
      >
        <div
          className={cn(
            "h-full",
            above === null ? "bg-market" : above ? "bg-up-mark" : "bg-down-mark"
          )}
          style={{ width: `${(readings / READINGS) * 100}%` }}
        />
      </div>
      <div
        data-longest={LONGEST}
        className="mt-3 grid text-ui text-soft *:col-start-1 *:row-start-1 before:invisible before:col-start-1 before:row-start-1 before:font-medium before:tabular-nums before:content-[attr(data-longest)]"
      >
        {settling && target !== null ? (
          <AverageSoFar settling={settling} target={target} />
        ) : (
          <p>
            The average of {READINGS} readings, one a second, is the result.
            {target !== null && (
              <>
                {" "}
                Up wins at the target of <Price value={target} /> or above.
              </>
            )}
          </p>
        )}
      </div>
    </section>
  )
}

function AverageSoFar({
  settling: { average, needed },
  target,
}: {
  settling: Settling
  target: number
}) {
  const above = average >= target
  // A reading can get lost, so the count may stop short of 60. What tells the
  // end is that no reading is left to change anything.
  const done = needed === null
  return (
    <p>
      The average {done ? "is" : "so far is"} <Price value={average} />,{" "}
      {above ? "above" : "below"} the target of <Price value={target} />.
      {needed !== null && (
        <>
          {" "}
          To change the result, the rest has to average{" "}
          {above ? "below" : "above"} <Price value={needed} />.
        </>
      )}
    </p>
  )
}

/** Its own line height is low: the other typeface would make every line with a price in it a little taller. */
const Price = ({ value }: { value: number }) => (
  <span className="figure leading-none font-medium text-foreground">
    {bitcoin(value)}
  </span>
)
