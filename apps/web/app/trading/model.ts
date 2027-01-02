/**
 * What the bots trade, contract type by contract type: which strategies are on duty
 * there, what they made, and whether that is what their tests promised. The dashboard,
 * the markets, the page of a contract type and the Bot page each show a part of this one
 * answer, so two pages never disagree about a number.
 *
 * The numbers of a side are those of `countsForSide`: every bot with real money together, and
 * on paper the main bot alone. Each other paper bot has lines and trades of its own (`lines`,
 * `StrategyHere.others`, `tradesOn`) and is never added to another.
 *
 * Pure: `load.ts` beside it reads the storage.
 */
import type { BacktestStats } from "@ktrader/core"
import type { KScores } from "@ktrader/core/account"
import { botsPositions } from "@ktrader/core/bot"
import { countsForSide } from "@ktrader/core/bots/list"
import { groupBy } from "@ktrader/core/group-by"
import { mergeTallies, tradeOf } from "@ktrader/core/records/bot-trades"
import { type Returns, returnsOf } from "@ktrader/core/records/returns"
import {
  type Average,
  type Comparison,
  compareTogether,
  compareWithTest,
  boughtDays,
} from "@ktrader/core/strategy/compare"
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
import type { EachBot, Everything, StrategyRow } from "../strategies/load"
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
  /** Its id on the list, and what people call it. */
  bot: string
  name: string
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

/** What the bots of a side that count do on one contract type, all their strategies together. */
export interface ContractSide {
  /** Null where it never traded and is not told to. */
  duty: Duty | null
  /** The bot that is nearest to trading there, by its id. An older backend leaves it out, and so `dot` and `isTrading`. */
  bot?: string
  /** Of that bot. */
  dot?: FeedState
  /** Whether one of the bots on duty there trades right now. */
  isTrading?: boolean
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
  /** Of every bot, real money first, and for each bot in the order of its plan. */
  lines: TradedLine[]
  /** How many paper bots beside the main one trade there now. An older backend leaves it out. */
  others?: number
  /** How many strategies the nights test there (`testedOn`). */
  strategies: number
}

/** The bots of a side that count in one asset class: all strategies that they are on there, held against their tests together. */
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

