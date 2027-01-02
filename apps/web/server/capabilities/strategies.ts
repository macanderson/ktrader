/**
 * What an agent reads of the strategies: a list that says which is best for each kind of
 * contract (`strategies_list`), one strategy with every number (`strategy_read`), what
 * each made beside what its test had promised (`strategies_record`), and the code catalog
 * without results, as the Lab shows it (`strategy_catalog`).
 *
 * The list has to stay far below what a model is given of an answer (`forModel`). With every
 * number of every strategy it was several times as long, so a model saw the first few
 * strategies and never what the last days propose.
 */
import type { BacktestStats } from "@ktrader/core"
import type { KScores } from "@ktrader/core/account"
import { isOldBot } from "@ktrader/core/bots/list"
import {
  bodyHash,
  findVersion,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { byRank, type Ranked } from "@ktrader/core/strategy/rank"
import {
  edgeOf,
  type RecentDays,
  type RecentEdge,
} from "@ktrader/core/strategy/recent"
import type { Trend, TrendWeek } from "@ktrader/core/strategy/trend"

import { botIdOf } from "@ktrader/db"
import { upDownOf } from "@ktrader/kalshi/coins"
import { sealedNote } from "@ktrader/live/jobs/seal"

import {
  readStrategiesPage,
  readStrategyResults,
  type StrategyRow,
  type Traded,
} from "../../app/strategies/load"
import { ruleOf } from "../../app/strategies/names"
import type { NoProposal } from "../../app/strategies/no-proposal"
import { botOfProposal, type Proposal } from "../../app/strategies/proposals"
import { type NamedTrack, readTracks } from "../../app/strategies/tracks"
import { nightLacks } from "../../components/strategy-results/words"
import {
  readLabStrategies,
  readLabStrategy,
} from "../../lib/lab/strategies/load"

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

const TREND_WORDS: Record<Trend["kind"], string> = {
  improving: "improving",
  fading: "getting worse",
  steady: "no clear change",
  too_early: "too early to say",
}

/** One strategy on one series. */
interface OnSeries extends Ranked {
  series: string
  row: StrategyRow
  /** What a person calls the contracts: "Ethereum". */
  contracts: string
  scores: KScores | null
  each: BacktestStats | null
  /** Why it has no scores, where it has none. */
  unscored: string
}

const followedOn = (row: StrategyRow, series: string): BacktestStats | null =>
  row.coins.find((one) => one.series === series)?.followed?.stats ?? null

/** What stands for the night's test that is not there: no promise of one that never comes. */
const noNightWords = ({ neverTested }: Pick<StrategyRow, "neverTested">) =>
  neverTested ?? "No night has tested it yet"

function onEverySeries(row: StrategyRow): OnSeries[] {
  const tested = row.nightly.map((night): OnSeries => {
    const { series, market, line } = night
    const made = line && "stats" in line ? line : null
    return {
      ...{ series, row, contracts: market },
      scores: made?.account?.kScores ?? null,
      each: made?.stats ?? followedOn(row, series),
      unscored: line === null ? noNightWords(row) : nightLacks(line),
    }
  })
  const others = row.coins
    .filter(({ series }) => !tested.some((one) => one.series === series))
    .map(({ series, name }) => ({
      ...{ series, row, contracts: name },
      scores: null,
      each: followedOn(row, series),
      unscored: "The night does not test it",
    }))
  return [...tested, ...others]
}

/** Every bot with the strategy, by its id: the two from before the list first, whose next start can differ from their run under way. */
const botsOn = ({ assigned, trading, duty }: StrategyRow) => {
  const others = duty.filter(({ bot }) => !isOldBot(bot))
  const running = others.filter(({ isRunning }) => isRunning)
  return {
    assignedTo: [...new Set([...assigned, ...others.map(({ bot }) => bot)])],
    tradedNowBy: [...new Set([...trading, ...running.map(({ bot }) => bot)])],
  }
}

const isOnDuty = (row: StrategyRow): boolean => {
  const { assignedTo, tradedNowBy } = botsOn(row)
  return assignedTo.length > 0 || tradedNowBy.length > 0
}

function plainOnSeries({ series, row, scores, each, unscored }: OnSeries) {
  const coin = row.coins.find((one) => one.series === series)
  return {
    ref: row.ref,
    ...(scores
      ? { kProfitScore: scores.profit, kSafetyScore: scores.safety }
      : { unscored, oneContract: edgeWords(each) }),
    trend: coin?.followed ? TREND_WORDS[coin.followed.trend.kind] : undefined,
    test: lastDays(coin?.followed?.recent),
    withRealMoney: lastDays(coin?.traded.real?.recent),
    onPaper: lastDays(coin?.traded.paper?.recent),
  }
}

/** What a strategy made, series by series, for a list: `strategy_read` has every number under the same ref. */
export const shortResults = (row: StrategyRow) => ({
  ref: row.ref,
  ...botsOn(row),
  onSeries: onEverySeries(row).map((one) => {
    const { ref: _, ...made } = plainOnSeries(one)
    return { series: one.series, contracts: one.contracts, ...made }
  }),
  backtested: row.backtested && {
    runs: row.backtested.count,
    newest: at(row.backtested.ts),
    dataset: row.backtested.datasetId,
    oneContract: edgeWords(row.backtested.stats),
  },
})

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
      .sort(byRank)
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
  ...botsOn(row),
  stakesNow: row.stakes.length > 0 ? row.stakes : undefined,
})

