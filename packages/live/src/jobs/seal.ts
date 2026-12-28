/**
 * The weeks the research set aside for one honest test of the strategy:
 * 15-minute windows from 6 December 2026. Until that test has been run, nothing
 * may look at them: no backtest, no chart, no summary.
 *
 * Hourly contracts were set aside from 17 December 2026 as well. The owner opened
 * them on 28 December 2026, because the test is only about 15-minute windows.
 *
 * They are still saved, unopened, because Kalshi forgets its minute prices
 * after about seven weeks.
 */
const DAY = 24 * 60 * 60_000

/** The day the test is due. From then on these weeks are data like any other. */
export const SEALED_UNTIL = Date.UTC(2027, 0, 17)

const SEALED_FROM: Record<string, number> = {
  KXBTC15M: Date.UTC(2026, 11, 6),
}

/**
 * What is sealed at `now`: every series with sealed markets, each with the
 * moment after which its markets are sealed. One that closes at the moment is
 * not. Empty once the test is due, and the same before the weeks began: what
 * will be sealed already is.
 *
 * Everything below asks this. A query takes it as `leftOut` and hands it to
 * Postgres, so that a sealed row is never read at all.
 */
export const sealedSeries = (now: number): Readonly<Record<string, number>> =>
  now < SEALED_UNTIL ? SEALED_FROM : {}

/** Markets of this series that close after the answer are sealed at `now`. Infinity when none are. */
export const sealedFrom = (series: string, now: number): number =>
  sealedSeries(now)[series] ?? Infinity

/** Whether a market of this series that closes at `closeTs` is sealed at `now`. */
export const isSealedMarket = (
  series: string,
  closeTs: number,
  now: number
): boolean => closeTs > sealedFrom(series, now)

/** Whether the UTC day "2026-12-20" of a series holds markets that are sealed at `now`. */
export const isSealedDay = (
  series: string,
  day: string,
  now: number
): boolean => Date.parse(day) + DAY > sealedFrom(series, now)

/** What is held back at the moment, for a page to say so. */
export interface HeldBack {
  /** The day the test is due, in epoch ms. From then on nothing is held back. */
  until: number
  /** By series: its markets that close after this moment are left out. */
  from: Readonly<Record<string, number>>
}

/** Null when nothing is held back at `now`. */
export const heldBack = (now: number): HeldBack | null => {
  const from = sealedSeries(now)
  return Object.keys(from).length > 0 ? { until: SEALED_UNTIL, from } : null
}
