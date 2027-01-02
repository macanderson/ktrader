/**
 * The four simplest odds there are, scored on the same instants. A model has to beat all of them before it is worth its
 * trouble.
 *
 * 1. `BaselineRow`, and `rowsOfBars`, which makes them from saved markets
 * 2. `correctionFor`: a logistic regression on Kalshi's log-odds
 * 3. `scoreBaselines`: all four by whole UTC days, with the slices and the bar of `skill.ts`
 */
import type { MarketBars } from "../backtest"
import { impliedOdds } from "../market"
import { leastSquares } from "../math/least-squares"
import { coinOf } from "../pricing/volatility-coins"
import { PRICE_ONE } from "../units"
import { logit, sigmoid } from "./odds"
import {
  skillBoard,
  skillDay,
  skillDayOf,
  type SkillLine,
  type SkillRow,
} from "./skill"
import { combine, learnFrom, trustOn } from "./trust"

const DAY = 86_400_000

/* 1. The rows */

/** One contract at one moment. Every baseline has odds for it, or it is no row: otherwise they would be scored on other instants. */
export interface BaselineRow extends Omit<SkillRow, "ours"> {
  /** Our odds alone. */
  own: number
  /** Kalshi's odds, moved toward ours by the share that was trusted at `ts` (`combine` in `trust.ts`). */
  shared: number
  /** When its result was known. Null where nobody wrote it down: then the gap of a day has to be enough. */
  settledTs: number | null
}

/**
 * A row for the end of every bar of these finished markets of one series, with the share that today's learner had on that
 * day from the days before. Left out: what was settled between yes and no, and bars without a price or odds of our own.
 */
export function rowsOfBars(markets: readonly MarketBars[]): BaselineRow[] {
  const { nights } = learnFrom(null, markets)
  return markets.flatMap((market) => {
    const { openTs, closeTs, stepMs, bid, ask, odds, result } = market
    if (typeof result === "number") return []
    const coin = coinOf(market)
    return Array.from(odds).flatMap((ours, bar): BaselineRow[] => {
      const ts = openTs + (bar + 1) * stepMs
      const kalshi = impliedOdds({
        bid: bid[bar] || null,
        ask: ask[bar] || null,
      })
      if (ts >= closeTs || ours === 0 || kalshi === null) return []
      const own = ours / PRICE_ONE
      const trust = trustOn(nights, ts)
      return [
        {
          // What closes together is settled by one number.
          ...{ event: `${coin}-${closeTs}`, coin, closeTs, ts },
          ...{ own, kalshi, won: result === "yes" ? 1 : 0 },
          shared: combine(trust, market, ts, own, kalshi).odds,
          ...{ liveliness: null, settledTs: null },
        },
      ]
    })
  })
}

/* 2. The regression */

/**
 * How far from 0 a weight is likely to be before there are results: one standard deviation. Half of what the share of our
 * odds starts with (`PRIOR` in `trust.ts`), because Kalshi's price alone says less about its own mistakes.
 */
const PRIOR = 0.1
/** Whole days of results behind it before it is used. Fewer, and the days before are not scored for anybody. */
export const TRAINING_DAYS = 60
/** Days between the last day that was learned from and the day that the scored row was made on. */
export const GAP_DAYS = 1

/** What is added to Kalshi's log-odds: the first weight, and the second times those log-odds. Both 0 is Kalshi's price. */
export type Correction = readonly [constant: number, price: number]
const NO_CORRECTION: Correction = [0, 0]

const inputsOf = (kalshi: number): Correction => [1, logit(kalshi)]

export function corrected(correction: Correction, kalshi: number): number {
  const [constant, price] = correction
  // Worked out, no correction would not give Kalshi's price to the last digit.
  return constant === 0 && price === 0
    ? kalshi
    : sigmoid(logit(kalshi) + constant + price * logit(kalshi))
}

/** The day of a close. At midnight sharp it is still the day that ends. */
const dayOf = (closeTs: number): number => Math.ceil(closeTs / DAY) - 1
/** The day that a row was made on. At midnight sharp it is the day that begins. */
const madeOn = (ts: number): number => Math.floor(ts / DAY)

/**
 * The correction that could be known when UTC day `day` (days since 1970) began: from contracts that closed before the gap
 * and whose result was known by then. Each event counts once, however many rows it has. Null with too few days.
 *
 * @param day The day that the scored row was made on (`ts`), never the day that its contract closes: a contract can be open
 * for a week, and the results of that week were not known yet.
 * @param from Where to start looking. It makes the search shorter and changes nothing else.
 */
