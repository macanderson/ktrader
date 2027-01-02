/**
 * The strategies of the catalog sorted into asset classes: which contracts each one is
 * tested on, how it did there, and in which order they stand. Pure: `shelf-list.tsx` shows it.
 */
import type { KScores } from "@ktrader/core/account"
import { countsForSide } from "@ktrader/core/bots/list"
import {
  type Average,
  COMPARE_DAYS,
  COMPARE_TRADES,
} from "@ktrader/core/strategy/compare"
import { byRank } from "@ktrader/core/strategy/rank"
import { type ContractChoice, isChosen } from "@ktrader/kalshi/contract-choice"
import {
  factsOf,
  type Named,
  placeOf,
  type SeriesFacts,
} from "@ktrader/kalshi/contract-kinds"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"

import { type BotSide, SIDES } from "@/app/bot/side"
import type { Followed, NightlyTest, StrategyRow } from "@/app/strategies/load"
import { byClass } from "@/app/trading/contracts"
import { nightLacks } from "@/components/strategy-results/words"

/** A strategy on one contract type. */
export interface ShelfLine {
  facts: SeriesFacts
  /** Of its newest night. Null while none scored it. */
  scores: KScores | null
  /** Why it has no scores, where it has none. */
  unscored: string
  /** What the newest test there made on one contract. Null without a trade. */
  each: Average | null
  /** What it made week by week, and whether that gets better. Null where it is not followed. */
  trend: Pick<Followed, "weeks" | "trend"> | null
}

export interface ShelfRow {
  row: StrategyRow
  /** The first contract type by the order of the list, then the others. */
  lines: ShelfLine[]
  /** Each side with a bot that has it on one of these contracts, and whether one trades it now. */
  bots: { side: BotSide; isRunning: boolean }[]
}

export interface Shelf {
  of: Named
  rows: ShelfRow[]
}

/** What the list can be sorted by. */
export const ORDERS = [
  { value: "score", label: "K Profit" },
  { value: "each", label: "Per contract" },
  { value: "trend", label: "Trend" },
] as const
export type Order = (typeof ORDERS)[number]["value"]

function lineOf(
  series: string,
  line: NightlyTest["line"],
  { coins, neverTested }: Pick<StrategyRow, "coins" | "neverTested">
): ShelfLine {
  const account = line !== null && "account" in line ? line.account : null
  const followed = coins.find((one) => one.series === series)?.followed ?? null
  const stats =
    line !== null && "stats" in line ? line.stats : (followed?.stats ?? null)
  return {
    facts: factsOf(series),
    scores: account?.kScores ?? null,
    unscored: nightLacks(line, neverTested),
    each: stats !== null && stats.trades > 0 ? stats : null,
    trend: followed,
  }
}

/** Every contract that the nights test it on, and those that a bot trades it on besides. */
function linesOf(row: StrategyRow): ShelfLine[] {
  const { nightly, duty, rule } = row
  const tested = nightly.map(({ series }) => series)
  const traded = duty
    .map(({ series }) => series)
    .filter((series, at, all) => all.indexOf(series) === at)
    .filter((series) => !tested.includes(series))
  const here = [
    ...nightly.map(({ series, line }) => lineOf(series, line, row)),
    ...traded.map((series) => lineOf(series, null, row)),
  ]
  if (here.length > 0) return here
  const series = DEFAULT_SERIES[rule.market]
  return series === undefined ? [] : [lineOf(series, null, row)]
}

/** `byRank`, and equals in the order of the list of contracts. */
const byScore = (a: ShelfLine, b: ShelfLine): number =>
  byRank(a, b) || placeOf(a.facts.series) - placeOf(b.facts.series)

/** The larger number first, and what has none after all that do. */
const byNumber =
  (numberOf: (line: ShelfLine) => number | null) =>
  (a: ShelfLine, b: ShelfLine): number => {
    const [one, other] = [numberOf(a), numberOf(b)]
    if (one !== null && other !== null && one !== other) return other - one
    if ((one === null) !== (other === null)) return one === null ? 1 : -1
    return byScore(a, b)
  }

const COMPARE: Record<Order, (a: ShelfLine, b: ShelfLine) => number> = {
  score: byScore,
  // An average of a few trades can be anything, so it does not lead the list.
  each: byNumber(({ each }) =>
    each !== null && each.trades >= COMPARE_TRADES && each.days >= COMPARE_DAYS
      ? each.net
      : null
  ),
  // How sure the change is, not how large: above 1 it is "improving", below -1 "getting worse".
  trend: byNumber(({ trend }) => {
    if (trend === null || trend.trend.kind === "too_early") return null
    const { difference, margin } = trend.trend
    return margin > 0 ? difference / margin : 0
  }),
}

/**
 * The badges of a side are about the bots that `countsForSide` counts: nearly every strategy has a
 * paper bot of its own besides, which would say nothing here. A bot can have a strategy on one
 * asset class and not on another one that it is tested on.
 */
function botsOf(
  { duty }: StrategyRow,
  lines: readonly ShelfLine[]
): ShelfRow["bots"] {
  const here = duty.filter(
    // A backend that is some minutes older leaves `bot` out and lists the two from before the list alone.
    ({ bot, side, series }: StrategyRow["duty"][number] & { bot?: string }) =>
      countsForSide({ id: bot ?? side, side }) &&
      lines.some(({ facts }) => facts.series === series)
  )
  return SIDES.flatMap(({ value: side }) => {
    const its = here.filter((one) => one.side === side)
    return its.length === 0
      ? []
      : [{ side, isRunning: its.some(({ isRunning }) => isRunning) }]
  })
}

export function shelvesOf(
  rows: readonly StrategyRow[],
  choice: ContractChoice,
  order: Order = "score"
): Shelf[] {
  const compare = COMPARE[order]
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
          lines: lines.sort(compare),
          bots: botsOf(row, lines),
        }))
        // Two that `byRank` gives no place stay in the order of the catalog, whatever they trade.
        .sort((a, b) => {
          const [one, other] = [a.lines[0], b.lines[0]]
          if (!one || !other) return 0
          return order === "score" ? byRank(one, other) : compare(one, other)
        }),
    }
  })
}

/** The series that the choice above the list offers: those of its strategies. */
export const seriesOnShelves = (rows: readonly StrategyRow[]): string[] =>
  rows.flatMap((row) => linesOf(row).map(({ facts }) => facts.series))
