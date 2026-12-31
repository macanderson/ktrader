/**
 * Big orders against small ones over a stretch of time, one line per size class.
 * The sums are made in Postgres, so that the answer is four rows however long the
 * stretch is.
 */
import type { MarketKind, Micros, SizeTier } from "@ktrader/core"
import { SIZE_TIERS } from "@ktrader/core"
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import type { DocumentStore } from "./blob"
import type { Db } from "./client"
import { withPacked } from "./journal-packed"
import { type LeftOut, seriesOfTicker, without } from "./left-out"
import { outcomes, tierResults } from "./schema"

/** What one size class did over all markets that closed in a stretch of time. */
export interface TierTotal {
  tier: SizeTier
  markets: number
  orders: number
  /** Dollars spent on each side. */
  yes: Micros
  no: Micros
  /** What the class made after fees if everything was held to the result. */
  profit: Micros
  /** Price move in their favour after 60 seconds, in price units, averaged by dollars spent. */
  after60s: number | null
}

export interface TierTotalsQuery {
  /** Markets that closed after `from` and by `to`, in epoch ms. */
  from?: number
  to?: number
  kind?: MarketKind
  /** Only markets of these series. Left out: of every series. */
  series?: readonly string[]
  /** Markets that must not be part of any sum. */
  leftOut?: LeftOut
}

/** Largest size first. A class without a single order in the stretch is left out. */
export async function sumTiers(
  db: Db,
  store: DocumentStore,
  { from, to, kind, series, leftOut }: TierTotalsQuery = {}
): Promise<TierTotal[]> {
  const tiers = alias(tierResults, "tiers")
  const spent = sql`(${tiers.yes} + ${tiers.no})`
  const total = (value: typeof tiers.yes | typeof tiers.orders) =>
    sql`sum(${value})`.mapWith(Number)
  const measured = sql`filter (where ${tiers.after60s} is not null)`
  const source = await withPacked(db, store, "tierResults", { from, to })
  const rows = await db
    .select({
      tier: tiers.tier,
      markets: sql`count(*)`.mapWith(Number),
      orders: total(tiers.orders),
      yes: total(tiers.yes),
      no: total(tiers.no),
      profit: total(tiers.profit),
      after60s: sql<
        number | null
      >`(sum(${tiers.after60s} * ${spent}) ${measured} / nullif(sum(${spent}) ${measured}, 0))::float8`,
    })
    .from(source("tiers"))
    .leftJoin(outcomes, eq(outcomes.ticker, tiers.ticker))
    .where(
      and(
        from === undefined ? undefined : gt(tiers.closeTs, from),
        to === undefined ? undefined : lte(tiers.closeTs, to),
        kind && eq(outcomes.kind, kind),
        series && inArray(seriesOfTicker(tiers.ticker), [...series]),
        without(leftOut, seriesOfTicker(tiers.ticker), tiers.closeTs)
      )
    )
    .groupBy(tiers.tier)
  return rows.sort(
    (a, b) => SIZE_TIERS.indexOf(b.tier) - SIZE_TIERS.indexOf(a.tier)
  )
}
