/**
 * The answer of `GET /api/recorder/health`: how the recording is doing, by
 * shifts on Vercel or by a recorder on a server, for the owner. Names of streams, hours, counts and sentences. Never
 * a price, a market or a secret.
 */
import { shiftsAtOnce } from "./plan"

/** One shift, as it last wrote about itself. */
export interface ShiftFacts {
  shift: string
  startedTs: number
  endTs: number
  /** When it last wrote its note. */
  beatTs: number
  alive: boolean
  ended: boolean
  connected: boolean
  markets: number
  failedWrites: number
  /** What went wrong, such as Kalshi refusing a connection. */
  problems: string[]
}

/** One family, the official index or the exchange prices, over the last 24 full hours. */
export interface StreamFacts {
  stream: string
  shiftsAlive: number
  /** Null when no shift of the last hours wrote a part of it. */
  newestPartAgeMs: number | null
  /** Parts of shifts that are not packed into an hour, and their hours. */
  partsWaiting: number
  hoursWaiting: string[]
  hoursPacked: number
  hoursMissing: string[]
  hoursWithGaps: number
  hoursWithOneCopy: number
}

export interface NightlyFacts {
  day: string
  line: string
  checkedTs: number
  complete: boolean
  posted: boolean | null
}

/** One stream of a recorder on a server, over the last 24 full hours (UTC). */
export interface StoredHours {
  stream: string
  stored: number
  missing: string[]
  withGaps: number
  withOneCopy: number
}

/** What a recorder on a server last said about itself. It writes this once a minute. */
export interface ServerFacts {
  ts: number
  startedTs: number
  ok: boolean
  recording: boolean
  problems: string[]
  /** What will go wrong if nobody acts, such as a disk that fills up. A recorder from before this has none. */
  warnings?: string[]
  notes: string[]
  /** A recorder from before this does not say. */
  clock?: ClockFacts
  kalshi: {
    connected: boolean
    markets: number
    lastTs: number | null
    delayMs: number | null
  }
  index: Record<string, number | null>
  spot: Record<string, number | null>
  /** The process of the fast feeds. An older recorder does not have it. */
  fast?: {
    running: boolean
    starts: number
    status: {
      ts: number
      feeds: Record<string, number | null>
      paused: string | null
      lastMinute: { messages: number; lines: number; bytes: number } | null
      folderMb: number
      copies: ServerFacts["copies"]
    } | null
  }
  disk: { freeMb: number | null }
  copies: {
    waiting: { primary: number; second: number }
    unpacked: number
    problems: string[]
  }
  nightly: { day: string; line: string } | null
  secondCopy: boolean
  /** Which hours it stored. Missing from a recorder from before this, null while it cannot read its lists. */
  hours?: StoredHours[] | null
}

/**
 * How far the clock of the server is off. `ClockHealth` in apps/recorder/src/clock/watch.ts
 * says what each one means. An offset above zero: the server's clock is ahead.
 */
export interface ClockFacts {
  measuredTs: number | null
  offsetUs: number | null
  errorUs: number | null
  source: string | null
  stratum: number | null
  synchronised: boolean | null
  unknown: string | null
  lastStep: { ts: number; stepUs: number } | null
}

/** What `readHealth` of the recorder finds in the store. */
export interface HealthFacts {
  checkedTs: number
  shifts: ShiftFacts[]
  streams: StreamFacts[]
  nightly: NightlyFacts | null
  /** Null while no recorder on a server writes into this store. */
  server: ServerFacts | null
}

export interface HealthInput {
  now: number
  /** Null when there is no Blob store to read. */
  facts: HealthFacts | null
  /** Why the facts could not be read, when a store is there. */
  readProblem?: string | null
  /** Why there is no usable Kalshi key. Null when there is one. */
  keyProblem: string | null
  hasCronSecret: boolean
  /** Why the recording has one copy only. Null when it has two. */
  oneCopyWhy: string | null
  /** Set when a setting names an exchange that must never be recorded. */
  forbidden: string | null
  settingsProblems: readonly string[]
  /** How long a shift lasts. */
  minutes: number
}

