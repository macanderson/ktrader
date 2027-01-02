/**
 * The two signs of the watch that read results, for one strategy on one series.
 *
 *  - `results`: what each order made against its line, which is nothing. It rings when
 *    the orders lose more than chance explains.
 *  - `odds`: the odds that the rule trades on against the price, with the result. It
 *    rings when our odds say more than the results hold (`oddsEvidence`).
 *
 * `RESULT_SIGN_SAYS` has both in words, for whoever tells of them.
 *
 * Both guard against a break: a bad price feed, a changed fee, a mistake. A fade of a few
 * cents takes months to show in results, and `roundsToSee` says how many rounds.
 *
 * A round is everything of the series that closed at the same moment. It is read from
 * the signal log, so it exists only where the rule wanted to buy, whether the order went
 * out or not. This file makes the evidence of a round and takes it once. Which streams
 * there are, where a round comes from and where a sign is kept: `packages/live/src/result-signs.ts`.
 *
 * What is chosen here was written down before the first real round was read
 * (docs/shepherd.md, section 2). Another idea is another sign.
 */
import type { SignalCost, SignalLine } from "../bot"
import { paidFor } from "../market"
import type { Ending } from "../market"
import type { Rule } from "../rule"
import { opposite, PRICE_ONE, qtyToContracts } from "../units"
import {
  addEvidence,
  alarmShare,
  isAlarm,
  isInDoubt,
  roundEvidence,
  startEDetector,
} from "./e-detector"
import type { EDetector } from "./e-detector"
import {
  BET_PARTS,
  oddsEvidence,
  oddsRoundsToSee,
  roundsToSee,
  shortfallEvidence,
} from "./evidence"
import type { Judged } from "./sign-test"

export type ResultSignName = "results" | "odds"
export const RESULT_SIGNS: readonly ResultSignName[] = ["results", "odds"]

/**
 * What it means when a sign rings, in whole sentences: for the capability `watch_read` and
 * the message to the owner. Agents stop and reassign bots by these words. So they must
 * not say that the price is the better forecast: the sign `odds` does not measure that
 * (`oddsEvidence`), and result-sign.test.ts shows it ring while our odds are the better.
 */
export const RESULT_SIGN_SAYS: Readonly<Record<ResultSignName, string>> = {
  results: "The orders lose more than chance explains.",
  odds: "The truth lies part of the way from the strategy's odds to Kalshi's price. The strategy's odds can still be the better ones of the two, and its orders can still earn.",
}

/** What the two signs read of a rule. */
export interface ResultSignPlan {
  /**
   * How many orders of a round count for `results`: the most that the rule buys in one
   * window, or in one hour of a ladder. Null for a rule that sells before the result: what its orders made is not
   * what the result paid, so it has no such sign.
   */
  orders: number | null
  /**
   * The odds in a signal line that the rule trades on, for `odds`. Null for a rule that
   * buys by no odds of ours, and for one that trades on the model's own: such a rule buys
   * where the model lies far from the price, and the truth is often part of the way back.
   * The sign would ring on that distance while the rule earns, and use up false alarms.
   */
  odds: "blended" | null
}

export function resultSignPlan({
  entry,
  exit,
  maxEntries,
}: Pick<Rule, "entry" | "exit" | "maxEntries">): ResultSignPlan {
  const { target, stop, after, beforeClose, onReversal } = exit
  const sells =
    onReversal || [target, stop, after, beforeClose].some((one) => one !== null)
  return {
    orders: sells ? null : maxEntries,
    odds: entry.kind === "edge" && entry.odds === "blended" ? "blended" : null,
  }
}

/** Whether the rule has this sign. */
export const hasSign = (plan: ResultSignPlan, sign: ResultSignName): boolean =>
  (sign === "results" ? plan.orders : plan.odds) !== null

/** One signal of a round. */
export interface RoundSignal {
  line: Extract<SignalLine, { kind: "signal" }>
  /** What its order bought, from `signalCosts`. Null when the limits refused it. */
  cost: SignalCost | null
}

