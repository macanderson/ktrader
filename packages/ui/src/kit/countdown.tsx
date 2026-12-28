import { countdown, spokenDuration } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

/** The average of the last minute decides these contracts. */
export const FINAL_MINUTE = 60_000

/**
 * Time left until `until`. `now` comes from `useNow()`; while that is still
 * unknown the digits are dashes of the same width, so nothing moves later.
 */
export function Countdown({
  until,
  now,
  className,
}: {
  until: number
  now: number | null
  className?: string
}) {
  if (now === null)
    return (
      <span className={cn("tabular-nums opacity-40", className)}>
        <span aria-hidden="true">--:--</span>
        <span className="sr-only">Time left is loading</span>
      </span>
    )
  const left = until - now
  return (
    <span role="timer" className={cn("tabular-nums", className)}>
      <span aria-hidden="true">{countdown(left)}</span>
      <span className="sr-only">{spokenDuration(left)}</span>
    </span>
  )
}

/**
 * How much of the window is gone, with a notch where the deciding last minute
 * begins. It moves less than a pixel a second, so it steps: gliding there would
 * keep the whole page busy and nobody would see it.
 */
export function WindowBar({
  from,
  until,
  now,
  className,
}: {
  from: number
  until: number
  now: number | null
  className?: string
}) {
  const length = until - from
  const share =
    now === null || length <= 0
      ? 0
      : Math.min(1, Math.max(0, (now - from) / length))
  const notch = length > FINAL_MINUTE ? 1 - FINAL_MINUTE / length : null
  return (
    <div
      aria-hidden="true"
      className={cn("relative h-[3px] rounded-full", className)}
    >
      <div className="absolute inset-0 rounded-full bg-current opacity-20" />
      <div
        className="absolute inset-y-0 left-0 rounded-full bg-current"
        style={{ width: `${share * 100}%` }}
      />
      <div
        className="absolute -inset-y-[5px] -ml-px w-[3px] rounded-full bg-current"
        style={{ left: `${share * 100}%` }}
      />
      {notch !== null && (
        <div
          className="absolute -top-1 h-1.5 w-px bg-current opacity-50"
          style={{ left: `${notch * 100}%` }}
        />
      )}
    </div>
  )
}
