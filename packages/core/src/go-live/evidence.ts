/**
 * What the signal log shows about a rule: how often its orders fill, what they cost
 * and what they were worth three minutes later.
 *
 * This is for the owner to read before accepting a loss budget. It never blocks:
 * `liveChecks` does not know it.
 */
import { signalCosts } from "../bot"
import type { SignalEntry } from "../bot"
import { averageByDay, errorsFor95 } from "../learning/margins"
import { newYorkDay } from "../time"
import { PRICE_ONE } from "../units"

/** Counts, and averages in price units (1/10,000 dollar) for each contract that filled. */
export interface LiveEvidence {
  /** Every `signal` line: the rule wanted to buy, whether its order went out or the limits refused it. */
  signals: number
  /** Signals whose order filled, in full or in part. */
  filled: number
  /**
   * Signals that the limits refused because the last price was too old. No order went
   * out for them. The bot writes a refusal down once for each market and reason, not at
   * every try, until an order goes out there.
   */
  tooOld: number
  /**
   * Signals that filled but have no price three minutes later: the market had closed,
   * the bot was not looking, one side of the book was empty, or the three minutes are
   * not over. `filled - unseen` signals stand behind `meanGain3m`.
   */
  unseen: number
  /**
   * The price paid minus the best offer at the decision, without the fee. Above zero
   * the orders paid more than they saw. Null when nothing filled that had an offer to see.
   */
  meanCost: number | null
  /** The price three minutes later minus the price paid, fee included. Null when there is none. */
  meanGain3m: number | null
  /**
   * How far off `meanGain3m` can be, on each side, to be 95% sure. Null while its
   * signals are from fewer than two days.
   */
  gain3mMargin: number | null
}

/**
 * Reads the evidence from lines of the signal log. The caller chooses the lines, such
 * as those of one run. They have to be entries that the log's own reader has checked.
 *
 * The averages count every contract once, as `docs/bot.md` reads gate 4: a signal that
 * filled ten contracts weighs ten times one that filled a single contract.
 */
export function liveEvidence(entries: readonly SignalEntry[]): LiveEvidence {
  const signals = entries.flatMap(({ line }) =>
    line.kind === "signal" ? [line] : []
  )
  const filled = signalCosts(entries).filter(({ filledQty }) => filledQty > 0)
  const costs = filled.flatMap(({ ts, filledQty, paid, quoted }) =>
    paid === null || quoted === null
      ? []
      : [{ ts, qty: filledQty, value: paid - quoted }]
  )
  const gains = filled.flatMap(({ ts, filledQty, gain3m }) =>
    gain3m === null ? [] : [{ ts, qty: filledQty, value: gain3m }]
  )
  return {
    signals: signals.length,
    filled: filled.length,
    tooOld: signals.filter(({ refused }) => isTooOld(refused)).length,
    unseen: filled.length - gains.length,
    meanCost: meanOf(costs),
    meanGain3m: meanOf(gains),
    gain3mMargin: marginOf(gains),
  }
}

/** The log keeps the refusal in the words of `checkOrder`. A test holds the two together. */
const isTooOld = (refused: string | null): boolean =>
  refused !== null && /^The last price is \S+ seconds old\./.test(refused)

/** What one signal says, and how many contracts it speaks for. */
interface Weighed {
  /** When the rule decided. */
  ts: number
  qty: number
  value: number
}

const totalQty = (rows: readonly Weighed[]): number =>
  rows.reduce((sum, { qty }) => sum + qty, 0)

const meanOf = (rows: readonly Weighed[]): number | null =>
  rows.length === 0
    ? null
    : rows.reduce((sum, { qty, value }) => sum + qty * value, 0) /
      totalQty(rows)

/**
 * The margin as the backtests and the scoreboard state it: 95%, by Student's t. One New
 * York day counts as one observation, because the same move of Bitcoin decides many
 * signals of a day. A signal belongs to the day on which the rule decided, as a trade in
 * a backtest does. Nobody can be off by more than a whole contract.
 */
function marginOf(rows: readonly Weighed[]): number | null {
  const mean = meanOf(rows)
  if (mean === null) return null
  const usualQty = totalQty(rows) / rows.length
  // `averageByDay` counts every row once, so each distance from the mean is scaled by its contracts.
  const { days, error } = averageByDay(
    rows.map(({ ts, qty, value }) => ({
      day: newYorkDay(ts),
      value: ((value - mean) * qty) / usualQty,
    }))
  )
  return days < 2 ? null : Math.min(PRICE_ONE, errorsFor95(days) * error)
}
