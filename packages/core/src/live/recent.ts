/**
 * The last hour or so of Bitcoin readings, one a second, for charts, momentum
 * and "how much did it move". A second without a reading keeps the previous one.
 */
import type { IndexTick } from "../market"

const SECOND = 1000

export interface Recent {
  /** Late readings are ignored; a second reading in the same second replaces the first. */
  add(tick: Pick<IndexTick, "ts" | "value">): void
  /** The reading in force at `ts`. Null before the first one, and when it had gone stale by then. */
  at(ts: number): number | null
  readonly last: { ts: number; value: number } | null
}

/** @param staleMs How long one reading stays valid when nothing newer arrives. */
export function createRecent(spanMs = 3_900_000, staleMs = 15_000): Recent {
  const size = Math.ceil(spanMs / SECOND)
  const values = new Float64Array(size)
  /** When each of them was read. */
  const times = new Float64Array(size).fill(-1)
  let last: { ts: number; value: number } | null = null

  return {
    add({ ts, value }) {
      if (last && ts < last.ts) return
      const place = Math.floor(ts / SECOND) % size
      values[place] = value
      times[place] = ts
      last = { ts, value }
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
    get last() {
      return last
    },
  }
}