export function correctionFor(
  day: number,
  rows: readonly BaselineRow[],
  from: Correction = NO_CORRECTION
): Correction | null {
  const known = rows.filter(
    ({ closeTs, ts, settledTs }) =>
      ts < closeTs &&
      dayOf(closeTs) < day - GAP_DAYS &&
      (settledTs === null || settledTs <= day * DAY)
  )
  if (new Set(known.map(({ closeTs }) => dayOf(closeTs))).size < TRAINING_DAYS)
    return null
  const perEvent = new Map<string, number>()
  for (const { event } of known)
    perEvent.set(event, (perEvent.get(event) ?? 0) + 1)
  const least = 1 / PRIOR ** 2
  let [constant, price] = from
  // Newton's method on a sum with a single top. From near 0 it takes a handful of rounds.
  for (let round = 0; round < 50; round++) {
    let [pullC, pullP] = [-least * constant, -least * price]
    let [cc, cp, pp] = [least, 0, least]
    for (const { event, kalshi, won } of known) {
      const counts = 1 / (perEvent.get(event) ?? 1)
      const [one, x] = inputsOf(kalshi)
      const odds = corrected([constant, price], kalshi)
      const spread = counts * odds * (1 - odds)
      pullC += counts * one * (won - odds)
      pullP += counts * x * (won - odds)
      cc += spread * one
      cp += spread * x
      pp += spread * x ** 2
    }
    const step = leastSquares(
      [
        [cc, cp],
        [cp, pp],
      ],
      [pullC, pullP]
    )
    const [stepC = 0, stepP = 0] = step ?? []
    constant += stepC
    price += stepP
    if (Math.abs(stepC) + Math.abs(stepP) < 1e-12) break
  }
  return [constant, price]
}

/* 3. The scores */

/** In the order of the issue: what costs nothing first. */
export const BASELINES = ["kalshi", "own", "shared", "logit"] as const
export type Baseline = (typeof BASELINES)[number]

export interface BaselineScore {
  baseline: Baseline
  /** As `skillBoard` gives them. `ours` in a line is this baseline. Kalshi's price beside itself has a skill of 0. */
  lines: SkillLine[]
}

export interface BaselineScores {
  /** The UTC days of the closes that were scored, the same for all: those with a row that had enough days before it to learn from. */
  days: string[]
  scores: BaselineScore[]
}

/**
 * All four against Kalshi's price, on the same contracts at the same moments. A row counts for the day that its contract
 * closes, and its regression knows what was known on the day that the row was made. A row made before there were enough days
 * to learn from is scored for none of the four.
 */
export function scoreBaselines(rows: readonly BaselineRow[]): BaselineScores {
  const made = rows.filter(({ ts, closeTs }) => ts < closeTs)
  const corrections = new Map<number, Correction>()
  let latest = NO_CORRECTION
  for (const day of [...new Set(made.map(({ ts }) => madeOn(ts)))].sort(
    (a, b) => a - b
  )) {
    const correction = correctionFor(day, rows, latest)
    if (!correction) continue
    latest = correction
    corrections.set(day, correction)
  }
  const byDay = new Map<
    number,
    { row: BaselineRow; correction: Correction }[]
  >()
  for (const row of made) {
    const correction = corrections.get(madeOn(row.ts))
    if (!correction) continue
    const day = dayOf(row.closeTs)
    const found = byDay.get(day) ?? []
    byDay.set(day, found)
    found.push({ row, correction })
  }
  const scored = [...byDay]
    .sort(([a], [b]) => a - b)
    .map(([day, found]) => ({ day: skillDayOf((day + 1) * DAY), found }))
  const oddsOf: Record<
    Baseline,
    (row: BaselineRow, correction: Correction) => number
  > = {
    kalshi: ({ kalshi }) => kalshi,
    own: ({ own }) => own,
    shared: ({ shared }) => shared,
    logit: ({ kalshi }, correction) => corrected(correction, kalshi),
  }
  return {
    days: scored.map(({ day }) => day),
    scores: BASELINES.map((baseline) => ({
      baseline,
      lines: skillBoard(
        scored.map(({ day, found }) => ({
          day,
          sums: skillDay(
            found.map(({ row, correction }) => ({
              ...row,
              ours: oddsOf[baseline](row, correction),
            }))
          ),
        })),
        // The price beside itself cannot win, so it is no try.
        BASELINES.length - 1
      ),
    })),
  }
}
