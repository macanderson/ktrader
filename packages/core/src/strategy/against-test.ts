/**
 * Whether a bot finds what the tests of its strategies found: as many trades, and as much
 * on each contract. Both go by what the tests had shown before the first day of the
 * run, so a test that is made again later cannot change what was expected of it.
 *
 * Trades are counted as markets, because a rule can buy several times in one: a contract, or
 * for a ladder rule its hour, as `DayTally.markets` counts them.
 */
import type { BacktestStats, BacktestTrade } from "../backtest"
import type { LedgerTrade } from "../records/run-ledger"
import type { RuleMarket } from "../rule"
import { type DayTally, summarize, summarizeDays } from "../sim/stats"
import { newYorkDay } from "../time"
import type { Micros, Qty } from "../units"
import { compareWithTest, type Comparison, replayedLedger } from "./compare"

const DAY = 86_400_000
/** With fewer expected trades than this, one more or less changes the ratio too much to say anything. */
export const RATIO_TRADES = 5
/** The days that a test needs before the run, to tell how many trades a day brings. */
export const RATIO_DAYS = 5

/** One strategy of the run on one series, with the test of exactly that. */
export interface TestedPart {
  leg: string | null
  series: string
  market: RuleMarket
  /** Everything that closed after `from` and until `through` was replayed. Null when nothing was. */
  test: { from: number; through: number; days: readonly DayTally[] } | null
}

export interface TradeRatio {
  /** Markets that the bot traded. */
  found: number
  /** How many the tests would have traded in the same time, and how far that can be off, with 95% certainty. */
  expected: number
  margin: number
  /** `found` as a share of `expected`. */
  ratio: number
  verdict: "too_early" | "fewer" | "in_line" | "more"
}

export interface AgainstTest {
  /** Null when a part of the run had no test before it began. */
  trades: TradeRatio | null
  /** The profit for one contract against the tests, over the trades that have a test. */
  profit: Comparison
  /** What those trades made, and what the tests had promised for the same contracts. Null without one. */
  money: { made: Micros; promised: Micros } | null
  /** What those trades made on one contract after fees, in price units. Null without one, and without a test. */
  madeEdge: number | null
  /** What the tests made on one contract, in price units, weighted by what the bot bought where. Null without a test. */
  testedEdge: number | null
}

/** "KXBTCD-26DEC3017-T98000" is a strike of the hour "KXBTCD-26DEC3017". */
export const marketOf = (ticker: string, market: RuleMarket): string =>
  market === "ladder" ? ticker.slice(0, ticker.lastIndexOf("-")) : ticker

const nextDay = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10)

/** The whole New York days of a test before the day that a run began on, those without a trade too. `end` is the day after the last of them. */
export function daysBefore(
  { from, through, days }: NonNullable<TestedPart["test"]>,
  startedTs: number
): { days: DayTally[]; count: number; end: string } {
  const first = nextDay(newYorkDay(from))
  const end = [newYorkDay(startedTs), newYorkDay(through)].sort()[0] ?? first
  return {
    days: days.filter(({ day }) => day >= first && day < end),
    count: Math.max(0, Math.round((Date.parse(end) - Date.parse(first)) / DAY)),
    end,
  }
}

/** The markets a day of a test, and how much that number moves from day to day. */
function paceOf({ days, count }: { days: DayTally[]; count: number }): {
  mean: number
  variance: number
} {
  const sum = days.reduce((total, { markets }) => total + markets, 0)
  const mean = sum / count
  const squares = days.reduce(
    (total, { markets }) => total + (markets - mean) ** 2,
    (count - days.length) * mean ** 2
  )
  // Days of a rule that trades once in every window hardly differ. A count is never surer than its own size.
  return { mean, variance: Math.max(mean, squares / (count - 1)) }
}

function ratioOf(
  parts: readonly (TestedPart & { trades: LedgerTrade[] })[],
  startedTs: number,
  untilTs: number
): TradeRatio | null {
  const length = Math.max(0, untilTs - startedTs) / DAY
  let [found, expected, variance] = [0, 0, 0]
  for (const { test, trades, market } of parts) {
    const before = test && daysBefore(test, startedTs)
    if (!before || before.count < RATIO_DAYS) return null
    const pace = paceOf(before)
    found += new Set(trades.map(({ ticker }) => marketOf(ticker, market))).size
    expected += pace.mean * length
    // How the days of the run differ, and how far the mean of the test itself can be off.
    variance +=
      pace.variance * length + (pace.variance * length ** 2) / before.count
  }
  if (parts.length === 0 || expected === 0) return null
  const margin = 1.96 * Math.sqrt(variance)
  const verdict =
    expected < RATIO_TRADES
      ? "too_early"
      : Math.abs(found - expected) <= margin
        ? "in_line"
        : found < expected
          ? "fewer"
          : "more"
  return { found, expected, margin, ratio: found / expected, verdict }
}

/**
 * @param parts Each strategy of the run on each series that it trades.
 * @param trades The ledger of the run (`runLedger`).
 * @param run `untilTs` is when it ended, or now while it goes on.
 */
export function againstTest(
  parts: readonly TestedPart[],
  trades: readonly LedgerTrade[],
  seriesOf: (ticker: string) => string,
  { startedTs, untilTs }: { startedTs: number; untilTs: number }
): AgainstTest {
  const traded = parts.map((part) => ({
    ...part,
    trades: trades.filter(
      ({ leg, ticker }) => leg === part.leg && seriesOf(ticker) === part.series
    ),
  }))
  const compared = traded.flatMap((part) => {
    const before = part.test && daysBefore(part.test, startedTs)
    const test = before && summarizeDays(before.days)
    const over = replayedLedger(part.trades)
    return test && test.trades > 0 ? [{ test, over }] : []
  })
  const qtyOf = (over: readonly BacktestTrade[]): Qty =>
    over.reduce((sum, { qty }) => sum + qty, 0)
  const all = compared
    .flatMap(({ over }) => over)
    .sort((a, b) => a.entryTs - b.entryTs)
  const qty = qtyOf(all)
  const test = mixOf(
    compared.map((one) => ({
      test: one.test,
      // Before the first trade every part counts the same.
      share: qty === 0 ? 1 / compared.length : qtyOf(one.over) / qty,
    }))
  )
  const made = all.reduce((sum, { pnl }) => sum + pnl, 0)
  return {
    trades: ratioOf(traded, startedTs, untilTs),
    profit: compareWithTest(all.length > 0 ? summarize(all) : null, test),
    money:
      test === null || all.length === 0
        ? null
        : { made, promised: Math.round(test.net * qty) },
    madeEdge: qty === 0 ? null : made / qty,
    testedEdge: test?.net ?? null,
  }
}

type Average = Pick<BacktestStats, "trades" | "days" | "net" | "margin">

/** Several tests as one, each with its share of the contracts. It is as short as the shortest that counts. */
function mixOf(
  tests: readonly { test: Average; share: number }[]
): Average | null {
  const counted = tests.filter(({ share }) => share > 0)
  if (counted.length === 0) return null
  return {
    trades: Math.min(...counted.map(({ test }) => test.trades)),
    days: Math.min(...counted.map(({ test }) => test.days)),
    net: counted.reduce((sum, { test, share }) => sum + test.net * share, 0),
    // Added up as they are and not as squares: coins rise and fall together (`compareTogether`).
    margin: counted.reduce(
      (sum, { test, share }) => sum + test.margin * share,
      0
    ),
  }
}
