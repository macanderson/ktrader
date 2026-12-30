/**
 * The edge of the last 7, 28, and 90 days in words: the lines of the table "The last 7,
 * 28, and 90 days", and what a proposal says. The numbers come from
 * `@ktrader/core/strategy/recent` and `propose`. No markup.
 */
import type { BacktestStats } from "@ktrader/core"
import { PROPOSAL_DAYS } from "@ktrader/core/strategy/propose"
import { edgeOf, type RecentEdge } from "@ktrader/core/strategy/recent"
import { PRICE_ONE } from "@ktrader/core/units"
import {
  betweenEach,
  eachDollars,
  plainDollars,
  rangeEach,
} from "@ktrader/ui/lib/format"

import type { BotSide } from "@/app/bot/side"
import type { StrategiesRead, StrategyRow } from "@/app/strategies/load"
import { nameInSentence } from "@/app/strategies/markets"
import type { Proposal } from "@/app/strategies/proposals"

import { BOT_NAMES } from "./words"

const counted = (count: number, one: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`

/** One line of the table: the test of a strategy on a coin, or what a bot bought there. */
export interface RecentLine {
  /** Tells the line from all the others. */
  key: string
  /** "Learned odds 12: bids first". Lines of one strategy and coin share it. */
  name: string
  coin: string
  /** Null for the test. */
  bot: BotSide | null
  recent: readonly RecentEdge[]
}

/** A strategy on one coin: its test first, then each bot that bought there in the last 90 days. */
export type RecentGroup = RecentLine[]

const hasTrades = (recent: readonly RecentEdge[]): boolean =>
  recent.some(({ stats }) => stats.trades > 0)

function groupsOfRow(row: StrategyRow, name: string): RecentGroup[] {
  return row.coins.flatMap(({ series, name: coin, followed, traded }) => {
    if (!followed || !hasTrades(followed.recent)) return []
    const lines: RecentLine[] = [
      {
        key: `${row.ref} ${series} test`,
        name,
        coin,
        bot: null,
        recent: followed.recent,
      },
    ]
    for (const bot of ["real", "paper"] as const) {
      const recent = traded[bot]?.recent
      if (recent && hasTrades(recent))
        lines.push({
          key: `${row.ref} ${series} ${bot}`,
          name,
          coin,
          bot,
          recent,
        })
    }
    return [lines]
  })
}

/**
 * The lowest edge that the window that proposals go by still makes likely. A test
 * with few trades has a wide margin, so it stands below one that is as good and surer.
 */
const sureEdge = ([test]: RecentGroup): number => {
  const stats = test && edgeOf(test.recent, PROPOSAL_DAYS.bar)
  return stats && stats.trades > 0
    ? stats.net - stats.margin
    : Number.NEGATIVE_INFINITY
}

/**
 * Every strategy on every coin that its test traded in the last 90 days, the surest edge
 * of the last 28 days first. Among equals the order of the page stays.
 */
export function recentGroups({
  strategies,
  own,
}: Pick<StrategiesRead, "strategies" | "own">): RecentGroup[] {
  const groups = [
    ...strategies.flatMap(({ name, rows }) =>
      rows.flatMap((row, at) =>
        groupsOfRow(row, `${name} ${at + 1}: ${row.name ?? ""}`)
      )
    ),
    ...own.flatMap((row) =>
      groupsOfRow(row, row.name ?? "A rule that a bot traded")
    ),
  ]
  return groups
    .map((group, at) => ({ group, at, sure: sureEdge(group) }))
    .sort((a, b) => b.sure - a.sure || a.at - b.at)
    .map(({ group }) => group)
}

/** How many strategies the table shows before someone asks for all of them. */
const FIRST_GROUPS = 10

/** What the table shows at first: the surest ones, and every one that a bot bought with. */
export const firstGroups = (groups: readonly RecentGroup[]): RecentGroup[] =>
  groups.filter((group, at) => at < FIRST_GROUPS || group.length > 1)

/** Whose numbers a line holds. */
export const whoseWords = (bot: BotSide | null): string =>
  bot === null ? "Test" : bot === "real" ? "Real money" : "Paper bot"

/** One cell: what a contract made on average, and below it how sure that is. Null without a trade. */
export function edgeCell(
  stats: BacktestStats | null
): { made: string; sure: string } | null {
  if (stats === null || stats.trades === 0) return null
  const trades = counted(stats.trades, "trade")
  return {
    made: eachDollars(stats.net),
    sure:
      stats.days < 2 || stats.margin >= PRICE_ONE
        ? `${trades} on one day`
        : `${rangeEach(stats.net, stats.margin)}, ${trades}`,
  }
}

const madeWords = (pnl: number): string =>
  pnl < 0 ? `lost ${plainDollars(-pnl)}` : `made ${plainDollars(pnl)}`

/** "Trade Learned odds 12: bids first in place of Learned odds 10: by the night's numbers". */
export const proposalTitle = ({ from, to }: Proposal): string =>
  `Trade ${to} in place of ${from}`

/**
 * Why a proposal is made, a sentence or two for each coin: what both versions made in
 * the last 28 days and in all days that both tests hold, up to 90, with one contract an
 * order, and how sure the edge is.
 */
export function proposalWords({ from, coins }: Proposal): string[] {
  return coins.map((coin) => {
    const [bar, long] = [PROPOSAL_DAYS.bar, PROPOSAL_DAYS.agrees].map(
      (days) => ({
        days,
        to: edgeOf(coin.to, days),
        from: edgeOf(coin.from, days),
      })
    )
    if (!bar?.to || !bar.from || !long?.to || !long.from) return ""
    const on = nameInSentence(coin.name)
    return [
      `In the last ${bar.days} days its test on ${on} ${madeWords(bar.to.pnl)} with one contract an order, in ${counted(bar.to.trades, "trade")}.`,
      `That is ${eachDollars(bar.to.net)} on each contract, most likely ${betweenEach(bar.to.net, bar.to.margin)}.`,
      `${from} ${madeWords(bar.from.pnl)} there.`,
      `In the last ${Math.min(coin.held, long.days)} days: ${plainDollars(long.to.pnl)} against ${plainDollars(long.from.pnl)}.`,
    ].join(" ")
  })
}

/** What the button of a proposal says. */
export const moveWords = (side: BotSide): string =>
  `Move the ${BOT_NAMES[side]}`
