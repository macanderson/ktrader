/**
 * The server's side of the Bot page: what the bot last said, what the owner
 * wants from it, and the commands that change the latter.
 *
 * Every bot of the list (`@ktrader/core/bots/list`) has its own documents, its own
 * list of commands and its own runs in the database. Which one is meant is part
 * of the viewer that every function takes (`BotOwner`), so nothing here reads or
 * changes another one. What is about all of them is in `api/bots`.
 *
 * The web app never places an order and never talks to the bot. A command is
 * one change of the bot's control document in file storage, which the bot
 * reads every few seconds. Three things are decided here and nowhere else:
 *
 * - **Who may.** Every read and every command takes a viewer and asks `can()`.
 *   Starting the bot with real money asks for that permission as well.
 * - **What is written down.** A command goes into the list of commands before
 *   it is carried out. A command that can add risk (start, new limits, new
 *   trading settings, clearing an order) is not carried out when it cannot be
 *   written down. A stop is carried out all the same, and the answer says so.
 * - **Whose money.** Real money trades only through the bot that is for it,
 *   and the bot on paper never starts with real money.
 *
 * Every function answers with a value or a refusal in plain words.
 */
import { setTimeout as sleep } from "node:timers/promises"

import type { Caller } from "@ktrader/live/jobs/seal"
import {
  type BotControl,
  defaultPlan,
  type BotPlan,
  type BotStatus,
  type BotStatusDetails,
  isSubaccount,
  knowsAccounts,
  type EquityPoint,
  knowsMoney,
  knowsMoveCash,
  knowsShares,
  knowsOpenEnds,
  knowsGrowth,
  knowsList,
  knowsSets,
  planFor,
  planProblem,
  type Rule,
  type RunMode,
  signalCosts,
  type SignalEntry,
  type SignalHead,
} from "@ktrader/core"
import {
  type BotList,
  OLD_BOTS,
  seriesProblem,
  withRealMoney,
} from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { PAPER_RUN_PLAN } from "@ktrader/core/go-live/paper-run"
import { booksAgreement } from "@ktrader/core/records/books-check"
import type { BooksCheck } from "@ktrader/core/records/books-check"
import {
  rulesOf,
  seriesOfPlan,
  setProblem,
  someGrow,
} from "@ktrader/core/plan-legs"
import {
  type BotTrade,
  mergeTallies,
  orderStats,
  tradeOf,
  tradeStats,
  type TradeTally,
} from "@ktrader/core/records/bot-trades"
import { profitCurve } from "@ktrader/core/records/profit-curve"
import { assignStep, isForAnother } from "@ktrader/core/plan-key"
import {
  type BotMove,
  type LateSetting,
  moveProblem,
  newStrategies,
  type PicksOn,
  settingsInUse,
  withMove,
} from "@ktrader/core/release"
import { tradedParts } from "@ktrader/core/strategy/traded-parts"
import { planPaceProblem } from "@ktrader/core/strategy/pace-gate"
import { engineGap } from "@ktrader/core/strategy/version"
import { PRICE_ONE } from "@ktrader/core/units"
import type { BotRun, Db, DeletedRun, DocumentStore, Viewer } from "@ktrader/db"
import {
  armBot,
  assignRule,
  assignSet,
  botIdOf,
  can,
  changeBotRelease,
  checkSignalLog,
  clearBotOrder,
  deleteWholeRun,
  getRun,
  isSuperUser,
  listDeletedRuns,
  listEquity,
  listLegTallies,
  listOrders,
  listOrderTallies,
  listRuns,
  neededOf,
  notedPayouts,
  ownerOfBot,
  readBotActivity,
  readBotControl,
  readBotList,
  readBotRelease,
  readBotStatus,
  readOwnTrades,
  readSignals,
  withoutDeleted,
  withoutRuns,
  saveOwnTrade,
  setBotLimits,
  setBotMoney,
  setKalshiAccount,
  startOver,
  startPaperRun,
  stopBot,
} from "@ktrader/db"
import { readBooksOf } from "@ktrader/db/books-check"
import { isCommit, isStrategyPicks } from "@ktrader/db/bot-release"
import { isId, isInteger, isPrice, orMissing, shape } from "@ktrader/db/check"
import { seriesOf } from "@ktrader/kalshi/coins"
import {
  type ChoiceParams,
  choiceOf,
  choiceProblem,
  type ContractChoice,
  EVERY_CONTRACT,
  isChosen,
  isEveryContract,
} from "@ktrader/kalshi/contract-choice"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { closeOf, parseMarket } from "@ktrader/kalshi/tickers"
import { forgetRun } from "@ktrader/live/watch-state"

import type {
  Accounts,
  BooksReading,
  BotActivity,
  BotCommand,
  BotHistory,
  BotReading,
  CommandAnswer,
  CommandEntry,
  CommandList,
  CommandOutcome,
  LogCheck,
  MoneySettings,
  OrderHistory,
  OwnTradeList,
  RecordSums,
  RecordView,
  Refusal,
  RefusalReason,
  RunView,
  TradeRecord,
} from "../../bot/api"
import { accountsOf } from "../../bot/accounts"
import { accountProblem, withoutAccounts } from "../../bot/kalshi-account"
import { limitsProblem } from "../../bot/limits"
import { moneyProblem, needsMoveCash, needsShares } from "../../bot/money"
import {
  isSetLegs,
  legsFor,
  onlyLegs,
  planOfLegs,
  type SetLeg,
} from "../../bot/plan-set"
import { OLD_FOR_GROWTH, OLD_FOR_SETS } from "../../bot/plan-words"
import {
  choosesSale,
  isPlanUnknown,
  keepsPaperRun,
  lostOrders,
  readingOf,
} from "../../bot/reading"
import {
  type BotOwner,
  type BotSide,
  MODES_OF,
  sideOf,
  SIDES,
} from "../../bot/side"
import {
  lostWords,
  noBotForReal,
  OLD_BOT,
  OLD_FOR_LIST,
  OLD_FOR_OPEN_ENDS,
  OLD_FOR_MOVE_CASH,
  OLD_FOR_SHARES,
  OLD_FOR_PAPER_RUN,
  OLD_LONGEST_ARM_MS,
  oldForStrategy,
  PAPER_RUN_LIMITS_FIXED,
  PUT_AWAY_BOT,
} from "../../bot/words"
import { marketName, nameInSentence } from "../../strategies/markets"
import { isStrategyRef, ruleOf } from "../../strategies/names"
import { fieldsIn } from "../../../lib/settings/values"
import { logError } from "../../../server/log"
import {
  type AgentGiver,
  givenFields,
  type Giver,
} from "../../../server/record/giver"
import { readCommands, recordCommand, recordOutcome } from "./audit"

export interface BotTools {
  /** The stand-in that is read, by name. Null for the deployment's own storage. */
  sample: string | null
  /** Who asks, and which of their bots is meant. */
  viewer: BotOwner
  /** An agent gets no result of a test that read sealed days (`@ktrader/live/jobs/seal`). What a bot itself did is shown to both. */
  caller: Caller
  /** What a bot of the list is called. Left out for the two from before the list. */
  name?: string
  /** Whether it was put away: its past is still read, and it takes no command but a stop. Left out, it is in use. */
  isAway?: boolean
  store: DocumentStore
  /** The database, or null when none is connected. Rejects when it cannot be reached. */
  openDb: () => Promise<Db | null>
  /** The commit of main that this app runs, in full. Null when it is not known or not on main. */
  commit: string | null
  /** The server's clock. */
  now: () => number
  /** A new id for a line of the list of commands. */
  newId: () => string
}

