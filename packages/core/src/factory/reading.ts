/**
 * The first reading of a program: once, on held-back days, and one word comes back (`readItem`).
 *
 * The bar is `triesBar`. Its tries are the real candidates whose readings touched one of these days: those
 * before, and those of this batch. The bar of all items is the same, so it tells none apart.
 *
 * Nothing here says more than the word to whoever asks. `numbers` go into the ledger, sealed.
 *
 * Decided by the agent that built it, 1 January 2027 (no ADR number: cloud session):
 * - Two programs are one family when more than half of the smaller one's moments are also the other's, and
 *   a moment is a market and a side. One that buys a minute later wins and loses with the first, so its
 *   second look at a day would be the same look.
 * - Who stops betting once it is ahead is measured against all the days that are read (`steadiness`). A
 *   worthless program that bet large until its own result cleared the bar passed 41 of 200 times before that.
 *
 * Decided by the lead session, 1 January 2027 (no ADR number: cloud session), after readings of a known result
 * were seen, and carried by a test on made-up days (`numbers-study.ts` at commit 462d31c0): fakes and plants are
 * no tries. The bar guards against a lucky one among those that could be admitted, and a planted one never can be.
 */
import type { BacktestStats, BacktestTrade } from "../backtest"
import { studentCdf } from "../math/student"
import {
  MIN_DAYS,
  MIN_LOSSES,
  MIN_TRADES,
  neededT,
  summarize,
} from "../sim/stats"
import { errorsForTries, standardError, triesBar } from "../tries"
import { PRICE_ONE } from "../units"
import type { Word } from "./planted-batch"
import { ProgramError, runProgram } from "./program"
import type { Program, ProgramRunInput } from "./program"
import { mostInRound } from "./rounds"

/** One item as the judge meets it: every one is a program by now, so none shows what it is. */
export interface ReadItem extends Pick<
  ProgramRunInput,
  "trades" | "reads" | "values" | "orders"
> {
  id: string
  start: () => Program
  /** The most contracts that it may buy in one round. Left out for a rule of this judge's own. */
  most?: number
  /** Trades in markets that opened before this moment do not count: a program may need days to learn from first. */
  from: number
}

export interface ReadingNumbers {
  /** Why it is broken. An author finds that out on open days. */
  error?: string
  stats?: BacktestStats
  /** How many standard errors it needed. */
  errors?: number
  growth?: Growth | null
}

export interface ItemReading {
  word: Word
  numbers: ReadingNumbers
  /** Of a broken one: those until it broke. */
  trades: BacktestTrade[]
  /** Its program ended or broke the rules of the pipe, which a failing machine looks like too. */
  hasEnded?: boolean
}

/**
 * How often a worthless program passes, for each reading: the tail beyond the bar when as many days count as
 * were read. Programs win and lose unevenly, so it is a claim, and the fakes hold the judge to it.
 */
export function statedRate(tries: number, days: number): number {
  const errors = Math.max(errorsForTries(tries), neededT(tries, days))
  const freedom = Math.max(3, days - 1)
  return 1 - studentCdf(errors / Math.sqrt(freedom / (freedom - 2)), freedom)
}

/**
 * How much of the days that were read the money was really out, from 0 to 1: as many days of equal risk would
 * say as much. 1 for a program that risks the same each day. A day's risk is the variance of what it bought at
 * a fair price, or of what it made where it sold before the result.
 *
 * Why it is asked. A program sees its own results, so it can bet until it is ahead and then stop, or go on with
 * crumbs. Its result is then the best moment of a walk and no longer its end. Measured against the risk of all
 * the days, the best moment clears the bar hardly more often than an end does, whatever the program goes by.
 * What gets round it: to hold both sides of a bet once it is ahead, which looks like risk and is none. Without
 * costs 5% of worthless ones pass so where 3% are stated, and with 2 cents a contract none.
 */
