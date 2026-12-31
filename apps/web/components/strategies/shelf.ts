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

import { type BotSide, SIDES } from "@/app/bot/side"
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
  /** Each bot that has it on one of these contracts, and whether it trades it now. */
  bots: { side: BotSide; isRunning: boolean }[]
}

export interface Shelf {
  of: Named
  rows: ShelfRow[]
}

/** Its test of the last weeks can still be there: only the nights with a real account give scores. */
const NO_SCORES = "No scores yet"

function lineOf({ series, line }: NightlyTest): ShelfLine {
  const problem = line !== null && "problem" in line ? line.problem : null
  const account = line !== null && "account" in line ? line.account : null
  return {
    facts: factsOf(series),
    scores: account?.kScores ?? null,
    unscored: problem ?? (account === null ? NO_SCORES : lacks(account)),
  }
}

const unscored = (series: string): ShelfLine => ({
  facts: factsOf(series),
  scores: null,
  unscored: NO_SCORES,
})

/**
 * The contracts that a strategy passes the bar on, and those that a bot trades it on,
 * whatever it made there. With neither of them no night has scored it yet, so all of its
 * contracts say how it did.
 */
function linesOf({ nightly, duty, rule }: StrategyRow): ShelfLine[] {
  const traded = new Set(duty.map(({ series }) => series))
  const wanted = nightly.filter(
    ({ series, standing }) => isProven(standing) || traded.has(series)
  )
  for (const { series } of nightly) traded.delete(series)
  const here = [...wanted.map(lineOf), ...Array.from(traded, unscored)]
  if (here.length > 0) return here
  if (nightly.length > 0) return nightly.map(lineOf)
  const series = DEFAULT_SERIES[rule.market]
  return series === undefined ? [] : [unscored(series)]
}

/** The higher K Profit Score first. What nothing scored stands at the end, in the order of the list of contracts. */
function byScore(a: ShelfLine, b: ShelfLine): number {
  if (a.scores && b.scores) return byKProfit(a.scores, b.scores)
  if (a.scores || b.scores) return a.scores ? -1 : 1
  return placeOf(a.facts.series) - placeOf(b.facts.series)
}

/** A bot can have a strategy on one asset class and not on another one that it is proven on. */
function botsOf(
  { duty }: StrategyRow,
  lines: readonly ShelfLine[]
): ShelfRow["bots"] {
  const here = duty.filter(({ series }) =>
    lines.some(({ facts }) => facts.series === series)
  )
  return SIDES.flatMap(({ value: side }) => {
    const its = here.filter((one) => one.side === side)
    return its.length === 0
      ? []
      : [{ side, isRunning: its.some(({ isRunning }) => isRunning) }]
  })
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
        .map(([row, lines]) => ({
          row,
          lines: lines.sort(byScore),
          bots: botsOf(row, lines),
        }))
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
