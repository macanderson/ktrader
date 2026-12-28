/**
 * The time by the server's clock, because prices carry the server's times. This
 * device's own clock is used as long as it agrees.
 */
export interface Clock {
  now(): number
  /** The server said that it is `ts`. Its message took a moment, so being a little behind is normal. */
  set(ts: number): void
  /** Something dated `ts` arrived. That cannot come from the future: if it seems to, our clock is slow. */
  heard(ts: number): void
  /** How far the server's clock is ahead of this device's. Null until the server has said what time it is. */
  readonly offset: number | null
}

/** The most a message from the server may be late before our clock is to blame. */
const LATE_MS = 1_000
/** A time further ahead than this is a mistake. */
const AHEAD_MS = 5_000

export function createClock(): Clock {
  let offset: number | null = null
  const now = (): number => Date.now() + (offset ?? 0)
  return {
    now,
    set(ts) {
      const gap = ts - Date.now()
      offset = gap > 0 || gap < -LATE_MS ? gap : 0
    },
    heard(ts) {
      const ahead = ts - now()
      if (ahead > 0 && ahead < AHEAD_MS) offset = (offset ?? 0) + ahead
    },
    get offset() {
      return offset
    },
  }
}