/** What one round gives a sign. */
export interface RoundRead {
  /** Null for a round that cannot be used. It counts as refused. */
  evidence: number[] | null
  /**
   * What `soonest` needs of the round, known before its result. For `odds`: our chance
   * and the price's. For `results`, in dollars a contract: how far the cost with the fee
   * lay above the middle price, and how far one result scatters around that price.
   */
  measure: readonly [number, number] | null
  /** What the round says about an alarm before it. Null when it says nothing: no market of it has a result. */
  judged: Judged | null
}

/** By ticker, how a market ended. Null for one whose result is not known. */
export type Endings = ReadonlyMap<string, Ending | null>

/** The middle of bid and ask at the signal, as the chance of YES. Null when one side had no price. */
const middleOf = ({ quote: { bid, ask } }: RoundSignal["line"]) =>
  bid === null || ask === null ? null : (bid + ask) / 2 / PRICE_ONE

const mean = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

function readResults(
  signals: readonly RoundSignal[],
  endings: Endings,
  places: number
): RoundRead | null {
  // The first ones: which orders come first is known before the later ones, so the
  // choice is fair. A round with more orders than places would otherwise be refused.
  // The fee counts without its rounding: that belongs to the size of an order and not to the
  // edge, and on the smallest orders it is larger than the edge, so the sign would ring on it.
  const all = signals.flatMap(({ line, cost }) =>
    cost?.paid != null && cost.paidWithFee !== null && cost.rounding !== null
      ? [
          {
            line,
            paid: cost.paid,
            withFee: cost.paidWithFee - cost.rounding,
            contracts: qtyToContracts(cost.filledQty),
          },
        ]
      : []
  )
  const bought = all.slice(0, places)
  if (bought.length === 0) return null
  const entries = bought.map(({ line: { ticker, side }, paid, withFee }) => {
    const ending = endings.get(ticker) ?? null
    return ending === null
      ? null
      : shortfallEvidence(
          (paidFor(side, ending) - withFee) / PRICE_ONE,
          opposite(paid) / PRICE_ONE
        )
  })
  const measured = bought.flatMap(({ line, withFee }) => {
    const yes = middleOf(line)
    if (yes === null) return []
    const middle = line.side === "yes" ? yes : 1 - yes
    return [
      {
        drop: withFee / PRICE_ONE - middle,
        spread: Math.sqrt(middle * (1 - middle)),
      },
    ]
  })
  const ended = all.flatMap(
    ({ line: { ticker, side }, withFee, contracts }) => {
      const ending = endings.get(ticker) ?? null
      return ending === null
        ? []
        : [
            {
              made: ((paidFor(side, ending) - withFee) / PRICE_ONE) * contracts,
              contracts,
            },
          ]
    }
  )
  return {
    evidence: roundEvidence(entries, places, BET_PARTS),
    judged:
      ended.length === 0
        ? null
        : {
            count: ended.length,
            sum: ended.reduce((sum, { made }) => sum + made, 0),
            weight: ended.reduce((sum, one) => sum + one.contracts, 0),
          },
    measure:
      measured.length === 0
        ? null
        : [
            mean(measured.map(({ drop }) => drop)),
            mean(measured.map(({ spread }) => spread)),
          ],
  }
}

function readOdds(
  signals: readonly RoundSignal[],
  endings: Endings,
  which: "blended"
): RoundRead {
  // One signal for the whole round: the later ones ask the same question again, and
  // the strikes of one hour share their result.
  for (const { line } of signals) {
    const ours = line[which]
    const theirs = middleOf(line)
    if (ours === null || theirs === null) continue
    const ending = endings.get(line.ticker)
    const happened = ending === "yes" ? 1 : ending === "no" ? 0 : null
    return {
      // A market that was settled in between has no side that happened. That is a result, and
      // a round may be left out only for what was known before it. It is fair here because
      // both odds are read as the chance of yes given that the market ends yes or no.
      evidence:
        happened === null ? null : oddsEvidence(ours, theirs, happened === 1),
      measure: [ours, theirs],
      judged:
        happened === null
          ? null
          : {
              count: 1,
              sum: (ours - theirs) * (ours - happened),
              weight: (ours - theirs) ** 2,
            },
    }
  }
  return { evidence: null, measure: null, judged: null }
}

