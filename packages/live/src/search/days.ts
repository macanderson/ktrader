/**
 * The saved days that a search may read, and nothing else. Every reading of the loop comes
 * through here, so a day that is shut cannot be opened by a plan that names it.
 *
 * Shut are the sealed weeks of Bitcoin's short markets (`../jobs/seal.ts`, as for an agent),
 * the locked days of a dataset, and the days that a registered experiment keeps for itself
 * (`RESERVED`). Each series has its own days for the search and the check, in its own plan.
 */
import type { MarketBars } from "@ktrader/core"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"

import { DATASETS } from "../jobs/history"
import { loadWholeDataset } from "../jobs/kept-days"
import { marketsOf } from "../jobs/score-days"
import { sealedAfter } from "../jobs/seal"

/** No search reads a market that closes after this, whatever its series: the days of 30 November 2026 on are locked for rules. */
export const SEARCH_SHUT_FROM = Date.UTC(2026, 10, 30)

/** Days that a registered experiment keeps for its one reading. Take a line out when the experiment is recorded as done. */
export const RESERVED: readonly {
  experiment: string
  series: RegExp
  /** Nothing that closes after this is read. */
  from: number
}[] = [
  {
    experiment: "currencies-on-new-evenings",
    // Every currency pair, so that no name of a series is forgotten.
    series: /^KX(EUR|GBP|USD|AUD|NZD)[A-Z]{3}15M$/,
    from: Date.UTC(2026, 11, 31, 21),
  },
]

/** The moment after which nothing of a dataset may be read, by what the repository shuts. */
export function shutFrom(series: string): number {
  const reserved = RESERVED.filter((one) => one.series.test(series))
  return Math.min(
    SEARCH_SHUT_FROM,
    sealedAfter(series, "agent"),
    ...reserved.map(({ from }) => from)
  )
}

/** Why a dataset cannot be searched. Null when it can. */
export function datasetProblem(id: string): string | null {
  const plan = DATASETS.find((one) => one.id === id)
  if (!plan) return `There is no dataset ${id}.`
  return plan.windows === undefined
    ? null
    : `${id} holds many contracts an hour that settle together, and the search has no form for those yet.`
}

export interface Span {
  from: number
  to: number
}

const DAY = 86_400_000

/** The first UTC day of a span that is neither saved nor known to have had no market. Null when none is missing. */
export function missingDay(
  { shards, emptyDays }: Pick<DatasetManifest, "shards" | "emptyDays">,
  { from, to }: Span
): number | null {
  // A day is known by the close of its last market, which can be the midnight that ends it.
  const known = new Set(
    [...shards, ...(emptyDays ?? [])].map((one) =>
      Math.floor((one.to - 1) / DAY)
    )
  )
  for (let day = Math.floor(from / DAY); day * DAY < to; day++)
    if (!known.has(day)) return day * DAY
  return null
}

/**
 * The markets of a dataset that close in a span, oldest first. Throws when a day in it is
 * missing: two rounds on different days would not be one search.
 */
export async function marketsIn(
  store: DocumentStore,
  id: string,
  { from, to }: Span,
  signal: AbortSignal
): Promise<MarketBars[]> {
  const series = DATASETS.find((one) => one.id === id)?.series
  if (!series || datasetProblem(id))
    throw new Error(`${id} cannot be searched.`)
  if (to > shutFrom(series))
    throw new Error(`Days of ${id} that are shut were asked for.`)
  const manifest = await loadWholeDataset(store, id)
  if (!manifest) throw new Error(`There are no saved days of ${id}.`)
  const lost = missingDay(manifest, { from, to })
  if (lost !== null)
    throw new Error(
      `${id} has no saved day ${new Date(lost).toISOString().slice(0, 10)}, and a plan needs all of its days.`
    )
  const markets = await marketsOf(
    { store, manifest, signal },
    manifest.shards.filter(
      (day) => day.to > from && day.from < to && day.to <= to
    )
  )
  return markets.filter(({ closeTs }) => closeTs > from && closeTs <= to)
}
