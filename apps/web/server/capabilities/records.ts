/** The readers of what is written down: the journal, the lab, the watch, the bots and the app itself. */
import { cardOf } from "@ktrader/capabilities/approval"
import { choiceWords } from "@ktrader/kalshi/contract-choice"
import { readWatchStanding } from "@ktrader/live/gap-sign-standing"
import { sealedNote } from "@ktrader/live/jobs/seal"

import {
  askedContracts,
  listCommands,
  readAccounts,
  readActivity,
  readBot,
  readHistory,
  readRecord,
} from "../../app/api/bot/service"
import { readCapture } from "../../app/api/bot/capture"
import { readDelays } from "../../app/api/bot/delays"
import { readLook } from "../../app/api/bot/look"
import { askedPeriod, readPeriodReport } from "../../app/api/bot/period"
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
import { logWords } from "../../app/bot/words"
import { readJournal } from "../../app/journal/load"
import { readLab } from "../../app/lab/load"
import {
  ACCOUNT_KEYS,
  DEFAULT_SETTINGS,
  pickSettings,
} from "../../lib/settings/values"
import { readDeletedStrategies } from "../../app/strategies/deleted"
import { missingSettings } from "../../lib/setup"

import { readCredentials } from "../agent/credentials"
import { showAgent } from "../agent/provider"
import { readKalshiKey } from "../kalshi-key"
import { missingForAgent } from "../agent/settings"

import { plainCapture } from "./capture"
import { plainCommands } from "./given-commands"
import { type Context, no, type Readers, yes } from "./handler"
import { readLakeHealth } from "./lake"
import { plainLook } from "./look"
import {
  at,
  contractWords,
  inCents,
  inContracts,
  inDollars,
  inPercent,
  plainChoice,
  plainOrder,
  plainReading,
  plainReport,
  plainRun,
  plainSums,
  plainTrade,
  stopWord,
} from "./plain"
import { changesForAgent } from "./sealed-changes"
import { readChanges } from "./store"
import {
  plainDelayDay,
  plainEngine,
  plainReaction,
  plainSpeed,
  plainTiming,
  signalTiming,
} from "./timings"
import { readOverview } from "./trading"

/** Lines of the signal log and orders in one answer. The log itself keeps every one. */
const MOST_LINES = 40
/** Enough in `bot_status` to see who started, stopped or changed a bot last. `bot_history` has the others. */
const NEWEST_COMMANDS = 5

const sourcesOf = async ({ tools, viewer }: Context) => {
  const { store, openDb } = (await tools.signals()) ?? tools
  const caller = "agent" as const
  return { sample: null, now: tools.now(), viewer, caller, store, openDb }
}

const DEFAULTS_NOTE = `A setting that is not listed has its default: the watch aims at one false alarm a year, and sends no mail when a sign is only in doubt.`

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
  | "trading_overview"
  | "accounts_read"
  | "bot_status"
  | "bot_history"
  | "bot_report"
  | "bot_delays"
  | "bot_capture"
  | "bot_review"
  | "bot_activity"
  | "settings_read"
  | "agent_settings_read"
  | "kalshi_key_read"
  | "system_health"
  | "kalshi_check"
  | "approvals_list"
