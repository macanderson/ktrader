/** What every scheduled job answers with, and how it knows when to stop. */
import type { DocumentStore } from "@ktrader/db"

import type { Clock } from "../clock"

/** A part of the deployment that is not connected. */
export type Missing =
  /** The Blob store: nothing a job writes outlives the function. */
  | "file_storage"
  /** Postgres: the journal waits in the Blob store. */
  | "database"

export interface JobReport<Did> {
  job: string
  startedTs: number
  tookMs: number
  /** What is not connected. The job did what it could without it. */
  missing: Missing[]
  did: Did
  /** What is still to do, in plain words. Null when the job is up to date. */
  left: string | null
  /**
   * Why the run did not do what the job is there for, in plain words. The job then
   * answers 500 and the run does not count as a good one. Missing when it went well,
   * and when only something beside the main task went wrong.
   */
  failed?: string
  /**
   * What the run could not read, or not all of it, in words that fit "could not read all of …".
   * Empty when it read everything, and missing when it did not look or never says. A run is a good
   * one all the same, so health speaks up when something stays in here for a day (`UNREAD_LATE_MS`).
   */
  unread?: string[]
}

export interface JobTools {
  store: DocumentStore
  clock: Clock
  /** The job has to have answered by then. It stops a little earlier by itself. */
  deadline: number
  signal?: AbortSignal
}

/** Waits without holding anything up. */
export const sleep = (clock: Clock, ms: number): Promise<void> =>
  new Promise((resolve) => clock.after(ms, resolve))

/** Waits for `work`, but not past `ts`. False when it was not done by then, or failed. */
export function finishedBy(
  clock: Clock,
  ts: number,
  work: Promise<unknown>
): Promise<boolean> {
  return new Promise((resolve) => {
    const cancel = clock.after(Math.max(0, ts - clock.now()), () =>
      resolve(false)
    )
    const settle = (isDone: boolean) => () => {
      cancel()
      resolve(isDone)
    }
    work.then(settle(true), settle(false))
  })
}

/** An abort signal that fires at `ts`, or when `parent` does. */
export function abortAt(
  clock: Clock,
  ts: number,
  parent?: AbortSignal
): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  const cancelTimer = clock.after(Math.max(0, ts - clock.now()), abort)
  parent?.addEventListener("abort", abort, { once: true })
  if (parent?.aborted) abort()
  return {
    signal: controller.signal,
    cancel() {
      cancelTimer()
      parent?.removeEventListener("abort", abort)
    },
  }
}

/**
 * What went wrong in a job that reads several series or datasets, for its report.
 * `failed` has each one that failed with its sentence. When nothing could be read
 * and every attempt failed the same way, the cause is not one of them: the sentence
 * stands alone. Otherwise each sentence names what it is about.
 */
export function problemOf(
  failed: ReadonlyMap<string, string>,
  hasWorked: boolean
): string | null {
  if (failed.size === 0) return null
  const sentences = new Map<string, string[]>()
  for (const [name, sentence] of failed)
    sentences.set(sentence, [...(sentences.get(sentence) ?? []), name])
  const [only] = sentences.keys()
  if (sentences.size === 1 && !hasWorked && only !== undefined) return only
  return [...sentences]
    .map(([sentence, names]) => `${names.join(", ")}: ${sentence}`)
    .join(" ")
}

/** Puts the frame around what a job did. */
export function reportOf<Did>(
  job: string,
  { store, clock }: Pick<JobTools, "store" | "clock">,
  startedTs: number,
  rest: {
    did: Did
    left: string | null
    missing?: Missing[]
    failed?: string | null
    unread?: string[]
  }
): JobReport<Did> {
  const missing = new Set<Missing>(rest.missing)
  if (store.kind === "memory") missing.add("file_storage")
  return {
    job,
    startedTs,
    tookMs: clock.now() - startedTs,
    missing: [...missing],
    did: rest.did,
    left: rest.left,
    ...(rest.failed ? { failed: rest.failed } : {}),
    ...(rest.unread ? { unread: rest.unread } : {}),
  }
}