/** Of the rules that stand under no kind of contract. The owner can save any number of them. */
const MOST_OTHERS = 20

/** The capability and the input that carry out a proposal. Nothing carries it out by itself. */
const callOf = ({ command, ...whose }: Proposal) =>
  command.kind === "assign"
    ? {
        capability: "bot_assign_strategy",
        input: {
          bot: botOfProposal(whose).id,
          strategy: command.strategy,
          onPlan: command.onPlan,
        },
      }
    : {
        capability: "bot_assign_strategies",
        input: {
          bot: botOfProposal(whose).id,
          onPlan: command.onPlan,
          strategies: command.legs.map(({ id, strategy, markets }) => ({
            id,
            strategy,
            markets: plainMarkets(markets),
          })),
        },
      }

/** A proposal of the page, with the call that carries it out. */
const plainProposal = (proposal: Proposal) => ({
  bot: botOfProposal(proposal).id,
  inPlaceOf: proposal.from,
  trade: proposal.to,
  coins: proposal.coins.map(({ name, from: now, to: then }) => ({
    coin: name,
    proposed: lastDays(then),
    onDuty: lastDays(now),
  })),
  toCarryOut: callOf(proposal),
})

/** The words of the page. Without a strategy it is about the whole bot. */
const plainNoProposal = (one: NoProposal) => ({
  bot: botOfProposal(one).id,
  strategy: one.strategy ?? undefined,
  contracts: one.contracts.length > 0 ? one.contracts : undefined,
  reason: one.reason,
  versions: one.versions ?? undefined,
  why: one.words,
})

const HOW_TO_READ =
  'Every kind of contract has its strategies best first, by the K Profit Score of the nightly test. Those without scores follow: first the ones that traded on 20 days or more, by what one contract made (oneContract), then the rest in no order. unscored says why. "1.21 ± 0.95 cents, 140 trades" is what one contract made on average after fees, how far chance can move that average (95 times out of 100), and how many trades it comes from. test is the replay on Kalshi\'s prices, withRealMoney and onPaper are the trades of the bots. trend says whether the last 4 weeks of that test were better than the 8 before. The owner picks strategies alone: say which one is most likely the best only when asked. Under deleted stands what the owner deleted: strategy_restore puts it back. assignedTo says which bot has the strategy, on some kind of contract: bot_status says on which. strategy_read has every number of one strategy.'

/* One strategy */

const plainTraded = ({ each, tradesADay, recent }: Traded) => ({
  tradesADay,
  ...plainStats(each),
  recent: plainRecent(recent),
})