export type Answer<T> =
  { ok: true; value: T } | { ok: false; status: number; refusal: Refusal }

export const yes = <T>(value: T): Answer<T> => ({ ok: true, value })
export const no = (
  status: number,
  reason: RefusalReason,
  error: string
): Answer<never> => ({ ok: false, status, refusal: { reason, error } })

export const NOT_ALLOWED = no(
  403,
  "not_allowed",
  "This account may not use the bot."
)
/**
 * The bot's server runs the bots of the super user's tenant and of nobody else
 * (`apps/bot/src/start.ts`). So a member's bot is never made, started or changed: a command that
 * nothing carries out would look like one that was. Null when this tenant's bots run. A stop
 * always passes.
 */
export const serverProblem = (viewer: Viewer): Answer<never> | null =>
  isSuperUser(viewer)
    ? null
    : no(
        409,
        "no_server",
        "The server of the bots does not run bots for this account yet, so nothing was changed and no order is placed."
      )
export const NO_FILE_STORAGE = no(
  503,
  "no_file_storage",
  "There is no file storage, so the bot cannot be given a command. Set DOCUMENTS_BUCKET on the server and restart it."
)
const BAD_REQUEST = no(
  400,
  "bad_request",
  "The server could not read this command. Load the page again and give it once more."
)
const UNREACHABLE = no(
  503,
  "unreachable",
  "File storage did not answer. Try again in a moment."
)

const MINUTE = 60_000
/** Lines of the signal log on the page. */
export const LOG_LINES = 100
/** Orders in one answer. */
export const ORDERS_AT_ONCE = 100
/** Runs to choose from. */
const NEWEST_RUNS = 20
/** Runs whose plans say which strategy made a trade. */
export const MOST_RUNS = 500
/** Trades that the record lists. It counts every one. */
export const TRADES_LISTED = 50
/** Commands on the page. */
export const NEWEST_COMMANDS = 20
/** Days of the check against Kalshi in one answer. */
export const BOOK_DAYS_LISTED = 30
/** Changes of a new version on the page, which says how many more there are. The message to the owner names all. */
export const NEWEST_CHANGES = 20
const NOTHING_COMPARED: BooksCheck = { days: [], cash: null, problem: null }

const MODE_WORDS: Record<Exclude<RunMode, "live">, string> = {
  paper: "paper money",
  demo: "the demo exchange",
}

/** The bot as it stands. Missing storage and a bot that never ran are answers, not failures. */
export async function readBot(tools: BotTools): Promise<Answer<BotReading>> {
  const answer = await readFromFiles(tools)
  if (!answer.ok) return answer
  const { status } = answer.value
  if (!status?.endedPaperRuns?.length) return answer
  const endedPaperRuns = withoutDeleted(
    status.endedPaperRuns,
    await readDeleted(tools),
    botIdOf(tools.viewer)
  )
  return yes({ ...answer.value, status: { ...status, endedPaperRuns } })
}

/** `readBot` from file storage alone: the ended paper runs can hold what the owner deleted. */
async function readFromFiles(tools: BotTools): Promise<Answer<BotReading>> {
  const { viewer, store, sample } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const now = tools.now()
  const [{ control, problem, lost = [] }, saved] = await Promise.all([
    readBotControl(store, viewer, (error) =>
      logError("reading the bot's commands", error)
    ),
    readBotRelease(store, viewer).catch(
      unread("reading the versions of the bot")
    ),
  ])
  const release = saved?.ready
    ? {
        ...saved,
        ready: {
          ...saved.ready,
          changes: saved.ready.changes.slice(0, NEWEST_CHANGES),
        },
      }
    : saved
  const offersPick =
    release?.ready != null &&
    newStrategies(release, release.ready.commit).length > 0
  const plans = offersPick ? await plansNow(tools) : null
  let status: BotReading["status"] = null
  let statusUnreachable = false
  try {
    status = await readBotStatus(store, viewer)
  } catch (error) {
    logError("reading the bot's status", error)
    statusUnreachable = true
  }
  return yes(
    readingOf({
      side: sideOf(viewer),
      bot: botIdOf(viewer),
      name: tools.name ?? null,
      sample,
      now,
      storage: store.kind,
      commit: tools.commit,
      control,
      controlProblem: problem,
      lost: neededOf(lost, knowsMoney(status)),
      status,
      statusUnreachable,
      release,
      ...(plans && { plans }),
    })
  )
}

/** `BotReading.plans`: a bot whose plan nobody can tell is left out. */
async function plansNow({
  store,
  viewer,
}: BotTools): Promise<NonNullable<BotReading["plans"]>> {
  const each = await Promise.all(
    SIDES.map(async ({ value: side }) => {
      const { control, problem, lost } = await readBotControl(
        store,
        ownerOfBot(viewer, { id: side, side }),
        (error) => logError("reading what a bot trades", error)
      )
      return isPlanUnknown({ controlProblem: problem, lost })
        ? {}
        : { [side]: control.plan }
    })
  )
  return Object.assign({}, ...each) as NonNullable<BotReading["plans"]>
}

/** What both accounts are worth, and which rule to follow by hand. Every open page asks for it, so it never wakes the database. */
export async function readAccounts(
  real: BotTools,
  paper: BotTools
): Promise<Answer<Accounts>> {
  const [first, second] = await Promise.all([
    readFromFiles(real),
    readFromFiles(paper),
  ])
  if (!first.ok) return first
  return second.ok ? yes(accountsOf(first.value, second.value)) : second
}

export interface HistoryRequest {
  /** Also prove the chain of the signal log, from the newest checkpoint on. `all` reads every line of it. */
  check: boolean | "all"
  /** The run whose orders are wanted. Null for the newest. */
  run: string | null
  /** `older` of the answer before, for the next page of orders. */
  before: string | null
  /** Which contracts it is about: orders, record, curve, signals and noted prices. Left out, every contract. */
  choice?: ContractChoice
  /** `older` of the signal log in the answer before. Left out for its newest lines. */
  beforeLine?: number | null
  /** How many orders and lines one answer has. Left out for as many as the page shows. */
  most?: number
}

/** The choice of contracts in an address, or in what a program asks for. */
export function askedContracts(params: ChoiceParams): Answer<ContractChoice> {
  const problem = choiceProblem(params)
  return problem === null
    ? yes(choiceOf(params))
    : no(400, "bad_request", problem)
}

async function readCheck(
  { store, viewer }: BotTools,
  expected: SignalHead | null,
  all: boolean,
  now: number
): Promise<LogCheck> {
  const check = await checkSignalLog(store, viewer, expected, { all })
  return { ts: now, expected, ...check }
}

/** None while the database does not answer. */
export async function readDeleted({
  openDb,
  viewer,
}: Pick<BotTools, "openDb" | "viewer">): Promise<DeletedRun[]> {
  try {
    const db = await openDb()
    return db ? await listDeletedRuns(db, viewer) : []
  } catch (error) {
    logError("reading which runs were deleted", error)
    return []
  }
}

