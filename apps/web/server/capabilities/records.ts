/** The readers of what is written down: the journal, the lab, the watch, strategies, the bots and the app itself. */
import { cardOf } from "@ktrader/capabilities/approval"
import type { RecentEdge } from "@ktrader/core/strategy/recent"
import { readWatchStanding } from "@ktrader/live/gap-sign-standing"

import {
  readAccounts,
  readActivity,
  readBot,
  readHistory,
} from "../../app/api/bot/service"
import { readAccount } from "../../app/api/settings/service"
import type { BooksReading } from "../../app/bot/api"
import {
  agreementWords,
  amountWords,
  cashWords,
  dayWords,
  KIND_WORDS,
} from "../../app/bot/books-words"
import { readSetupTests } from "../../app/bot/setup-tests"
import type { BotSide } from "../../app/bot/side"
import { commandWords, logWords } from "../../app/bot/words"
import { readJournal } from "../../app/journal/load"
import { readLab } from "../../app/lab/load"
import {
  type StrategyRow,
  type Traded,
  readStrategiesPage,
} from "../../app/strategies/load"
import { ruleOf } from "../../app/strategies/names"
import type { Proposal } from "../../app/strategies/proposals"
import { missingSettings } from "../../lib/setup"

import { readAgent, showAgent } from "../agent/provider"
import { missingForAgent } from "../agent/settings"

import { plainMarkets } from "./bot-sets"
import { type Context, no, type Readers, yes } from "./handler"
import {
  at,
  contractWords,
  inCents,
  inContracts,
  inDollars,
  inPercent,
  plainMoney,
  plainOrder,
  plainOrderStats,
  plainReading,
  plainRule,
  plainRun,
  plainStats,
  plainTrade,
  plainTradeStats,
} from "./plain"
import { readChanges } from "./store"
import { plainSpeed, plainTiming, signalTiming } from "./timings"

/** Lines of the signal log and orders in one answer. The log itself keeps every one. */
const MOST_LINES = 40

const sourcesOf = ({ tools, viewer }: Context) => ({
  sample: null,
  now: tools.now(),
  viewer,
  store: tools.store,
  openDb: tools.openDb,
})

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