export interface RecorderHealth {
  checkedTs: number
  /** True when at least one shift is recording, with a usable key and no forbidden exchange. A second copy or a secret that is not set up is only in `missing`. */
  recording: boolean
  /** What is not set up, one sentence each: the key, the store, the secret, the second copy. */
  missing: string[]
  /** What went wrong lately, one sentence each. */
  problems: string[]
  shiftMinutes: number
  /** How many shifts record at once at that length, and how many connections to Kalshi they hold. */
  shiftsAtOnce: number
  kalshiConnections: number
  secondCopy: boolean
  /** The newest measurement of the server's clock and its age. Null while no server says one. */
  clock: (ClockFacts & { ageMs: number | null }) | null
  shiftsAlive: number
  shifts: ShiftFacts[]
  streams: StreamFacts[]
  /** The last nightly line. From a server it comes without the rest. */
  nightly: (Pick<NightlyFacts, "day" | "line"> & Partial<NightlyFacts>) | null
  /** The last report of a recorder on a server. When there is one, the answer is about that recorder. */
  server: ServerFacts | null
}

/** A shift holds two connections to Kalshi: one for the contracts and one for the official index. */
export const CONNECTIONS_PER_SHIFT = 2
/** A stream whose newest part is older than this is not being recorded. A part is written every 15 seconds. */
const STALE = 60_000
/** A server that wrote no report for this long is down, or cannot reach the store. It writes one a minute. */
const SERVER_SILENT = 3 * 60_000

/** One sentence for each set of hours, with the streams that lack them. */
function missingHours(hours: readonly StoredHours[]): string[] {
  const streamsBy = new Map<string, string[]>()
  for (const { stream, missing } of hours) {
    if (missing.length === 0) continue
    const key = missing.join(", ")
    streamsBy.set(key, [...(streamsBy.get(key) ?? []), stream])
  }
  return [...streamsBy].map(
    ([missing, streams]) =>
      `${missing.includes(",") ? "These hours (UTC) are" : "This hour (UTC) is"} not stored for ${streams.join(", ")}: ${missing}. Look at the recorder's log on the server.`
  )
}

/** The streams of a server. Only the parts that wait are still the shifts': nobody else writes parts. */
function streamsOf(
  hours: readonly StoredHours[],
  shifts: readonly StreamFacts[]
): StreamFacts[] {
  return hours.map(({ stream, stored, missing, withGaps, withOneCopy }) => {
    const old = shifts.find((facts) => facts.stream === stream)
    return {
      stream,
      shiftsAlive: old?.shiftsAlive ?? 0,
      newestPartAgeMs: old?.newestPartAgeMs ?? null,
      partsWaiting: old?.partsWaiting ?? 0,
      hoursWaiting: old?.hoursWaiting ?? [],
      hoursPacked: stored,
      hoursMissing: missing,
      hoursWithGaps: withGaps,
      hoursWithOneCopy: withOneCopy,
    }
  })
}