/**
 * The lines about the chosen contracts, oldest first. A fill and the end of an order name the
 * line of their signal and no market, so one whose signal is older than these lines is left out.
 */
function linesAbout(
  choice: ContractChoice,
  entries: readonly SignalEntry[]
): readonly SignalEntry[] {
  if (isEveryContract(choice)) return entries
  const signals = new Set<number>()
  return entries.filter(({ seq, line }) => {
    if (line.kind === "fill" || line.kind === "order")
      return signals.has(line.signal)
    if (line.kind !== "signal" && line.kind !== "quote") return false
    if (!isChosen(choice, line.ticker)) return false
    if (line.kind === "signal") signals.add(seq)
    return true
  })
}

async function readLog(
  tools: BotTools,
  { check, beforeLine = null, most, choice = EVERY_CONTRACT }: HistoryRequest,
  now: number
): Promise<Pick<BotHistory, "check" | "log">> {
  const { store, viewer } = tools
  try {
    const expected = (await readBotStatus(store, viewer))?.signals ?? null
    const proof = check
      ? await readCheck(tools, expected, check === "all", now)
      : null
    // The newest lines, wherever the chain says it ends.
    const end =
      beforeLine === null
        ? Math.max(expected?.seq ?? 0, proof?.head.seq ?? 0)
        : beforeLine - 1
    const from = end <= 0 ? 1 : Math.max(1, end - (most ?? LOG_LINES) + 1)
    // Lines of a deleted run stay in the log for its proof, and nobody sees them. The
    // lines before the page have the signals that the first ones on it are about.
    const [lines, deleted] = await Promise.all([
      // An older page also needs the lines after it: they say what its last signals cost.
      readSignals(
        store,
        viewer,
        Math.max(1, from - LOG_LINES),
        beforeLine === null ? undefined : end + LOG_LINES
      ),
      readDeleted(tools),
    ])
    const sound = withoutRuns(
      lines,
      deleted.map(({ runId }) => runId)
    )
    const known = linesAbout(choice, sound)
    const isPaged = most !== undefined || beforeLine !== null
    const size = most ?? LOG_LINES
    const pageOf = (all: readonly SignalEntry[]) =>
      (isPaged
        ? all.filter(
            ({ seq }) => seq >= from && (beforeLine === null || seq <= end)
          )
        : all
      ).slice(-size)
    const entries = pageOf(known)
    const orderLines = isEveryContract(choice)
      ? null
      : pageOf(sound).filter(
          ({ line }) =>
            line.kind === "fill" ||
            line.kind === "order" ||
            (line.kind === "signal" && line.order !== null)
        )
    // A page that lost lines to a deleted run or to the choice is shorter, or empty, and still leads to the next one.
    const oldest = (entries.length === size && entries[0]?.seq) || from
    return {
      check: proof,
      log: {
        state: "ready",
        entries: [...entries].reverse(),
        ...(orderLines && { orderLines: [...orderLines].reverse() }),
        costs: signalCosts(isPaged ? known : entries),
        ...(isPaged && { older: oldest > 1 ? oldest : null }),
      },
    }
  } catch (error) {
    logError("reading the signal log", error)
    return { check: null, log: { state: "unreachable" } }
  }
}

/** Says in the log what could not be read. The answer goes on without it. */
const unread =
  (doing: string) =>
  (error: unknown): null => {
    logError(doing, error)
    return null
  }

export const readNoted = (
  store: DocumentStore
): Promise<ReadonlyMap<string, number> | undefined> =>
  notedPayouts(store)
    .catch(unread("reading what markets paid"))
    .then((noted) => noted ?? undefined)

/** `listEquity` for the chosen contracts of a run. The bot writes its curve down for all of them together, so this one is made of their trades. */
async function curveOf(
  { store, viewer }: Pick<BotTools, "store" | "viewer">,
  db: Db,
  { id, mode, startedTs }: Pick<RunView, "id" | "mode" | "startedTs">,
  choice: ContractChoice
): Promise<EquityPoint[]> {
  const noted = await readNoted(store)
  const tallies = await listLegTallies(db, viewer, mode, { runId: id, noted })
  const trades = mergeTallies(
    tallies.filter(({ ticker }) => isChosen(choice, ticker))
  ).map(tradeOf)
  return profitCurve(trades, startedTs, closeOf)
}

/** The series of the chosen contracts that a run had orders on. Undefined for every contract. */
async function seriesIn(
  db: Db,
  viewer: BotOwner,
  { id, mode }: Pick<RunView, "id" | "mode">,
  choice: ContractChoice
): Promise<string[] | undefined> {
  if (isEveryContract(choice)) return undefined
  const tallies = await listOrderTallies(db, viewer, mode, { runId: id })
  return tallies.flatMap(({ series }) =>
    isChosen(choice, series) ? [series] : []
  )
}

async function readOrders(
  { openDb, viewer, store }: BotTools,
  {
    run,
    before,
    most = ORDERS_AT_ONCE,
    choice = EVERY_CONTRACT,
  }: HistoryRequest
): Promise<OrderHistory> {
  try {
    const db = await openDb()
    if (!db) return { state: "no_database" }
    const { rows } = await listRuns(db, viewer, {
      limit: NEWEST_RUNS,
      modes: MODES_OF[sideOf(viewer)],
      botId: botIdOf(viewer),
    })
    const runs = rows.map(
      ({
        id,
        mode,
        plan,
        limits,
        limitChanges,
        startedTs,
        endedTs,
        stopReason,
        pnl,
        fees,
      }) => ({
        id,
        mode,
        plan,
        limits,
        limitChanges,
        startedTs,
        endedTs,
        stopReason,
        pnl,
        fees,
      })
    )
    const current =
      run === null
        ? await readBotStatus(store, viewer)
            .then((status) => status?.runId ?? null)
            .catch(unread("reading the bot's status"))
        : run
    const shown = runs.find(({ id }) => id === current) ?? runs[0]
    if (shown === undefined)
      return {
        state: "ready",
        runs,
        runId: null,
        orders: [],
        older: null,
        equity: [],
      }
    const runId = shown.id
    const orders = await listOrders(db, viewer, runId, {
      cursor: before,
      limit: most,
      series: await seriesIn(db, viewer, shown, choice),
    })
    // The curve belongs to the run, not to a page of its orders.
    const equity =
      before !== null
        ? []
        : isEveryContract(choice)
          ? await listEquity(db, viewer, runId)
          : await curveOf({ store, viewer }, db, shown, choice)
    return {
      state: "ready",
      runs,
      runId,
      orders: orders.rows,
      older: orders.next,
      equity,
    }
  } catch (error) {
    logError("reading the bot's orders", error)
    return { state: "unreachable" }
  }
}

/** Whose money the record is about: where the bot last traded, or else where it is told to. */
export async function modeOf({
  store,
  viewer,
}: Pick<BotTools, "store" | "viewer">): Promise<RunMode> {
  if (sideOf(viewer) === "real") return "live"
  const status = await readBotStatus(store, viewer).catch(
    unread("reading the bot's status")
  )
  if (status) return status.mode
  const onError = unread("reading the bot's commands")
  return (await readBotControl(store, viewer, onError)).control.mode
}

/**
 * Wins, losses and orders of every run in the mode that the bot trades in. The
 * record is counted from the fills and the results in the database, so it
 * covers what the bot did before it had one.
 *
 * @param choice Which contracts count. The sums of all stand beside theirs.
 */
