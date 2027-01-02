/**
 * What a bot would trade with a plan, for the question before it gets it: every strategy on
 * every contract type, asset class by asset class, each with its K scores there. No markup.
 */
import type { BotPlan, Rule } from "@ktrader/core"
import type { KScores } from "@ktrader/core/account"
import { EVERY_SERIES, growsFrom, legsOf } from "@ktrader/core/plan-legs"
import { factsOf, type Named, placeOf } from "@ktrader/kalshi/contract-kinds"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { percentOf } from "../bot/plan-set"
import { legName } from "../bot/plan-words"
import { byClass, contractName } from "../trading/contracts"
import { hashOf } from "./hash"
import type { StrategyRow } from "./load"

export type TwoScores = Pick<KScores, "profit" | "safety">

/** The scores of every strategy on every contract type, by `scoreKey`. One without scores there has no entry. */
export type ScoreBook = Readonly<Record<string, TwoScores>>

const scoreKey = (hash: string, series: string): string => `${hash} ${series}`

/**
 * The scores that the Strategies page shows: those of the newest night. The nights do not
 * test a rule of the owner's own, so it has those of its newest backtest.
 */
export function scoreBook(
  rows: Iterable<Pick<StrategyRow, "rule" | "nightly" | "backtested">>
): ScoreBook {
  const book: Record<string, TwoScores> = {}
  for (const { rule, nightly, backtested } of rows) {
    const hash = hashOf(rule)
    if (hash === null) continue
    const note = (series: string, scores: KScores | null | undefined) => {
      if (scores)
        book[scoreKey(hash, series)] = {
          profit: scores.profit,
          safety: scores.safety,
        }
    }
    if (backtested?.series) note(backtested.series, backtested.account?.kScores)
    for (const { series, line } of nightly)
      if (line !== null && "account" in line)
        note(series, line.account?.kScores)
  }
  return book
}

/** The scores of a rule on the contracts of one series. Null when no test gave it any there. */
export function scoresHere(
  book: ScoreBook,
  rule: Rule,
  series: string
): TwoScores | null {
  const hash = hashOf(rule)
  return (hash !== null && book[scoreKey(hash, series)]) || null
}

export interface PickedLine {
  key: string
  /** "Learned odds 12: ...". */
  strategy: string
  /** "Bitcoin, 15-minute up or down". */
  contracts: string
  /** Of the stake. 1 is all of it. */
  share: number
  /**
   * "12.55% of the stake", and "to start" for a part that grows. Unlike `stakeWords` it
   * rounds nothing: two plans that differ only in this have to read differently here.
   */
  stake: string
  /** Null when no test gave it scores there. */
  scores: TwoScores | null
}

/** The asset classes in the order of the list of contracts, and in each of them the strategies in the order of the plan. */
export function pickedOf(
  plan: BotPlan,
  book: ScoreBook
): { of: Named; lines: PickedLine[] }[] {
  const all = legsOf(plan, DEFAULT_SERIES)
    .flatMap(({ id, rule, markets }) =>
      markets.map((market) => {
        const { series, share } = market
        const facts = factsOf(series)
        return {
          facts,
          line: {
            key: `${id} ${series}`,
            strategy: legName(rule),
            contracts:
              series === EVERY_SERIES
                ? "Every contract of its kind"
                : contractName(facts),
            share,
            stake: `${percentOf(share)}% of the stake${growsFrom(market) < 1 ? " to start" : ""}`,
            scores: scoresHere(book, rule, series),
          },
        }
      })
    )
    .sort((a, b) => placeOf(a.facts.series) - placeOf(b.facts.series))
  return byClass(all, ({ facts }) => facts).map(({ of, members }) => ({
    of,
    lines: members.map(({ line }) => line),
  }))
}
