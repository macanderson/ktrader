/**
 * The record job: one shift of the recorder.
 *
 * Vercel starts it every five minutes. It opens a shift (`apps/recorder/src/shift`),
 * waits until the shift has ended and written its last parts, and answers with
 * counts. The shift itself is handed in, so that this file knows nothing about
 * sockets: it decides whether a shift may start, how long it lasts and what the
 * report says.
 *
 * A shift only reads. Nothing here can place an order.
 */
import type { JobReport, JobTools } from "../report"
import { finishedBy, reportOf } from "../report"
import type { ShiftPlan } from "./plan"
import { planShift, shiftsAtOnce } from "./plan"
import { whyOf } from "./words"

const SECOND = 1_000
/** The answer goes out this long before the function is cut off, whatever the shift is doing. */
const ANSWER_MARGIN = 3 * SECOND

/** What a shift says when it has ended. Counts and sentences, never a price or a market. */
export interface ShiftEnd {
  shift: string
  startedTs: number
  endedTs: number
  /** By stream: parts written and the lines in them. */
  streams: Record<string, { parts: number; lines: number }>
  /** Lines that were heard and never reached the store. */
  unwritten: number
  /** True when every stream's last part is in the store. */
  complete: boolean
  problems: string[]
}

/** A shift that is recording. */
export interface RunningShift {
  id: string
  /** Settles when the shift has ended and written what it could. It never rejects. */
  done: Promise<ShiftEnd>
  /** Ends the shift before its time. */
  end(): Promise<ShiftEnd>
}

export interface RecordOptions extends JobTools {
  /** Why there is no usable Kalshi key, in a sentence. Null when there is one. */
  keyProblem: string | null
  /** Set when a setting names an exchange that must never be recorded. */
  forbidden: string | null
  /** Settings that could not be used, one sentence each. The shift runs on the usual values. */
  settingsProblems: readonly string[]
  /** How long a shift lasts, as `readShiftMinutes` read it. */
  minutes: number
  /** How long after the end of the hour it started in a shift may record. The packer's `LATEST_END`. */
  latestEndMs: number
  /** Why the recording has one copy only, as `readSecondCopy` says it. Null when it has two. The pack job makes the copies. */
  oneCopyWhy: string | null
  /** Starts a shift that ends by itself as planned. */
  open: (plan: ShiftPlan) => RunningShift
}

export interface RecordDid {
  /** The shift's name. Null when none was started. */
  shift: string | null
  /** Why no shift was started. Null when one was. */
  notStarted: string | null
  /** How long it recorded. */
  recordedMs: number
  /** How long a shift is set to last, and how many record at once at that length. */
  minutes: number
  shiftsAtOnce: number
  streams: number
  parts: number
  lines: number
  /** Lines that were heard and did not reach the store. The other shifts have that time. */
  unwritten: number
  /** True when every stream's last part is in the store. */
  complete: boolean
  /** False when there is no second store: the recording is kept in one store only. */
  secondCopy: boolean
  /** What went wrong, one sentence each. */
  problems: string[]
}

export async function runRecord(
  options: RecordOptions
): Promise<JobReport<RecordDid>> {
  const { clock, store, deadline, minutes } = options
  const startedTs = clock.now()
  const did: RecordDid = {
    shift: null,
    notStarted: null,
    recordedMs: 0,
    minutes,
    shiftsAtOnce: shiftsAtOnce(minutes),
    streams: 0,
    parts: 0,
    lines: 0,
    unwritten: 0,
    complete: false,
    secondCopy: options.oneCopyWhy === null,
    problems: [...options.settingsProblems],
  }
  const nothing = (why: string): JobReport<RecordDid> =>
    reportOf("record", options, startedTs, {
      did: { ...did, notStarted: why },
      left: why,
    })

  // A setting that points at a forbidden exchange stops everything, also what would be allowed.
  if (options.forbidden !== null)
    return nothing(`Nothing is recorded. ${options.forbidden}`)
  if (store.kind === "memory")
    return nothing(
      "Nothing is recorded: the Blob store is not connected, so a shift has nowhere to keep its parts. Connect a private Blob store to the project on Vercel and deploy again."
    )
  if (options.keyProblem !== null)
    return nothing(
      `Nothing is recorded: Kalshi's order books need a key. ${options.keyProblem} Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again.`
    )
  const plan = planShift({
    now: startedTs,
    deadline,
    minutes,
    latestEndMs: options.latestEndMs,
  })
  if (plan === null)
    return nothing(
      "Nothing is recorded: the function has less than a minute and a half to run, which is too short for a shift. Give the record route its 800 seconds in vercel.json."
    )

  let shift: RunningShift
  try {
    shift = options.open(plan)
  } catch (error) {
    return nothing(`The shift could not start. ${whyOf(error)}`)
  }
  did.shift = shift.id
  const stop = (): void => {
    void shift.end()
  }
  options.signal?.addEventListener("abort", stop, { once: true })
  if (options.signal?.aborted) stop()
  const finished = await finishedBy(clock, deadline - ANSWER_MARGIN, shift.done)
  options.signal?.removeEventListener("abort", stop)

  if (options.oneCopyWhy !== null) did.problems.push(options.oneCopyWhy)
  if (!finished) {
    did.recordedMs = clock.now() - startedTs
    did.problems.push(
      "The shift was still writing when the function ran out of time."
    )
    return reportOf("record", options, startedTs, {
      did,
      left: "The shift did not finish writing its last parts. What it had stored is kept, and the other shifts have the rest.",
    })
  }
  const end = await shift.done
  const streams = Object.values(end.streams)
  did.recordedMs = end.endedTs - end.startedTs
  did.streams = streams.length
  did.parts = streams.reduce((sum, { parts }) => sum + parts, 0)
  did.lines = streams.reduce((sum, { lines }) => sum + lines, 0)
  did.unwritten = end.unwritten
  did.complete = end.complete
  did.problems.push(...end.problems)
  return reportOf("record", options, startedTs, {
    did,
    left: end.complete
      ? null
      : `${end.unwritten} lines did not reach the store. The other shifts have that time, or the packed hour marks it as a gap.`,
  })
}
