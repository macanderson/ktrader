/**
 * Backtests on the server. The Backtest page replays a rule in the browser, and the agent,
 * MCP and the CLI have no browser, so the same code runs here on the same days and with the
 * same inputs. `backtests-worker.test.ts` holds the two results together. The service counts
 * every run and keeps the locked days shut, whoever asks.
 *
 * In this order: what a request means (the rule, the days, the money), a result in plain
 * words (`plainResult`), a run from its start to its answer (`runHere`), the readers.
 */
import { DAYS_OF_A_BACKTEST } from "@ktrader/capabilities/backtest-days"
import { type InputOf } from "@ktrader/capabilities/registry"
import type {
  AccountResult,
  AccountSettings,
  Reaction,
  Rule,
} from "@ktrader/core"
import { DEFAULT_ACCOUNT, runMoneyOf } from "@ktrader/core/account"
import { edgeFollowing } from "@ktrader/core/money"
import type { MoneySizing } from "@ktrader/core/money"
import type { Checks } from "@ktrader/core/sim/robust"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"
import {
  DOLLAR,
  type Micros,
  qtyFromContracts,
  qtyToContracts,
} from "@ktrader/core/units"
import { isLocked } from "@ktrader/db"
import {
  sealedAfterIn,
  usedSealedBooks,
} from "@ktrader/live/jobs/backtest-history"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"

import {
  boundsSentence,
  followsSentence,
  sizingSentence,
} from "../../app/bot/money"
import { ruleOf } from "../../app/strategies/names"
import type {
  DatasetView,
  EndReport,
  PageResult,
  RunTicket,
  SavedRuleView,
} from "../../lib/backtest/api"
import { checkLines, checksSummary } from "../../lib/backtest/checks"
import { dayOf, dayStart, openDays, periodOf } from "../../lib/backtest/draft"
import type { FromWorker } from "../../lib/backtest/messages"
import { reportOf } from "../../lib/backtest/report"
import { runTicket } from "../../lib/backtest/run"
import {
  finishRun,
  readDay,
  readSetup,
  startRun,
} from "../../lib/backtest/server/service"
import { REACTIONS } from "../../lib/backtest/settings"
import type { Answer } from "../http"
import { logError } from "../log"

import {
  atWork,
  plainTries,
  readAnswer,
  type RunAnswer,
  saveAnswer,
} from "./backtest-answers"
import { type Context, no, type Readers, yes } from "./handler"
import {
  at,
  inDollars,
  inPercent,
  plainMoney,
  plainRule,
  plainStats,
} from "./plain"

const NEWEST_RUNS = 20

/** The days of this data up to `last` that are kept from agents. Null when there are none. */
function sealedDaysOf({ sealedDays = [] }: DatasetView, last?: string) {
  const days = sealedDays.filter((day) => last === undefined || day <= last)
  const [first] = days
  return first === undefined
    ? null
    : { first, last: days.at(-1), days: days.length, why: SEALED_WORDS }
}

const plainDataset = (one: DatasetView) => ({
  id: one.info.id,
  title: one.info.title,
  contracts: one.info.kind,
  markets: one.info.markets,
  openDays: one.days.filter(({ locked }) => !locked).length,
  firstOpenDay: one.days.find(({ locked }) => !locked)?.day ?? null,
  lastOpenDay: one.days.filter(({ locked }) => !locked).at(-1)?.day ?? null,
  /** False while the jobs still add older days. */
  beginsWithTheSeries: one.isComplete ?? false,
  lockedDays: one.days.filter(({ locked }) => locked).length,
  lockedWeeksOpen: at(one.opensTs),
  sealedDays: sealedDaysOf(one),
  runsThatCount: one.tries,
  isRecordDamaged: one.damaged,
  newestRuns: one.runs.slice(0, NEWEST_RUNS).map((run) => ({
    run: run.id,
    time: at(run.ts),
    rule: plainRule(run.rule),
    isLockedLook: run.locked,
    end:
      run.to > sealedAfterIn(one.info.id, "agent")
        ? SEALED_WORDS
        : run.end?.kind === "result"
          ? {
              verdict: run.end.verdict,
              ...plainStats(run.end.stats),
              account: usedSealedBooks(
                one.info.id,
                run.end.account?.kScores?.basis?.looks,
                "agent"
              )
                ? SEALED_WORDS
                : run.end.account
                  ? plainMoney(run.end.account, one.info.id)
                  : null,
            }
          : (run.end?.problem ??
            "It has not reported back. backtest_result says whether it is still at work, when it runs on the server."),
  })),
})