export function steadiness(
  trades: readonly BacktestTrade[],
  days: number
): number {
  const risks = new Map<number, number>()
  for (const { entryTs, entryPrice, exit, qty, pnl } of trades) {
    const day = Math.floor(entryTs / 86_400_000)
    const risk =
      exit === "result"
        ? entryPrice * (PRICE_ONE - entryPrice) * qty ** 2
        : pnl ** 2
    risks.set(day, (risks.get(day) ?? 0) + risk)
  }
  const sum = (of: (risk: number) => number): number =>
    [...risks.values()].reduce((total, one) => total + of(one), 0)
  const squares = sum((risk) => risk ** 2)
  if (squares === 0) return 1
  return Math.min(1, sum((risk) => risk) ** 2 / squares / days)
}

/**
 * `summarize`, with the losses still to come as large as the money at risk. From ten losses on `summarize`
 * takes the worst one seen, and a program can lose cents on purpose so that the dear contracts beside them
 * look safe. Here the price paid counts, weighed as the trades weigh. And the error is that of all `days` that
 * were read (`steadiness`). It never makes a result look better, and it changes nothing for a program that
 * risks the same each day and holds to the result.
 */
export function readingStats(
  trades: readonly BacktestTrade[],
  days: number
): BacktestStats {
  const stats = summarize(trades)
  const error = standardError(stats)
  if (error === null || stats.pnl <= 0) return stats
  const sum = (of: (trade: BacktestTrade) => number): number =>
    trades.reduce((total, one) => total + of(one), 0)
  const qty = sum((one) => one.qty)
  const squares = sum((one) => one.qty ** 2)
  const atRisk = sum((one) => one.entryPrice * one.qty ** 2) / squares
  const losses = trades.filter(({ pnl }) => pnl < 0)
  const counted =
    losses.length < MIN_LOSSES
      ? stats.avgPaid
      : Math.max(...losses.map((one) => -one.pnl / one.qty))
  const more =
    (stats.pnl * Math.max(0, atRisk - counted) * squares) / qty / qty ** 2
  const wider = Math.sqrt((error ** 2 + more) / steadiness(trades, days))
  return {
    ...stats,
    t: stats.net / wider,
    margin: Math.min(PRICE_ONE, (stats.margin * wider) / error),
  }
}

/** The word for what a program traded. Too few trades or days show nothing, and nothing does not pass. */
export function wordOf(
  trades: readonly BacktestTrade[],
  tries: number,
  /** How many days were read. */
  days: number
): { word: Word; stats: BacktestStats; errors: number } {
  const stats = readingStats(trades, days)
  return {
    word: wordAt(stats, tries),
    stats,
    errors: triesBar(stats, tries).errors,
  }
}

/** The word of these numbers at the bar of so many tries. */
export const wordAt = (stats: BacktestStats, tries: number): Word =>
  stats.trades >= MIN_TRADES &&
  stats.days >= MIN_DAYS &&
  triesBar(stats, tries).clears
    ? "passed"
    : "not passed"

export function readItem(
  { start, from, most, ...days }: ReadItem,
  run: Pick<ProgramRunInput, "delayMs" | "resultWaitMs" | "fees" | "bands"> & {
    tries: number
    /** The Kelly share that growth is counted at: the owner's setting. */
    share: number
    /** How many days are read. */
    days: number
  }
): ItemReading {
  const opened = new Map(days.trades.map((one) => [one.ticker, one.openTs]))
  let trades: BacktestTrade[]
  try {
    trades = runProgram(start(), { ...days, ...run }).trades.filter(
      ({ ticker }) => (opened.get(ticker) ?? 0) >= from
    )
  } catch (error) {
    if (!(error instanceof ProgramError)) throw error
    const seen = error.trades.filter(
      ({ ticker }) => (opened.get(ticker) ?? 0) >= from
    )
    return {
      ...{ word: "broken", numbers: { error: error.message }, trades: seen },
      hasEnded: true,
    }
  }
  const counted = days.trades.filter(({ openTs }) => openTs >= from)
  if (most !== undefined && mostInRound(counted, trades) > most) {
    const error = "It bought more contracts in one round than it said."
    return { word: "broken", numbers: { error }, trades }
  }
  const { word, stats, errors } = wordOf(trades, run.tries, run.days)
  const growth = growthOf(trades, run.share, stats, run.days)
  return { word, numbers: { stats, errors, growth }, trades }
}

