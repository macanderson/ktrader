/**
 * Warns before the disk is full. The running hour lies uncompressed until it is
 * over, so the free space falls for an hour and comes back: one look says little.
 * This keeps the lowest free space of each hour, in a file so that a restart does
 * not forget it, and compares an hour with the same hour a day before.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs"

import { DAY, HOUR, hourOf } from "./format"

const MB = 1024 * 1024
const gb = (mb: number): string => `${Math.floor(mb / 1024)} GB`
/** A disk that will be full within this many days is worth a word now. */
const SOON_DAYS = 7
/** How many hours are kept: enough to look a day back. */
const KEPT = 26
const HOW = 'Make it larger: "The disk" in docs/recorder-on-aws.md.'

export class Room {
  /** Free MB at the worst moment of each hour, by hour. */
  private lows: Record<string, number>

  constructor(private readonly path: string) {
    this.lows = readLows(path)
  }

  see(freeBytes: number, now: number): void {
    const hour = hourOf(now)
    const free = Math.floor(freeBytes / MB)
    const low = this.lows[hour]
    if (low !== undefined && free >= low) return
    this.lows[hour] = free
    for (const old of Object.keys(this.lows).sort().slice(0, -KEPT))
      delete this.lows[old]
    // Every look writes at most one small line. It is lost without harm.
    try {
      writeFileSync(`${this.path}.tmp`, JSON.stringify(this.lows))
      renameSync(`${this.path}.tmp`, this.path)
    } catch {
      // A full disk has a problem of its own in health.
    }
  }

  /** What to say about the room that is left. Null when there is enough. `needBytes` is where recording stops. */
  warning(
    now: number,
    { lowBytes, needBytes }: { lowBytes: number; needBytes: number }
  ): string | null {
    const latest = this.lows[hourOf(now)]
    if (latest !== undefined && latest * MB < lowBytes)
      return `The disk is getting full: less than ${gb(latest + 1024)} were free at the worst moment of this hour, and ${gb(lowBytes / MB)} are wanted. Recording stops at ${gb(needBytes / MB)}. ${HOW}`
    const last = this.lows[hourOf(now - HOUR)]
    const before = this.lows[hourOf(now - HOUR - DAY)]
    if (last === undefined || before === undefined || last >= before)
      return null
    const days = (last - needBytes / MB) / (before - last)
    return days >= SOON_DAYS
      ? null
      : `The disk will be full in about ${Math.max(1, Math.round(days))} days: ${gb(last)} were free at the worst moment of the last hour, ${gb(before)} a day before. ${HOW}`
  }
}

function readLows(path: string): Record<string, number> {
  try {
    const found = JSON.parse(readFileSync(path, "utf8")) as unknown
    if (typeof found !== "object" || found === null) return {}
    return Object.fromEntries(
      Object.entries(found).filter(([, low]) => typeof low === "number")
    )
  } catch {
    return {}
  }
}
