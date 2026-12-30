/**
 * The strategies of the catalog sorted into asset classes, best first: which contracts each
 * one is proven on, and how it did there. Pure: `shelf-list.tsx` shows it.
 */
import { byKProfit, type KScores } from "@ktrader/core/account"
import { isProven } from "@ktrader/core/strategy/proven"
import { type ContractChoice, isChosen } from "@ktrader/kalshi/contract-choice"
import {
  factsOf,
  type Named,
  placeOf,
  type SeriesFacts,
} from "@ktrader/kalshi/contract-kinds"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import type { NightlyTest, StrategyRow } from "@/app/strategies/load"
import { byClass } from "@/app/trading/contracts"
import { lacks } from "@/components/strategy-results/words"

/** A strategy on one contract type. */
export interface ShelfLine {
  facts: SeriesFacts
  /** Of its newest night. Null while none scored it. */
  scores: KScores | null
  /** Why it has no scores, where it has none. */
  unscored: string
}

export interface ShelfRow {
  row: StrategyRow
  /** The best contract type first. */
  lines: ShelfLine[]
}

export interface Shelf {
  of: Named
  rows: ShelfRow[]
}

function lineOf({ series, line }: NightlyTest): ShelfLine {
  const problem = line !== null && "problem" in line ? line.problem : null
  const account = line !== null && "account" in line ? line.account : null
  return {
    facts: factsOf(series),
    scores: account?.kScores ?? null,
    unscored: problem ?? lacks(account),
  }
}

/**
 * Where a strategy is offered: the contracts that it passes the bar on. A version that
 * passes nowhere is on the page because a bot trades it, or because no night has scored
 * it yet, so all of its contracts say how it did.
 */
function linesOf({ nightly, rule }: StrategyRow): ShelfLine[] {
  const proven = nightly.filter(({ standing }) => isProven(standing))
  const lines = (proven.length > 0 ? proven : nightly).map(lineOf)
  if (lines.length > 0) return lines
  const series = DEFAULT_SERIES[rule.market]
  return series === undefined
    ? []
    : [{ facts: factsOf(series), scores: null, unscored: lacks(null) }]
}

/** The higher K Profit Score first. What nothing scored stands at the end, in the order of the list of contracts. */
function byScore(a: ShelfLine, b: ShelfLine): number {
  if (a.scores && b.scores) return byKProfit(a.scores, b.scores)
  if (a.scores || b.scores) return a.scores ? -1 : 1
  return placeOf(a.facts.series) - placeOf(b.facts.series)
}

const best = ({ lines: [first] }: ShelfRow): KScores | null =>
  first?.scores ?? null

export function shelvesOf(
  rows: readonly StrategyRow[],
  choice: ContractChoice
): Shelf[] {
  const all = rows
    .flatMap((row) => linesOf(row).map((line) => ({ row, line })))
    .filter(({ line }) => isChosen(choice, line.facts.series))
    .sort((a, b) => placeOf(a.line.facts.series) - placeOf(b.line.facts.series))
  return byClass(all, ({ line }) => line.facts).map(({ of, members }) => {
    const byRow = new Map<StrategyRow, ShelfLine[]>()
    for (const { row, line } of members)
      byRow.set(row, [...(byRow.get(row) ?? []), line])
    return {
      of,
      rows: [...byRow]
        .map(([row, lines]) => ({ row, lines: lines.sort(byScore) }))
        .sort((a, b) => {
          const [one, other] = [best(a), best(b)]
          if (one && other) return byKProfit(one, other)
          return Number(other !== null) - Number(one !== null)
        }),
    }
  })
}

/** The series that the choice above the list offers: those of its strategies. */
export const seriesOnShelves = (rows: readonly StrategyRow[]): string[] =>
  rows.flatMap((row) => linesOf(row).map(({ facts }) => facts.series))
