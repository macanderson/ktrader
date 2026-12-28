/**
 * The answer of `GET /api/recorder/health`: how the recording without a server
 * is doing, for the owner. Names of streams, hours, counts and sentences. Never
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

/** What `readHealth` of the recorder finds in the store. */
export interface HealthFacts {
  checkedTs: number
  shifts: ShiftFacts[]
  streams: StreamFacts[]
  nightly: NightlyFacts | null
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
  /** True when at least one shift is recording and nothing is missing. */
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
  shiftsAlive: number
  shifts: ShiftFacts[]
  streams: StreamFacts[]
  nightly: NightlyFacts | null
}

/** A shift holds two connections to Kalshi: one for the contracts and one for the official index. */
export const CONNECTIONS_PER_SHIFT = 2
/** A stream whose newest part is older than this is not being recorded. A part is written every 15 seconds. */
const STALE = 60_000

export function recorderHealth(input: HealthInput): RecorderHealth {
  const { facts } = input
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
    shiftsAlive: alive.length,
    shifts,
    streams,
    nightly: facts?.nightly ?? null,
  }
}
