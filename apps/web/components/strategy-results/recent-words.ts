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
  signedDollars,
} from "@ktrader/ui/lib/format"

import type { BotSide } from "@/app/bot/side"
import type { StrategyRow } from "@/app/strategies/load"
import { nameInSentence } from "@/app/strategies/markets"
import {
  botOfProposal,
  type OfBot,
  type Proposal,
} from "@/app/strategies/proposals"

import { botInSentence } from "./words"

const counted = (count: number, one: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`

/** One line of the table: the test of a strategy on a coin, or what bots bought there. */
export interface RecentLine {
  /** Tells the line from all the others. */
  key: string
  coin: string
  /** Null for the test. */
  bot: BotSide | null
  recent: readonly RecentEdge[]
}

/** A strategy on one coin: its test first, then what bots bought there in the last 90 days. */
export type RecentGroup = RecentLine[]

const hasTrades = (recent: readonly RecentEdge[]): boolean =>
  recent.some(({ stats }) => stats.trades > 0)

const NONE: readonly RecentEdge[] = []

function groupsOf({
  ref,
  coins,
}: Pick<StrategyRow, "ref" | "coins">): RecentGroup[] {
  return coins.flatMap(({ series, name: coin, followed, traded }) => {
    if (!followed || !hasTrades(followed.recent)) return []
    const line = (bot: BotSide | null, recent = NONE): RecentLine[] =>
      hasTrades(recent)
        ? [{ key: `${ref} ${series} ${bot ?? "test"}`, coin, bot, recent }]
        : []
    return [
      [
        ...line(null, followed.recent),
        ...line("real", traded.real?.recent),
        ...line("paper", traded.paper?.recent),
      ],
    ]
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
 * A strategy on every coin that its test traded in the last 90 days, the surest edge of
 * the last 28 days first. Among equals the order of the row stays.
 */
export const recentGroups = (
  row: Pick<StrategyRow, "ref" | "coins">
): RecentGroup[] =>
  groupsOf(row)
    .map((group) => ({ group, sure: sureEdge(group) }))
    .sort((a, b) => b.sure - a.sure)
    .map(({ group }) => group)

/** Whose numbers a line holds. */
export const whoseWords = (bot: BotSide | null): string =>
  bot === null ? "Test" : bot === "real" ? "Real money" : "Paper"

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
        ? `${trades} on ${stats.days < 2 ? "one day" : counted(stats.days, "day")}`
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

/** Both versions beside each other on each coin, in a few words: what `proposalWords` explains. */
export const proposalSums = ({ coins }: Proposal): string[] =>
  coins.flatMap((coin) => {
    const days = PROPOSAL_DAYS.bar
    const [to, from] = [edgeOf(coin.to, days), edgeOf(coin.from, days)]
    return to && from
      ? `${coin.name}, last ${days} days: ${signedDollars(to.pnl)} against ${signedDollars(from.pnl)}`
      : []
  })

/** What the button of a proposal says. */
export const moveWords = (proposal: OfBot): string =>
  `Move ${botInSentence(botOfProposal(proposal))}`
