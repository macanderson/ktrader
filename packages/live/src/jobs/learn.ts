/**
 * Keeps what ktrader has learned up to date: how far to trust its own odds on
 * each series, and which rule each playbook would pick. Both read finished
 * markets from Kalshi, a day at a time at most, and save after every step.
 */
import type { DocumentStore } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"

import type { BarsLoader } from "../bars"
import { PAST_SERIES } from "../bars"
import type { Clock } from "../clock"
import { advancePlaybook } from "../playbook"
import type { Playbook } from "../playbook"
import { advanceTrust } from "../trust"
import { KALSHI_LEASE, takeLease } from "./lease"
import type { Lease } from "./lease"
import { abortAt } from "./report"

const SECOND = 1_000
/**
 * The longest step is six hours of hourly contracts, about 1,500 of Kalshi's
 * tokens: 75 seconds at the pace the jobs keep, and more when Kalshi is slow. A
 * step that is cut off has to be read all over again, so a second one only starts
 * when there is this much time for it.
 */
const LONGEST_STEP_MS = 200 * SECOND
/** How long after its end a run that never came back still blocks the next one. */
const LEASE_MARGIN_MS = 30 * SECOND

export interface LearnRequest {
  store: DocumentStore
  load: BarsLoader
  viewer: Viewer
  playbooks: readonly Playbook[]
  clock: Clock
  /** Stop reading from Kalshi at this moment. */
  until: number
  signal?: AbortSignal
}

export interface LearnReport {
  /** Steps that were added: a day of 15-minute windows or six hours of hourly contracts each. */
  steps: number
  state:
    | "up_to_date"
    /** There is more to read than fits into one run. The next run carries on. */
    | "behind"
    /** Another job is reading Kalshi's past right now: a run of this one, the datasets or the archive. */
    | "busy"
    /** Without the Blob store there is nowhere to keep what was learned. */
    | "no_file_storage"
  /** What went wrong, as one sentence. The next run tries again. */
  problem: string | null
}

class Busy extends Error {}

export async function learn(request: LearnRequest): Promise<LearnReport> {
  const { store, viewer, playbooks, clock, until } = request
  if (store.kind === "memory")
    return { steps: 0, state: "no_file_storage", problem: null }

  // Most minutes there is nothing new, and then nothing is written at all:
  // the lease is only taken when something has to be read from Kalshi.
  const reading: { lease: Lease | null; hasBegun: boolean } = {
    lease: null,
    hasBegun: false,
  }
  const load: BarsLoader = async (bars, signal, onWaiting) => {
    reading.hasBegun = true
    reading.lease ??= await takeLease(
      store,
      KALSHI_LEASE,
      clock.now(),
      until + LEASE_MARGIN_MS
    )
    if (!reading.lease) throw new Busy()
    return request.load(bars, signal, onWaiting)
  }

  const { signal, cancel } = abortAt(clock, until, request.signal)
  const now = (): number => clock.now()
  const advances = [
    ...PAST_SERIES.map(
      (series) => () => advanceTrust(store, series, load, now(), signal)
    ),
    ...playbooks.map(
      (playbook) => () =>
        advancePlaybook(store, viewer, playbook, load, now(), signal)
    ),
  ]
  const report: LearnReport = { steps: 0, state: "up_to_date", problem: null }
  try {
    for (let moved = true; moved;) {
      moved = false
      for (const advance of advances) {
        // Looking whether there is news costs nothing. Reading a second day does.
        const isShort = reading.hasBegun && until - now() < LONGEST_STEP_MS
        if (signal.aborted || isShort) return { ...report, state: "behind" }
        if (!(await advance())) continue
        moved = true
        report.steps += 1
      }
    }
    return report
  } catch (error) {
    if (error instanceof Busy) return { ...report, state: "busy" }
    if (signal.aborted) return { ...report, state: "behind" }
    return { ...report, state: "behind", problem: sentenceOf(error) }
  } finally {
    cancel()
    await reading.lease?.release().catch(() => undefined)
  }
}

/** An error as something that fits into a report. Kalshi's messages never hold a key. */
export const sentenceOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong."
