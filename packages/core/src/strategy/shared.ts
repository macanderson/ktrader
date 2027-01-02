/**
 * What a user reads of a strategy that was shared with them, and how carefully their bot
 * begins. They are no traders, so a result is told on the money that was put in, and not on a
 * contract. The pages take every number from here.
 */
import { type BotMoney, DEFAULT_MONEY, PAPER_LIMITS } from "../money"
import type { RiskLimits } from "../orders"
import { MIN_DAYS } from "../sim/stats"
import { DOLLAR, type Micros } from "../units"

/** What one contract cost and made on average after fees, in the units of a price (`BacktestStats`). */
export interface Made {
  trades: number
  /** New York days with a trade. */
  days: number
  paid: number
  net: number
  /** How far chance can move `net` either way, 95 times out of 100. */
  margin: number
}

/** The sum that every result is told on. */
export const TOLD_ON: Micros = 10 * DOLLAR

/** What `TOLD_ON` in trades made on average, and the least and the most that it can be by chance. */
export interface MadeOnTen {
  average: Micros
  low: Micros
  high: Micros
}

/** Null without a trade, or when nothing was paid. */
export function madeOnTen({
  trades,
  paid,
  net,
  margin,
}: Made): MadeOnTen | null {
  if (trades === 0 || paid <= 0) return null
  const of = (each: number): Micros =>
    // Nobody can lose more than what was put in.
    Math.max(-TOLD_ON, Math.round((each / paid) * TOLD_ON))
  return { average: of(net), low: of(net - margin), high: of(net + margin) }
}

/**
 * - `none`: no trade yet.
 * - `lost`: it lost money.
 * - `too_few`: too few days to say anything.
 * - `could_be_luck`: luck alone does as well often enough.
 * - `beats_luck`: luck alone rarely does as well. It promises nothing, and the best of many
 *   tries looks like this too.
 */
export type HowSure =
  "none" | "lost" | "too_few" | "could_be_luck" | "beats_luck"

export function howSure(made: Made | null): HowSure {
  if (made === null || made.trades === 0) return "none"
  if (made.net < 0) return "lost"
  if (made.days < MIN_DAYS) return "too_few"
  return made.net - made.margin > 0 ? "beats_luck" : "could_be_luck"
}

/** The play money that a user begins with. */
export const SHARED_ACCOUNT: Micros = DEFAULT_MONEY.bankroll
/** What the page fills in for the most that somebody is willing to lose: a fifth of the account. */
export const CAREFUL_LOSS: Micros = 20 * DOLLAR
/** With less than this no trade would be worth its fee. */
export const LEAST_LOSS: Micros = 5 * DOLLAR

/** What is wrong with the most that somebody is willing to lose. Null when it is fine. */
export const lossProblem = (mostToLose: Micros): string | null =>
  Number.isSafeInteger(mostToLose) &&
  mostToLose % DOLLAR === 0 &&
  mostToLose >= LEAST_LOSS &&
  mostToLose <= SHARED_ACCOUNT
    ? null
    : `Give a whole number of dollars from ${LEAST_LOSS / DOLLAR} to ${SHARED_ACCOUNT / DOLLAR}.`

/**
 * The bot of a user who is willing to lose so much and no more: a new account, a quarter of the
 * Kelly stake, a tenth of that sum in one trade at most, and half of it in a day. What is open
 * counts as lost until it is over (`risk/limits.ts`), so the sum holds for open trades too.
 */
export function carefulStart(
  mostToLose: Micros,
  now: number
): { money: BotMoney; limits: RiskLimits } {
  const problem = lossProblem(mostToLose)
  if (problem !== null) throw new Error(problem)
  return {
    money: {
      ...{ bankroll: SHARED_ACCOUNT, openedTs: now, minTrade: 0 },
      sizing: { kind: "kelly", fraction: 0.25 },
      maxTrade: mostToLose / 10,
    },
    limits: {
      ...PAPER_LIMITS,
      maxMarketLoss: mostToLose / 5,
      maxOpenLoss: mostToLose / 2,
      maxDailyLoss: mostToLose / 2,
      maxTotalLoss: mostToLose,
      maxDrawdown: mostToLose,
    },
  }
}