/** The answer when a recorder on a server writes into this store. The settings of the shifts do not matter then. */
function serverHealth(
  { now, minutes, forbidden }: HealthInput,
  facts: HealthFacts,
  server: ServerFacts
): RecorderHealth {
  const silentMs = now - server.ts
  const silent = silentMs > SERVER_SILENT
  const problems = [
    ...server.problems,
    ...(server.warnings ?? []),
    ...missingHours(server.hours ?? []),
  ]
  if (silent)
    problems.unshift(
      `The recorder on the server has said nothing for ${Math.floor(silentMs / 60_000)} minutes. It is down, or it cannot reach the store. What follows is its last report.`
    )
  const shiftsAlive = facts.shifts.filter(({ alive }) => alive).length
  if (shiftsAlive > 0)
    problems.push(
      "Shifts on Vercel are recording as well as the server. That is right only while one takes over from the other. Otherwise take the record job out: step 4 of docs/recorder-on-aws.md."
    )
  const atOnce = shiftsAtOnce(minutes)
  return {
    checkedTs: now,
    recording: server.recording && !silent,
    // A server starts only when its settings are whole. One copy is then a choice, and `secondCopy` says it.
    missing: forbidden === null ? [] : [forbidden],
    problems,
    shiftMinutes: minutes,
    shiftsAtOnce: atOnce,
    // One for the contracts and one for the official index, like a shift.
    kalshiConnections:
      CONNECTIONS_PER_SHIFT * (shiftsAlive > 0 ? atOnce + 1 : 1),
    secondCopy: server.secondCopy,
    clock: server.clock
      ? {
          ...server.clock,
          ageMs:
            server.clock.measuredTs === null
              ? null
              : Math.max(0, now - server.clock.measuredTs),
        }
      : null,
    shiftsAlive,
    shifts: facts.shifts,
    streams: server.hours
      ? streamsOf(server.hours, facts.streams)
      : facts.streams,
    nightly: server.nightly ?? facts.nightly,
    server,
  }
}

export function recorderHealth(input: HealthInput): RecorderHealth {
  const { facts } = input
  if (facts?.server) return serverHealth(input, facts, facts.server)
  const missing: string[] = []
  if (facts === null && !input.readProblem)
    missing.push(
      "The Blob store is not connected, so nothing can be recorded. Connect a private Blob store to the project on Vercel and deploy again."
    )
  if (input.keyProblem !== null)
    missing.push(
      `${input.keyProblem} Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again. Nothing is recorded without it.`
    )
  if (!input.hasCronSecret)
    missing.push(
      "CRON_SECRET is not set, so no shift is started and nothing is packed. Add it to the project's settings on Vercel and deploy again."
    )
  if (input.forbidden !== null)
    missing.push(`Nothing is recorded. ${input.forbidden}`)
  if (input.oneCopyWhy !== null) missing.push(input.oneCopyWhy)

  const problems = [...input.settingsProblems]
  if (input.readProblem)
    problems.push(`The store could not be read. ${input.readProblem}`)
  const shifts = facts?.shifts ?? []
  const streams = facts?.streams ?? []
  const alive = shifts.filter((shift) => shift.alive)
  for (const shift of shifts)
    for (const problem of shift.problems)
      if (!problems.includes(problem)) problems.push(problem)
  if (facts !== null) {
    if (alive.length === 0)
      problems.push(
        "No shift is recording right now. Vercel starts one every five minutes: look at the record job's last answers."
      )
    const quiet = streams.filter(
      ({ shiftsAlive, newestPartAgeMs }) =>
        alive.length > 0 &&
        (shiftsAlive === 0 ||
          newestPartAgeMs === null ||
          newestPartAgeMs > STALE)
    )
    if (quiet.length > 0)
      problems.push(
        `No part was written in the last minute for ${quiet.map(({ stream }) => stream).join(", ")}.`
      )
    const waiting = streams.reduce(
      (sum, { hoursWaiting }) => sum + Math.max(0, hoursWaiting.length - 2),
      0
    )
    if (waiting > 0)
      problems.push(
        `${waiting} hours wait to be packed for longer than usual. Look at the pack job's last answer.`
      )
  }

  const atOnce = shiftsAtOnce(input.minutes)
  return {
    checkedTs: input.now,
    recording:
      alive.length > 0 &&
      input.keyProblem === null &&
      input.forbidden === null &&
      facts !== null,
    missing,
    problems,
    shiftMinutes: input.minutes,
    shiftsAtOnce: atOnce,
    kalshiConnections: atOnce * CONNECTIONS_PER_SHIFT,
    secondCopy: input.oneCopyWhy === null,
    clock: null,
    shiftsAlive: alive.length,
    shifts,
    streams,
    nightly: facts?.nightly ?? null,
    server: null,
  }
}
