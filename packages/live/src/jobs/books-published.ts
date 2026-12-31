/**
 * The results that Kalshi published, for the check of the books. Each market is asked
 * about once a run, and only while the job has its turn with the other bulk readers.
 */
import { endingOf } from "@ktrader/core"
import type { PublishedResult } from "@ktrader/core/records/books-check"
import type { KalshiRest } from "@ktrader/kalshi/rest"

import { KALSHI_LEASE, waitForLease } from "./lease"
import type { Lease } from "./lease"
import type { JobTools } from "./report"

/** The most markets that Kalshi takes in one request. */
const AT_ONCE = 100
const LEASE_MARGIN_MS = 30_000

export interface PublishedResults {
  /** What is known so far, by ticker. A market that Kalshi does not name is not in it. */
  readonly known: ReadonlyMap<string, PublishedResult>
  /** Looks up those that nobody asked about yet. False when the turn did not come: then nothing was asked, and nobody waits again in this run. */
  ask(tickers: Iterable<string>): Promise<boolean>
  /** Gives the turn back. */
  end(): Promise<void>
}

export function publishedResults(
  rest: Pick<KalshiRest, "markets">,
  { store, clock, deadline, signal }: JobTools
): PublishedResults {
  const known = new Map<string, PublishedResult>()
  const asked = new Set<string>()
  let lease: Lease | null = null
  let isBusy = false
  return {
    known,
    async ask(tickers) {
      const open = [...new Set(tickers)].filter((ticker) => !asked.has(ticker))
      if (open.length === 0) return true
      if (!lease && !isBusy) {
        lease = await waitForLease({
          ...{ store, job: KALSHI_LEASE, name: "books", clock, signal },
          until: deadline + LEASE_MARGIN_MS,
        })
        isBusy = lease === null
      }
      if (isBusy) return false
      for (let at = 0; at < open.length; at += AT_ONCE) {
        const some = open.slice(at, at + AT_ONCE)
        for (const { spec, settledTs } of await rest.markets(
          { tickers: some },
          signal
        ))
          known.set(spec.ticker, {
            ticker: spec.ticker,
            closeTs: spec.closeTs,
            settledTs: settledTs ?? null,
            result: endingOf(spec),
          })
        for (const ticker of some) asked.add(ticker)
      }
      return true
    },
    async end() {
      await lease?.release().catch(() => undefined)
    },
  }
}
