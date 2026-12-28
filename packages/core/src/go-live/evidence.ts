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
import type { Qty } from "../units"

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
   * signals are from fewer than two days, and while all days gained exactly the same,
   * which does not show how much days differ.
   */
  gain3mMargin: number | null
}

/**
 * Reads the evidence from lines of the signal log. The caller chooses the lines, such
 * as those of one run. They have to be entries that the log's own reader has checked,
 * and all of one chain. `signalCosts` finds the signal of a fill by its number, and
 * every chain counts from 1, so lines of two chains would be mixed up.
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
  qty: Qty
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
 * The 95% margin of the mean, with one New York day as one observation, because the
 * same move of Bitcoin decides many signals of a day. A signal belongs to the day on
 * which the rule decided.
 *
 * This is not the margin of the backtests. That one also counts losses that are still
 * ahead, and it takes days to be about equally busy. Here one day can hold most of the
 * contracts. The mean is then hardly more than that day's, and the day itself can never
 * look far from a mean that it makes up. Three things keep the margin honest:
 *
 * - How much days differ is measured twice, and the wider answer counts: by each day's
 *   distance from the mean with its contracts, and by the averages of the days with
 *   each day counted once.
 * - Student's t goes by the days that effectively stand behind the mean, rounded down.
 *   Ten busy days and ten with a single contract count as about ten.
 * - It is never taken for fewer than two, where t has its largest value. So two days
 *   are enough for a margin, however uneven they are. It is a wide one then.
 *
 * On days of equal weight all of this is the usual margin over days. On uneven days it
 * errs on the wide side. Nobody can be off by more than a whole contract.
 */
function marginOf(rows: readonly Weighed[]): number | null {
  const mean = meanOf(rows)
  const byDay = new Map<string, { qty: Qty; sum: number }>()
  for (const { ts, qty, value } of rows) {
    const day = newYorkDay(ts)
    const own = byDay.get(day) ?? { qty: 0, sum: 0 }
    byDay.set(day, { qty: own.qty + qty, sum: own.sum + qty * value })
  }
  if (mean === null || byDay.size < 2) return null
  const days = Array.from(byDay, ([day, { qty, sum }]) => ({
    day,
    qty,
    value: sum / qty,
  }))
  const total = totalQty(rows)
  const squares = days.reduce((sum, { qty }) => sum + qty ** 2, 0)
  const effective = Math.max(2, total ** 2 / squares)

  const surplus = days.reduce(
    (sum, { qty, value }) => sum + (qty * (value - mean)) ** 2,
    0
  )
  const byContracts = Math.sqrt((surplus * effective) / (effective - 1)) / total
  // The error if all days had the same weight, stretched to the weights they have.
  const byDays =
    (averageByDay(days).error * Math.sqrt(days.length * squares)) / total
  const error = Math.max(byContracts, byDays)
  // Nothing but rounding.
  if (error < 1e-6) return null
  // Days of equal weight can come out a hair below their number.
  const counted = Math.floor(effective + 1e-9)
  return Math.min(PRICE_ONE, errorsFor95(counted) * error)
}
