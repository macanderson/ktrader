import * as React from "react"

import { Countdown, FINAL_MINUTE } from "@ktrader/ui/kit/countdown"
import type { Settling } from "@ktrader/ui/lib/contract"
import { bitcoin } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

const READINGS = 60

const PRICE = "figure leading-none font-medium text-foreground"

const WIDEST = bitcoin(100_000)
/** The most this strip ever says. A price belongs between each two. */
const LONGEST = [
  "The average so far is ",
  ", level with the target of ",
  ". To change the result, the rest has to average above ",
  ".",
]

/**
 * How far the average is above the target, in the last decimal that the coin settles on.
 * Kalshi rounds the average to it before it compares, and level with the target is a win for up.
 */
const stepsAbove = (average: number, target: number, decimals: number) =>
  Math.round(average * 10 ** decimals) - Math.round(target * 10 ** decimals)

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
  decimals = 2,
  closeTs,
  now,
  className,
}: {
  /** Null before the first reading, and while too many are missing. */
  settling: Settling | null
  /** The strike the average is compared with. Null while it is not known. */
  target: number | null
  /** How many decimals of a dollar the coin settles on: `MarketSpec.decimals`. */
  decimals?: number
  closeTs: number
  /** The current time. Null while it is still unknown. */
  now: number | null
  className?: string
}) {
  const startTs = closeTs - FINAL_MINUTE
  const readings = settling?.readings ?? 0
  const above =
    settling && target !== null
      ? stepsAbove(settling.average, target, decimals) >= 0
      : null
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
      <div className="mt-3 grid text-ui text-soft *:col-start-1 *:row-start-1">
        <RoomForLongest />
        {settling && target !== null ? (
          <AverageSoFar
            settling={settling}
            target={target}
            decimals={decimals}
          />
        ) : (
          <p>
            The average of {READINGS} readings, one a second, is the result.
            {target !== null && (
              <>
                {" "}
                Up wins at the target of{" "}
                <Price value={target} decimals={decimals} /> or above.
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
  decimals,
}: {
  settling: Settling
  target: number
  decimals: number
}) {
  const ahead = stepsAbove(average, target, decimals)
  const place = ahead > 0 ? "above" : ahead < 0 ? "below" : "level with"
  // A reading can get lost, so the count may stop short of 60. What tells the
  // end is that no reading is left to change anything.
  const done = needed === null
  return (
    <p>
      The average {done ? "is" : "so far is"}{" "}
      <Price value={average} decimals={decimals} />, {place} the target of{" "}
      <Price value={target} decimals={decimals} />.
      {needed !== null && (
        <>
          {" "}
          To change the result, the rest has to average{" "}
          {ahead >= 0 ? "below" : "above"}{" "}
          <Price value={needed} decimals={decimals} />.
        </>
      )}
    </p>
  )
}

/** Its own line height is low: the other typeface would make every line with a price in it a little taller. */
const Price = ({ value, decimals }: { value: number; decimals: number }) => (
  <span className={PRICE}>{bitcoin(value, decimals)}</span>
)

/**
 * Takes as many lines as the longest text would, at any width, and shows nothing.
 * The words are drawn by the style sheet, so that nobody finds or hears them.
 */
const RoomForLongest = () => (
  <p aria-hidden="true" className="invisible">
    {LONGEST.map((text, i) => (
      <React.Fragment key={text}>
        {i > 0 && (
          <span
            data-text={WIDEST}
            className={cn(PRICE, "before:content-[attr(data-text)]")}
          />
        )}
        <span data-text={text} className="before:content-[attr(data-text)]" />
      </React.Fragment>
    ))}
  </p>
)
