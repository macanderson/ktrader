/**
 * The weeks the research set aside for one honest test of the strategy:
 * 15-minute windows from 6 December 2026 and hourly contracts from 17 December
 * 2026. Until that test has been run, nothing may look at them: no backtest, no
 * chart, no summary.
 *
 * They are still saved, unopened, because Kalshi forgets its minute prices
 * after about seven weeks.
 */
import type { LeftOut } from "@ktrader/db"

const DAY = 24 * 60 * 60_000

/** The day the test is due. From then on these weeks are data like any other. */
export const SEALED_UNTIL = Date.UTC(2027, 0, 17)

const SEALED_FROM: Record<string, number> = {
  KXBTC15M: Date.UTC(2026, 11, 6),
  KXBTCD: Date.UTC(2026, 11, 17),
  KXBTC: Date.UTC(2026, 11, 17),
}

/** Markets of this series that close after the answer are sealed at `now`. Infinity when none are. */
export const sealedFrom = (series: string, now: number): number =>
  now < SEALED_UNTIL ? (SEALED_FROM[series] ?? Infinity) : Infinity

/** Whether the UTC day "2026-12-20" of a series holds markets that are sealed at `now`. */
export const isSealedDay = (
  series: string,
  day: string,
  now: number
): boolean => Date.parse(day) + DAY > sealedFrom(series, now)

/**
 * The markets that are sealed at `now`, the way the journal's queries take
 * them. A page that sums up or lists finished markets passes this on, so that
 * the rows are never read. Empty from the day the test is due.
 */
export const sealedMarkets = (now: number): LeftOut[] =>
  now < SEALED_UNTIL
    ? Object.entries(SEALED_FROM).map(([series, after]) => ({ series, after }))
    : []