export async function readRecord(
  { openDb, viewer, store }: BotTools,
  choice: ContractChoice = EVERY_CONTRACT
): Promise<TradeRecord> {
  try {
    const db = await openDb()
    if (!db) return { state: "no_database" }
    const mode = await modeOf({ store, viewer })
    const noted = await readNoted(store)
    const botId = botIdOf(viewer)
    const [{ rows: runs }, tallies, orders, { control }] = await Promise.all([
      listRuns(db, viewer, { limit: MOST_RUNS, modes: [mode], botId }),
      listLegTallies(db, viewer, mode, { botId, noted }),
      listOrderTallies(db, viewer, mode, { botId }),
      readBotControl(store, viewer, unread("reading the bot's commands")),
    ])
    const isWhole = isEveryContract(choice)
    const chosen = tallies.filter(({ ticker }) => isChosen(choice, ticker))
    const chosenOrders = orders.filter(({ series }) => isChosen(choice, series))
    const of = <T extends { runId: string }>(
      lines: readonly T[],
      run: string | null
    ): readonly T[] =>
      run === null ? lines : lines.filter(({ runId }) => runId === run)
    const tradesOf = (lines: readonly TradeTally[]): BotTrade[] =>
      mergeTallies(lines).map(tradeOf)
    /** Of one run, or of every run without one. `plan` is what it trades, also before the first trade. */
    const viewOf = (run: BotRun | null, plan: BotPlan | null): RecordView => {
      const own = of(chosen, run?.id ?? null)
      const trades = tradesOf(own)
      return {
        trades: tradeStats(trades),
        orders: orderStats(of(chosenOrders, run?.id ?? null)),
        recent: trades.sort((a, b) => b.ts - a.ts).slice(0, TRADES_LISTED),
        parts: tradedParts({
          plan,
          defaults: DEFAULT_SERIES,
          runs: run ? [run] : runs,
          tallies: own,
          seriesOf,
        }).filter(({ series }) => isChosen(choice, series)),
      }
    }
    const sumsOf = (run: string | null): RecordSums => ({
      trades: tradeStats(tradesOf(of(tallies, run))),
      orders: orderStats(of(orders, run)),
    })
    const [newest] = runs
    return {
      state: "ready",
      mode,
      series: [
        ...new Set([
          ...(control.plan ? seriesOfPlan(control.plan, DEFAULT_SERIES) : []),
          ...orders.map(({ series }) => series),
          ...tallies.map(({ ticker }) => seriesOf(ticker)),
        ]),
      ].sort(),
      all: viewOf(null, control.plan),
      run: newest ? viewOf(newest, newest.plan) : null,
      every: { all: sumsOf(null), run: newest ? sumsOf(newest.id) : null },
      runs: runs.slice(0, NEWEST_RUNS).map((one) => {
        const { id, startedTs, endedTs, stopReason } = one
        const own = of(chosen, id)
        const { sent, filled, partly, filledQty } = orderStats(
          of(chosenOrders, id)
        )
        const pnl = isWhole ? one.pnl : tradeStats(tradesOf(own)).net
        return {
          id,
          startedTs,
          endedTs,
          stopReason,
          markets: mergeTallies(own).length,
          sent,
          filled: filled + partly,
          qty: filledQty,
          pnl,
        }
      }),
    }
  } catch (error) {
    logError("reading the bot's record", error)
    return { state: "unreachable" }
  }
}

export const listCommands = async ({
  store,
  viewer,
}: BotTools): Promise<CommandList> => {
  try {
    return await readCommands(store, viewer, NEWEST_COMMANDS)
  } catch (error) {
    logError("reading the list of commands", error)
    return { state: "unreachable" }
  }
}

async function readOwn(
  { store, viewer }: BotTools,
  choice: ContractChoice
): Promise<OwnTradeList> {
  try {
    const trades = await readOwnTrades(store, viewer)
    if (trades === null) return { state: "damaged" }
    return {
      state: "ready",
      trades: trades.filter(({ ticker }) => isChosen(choice, ticker)),
    }
  } catch (error) {
    logError("reading the owner's own trades", error)
    return { state: "unreachable" }
  }
}

async function readBooks({ store, viewer }: BotTools): Promise<BooksReading> {
  try {
    const check = await readBooksOf(store, viewer)
    const { days, cash, problem } = check ?? NOTHING_COMPARED
    return {
      state: "ready",
      agreement: booksAgreement(days),
      days: days.slice(-BOOK_DAYS_LISTED).reverse(),
      cash,
      problem,
    }
  } catch (error) {
    logError("reading the check of the books", error)
    return { state: "unreachable" }
  }
}

/** Every order with its reason, the signal log with its check, and the commands so far. */
export async function readHistory(
  tools: BotTools,
  request: HistoryRequest
): Promise<Answer<BotHistory>> {
  if (!can(tools.viewer, "practice_bot")) return NOT_ALLOWED
  if (tools.store.kind === "memory") return NO_FILE_STORAGE
  const now = tools.now()
  const { choice = EVERY_CONTRACT } = request
  const [log, orders, record, commands, own, books] = await Promise.all([
    readLog(tools, request, now),
    readOrders(tools, request),
    request.before === null ? readRecord(tools, choice) : null,
    listCommands(tools),
    request.before === null ? readOwn(tools, choice) : null,
    request.before === null ? readBooks(tools) : null,
  ])
  return yes({ now, ...log, orders, record, commands, own, books })
}

/** The bot's live log, newest line first. */
export async function readActivity(
  tools: BotTools
): Promise<Answer<BotActivity>> {
  const { viewer, store } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  if (store.kind === "memory") return NO_FILE_STORAGE
  try {
    const found = await readBotActivity(store, viewer)
    const lines = found.state === "ready" ? [...found.lines].reverse() : []
    return yes({ now: tools.now(), state: found.state, lines })
  } catch (error) {
    logError("reading the bot's live log", error)
    return UNREACHABLE
  }
}

const BAD_PRICE = no(
  400,
  "bad_price",
  "Enter the price of one contract, above 0¢ and below 100¢."
)

/** The bot trades with it nowhere, so it is no command: it only stands beside the bot's own price. */
export async function saveOwnPrice(
  tools: BotTools,
  body: Readonly<Record<string, unknown>>
): Promise<Answer<OwnTradeList>> {
  const { viewer, store } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  if (store.kind === "memory") return NO_FILE_STORAGE
  const { ticker, side, price } = body
  if (!isId(ticker) || parseMarket(ticker) === null) return BAD_REQUEST
  if (side !== "yes" && side !== "no") return BAD_REQUEST
  // The two ends of the range are results, not prices.
  if (price !== null && (!isPrice(price) || price <= 0 || price >= PRICE_ONE))
    return BAD_PRICE
  try {
    const ts = tools.now()
    const trades = await saveOwnTrade(store, viewer, {
      ticker,
      side,
      price,
      ts,
    })
    if (trades !== null) return yes({ state: "ready", trades })
    return no(
      409,
      "not_written_down",
      "The list of your own prices cannot be read, so nothing was saved. Repair or move away own-trades.json in file storage."
    )
  } catch (error) {
    logError("saving the owner's own price", error)
    return UNREACHABLE
  }
}

export const DATABASE_DOWN = no(
  503,
  "unreachable",
  "The database did not answer. Try again in a moment."
)

