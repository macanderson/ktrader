/**
 * Every reading of an underlying that the thread with the packages has heard, so that a
 * model which is made anew hears them too, in order. Nothing is filled in: a second or a
 * minute that nobody heard is missing here, and a model sees it by the times.
 */
import type { LiveEventOf } from "@ktrader/core"
import { confirmedTs } from "@ktrader/core"

import { underlyingOf } from "./package-odds"

export type IndexEvent = LiveEventOf<"index">

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** So far back every second is kept. */
export const SECONDS_KEPT_MS = 2 * HOUR
/** And so far back the last reading of every minute: a memory that a model is given may be this old. */
export const MINUTES_KEPT_MS = 72 * HOUR

/** The second or minute that ends at a reading or next after it. A value dated on the whole minute is the last one of that minute. */
const placeOf = (ts: number, size: number): number => Math.ceil(ts / size)

/**
 * After more than this without a reading at least one whole minute has no last value, and the
 * models ask for their memory again. A shorter gap can cost a minute too: one missing second is
 * enough when it is the one that ends it. Nobody asks then, and the minute comes with the next
 * memory.
 */
const GAP_MS = MINUTE

interface Known {
  /** The last reading of each second, by its second. */
  seconds: Map<number, IndexEvent>
  newestTs: number
}

export class PackageReadings {
  private readonly known = new Map<string, Known>()

  /**
   * Takes a reading in. False when it says nothing new: two threads that trade send the
   * same ones. One that comes late is new, because the thread that had it was held up.
   */
  add(event: IndexEvent): boolean {
    const { tick } = event
    const id = underlyingOf(event)
    const own: Known = this.known.get(id) ?? {
      seconds: new Map(),
      newestTs: -Infinity,
    }
    this.known.set(id, own)
    const second = placeOf(tick.ts, SECOND)
    const before = own.seconds.get(second)?.tick
    if (
      before &&
      (before.ts > tick.ts ||
        (before.ts === tick.ts && confirmedTs(before) >= confirmedTs(tick)))
    )
      return false
    if (tick.ts < own.newestTs - MINUTES_KEPT_MS) return false
    own.seconds.set(second, event)
    const isNewMinute = placeOf(tick.ts, MINUTE) > placeOf(own.newestTs, MINUTE)
    own.newestTs = Math.max(own.newestTs, tick.ts)
    if (isNewMinute) thin(own)
    return true
  }

  /** Whether readings are missing between the newest one of its underlying and this one. Not before the first: what came before that is no gap. */
  isAfterGap(event: IndexEvent): boolean {
    const newestTs = this.known.get(underlyingOf(event))?.newestTs
    return newestTs !== undefined && event.tick.ts - newestTs > GAP_MS
  }

  /** All of them, oldest first. */
  all(): IndexEvent[] {
    return [...this.known.values()]
      .flatMap(({ seconds }) => [...seconds.values()])
      .sort((a, b) => a.tick.ts - b.tick.ts)
  }
}

/** Of the time before the last hours only the last reading of each minute stays. */
function thin({ seconds, newestTs }: Known): void {
  const last = new Map<number, number>()
  for (const [second, { tick }] of seconds) {
    if (tick.ts >= newestTs - SECONDS_KEPT_MS) continue
    const minute = placeOf(tick.ts, MINUTE)
    const other = last.get(minute)
    if (tick.ts < newestTs - MINUTES_KEPT_MS) seconds.delete(second)
    else if (other === undefined) last.set(minute, second)
    else {
      seconds.delete(Math.min(other, second))
      last.set(minute, Math.max(other, second))
    }
  }
}