/** The bots of a side that count, together. */
export interface BotTrading {
  /** What the bar at the top of every page shows too. */
  account: AccountTotal
  /** "Running", "Off", "Stopped itself". */
  word: string
  dot: FeedState
  /** Whether one of them trades right now. */
  isTrading: boolean
  /** How many there are in use, and how many of them trade right now. An older backend leaves both out. */
  bots?: number
  trading?: number
  returns: Returns
  /** Markets that it holds something of right now. */
  open: number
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

type Sources = Pick<Everything, "byHash" | "bots" | "gone" | "now">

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

/** A strategy of a bot on a series, whoever knows of it first. */
const lineKey = (bot: string, hash: string, series: string): string =>
  `${bot} ${series} ${hash}`

function linesOf(
  { id: bot, name, side, onDuty, strategies, tradedBy }: EachBot,
  byHash: Sources["byHash"]
): TradedLine[] {
  const lineOf = (
    hash: string,
    row: StrategyRow,
    series: string,
    duty: Duty
  ): TradedLine => {
    const live = tradedBy(hash).get(series)?.each ?? null
    const test = testOn(row, series)
    return {
      key: lineKey(bot, hash, series),
      ...{ side, bot, name },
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
  const now = onDuty.flatMap(({ hash, series, isRunning }) => {
    const row = byHash.get(hash)
    return row
      ? [lineOf(hash, row, series, isRunning ? "running" : "assigned")]
      : []
  })
  const known = new Set(now.map(({ key }) => key))
  const past = strategies.flatMap((hash) => {
    const row = byHash.get(hash)
    if (!row) return []
    return [...tradedBy(hash).keys()]
      .filter((series) => !known.has(lineKey(bot, hash, series)))
      .map((series) => lineOf(hash, row, series, "past"))
  })
  return [...now, ...past]
}

function classesOf(
  side: BotSide,
  lines: readonly TradedLine[],
  bots: readonly EachBot[]
): ClassEdge[] {
  const daysOf = ({ bot, hash, facts }: TradedLine) =>
    bots.find(({ id }) => id === bot)?.daysOf(hash, facts.series) ?? []
  const now = lines
    .filter(({ duty }) => duty !== "past")
    .sort((a, b) => placeOf(a.facts.series) - placeOf(b.facts.series))
  return byClass(now, ({ facts }) => facts).map(({ of, members }) => {
    const { live, test, promised, comparison } = compareTogether(
      members.map((line) => ({
        days: daysOf(line),
        test: line.test?.stats ?? null,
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

const botOfLine = ({ bot, side }: TradedLine) => ({ id: bot, side })

const byDuty = (a: TradedLine, b: TradedLine): number =>
  ORDER.indexOf(a.duty) - ORDER.indexOf(b.duty)

/** The markets that each of these bots holds something of right now, by their series. */
const heldBy = (bots: readonly EachBot[]): string[] =>
  bots.flatMap(({ reading }) =>
    botsPositions(reading?.status).map(({ ticker }) => seriesOf(ticker))
  )

/**
 * @param stateOf What a bot is doing, in a word. `load.ts` takes it from the words of the Bot page.
 * @param accountOf What its account is worth.
 */
export function tradingOf(
  sources: Sources & Pick<Everything, "problems" | "listProblem">,
  stateOf: (
    reading: BotReading | null
  ) => Pick<BotTrading, "word" | "dot" | "isTrading">,
  accountOf: (reading: BotReading | null) => AccountTotal
): Trading {
  const { bots, byHash, gone, now, problems, listProblem } = sources
  const lines = bots.flatMap((bot) => linesOf(bot, byHash))
  const linesOn = groupBy(lines, ({ facts }) => facts.series)
  const states = new Map(
    bots.map(({ id, reading }) => [id, reading && stateOf(reading)])
  )
  const isOn = (bot: string): boolean => states.get(bot)?.isTrading === true
  const counted = (side: BotSide) => {
    const own = bots.filter((bot) => bot.side === side && countsForSide(bot))
    const filled = own.map(({ fills }) =>
      groupBy(fills, ({ ticker }) => seriesOf(ticker))
    )
    return { own, filled, held: heldBy(own) }
  }
  const sides = { real: counted("real"), paper: counted("paper") }
  const series = [
    ...new Set([
      ...SERIES_FACTS.map((one) => one.series),
      ...bots.flatMap(({ fills }) =>
        fills.map(({ ticker }) => seriesOf(ticker))
      ),
      ...heldBy(bots),
      ...linesOn.keys(),
    ]),
  ].sort((a, b) => placeOf(a) - placeOf(b))
  const sideOf = (side: BotSide, of: string): ContractSide => {
    const { filled, held } = sides[side]
    // Each bot by itself: two that bought in one market made two trades.
    const days = filled.flatMap((each) => boughtDays(each.get(of) ?? []))
    const hasTraded = filled.some((each) => each.has(of))
    const there = (linesOn.get(of) ?? [])
      .filter((line) => line.side === side && countsForSide(botOfLine(line)))
      .sort(byDuty)
    const onDuty = there.filter(isOnDuty)
    const nearestBot = there[0]?.bot ?? side
    return {
      // Trades that no strategy can be named for count too.
      duty:
        nearest(there.map(({ duty }) => duty)) ?? (hasTraded ? "past" : null),
      ...{ bot: nearestBot, dot: states.get(nearestBot)?.dot },
      isTrading: onDuty.some(({ bot }) => isOn(bot)),
      returns: returnsOf(days, now),
      open: held.filter((one) => one === of).length,
      verdict: loudest(onDuty.map(({ comparison }) => comparison)),
    }
  }
  const botOf = (side: BotSide): BotTrading => {
    const { own, held } = sides[side]
    const days = own.flatMap(({ fills }) => boughtDays(fills))
    // The one from before the list comes first, and always is there.
    const inUse = own.filter(({ id, reading }) => reading || id === side)
    const speaks = inUse.find(({ id }) => isOn(id)) ?? inUse[0]
    const accounts = inUse.map(({ reading }) => accountOf(reading))
    return {
      account:
        accounts.find(({ total }) => total !== null) ??
        accounts[0] ??
        accountOf(null),
      ...stateOf(speaks?.reading ?? null),
      bots: inUse.length,
      trading: inUse.filter(({ id }) => isOn(id)).length,
      returns: returnsOf(days, now),
      open: held.length,
      pulse: pulsesOf(days, newYorkDay(now)),
    }
  }
  const countedLines = lines.filter((line) => countsForSide(botOfLine(line)))
  return {
    now,
    bots: { real: botOf("real"), paper: botOf("paper") },
    scores: scoreBook(byHash.values()),
    contracts: series.map((of) => {
      const there = linesOn.get(of) ?? []
      const others = there.filter(
        (line) => line.duty === "running" && !countsForSide(botOfLine(line))
      )
      return {
        facts: factsOf(of),
        sides: { real: sideOf("real", of), paper: sideOf("paper", of) },
        lines: there,
        others: new Set(others.map(({ bot }) => bot)).size,
        strategies: testedOn(sources, of).length,
      }
    }),
    classes: BOTH.flatMap((side) =>
      classesOf(
        side,
        countedLines.filter((line) => line.side === side),
        bots
      )
    ),
    gone,
    problems: listProblem === null ? [...problems] : [...problems, listProblem],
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

/** A strategy on one contract type: its test, and what the bots made with it. */
export interface StrategyHere {
  hash: string
  ref: StrategyRef
  title: string
  test: TradedLine["test"]
  /** Null while no night has scored it there. */
  scores: KScores | null
  /** Of the bots that count, the one of each side that is nearest to trading it. */
  sides: Record<BotSide, TradedLine | null>
  /** Every other bot that trades or traded it there, those on duty first. An older backend leaves it out. */
  others?: TradedLine[]
}

/** Every strategy that a bot which counts trades or traded there, those on duty first, then every other one that is tested there, and last what only other bots traded. */
export function strategiesOn(
  lines: readonly TradedLine[],
  tested: readonly TestedLine[]
): StrategyHere[] {
  const counts = (line: TradedLine): boolean => countsForSide(botOfLine(line))
  const order = [...lines].sort(byDuty)
  const byHash = groupBy(order, ({ hash }) => hash)
  const found = new Map<string, StrategyHere>()
  for (const { hash, ref, title, test } of [
    ...order.filter(counts),
    // The paper bots beside the main one try out nearly every strategy, so theirs stand by their test like any other.
    ...tested,
    ...order,
  ]) {
    if (found.has(hash)) continue
    const own = byHash.get(hash) ?? []
    const nearestOn = (side: BotSide): TradedLine | null =>
      own.find((line) => line.side === side && counts(line)) ?? null
    const sides = { real: nearestOn("real"), paper: nearestOn("paper") }
    found.set(hash, {
      ...{ hash, ref, title, test, sides },
      scores: tested.find((one) => one.hash === hash)?.scores ?? null,
      others: own.filter((line) => line !== sides[line.side]),
    })
  }
  return [...found.values()]
}

/** A trade of a bot on one contract type. */
export interface ContractTrade {
  key: string
  side: BotSide
  /** The id on the list and the name of the bot. An older backend leaves both out. */
  bot?: string
  name?: string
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

/**
 * The newest trades on one contract type, the newest first: so many of the bots that count, and
 * as many of the other paper bots, which often make the same trade and would leave no room.
 */
export function tradesOn(
  bots: Everything["bots"],
  series: string,
  most: number
): ContractTrade[] {
  const newest = (some: readonly EachBot[]): ContractTrade[] =>
    some
      .flatMap(({ id: bot, name, side, fills }) =>
        mergeTallies(fills.filter(({ ticker }) => seriesOf(ticker) === series))
          .map(tradeOf)
          .map(({ ticker, ts, side: bought, qty, price, pnl }) => ({
            key: `${bot} ${ticker}`,
            ...{ side, bot, name, ticker, ts, bought, qty, price, pnl },
          }))
      )
      .sort((a, b) => b.ts - a.ts)
      .slice(0, most)
  return [
    ...newest(bots.filter(countsForSide)),
    ...newest(bots.filter((bot) => !countsForSide(bot))),
  ].sort((a, b) => b.ts - a.ts)
}

/** Whether a bot trades there now or will from its next start on. */
export const isOnDuty = ({ duty }: Pick<ContractSide, "duty">): boolean =>
  duty === "running" || duty === "assigned"

/** The contract types that a bot which counts trades, or is told to. */
export const activeContracts = (
  contracts: readonly ContractTrading[]
): ContractTrading[] =>
  contracts.filter(({ sides }) => isOnDuty(sides.real) || isOnDuty(sides.paper))