/**
 * The run that may be deleted, or why it may not. One on paper when its bot is not in the
 * middle of it. One on an exchange once it has ended: Kalshi keeps its own record.
 */
export async function deletableRun(
  { viewer, store, openDb }: BotTools,
  runId: unknown
): Promise<Answer<BotRun>> {
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  if (!isId(runId)) return BAD_REQUEST
  try {
    const db = await openDb()
    if (!db)
      return no(
        503,
        "no_database",
        "No database is connected, so there are no runs to delete."
      )
    const run = await getRun(db, viewer, runId)
    if (run === null)
      return no(404, "no_such_run", "There is no run with this id any more.")
    if (run.endedTs === null) {
      if (run.mode !== "paper")
        return no(
          409,
          "run_open",
          "This run on an exchange has not ended. Stop its bot or give it other strategies first, then delete the run."
        )
      const bot = ownerOfBot(viewer, { id: botOfRun(run), side: "paper" })
      const status = await readBotStatus(store, bot)
      if (status?.runId === runId)
        return no(
          409,
          "run_open",
          "This run is still going on. Stop its bot first, then delete the run."
        )
    }
    return yes(run)
  } catch (error) {
    logError("reading a run to delete", error)
    return DATABASE_DOWN
  }
}

/** Deletes a whole run. There is no way to delete or change a part of one. */
export async function deleteRun(
  tools: BotTools,
  { runId }: Readonly<Record<string, unknown>>
): Promise<Answer<{ runId: string }>> {
  const found = await deletableRun(tools, runId)
  if (!found.ok) return found
  try {
    const db = await tools.openDb()
    // A second request can have been faster. Then the run is gone as well.
    if (db) await deleteWholeRun(db, tools.viewer, found.value.id)
  } catch (error) {
    logError("deleting a run", error)
    return DATABASE_DOWN
  }
  try {
    await forgetRun(tools.store, found.value.id, tools.now())
  } catch (error) {
    // The run is gone all the same, and the watch job forgets it with the next round.
    logError("taking a deleted run out of the watch", error)
  }
  return yes({ runId: found.value.id })
}

/** The shortest permission that can be asked for. */
const SHORTEST_ARM_MS = MINUTE

/** `planKey`, or nothing. A command with one that cannot be read is refused: it asked for a check. */
const isPlanKey = (value: unknown): value is string | undefined =>
  value === undefined ||
  (typeof value === "string" && /^[\w-]{1,100}$/.test(value))

/** The same for each bot of a move. */
const isPicksOn = orMissing(
  shape<PicksOn>({ paper: isPlanKey, real: isPlanKey })
)

const isRevision = orMissing(isInteger)

/** What the page sent as a command for this bot, or the answer that says why it is none. */
function parseCommand(
  body: unknown,
  side: BotSide
): BotCommand | Answer<never> {
  if (typeof body !== "object" || body === null) return BAD_REQUEST
  const sent = body as Readonly<Record<string, unknown>>
  switch (sent.kind) {
    case "arm": {
      const { forMs } = sent
      if (forMs === null) return { kind: "arm", forMs }
      const isSpan =
        typeof forMs === "number" &&
        Number.isSafeInteger(forMs) &&
        forMs >= SHORTEST_ARM_MS
      return isSpan ? { kind: "arm", forMs } : BAD_REQUEST
    }
    case "stop":
      // Whatever else was sent with it: a stop is never turned away.
      return typeof sent.sells === "boolean"
        ? { kind: "stop", sells: sent.sells }
        : { kind: "stop" }
    case "limits": {
      const problem = limitsProblem(sent.limits)
      return problem === null
        ? { kind: "limits", limits: sent.limits as BotControl["limits"] }
        : no(400, "bad_limits", problem)
    }
    case "money": {
      const { money, limits, newAccount } = sent
      // With real money there is no account to open: it is the one at Kalshi.
      const hasAccount = side === "paper"
      const problem = moneyProblem(money, hasAccount) ?? limitsProblem(limits)
      if (problem !== null) return no(400, "bad_money", problem)
      if (typeof newAccount !== "boolean" || (newAccount && !hasAccount))
        return BAD_REQUEST
      return {
        kind: "money",
        money: money as MoneySettings,
        limits: limits as BotControl["limits"],
        newAccount,
      }
    }
    case "paper_run":
      return sent.starts === true
        ? { kind: "paper_run", starts: true }
        : BAD_REQUEST
    case "assign": {
      const { strategy, onPlan } = sent
      return isStrategyRef(strategy) && isPlanKey(onPlan)
        ? { kind: "assign", strategy, ...(onPlan !== undefined && { onPlan }) }
        : BAD_REQUEST
    }
    case "start_over": {
      const { strategy, legs } = sent
      // With real money there is no account to open: it is the one at Kalshi.
      if (side !== "paper") return BAD_REQUEST
      if (isSetLegs(legs)) return { kind: "start_over", legs: onlyLegs(legs) }
      return isStrategyRef(strategy)
        ? { kind: "start_over", strategy }
        : BAD_REQUEST
    }
    case "assign_set": {
      const { legs, onPlan } = sent
      return isSetLegs(legs) && isPlanKey(onPlan)
        ? {
            kind: "assign_set",
            legs: onlyLegs(legs),
            ...(onPlan !== undefined && { onPlan }),
          }
        : BAD_REQUEST
    }
    case "kalshi_account": {
      const { subaccount } = sent
      // Paper money is in no account at Kalshi.
      return side === "real" && isSubaccount(subaccount)
        ? { kind: "kalshi_account", subaccount }
        : BAD_REQUEST
    }
    case "clear": {
      const { clientId } = sent
      return isId(clientId) ? { kind: "clear", clientId } : BAD_REQUEST
    }
    case "move": {
      const { commit, strategies, onPlan } = sent
      const asked: unknown = sent.package
      if (
        !isCommit(commit) ||
        !(asked === undefined || asked === null || isId(asked)) ||
        !isStrategyPicks(strategies) ||
        !isPicksOn(onPlan)
      )
        return BAD_REQUEST
      const { paper, real } = strategies
      return {
        kind: "move",
        commit,
        ...(asked !== undefined && { package: asked }),
        strategies: { paper, real },
        ...(onPlan !== undefined && { onPlan: onlyPicksOn(onPlan) }),
      }
    }
    default:
      return BAD_REQUEST
  }
}

const onlyPicksOn = ({ paper, real }: PicksOn): PicksOn => ({
  ...(paper !== undefined && { paper }),
  ...(real !== undefined && { real }),
})

/** Commands that only take risk away. They are carried out even when they cannot be written down. */
const TAKES_RISK_AWAY: Record<BotCommand["kind"], boolean> = {
  arm: false,
  assign: false,
  start_over: false,
  assign_set: false,
  limits: false,
  money: false,
  paper_run: false,
  kalshi_account: false,
  // Without the order in its books the bot can be started again.
  clear: false,
  move: false,
  stop: true,
}

/** Whether what the page sent as `kind` is a command that only takes risk away. */
export const takesRiskAway = (kind: unknown): boolean =>
  typeof kind === "string" &&
  Object.hasOwn(TAKES_RISK_AWAY, kind) &&
  TAKES_RISK_AWAY[kind as BotCommand["kind"]]