/**
 * What a round gives a sign of a rule.
 *
 * @param signals The rule's signals on the markets of the round, in the order of the log. At least one.
 * @param endings How the markets ended. One that is null or missing here counts as one without a result for good.
 * @returns Null when the round is none for this sign: the rule has no such sign, or no order bought anything.
 */
export function readRound(
  sign: ResultSignName,
  plan: ResultSignPlan,
  signals: readonly RoundSignal[],
  endings: Endings
): RoundRead | null {
  if (sign === "results")
    return plan.orders === null
      ? null
      : readResults(signals, endings, plan.orders)
  return plan.odds === null ? null : readOdds(signals, endings, plan.odds)
}

/** One sign between two rounds. Plain numbers, so a job stores it as it is. */
export interface ResultSign {
  detector: EDetector
  /** When the markets of its last round closed. Null before the first. */
  lastTs: number | null
  /** Rounds whose evidence went in, and rounds that could not be used, ever. */
  counted: number
  refused: number
  /** How often it rang, ever. */
  alarms: number
}

export const startResultSign = (): ResultSign => ({
  detector: startEDetector(BET_PARTS),
  lastTs: null,
  counted: 0,
  refused: 0,
  alarms: 0,
})

export interface RoundTaken {
  sign: ResultSign
  /** How far the level is on its way to the alarm after the round, from 0 to 1. On a round that rang it is 1. */
  share: number
  /** It rang: "faded". The detector has then started again at zero. */
  alarm: boolean
  /** It has got into doubt with this round and did not ring. */
  doubt: boolean
}

/**
 * The sign after one more round. Null when the round is not after its last one, so
 * that a round which is handed in again changes nothing.
 *
 * @param closeTs When the markets of the round closed.
 * @param runLength Rounds until a false alarm, on average: `runLengthFor`.
 */
export function addRound(
  sign: ResultSign,
  closeTs: number,
  evidence: readonly number[] | null,
  runLength: number
): RoundTaken | null {
  if (sign.lastTs !== null && closeTs <= sign.lastTs) return null
  const fed = addEvidence(sign.detector, evidence)
  // A level that no evidence moved does not ring because the run length has changed.
  const alarm = evidence !== null && isAlarm(fed, runLength)
  return {
    sign: {
      detector: alarm ? startEDetector(BET_PARTS) : fed,
      lastTs: closeTs,
      counted: sign.counted + (evidence === null ? 0 : 1),
      refused: sign.refused + (evidence === null ? 1 : 0),
      alarms: sign.alarms + (alarm ? 1 : 0),
    },
    share: alarmShare(fed, runLength),
    alarm,
    doubt:
      !alarm &&
      isInDoubt(fed, runLength) &&
      !isInDoubt(sign.detector, runLength),
  }
}

/**
 * About how many rounds pass before the sign rings if the contracts are worth only what
 * the price says from now on, so with the edge gone. It reads no result.
 *
 * @param measures `RoundRead.measure` of rounds like the ones to come, such as those of the last weeks.
 * @returns Null when nobody can say: no round was measured, or the orders cost no more
 *   than the middle price, so that they lose nothing without an edge.
 */
export function soonest(
  sign: ResultSignName,
  measures: readonly (readonly [number, number])[],
  runLength: number
): number | null {
  if (measures.length === 0) return null
  const rounds =
    sign === "odds"
      ? oddsRoundsToSee(
          measures.map(([ours, theirs]) => ({ ours, theirs })),
          runLength
        )
      : roundsToSee(
          mean(measures.map(([drop]) => drop)),
          mean(measures.map(([, spread]) => spread)),
          runLength
        )
  return Number.isFinite(rounds) ? rounds : null
}
