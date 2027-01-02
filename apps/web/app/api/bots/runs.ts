/**
 * What runs made, trade by trade, and how that compares with the tests: for the list of
 * bots, for one run, and for every run of a strategy version. Only reads.
 *
 * A run is counted from its fills and the results of the markets, never from the bot's own
 * sums, so a run that was cut off and one of a bot that was put away are right as well.
 */
import type { SignalEntry } from "@ktrader/core"
import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { legsOf, seriesOfPlan } from "@ktrader/core/plan-legs"
import { activityOf } from "@ktrader/core/records/activity"
import {
  type LedgerTotals,
  ledgerTotals,
  type LedgerTrade,
  runLedger,
} from "@ktrader/core/records/run-ledger"
import {
  type AgainstTest,
  againstTest,
  type TestedPart,
} from "@ktrader/core/strategy/against-test"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import {
  type NothingProjected,
  type ProjectedMonths,
  projectedMonths,
  type RunSpan,
} from "@ktrader/core/strategy/projected-months"
import {
  botIdOf,
  type BotRun,
  can,
  type Db,
  getRun,
  listEveryRun,
  listRunFills,
  listRuns,
  notedPayouts,
  ownerOfBot,
  readBotList,
  readBotStatus,
  readRunSignals,
} from "@ktrader/db"
import { seriesOf } from "@ktrader/kalshi/coins"
import {
  type ContractChoice,
  EVERY_CONTRACT,
  isChosen,
  isEveryContract,
} from "@ktrader/kalshi/contract-choice"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { strikeInTicker } from "@ktrader/kalshi/tickers"
import { readVersionTests, testedParts } from "@ktrader/live/version-tests"

import { logError } from "../../../server/log"
import type { RefusalReason } from "../../bot/api"
import { sideOf } from "../../bot/side"
import { strategyName } from "../../bot/words"
import type {
  RunLedger,
  RunLine,
  RunPart,
  RunTotals,
  VersionRuns,
} from "../../bots/api"
import { marketName } from "../../strategies/markets"
import { isStrategyRef, ruleOf } from "../../strategies/names"
import type { Answer, BotTools } from "../bot/service"

/** Runs of one bot in its list. */
const NEWEST_RUNS = 20

const refused = (
  status: number,
  reason: RefusalReason,
  error: string
): Answer<never> => ({ ok: false, status, refusal: { reason, error } })
export const NOT_ALLOWED = refused(
  403,
  "not_allowed",
  "This account may not use the bot."
)
export const NO_DATABASE =
  "No database is connected, so there is no history of the runs."
export const DATABASE_DOWN =
  "The database did not answer, so the runs are missing. Try again in a moment."

/** Says in the log what could not be read, and goes on without it. */
const without =
  <T>(doing: string, instead: T) =>
  (error: unknown): T => {
    logError(doing, error)
    return instead
  }

interface PartOfRun extends TestedPart {
  /** `bodyHash` of its rule. */
  hash: string
}

interface RunRecords {
  tradesOf: (run: BotRun, signals?: readonly SignalEntry[]) => LedgerTrade[]
  /** Every strategy of the run on every series that it trades. */
  partsOf: (run: BotRun) => PartOfRun[]
  /** @param trades and `parts`: all of the run, or those of some of its strategies. */
  lineOf: (
    run: BotRun,
    trades: readonly LedgerTrade[],
    parts: readonly TestedPart[]
  ) => RunLine & { against: AgainstTest | null }
  /** All of the run month by month, beside what its tests had projected. Null when the tests could not be read. `parts`: all of the run, or those of some contracts. */
  monthsOf: (
    run: BotRun,
    trades: readonly LedgerTrade[],
    parts?: readonly TestedPart[]
  ) => ProjectedMonths | NothingProjected | null
}

type Reads = Pick<BotTools, "store" | "viewer" | "caller" | "now">

