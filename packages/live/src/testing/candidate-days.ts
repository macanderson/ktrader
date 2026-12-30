/**
 * Made-up saved days for the tests of the judge of the candidates: finished 15-minute
 * windows that a rule trades in, and what other jobs leave beside them in the store.
 * The days themselves are saved with `saveDays` of `./gap-days`, which also says where
 * the made-up days begin (`BEGIN`).
 */
import type { MarketBars } from "@ktrader/core"
import { PARTS } from "@ktrader/core/learning/trust"
import type { Trust } from "@ktrader/core/learning/trust"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M, coinOfTicker } from "@ktrader/kalshi/coins"

import { DATASETS } from "../jobs/history"
import type { DatasetPlan } from "../jobs/history"
import { NIGHTLY_COINS } from "../jobs/nights"
import { windowAt } from "./fake-past"
import { BEGIN, DAY, saveDays } from "./gap-days"

const MINUTE = 60_000
export const WINDOW = 15 * MINUTE

/** The id of the coin of a series: `Coin.id`. */
export const coinOf = ({ series }: Pick<DatasetPlan, "series">): string =>
  coinOfTicker(series)?.id ?? ""

const isNightly = (plan: DatasetPlan): boolean =>
  NIGHTLY_COINS.some(({ id }) => id === coinOf(plan))
const named = DATASETS.filter(
  ({ kind, series }) => kind === "updown" && series !== BITCOIN_15M.series
)
const [first, second] = named.filter(isNightly)
const third = named.find((plan) => !isNightly(plan))
if (!first || !second || !third)
  throw new Error(
    "The tests of the judge need two up-or-down series of coins with nightly numbers, and one of a coin without."
  )
/** Two saved series that a candidate can name. Bitcoin's 15-minute series waits for a test. */
export const ONE: DatasetPlan = first
export const OTHER: DatasetPlan = second
/** One more, of a coin for which no nightly numbers are learned (`NIGHTLY_COINS`). */
export const NO_NIGHTS: DatasetPlan = third

/** A moment of the made-up day `day`. */
export const momentOf = (day: number, ms = 0): number => BEGIN + day * DAY + ms

/**
 * The first `count` windows of the made-up day `day`: they close every 15 minutes from
 * 00:15 on. Both sides cost 50 cents, and up wins seven times out of ten (`windowAt`).
 * With `nightly`, the nightly numbers gave odds too.
 */
export const windowsOf = (
  day: number,
  count = 8,
  changes: Partial<MarketBars> = {},
  nightly?: number
): MarketBars[] =>
  Array.from({ length: count }, (_, at) => ({
    ...windowAt(momentOf(day, (at + 1) * WINDOW), 0.5, nightly),
    ...changes,
  }))

/**
 * Saves one made-up day of every up-or-down series, so that a candidate can name each one
 * that the watch does not wait with (`readCandidateDoor`).
 */
export async function saveFirstDays(store: DocumentStore): Promise<void> {
  for (const { kind, id } of DATASETS)
    if (kind === "updown") await saveDays(store, id, [windowsOf(0, 1)])
}

/** Our odds have all of the say, in every part of a contract's life. */
export const FULL_TRUST: Trust = PARTS.map(() => ({ share: 1, error: 0 }))
/** Half of the say. */
export const HALF_TRUST: Trust = PARTS.map(() => ({ share: 0.5, error: 0 }))
/** No say: the price alone decides. */
export const NO_TRUST: Trust = PARTS.map(() => ({ share: 0, error: 0 }))

/**
 * Leaves the trust in our odds the way the learner does: it has counted everything
 * that closed by `through`, and keeps these nights.
 */
export async function leaveTrust(
  store: DocumentStore,
  series: string,
  through: number,
  nights: readonly { ts: number; trust: Trust }[],
  numbers?: Numbers
): Promise<void> {
  await store.write(
    `trust/${numbers === "nightly" ? "nightly/" : ""}${series}.json`,
    JSON.stringify({ through, learned: null, nights })
  )
}

/** Says in "jobs/history.json" that every saved day before the made-up day `day` has the odds of the nightly numbers, or never gets them. */
export async function sayNightlyThrough(
  store: DocumentStore,
  dataset: string,
  day: number
): Promise<void> {
  const found = await store.read("jobs/history.json")
  const before = found
    ? (JSON.parse(new TextDecoder().decode(found.body)) as {
        through?: Record<string, number>
        lockedFrom?: Record<string, number>
        nightly?: Record<string, number>
      })
    : null
  await store.write(
    "jobs/history.json",
    JSON.stringify({
      through: before?.through ?? {},
      lockedFrom: before?.lockedFrom ?? {},
      nightly: { ...before?.nightly, [dataset]: momentOf(day) },
    })
  )
}
