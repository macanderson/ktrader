/**
 * What the results of a strategy say, in plain words and in dollars. The numbers come
 * from `@ktrader/core`: this only picks which ones to show and says them. A strategy is
 * tested and traded on the contracts of more than one coin, so every number names its coin.
 */
import type { BacktestStats } from "@ktrader/core"
import { isOldBot, type ListedBot } from "@ktrader/core/bots/list"
import type { KScores, RunMoney, ScoreTone } from "@ktrader/core/account"
import { MIN_DAYS } from "@ktrader/core/sim/stats"
import {
  COMPARE_DAYS,
  COMPARE_TRADES,
  type Comparison,
  compareWithTest,
} from "@ktrader/core/strategy/compare"
import { PRICE_ONE } from "@ktrader/core/units"
import {
  became,
  betweenEach,
  dayOfYear,
  dayWithin,
  eachDollars,
  perContract,
  percent,
  plainDollars,
} from "@ktrader/ui/lib/format"

import type { BotSide } from "@/app/bot/side"
import type {
  NightlyLine,
  NightlyTest,
  OnCoin,
  StrategyRow,
} from "@/app/strategies/load"
import { nameInSentence } from "@/app/strategies/markets"

export const BOT_NAMES: Record<BotSide, string> = {
  paper: "paper bot",
  real: "real-money bot",
}

/** A bot by its name: "Ether", or "paper bot" and "real-money bot" for the two from before the list. */
export const nameOfBot = ({
  id,
  name,
  side,
}: Pick<ListedBot, "id" | "name" | "side">): string =>
  isOldBot(id) ? BOT_NAMES[side] : name

/** The same inside a sentence: "the paper bot". */
export const botInSentence = (
  bot: Pick<ListedBot, "id" | "name" | "side">
): string => (isOldBot(bot.id) ? `the ${BOT_NAMES[bot.side]}` : bot.name)

const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

export const K_PROFIT = "K Profit Score"
export const K_SAFETY = "K Safety Score"

/** What the colour of a score says, for whoever does not see it. */
export const TONE_WORDS: Record<ScoreTone, string> = {
  good: "Good",
  fair: "Fair",
  bad: "Bad",
}

/** What the two scores of a test are read from, in one line each. */
export function kScoreWords({
  paths,
  days,
  start,
  middle,
  profitable,
  dead,
  fall,
}: KScores): {
  /** What each score is read from, in a few words. */
  short: { profit: string; safety: string }
  profit: string
  safety: string
  warning: string | null
} {
  const of100 = (share: number): number => Math.round(share * 100)
  return {
    short: {
      profit: "By the middle one of the replays",
      safety: `${of100(profitable)} of 100 replays made money`,
    },
    profit: `The score goes by the middle one of ${paths.toLocaleString("en-US")} replays: ${became(start, middle)} in ${counted(days, "day")}. The range says how far others ended from it.`,
    safety: `${of100(profitable)} of 100 replays ended above ${plainDollars(start)}. ${of100(dead)} of 100 died. A typical one fell ${percent(fall)} from its high on the way.`,
    // One sentence at most: what speaks most against a low score.
    warning:
      profitable < 0.5
        ? "Most replays lost money."
        : fall > 0.5
          ? `Big swings: half of the replays fell by more than ${percent(fall)} on the way.`
          : null,
  }
}

/** A test with a day of its own: your newest backtest, or a nightly test. */
export interface DatedTest {
  kind: "backtest" | "nightly"
  /** Null for data that is no series of Kalshi's. */
  series: string | null
  market: string | null
  ts: number
  stats: BacktestStats
  tradesADay: number | null
  account: RunMoney | null
}

type Tests = Pick<StrategyRow, "backtested" | "nightly">

const mine = (backtested: StrategyRow["backtested"]): DatedTest | null =>
  backtested && { kind: "backtest", ...backtested }

