/**
 * What the results of a strategy say, in plain words and in dollars. The numbers come
 * from `@ktrader/core`: this only picks which ones to show and says them. A strategy is
 * tested and traded on the contracts of more than one coin, so every number names its coin.
 */
import type { BacktestStats } from "@ktrader/core"
import { byKProfit, type KScores, type RunMoney } from "@ktrader/core/account"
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
  NightlyTest,
  OnCoin,
  StrategiesRead,
  StrategyRow,
} from "@/app/strategies/load"
import { nameInSentence } from "@/app/strategies/markets"

import { endsWords } from "./projection-words"

export const BOT_NAMES: Record<BotSide, string> = {
  paper: "paper bot",
  real: "real-money bot",
}

const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

export const K_PROFIT = "K Profit Score"
export const K_SAFETY = "K Safety Score"

/** What the two scores of a test are read from, in one line each. */
export function kScoreWords({
  paths,
  days,
  start,
  middle,
  profitable,
  dead,
  fall,
}: KScores): { profit: string; safety: string; warning: string | null } {
  const of100 = (share: number): number => Math.round(share * 100)
  return {
    profit: `In the middle of ${paths.toLocaleString("en-US")} replays, ${became(start, middle)} in ${counted(days, "day")}.`,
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
  /** "Bitcoin test", "Ethereum paper bot": every line says whose contracts it is about. */
  name: string
  stats: BacktestStats
  tradesADay: number | null
}

const LINE_NAMES: Record<BotSide, string> = {
  paper: "paper bot",
  real: "real money",
}

/**
 * The lines of the table, coin by coin: the test on a coin, then each bot that traded
 * there. A strategy that nobody followed begins with its newest backtest and its nightly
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
    ? "One day cannot say how far off that is."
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
}: Pick<StrategyRow, "ref" | "coins" | "backtested" | "nightly">): string {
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

/**
 * What a sum of money became in the newest test itself, which test that is, and with whose
 * prices. Null when it did not work it out. It is one order of days, so the range of
 * `projectionWords` stands before it, and where there is none this says so.
 */
export function moneyWords(
  row: Tests
): { became: string; where: string } | null {
  const test = newestTest(row)
  if (!test?.account) return null
  const { start, end, days, kScores } = test.account
  const where =
    test.kind === "nightly"
      ? `in the nightly test of ${dayOfYear(test.ts)}${pricesOf(test)}, with the trade size that the Backtest page opens with`
      : `in the newest backtest${pricesOf(test)}, with the trade size picked there`
  return {
    became: `${became(start, end)} in ${counted(Math.round(days), "day")}`,
    where: kScores
      ? where
      : `${where}. ${kScores === null ? "These are too few days for a range." : "It has no range yet."}`,
  }
}

/** One bot against the test on one coin. */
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

/** The bot that the sentence about one coin is about: real money first, unless only the paper bot has something to say. */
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
 * `side` is the bot of the page, where the page is about one.
 */
export function comparisons(
  row: Pick<StrategyRow, "coins" | "backtested" | "nightly">,
  side?: BotSide
): string[] {
  const sides = side === undefined ? SIDES : [side]
  const traded = row.coins.filter((coin) =>
    sides.some((one) => coin.traded[one] !== null)
  )
  if (traded.length === 0) {
    const hasTest =
      hasTrades(row.backtested) ||
      nightTests(row.nightly).some(({ stats }) => stats.trades > 0) ||
      row.coins.some(({ followed }) => hasTrades(followed))
    return [
      compareWords(
        { kind: hasTest ? "no_trades" : "no_test" },
        side ?? "paper"
      ),
    ]
  }
  return traded.map((coin) => {
    const about = side ?? comparedSide(row, coin)
    return compareWords(comparisonOf(row, coin, about), about, coin.name)
  })
}

/** Whether a bot makes what the test says, in one sentence. With `coin`, a name of `marketName`, it is about those contracts. */
export function compareWords(
  comparison: Comparison,
  side: BotSide,
  coin: string | null = null
): string {
  const name = BOT_NAMES[side]
  const on = coin === null ? "" : ` on ${nameInSentence(coin)}`
  const bot =
    coin === null ? `The ${name}` : `On ${nameInSentence(coin)} the ${name}`
  switch (comparison.kind) {
    case "no_test":
      return `There is no test${on} to hold the bots against yet.`
    case "no_trades":
      return coin === null
        ? "No trade of a bot has a result yet, so there is nothing to compare with the test."
        : `No trade of the ${name}${on} has a result yet, so there is nothing to compare with the test.`
    case "too_few": {
      const { trades, days } = comparison
      const has = `${counted(trades, "trade")} on ${counted(days, "day")}`
      const needs = `It takes ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days.`
      return comparison.side === "live"
        ? `Too few trades${on} to compare the ${name} with the test: ${has} so far. ${needs}`
        : `The test${on} is too short to compare with: ${has}. ${needs}`
    }
    case "behind":
    case "ahead":
      return `${bot} is ${comparison.kind === "behind" ? "behind" : "ahead of"} its test: it makes ${gapWords(comparison.difference)}. That is more than chance explains.`
    case "in_line":
      return `${bot} is in line with its test: it makes ${gapWords(comparison.difference)}, which can be chance.`
  }
}

function gapWords(difference: number): string {
  const gap = eachDollars(Math.abs(difference))
  if (!/[1-9]/.test(gap)) return "the same on each contract"
  return `${gap} ${difference < 0 ? "less" : "more"} on each contract`
}

/** Which bot trades it, and which one is told to but does not trade now. */
export function tradingWords({
  trading,
  assigned,
}: Pick<StrategyRow, "trading" | "assigned">): string {
  const names = (sides: readonly BotSide[]): string =>
    sides.map((side) => `the ${BOT_NAMES[side]}`).join(" and ")
  const waiting = assigned.filter((side) => !trading.includes(side))
  const told = `is assigned to ${names(waiting)}, which ${waiting.length > 1 ? "trade" : "trades"} it from the next start on.`
  if (trading.length === 0)
    return waiting.length === 0
      ? "No bot trades it now."
      : `No bot trades it now. It ${told}`
  const now = names(trading)
  return `${now.charAt(0).toUpperCase()}${now.slice(1)} ${trading.length > 1 ? "trade" : "trades"} it now.${waiting.length > 0 ? ` It ${told}` : ""}`
}

/** The Backtest page with this rule loaded. Null for a rule that the page cannot find by a name. */
export const testAddress = (ref: StrategyRow["ref"]): string | null =>
  /^(?:version|saved):/.test(ref)
    ? `/backtest?rule=${encodeURIComponent(ref)}`
    : null

/** One strategy on one coin in the table "Every strategy, best first". */
export interface RankedLine {
  /** Tells the line from all the others. */
  key: string
  /** Lines of one strategy share it, and stand together. */
  ref: StrategyRow["ref"]
  name: string
  /** The coin of the test. Null when nothing tested it, or its data names none. */
  coin: string | null
  /** Null when nothing scored it. `ends`: the range of its projection, as `endsWords` says it. */
  scored: { scores: KScores; ends: string } | null
  /** How many days the test had. Null when nothing tested it. */
  days: number | null
  /** Why it has no scores, where it has none. */
  unscored: string
  /** Whether no nightly test stands behind the line, so your newest backtest does. */
  isBacktest: boolean
}

/** What a test without scores lacks. */
const lacks = (account: RunMoney | null): string => {
  if (account === null) return "Not tested yet"
  return account.kScores === null ? "Too few days to score" : "Not scored yet"
}

/**
 * What stands in place of the K scores of a test without any.
 *
 * @param account What the test made. Null when there is no test.
 * @param problem Why it cannot be tested, where that is known.
 */
export const unscoredWords = (
  account: RunMoney | null,
  problem: string | null = null
): string =>
  account === null && problem !== null
    ? `K scores: none. ${problem}`
    : `K scores: ${lacks(account).toLowerCase()}.`

/** The same for a strategy, by its newest test. */
export function noScoresWords(row: Tests): string {
  const [problem] = row.nightly.flatMap(({ line }) =>
    line !== null && "problem" in line ? [line.problem] : []
  )
  return unscoredWords(newestTest(row)?.account ?? null, problem)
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

function lineOf(
  { ref }: StrategyRow,
  name: string,
  coin: string | null,
  test: DatedTest | null,
  problem: string | null = null
): RankedLine {
  const account = test?.account ?? null
  const scores = account?.kScores ?? null
  return {
    key: `${ref} ${coin ?? ""}`,
    ref,
    name,
    coin,
    scored: scores && { scores, ends: endsWords(scores) },
    days: account && Math.round(account.days),
    unscored: account === null && problem !== null ? problem : lacks(account),
    isBacktest: test?.kind === "backtest",
  }
}

/**
 * A line for every series with saved days that the strategy trades. The night's test
 * stands there, so that every line goes by the same money. A line without one falls
 * back to your newest backtest of that coin.
 */
function linesOfRow(row: StrategyRow, name: string): RankedLine[] {
  const own = mine(row.backtested)
  if (row.nightly.length === 0)
    return [lineOf(row, name, own?.market ?? null, own)]
  return row.nightly.map(({ series, market, line }) => {
    const [night] = nightTests([{ series, market, line }])
    return lineOf(
      row,
      name,
      market,
      night ?? (own?.series === series ? own : null),
      line !== null && "problem" in line ? line.problem : null
    )
  })
}

/** Every strategy of the page, whatever its tests say, in the order of the page. */
export const rankedLines = ({
  strategies,
  own,
}: Pick<StrategiesRead, "strategies" | "own">): RankedLine[] => [
  ...strategies.flatMap(({ name, rows }) =>
    rows.flatMap((row, at) =>
      linesOfRow(row, `${name} ${at + 1}: ${row.name ?? ""}`)
    )
  ),
  ...own.flatMap((row) =>
    linesOfRow(row, row.name ?? "A rule that a bot traded")
  ),
]

export type ScoreName = "profit" | "safety"

/**
 * The lines of one strategy stand together, its best coin first. The strategies
 * stand by their best coin: the higher score first, and among equals the order of
 * `byKProfit`. What has no scores stands at the end, in the order of the page.
 */
export function bestFirst(
  lines: readonly RankedLine[],
  by: ScoreName
): RankedLine[] {
  const compare = (a?: RankedLine, b?: RankedLine): number => {
    const [one, two] = [a?.scored?.scores, b?.scored?.scores]
    if (!one || !two) return Number(!one) - Number(!two)
    return two[by] - one[by] || byKProfit(one, two)
  }
  const groups = new Map<string, RankedLine[]>()
  for (const line of lines)
    groups.set(line.ref, [...(groups.get(line.ref) ?? []), line])
  return Array.from(groups.values(), (group) => group.sort(compare))
    .sort((a, b) => compare(a[0], b[0]))
    .flat()
}