/**
 * When each run traded, also one that nobody ended. A later run of its bot began after it. The
 * newest one goes on, or it was cut off, and then the bot's last sign of life was its end.
 *
 * @param among Every run that can be the later one, also those that nobody asked about.
 */
export async function lastSigns(
  { store, viewer, now }: Reads,
  runs: readonly BotRun[],
  among: readonly BotRun[]
): Promise<(run: BotRun) => RunSpan> {
  const after = (run: BotRun): number | undefined =>
    among
      .filter(
        (one) =>
          botOfRun(one) === botOfRun(run) && one.startedTs > run.startedTs
      )
      .map(({ startedTs }) => startedTs)
      .sort((a, b) => a - b)[0]
  const signs = new Map<string, number>()
  await Promise.all(
    runs.map(async (run) => {
      if (run.endedTs !== null || after(run) !== undefined) return
      const side = run.mode === "live" ? "real" : "paper"
      const bot = ownerOfBot(viewer, { id: botOfRun(run), side })
      const status = await readBotStatus(store, bot).catch(
        without("reading when a bot was last heard", null)
      )
      signs.set(run.id, status?.heartbeatTs ?? now())
    })
  )
  return (run) => {
    const ended = run.endedTs ?? after(run)
    return {
      startedTs: run.startedTs,
      untilTs: Math.max(run.startedTs, ended ?? signs.get(run.id) ?? now()),
      ...{ isOn: ended === undefined, now: now() },
    }
  }
}

/**
 * Everything about these runs, in one question to the database and one read of each test.
 *
 * @param among See `lastSigns`. Left out, no run of these bots lies between two of `runs`.
 */
async function recordsOf(
  reads: Reads,
  db: Db,
  runs: readonly BotRun[],
  among = runs
): Promise<RunRecords> {
  const { store, viewer, caller } = reads
  const [fills, testOn, spanOf] = await Promise.all([
    // Without the payouts that wait outside the database, a few trades stay open for longer.
    notedPayouts(store)
      .catch(without("reading what markets paid", undefined))
      .then((noted) => listRunFills(db, viewer, runs, noted)),
    readVersionTests(
      store,
      viewer,
      runs.flatMap(({ plan }) => seriesOfPlan(plan, DEFAULT_SERIES)),
      caller
    ).catch(without("reading the tests of the strategies", null)),
    lastSigns(reads, runs, among),
  ])
  const partsOf: RunRecords["partsOf"] = ({ plan }) => {
    const hashes = new Map(
      legsOf(plan, DEFAULT_SERIES).map(({ id, rule }) => [id, bodyHash(rule)])
    )
    return testedParts(plan, testOn ?? (() => null)).map((part) => ({
      ...part,
      hash: hashes.get(part.leg) ?? "",
    }))
  }
  return {
    tradesOf: ({ id }, signals = []) => {
      const own = fills.of(id)
      // A market that has not ended has no strike in the database. An hourly level says it in its ticker.
      const strikes = new Map(fills.strikes)
      for (const { ticker } of own) {
        const told = strikes.has(ticker) ? null : strikeInTicker(ticker)
        if (told) strikes.set(ticker, told)
      }
      return runLedger({
        runId: id,
        fills: own,
        plans: fills.plans,
        signals,
        results: fills.results,
        strikes,
      })
    },
    partsOf,
    lineOf: (run, trades, parts) => ({
      id: run.id,
      bot: botOfRun(run),
      mode: run.mode,
      startedTs: run.startedTs,
      endedTs: run.endedTs,
      stopReason: run.stopReason,
      totals: totalsOf(trades),
      against: testOn && againstTest(parts, trades, seriesOf, spanOf(run)),
    }),
    monthsOf: (run, trades, parts = partsOf(run)) =>
      testOn && projectedMonths(parts, trades, seriesOf, spanOf(run)),
  }
}

