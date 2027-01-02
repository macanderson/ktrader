/**
 * What the two bots trade, contract type by contract type: which strategies are on duty
 * there, what they made, and whether that is what their tests promised. The dashboard,
 * the markets, the page of a contract type and the Bot page each show a part of this one
 * answer, so two pages never disagree about a number.
 *
 * Pure: `load.ts` beside it reads the storage.
 */
import type { BacktestStats } from "@ktrader/core"
import type { KScores } from "@ktrader/core/account"
import { botsPositions } from "@ktrader/core/bot"
import { mergeTallies, tradeOf } from "@ktrader/core/records/bot-trades"
import {
  profitByDay,
  type Returns,
  returnsOf,
} from "@ktrader/core/records/returns"
import {
  type Average,
  type Comparison,
  compareTogether,
  compareWithTest,
  liveDays,
} from "@ktrader/core/strategy/compare"
import type { LegTally } from "@ktrader/core/strategy/run-legs"
import { newYorkDay } from "@ktrader/core/time"
import type { Micros } from "@ktrader/core/units"
import {
  factsOf,
  type Named,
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
import { scoreBook, type ScoreBook } from "../strategies/picked"
import { byClass } from "./contracts"
import { type Pulses, pulsesOf } from "./pulses"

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
  /** The trades there of this bot alone, in the numbers of a test. Null before the first. */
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
  /** What all its strategies there say together. Null where it does not trade. */
  verdict: Comparison["kind"] | null
}

/** A strategy that the nights test on a contract type, whether or not a bot trades it. */
export interface TestedLine {
  hash: string
  ref: StrategyRef
  title: string
  /** The newest test on these contracts, the one that a bot is held against too. */
  test: Pick<TestOf, "kind" | "stats"> | null
  /** Null while its last night has too few days to score. */
  scores: KScores | null
}

export interface ContractTrading {
  facts: SeriesFacts
  sides: Record<BotSide, ContractSide>
  /** Real money first, and for each bot in the order of its plan. */
  lines: TradedLine[]
  /** How many strategies the nights test there (`testedOn`). */
  strategies: number
}

/** One bot in one asset class: all strategies that it is on there, held against their tests together. */
export interface ClassEdge {
  side: BotSide
  of: Named
  /** The average for one contract. Null without a trade that a test stands beside. */
  live: Average | null
  test: Average | null
  /** What those trades made, and what they would have made at the averages of the tests. */
  made: Micros
  promised: Micros
  comparison: Comparison
}

export interface BotTrading {
  account: AccountTotal
  /** "Running", "Off", "Stopped itself". */
  word: string
  dot: FeedState
  /** Whether it trades right now. */
  isTrading: boolean
  returns: Returns
  /** Markets that it holds something of right now. */
  open: number
  /** What it had made up to the end of each New York day with a trade. */
  profit: { ts: number; pnl: number }[]
  /** The numbers to watch for each period that ends today, against the period before. */
  pulse: Pulses
}

export interface Trading {
  now: number
  bots: Record<BotSide, BotTrading>
  /** Every contract type of the list in its order, then others that a bot traded. */
  contracts: ContractTrading[]
  /** Only for what a bot is on now. Real money first, and the classes in the order of the list. */
  classes: ClassEdge[]
  /** The strategies that the owner deleted, by `bodyHash`: no choice for a bot. */
  gone: string[]
  /** Of every strategy that can be picked, for the pages where one is. */
  scores: ScoreBook
  problems: string[]
}

type Sources = Pick<
  Everything,
  | "byHash"
  | "onDuty"
  | "fills"
  | "tradedBy"
  | "daysOf"
  | "readings"
  | "gone"
  | "now"
>

/** The test of a strategy on a series that its trades there are held against. */
function testOn(
  { coins, backtested, nightly }: StrategyRow,
  series: string
): TradedLine["test"] {
  const followed = coins.find((one) => one.series === series)?.followed ?? null
  const test = testOf({ series, followed }, backtested, nightly)
  return test && { kind: test.kind, stats: test.stats }
}

/** Every strategy that the nights test on a series, the best K Profit Score first. One that the owner deleted is left out. */
export const testedOn = (
  { byHash }: Pick<Sources, "byHash">,
  series: string
): TestedLine[] =>
  Array.from(byHash)
    .flatMap(([hash, row]) => {
      const night = row.nightly.find((one) => one.series === series)
      if (row.isDeleted || !night) return []
      const { line } = night
      const scores =
        line !== null && "account" in line
          ? (line.account?.kScores ?? null)
          : null
      const { ref, title } = row
      return [{ hash, ref, title, test: testOn(row, series), scores }]
    })
    .sort((a, b) => (b.scores?.profit ?? 0) - (a.scores?.profit ?? 0))

/** A strategy on a series, whoever knows of it first. */
const lineKey = (side: BotSide, hash: string, series: string): string =>
  `${side} ${series} ${hash}`

