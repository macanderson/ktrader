/**
 * The last hour or so of Bitcoin readings, one a second, for charts, momentum
 * and "how much did it move". A second without a reading keeps the previous one.
 */
import type { IndexTick } from "../market"

const SECOND = 1000

export interface Recent {
  /** The last reading of a second counts. A late one fills a second that has none newer, so one with a date from the future stops nothing. */
  add(tick: Pick<IndexTick, "ts" | "value">): void
  /** The reading in force at `ts`. Null before the first one, and when it had gone stale by then. */
  at(ts: number): number | null
}

/** @param staleMs How long one reading stays valid when nothing newer arrives. */
export function createRecent(spanMs = 3_900_000, staleMs = 15_000): Recent {
  const size = Math.ceil(spanMs / SECOND)
  const values = new Float64Array(size)
  /** When each of them was read. */
  const times = new Float64Array(size).fill(-1)

  return {
    add({ ts, value }) {
      const place = Math.floor(ts / SECOND) % size
      if ((times[place] ?? -1) > ts) return
      values[place] = value
      times[place] = ts
    },
    at(ts) {
      const second = Math.floor(ts / SECOND)
      const oldest = Math.max(second - staleMs / SECOND, 0)
      for (let s = second; s >= oldest; s--) {
        const readTs = times[s % size] ?? -1
        // One from later in the same second was not known yet.
        if (readTs <= ts && Math.floor(readTs / SECOND) === s)
          return values[s % size] ?? null
      }
      return null
    },
  }
}