/** A list has no room for the curve. */
function totalsOf(trades: readonly LedgerTrade[]): RunTotals {
  const totals: Partial<LedgerTotals> & RunTotals = ledgerTotals(trades)
  delete totals.curve
  return totals
}

/** The trades of one strategy on one series. */
const tradesOfPart = (
  trades: readonly LedgerTrade[],
  { leg, series }: Pick<TestedPart, "leg" | "series">
): LedgerTrade[] =>
  trades.filter((one) => one.leg === leg && seriesOf(one.ticker) === series)

/** A line for each of these runs, as the lists show them. */
export async function runLines(
  reads: Reads,
  db: Db,
  runs: readonly BotRun[]
): Promise<Map<string, RunLine>> {
  const { tradesOf, partsOf, lineOf } = await recordsOf(reads, db, runs)
  return new Map(
    runs.map((run) => [run.id, lineOf(run, tradesOf(run), partsOf(run))])
  )
}

/** Runs `work` with the database, or says why that is not possible. */
export async function withDatabase<T>(
  { openDb }: Pick<BotTools, "openDb">,
  work: (db: Db) => Promise<Answer<T>>
): Promise<Answer<T>> {
  try {
    const db = await openDb()
    return db ? await work(db) : refused(503, "no_database", NO_DATABASE)
  } catch (error) {
    logError("reading the runs", error)
    return refused(503, "unreachable", DATABASE_DOWN)
  }
}

/** The bot as the list has it. A list that does not answer leaves its id for a name. */
async function listedBot({ store, viewer }: Reads): Promise<ListedBot> {
  const id = botIdOf(viewer)
  const list = await readBotList(store, viewer).catch(
    without("reading the list of bots", null)
  )
  return (
    [...(list?.bots ?? []), ...OLD_BOTS].find((bot) => bot.id === id) ?? {
      id,
      name: id,
      side: sideOf(viewer),
      series: null,
      share: null,
      version: null,
      createdTs: 0,
      archivedTs: null,
    }
  )
}

/**
 * One run of a bot with every trade, and the runs before it.
 *
 * @param run Null for the newest.
 * @param choice Which contracts the trades, the sums, the runs and the tests are about.
 */
