/**
 * The pack job: joins what the shifts recorded into the recorder's hourly
 * files, and runs the recorder's nightly check once a day.
 *
 * Vercel starts it ten minutes past every hour. The packer and the check are
 * handed in (`apps/recorder/src/shift`): this file decides what runs, how much
 * time each gets and what the report says. Parts are deleted by the packer
 * only, and only after every store that is set up has read the packed hour
 * back with the same checksum.
 */
import type { DocumentStore } from "@ktrader/db"

import { KALSHI_LEASE, waitForLease } from "../lease"
import type { JobReport, JobTools } from "../report"
import { abortAt, reportOf } from "../report"
import { NO_SECOND_COPY } from "./second"
import { whyOf } from "./words"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/**
 * No new hour is begun this long before the function is cut off. The busiest
 * stream has millions of lines an hour, and one that is cut off starts over.
 */
const PACK_MARGIN = 3 * MINUTE
/** The nightly check reads a day of every family from Kalshi. It is not started with less time than this, and waits for its turn no longer than that. */
const NIGHTLY_NEEDS = 5 * MINUTE
/** And is told to stop this long before the function is cut off. */
const NIGHTLY_MARGIN = 20 * SECOND
/** The lease on Kalshi's bulk allowance runs out by itself this long after the function's limit. */
const LEASE_MARGIN = 30 * SECOND
/** More sentences than this are not worth an answer. */
const MOST_PROBLEMS = 20

/** One hour of one stream that this run packed or finished. */
export interface PackedHour {
  stream: string
  hour: string
  /** How many shifts' parts went into it. 0 when it was only finished, not joined, in this run. */
  shifts: number
  lines: number
  bytes: number
  gaps: number
  copies: { primary: boolean; second: boolean }
}

/** What the packer says it did. Names of streams, hours and counts. */
export interface PackSummary {
  hasSecondCopy: boolean
  packed: PackedHour[]
  removedParts: number
  lateParts: number
  badParts: number
  /** Hours that have parts and are not packed yet, as "stream hour". */
  waiting: string[]
  problems: string[]
}

export interface NightlySummary {
  day: string
  ran: boolean
  /** The line for the owner. Null when the check did not run. */
  line: string | null
  /** True when the webhook took the line. Null when there is none, or the check did not run. */
  posted: boolean | null
  /** Why it did not run. Null when it did. */
  why: string | null
}

export interface PackOptions extends JobTools {
  /** The second private Blob store. Null when there is none to use. */
  second: DocumentStore | null
  /** Why there is none, as `readSecondCopy` says it. Null when there is one. */
  oneCopyWhy: string | null
  /** How long after its end an hour is packed. The packer's `PACK_AFTER`. */
  packAfterMs: number
  /** Packs every hour that is ready. Begins no hour after `deadline`. */
  pack: (input: {
    primary: DocumentStore
    second: DocumentStore | null
    deadline: number
  }) => Promise<PackSummary>
  /**
   * Runs the nightly check for the day that is due, unless it ran before.
   * `turn` is asked before it reads from Kalshi. It waits for a few minutes at most, and
   * answers null when the turn did not come.
   */
  nightly: (input: {
    primary: DocumentStore
    second: DocumentStore | null
    waiting: readonly string[]
    turn: () => Promise<(() => Promise<void>) | null>
    signal: AbortSignal
  }) => Promise<NightlySummary>
}

export interface PackDid {
  /** Hours of single streams that were packed or finished in this run. */
  packed: PackedHour[]
  /** How many of them have a gap. */
  withGaps: number
  removedParts: number
  lateParts: number
  badParts: number
  /** Hours that should have been packed by now and are not, as "stream hour". */
  overdue: string[]
  /** False when there is no second store: every hour is kept in one store only. */
  secondCopy: boolean
  nightly: NightlySummary | null
  problems: string[]
}

const isOverdue = (
  label: string,
  now: number,
  packAfterMs: number
): boolean => {
  const start = Date.parse(`${label.split(" ")[1] ?? ""}:00:00Z`)
  return Number.isFinite(start) && now >= start + HOUR + packAfterMs
}

export async function runPack(
  options: PackOptions
): Promise<JobReport<PackDid>> {
  const { clock, store, deadline, second } = options
  const startedTs = clock.now()
  const did: PackDid = {
    packed: [],
    withGaps: 0,
    removedParts: 0,
    lateParts: 0,
    badParts: 0,
    overdue: [],
    secondCopy: second !== null,
    nightly: null,
    problems: [],
  }
  const done = (left: string | null): JobReport<PackDid> =>
    reportOf("pack", options, startedTs, {
      did: { ...did, problems: did.problems.slice(0, MOST_PROBLEMS) },
      left,
    })

  if (store.kind === "memory")
    return done(
      "Nothing is packed: the Blob store is not connected, so there are no parts to join. Connect a private Blob store to the project on Vercel and deploy again."
    )
  if (second === null) did.problems.push(options.oneCopyWhy ?? NO_SECOND_COPY)

  let summary: PackSummary
  try {
    summary = await options.pack({
      primary: store,
      second,
      deadline: deadline - PACK_MARGIN,
    })
  } catch (error) {
    did.problems.push(`The packer stopped. ${whyOf(error)}`)
    return done(
      "The hours that are ready were not packed. Their parts are kept and the next run tries again."
    )
  }
  did.packed = summary.packed
  did.withGaps = summary.packed.filter(({ gaps }) => gaps > 0).length
  did.removedParts = summary.removedParts
  did.lateParts = summary.lateParts
  did.badParts = summary.badParts
  did.problems.push(...summary.problems)
  const now = clock.now()
  did.overdue = summary.waiting.filter((label) =>
    isOverdue(label, now, options.packAfterMs)
  )

  if (deadline - clock.now() < NIGHTLY_NEEDS)
    did.nightly = {
      day: "",
      ran: false,
      line: null,
      posted: null,
      why: "There was too little time left for the nightly check. The next run looks again.",
    }
  else {
    const stop = abortAt(clock, deadline - NIGHTLY_MARGIN, options.signal)
    try {
      did.nightly = await options.nightly({
        primary: store,
        second,
        waiting: summary.waiting,
        signal: stop.signal,
        // Learning, the datasets and the archive read Kalshi's past in bulk too: one at a time.
        // While they catch up somebody nearly always reads or waits, and this asks once an
        // hour. So it stands in line, and keeps its place there until the next run. It waits as
        // long as this run can: one piece of work of another job takes more than six minutes
        // while Kalshi refuses most requests, and only then does that job let others in.
        turn: async () => {
          const lease = await waitForLease({
            store,
            job: KALSHI_LEASE,
            name: "nightly-check",
            clock,
            until: deadline + LEASE_MARGIN,
            waitUntil: deadline - NIGHTLY_NEEDS,
            signal: stop.signal,
          })
          return lease ? () => lease.release() : null
        },
      })
    } catch (error) {
      did.problems.push(
        stop.signal.aborted
          ? "The nightly check ran out of time. The next run starts it again."
          : `The nightly check stopped. ${whyOf(error)} The next run starts it again.`
      )
    } finally {
      stop.cancel()
    }
  }

  const left =
    did.overdue.length > 0
      ? `${did.overdue.length} hours are not packed yet. Their parts are kept and the next run tries again.`
      : summary.packed.some(
            ({ copies }) =>
              !copies.primary || (second !== null && !copies.second)
          )
        ? "Not every copy read back right. The parts of those hours are kept and the next run checks again."
        : null
  return done(left)
}
