/** What an agent reads of the strategies: the list with its results, and one of them. */
import type { RecentEdge } from "@ktrader/core/strategy/recent"

import {
  readStrategiesPage,
  type StrategyRow,
  type Traded,
} from "../../app/strategies/load"
import { ruleOf } from "../../app/strategies/names"
import type { Proposal } from "../../app/strategies/proposals"

import { plainMarkets } from "./bot-sets"
import { no, type Readers, yes } from "./handler"
import { at, plainMoney, plainRule, plainStats } from "./plain"

const plainTraded = ({ each, tradesADay, recent }: Traded) => ({
  tradesADay,
  ...plainStats(each),
  recent: plainRecent(recent),
})

const plainStrategy = (row: StrategyRow) => ({
  ref: row.ref,
  name: row.name,
  note: row.note,
  rule: plainRule(row.rule),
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
  nightlyTests: row.nightly.map(({ series, market, line }) => ({
    series,
    coin: market,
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

/** A proposal of the page, with the capability and the input that carry it out. Nothing carries it out by itself. */
const plainProposal = ({ side, from, to, coins, command }: Proposal) => ({
  bot: side,
  inPlaceOf: from,
  trade: to,
  coins: coins.map(({ name, from: now, to: then }) => ({
    coin: name,
    proposed: plainRecent(then),
    onDuty: plainRecent(now),
  })),
  toCarryOut:
    command.kind === "assign"
      ? {
          capability: "bot_assign_strategy",
          input: { side, strategy: command.strategy, onPlan: command.onPlan },
        }
      : {
          capability: "bot_assign_strategies",
          input: {
            side,
            onPlan: command.onPlan,
            strategies: command.legs.map(({ id, strategy, markets }) => ({
              id,
              strategy,
              markets: plainMarkets(markets),
            })),
          },
        },
})

export const strategyReaders: Pick<
  Readers,
  "strategies_list" | "strategy_read"
> = {
  async strategies_list(_, { tools }) {
    const [paper, real] = await Promise.all([
      tools.bot("paper"),
      tools.bot("real"),
    ])
    const read = await readStrategiesPage({ paper, real })
    return yes({
      strategies: read.strategies.map(({ name, note, rows }) => ({
        name,
        note,
        versions: rows.map(plainStrategy),
      })),
      yourOwn: read.own.map(plainStrategy),
      proposals: read.proposals.map(plainProposal),
      newestNightlyTest: at(read.testedTs),
      strategiesOfEachBot: read.strategiesOn,
      isPaperRunUnderWay: read.paperRunEnds !== null,
      problems: read.problems,
    })
  },

  async strategy_read({ strategy }, { tools }) {
    const rule = await ruleOf(strategy, await tools.bot("paper"))
    return rule === null
      ? no(404, "no_such_strategy", "There is no strategy with this name.")
      : yes({ ref: strategy, inWords: plainRule(rule), rule })
  },
}
