/**
 * How long a price of Kraken or Bitstamp would take to get a look of a bot, taken from real
 * prices while the bot runs. It is the first half of the bot's reaction time:
 * `packages/core/src/records/reaction.ts`.
 *
 * No look is started, moved or held up, and nothing is asked of anybody. Between two samples
 * a price costs one comparison.
 *
 * Each sample begins with a timer. How late it comes is how long the thread was busy with
 * something else, and a price that arrives in such a moment waits as long before anybody
 * hears it. The next price of any exchange is then the one that is timed.
 */
import type { HeardFrame } from "@ktrader/core/records/reaction"
import type { Clock } from "@ktrader/live/clock"

/** Between two samples. No part of a minute, or every sample would fall on the same seconds of it, and the rules decide at its end. */
export const FRAME_EVERY_MS = 37_000

/** A bot whose run is on. */
export interface TimedBot {
  /** `LookLoop.wouldLook`. */
  wouldLook: (begins: () => void) => void
  keep: (frame: HeardFrame) => void
}

export interface FrameTimesOptions {
  clock: Pick<Clock, "now" | "after">
  /** A clock that nobody can set, so that a time taken is one: `ClockMeasure.base`. */
  steady: () => number
  clockGapMs: () => number
  /** Asked once a sample. */
  bots: () => Iterable<TimedBot>
}

export class FrameTimes {
  /** How late the thread was, while the next price is still to come. */
  private lateMs: number | null = null
  private cancel: () => void

  constructor(private readonly options: FrameTimesOptions) {
    this.cancel = this.next()
  }

  private next(): () => void {
    const { clock, steady } = this.options
    const dueTs = steady() + FRAME_EVERY_MS
    return clock.after(FRAME_EVERY_MS, () => {
      // When no price came since the last one, the newer word counts.
      this.lateMs = Math.max(0, steady() - dueTs)
      this.cancel = this.next()
    })
  }

  /** An exchange's price came in. For before anybody else takes it. */
  hear(): void {
    const { lateMs } = this
    if (lateMs === null) return
    this.lateMs = null
    const { clock, steady, clockGapMs, bots } = this.options
    const [ts, heardTs, gapMs] = [clock.now(), steady(), clockGapMs()]
    for (const { wouldLook, keep } of bots())
      wouldLook(() => {
        const waitMs = Math.max(0, steady() - heardTs)
        keep({ ts, lateMs, waitMs, clockGapMs: gapMs })
      })
  }

  stop(): void {
    this.cancel()
    this.lateMs = null
  }
}