export async function readRunLedger(
  tools: BotTools,
  run: string | null,
  choice: ContractChoice = EVERY_CONTRACT
): Promise<Answer<RunLedger>> {
  const { viewer, store } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  return withDatabase<RunLedger>(tools, async (db) => {
    const [bot, { rows }] = await Promise.all([
      listedBot(tools),
      listRuns(db, viewer, { limit: NEWEST_RUNS, botId: botIdOf(viewer) }),
    ])
    const asked =
      run === null
        ? (rows[0] ?? null)
        : (rows.find(({ id }) => id === run) ?? (await getRun(db, viewer, run)))
    if (run !== null && (asked === null || botOfRun(asked) !== botIdOf(viewer)))
      return refused(404, "no_such_run", "This bot has no run with this id.")
    const all = asked === null || rows.includes(asked) ? rows : [...rows, asked]
    // Between the newest runs and an older one can be more, and one of them says when it ended.
    const among =
      all === rows || asked?.endedTs !== null
        ? all
        : await listEveryRun(db, viewer, { botId: botIdOf(viewer) })
    const status = readBotStatus(store, viewer)
    const [records, signals, tally] = await Promise.all([
      recordsOf(tools, db, all, among),
      asked === null
        ? []
        : status
            .then((said) =>
              readRunSignals(store, viewer, asked, said?.signals.seq ?? 0)
            )
            .catch(without("reading the signals of a run", null)),
      // The bot keeps the counts of its newest run alone.
      status
        .then((said) =>
          said !== null && said.runId === asked?.id
            ? (said.counts?.run ?? null)
            : null
        )
        .catch(without("reading what a run was counted as", null)),
    ])
    const { tradesOf, partsOf, lineOf, monthsOf } = records
    const chosenTrades = (trades: LedgerTrade[]) =>
      trades.filter(({ ticker }) => isChosen(choice, ticker))
    const chosenParts = (one: BotRun) =>
      partsOf(one).filter(({ series }) => isChosen(choice, series))
    // No test says anything about contracts that a run has no strategy for.
    const isOutside = (one: BotRun) =>
      !isEveryContract(choice) && chosenParts(one).length === 0
    const lineOfRun = (
      one: BotRun,
      seen: readonly SignalEntry[] = []
    ): RunLine => {
      const line = lineOf(
        one,
        chosenTrades(tradesOf(one, seen)),
        chosenParts(one)
      )
      return isOutside(one) ? { ...line, against: "no_strategy" } : line
    }
    if (asked === null)
      return { ok: true, value: { now: tools.now(), bot, runs: [], run: null } }
    const whole = tradesOf(asked, signals ?? [])
    const trades = chosenTrades(whole)
    const tested = chosenParts(asked)
    const series = new Set(
      all.flatMap((one) => [
        ...partsOf(one).map((part) => part.series),
        ...tradesOf(one).map(({ ticker }) => seriesOf(ticker)),
      ])
    )
    const parts = tested.map((part): RunPart => {
      const own = tradesOfPart(trades, part)
      const { totals, against } = lineOf(asked, own, [part])
      const { rule } =
        legsOf(asked.plan, DEFAULT_SERIES).find(({ id }) => id === part.leg) ??
        {}
      return {
        leg: part.leg,
        hash: part.hash,
        strategy: strategyName(part.hash),
        contracts: marketName(part.series, rule),
        series: part.series,
        totals,
        against,
      }
    })
    return {
      ok: true,
      value: {
        now: tools.now(),
        bot,
        series: [...series].sort(),
        runs: rows.map((one) => lineOfRun(one)),
        run: {
          ...lineOfRun(asked, signals ?? []),
          trades,
          curve: ledgerTotals(trades).curve,
          parts,
          months: isOutside(asked) ? null : monthsOf(asked, trades, tested),
          every: totalsOf(whole),
          knowsEdges: signals !== null,
          did: isEveryContract(choice) ? activityOf(tally, whole) : null,
        },
      },
    }
  })
}

/** Every run that a strategy took part in, newest first, with its own trades only. `ref` is a name of `app/strategies/names.ts`. */
export async function readVersionRuns(
  tools: BotTools,
  ref: string
): Promise<Answer<VersionRuns>> {
  const { viewer, store } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  return withDatabase<VersionRuns>(tools, async (db) => {
    const rule = isStrategyRef(ref) ? await ruleOf(ref, tools) : null
    if (rule === null)
      return refused(
        404,
        "no_such_strategy",
        "There is no strategy with this name."
      )
    const hash = bodyHash(rule)
    const [list, every] = await Promise.all([
      readBotList(store, viewer).catch(
        without("reading the list of bots", null)
      ),
      listEveryRun(db, viewer),
    ])
    const names = new Map(
      [...OLD_BOTS, ...(list?.bots ?? [])].map(({ id, name }) => [id, name])
    )
    const runs = every.filter(({ plan }) =>
      legsOf(plan, DEFAULT_SERIES).some(({ rule }) => bodyHash(rule) === hash)
    )
    const { tradesOf, partsOf, lineOf } = await recordsOf(
      tools,
      db,
      runs,
      every
    )
    return {
      ok: true,
      value: {
        now: tools.now(),
        runs: runs.map((run) => {
          const parts = partsOf(run).filter((part) => part.hash === hash)
          const all = tradesOf(run)
          const own = all.filter((trade) =>
            parts.some((part) => tradesOfPart([trade], part).length > 0)
          )
          const line = lineOf(run, own, parts)
          return {
            ...line,
            botName: names.get(line.bot) ?? line.bot,
            contracts: parts
              .map(({ series }) => marketName(series, rule))
              .join(", "),
          }
        }),
      },
    }
  })
}
