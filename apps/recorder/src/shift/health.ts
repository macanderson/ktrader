/**
 * How the recording by shifts is doing, read from the store: which shifts are
 * alive, how old the newest part is, which hours are packed and which have
 * gaps. Counts, hours and sentences only, never a price or a market.
 */
import type { DocumentStore } from "@ktrader/db/blob"

import { DAY, dayAt, HOUR, hourOf, MINUTE, SERVER_HEALTH } from "../format"
import type { PublishedHealth } from "../health"
import { readNightlyStatus } from "./nightly"
import type { NightlyStatus } from "./nightly"
import { listAll, listParts, manifestOf } from "./packer"
import { SHIFTS } from "./parts"
import type { ShiftStatus } from "./parts"

/** A shift writes about itself every 15 seconds. One that was silent for this long is dead. */
export const ALIVE_FOR = MINUTE
/** Shifts that began longer ago than this are not looked at. None lives that long. */
const RECENT = 30 * MINUTE

export interface StreamFacts {
  stream: string
  /** Shifts that wrote a part of this stream within the last minute and have not ended. */
  shiftsAlive: number
  /** How long ago the newest part ends. Null when no recent shift wrote one. */
  newestPartAgeMs: number | null
  /** Parts in the store that are not packed yet, and the hours they belong to. */
  partsWaiting: number
  hoursWaiting: string[]
  /** Of the last 24 full hours: how many are packed, and which are not. */
  hoursPacked: number
  hoursMissing: string[]
  /** Packed hours of those 24 with a gap of any kind, and those without a confirmed second copy. */
  hoursWithGaps: number
  hoursWithOneCopy: number
}

export interface ShiftFacts {
  shift: string
  startedTs: number
  endTs: number
  beatTs: number
  alive: boolean
  ended: boolean
  connected: boolean
  markets: number
  failedWrites: number
  problems: string[]
}

export interface HealthFacts {
  checkedTs: number
  shifts: ShiftFacts[]
  streams: StreamFacts[]
  nightly: NightlyStatus | null
  /** The last report of a recorder on a server. Null when none writes into this store. */
  server: PublishedHealth | null
}

/** A shift's name starts with when it began: "20270105T175840000Zcq03". */
function startOf(name: string): number | null {
  const stamp =
    /\/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z\w+\.json$/.exec(name)
  if (!stamp) return null
  const [, year, month, day, hour, minute, second, ms] = stamp
  const ts = Date.parse(
    `${year}-${month}-${day}T${hour}:${minute}:${second}.${ms}Z`
  )
  return Number.isNaN(ts) ? null : ts
}

async function recentShifts(
  store: DocumentStore,
  now: number
): Promise<ShiftStatus[]> {
  const names = await listAll(store, `${SHIFTS}/`)
  const recent = names.filter((name) => {
    const started = startOf(name)
    return started !== null && now - started <= RECENT
  })
  const read = await Promise.all(
    recent.map(async (name) => {
      try {
        const found = await store.read(name)
        return found
          ? (JSON.parse(new TextDecoder().decode(found.body)) as ShiftStatus)
          : null
      } catch {
        return null
      }
    })
  )
  return read
    .flatMap((status) => status ?? [])
    .sort((a, b) => a.startedTs - b.startedTs)
}

async function serverReport(
  store: DocumentStore
): Promise<PublishedHealth | null> {
  const found = await store.read(SERVER_HEALTH)
  if (!found) return null
  try {
    return JSON.parse(new TextDecoder().decode(found.body)) as PublishedHealth
  } catch {
    return null
  }
}

/** Reads the store once. `streams` are the families, INDEX and SPOT. */
export async function readHealth(
  store: DocumentStore,
  streams: readonly string[],
  now: number
): Promise<HealthFacts> {
  const [statuses, parts, nightly, server] = await Promise.all([
    recentShifts(store, now),
    listParts(store),
    readNightlyStatus(store),
    serverReport(store),
  ])
  // The last 24 hours that are over.
  const hours = Array.from({ length: 24 }, (_, i) =>
    hourOf(now - (24 - i) * HOUR)
  )
  const days = [...new Set([dayAt(now - DAY), dayAt(now)])]
  const manifests = await Promise.all(days.map((day) => manifestOf(store, day)))
  const entries = manifests.flatMap((manifest) => manifest?.files ?? [])
  const isAlive = ({ ended, beatTs }: ShiftStatus): boolean =>
    !ended && now - beatTs <= ALIVE_FOR

  return {
    checkedTs: now,
    shifts: statuses.map((status) => ({
      shift: status.shift,
      startedTs: status.startedTs,
      endTs: status.endTs,
      beatTs: status.beatTs,
      alive: isAlive(status),
      ended: status.ended,
      connected: status.connected,
      markets: status.markets,
      failedWrites: status.failedWrites,
      problems: status.problems,
    })),
    streams: streams.map((stream) => {
      const mine = statuses.flatMap((status) => {
        const partTs = status.streams[stream]?.partTs ?? null
        return partTs === null ? [] : [{ status, partTs }]
      })
      const newest = mine.reduce<number | null>(
        (latest, { partTs }) => Math.max(latest ?? -Infinity, partTs),
        null
      )
      const waiting = parts.get(stream) ?? new Map<string, never>()
      const packed = entries.filter(
        (entry) =>
          entry.kind === "hour" &&
          entry.stream === stream &&
          hours.includes(entry.hour ?? "")
      )
      return {
        stream,
        shiftsAlive: mine.filter(
          ({ status, partTs }) => isAlive(status) && now - partTs <= ALIVE_FOR
        ).length,
        newestPartAgeMs: newest === null ? null : Math.max(0, now - newest),
        partsWaiting: [...waiting.values()].reduce(
          (sum, shifts) =>
            sum +
            [...shifts.values()].reduce((count, one) => count + one.size, 0),
          0
        ),
        hoursWaiting: [...waiting.keys()].sort(),
        hoursPacked: packed.length,
        hoursMissing: hours.filter(
          (hour) => !packed.some((entry) => entry.hour === hour)
        ),
        hoursWithGaps: packed.filter(
          ({ stats }) => (stats?.gaps.length ?? 0) > 0
        ).length,
        hoursWithOneCopy: packed.filter(({ copies }) => !copies.second).length,
      }
    }),
    nightly,
    server,
  }
}