const plainResults = (row: StrategyRow) => ({
  isDeleted: row.isDeleted,
  ...botsOn(row),
  coins: row.coins.map(({ series, name, followed, traded }) => ({
    series,
    coin: name,
    followedOnKalshisPrices: followed && {
      from: at(followed.from),
      through: at(followed.through),
      tradesADay: followed.tradesADay,
      ...plainStats(followed.stats),
      recent: plainRecent(followed.recent),
      trend: plainTrend(followed),
    },
    tradedOnPaper: traded.paper && plainTraded(traded.paper),
    tradedWithRealMoney: traded.real && plainTraded(traded.real),
  })),
  stakesNow: row.stakes,
  nightlyTests: row.nightly.map(({ series, market, line }) => ({
    series,
    coin: market,
    ...(line === null
      ? { none: noNightWords(row) }
      : {
          time: at(line.ts),
          ...("problem" in line
            ? { cannotBeTested: line.problem }
            : {
                tradesADay: line.tradesADay,
                account:
                  line.account &&
                  plainMoney(line.account, upDownOf(series)?.dataset ?? ""),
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
    account:
      row.backtested.account &&
      plainMoney(row.backtested.account, row.backtested.datasetId),
    ...plainStats(row.backtested.stats),
  },
})

const plainRecent = (recent: readonly RecentEdge[]) =>
  recent.map(({ days, stats }) => ({ lastDays: days, ...plainStats(stats) }))

/** `trendOf` in cents, and the weeks that the chart of the page draws. */
const plainTrend = ({
  trend: { kind, recent, before, difference, margin },
  weeks,
}: {
  trend: Trend
  weeks: readonly TrendWeek[]
}) => ({
  result: TREND_WORDS[kind],
  last4WeeksCentsAContract: recent.trades > 0 ? inCents(recent.net) : null,
  the8WeeksBeforeCentsAContract: before.trades > 0 ? inCents(before.net) : null,
  differenceCents: inCents(difference),
  plusOrMinusCents: inCents(margin),
  weeks: weeks
    .filter(({ trades }) => trades > 0)
    .map(({ last, trades, net }) => ({
      ...{ weekTo: last, trades, centsAContract: inCents(net) },
    })),
})

/* What each made beside its test */

const plainTrack = (track: NamedTrack) => ({
  bot: track.bot,
  money: track.side,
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
  "strategies_list" | "strategies_record" | "strategy_read" | "strategy_catalog"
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
      ...sealedNote(),
      proposals: read.proposals.map(plainProposal),
      noProposals: read.noProposals.map(plainNoProposal),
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
      deleted: read.deleted.map(({ ref, name, deletedTs, assigned }) => ({
        ...{ ref, name, deleted: at(deletedTs), assignedTo: assigned },
      })),
      // Nothing tests or trades these, so they have no result to be judged by.
      rulesWithoutResults: others
        .slice(0, MOST_OTHERS)
        .map((row) => ({ ref: row.ref, name: nameOf(row) })),
      moreRulesWithoutResults: Math.max(0, others.length - MOST_OTHERS),
    })
  },

  async strategies_record({ money, of }, { tools }) {
    const named = of === undefined ? null : await tools.listedBot(of)
    if (named?.ok === false) return named
    const { tracks, problem } = await readTracks(
      await tools.bot("paper"),
      named && [botIdOf(named.value.viewer)]
    )
    return yes({
      ...sealedNote(),
      strategies: (tracks ?? [])
        .filter(({ side }) => money === undefined || side === money)
        .map(plainTrack),
      problem,
    })
  },

  async strategy_catalog({ id }, { tools }) {
    const paper = await tools.bot("paper")
    if (id === null) return yes(await readLabStrategies(paper))
    const { found, problems } = await readLabStrategy(id, paper)
    // With a problem nobody knows whether it was deleted: the problem goes with what is known.
    return found === null
      ? no(
          404,
          "no_such_strategy",
          "The catalog has no strategy with this id. Call this without an id to get them all."
        )
      : yes({ found, problems })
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
      ...sealedNote(),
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