/** The nightly tests that made numbers, Bitcoin first. */
const nightTests = (
  nightly: StrategyRow["nightly"]
): (DatedTest & Pick<NightlyTest, "series" | "market">)[] =>
  nightly.flatMap(({ series, market, line }) =>
    line !== null && !("problem" in line)
      ? [{ kind: "nightly", series, market, ...line }]
      : []
  )

const newerOf = (
  a: DatedTest | null | undefined,
  b: DatedTest | null | undefined
): DatedTest | null => (a && b ? (a.ts > b.ts ? a : b) : (a ?? b ?? null))

/**
 * Why the night could not test it, on the first coin where it could not. Without such a line, why no
 * test ever comes. Null when it could, and while a test is still to come.
 */
export function nightProblem({
  nightly,
  neverTested,
}: Pick<StrategyRow, "nightly" | "neverTested">): string | null {
  const [problem] = nightly.flatMap(({ line }) =>
    line !== null && "problem" in line ? [line.problem] : []
  )
  return problem ?? neverTested ?? null
}

/**
 * The newest test of a strategy: your backtest or the night's, whichever is newer.
 * The night's is the one on the coin of your backtest, and without one on the first
 * coin with a trade.
 */
export function newestTest({ backtested, nightly }: Tests): DatedTest | null {
  const nights = nightTests(nightly)
  const night =
    nights.find(({ series }) => series === backtested?.series) ??
    nights.find(({ stats }) => stats.trades > 0) ??
    nights[0]
  return newerOf(mine(backtested), night)
}

/** The scores of a strategy: those of its newest test. Null when that test worked none out. */
export const scoresOf = (row: Tests): KScores | null =>
  newestTest(row)?.account?.kScores ?? null

/** The numbers that a strategy's bots are measured against on one coin. */
export interface TestOf {
  /** Followed day by day on Kalshi's prices, or a test like the Backtest page's: yours or a night's. */
  kind: "followed" | DatedTest["kind"]
  stats: BacktestStats
  tradesADay: number | null
}

const hasTrades = <T extends { stats: BacktestStats }>(
  test: T | null
): test is T => test !== null && test.stats.trades > 0

/**
 * The test of a strategy on one coin. The days that were followed count before a
 * test like the Backtest page's: there are more of them, and nobody picked them. Else the
 * newer of your backtest and the night's test. A backtest counts for the coin whose
 * prices it ran on, and for every coin when its data names none.
 */
export function testOf(
  { series, followed }: Pick<OnCoin, "series" | "followed">,
  backtested: StrategyRow["backtested"],
  nightly: StrategyRow["nightly"] = []
): TestOf | null {
  if (hasTrades(followed))
    return {
      kind: "followed",
      stats: followed.stats,
      tradesADay: followed.tradesADay,
    }
  const own =
    hasTrades(backtested) &&
    (backtested.series === null || backtested.series === series)
      ? mine(backtested)
      : null
  const night = nightTests(nightly).find(
    (one) => one.series === series && one.stats.trades > 0
  )
  const test = newerOf(own, night)
  return (
    test && {
      kind: test.kind,
      stats: test.stats,
      tradesADay: test.tradesADay,
    }
  )
}

/** Whether its test is the days that were followed on some coin. The newest backtest stands in while it is not. */
export const isFollowed = ({ coins }: Pick<StrategyRow, "coins">): boolean =>
  coins.some(({ followed }) => hasTrades(followed))

/** One line of the table: a test or a bot on one coin. */
export interface ResultLine {
  /** Tells the line from the others of its strategy. */
  key: string
  /** "Bitcoin test", "Ethereum on paper": every line says whose contracts it is about. */
  name: string
  stats: BacktestStats
  tradesADay: number | null
}

const LINE_NAMES: Record<BotSide, string> = {
  paper: "on paper",
  real: "with real money",
}

/**
 * The lines of the table, coin by coin: the test on a coin, then what bots traded
 * there on paper and with real money. A strategy that nobody followed begins with its newest backtest and its nightly
 * tests, the newer of the two for a coin that has both. Only what has a trade with a
 * result gets a line.
 */
