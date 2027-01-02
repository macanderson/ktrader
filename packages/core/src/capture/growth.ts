/**
 * The growth a day of a bot's own trades, the first number of the capture ledger: the sum,
 * over the results of a day, of the log of 1 + what the bot's own orders on that result made
 * divided by what the account was worth before them.
 *
 * It is a sum of shares, so it does not see money that is paid in or taken out: that changes
 * the next stake, and with it what is made and what the account is worth by the same share.
 *
 * The bot writes the worth on each `signal` line (`SignalLine.worth`). A line of an older bot
 * has none. Such a result is counted in `unknown` and never guessed.
 */
import type { SignalEntry } from "../bot"
import { isSaleSignal } from "../bot"
import type { LedgerTrade } from "../records/run-ledger"
import type { Micros } from "../units"

/** The owner's goal for `Growth.log`, on a day. */
export const GROWTH_GOAL = 0.486
const DAYS_A_WEEK = 7

/** What a week of days with this growth makes of $1: 0.1 for 10% a day makes 1.95. */
export const timesAWeekOf = (share: number): number =>
  (1 + share) ** DAYS_A_WEEK

/** What settles on one number, by name: a ticker without its strike. All levels of an hour are one result. */
export const eventOf = (ticker: string): string => {
  const at = ticker.lastIndexOf("-")
  return at < 0 ? ticker : ticker.slice(0, at)
}

export interface Growth {
  /** Null when nothing can be said: no result has a known worth. Minus infinity once everything was lost. */
  log: number | null
  /** The same as a part of the account: 0.1 is 10% a day. */
  share: number | null
  /** What a week of such days makes of $1. */
  timesAWeek: number | null
  /** The results in `log`. */
  results: number
  /** Results of the day that are not in it, because the log does not say what the account was worth. */
  unknown: number
  /** What the bot's own orders made on the results of both. */
  pnl: Micros
}

export interface GrowthReport extends Growth {
  /** By strategy, in the order of their first trade. Each is measured against the whole account, so they add up to `log` only about. */
  legs: (Growth & { leg: string })[]
}

/** The trades of one run that are over, and the lines of the signal log about that run. */
export interface GrownRun {
  trades: readonly LedgerTrade[]
  signals: readonly SignalEntry[]
  /** What the strategy of a trade is called in the report. */
  legName: (leg: string | null) => string
}

interface Stake {
  leg: string
  /** By name: `eventOf`. */
  result: string
  /** The first order on the result that traded. */
  ts: number
  pnl: Micros
  worth: Micros | null
}

/** What each strategy of a run made on each result, and what the account was worth before its first order there. */
function stakesOf({ trades, signals, legName }: GrownRun): Stake[] {
  const before = new Map<string, { ts: number; worth: Micros | null }>()
  const nameOf = (leg: string | null, ticker: string): string =>
    `${leg ?? ""} ${eventOf(ticker)}`
  for (const { line } of signals) {
    if (line.kind !== "signal" || line.order === null || isSaleSignal(line))
      continue
    const name = nameOf(line.leg ?? null, line.ticker)
    if (!before.has(name))
      before.set(name, { ts: line.ts, worth: line.worth ?? null })
  }
  const stakes = new Map<string, Stake>()
  for (const { ticker, leg, pnl, bought } of trades) {
    if (pnl === null) continue
    const name = nameOf(leg, ticker)
    const known = stakes.get(name)
    if (known) known.pnl += pnl
    else {
      const { ts = bought.fromTs, worth = null } = before.get(name) ?? {}
      const result = eventOf(ticker)
      stakes.set(name, { leg: legName(leg), result, ts, pnl, worth })
    }
  }
  return [...stakes.values()]
}

/** All strategies together, by result. */
function byResult(stakes: readonly Stake[]): Map<string, Stake> {
  const results = new Map<string, Stake>()
  for (const stake of stakes) {
    const known = results.get(stake.result)
    // What the account was worth before the first order of all.
    if (!known) results.set(stake.result, { ...stake })
    else {
      known.pnl += stake.pnl
      if (stake.ts < known.ts) {
        known.ts = stake.ts
        known.worth = stake.worth
      }
    }
  }
  return results
}

/** What the account was worth before the first order on each result, by `eventOf`. Null where the log does not say. */
export const worthByResult = (
  runs: readonly GrownRun[]
): Map<string, Micros | null> =>
  new Map(
    Array.from(byResult(runs.flatMap(stakesOf)), ([result, { worth }]) => [
      result,
      worth,
    ])
  )

function grown(stakes: readonly Stake[]): Growth {
  const results = byResult(stakes)
  let [sum, counted, unknown, made] = [0, 0, 0, 0]
  for (const { pnl, worth } of results.values()) {
    made += pnl
    if (worth === null || worth <= 0) unknown++
    else {
      counted++
      sum += Math.log(Math.max(0, 1 + pnl / worth))
    }
  }
  const log = counted === 0 && unknown > 0 ? null : sum
  return {
    log,
    share: log === null ? null : Math.exp(log) - 1,
    timesAWeek: log === null ? null : Math.exp(DAYS_A_WEEK * log),
    results: counted,
    unknown,
    pnl: made,
  }
}

export function growthOf(runs: readonly GrownRun[]): GrowthReport {
  const stakes = runs.flatMap(stakesOf).sort((a, b) => a.ts - b.ts)
  const legs = [...new Set(stakes.map(({ leg }) => leg))]
  return {
    ...grown(stakes),
    legs: legs.map((leg) => ({
      leg,
      ...grown(stakes.filter((one) => one.leg === leg)),
    })),
  }
}
