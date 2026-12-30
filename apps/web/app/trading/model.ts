/**
 * What the two bots trade, contract type by contract type: which strategies are on duty
 * there, what they made, and whether that is what their tests promised. The dashboard,
 * the markets, the page of a contract type and the Bot page each show a part of this one
 * answer, so two pages never disagree about a number.
 *
 * Pure: `load.ts` beside it reads the storage.
 */
import type { BacktestStats } from "@ktrader/core"
import { mergeTallies, tradeOf } from "@ktrader/core/records/bot-trades"
import {
  profitByDay,
  type Returns,
  returnsOf,
} from "@ktrader/core/records/returns"
import {
  type Comparison,
  compareWithTest,
  liveDays,
} from "@ktrader/core/strategy/compare"
import type { LegTally } from "@ktrader/core/strategy/run-legs"
import {
  factsOf,
  placeOf,
  SERIES_FACTS,
  type SeriesFacts,
} from "@ktrader/kalshi/contract-kinds"
import { seriesOf } from "@ktrader/kalshi/coins"
import type { FeedState } from "@ktrader/ui/lib/contract"

import { type TestOf, testOf } from "../../components/strategy-results/words"
import type { AccountTotal, BotReading } from "../bot/api"
import type { BotSide } from "../bot/side"
import type { Everything, StrategyRow } from "../strategies/load"
import type { StrategyRef } from "../strategies/names"

/** Real money first, as on every page. */
export const BOTH: readonly BotSide[] = ["real", "paper"]

/**
 * `running`: the run under way trades it. `assigned`: the next start will. `past`: neither,
 * and there are trades from before.
 */
export type Duty = "running" | "assigned" | "past"

/** One strategy of one bot on one contract type. */
export interface TradedLine {
  key: string
  side: BotSide
  facts: SeriesFacts
  /** `bodyHash` of its rule. */
  hash: string
  ref: StrategyRef
  /** "Learned odds 2: every minute". */
  title: string
  duty: Duty
  /** The bot's trades there, in the numbers of a test. Null before the first. */
  live: BacktestStats | null
  /** The test on these contracts that it is held against. Null while there is none. */
  test: Pick<TestOf, "kind" | "stats"> | null
  comparison: Comparison
}

/** What one bot does on one contract type, all its strategies together. */
export interface ContractSide {
  /** Null where it never traded and is not told to. */
  duty: Duty | null
  returns: Returns
  /** Markets there that it holds something of right now. */
  open: number
}

export interface ContractTrading {
  facts: SeriesFacts
  sides: Record<BotSide, ContractSide>
  /** Real money first, and for each bot in the order of its plan. */
  lines: TradedLine[]
}

export interface BotTrading {
  account: AccountTotal
  /** "Running", "Off", "Stopped itself". */
  word: string
  dot: FeedState
  /** Whether it trades right now. */
  isTrading: boolean
  returns: Returns
  /** What it had made up to the end of each day with a trade. */
  profit: { day: string; pnl: number }[]
}

export interface Trading {
  now: number
  bots: Record<BotSide, BotTrading>
  /** Every contract type of the list in its order, then others that a bot traded. */
  contracts: ContractTrading[]
  problems: string[]
}

type Sources = Pick<
  Everything,
  "byHash" | "onDuty" | "fills" | "readings" | "now"
>

/** A strategy on a series, whoever knows of it first. */
const lineKey = (side: BotSide, hash: string, series: string): string =>
  `${side} ${series} ${hash}`

function linesOf(side: BotSide, { byHash, onDuty }: Sources): TradedLine[] {
  const lineOf = (
    hash: string,
    row: StrategyRow,
    series: string,
    duty: Duty
  ): TradedLine => {
    const coin = row.coins.find((one) => one.series === series)
    const live = coin?.traded[side]?.each ?? null
    const test = testOf(
      { series, followed: coin?.followed ?? null },
      row.backtested,
      row.nightly
    )
    return {
      key: lineKey(side, hash, series),
      side,
      facts: factsOf(series),
      hash,
      ref: row.ref,
      title: row.title,
      duty,
      live,
      test: test && { kind: test.kind, stats: test.stats },
      comparison: compareWithTest(live, test?.stats ?? null),
    }
  }
  const now = onDuty[side].flatMap(({ hash, series, isRunning }) => {
    const row = byHash.get(hash)
    return row
      ? [lineOf(hash, row, series, isRunning ? "running" : "assigned")]
      : []
  })
  const known = new Set(now.map(({ key }) => key))
  const past = Array.from(byHash).flatMap(([hash, row]) =>
    row.coins
      .filter(
        ({ series, traded }) =>
          traded[side] !== null && !known.has(lineKey(side, hash, series))
      )
      .map(({ series }) => lineOf(hash, row, series, "past"))
  )
  return [...now, ...past]
}

