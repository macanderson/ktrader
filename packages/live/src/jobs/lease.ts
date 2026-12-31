/**
 * One run at a time. A job that reads a lot from Kalshi takes a lease first, so
 * that a second run started in the meantime leaves the work to the first one.
 * A lease runs out by itself: a run that crashed blocks nobody for long.
 *
 * Whoever does not get it can stand in line, and then nobody gets it before those who
 * came first. There are three ways to it:
 * - `takeTurns`, for a job that waits for its turn and gives the lease back in between
 *   whenever somebody waits: the datasets and the archive.
 * - `waitForLease`, for one that waits and then keeps it: the nights, the check of the
 *   books, the newest prices of the underlyings, the recorder's nightly check, and the bot's
 *   server (`self-learning.ts`).
 * - `takeLease`, for one that asks again later. Learning does that every minute, and keeps
 *   its place in line until then (`Queued`). A job without a place gets the lease only when
 *   nobody waits: the days before learning began (`earlier-days.ts`), those from before a
 *   dataset began (`earlier-datasets.ts`) and the past prices of the underlyings
 *   (`underlying-values.ts`).
 *
 * Whoever leaves without a turn and comes back under the same name within `KEPT_MS` has
 * waited all the time. Otherwise a job that never gets there in one run would never get there.
 */
import { randomUUID } from "node:crypto"

import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isId, isMoment, listOf, orMissing, shape } from "@ktrader/db/check"

import type { Clock } from "../clock"
import { sleep } from "./report"

/**
 * The lease of every job that reads Kalshi's past in bulk: all that are named above. Kalshi
 * counts requests by address, so only one of them reads at a time, and together they
 * stay as slow as one.
 */
export const KALSHI_LEASE = "kalshi"

const SECOND = 1_000
/** How often a waiting job looks whether the lease is free. */
const LOOK_AGAIN_MS = 5 * SECOND
/** How long the place of a waiting job stands. It is renewed at every look, so one that crashed holds nobody up. */
const WANTED_MS = 3 * LOOK_AGAIN_MS
/** A little longer than a whole run of learning. The jobs that wait still have time for a day of data after it. */
export const LEASE_PATIENCE_MS = 300 * SECOND
/**
 * How long the time stays known at which a job came that left without a turn. It holds nobody
 * up. The rarest job comes once an hour (the pack job), and not always at the same minute.
 */
const KEPT_MS = 7_200 * SECOND
/**
 * What learning reads is what the bots trade by. So it comes before a job that has not
 * waited for this long yet.
 */
export const HEAD_START_MS = 300 * SECOND
/**
 * The place of the bot's server, for all that it reads. The name is its own: whoever asks
 * under the name of another job renews that job's place, or ends it.
 */
export const SERVER_PLACE = { name: "bot-server", headStartMs: HEAD_START_MS }
/** How long a job reads that takes turns before it looks whether somebody waits. */
export const TURN_MS = 120 * SECOND

/** A place in line. */
interface Place {
  name: string
  /** Whoever has the earliest one is next. */
  since: number
  /** Nobody else is held up from this moment on, unless the place is renewed. */
  until: number
}

interface Saved {
  holder: string
  /** Nobody else may start before this moment. */
  until: number
  /** The latest end of a place. A version from before there was a line knows nothing else about who waits. */
  wantedUntil: number
  /** Not in a document of such a version. */
  line?: Place[]
}

const isSaved = shape<Saved>({
  holder: isId,
  until: isMoment,
  wantedUntil: isMoment,
  line: orMissing(
    listOf(shape<Place>({ name: isId, since: isMoment, until: isMoment }))
  ),
})

const documentOf = (job: string) =>
  jsonDocument<Saved>(`jobs/leases/${job}.json`, (saved) => {
    if (typeof saved !== "object") return null
    // Documents from before jobs could wait do not have it.
    const whole: unknown = { wantedUntil: 0, ...saved }
    return isSaved(whole) ? whole : null
  })

export interface Lease {
  /** Gives the job back early. Does nothing when somebody else has it by now. */
  release(): Promise<void>
}

/** A place in line for a job that does not stay to wait, but comes back. */
export interface Queued {
  /** The same at every call, so that the job finds its place again. */
  name: string
  /** The place is lost when the job does not come back within this time. */
  forMs: number
  /** So much earlier than it came does the job stand in line. */
  headStartMs?: number
}

/**
 * Null when another run holds the job, or is before this one in line. With `queued` this
 * one stands in line then, and otherwise everybody who waits comes first.
 */
export async function takeLease(
  store: DocumentStore,
  job: string,
  now: number,
  until: number,
  queued?: Queued
): Promise<Lease | null> {
  if (!queued) return take(store, job, now, until, null)
  const { name, forMs, headStartMs = 0 } = queued
  const place = { name, since: now - headStartMs, until: now + forMs }
  const lease = await take(store, job, now, until, place)
  if (!lease) await standInLine(store, job, now, place)
  return lease
}