const plainSaved = (one: SavedRuleView) => ({
  id: one.id,
  ref: `saved:${one.id}`,
  name: one.name,
  rule: plainRule(one.rule),
  committed: at(one.committedTs),
})

/** The rule that a request means: a new one, or one with a name. */
export async function ruleMeant(
  { strategy, rule }: { strategy?: string; rule?: Rule },
  { tools }: Context
): Promise<Answer<{ rule: Rule; name: string }>> {
  if ((strategy === undefined) === (rule === undefined))
    return no(400, "bad_request", "Give either strategy or rule, not both.")
  if (rule !== undefined) return yes({ rule, name: "A new rule" })
  const ref = strategy ?? ""
  const found = await ruleOf(ref, await tools.bot("paper"))
  if (found === null)
    return no(404, "no_such_strategy", "There is no strategy with this name.")
  const version = findVersion(ref.replace(/^version:/, ""))
  return yes({
    rule: found,
    name: version ? versionName(version) : "A rule of your own",
  })
}

/** Without a time of its own, an order takes as long as on the Backtest page. */
export const reactionOf = ({
  by,
  reactionSeconds,
}: Pick<InputOf<"backtest_run">, "by" | "reactionSeconds">): Reaction =>
  reactionSeconds === undefined
    ? REACTIONS[by]
    : { kind: by, delayMs: Math.round(reactionSeconds * 1_000) }

/**
 * The days that a request means, as the page asks for them. A locked day is refused here,
 * before the run counts, and not left out without a word. What keeps it shut is the service.
 *
 * The sealed days of an agent are cut off the end instead, and the answer names them
 * (`sealedDaysOf`): they are in none of its data. A request for nothing else is refused.
 */
export function periodAsked(
  {
    firstDay,
    lastDay,
    lastDays,
  }: Pick<InputOf<"backtest_run">, "firstDay" | "lastDay" | "lastDays">,
  dataset: DatasetView
): Answer<{ from: number; to: number }> {
  if (firstDay !== undefined && lastDays !== undefined)
    return no(400, "bad_days", "Give either firstDay or lastDays, not both.")
  for (const day of [firstDay, lastDay])
    if (day !== undefined && dayStart(day) === null)
      return no(400, "bad_days", `There is no day ${day}.`)
  const open = openDays(dataset)
  const [oldest, newest] = [open[0]?.day, open.at(-1)?.day]
  if (oldest === undefined || newest === undefined)
    return no(409, "no_days", "This data has no open days yet.")
  // A first day alone that lies after the open ones is asked for itself, so that it hears why it is shut.
  const last =
    lastDay ?? (firstDay !== undefined && firstDay > newest ? firstDay : newest)
  const first =
    firstDay ??
    open
      .filter(({ day }) => day <= last)
      .slice(-(lastDays ?? DAYS_OF_A_BACKTEST))[0]?.day ??
    last
  const period = periodOf(dataset, first, last)
  if (!period) return no(400, "bad_days", "The last day is before the first.")
  const { from } = period
  const to = Math.min(
    period.to,
    dataset.sealedDays ? sealedAfterIn(dataset.info.id, "agent") : Infinity
  )
  if (from >= to) return no(403, "sealed", SEALED_WORDS)
  // By the lock itself, so a day that has no data yet is refused like the days beside it.
  if (last > newest && isLocked(dataset.info, { to }))
    return no(
      403,
      "locked",
      `${dayOf(Math.max(from, dataset.info.lockedFrom))} is locked. The open days are ${oldest} to ${newest}. A rule reads the locked weeks once, with backtest_look.`
    )
  return yes({ from, to })
}

