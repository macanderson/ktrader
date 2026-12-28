/** Small helpers for probabilities, shared by everything that learns or keeps score. */

/**
 * Nothing is scored as more certain than this: half of Kalshi's finest price
 * step. Without a limit, one wrong 0% would cost an infinite amount.
 */
export const LEAST_ODDS = 0.0005

const clampOdds = (odds: number): number =>
  Math.min(1 - LEAST_ODDS, Math.max(LEAST_ODDS, odds))

export const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x))

/** Log-odds: 0 at 50%, about 3 at 95%, about -3 at 5%. */
export function logit(odds: number): number {
  const p = clampOdds(odds)
  return Math.log(p / (1 - p))
}

/**
 * Penalty for the odds given to what happened: 0 is perfect, 0.69 is a coin
 * flip. `won` is 1 when YES won and 0 when NO won.
 */
export function logLoss(odds: number, won: 0 | 1): number {
  const p = clampOdds(odds)
  return -Math.log(won === 1 ? p : 1 - p)
}