const plainBooks = (
  books: Extract<BooksReading, { state: "ready" }>,
  side: BotSide
) => ({
  summary: agreementWords(books.agreement, side) ?? "No day was compared yet.",
  agreesThrough: books.agreement?.through ?? null,
  comparedThrough: books.agreement?.comparedThrough ?? null,
  daysThatDiffer: books.agreement?.except ?? [],
  lastCompared: at(books.days[0]?.comparedTs),
  days: books.days.map((day) => ({ day: day.day, found: dayWords(day) })),
  problem: books.problem,
  cash: books.cash && cashWords(books.cash),
  differences: books.days
    .flatMap(({ day, differences }) =>
      differences.map(({ kind, ticker, orderId, runId, booked, kalshi }) => ({
        day,
        market: ticker,
        order: orderId,
        run: runId ?? null,
        what: KIND_WORDS[kind],
        ktrader: amountWords(kind, booked),
        kalshi: amountWords(kind, kalshi),
      }))
    )
    .slice(0, MOST_LINES),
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

/** What a check answered, whatever its status: one that found a problem is an answer too. */
const found = async (check: () => Promise<Response>): Promise<unknown> => {
  const response = await check()
  return response.json().catch(() => ({ status: response.status }))
}

export const recordReaders: Pick<
  Readers,
  | "journal_read"
  | "lab_read"
  | "watch_read"
  | "strategies_list"
  | "strategy_read"
  | "accounts_read"
  | "bot_status"
  | "bot_history"
  | "bot_activity"
  | "settings_read"
  | "agent_settings_read"
  | "system_health"
  | "kalshi_check"
  | "approvals_list"
> = {
  async journal_read({ show, before, most }, context) {
    const { data, held, problems, older, ts, from } = await readJournal(
      sourcesOf(context),
      { show, before }
    )
    const entries = data?.entries ?? []
    return yes({
      newest: at(ts),
      readFrom: from,
      problems,
      sealedUntil: held && at(held.until),
      score: data?.score ?? null,
      calibration: data?.bins ?? [],
      picks: data?.picks ?? null,
      bySize: data?.tiers ?? [],
      predictions: entries.slice(0, most).map(({ prediction, outcome }) => ({
        ticker: prediction.ticker,
        contract: contractWords(prediction),
        time: at(prediction.ts),
        closes: at(prediction.closeTs),
        kalshiPercent: inPercent(prediction.market),
        blendedPercent: inPercent(prediction.blended),
        call:
          prediction.verdict.kind === "trade"
            ? `buy ${prediction.verdict.side} at ${inCents(prediction.verdict.price)}¢`
            : `wait: ${prediction.verdict.reason}`,
        result: outcome?.result ?? null,
      })),
      notShown: Math.max(0, entries.length - most),
      older,
    })
  },

  async lab_read(_, context) {
    const { scores, weights, held, problems } = await readLab(
      sourcesOf(context)
    )
    return yes({
      scores,
      howFarOurOddsAreTrusted: weights.map(({ series, nights }) => {
        const newest = nights.at(-1)
        return {
          series,
          nights: nights.length,
          newest: newest && { day: at(newest.ts), parts: newest.trust },
        }
      }),
      sealedUntil: held && at(held.until),
      problems,
    })
  },

  watch_read: async ({ days }, { tools }) =>
    yes(await readWatchStanding(tools.store, days)),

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

  async accounts_read(_, { tools }) {
    const answer = await readAccounts(
      await tools.bot("real"),
      await tools.bot("paper")
    )
    if (!answer.ok) return answer
    const { real, paper, signal } = answer.value
    const plain = ({ total, ts, isOld }: typeof real) => ({
      dollars: inDollars(total),
      time: at(ts),
      isOld,
    })
    return yes({
      real: plain(real),
      paper: plain(paper),
      buySignalGoesBy: { bot: signal.side, strategy: signal.name },
    })
  },

  async bot_status({ side, timings }, { tools }) {
    const bot = await tools.bot(side)
    const [answer, setupTests] = await Promise.all([
      readBot(bot),
      readSetupTests(bot),
    ])
    if (!answer.ok) return answer
    const { status } = answer.value
    return yes({
      ...plainReading(answer.value, setupTests),
      ...(timings && {
        timings: {
          speed: status?.speed ? plainSpeed(status.speed) : null,
          decisions: status?.turns?.map(plainTiming) ?? null,
        },
      }),
    })
  },

  async bot_history({ side, run, before, beforeLine, check }, { tools }) {
    const answer = await readHistory(await tools.bot(side), {
      run,
      before,
      beforeLine,
      check,
      most: MOST_LINES,
    })
    if (!answer.ok) return answer
    const {
      now,
      log,
      orders,
      record,
      commands,
      own,
      books,
      check: proof,
    } = answer.value
    return yes({
      time: at(now),
      signalLogCheck: proof,
      orders:
        orders.state === "ready"
          ? {
              run: orders.runId,
              runs: orders.runs.map(plainRun),
              orders: orders.orders.map(plainOrder),
              older: orders.older,
              profitNowDollars: inDollars(orders.equity.at(-1)?.pnl ?? null),
            }
          : { state: orders.state },
      record:
        record?.state === "ready"
          ? {
              mode: record.mode,
              isCut: record.isCut,
              allRuns: {
                trades: plainTradeStats(record.all.trades),
                orders: plainOrderStats(record.all.orders),
                newest: record.all.recent.slice(0, MOST_LINES).map(plainTrade),
              },
              newestRun: record.run && {
                trades: plainTradeStats(record.run.trades),
                orders: plainOrderStats(record.run.orders),
              },
              runs: record.runs.map((one) => ({
                id: one.id,
                started: at(one.startedTs),
                ended: at(one.endedTs),
                stopReason: one.stopReason,
                markets: one.markets,
                ordersSent: one.sent,
                ordersFilled: one.filled,
                contracts: inContracts(one.qty),
                profitDollars: inDollars(one.pnl),
              })),
            }
          : record,
      checkedAgainstKalshi:
        books?.state === "ready" ? plainBooks(books, side) : books,
      signals:
        log.state === "ready"
          ? log.entries.map((entry) => {
              const cost = log.costs.find(({ seq }) => seq === entry.seq)
              return {
                line: entry.seq,
                time: at(entry.line.ts),
                ...logWords(entry, cost),
                ...signalTiming(entry, cost),
              }
            })
          : { state: log.state },
      olderLine: log.state === "ready" ? (log.older ?? null) : null,
      commands:
        commands.state === "ready"
          ? commands.entries.map((entry) => ({
              time: at(entry.ts),
              ...commandWords(entry),
            }))
          : commands,
      pricesYouNoted:
        own?.state === "ready"
          ? own.trades.map(({ ticker, side: contract, price, ts }) => ({
              ticker,
              contract,
              cents: inCents(price),
              time: at(ts),
            }))
          : own,
    })
  },

  async bot_activity({ side, most }, { tools }) {
    const answer = await readActivity(await tools.bot(side))
    if (!answer.ok) return answer
    const { state, lines } = answer.value
    return yes({
      state,
      lines: lines.slice(0, most).map(({ ts, level, ticker, text }) => ({
        time: at(ts),
        level,
        ticker,
        text,
      })),
    })
  },

  async settings_read(_, { viewer, tools }) {
    const answer = await readAccount({ ...tools, viewer })
    if (!answer.ok) return answer
    const { storage, values } = answer.value
    const { bankroll, ...others } = values
    return yes({
      storage,
      saved: {
        ...others,
        ...(typeof bankroll === "number" && {
          bankrollDollars: inDollars(bankroll),
        }),
      },
      note: "A setting that is not listed has its default: a bankroll of $1,000 and standard sizes.",
    })
  },

  async agent_settings_read(_, { viewer, tools }) {
    const { used, providers, claudes, isLive, lacks } = await showAgent({
      ...tools,
      viewer,
    })
    return yes({
      used,
      providers: Object.fromEntries(
        Object.entries(providers).map(([id, { key, ...provider }]) => [
          id,
          { ...provider, key: key.state },
        ])
      ),
      anthropicModels: claudes.map(({ id, name, efforts }) => ({
        id,
        name,
        efforts,
      })),
      modelsAreFrom: isLive ? "Anthropic" : "ktrader's own short list",
      lacks,
    })
  },

  async system_health(_, { viewer, tools }) {
    const { checks, env } = tools
    const [jobs, recorder, agent] = await Promise.all([
      found(checks.jobs),
      found(checks.recorder),
      readAgent({ ...tools, viewer }),
    ])
    return yes({
      jobs,
      recorder,
      agentLacks: [
        ...missingForAgent(env),
        ...(agent.providers[agent.used].key === null
          ? [
              "A key for its model. The owner enters it in the settings, under Agent.",
            ]
          : []),
      ],
      switchedOff: missingSettings(env).map(({ title, variables }) => ({
        title,
        variables,
      })),
    })
  },

  kalshi_check: async (_, { tools }) => yes(await found(tools.checks.kalshi)),

  async approvals_list({ before }, { viewer, tools }) {
    const page = await readChanges(tools.store, viewer, before)
    if (page === null)
      return no(
        404,
        "no_page",
        'There is no such page. Take "older" from the answer before, as it is.'
      )
    const now = tools.now()
    return yes({
      older: page.older,
      approvals: [...page.approvals]
        .reverse()
        .map((one) => cardOf(one, now))
        .map(({ askedTs, ...card }) => ({ ...card, asked: at(askedTs) })),
    })
  },
}
