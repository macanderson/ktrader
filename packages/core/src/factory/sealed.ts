/**
 * The markets that no reading may touch, because a test that is running has to be the first to see them
 * (I12 of the factory). The judge asks before it opens a day, and again for what was in it.
 *
 * Bitcoin's line stands here, so that a list that is missing or cut short never opens it. All others come
 * from the list of the private repository. A line opens when its test has run, never by a date: whoever says
 * `hasRun` has looked for the result.
 */
import type { MarketBars } from "../backtest"
import { seriesOf } from "./program"

export interface Seal {
  /** With `*` at its end: every series that begins so. */
  series: readonly string[]
  /** Markets that closed later than this are shut. */
  from: number
  /** Once the test has run, markets that opened at this moment or later are open. Null while nobody has said. */
  countsFrom: number | null
  /** What the test is called in the list of those that have run. */
  test: string
}

/** The January test reads the days up to 16 January. From the 18th on they count, as `COUNTS_FROM` of the candidates' door says. */
export const BITCOIN_SEAL: Seal = {
  series: ["KXBTC15M", "KXBTC5M"],
  from: Date.UTC(2026, 11, 6),
  countsFrom: Date.UTC(2027, 0, 18),
  test: "january",
}

/** However a name is written, it is the same market. */
const plainSeries = (ticker: string): string =>
  seriesOf(ticker.trim().toUpperCase()).trim()

const isIn = (ticker: string, series: string): boolean =>
  series.endsWith("*")
    ? plainSeries(ticker).startsWith(plainSeries(series.slice(0, -1)))
    : plainSeries(ticker) === plainSeries(series)

/** Why these markets may not be read, in one sentence. Null when they may. */
export function sealProblem(
  markets: readonly Pick<MarketBars, "ticker" | "openTs" | "closeTs">[],
  seals: readonly Seal[],
  hasRun: ReadonlySet<string>
): string | null {
  for (const { ticker, openTs, closeTs } of markets)
    for (const { series, from, countsFrom, test } of [BITCOIN_SEAL, ...seals])
      if (
        series.some((one) => isIn(ticker, one)) &&
        // Written so that a moment that is no number is shut.
        !(closeTs <= from) &&
        !(hasRun.has(test) && countsFrom !== null && openTs >= countsFrom)
      )
        return `${seriesOf(ticker)} is sealed for the test "${test}".`
  return null
}

const DAY = 86_400_000

/** The same for whole UTC days of these series, before anything is opened. A day is its first moment. */
export const sealedDays = (
  series: readonly string[],
  days: readonly number[],
  seals: readonly Seal[],
  hasRun: ReadonlySet<string>
): string | null =>
  sealProblem(
    series.flatMap((ticker) =>
      days.map((day) => ({ ticker, openTs: day, closeTs: day + DAY }))
    ),
    seals,
    hasRun
  )