/**
 * What a reading can see: the edge in cents that it shows at twice its error, for this many results. One
 * result scatters by about 45 cents (`notes` of the factory, P4). Said from the pace on open days, so it
 * gives nothing of the reading away.
 */
export const couldSee = (results: number): number | null =>
  results > 0 ? 88 / Math.sqrt(results) : null

/** What a program's own trades would have made of an account that stakes on each of their moments. Logs a day. */
export interface Growth {
  /** As a part of the account on each moment: `share` of what these very trades say would have been best. */
  stake: number
  /** What that stake made, and so the kind end: it was picked with the trades in view. */
  seen: number
  /** What the same stake makes when each contract earns less by the margin of error. */
  cautious: number
  /** Both as percent a day. */
  percent: { seen: number; cautious: number }
}

/**
 * Growth of an account, and no balance: what settles at one moment is one bet with one stake, and the next
 * bet stakes the same part of what is there then. Null without trades. Days without a trade count as days.
 */
export function growthOf(
  trades: readonly BacktestTrade[],
  share: number,
  { margin }: Pick<BacktestStats, "margin">,
  days: number
): Growth | null {
  if (trades.length === 0 || days === 0) return null
  const moments = new Map<number, { paid: number; pnl: number; qty: number }>()
  for (const { exitTs, entryPrice, qty, fees, pnl } of trades) {
    const one = moments.get(exitTs) ?? { paid: 0, pnl: 0, qty: 0 }
    moments.set(exitTs, {
      // `entryPrice` is what the side cost, whichever it was.
      paid: one.paid + entryPrice * qty + fees,
      pnl: one.pnl + pnl,
      qty: one.qty + qty,
    })
  }
  const returns = [...moments.values()].map(({ paid, pnl }) => pnl / paid)
  const lower = [...moments.values()].map(
    ({ paid, pnl, qty }) => (pnl - margin * qty) / paid
  )
  const stake = share * bestStake(returns)
  const logs = (list: readonly number[]): number =>
    list.reduce((sum, one) => sum + Math.log1p(Math.max(-1, stake * one)), 0) /
    days
  const [seen, cautious] = [logs(returns), logs(lower)]
  const percent = (log: number): number => 100 * Math.expm1(log)
  return {
    stake,
    seen,
    cautious,
    percent: { seen: percent(seen), cautious: percent(cautious) },
  }
}

/** The part of an account that would have grown it most, between nothing and all of it. */
function bestStake(returns: readonly number[]): number {
  const slope = (stake: number): number =>
    returns.reduce((sum, one) => sum + one / (1 + stake * one), 0)
  if (!(slope(0) > 0)) return 0
  // Just below the stake that one loss would take to nothing.
  const most = Math.min(1, 1 / Math.max(...returns.map((one) => -one), 1e-9))
  let [low, high] = [0, most * (1 - 1e-9)]
  if (slope(high) >= 0) return high
  for (let step = 0; step < 60; step++) {
    const middle = (low + high) / 2
    if (slope(middle) > 0) low = middle
    else high = middle
  }
  return low
}

/** The moments of a program: each market that it bought, with the side. */
export const momentsOf = (
  trades: readonly Pick<BacktestTrade, "ticker" | "side">[]
): Set<string> => new Set(trades.map(({ ticker, side }) => `${ticker} ${side}`))

/** Whether two programs are one idea: the head of this file. Two that bought nothing have nothing in common. */
export function isFamily(
  one: { key: string; moments: ReadonlySet<string> },
  other: { key: string; moments: ReadonlySet<string> }
): boolean {
  if (one.key === other.key) return true
  const [small, large] =
    one.moments.size <= other.moments.size ? [one, other] : [other, one]
  let shared = 0
  for (const moment of small.moments) if (large.moments.has(moment)) shared++
  return 2 * shared > small.moments.size
}