/** Everybody who waits, and who has left within `KEPT_MS`. The one who came first is the first. */
function lineAt(saved: Saved | null, now: number): Place[] {
  if (!saved) return []
  const { line = [], wantedUntil } = saved
  const places = line.toSorted((a, b) => a.since - b.since)
  // Somebody of a version without a line has renewed the word that they wait.
  if (!line.some(({ until }) => until >= wantedUntil))
    places.unshift({ name: "unnamed", since: 0, until: wantedUntil })
  return places.filter(
    ({ name, until }, i) =>
      until > now - KEPT_MS && (name !== "unnamed" || i === 0)
  )
}

const withLine = (saved: Omit<Saved, "wantedUntil">, line: Place[]): Saved => ({
  ...saved,
  line,
  wantedUntil: Math.max(0, ...line.map(({ until }) => until)),
})

async function take(
  store: DocumentStore,
  job: string,
  now: number,
  until: number,
  place: Place | null
): Promise<Lease | null> {
  const document = documentOf(job)
  const { value, etag } = await document.load(store)
  if (value && value.until > now) return null
  const line = lineAt(value, now)
  const own = line.find(({ name }) => name === place?.name) ?? place
  const others = line.filter((one) => one !== own)
  const isBefore = (one: Place): boolean =>
    one.until > now && (!own || one.since < own.since)
  if (others.some(isBefore)) return null
  const mine = withLine({ holder: randomUUID(), until }, others)
  const version = await document.replace(store, mine, etag)
  if (version === null) return null
  return {
    async release() {
      // Somebody who waits may write at the same moment. Their place has to stay.
      await updateDocument(store, document, (saved) =>
        saved?.holder === mine.holder ? { ...saved, until: 0 } : null
      )
    },
  }
}

/** Takes a place, or renews it. Whoever stands in line already keeps the time at which they came. */
const standInLine = (
  store: DocumentStore,
  job: string,
  now: number,
  place: Place
): Promise<void> =>
  updateDocument(store, documentOf(job), (saved) => {
    if (!saved) return null
    const line = lineAt(saved, now)
    const known = line.find(({ name }) => name === place.name)
    return withLine(saved, [
      ...line.filter((one) => one !== known),
      { ...place, since: known?.since ?? place.since },
    ])
  })

export interface WaitForLease {
  store: DocumentStore
  job: string
  clock: Clock
  /** When the lease runs out by itself. */
  until: number
  /** The same in every run, so that the next one keeps the place of this one. */
  name?: string
  /** So much earlier than it came does the job stand in line. */
  headStartMs?: number
  /** Nobody waits after this moment. Left out, a job waits for `LEASE_PATIENCE_MS`. */
  waitUntil?: number
  signal?: AbortSignal
}

/** Waits for its turn, `LEASE_PATIENCE_MS` at most. Null when it did not come. */
export async function waitForLease({
  store,
  job,
  clock,
  until,
  name = randomUUID(),
  headStartMs = 0,
  waitUntil = clock.now() + LEASE_PATIENCE_MS,
  signal,
}: WaitForLease): Promise<Lease | null> {
  const since = clock.now() - headStartMs
  for (;;) {
    const now = clock.now()
    const place = { name, since, until: now + WANTED_MS }
    const lease = await take(store, job, now, until, place)
    if (lease) return lease
    if (signal?.aborted || now + LOOK_AGAIN_MS > waitUntil) return null
    await standInLine(store, job, now, place)
    await sleep(clock, LOOK_AGAIN_MS)
  }
}

/** The lease was given to others in between and did not come back in time. The next run goes on. */
export class TurnLost extends Error {}

/** The lease of a job that lets others in between. */
export interface Turns extends Lease {
  /**
   * Call it before each piece of work that is saved by itself. When the turn has lasted
   * `TURN_MS` and somebody waits, they come first, and this waits for the next turn.
   * Whatever others may have changed has to be read again then. Throws `TurnLost`.
   */
  next(): Promise<void>
}

/**
 * Waits for the first turn like `waitForLease`. Null when it did not come, or when another
 * run of the same job (`name`) is not done yet: between two turns it is still at work.
 */
export async function takeTurns(
  request: WaitForLease & { name: string }
): Promise<Turns | null> {
  const { store, job, clock, name, until } = request
  const run = await takeLease(store, name, clock.now(), until)
  if (!run) return null
  let lease = await waitForLease(request)
  if (!lease) {
    await run.release()
    return null
  }
  let began = clock.now()
  return {
    async next() {
      const now = clock.now()
      if (lease && now - began < TURN_MS) return
      const { value } = await documentOf(job).load(store)
      if (lease && !lineAt(value, now).some(({ until }) => until > now)) return
      await lease?.release()
      lease = await waitForLease(request)
      if (!lease) throw new TurnLost("Other jobs took the rest of the time.")
      began = clock.now()
    },
    async release() {
      await lease?.release()
      await run.release()
    },
  }
}