export function resultLines({
  coins,
  backtested,
  nightly,
}: Pick<StrategyRow, "coins" | "backtested" | "nightly">): ResultLine[] {
  const lines: ResultLine[] = []
  if (!isFollowed({ coins })) {
    const own = hasTrades(backtested) ? backtested : null
    const nights = nightTests(nightly).filter(
      ({ series, ts, stats }) =>
        stats.trades > 0 && !(own?.series === series && own.ts > ts)
    )
    if (own && !nights.some(({ series }) => series === own.series))
      lines.push({
        key: "backtest",
        name:
          own.market === null
            ? "Backtest"
            : `${nameInSentence(own.market)} backtest`,
        stats: own.stats,
        tradesADay: own.tradesADay,
      })
    for (const { series, market, stats, tradesADay } of nights)
      lines.push({
        key: `${series} nightly`,
        name: `${nameInSentence(market)} nightly test`,
        stats,
        tradesADay,
      })
  }
  for (const { series, name, followed, traded } of coins) {
    if (hasTrades(followed))
      lines.push({
        key: `${series} test`,
        name: `${nameInSentence(name)} test`,
        stats: followed.stats,
        tradesADay: followed.tradesADay,
      })
    for (const side of ["paper", "real"] as const) {
      const bot = traded[side]
      if (bot !== null && bot.each.trades > 0)
        lines.push({
          key: `${series} ${side}`,
          name: `${nameInSentence(name)} ${LINE_NAMES[side]}`,
          stats: bot.each,
          tradesADay: bot.tradesADay,
        })
    }
  }
  return lines
}

/** Where the average can lie. Two days at least are needed to say that. */
const rangeWords = ({ net, margin, days }: BacktestStats): string =>
  days < 2 || margin >= PRICE_ONE
    ? `${days < 2 ? "One day" : counted(days, "day")} cannot say how far off that is.`
    : `The true average is most likely ${betweenEach(net, margin)}.`

const madeWords = (net: number): string =>
  net < 0
    ? `lost ${eachDollars(-net)} on each contract`
    : `made ${eachDollars(net)} on each contract`

/** With whose prices a backtest ran, for the middle of a sentence. Nothing when its data names no coin. */
const pricesOf = ({
  market,
}: Pick<NonNullable<StrategyRow["backtested"]>, "market">): string =>
  market === null ? "" : ` with the prices of ${nameInSentence(market)}`

/**
 * What the tests of a strategy say, in one sentence about the first coin with a trade.
 * The other coins stand in the table below it.
 */
export function testWords({
  ref,
  coins,
  backtested,
  nightly,
  neverTested,
}: Pick<
  StrategyRow,
  "ref" | "coins" | "backtested" | "nightly" | "neverTested"
>): string {
  const tested = (stats: BacktestStats): string =>
    `${madeWords(stats.net)} after fees, going by ${counted(stats.days, "day")} with a trade. ${rangeWords(stats)}`
  for (const { name, followed } of coins)
    if (hasTrades(followed))
      return `From ${dayOfYear(followed.from)} to ${dayOfYear(followed.through)} its test on ${nameInSentence(name)} ${tested(followed.stats)}`
  const newest = newestTest({ backtested, nightly })
  if (newest?.kind === "nightly" && newest.stats.trades > 0) {
    const { market, stats, ts } = newest
    const on = market === null ? "" : ` on ${nameInSentence(market)}`
    return `The nightly test of ${dayOfYear(ts)}${on} ${tested(stats)}`
  }
  if (newest?.kind === "backtest" && hasTrades(backtested)) {
    const on = `on ${dayOfYear(backtested.ts)}${pricesOf(backtested)}`
    return backtested.count > 1
      ? `The newest of its ${backtested.count.toLocaleString("en-US")} backtests, ${on}, ${tested(backtested.stats)}`
      : `Its backtest ${on} ${tested(backtested.stats)}`
  }
  const since = coins.flatMap(({ followed }) => followed?.from ?? [])
  if (since.length > 0)
    return `No trade in its test since ${dayOfYear(Math.min(...since))}.`
  if (newest !== null)
    return `Its newest ${newest.kind === "nightly" ? "nightly test" : "backtest"} ended without a trade.`
  const problem = nightProblem({ nightly, neverTested })
  if (problem !== null) return `No test. ${problem}`
  return ref.startsWith("version:")
    ? "No test of the last weeks yet. The scheduled jobs work them out, a day at a time."
    : "No saved test yet. Test it on the Backtest page."
}

