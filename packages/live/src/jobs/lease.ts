/**
 * One run at a time. A job that reads a lot from Kalshi takes a lease first, so
 * that a second run started in the meantime leaves the work to the first one.
 * A lease runs out by itself: a run that crashed blocks nobody for long.
 *
 * Learning asks for Kalshi's lease every minute, the datasets, the archive, the nights and
 * the books at most a few times an hour. So these four wait for it (`waitForLease`), and while somebody
 * waits nobody else gets it. Without that, learning that is behind takes it every time.
 * Learning, the earlier days and the recorder's nightly check only take it when it is
 * free (`takeLease`).
 */
import { randomUUID } from "node:crypto"

import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isId, isMoment, shape } from "@ktrader/db/check"

import type { Clock } from "../clock"
import { sleep } from "./report"

/**
 * The lease of every job that reads Kalshi's past in bulk: the seven named above. Kalshi
 * counts requests by address, so only one of them reads at a time, and together they
 * stay as slow as one.
 */
export const KALSHI_LEASE = "kalshi"

const SECOND = 1_000
/** How often a waiting job looks whether the lease is free. */
const LOOK_AGAIN_MS = 5 * SECOND
/** How long the word of a waiting job stands. It is renewed at every look, so one that crashed holds nobody up. */
const WANTED_MS = 3 * LOOK_AGAIN_MS
/** A little longer than a whole run of learning. The jobs that wait still have time for a day of data after it. */
export const LEASE_PATIENCE_MS = 300 * SECOND

interface Saved {
  holder: string
  /** Nobody else may start before this moment. */
  until: number
  /** Somebody waits for the lease until this moment: only who waits may take it. */
  wantedUntil: number
}

const isSaved = shape<Saved>({
  holder: isId,
  until: isMoment,
  wantedUntil: isMoment,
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

/** Null when another run holds the job, or waits for it. */
export const takeLease = (
  store: DocumentStore,
  job: string,
  now: number,
  until: number
): Promise<Lease | null> => take(store, job, now, until, false)

async function take(
  store: DocumentStore,
  job: string,
  now: number,
  until: number,
  hasWaited: boolean
): Promise<Lease | null> {
  const document = documentOf(job)
  const { value, etag } = await document.load(store)
  if (value && value.until > now) return null
  if (value && value.wantedUntil > now && !hasWaited) return null
  const mine: Saved = { holder: randomUUID(), until, wantedUntil: 0 }
  const version = await document.replace(store, mine, etag)
  if (version === null) return null
  return {
    async release() {
      // Somebody who waits may write at the same moment. Their word has to stay.
      await updateDocument(store, document, (saved) =>
        saved?.holder === mine.holder ? { ...saved, until: 0 } : null
      )
    },
  }
}

export interface WaitForLease {
  store: DocumentStore
  job: string
  clock: Clock
  /** When the lease runs out by itself. */
  until: number
  signal?: AbortSignal
}

/** Waits for its turn, `LEASE_PATIENCE_MS` at most. Null when it did not come. */
export async function waitForLease({
  store,
  job,
  clock,
  until,
  signal,
}: WaitForLease): Promise<Lease | null> {
  const giveUp = clock.now() + LEASE_PATIENCE_MS
  for (;;) {
    const now = clock.now()
    const lease = await take(store, job, now, until, true)
    if (lease) return lease
    if (signal?.aborted || now + LOOK_AGAIN_MS > giveUp) return null
    await updateDocument(store, documentOf(job), (saved) =>
      saved ? { ...saved, wantedUntil: now + WANTED_MS } : null
    )
    await sleep(clock, LOOK_AGAIN_MS)
  }
}