const CENT_OF_MONEY = DOLLAR / 100
/** Dollars as whole cents of an account, as the page reads them. */
const inWholeCents = (dollars: number): Micros =>
  Math.round(dollars * 100) * CENT_OF_MONEY

/** A way to size trades as the contract says it, in the units of the engine. */
export const sizingOf = (sizing: MoneySizing): MoneySizing =>
  sizing.kind === "dollars"
    ? {
        kind: "dollars",
        dollars: inWholeCents(sizing.dollars),
      }
    : sizing

/** What was asked as the engine reads it. */
export const accountOf = ({
  startDollars,
  sizing,
  minTradeDollars,
  maxTradeDollars,
  mostContracts,
  followsEdge,
}: InputOf<"backtest_run">["account"]): AccountSettings => ({
  start: inWholeCents(startDollars),
  money: {
    sizing: sizingOf(sizing),
    minTrade: inWholeCents(minTradeDollars),
    maxTrade: maxTradeDollars === null ? null : inWholeCents(maxTradeDollars),
    edge: { ...edgeFollowing(DEFAULT_ACCOUNT.money), ...followsEdge },
  },
  mostContracts:
    mostContracts === null
      ? null
      : qtyToContracts(qtyFromContracts(mostContracts)),
})

const plainAccount = (made: AccountResult, datasetId: string) => ({
  ...plainMoney(runMoneyOf(made), datasetId),
  size: sizingSentence(made.settings.money.sizing),
  bounds: boundsSentence(made.settings.money),
  followsItsEdge: followsSentence(made.settings.money) || null,
  smallestShareOfAStakePercent: inPercent(made.edge?.lowest ?? null),
  tradingDays: made.tradingDays,
  trades: made.trades,
  lowestDollars: inDollars(made.lowest),
  highestDollars: inDollars(made.highest),
  largestFallDollars: inDollars(made.worstFall),
  largestFallPercent: inPercent(made.worstFallShare),
  growthAMonthPercent: inPercent(made.monthlyGrowth),
  feesDollars: inDollars(made.fees),
  leftOutForLackOfCash: made.skipped,
  cutToWhatTheOrderBookOffered: made.cutToBook ?? null,
  largerThanTheUsualOffer: made.beyondOffer ?? null,
  byMonth: made.byMonth.map(({ month, start, end, trades }) => ({
    month,
    startDollars: inDollars(start),
    endDollars: inDollars(end),
    trades,
  })),
  sameDaysInAnotherOrder: made.range && {
    paths: made.range.paths,
    worstTwentiethDollars: inDollars(made.range.low),
    middleDollars: inDollars(made.range.middle),
    bestTwentiethDollars: inDollars(made.range.high),
    endedAboveTheStartPercent: inPercent(made.range.profitable),
  },
})

type Done = Extract<FromWorker, { type: "done" }>

/**
 * What a run came to, for a program. It takes the messages of `runTicket` and nothing
 * else, so the result of the browser's worker reads the same.
 *
 * @param checks Undefined when nobody asked for them, null when they could not be worked out.
 */