/** How its runs on the Backtest page came out. */
export function backtestWords(
  backtested: StrategyRow["backtested"]
): string | null {
  if (backtested === null) return null
  const { count, ts, stats } = backtested
  const result =
    stats.trades === 0
      ? "no trades"
      : `${perContract(stats.net)} after fees, ${stats.days < 2 ? "from one day only" : betweenEach(stats.net, stats.margin)}`
  return `${counted(count, "backtest")}, the newest on ${dayOfYear(ts)}${pricesOf(backtested)}: ${result}.`
}

/** What a sum of money became in the newest test, which test that is, and with whose prices. Null when it did not work it out. */
export function moneyWords(
  row: Tests
): { became: string; where: string } | null {
  const test = newestTest(row)
  if (!test?.account) return null
  const { start, end, days } = test.account
  return {
    became: `${became(start, end)} in ${counted(Math.round(days), "day")}`,
    where:
      test.kind === "nightly"
        ? `in the nightly test of ${dayOfYear(test.ts)}${pricesOf(test)}, with the trade size that the Backtest page opens with`
        : `in the newest backtest${pricesOf(test)}, with the trade size picked there`,
  }
}

/** What bots traded on one coin against the test there. */
export const comparisonOf = (
  { backtested, nightly }: Tests,
  coin: OnCoin,
  side: BotSide
): Comparison =>
  compareWithTest(
    coin.traded[side]?.each ?? null,
    testOf(coin, backtested, nightly)?.stats ?? null
  )

const SIDES = ["real", "paper"] as const
const SAYS_MUCH: readonly Comparison["kind"][] = ["behind", "in_line", "ahead"]

/** The trades that the sentence about one coin is about: those with real money, unless only those on paper have something to say. */
export function comparedSide(row: Tests, coin: OnCoin): BotSide {
  const kindOf = (side: BotSide) => comparisonOf(row, coin, side).kind
  return (
    SIDES.find((side) => SAYS_MUCH.includes(kindOf(side))) ??
    SIDES.find((side) => kindOf(side) === "too_few") ??
    SIDES.find((side) => coin.traded[side] !== null) ??
    "paper"
  )
}

/**
 * Whether the bots make what the test says: one sentence for every coin that a bot
 * traded, each against the test on that coin, and one in all while no bot traded.
 * Whether a test is still to come is said by `testWords` above it, and not here.
 */
export function comparisons(
  row: Pick<StrategyRow, "coins" | "backtested" | "nightly">
): string[] {
  const traded = row.coins.filter((coin) =>
    SIDES.some((side) => coin.traded[side] !== null)
  )
  if (traded.length === 0) {
    const hasTest =
      hasTrades(row.backtested) ||
      nightTests(row.nightly).some(({ stats }) => stats.trades > 0) ||
      row.coins.some(({ followed }) => hasTrades(followed))
    return [
      hasTest
        ? "No trade of a bot has a result yet, so there is nothing to compare with the test."
        : "There is no test to hold the bots against.",
    ]
  }
  return traded.map((coin) => {
    const side = comparedSide(row, coin)
    return compareWords(comparisonOf(row, coin, side), side, coin.name)
  })
}

const KIND_OF_TRADE: Record<BotSide, string> = {
  paper: "paper trade",
  real: "real-money trade",
}