/** Thrown inside a change, with what the page is told. */
export class Refused extends Error {
  constructor(
    readonly reason: RefusalReason,
    readonly problem: string
  ) {
    super(problem)
  }
}

export const PLAN_CHANGED =
  "The strategies of this bot have changed since this was prepared, so nothing was changed. Look at what the bot trades now, then decide again."
const planChanged = (): Refused => new Refused("plan_changed", PLAN_CHANGED)

const isReadable = ({ controlProblem }: BotReading): boolean =>
  controlProblem !== "damaged" && controlProblem !== "unreachable"

/** Thrown inside a change that the bot has already, so that its commands stay as they are. */
class AlreadyDone extends Error {}

/**
 * Puts a plan on duty, unless the bot has another one than the command was made for. When
 * that other one is the very plan that is wanted, the same press was carried out before and
 * its answer was lost: it is done then, and a paper run that began since goes on.
 */
async function assignOn(
  { store, viewer }: Pick<BotTools, "store" | "viewer">,
  now: number,
  plan: BotPlan,
  onPlan: string | undefined,
  isSame: (current: BotControl) => void
): Promise<void> {
  const check = (control: BotControl): void => {
    isSame(control)
    const step = assignStep(onPlan, control, plan)
    if (step === "done") throw new AlreadyDone()
    if (step === "refuse") throw planChanged()
  }
  try {
    await (plan.kind === "rule"
      ? assignRule(store, viewer, now, plan.rule, check)
      : assignSet(store, viewer, now, plan.legs, check))
  } catch (error) {
    if (!(error instanceof AlreadyDone)) throw error
  }
}

/** Refuses a change that was made for commands that are not there any more. */
const onlyAt =
  (revision: number | undefined) =>
  (current: BotControl): void => {
    if (revision !== undefined && current.revision !== revision)
      throw new Refused("settings_changed", SETTINGS_CHANGED)
  }
const SETTINGS_CHANGED =
  "The settings of this bot have changed since this was opened, so nothing was changed. Close it and open it again to see how they stand now."

/**
 * The last word of the bot, or, from a bot that was just made and has said nothing yet,
 * that of the old bot of its side: it runs in the same program, so it can do the same.
 */
async function spokesmanOf({
  store,
  viewer,
}: Pick<BotTools, "store" | "viewer">): Promise<BotReading["status"]> {
  const own = await readBotStatus(store, viewer)
  if (own !== null || viewer.botId === undefined) return own
  const side = sideOf(viewer)
  return readBotStatus(store, ownerOfBot(viewer, { id: side, side }))
}

/** What the old bot with real money trades now, and what it still holds something on. While it is off it leaves its series to others. */
export const seriesHeld = (
  { enabled, plan }: Pick<BotControl, "enabled" | "plan">,
  status: Pick<BotStatus, "positions"> | null
): string[] => [
  ...(enabled ? seriesOfPlan(plan ?? defaultPlan(), DEFAULT_SERIES) : []),
  ...(status?.positions ?? []).map(({ ticker }) => seriesOf(ticker)),
]

async function seriesOfOld({
  store,
  viewer,
}: Pick<BotTools, "store" | "viewer">): Promise<string[]> {
  const old = ownerOfBot(viewer, { id: "real", side: "real" })
  return seriesHeld(
    ...(await Promise.all([controlNow(store, old), readBotStatus(store, old)]))
  )
}

/** Refuses a plan with a series that another bot trades with real money. */
export async function mustHaveSeries(
  tools: Pick<BotTools, "store" | "viewer">,
  plan: BotPlan,
  bots: BotList | null = null
): Promise<void> {
  const { store, viewer } = tools
  if (sideOf(viewer) !== "real") return
  const list = bots ?? (await readBotList(store, viewer))?.bots
  const bot = list?.find(({ id }) => id === botIdOf(viewer))
  // Whoever cannot read the list knows of the two old bots only, and they never trade the same money.
  if (list === undefined || bot === undefined) return
  const problem = seriesProblem(
    ...([list, bot, seriesOfPlan(plan, DEFAULT_SERIES)] as const),
    viewer.botId === undefined ? {} : { real: await seriesOfOld(tools) },
    (series) => nameInSentence(marketName(series))
  )
  if (problem !== null) throw new Refused("series_taken", problem)
}

/** The commands as they stand. Throws when they cannot be read: nobody should act on a guess. */
async function controlNow(
  store: DocumentStore,
  viewer: BotOwner
): Promise<BotControl> {
  let cause: unknown
  const { control, problem } = await readBotControl(store, viewer, (error) => {
    cause = error
  })
  if (problem === "unreachable")
    throw new Error("The commands could not be read.", { cause })
  return control
}

/**
 * What the settings of the bots hold that an older version may not read, for a move of
 * all bots to it. Only the settings for real money can. When nobody can read them, no bot
 * trades by them, and that holds up no move. Throws when the store does not answer.
 */
export async function lateSettings({
  store,
  viewer,
}: Pick<BotTools, "store" | "viewer">): Promise<LateSetting[]> {
  const bots = (await readBotList(store, viewer))?.bots ?? OLD_BOTS
  const found = await Promise.all(
    withRealMoney(bots).map(async (bot) =>
      settingsInUse((await controlNow(store, ownerOfBot(viewer, bot))).money)
    )
  )
  return [...new Set(found.flat())]
}

/**
 * Why a move may not put its new strategies on duty: a bot has another plan than the one
 * that its strategy was picked for. Null when all is as it was. The new version looks
 * again at the end of the move (`assignPicks` in `apps/bot/src/release.ts`). Throws when
 * the store does not answer.
 */
export async function picksChanged(
  { store, viewer }: Pick<BotTools, "store" | "viewer">,
  { strategies, onPlan }: Pick<BotMove, "strategies" | "onPlan">
): Promise<string | null> {
  const changed = await Promise.all(
    SIDES.map(async ({ value: side }) => {
      if (strategies[side] === null || onPlan?.[side] === undefined) return []
      const bot = ownerOfBot(viewer, { id: side, side })
      const isOther = isForAnother(onPlan[side], await controlNow(store, bot))
      return isOther
        ? [side === "real" ? "the bot with real money" : "the bot on paper"]
        : []
    })
  )
  const bots = changed.flat()
  return bots.length === 0
    ? null
    : `The strategies of ${bots.join(" and of ")} have changed since this was prepared, so nothing was moved. Look at what it trades now, then decide again.`
}

/** How long a stop waits to learn whether it may sell. Storage that does not answer may not hold it up. */
const SALE_WAIT_MS = 2_000

/** What a stop may say about selling. Undefined leaves the setting as it is, also when nobody can tell where the bot trades. */
async function saleOf(
  { store, viewer }: BotTools,
  sells: boolean | undefined
): Promise<boolean | undefined> {
  if (sells === undefined) return undefined
  try {
    const status = await readBotStatus(store, viewer)
    const { control, problem } = await readBotControl(store, viewer)
    return choosesSale({
      control,
      controlProblem: problem,
      status,
      statusUnreachable: false,
    })
      ? sells
      : undefined
  } catch (error) {
    logError("reading what a stop does", error)
    return undefined
  }
}