export function plainResult(
  { run, dataset, days }: Pick<RunTicket, "run" | "dataset" | "days">,
  {
    result,
    bar,
    noMoney,
    fewerDays,
  }: Pick<Done, "result" | "bar" | "noMoney" | "fewerDays">,
  checks: Checks | null | undefined
) {
  const { all, account: made, verdict } = result
  /** A look at the locked weeks also reads the open days, and only learns from them. */
  const tested = days.filter(({ locked }) => locked === run.locked)
  const lines = checks ? checkLines(checks, verdict) : []
  return {
    state: "done",
    run: run.id,
    dataset: dataset.title,
    rule: plainRule(run.rule),
    days: tested.length,
    firstDay: tested[0]?.day ?? null,
    lastDay: tested.at(-1)?.day ?? null,
    daysWithoutData:
      run.missing?.days
        .filter(({ isEmpty }) => isEmpty)
        .map(({ day }) => day) ?? null,
    openDaysToLearnFrom: days.length - tested.length,
    whyFewerDaysWereTested: fewerDays ?? null,
    isLockedLook: run.locked,
    verdict,
    ...plainTries(all, bar, verdict),
    all: plainStats(all),
    firstHalf: plainStats(result.firstHalf),
    secondHalf: plainStats(result.secondHalf),
    byMonth: result.byMonth.map(({ month, stats }) => ({
      month,
      ...plainStats(stats),
    })),
    account: made ? plainAccount(made, dataset.id) : (noMoney ?? null),
    checks:
      checks === undefined
        ? null
        : lines.length > 0
          ? {
              summary: checksSummary(lines),
              answers: lines.map(({ name, answer, title, detail }) => ({
                question: name,
                answer,
                title,
                detail,
              })),
            }
          : "The checks could not be worked out for this run.",
    unfilledOrders: result.unfilled,
    ignoredInputs: result.ignored ?? [],
    eventsMissingFromTheData: run.missing?.events ?? null,
  }
}

type Asked = Pick<InputOf<"backtest_run">, "checks" | "asJob"> & {
  /** As the engine reads it: `accountOf` of what a program sent, or what the page sent. */
  account: AccountSettings
}

/** What a run came to: for a program, and for the page where there is a result. */
interface CameTo {
  answer: Answer<object>
  page?: PageResult
}

/**
 * Replays a run that the service said yes to, and reports how it ended.
 *
 * @param leftOut What the answer says of days that were asked for and not read.
 * @param keepUnchecked Gets the answer without the checks before those start.
 */
async function replay(
  ticket: RunTicket,
  { account, checks }: Asked,
  { tools: { backtest } }: Context,
  leftOut: object | null,
  keepUnchecked: (one: CameTo) => Promise<unknown>
): Promise<CameTo> {
  const { run, dataset } = ticket
  /**
   * Whether the record of runs has the end. The run counts without it, so whoever waits gets
   * the answer either way, as on the page.
   */
  const report = async (end: EndReport): Promise<boolean> => {
    try {
      const saved = await finishRun(backtest, run.id, {
        datasetId: dataset.id,
        end,
      })
      return saved.ok
    } catch (error) {
      logError("saving how a backtest ended", error)
      return false
    }
  }
  let problem = "The run ended without a result."
  let checked: Checks | null | undefined = checks ? null : undefined
  /** The answer with what is known of the checks. One entry once there is a result. */
  const answers: ((known: Checks | null | undefined) => CameTo)[] = []
  await runTicket(ticket, account, {
    checks,
    async loadDay({ name }) {
      const day = await readDay(backtest, dataset.id, name, run.id)
      if (!day.ok) throw new Error(day.refusal.error)
      return day.value.body
    },
    async post(message) {
      if (message.type === "failed") problem = message.problem
      if (message.type === "checks") checked = message.checks
      if (message.type !== "done") return
      // The result counts from here on, so it is written down before anybody sees it. And before
      // the checks: they take as long again or longer, and being cut off then must not lose it.
      const isSaved = await report(reportOf(message.result))
      const { result, bar, noMoney, fewerDays } = message
      // The looks at order books are left out: a run of a bot can be deleted, and its looks with it.
      const { offers: _, ...loaded } = ticket
      const answerWith = (known: Checks | null | undefined): CameTo => ({
        answer: yes({
          ...plainResult(ticket, message, known),
          ...leftOut,
          isSaved,
        }),
        page: {
          ticket: loaded,
          ...{ result, bar, noMoney, fewerDays },
          checks: known ?? null,
          isSaved,
        },
      })
      answers.push(answerWith)
      if (checks) await keepUnchecked(answerWith(null))
    },
  })
  const [answerWith] = answers
  if (answerWith) return answerWith(checked)
  await report({ kind: "problem", problem })
  return { answer: no(422, "no_result", problem) }
}