> = {
  async journal_read({ show, before, most, ...asked }, context) {
    const choice = askedContracts(asked)
    if (!choice.ok) return choice
    const { data, held, problems, older, ts, from } = await readJournal(
      await sourcesOf(context),
      { show, before, most, choice: choice.value }
    )
    const entries = data?.entries ?? []
    // Every row of the journal is shown, because `older` goes on after its last one.
    const shown = from === "database" ? entries : entries.slice(0, most)
    return yes({
      newest: at(ts),
      readFrom: from,
      problems,
      sealedUntil: held && at(held.until),
      ...sealedNote(),
      score: data?.score ?? null,
      calibration: data?.bins ?? [],
      picks: data?.picks ?? null,
      bySize: data?.tiers ?? [],
      predictions: shown.map(({ prediction, outcome }) => ({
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
      notShown: entries.length - shown.length,
      older,
    })
  },

  async lab_read(_, context) {
    const { scores, weights, skill, held, problems } = await readLab(
      await sourcesOf(context)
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
      whereOurOddsAreBetter: skill && {
        ...skill,
        sealedAfter: skill.sealedAfter && at(skill.sealedAfter),
      },
      sealedUntil: held && at(held.until),
      ...sealedNote(),
      problems,
    })
  },

  watch_read: async ({ days }, { tools }) =>
    yes(await readWatchStanding(tools.store, days, tools.now())),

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
    const plain = ({ total, elsewhere, ts, isOld }: typeof real) => ({
      dollars: inDollars(total),
      cashElsewhereDollars: inDollars(elsewhere ?? 0),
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
    const [answer, setupTests, deleted, record, commands] = await Promise.all([
      readBot(bot),
      readSetupTests(bot),
      // The setups are the least of this answer: it does not fail for them.
      readDeletedStrategies(bot.store, bot.viewer).catch(() => []),
      readRecord(bot, choice.value),
      listCommands(bot),
    ])
    if (!answer.ok) return answer
    const { status } = answer.value
    return yes({
      ...plainReading(
        answer.value,
        setupTests,
        deleted.map(({ hash }) => hash),
        record,
        choice.value
      ),
      newestCommands: plainCommands(commands, NEWEST_COMMANDS),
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
    const read = answer.value.orders
    // The page shows the newest run in place of one that it does not list. A program would take that for its answer.
    if (run !== null && read.state === "ready" && read.runId !== run)
      return no(
        404,
        "no_such_run",
        "This run is not among the newest runs of this bot. bot_ledger reads any run of a bot."
      )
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
                stopReason: stopWord(one.stopReason),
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
      commands: plainCommands(commands),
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

  async bot_report({ bot, from = null, to = null, ...asked }, { tools }) {
    const period = askedPeriod(from, to)
    if (!period.ok) return period
    const choice = askedContracts(asked)
    if (!choice.ok) return choice
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const answer = await readPeriodReport(
      listed.value,
      period.value,
      choice.value
    )
    if (!answer.ok) return answer
    return yes({
      time: at(tools.now()),
      from,
      to,
      contracts: choiceWords(choice.value) ?? "All contracts",
      ...plainReport(answer.value),
    })
  },

  async bot_delays({ bot, days }, { tools }) {
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const now = tools.now()
    const answer = await readDelays(listed.value, days, now)
    if (!answer.ok) return answer
    return yes({
      time: at(now),
      engine: plainEngine(answer.value.engine),
      reaction: plainReaction(answer.value.reaction),
      days: answer.value.days.map(plainDelayDay),
      readToTheFirstDay: answer.value.isWhole,
    })
  },

  async bot_capture({ bot, day, cause, most }, { tools }) {
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const answer = await readCapture(listed.value, day ?? null)
    if (!answer.ok) return answer
    return yes({
      time: at(tools.now()),
      ...plainCapture(answer.value, { cause, most }),
    })
  },

  async bot_review({ bot, from = null, to = null, against }, { tools }) {
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const other = against === undefined ? null : await tools.listedBot(against)
    if (other && !other.ok) return other
    const answer = await readLook(listed.value, {
      ...{ from, to, against: other && other.value },
    })
    if (!answer.ok) return answer
    return yes({ time: at(tools.now()), ...plainLook(answer.value) })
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
    return yes({
      storage,
      saved: values,
      defaults: pickSettings(DEFAULT_SETTINGS, ACCOUNT_KEYS),
      note: DEFAULTS_NOTE,
    })
  },

  async kalshi_key_read(_, { viewer, tools }) {
    const { key, lacks, usesServerKey } = await readKalshiKey({
      ...tools,
      viewer,
    })
    return yes({
      saved: key && {
        type: key.type,
        keyId: key.hint,
        canTrade: key.trades,
        subaccount: key.subaccount,
        added: key.addedTs === null ? null : at(key.addedTs),
        lastWorked: key.workedTs === null ? null : at(key.workedTs),
        refusedSince: key.isRefused,
      },
      usedFor: "Nothing yet. It is checked and kept.",
      usesServerKey,
      canBeSaved: lacks === null,
    })
  },

  async agent_settings_read(_, { viewer, tools }) {
    const { credentials, claudes, isLive, lacks } = await showAgent({
      ...tools,
      viewer,
    })
    return yes({
      keys: credentials.map(({ key, refused, ...rest }) => ({
        ...rest,
        state: key.state,
        lastRefused: refused && { time: at(refused.ts), why: refused.text },
      })),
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
    const [jobs, recorder, lake, agent] = await Promise.all([
      found(checks.jobs),
      found(checks.recorder),
      readLakeHealth(tools.store, tools.now()),
      readCredentials({ ...tools, viewer }),
    ])
    return yes({
      jobs,
      recorder,
      lake,
      agentLacks: [
        ...missingForAgent(env),
        ...(agent.every(({ key }) => key === null)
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
    const shown = await changesForAgent(page.approvals, { viewer, tools })
    return yes({
      older: page.older,
      approvals: shown
        .reverse()
        .map((one) => cardOf(one, now))
        .map(({ askedTs, ...card }) => ({ ...card, asked: at(askedTs) })),
    })
  },
}
