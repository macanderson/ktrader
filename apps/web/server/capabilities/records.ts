/** The readers of what is written down: the journal, the lab, the watch, strategies, the bots and the app itself. */
import { cardOf } from "@ktrader/capabilities/approval"
import { isProven } from "@ktrader/core/strategy/proven"
import type { RecentEdge } from "@ktrader/core/strategy/recent"
import { readWatchStanding } from "@ktrader/live/gap-sign-standing"

import {
  askedContracts,
  readAccounts,
  readActivity,
  readBot,
  readHistory,
  readRecord,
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
import { type BotSide, sideOf } from "../../app/bot/side"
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
import { standingWords } from "../../app/strategies/standing-words"
import { type NamedTrack, readTracks } from "../../app/strategies/tracks"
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
  plainChoice,
  plainOrder,
  plainReading,
  plainRule,
  plainRun,
  plainSums,
  plainStats,
  plainTrade,
} from "./plain"
import { readChanges } from "./store"
import { plainSpeed, plainTiming, signalTiming } from "./timings"
import { readOverview } from "./trading"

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

const plainStrategy = (row: StrategyRow) => ({
  ref: row.ref,
  name: row.name,
  note: row.note,
  rule: plainRule(row.rule),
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
  | "strategies_record"
  | "strategy_read"
  | "trading_overview"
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
    const rule = await ruleOf(strategy, await tools.bot("paper"))
    return rule === null
      ? no(404, "no_such_strategy", "There is no strategy with this name.")
      : yes({ ref: strategy, inWords: plainRule(rule), rule })
  },

  trading_overview: async ({ contract }, { tools }) =>
    readOverview(
      { paper: await tools.bot("paper"), real: await tools.bot("real") },
      contract
    ),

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

  async bot_status({ bot: id, timings, ...asked }, { tools }) {
    const choice = askedContracts(asked)
    if (!choice.ok) return choice
    const listed = await tools.listedBot(id)
    if (!listed.ok) return listed
    const bot = listed.value
    const [answer, setupTests, record] = await Promise.all([
      readBot(bot),
      readSetupTests(bot),
      readRecord(bot, choice.value),
    ])
    if (!answer.ok) return answer
    const { status } = answer.value
    return yes({
      ...plainReading(answer.value, setupTests, record, choice.value),
      ...(timings && {
        timings: {
          speed: status?.speed ? plainSpeed(status.speed) : null,
          decisions: status?.turns?.map(plainTiming) ?? null,
        },
      }),
    })
  },

  async bot_history(
    { bot, run, before, beforeLine, check, ...asked },
    { tools }
  ) {
    const choice = askedContracts(asked)
    if (!choice.ok) return choice
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const answer = await readHistory(listed.value, {
      run,
      before,
      beforeLine,
      check,
      most: MOST_LINES,
      choice: choice.value,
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
              ...plainChoice(choice.value, record),
              allRuns: {
                ...plainSums(record.all),
                newest: record.all.recent.slice(0, MOST_LINES).map(plainTrade),
              },
              newestRun: record.run && plainSums(record.run),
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
        books?.state === "ready"
          ? plainBooks(books, sideOf(listed.value.viewer))
          : books,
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

  async bot_activity({ bot, most }, { tools }) {
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const answer = await readActivity(listed.value)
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
