/**
 * One run at a time. A job that reads a lot from Kalshi takes a lease first, so
 * that a second run started in the meantime leaves the work to the first one.
 * A lease runs out by itself: a run that crashed blocks nobody for long.
 */
import { randomUUID } from "node:crypto"

import { isId, isMoment, shape } from "@ktrader/db/check"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"

/**
 * The lease of every job that reads Kalshi's past in bulk: learning, the
 * datasets and the archive. Kalshi counts requests by address, so only one of
 * them reads at a time, and together they stay as slow as one.
 */
export const KALSHI_LEASE = "kalshi"

interface Saved {
  holder: string
  /** Nobody else may start before this moment. */
  until: number
}

const isSaved = shape<Saved>({ holder: isId, until: isMoment })

const documentOf = (job: string) =>
  jsonDocument<Saved>(`jobs/leases/${job}.json`, (saved) =>
    isSaved(saved) ? saved : null
  )

export interface Lease {
  /** Gives the job back early. Does nothing when somebody else has it by now. */
  release(): Promise<void>
}

/** Null when another run holds the job. */
export async function takeLease(
  store: DocumentStore,
  job: string,
  now: number,
  until: number
): Promise<Lease | null> {
  const document = documentOf(job)
  const { value, etag } = await document.load(store)
  if (value && value.until > now) return null
  const mine: Saved = { holder: randomUUID(), until }
  const version = await document.replace(store, mine, etag)
  if (version === null) return null
  return {
    async release() {
      const found = await document.load(store)
      if (found.value?.holder !== mine.holder) return
      await document.replace(store, { ...mine, until: 0 }, found.etag)
    },
  }
}