/**
 * Starts a run and replays it here. As a job it answers at once and goes on in this
 * function, up to the limit of the function. Either way `backtest_result` has the answer.
 */
export async function runHere(
  request: Parameters<typeof startRun>[1],
  asked: Asked,
  context: Context,
  leftOut: object | null = null
): Promise<Answer<object>> {
  const { viewer, tools } = context
  const { store } = tools.backtest
  const { minTrade, maxTrade } = asked.account.money
  if (maxTrade !== null && maxTrade < minTrade)
    return no(
      400,
      "bad_sizes",
      "The largest trade is below the smallest one. Raise the one or lower the other."
    )
  const started = await startRun(tools.backtest, request, true)
  if (!started.ok) return started
  const { run, dataset, tried } = started.value
  const about = {
    run: run.id,
    datasetId: dataset.id,
    tried,
    startedTs: run.ts,
    cutOffTs: tools.cutOffTs(),
    isChecking: false,
  }
  /**
   * Whether it could be kept. The run counts by now, and a look is used up, so it goes on
   * when this fails.
   */
  const keep = async (
    one: CameTo | null,
    now: Partial<Pick<RunAnswer, "cutOffTs" | "isChecking">> = {}
  ): Promise<boolean> => {
    try {
      await saveAnswer(store, viewer, {
        ...about,
        ...now,
        ...(one ?? { answer: null }),
      })
      return true
    } catch (error) {
      logError("keeping the answer of a backtest", error)
      return false
    }
  }
  const work = async (): Promise<Answer<object>> => {
    let unchecked: CameTo | null = null
    try {
      const one = await replay(
        started.value,
        asked,
        context,
        leftOut,
        (withoutChecks) => {
          unchecked = withoutChecks
          return keep(withoutChecks, { isChecking: true })
        }
      )
      await keep(one)
      return one.answer
    } catch (error) {
      // Nobody works on it any more. `readAnswer` says what that means.
      await keep(unchecked, { cutOffTs: tools.now() })
      throw error
    }
  }
  const isNoted = await keep(null)
  // Nobody could ask for the result of a job that has no note, so it is waited for.
  if (!asked.asJob || !isNoted) return work()
  tools.waitUntil(
    work().catch((error: unknown) => {
      logError("running a backtest as a job", error)
    })
  )
  return atWork(about)
}

export const backtestReaders: Pick<
  Readers,
  "backtest_setup" | "backtest_run" | "backtest_result"
> = {
  async backtest_setup(_, { tools }) {
    const { missing, problems, datasets, rules } = await readSetup(
      tools.backtest
    )
    return yes({
      missing,
      problems,
      datasets: datasets.map(plainDataset),
      savedRules: rules.map(plainSaved),
    })
  },

  async backtest_run(input, context) {
    const meant = await ruleMeant(input, context)
    if (!meant.ok) return meant
    const { datasets } = await readSetup(context.tools.backtest)
    const dataset = datasets.find(({ info }) => info.id === input.dataset)
    if (!dataset)
      return no(
        404,
        "no_dataset",
        "There is no data with this id. backtest_setup lists what there is."
      )
    const period = periodAsked(input, dataset)
    if (!period.ok) return period
    const sealedDaysLeftOut = sealedDaysOf(dataset, input.lastDay)
    return runHere(
      {
        datasetId: input.dataset,
        locked: false,
        rule: meant.value.rule,
        reaction: reactionOf(input),
        ...period.value,
      },
      { ...input, account: accountOf(input.account) },
      context,
      sealedDaysLeftOut && { sealedDaysLeftOut }
    )
  },

  backtest_result: ({ run }, { viewer, tools }) =>
    readAnswer(
      tools.backtest.store,
      viewer,
      run,
      tools.now(),
      tools.backtest.caller
    ),
}