/** Whether the bots on one side make what the test says, in one sentence. `coin` is a name of `marketName`. */
export function compareWords(
  comparison: Comparison,
  side: BotSide,
  coin: string
): string {
  const kind = KIND_OF_TRADE[side]
  const on = `on ${nameInSentence(coin)}`
  switch (comparison.kind) {
    case "no_test":
      return `There is no test ${on} to hold the bots against.`
    case "no_trades":
      return `No ${kind} ${on} has a result yet, so there is nothing to compare with the test.`
    case "too_few": {
      const { trades, days } = comparison
      const has = `${counted(trades, "trade")} on ${counted(days, "day")}`
      const needs = `It takes ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days.`
      return comparison.side === "live"
        ? `Too few ${kind}s ${on} to compare with the test: ${has} so far. ${needs}`
        : `The test ${on} is too short to compare with: ${has}. ${needs}`
    }
    case "behind":
    case "ahead":
      return `The ${kind}s ${on} are ${comparison.kind === "behind" ? "behind" : "ahead of"} the test: they make ${gapWords(comparison.difference)}. That is more than chance explains.`
    case "in_line":
      return `The ${kind}s ${on} are in line with the test: they make ${gapWords(comparison.difference)}, which can be chance.`
  }
}

function gapWords(difference: number): string {
  const gap = eachDollars(Math.abs(difference))
  if (!/[1-9]/.test(gap)) return "the same on each contract"
  return `${gap} ${difference < 0 ? "less" : "more"} on each contract`
}

/** The Backtest page with this rule loaded. Null for a rule that the page cannot find by a name. */
export const testAddress = (ref: StrategyRow["ref"]): string | null =>
  /^(?:version|saved):/.test(ref)
    ? `/backtest?rule=${encodeURIComponent(ref)}`
    : null

/**
 * What a test without scores lacks. Scores take days on which the account of the test bet
 * (`MIN_DAYS_TO_DRAW` in `packages/core/src/sim/account.ts`). `stats` count one contract at a
 * time: a strategy can trade on enough days there while its account sees no edge to bet on.
 */
export const lacks = (
  account: RunMoney | null,
  stats: Pick<BacktestStats, "days"> | null = null
): string => {
  if (account === null) return "Not tested yet"
  if (account.kScores !== null) return "Not scored yet"
  if (stats === null) return "Too few days to score"
  return stats.days < MIN_DAYS
    ? `Traded on ${counted(stats.days, "day")}, a score takes ${MIN_DAYS}`
    : `Its test account bet on fewer than ${MIN_DAYS} days`
}

/** Why a nightly test has no scores. */
export function nightLacks(
  line: NightlyLine | null,
  neverTested: StrategyRow["neverTested"] = null
): string {
  if (line === null) return neverTested ?? "No scores yet"
  if ("problem" in line) return line.problem
  return line.account === null
    ? "This data cannot size its bets"
    : lacks(line.account, line.stats)
}

/**
 * What stands in place of the K scores of a test without any.
 *
 * @param account What the test made. Null when there is no test.
 * @param problem Why it cannot be tested, where that is known.
 * @param stats What one contract at a time made in that test, where that is known.
 */
export const unscoredWords = (
  account: RunMoney | null,
  problem: string | null = null,
  stats: Pick<BacktestStats, "days"> | null = null
): string =>
  account === null && problem !== null
    ? `K scores: none. ${problem}`
    : `K scores: ${lacks(account, stats).toLowerCase()}.`

/** The same for a strategy, by its newest test. */
export function noScoresWords(
  row: Tests & Pick<StrategyRow, "neverTested">
): string {
  const test = newestTest(row)
  return unscoredWords(test?.account ?? null, nightProblem(row), test?.stats)
}

/** How many days of prices scores are read from, and which. */
export function scoredFromWords({
  days,
  from,
  through,
}: {
  days: number
  /** The first open and the last close of those days. */
  from: number
  through: number
}): string {
  const day = dayWithin(through - from)
  return `These scores come from ${counted(days, "day")} of prices, ${day(from)} to ${day(through)}.`
}