/** An older bot takes commands with a limit that is not set for damaged ones, and stops. */
async function mustKnowOpenLimits(
  { store, viewer }: Pick<BotTools, "store" | "viewer">,
  limits: BotControl["limits"]
): Promise<void> {
  if (
    Object.values(limits).includes(null) &&
    !knowsOpenEnds(await spokesmanOf({ store, viewer }))
  )
    throw new Refused("old_bot", OLD_FOR_OPEN_ENDS)
}

/** An older bot refuses a rule that it cannot read, and ends its run over it. So it gets no such rule, and no start on one. */
function mustKnowRules(
  status: { engine?: number } | null,
  rules: readonly Rule[]
): void {
  for (const rule of rules) {
    const gap = engineGap(status, rule)
    if (gap !== null) throw new Refused("old_bot", oldForStrategy(gap))
  }
}

/** The same for all rules of a plan. An older bot also takes commands with several strategies for damaged ones, and stops. */
export function mustKnowPlan(
  status: BotStatusDetails | null,
  plan: BotPlan
): void {
  mustKnowRules(status, rulesOf(plan))
  if (plan.kind === "set" && !knowsSets(status))
    throw new Refused("old_bot", OLD_FOR_SETS)
  if (plan.kind === "set" && someGrow(plan.legs) && !knowsGrowth(status))
    throw new Refused("old_bot", OLD_FOR_GROWTH)
}

/**
 * A rule that follows every change of the market trades real money only once its pace has
 * passed its test: `strategy/pace-gate.ts`. The bot refuses it for itself too.
 */
export function mustHavePassed(side: BotSide, plan: BotPlan): void {
  const problem = side === "real" ? planPaceProblem(plan, "live") : null
  if (problem !== null) throw new Refused("bad_plan", problem)
}

/** The rule that a command names. */
async function ruleNamed(strategy: string, tools: BotTools): Promise<Rule> {
  const rule = await ruleOf(strategy, tools)
  if (rule === null)
    throw new Refused(
      "no_such_strategy",
      "This strategy is not there any more. Load the page again and choose another one."
    )
  return rule
}

/** The plan of the strategies that a command names. A rule that the bot's plan `held` holds is looked up there, and every other one by its name. */
export async function planNamed(
  sent: readonly SetLeg[],
  held: BotPlan | null,
  tools: BotTools
): Promise<BotPlan> {
  const legs = await legsFor(sent, held, (strategy) =>
    isStrategyRef(strategy) ? ruleOf(strategy, tools) : Promise.resolve(null)
  )
  if (legs === null)
    throw new Refused(
      "no_such_strategy",
      "One of these strategies is not there any more. Load the page again and choose another one."
    )
  const problem = setProblem(legs)
  if (problem !== null) throw new Refused("bad_plan", problem)
  return planOfLegs(legs)
}

/** A paper account trades paper money. A bot that is set to another place stays there. */
function mustBeOnPaper({ mode }: BotControl, what: string): void {
  if (mode !== "paper")
    throw new Refused(
      "not_paper",
      `${what} is for paper money, and this bot is set to trade with ${mode === "live" ? "real money" : MODE_WORDS[mode]}.`
    )
}

/** Changes the control document, or throws `Refused` with the reason. Returns the revision the commands then have. */
async function carryOut(
  tools: BotTools,
  command: BotCommand,
  now: number,
  onRevision?: number
): Promise<number> {
  const { store, viewer } = tools
  // Every change below asks it again, of the very document that it replaces.
  const isSame = onlyAt(onRevision)
  if (onRevision !== undefined && command.kind !== "stop")
    isSame(await controlNow(store, viewer))
  // A program from before the list never reads the commands of any other bot.
  if (viewer.botId !== undefined && command.kind !== "stop") {
    const status = await spokesmanOf(tools)
    if (!knowsList(status)) throw new Refused("old_bot", OLD_FOR_LIST)
  }
  switch (command.kind) {
    case "arm": {
      // Nobody but this page changes the mode or the plan, so they are still the same a moment later.
      const control = await controlNow(store, viewer)
      const { mode, plan } = control
      if (sideOf(viewer) === "real") {
        if (!can(viewer, "real_money"))
          throw new Refused(
            "not_allowed",
            "This account may not trade with real money."
          )
      } else if (mode === "live")
        throw new Refused(
          "not_paper",
          "This is the bot on paper, and its commands name real money. Start real money on its own side of the Bot page."
        )
      const problem = plan === null ? null : planProblem(plan)
      if (problem !== null) throw new Refused("bad_plan", problem)
      mustHavePassed(sideOf(viewer), plan ?? defaultPlan())
      await mustHaveSeries(tools, plan ?? defaultPlan())
      const status = await spokesmanOf(tools)
      const missing = noBotForReal(
        { side: sideOf(viewer), status, statusUnreachable: false },
        now
      )
      if (missing !== null) throw new Refused("no_bot", missing)
      // A bot that was assigned nothing takes the plan of its own code.
      mustKnowRules(status, plan === null ? [] : rulesOf(plan))
      const { forMs } = command
      if (
        !knowsOpenEnds(status) &&
        (forMs === null || forMs > OLD_LONGEST_ARM_MS)
      )
        throw new Refused("old_bot", OLD_FOR_OPEN_ENDS)
      // An older bot takes commands with money settings for damaged ones.
      const lost = await armBot(
        store,
        viewer,
        now,
        command.forMs,
        knowsMoney(status),
        isSame
      )
      if (lost.length > 0) throw new Refused("lost_settings", lostWords(lost))
      break
    }
    case "stop": {
      const sells = await Promise.race([
        saleOf(tools, command.sells),
        sleep(SALE_WAIT_MS, undefined, { ref: false }),
      ])
      await stopBot(store, viewer, now, sells)
      break
    }
    case "limits": {
      await mustKnowOpenLimits(tools, command.limits)
      const isSet = await setBotLimits(
        store,
        viewer,
        now,
        command.limits,
        isSame
      )
      if (!isSet) throw new Refused("paper_run", PAPER_RUN_LIMITS_FIXED)
      break
    }
    case "money": {
      const { money, limits, newAccount } = command
      const status = await spokesmanOf(tools)
      if (!knowsMoney(status)) throw new Refused("old_bot", OLD_BOT)
      // A bot from before there were shares takes commands that name one for damaged, and stays off.
      if (needsShares(money) && !knowsShares(status))
        throw new Refused("old_bot", OLD_FOR_SHARES)
      if (needsMoveCash(money) && !knowsMoveCash(status))
        throw new Refused("old_bot", OLD_FOR_MOVE_CASH)
      await mustKnowOpenLimits(tools, limits)
      if (
        !(await setBotMoney(
          store,
          viewer,
          now,
          money,
          limits,
          newAccount,
          isSame
        ))
      )
        throw new Refused(
          "not_paper",
          "These settings are not used on the demo exchange, nor for a rule that is frozen as proof."
        )
      break
    }
    case "paper_run": {
      const control = await controlNow(store, viewer)
      const status = await readBotStatus(store, viewer)
      mustBeOnPaper(control, "The paper run")
      const problem = planProblem(PAPER_RUN_PLAN)
      if (problem !== null) throw new Refused("bad_plan", problem)
      if (!keepsPaperRun({ status }))
        throw new Refused("old_bot", OLD_FOR_PAPER_RUN)
      await startPaperRun(
        store,
        viewer,
        now,
        // One that began with the lines of before is begun anew all the same.
        false,
        knowsOpenEnds(status) ? null : OLD_LONGEST_ARM_MS,
        isSame
      )
      break
    }
    case "assign": {
      const plan = planFor(await ruleNamed(command.strategy, tools))
      mustHavePassed(sideOf(viewer), plan)
      mustKnowPlan(await spokesmanOf(tools), plan)
      await mustHaveSeries(tools, plan)
      await controlNow(store, viewer)
      await assignOn(tools, now, plan, command.onPlan, isSame)
      break
    }
    case "start_over": {
      const control = await controlNow(store, viewer)
      const plan =
        "legs" in command
          ? await planNamed(command.legs, control.plan, tools)
          : planFor(await ruleNamed(command.strategy, tools))
      const problem = planProblem(plan)
      if (problem !== null) throw new Refused("bad_plan", problem)
      mustBeOnPaper(control, "A new paper account")
      const status = await spokesmanOf(tools)
      // The change holds money settings, limits that are off, and a permission without an end.
      if (!knowsMoney(status)) throw new Refused("old_bot", OLD_BOT)
      if (!knowsOpenEnds(status))
        throw new Refused("old_bot", OLD_FOR_OPEN_ENDS)
      mustKnowPlan(status, plan)
      await startOver(store, viewer, now, plan, isSame)
      break
    }
    case "assign_set": {
      const control = await controlNow(store, viewer)
      const plan = await planNamed(command.legs, control.plan, tools).catch(
        (error: unknown) => {
          // A rule that only the older plan held is not found, and that is not the reason.
          throw error instanceof Refused &&
            isForAnother(command.onPlan, control)
            ? planChanged()
            : error
        }
      )
      mustHavePassed(sideOf(viewer), plan)
      mustKnowPlan(await spokesmanOf(tools), plan)
      await mustHaveSeries(tools, plan)
      await assignOn(tools, now, plan, command.onPlan, isSame)
      break
    }
    case "kalshi_account": {
      const { subaccount } = command
      await controlNow(store, viewer)
      const own = await readBotStatus(store, viewer)
      const status = own ?? (await spokesmanOf(tools))
      if (!knowsAccounts(status)) {
        const no = withoutAccounts({ status, statusUnreachable: false })
        throw new Refused(no.reason, no.error)
      }
      const { accounts } = status
      const problem = accountProblem(
        // What the old bot holds does not bind one that was just made.
        own === null ? { ...accounts, isBound: false } : accounts,
        subaccount
      )
      if (problem !== null) throw new Refused("bad_account", problem)
      await setKalshiAccount(store, viewer, now, subaccount, isSame)
      break
    }
    case "clear": {
      const { clientId } = command
      const control = await controlNow(store, viewer)
      // Given twice, it is done already.
      if (control.clearedOrders.includes(clientId)) break
      const status = await readBotStatus(store, viewer)
      const isOpen = status?.openOrders.some((one) => one.clientId === clientId)
      if (!isOpen)
        throw new Refused(
          "no_such_order",
          "The bot's last status shows no such order, so there is nothing to clear."
        )
      const lost = lostOrders({ status, control }, now)
      if (!lost.some((one) => one.clientId === clientId))
        throw new Refused(
          "not_lost",
          "This order can still get an answer. It can be cleared once it has had none for two minutes after its last chance to trade."
        )
      await clearBotOrder(store, viewer, now, clientId, isSame)
      break
    }
    case "move": {
      const ask = { ...command, id: tools.newId() }
      const inUse = await lateSettings(tools)
      const changed = await picksChanged(tools, command)
      await changeBotRelease(store, viewer, (saved) => {
        // An answer got lost on the way, and the first try was saved.
        if (saved?.move?.id === ask.id) return null
        const problem = moveProblem(saved, ask, now, inUse)
        if (saved === null || problem !== null)
          throw new Refused("not_ready", problem ?? "")
        if (changed !== null) throw new Refused("plan_changed", changed)
        const { kind: _, ...move } = ask
        return withMove(saved, move, now)
      })
      break
    }
  }
  return (await controlNow(store, viewer)).revision
}