function linesOf(
  side: BotSide,
  { byHash, onDuty, tradedBy }: Sources
): TradedLine[] {
  const lineOf = (
    hash: string,
    row: StrategyRow,
    series: string,
    duty: Duty
  ): TradedLine => {
    const live = tradedBy(side, hash).get(series)?.each ?? null
    const test = testOn(row, series)
    return {
      key: lineKey(side, hash, series),
      side,
      facts: factsOf(series),
      hash,
      ref: row.ref,
      title: row.title,
      duty,
      live,
      test,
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
    [...tradedBy(side, hash).keys()]
      .filter((series) => !known.has(lineKey(side, hash, series)))
      .map((series) => lineOf(hash, row, series, "past"))
  )
  return [...now, ...past]
}

function classesOf(
  side: BotSide,
  lines: readonly TradedLine[],
  daysOf: Sources["daysOf"]
): ClassEdge[] {
  const now = lines
    .filter(({ duty }) => duty !== "past")
    .sort((a, b) => placeOf(a.facts.series) - placeOf(b.facts.series))
  return byClass(now, ({ facts }) => facts).map(({ of, members }) => {
    const { live, test, promised, comparison } = compareTogether(
      members.map(({ hash, facts, test }) => ({
        days: daysOf(side, hash, facts.series),
        test: test?.stats ?? null,
      }))
    )
    const each = live && {
      trades: live.trades,
      days: live.days,
      net: live.net,
      margin: live.margin,
    }
    return {
      ...{ side, of, live: each, test, made: live?.pnl ?? 0 },
      ...{ promised, comparison },
    }
  })
}

const ORDER: readonly Duty[] = ["running", "assigned", "past"]

/** The nearest of these to the trading of this moment. */
const nearest = (duties: readonly Duty[]): Duty | null =>
  ORDER.find((one) => duties.includes(one)) ?? null

const LOUDEST: readonly Comparison["kind"][] = [
  "behind",
  "ahead",
  "in_line",
  "too_few",
  "no_trades",
  "no_test",
]

/** One verdict for several strategies: the one that asks most for a look. */
export const loudest = (
  comparisons: readonly Pick<Comparison, "kind">[]
): Comparison["kind"] | null =>
  LOUDEST.find((one) => comparisons.some(({ kind }) => kind === one)) ?? null

/** Noon in New York, give or take an hour: a moment that every clock puts on that day. */
const noonOf = (day: string): number => Date.parse(`${day}T17:00:00Z`)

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
  const { fills, readings, gone, now, problems } = sources
  const lines = {
    real: linesOf("real", sources),
    paper: linesOf("paper", sources),
  }
  const filled = { real: bySeries(fills.real), paper: bySeries(fills.paper) }
  const held = (side: BotSide): string[] =>
    botsPositions(readings[side]?.status).map(({ ticker }) => seriesOf(ticker))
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
    const there = lines[side].filter(({ facts }) => facts.series === of)
    const duties = there.map(({ duty }) => duty)
    return {
      // Trades that no strategy can be named for count too.
      duty: nearest(duties) ?? (own.length > 0 ? "past" : null),
      returns: returnsOf(liveDays(own), now),
      open: holding[side].filter((one) => one === of).length,
      verdict: loudest(
        there
          .filter(({ duty }) => duty !== "past")
          .map(({ comparison }) => comparison)
      ),
    }
  }
  const botOf = (side: BotSide): BotTrading => {
    const days = liveDays(fills[side])
    return {
      account: accountOf(readings[side]),
      ...stateOf(readings[side]),
      returns: returnsOf(days, now),
      open: holding[side].length,
      profit: profitByDay(days).map(({ day, pnl }) => ({
        ts: noonOf(day),
        pnl,
      })),
      pulse: pulsesOf(days, newYorkDay(now)),
    }
  }
  return {
    now,
    bots: { real: botOf("real"), paper: botOf("paper") },
    scores: scoreBook(sources.byHash.values()),
    contracts: series.map((of) => ({
      facts: factsOf(of),
      sides: { real: sideOf("real", of), paper: sideOf("paper", of) },
      lines: BOTH.flatMap((side) =>
        lines[side].filter(({ facts }) => facts.series === of)
      ),
      strategies: testedOn(sources, of).length,
    })),
    classes: BOTH.flatMap((side) =>
      classesOf(side, lines[side], sources.daysOf)
    ),
    gone,
    problems: [...problems],
  }
}

const nothing: ContractSide = {
  duty: null,
  returns: returnsOf([], 0),
  open: 0,
  verdict: null,
}

/** A contract type for whoever has no bots. */
export const NOT_TRADED: Omit<ContractTrading, "facts"> = {
  sides: { real: nothing, paper: nothing },
  lines: [],
  strategies: 0,
}

/** A strategy on one contract type: its test, and what each bot made with it. */
export interface StrategyHere {
  hash: string
  ref: StrategyRef
  title: string
  test: TradedLine["test"]
  /** Null while no night has scored it there. */
  scores: KScores | null
  sides: Record<BotSide, TradedLine | null>
}

/** Every strategy that a bot trades or traded there, those on duty first, and then every other one that is tested there. */
export function strategiesOn(
  lines: readonly TradedLine[],
  tested: readonly TestedLine[]
): StrategyHere[] {
  const order = [...lines].sort(
    (a, b) => ORDER.indexOf(a.duty) - ORDER.indexOf(b.duty)
  )
  const found = new Map<string, StrategyHere>()
  for (const { hash, ref, title, test } of [...order, ...tested])
    if (!found.has(hash))
      found.set(hash, {
        ...{ hash, ref, title, test },
        scores: tested.find((one) => one.hash === hash)?.scores ?? null,
        sides: {
          real: lines.find((o) => o.hash === hash && o.side === "real") ?? null,
          paper:
            lines.find((o) => o.hash === hash && o.side === "paper") ?? null,
        },
      })
  return [...found.values()]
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
