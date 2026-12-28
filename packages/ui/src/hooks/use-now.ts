import * as React from "react"

const SECOND = 1000
/** How late something may arrive before this device's clock is to blame. */
const LATE_MS = SECOND

/** The time in whole seconds, for countdowns that move together. */
export interface Clock {
  read: () => number
  /** Calls back just after each full second. Returns what stops it. */
  subscribe: (onTick: () => void) => () => void
  /** Something dated `ts` by a clock that is right has arrived just now. */
  heard: (ts: number) => void
}

/** The device's clock, put right when it turns out to be wrong. Many are off by seconds, some by minutes. */
export function createClock(): Clock {
  let ahead = 0
  let wasLate = false
  const now = () => Date.now() + ahead
  return {
    read: () => Math.floor(now() / SECOND) * SECOND,
    subscribe(onTick) {
      let timer: ReturnType<typeof setTimeout>
      const wait = () => {
        timer = setTimeout(
          () => {
            onTick()
            wait()
          },
          SECOND - (now() % SECOND) + 5
        )
      }
      wait()
      return () => clearTimeout(timer)
    },
    heard(ts) {
      const gap = ts - Date.now()
      const isLate = gap < ahead - LATE_MS
      // Nothing arrives before it was sent, so the largest gap is the best guess.
      // A single late message proves nothing: the page may have been asleep.
      if (gap > ahead || (isLate && wasLate)) ahead = gap
      wasLate = isLate
    },
  }
}

/**
 * The time by this clock. Null in the prerendered page and until the browser
 * takes over, because a page built yesterday cannot know the time.
 */
export const useNow = ({ subscribe, read }: Clock): number | null =>
  React.useSyncExternalStore<number | null>(subscribe, read, () => null)