/**
 * Writes a command down, carries it out and writes down what came of it.
 * `body` is whatever the page sent.
 */
export async function sendCommand(
  tools: BotTools,
  body: unknown,
  by?: Giver | AgentGiver
): Promise<Answer<CommandAnswer>> {
  const { viewer, store } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const command = parseCommand(body, sideOf(viewer))
  if ("ok" in command) return command
  const onRevision =
    command.kind === "stop" ? undefined : fieldsIn(body).onRevision
  if (!isRevision(onRevision)) return BAD_REQUEST
  // The bot's program runs only what is in use, so nothing would come of the command.
  if (tools.isAway && !TAKES_RISK_AWAY[command.kind])
    return no(409, "bad_bot", PUT_AWAY_BOT)
  const unserved = serverProblem(viewer)
  if (unserved && !TAKES_RISK_AWAY[command.kind]) return unserved
  if (store.kind === "memory") return NO_FILE_STORAGE
  const now = tools.now()
  const entry: CommandEntry = {
    id: tools.newId(),
    ts: now,
    userId: viewer.userId,
    ...givenFields(by, viewer.userId),
    command,
    outcome: null,
  }

  const written = await recordCommand(store, viewer, entry).catch(
    (error: unknown) => {
      logError("writing a command down", error)
      return { state: "unreachable" } as const
    }
  )
  const logged = written.state === "saved"
  if (!logged && !TAKES_RISK_AWAY[command.kind])
    return no(
      written.state === "damaged" ? 409 : 503,
      "not_written_down",
      written.state === "damaged"
        ? `The list of commands cannot be read, so this command could not be written down and was not carried out. Look at "${written.name}" in file storage and repair it, or move it away.`
        : "The command could not be written to the list of commands, so it was not carried out. Try again in a moment."
    )

  let outcome: CommandOutcome
  let refusal: Answer<never> | null = null
  try {
    const revision = await carryOut(tools, command, now, onRevision)
    outcome = { kind: "done", ts: tools.now(), revision }
  } catch (error) {
    if (error instanceof Refused) {
      outcome = { kind: "refused", ts: tools.now(), problem: error.problem }
      refusal = no(
        error.reason === "not_allowed" ? 403 : 409,
        error.reason,
        error.problem
      )
    } else {
      logError(`carrying out the command "${command.kind}"`, error)
      outcome = { kind: "failed", ts: tools.now() }
      refusal = no(
        503,
        "unreachable",
        "File storage did not take the command. It may or may not have arrived: look at the status before you give it again."
      )
    }
  }
  // Without this line the list still has the command, as one whose outcome is not known.
  if (logged)
    await recordOutcome(store, viewer, entry, outcome).catch((error: unknown) =>
      logError("writing down what came of a command", error)
    )
  if (refusal) {
    if (refusal.ok || refusal.refusal.reason !== "plan_changed") return refusal
    const read = await readBot(tools)
    // Commands that could not be read say "no plan", and no page may show that as what the bot trades.
    return read.ok && isReadable(read.value)
      ? { ...refusal, refusal: { ...refusal.refusal, botNow: read.value } }
      : refusal
  }

  const [reading, commands] = await Promise.all([
    readBot(tools),
    listCommands(tools),
  ])
  if (!reading.ok) return UNREACHABLE
  return yes({
    entry: { ...entry, outcome },
    logged,
    reading: reading.value,
    commands,
  })
}
