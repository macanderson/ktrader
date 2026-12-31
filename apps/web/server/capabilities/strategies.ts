/**
 * What an agent reads of the strategies: a list that says which is best for each kind of
 * contract (`strategies_list`), one strategy with every number (`strategy_read`), and what
 * each made beside what its test had promised (`strategies_record`).
 *
 * The list has to stay far below what a model is given of an answer (`forModel`). With every
 * number of every strategy it was several times as long, so a model saw the first few
 * strategies and never what the last days propose.
 */
import type { BacktestStats } from "@ktrader/core"
import { byKProfit, type KScores } from "@ktrader/core/account"
import {
  bodyHash,
  findVersion,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { isProven, type Standing } from "@ktrader/core/strategy/proven"
import {
  edgeOf,
  type RecentDays,
  type RecentEdge,
} from "@ktrader/core/strategy/recent"

import {
  readStrategiesPage,
  readStrategyResults,
  type StrategyRow,
  type Traded,
} from "../../app/strategies/load"
import { ruleOf } from "../../app/strategies/names"
import type { Proposal } from "../../app/strategies/proposals"
import { standingWords } from "../../app/strategies/standing-words"
import { type NamedTrack, readTracks } from "../../app/strategies/tracks"

import { plainMarkets } from "./bot-sets"
import { no, type Readers, yes } from "./handler"
import {
  at,
  inCents,
  inDollars,
  plainMoney,
  plainRule,
  plainStats,
} from "./plain"

/* The list */

/** "1.21 ± 0.95 cents, 140 trades": what one contract made on average after fees, and how far chance can move that. */
function edgeWords(stats: BacktestStats | null): string {
  if (!stats?.trades) return "no trades"
  const { net, margin, trades } = stats
  return `${inCents(net).toFixed(2)} ± ${inCents(margin).toFixed(2)} cents, ${trades} trades`
}

/** Undefined, and so left out of the answer, when there was no trade in 90 days. */
function lastDays(recent: readonly RecentEdge[] | undefined) {
  if (!recent?.some(({ stats }) => stats.trades > 0)) return undefined
  const words = (days: RecentDays): string => edgeWords(edgeOf(recent, days))
  return {
    last7Days: words(7),
    last28Days: words(28),
    last90Days: words(90),
  }
}

/** One strategy on one series. */
interface OnSeries {
  series: string
  row: StrategyRow
  /** What a person calls the contracts: "Ethereum". */
  contracts: string
  scores: KScores | null
  /** Why it has no scores, where it has none. */
  unscored: string
  /** Null where the night does not test it. */
  standing: Standing | null
}

function onEverySeries(row: StrategyRow): OnSeries[] {
  const tested = row.nightly.map((night): OnSeries => {
    const { series, market, line, standing } = night
    const account = line && "account" in line ? line.account : null
    return {
      ...{ series, row, contracts: market, standing },
      scores: account?.kScores ?? null,
      unscored:
        line === null
          ? "No night has tested it yet"
          : "problem" in line
            ? line.problem
            : account?.kScores === null
              ? "Too few days to score"
              : "Not scored",
    }
  })
  const others = row.coins
    .filter(({ series }) => !tested.some((one) => one.series === series))
    .map(({ series, name }) => ({
      ...{ series, row, contracts: name, standing: null },
      scores: null,
      unscored: "The night does not test it",
    }))
  return [...tested, ...others]
}

/** Best first, as `byKProfit` says. What has no scores comes last, in the order of the catalog. */
const byScores = (a: OnSeries, b: OnSeries): number =>
  a.scores && b.scores
    ? byKProfit(a.scores, b.scores)
    : Number(!a.scores) - Number(!b.scores)

const isOnDuty = ({ assigned, trading }: StrategyRow): boolean =>
  assigned.length > 0 || trading.length > 0

function plainOnSeries({ series, row, scores, unscored, standing }: OnSeries) {
  const coin = row.coins.find((one) => one.series === series)
  return {
    ref: row.ref,
    ...(scores
      ? { kProfitScore: scores.profit, kSafetyScore: scores.safety }
      : { unscored }),
    passesTheBar: standing !== null && isProven(standing),
    test: lastDays(coin?.followed?.recent),
    withRealMoney: lastDays(coin?.traded.real?.recent),
    onPaper: lastDays(coin?.traded.paper?.recent),
  }
}

const nameOf = ({ ref, name }: StrategyRow): string => {
  const version = findVersion(ref.replace(/^version:/, ""))
  return version ? versionName(version) : (name ?? "A rule without a name")
}

interface Kind {
  series: string
  contracts: string
  best: OnSeries[]
  notShown: number
}

/** Each kind of contract with its `most` best strategies, and with every one that a bot has. */
function kindsWithBest(rows: readonly StrategyRow[], most: number): Kind[] {
  const bySeries = new Map<string, OnSeries[]>()
  for (const one of rows.flatMap(onEverySeries))
    bySeries.set(one.series, [...(bySeries.get(one.series) ?? []), one])
  return [...bySeries].map(([series, all]) => {
    const best = [...all]
      .sort(byScores)
      .filter(({ row }, place) => place < most || isOnDuty(row))
    return {
      series,
      contracts: all[0]?.contracts ?? series,
      best,
      notShown: all.length - best.length,
    }
  })
}

const plainName = (row: StrategyRow) => ({
  ref: row.ref,
  name: nameOf(row),
  note: row.note ?? undefined,
  isOffered: row.isOffered ? undefined : false,
  assignedTo: row.assigned,
  tradedNowBy: row.trading,
  stakesNow: row.stakes.length > 0 ? row.stakes : undefined,
})

/** Of the rules that stand under no kind of contract. The owner can save any number of them. */
const MOST_OTHERS = 20

/** The capability and the input that carry out a proposal. Nothing carries it out by itself. */
const callOf = ({ side, command }: Proposal) =>
  command.kind === "assign"
    ? {
        capability: "bot_assign_strategy",
        input: {
          bot: side,
          strategy: command.strategy,
          onPlan: command.onPlan,
        },
      }
    : {
        capability: "bot_assign_strategies",
        input: {
          bot: side,
          onPlan: command.onPlan,
          strategies: command.legs.map(({ id, strategy, markets }) => ({
            id,
            strategy,
            markets: plainMarkets(markets),
          })),
        },
      }

/** A proposal of the page, with its call where the server takes that from an agent (`notOurBest` in `our-best.ts`). */
const plainProposal = (proposal: Proposal) => ({
  bot: proposal.side,
  inPlaceOf: proposal.from,
  trade: proposal.to,
  coins: proposal.coins.map(({ name, from: now, to: then }) => ({
    coin: name,
    proposed: lastDays(then),
    onDuty: lastDays(now),
  })),
  ...(proposal.side === "paper" || proposal.isOurBest
    ? { toCarryOut: callOf(proposal) }
    : {
        onlyTheOwner:
          "This is not one of our best strategies, so an agent cannot give it to the bot with real money. The owner can, on the Strategies page.",
      }),
})

const HOW_TO_READ =
  'Every kind of contract has its strategies best first, by the K Profit Score of the nightly test. "1.21 ± 0.95 cents, 140 trades" is what one contract made on average after fees, how far chance can move that average (95 times out of 100), and how many trades it comes from. test is the replay on Kalshi\'s prices, withRealMoney and onPaper are the trades of the bots. passesTheBar says that its test there made something and that its K Profit Score is within a tenth of the best, by itself or as a part of one of our setups. A strategy with isOffered false is not offered on the pages any more. assignedTo says which bot has the strategy, on some kind of contract: bot_status says on which. strategy_read has every number of one strategy.'

/* One strategy */

const plainTraded = ({ each, tradesADay, recent }: Traded) => ({
  tradesADay,
  ...plainStats(each),
  recent: plainRecent(recent),
})

const plainResults = (row: StrategyRow) => ({
  isOffered: row.isOffered,
  assignedTo: row.assigned,
  tradedNowBy: row.trading,
  coins: row.coins.map(({ series, name, followed, traded }) => ({
    series,
    coin: name,
    followedOnKalshisPrices: followed && {
      from: at(followed.from),
      through: at(followed.through),
      tradesADay: followed.tradesADay,
      ...plainStats(followed.stats),
      recent: plainRecent(followed.recent),
    },
    tradedOnPaper: traded.paper && plainTraded(traded.paper),
    tradedWithRealMoney: traded.real && plainTraded(traded.real),
  })),
  stakesNow: row.stakes,
  nightlyTests: row.nightly.map(({ series, market, line, standing }) => ({
    series,
    coin: market,
    passesTheBar: isProven(standing),
    why: standingWords(standing),
    ...(line === null
      ? { none: "No night has tested it yet" }
      : {
          time: at(line.ts),
          ...("problem" in line
            ? { cannotBeTested: line.problem }
            : {
                tradesADay: line.tradesADay,
                account: line.account && plainMoney(line.account),
                ...plainStats(line.stats),
              }),
        }),
  })),
  backtested: row.backtested && {
    runs: row.backtested.count,
    newest: at(row.backtested.ts),
    dataset: row.backtested.datasetId,
    coin: row.backtested.market,
    tradesADay: row.backtested.tradesADay,
    account: row.backtested.account && plainMoney(row.backtested.account),
    ...plainStats(row.backtested.stats),
  },
})

const plainRecent = (recent: readonly RecentEdge[]) =>
  recent.map(({ days, stats }) => ({ lastDays: days, ...plainStats(stats) }))

/* What each made beside its test */

const plainTrack = (track: NamedTrack) => ({
  bot: track.side,
  strategy: track.title,
  series: track.series,
  assetClass: track.facts.class.name,
  asset: track.facts.asset.name,
  contracts: track.facts.kind.name,
  firstDay: track.from,
  newestDay: track.through,
  ...plainStats(track.live),
  test: track.test && {
    trades: track.test.trades,
    days: track.test.days,
    centsAContractAfterFees: inCents(track.test.net),
    plusOrMinusCents: inCents(track.test.margin),
  },
  against: {
    result: track.comparison.kind,
    centsAContractMoreThanTheTest:
      "difference" in track.comparison
        ? inCents(track.comparison.difference)
        : null,
    madeDollars: track.against && inDollars(track.against.made),
    promisedDollars: track.against && inDollars(track.against.promised),
  },
})

export const strategyReaders: Pick<
  Readers,
  "strategies_list" | "strategies_record" | "strategy_read"
> = {
  async strategies_list({ series, most }, { tools }) {
    const [paper, real] = await Promise.all([
      tools.bot("paper"),
      tools.bot("real"),
    ])
    const read = await readStrategiesPage({ paper, real })
    const rows = [...read.strategies.flatMap((one) => one.rows), ...read.own]
    const kinds = kindsWithBest(rows, most)
    const asked =
      series === null ? kinds : kinds.filter((one) => one.series === series)
    // With a problem nobody knows what stands on this series: then the problem is the answer.
    if (series !== null && asked.length === 0 && read.problems.length === 0)
      return no(
        404,
        "no_such_series",
        `Nothing tests or trades a strategy on ${series}. ${kinds.length === 0 ? "No kind of contract has one yet." : `These have one: ${kinds.map((one) => one.series).join(", ")}.`}`
      )
    const shown = new Set(
      asked.flatMap(({ best }) => best.map(({ row }) => row))
    )
    const others = read.own.filter((row) => onEverySeries(row).length === 0)
    return yes({
      proposals: read.proposals.map(plainProposal),
      strategiesOfEachBot: read.strategiesOn,
      isPaperRunUnderWay: read.paperRunEnds !== null,
      newestNightlyTest: at(read.testedTs),
      problems: read.problems,
      howToRead: HOW_TO_READ,
      kindsOfContracts: asked.map(({ best, ...kind }) => ({
        ...kind,
        bestFirst: best.map(plainOnSeries),
      })),
      strategies: rows.filter((row) => shown.has(row)).map(plainName),
      // Nothing tests or trades these, so they have no result to be judged by.
      rulesWithoutResults: others
        .slice(0, MOST_OTHERS)
        .map((row) => ({ ref: row.ref, name: nameOf(row) })),
      moreRulesWithoutResults: Math.max(0, others.length - MOST_OTHERS),
    })
  },

  async strategies_record({ money }, { tools }) {
    const { tracks, problem } = await readTracks(await tools.bot("paper"))
    return yes({
      strategies: (tracks ?? [])
        .filter(({ side }) => money === undefined || side === money)
        .map(plainTrack),
      problem,
    })
  },

  async strategy_read({ strategy }, { tools }) {
    const [paper, real] = await Promise.all([
      tools.bot("paper"),
      tools.bot("real"),
    ])
    const rule = await ruleOf(strategy, paper)
    if (rule === null)
      return no(404, "no_such_strategy", "There is no strategy with this name.")
    const [found] = await readStrategyResults(
      { paper, real },
      { hash: bodyHash(rule) }
    )
    return yes({
      ref: strategy,
      name: found?.title ?? null,
      note: found?.row.note ?? null,
      inWords: plainRule(rule),
      rule,
      // Null for a rule that nobody tested, traded or saved.
      results: found ? plainResults(found.row) : null,
      problems: found?.problems ?? [],
    })
  },
}