const ORDER: readonly Duty[] = ["running", "assigned", "past"]

/** The nearest of these to the trading of this moment. */
const nearest = (duties: readonly Duty[]): Duty | null =>
  ORDER.find((one) => duties.includes(one)) ?? null

/** The fills of each series by themselves. */
function bySeries(fills: readonly LegTally[]): Map<string, LegTally[]> {
  const found = new Map<string, LegTally[]>()
  for (const fill of fills) {
    const series = seriesOf(fill.ticker)
    const group = found.get(series)
    if (group) group.push(fill)
    else found.set(series, [fill])
  }
  return found
}

/**
 * @param stateOf What a bot is doing, in a word. `load.ts` takes it from the words of the Bot page.
 * @param accountOf What its account is worth.
 */
export function tradingOf(
  sources: Sources & { problems: readonly string[] },
  stateOf: (
    reading: BotReading | null
  ) => Pick<BotTrading, "word" | "dot" | "isTrading">,
  accountOf: (reading: BotReading | null) => AccountTotal
): Trading {
  const { fills, readings, now, problems } = sources
  const lines = {
    real: linesOf("real", sources),
    paper: linesOf("paper", sources),
  }
  const filled = { real: bySeries(fills.real), paper: bySeries(fills.paper) }
  const held = (side: BotSide): string[] =>
    (readings[side]?.status?.positions ?? []).map(({ ticker }) =>
      seriesOf(ticker)
    )
  const holding = { real: held("real"), paper: held("paper") }
  const others = BOTH.flatMap((side) => [
    ...filled[side].keys(),
    ...holding[side],
    ...lines[side].map(({ facts }) => facts.series),
  ])
  const series = [
    ...new Set([...SERIES_FACTS.map((one) => one.series), ...others]),
  ].sort((a, b) => placeOf(a) - placeOf(b))
  const sideOf = (side: BotSide, of: string): ContractSide => {
    const own = filled[side].get(of) ?? []
    const duties = lines[side]
      .filter(({ facts }) => facts.series === of)
      .map(({ duty }) => duty)
    return {
      // Trades that no strategy can be named for count too.
      duty: nearest(duties) ?? (own.length > 0 ? "past" : null),
      returns: returnsOf(liveDays(own), now),
      open: holding[side].filter((one) => one === of).length,
    }
  }
  const botOf = (side: BotSide): BotTrading => {
    const days = liveDays(fills[side])
    return {
      account: accountOf(readings[side]),
      ...stateOf(readings[side]),
      returns: returnsOf(days, now),
      profit: profitByDay(days),
    }
  }
  return {
    now,
    bots: { real: botOf("real"), paper: botOf("paper") },
    contracts: series.map((of) => ({
      facts: factsOf(of),
      sides: { real: sideOf("real", of), paper: sideOf("paper", of) },
      lines: BOTH.flatMap((side) =>
        lines[side].filter(({ facts }) => facts.series === of)
      ),
    })),
    problems: [...problems],
  }
}

/** A trade of a bot on one contract type. */
export interface ContractTrade {
  key: string
  side: BotSide
  ticker: string
  ts: number
  /** The side of the contract that it bought. */
  bought: "yes" | "no" | "both"
  qty: number
  /** What one contract cost, in price units. */
  price: number
  /** After fees. Null while the result is not known. */
  pnl: number | null
}

/** The newest trades of both bots on one contract type, the newest first. */
export const tradesOn = (
  fills: Everything["fills"],
  series: string,
  most: number
): ContractTrade[] =>
  BOTH.flatMap((side) =>
    mergeTallies(
      fills[side].filter(({ ticker }) => seriesOf(ticker) === series)
    )
      .map(tradeOf)
      .map(({ ticker, ts, side: bought, qty, price, pnl }) => ({
        key: `${side} ${ticker}`,
        side,
        ticker,
        ts,
        bought,
        qty,
        price,
        pnl,
      }))
  )
    .sort((a, b) => b.ts - a.ts)
    .slice(0, most)

/** Whether a bot trades there now or will from its next start on. */
export const isOnDuty = ({ duty }: Pick<ContractSide, "duty">): boolean =>
  duty === "running" || duty === "assigned"

/** The contract types that a bot trades, or is told to. */
export const activeContracts = (
  contracts: readonly ContractTrading[]
): ContractTrading[] =>
  contracts.filter(({ sides }) => isOnDuty(sides.real) || isOnDuty(sides.paper))
