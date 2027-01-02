/**
 * The server's side of the Backtest page: what there is to test on, who may
 * load which day, and the count of runs.
 *
 * Two things are decided here and nowhere else:
 *
 * - **What is locked.** `isLocked` says so from the dataset's own `lockedFrom`,
 *   which the history job writes. No clock is asked, neither the page's nor this
 *   server's, so moving one opens nothing. A locked day leaves the server only for
 *   the one look of a committed rule, and only while that look is under way.
 * - **How many runs there were.** A run is written into the record before its
 *   first day is handed out. Whether its page ever reports back does not matter.
 *
 * The open days are those of the dataset and the ones from before it began
 * (`jobs/kept-days.ts` in packages/live). What is sealed for an agent is a third thing, and
 * `backtestHistory` leaves it out. A look at the locked weeks, and the name that a
 * rule's one look goes by, know the dataset alone: older days that come in must not give a
 * rule a second look.
 *
 * Every function answers with a value or a refusal in plain words. None throws
 * for missing storage.
 */
import type { IgnoredInput, Rule, RuleMarket } from "@ktrader/core"
import type { BookOffers } from "@ktrader/core/account"
import { contractKind } from "@ktrader/core/rule"
import { parseRule, ruleHash } from "@ktrader/core/rules/schema"
import { backtestHash } from "@ktrader/core/rules/trade-hash"
import type {
  DatasetManifest,
  DatasetShard,
  Db,
  DocumentStore,
  SavedRule,
  Viewer,
} from "@ktrader/db"
import {
  can,
  commitRule,
  isLocked,
  listRules,
  listTrials,
  recordTrial,
  saveRule,
} from "@ktrader/db"
import {
  type Check,
  isCount,
  isId,
  isMoment,
  isText,
  oneOf,
  orMissing,
  shape,
} from "@ktrader/db/check"
import { lockedFromAt } from "@ktrader/live/jobs/history"
import { readOffers } from "@ktrader/live/book-offers"
import { isRunMoney, isStats, isVerdict } from "@ktrader/live/result-checks"
import {
  backtestHistory,
  type SealedDays,
} from "@ktrader/live/jobs/backtest-history"
import { type WholeDataset } from "@ktrader/live/jobs/kept-days"
import { type Caller, SEALED_WORDS } from "@ktrader/live/jobs/seal"

import type {
  BacktestSetup,
  CommitAnswer,
  DatasetView,
  DayView,
  EmptyDayView,
  EndReport,
  FinishAnswer,
  Refusal,
  RefusalReason,
  RunTicket,
  RunView,
  SavedRuleView,
} from "../api"
import { missingIn } from "../calendar"
import { missingEventsOf } from "../missing"
import {
  isReaction,
  readRecord,
  recordEnd,
  recordName,
  recordStart,
  tries,
} from "./record"
import type { RunRecord } from "./record"
import { readDeletedStrategies } from "../../../app/strategies/deleted"
import { logError } from "../../../server/log"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/**
 * How long the days of a locked look can be loaded after it started. Long enough
 * for a slow line to finish and to try a dropped download again, and short enough
 * that the look is over when the page has been left.
 */
export const LOOK_MS = 15 * MINUTE
/** How many of the newest runs the page is given. The count covers all of them. */
const NEWEST_RUNS = 30
const LONGEST_NAME = 80
const LONGEST_PROBLEM = 500

export interface BacktestTools {
  store: DocumentStore
  /** The database, or null when none is connected. Rejects when it cannot be reached. */
  database: () => Promise<Db | null>
  viewer: Viewer
  /** An agent gets no sealed day (`@ktrader/live/jobs/seal`), neither in a list nor in a run. */
  caller: Caller
  /** The server's clock. It stamps the record. It never decides what is locked. */
  now: () => number
  /** A new id for a run. */
  newId: () => string
}

export type Answer<T> =
  { ok: true; value: T } | { ok: false; status: number; refusal: Refusal }

const yes = <T>(value: T): Answer<T> => ({ ok: true, value })
const no = (
  status: number,
  reason: RefusalReason,
  error: string
): Answer<never> => ({
  ok: false,
  status,
  refusal: { reason, error },
})

const NOT_ALLOWED = no(
  403,
  "not_allowed",
  "This account may not run backtests."
)
const NO_FILE_STORAGE = no(
  503,
  "no_file_storage",
  "There is no file storage, so there is no data to test on. Set DOCUMENTS_BUCKET on the server and restart it."
)
const NO_DATABASE = no(
  503,
  "no_database",
  "There is no database, and a committed rule is kept there. Set DATABASE_URL on the server and restart it."
)
const UNREACHABLE = no(
  503,
  "unreachable",
  "The database did not answer. Try again in a moment."
)
const NO_DATASET = no(
  404,
  "no_dataset",
  "This data is not there any more. Load the page again."
)
const damagedRecord = (viewer: Viewer, datasetId: string): Answer<never> =>
  no(
    409,
    "damaged_record",
    `The record of earlier runs cannot be read, so a new run could not be counted. Look at "${recordName(viewer, datasetId)}" in file storage and repair it, or remove it to start the count again.`
  )

const MARKETS: Record<RuleMarket, string> = {
  updown: "the 15-minute markets",
  above: "the hourly levels",
  range: "the hourly ranges",
  ladder: "the hourly levels",
}

const dayName = (ts: number): string => new Date(ts).toISOString().slice(0, 10)

const dayOf =
  ({ info }: DatasetManifest) =>
  (shard: DatasetShard): DayView => ({
    name: shard.name,
    // A day's last market closes at its last midnight, which already carries the next day's date.
    day: dayName(shard.to - 1),
    from: shard.from,
    to: shard.to,
    markets: shard.markets,
    bytes: shard.bytes,
    locked: isLocked(info, shard),
    missingEvents: shard.missingEvents,
    events: shard.events,
  })

const emptyDaysOf = ({
  info,
  emptyDays = [],
}: DatasetManifest): EmptyDayView[] =>
  emptyDays.map(({ from, to, missingEvents }) => ({
    day: dayName(from),
    to,
    missingEvents,
    locked: isLocked(info, { to }),
  }))

/**
 * The day on which the history job moves the lock on and the oldest locked week
 * opens: a Monday. The job decides how many weeks are locked, so it is asked.
 */
export function opensAt(lockedFrom: number): number {
  const day = Math.floor(lockedFrom / DAY) * DAY
  for (let days = 1; days <= 3_660; days++)
    if (lockedFromAt(day + days * DAY) > lockedFrom) return day + days * DAY
  return lockedFrom
}

/** By the dataset's own days, never by the earlier ones. */
const ignoredIn = (own: DatasetManifest): IgnoredInput[] =>
  missingIn(own.shards.map(dayOf(own)))

/** One name for all rules that make the same trades on these days. A rule's one look goes by it. */
const namesOn = (
  missing: readonly IgnoredInput[]
): ((rule: Rule) => string) => {
  return (rule) => backtestHash(rule, missing)
}

/** Whether the database knows of a look at the locked weeks by a rule with this name. */
async function hasLooked(
  db: Db,
  viewer: Viewer,
  datasetId: string,
  name: string,
  nameOf: (rule: Rule) => string
): Promise<boolean> {
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof listTrials>> = await listTrials(
      db,
      viewer,
      { cursor, datasetId, limit: 500 }
    )
    if (page.rows.some(({ locked, rule }) => locked && nameOf(rule) === name))
      return true
    cursor = page.next
  } while (cursor !== null)
  return false
}

function datasetView(
  {
    manifest,
    whole,
    isComplete,
    through,
    sealedDays = [],
  }: WholeDataset & { sealedDays?: SealedDays },
  record: RunRecord | "damaged"
): DatasetView {
  const days = whole.shards.map(dayOf(whole))
  const runs = record === "damaged" ? [] : record.runs
  const counted = tries(runs)
  const ignored = ignoredIn(manifest)
  const nameOf = namesOn(ignored)
  return {
    info: whole.info,
    days,
    isComplete,
    ignored,
    emptyDays: emptyDaysOf(whole),
    ...(sealedDays.length > 0 && {
      sealedDays: sealedDays.map((to) => dayName(to - 1)),
    }),
    opensTs: days.some(({ locked }) => locked)
      ? opensAt(manifest.info.lockedFrom)
      : null,
    through,
    tries: counted.length,
    runs: counted.slice(-NEWEST_RUNS).reverse(),
    tested: [
      ...new Set(
        runs
          .filter(({ locked, end }) => !locked && end?.kind === "result")
          .map(({ rule }) => nameOf(rule))
      ),
    ],
    looks: runs.filter(({ locked }) => locked).reverse(),
    damaged: record === "damaged",
  }
}

const ruleView = ({
  id,
  name,
  rule,
  ruleHash,
  updatedTs,
  committedTs,
}: SavedRule): SavedRuleView => ({
  id,
  name,
  rule,
  ruleHash,
  updatedTs,
  committedTs,
})

/** Everything the page needs before a run. Says what is missing instead of failing. */
export async function readSetup(tools: BacktestTools): Promise<BacktestSetup> {
  const { store, viewer } = tools
  const setup: BacktestSetup = {
    missing: [],
    problems: [],
    datasets: [],
    rules: [],
    gone: [],
  }
  if (store.kind === "memory") setup.missing.push("file_storage")
  else
    try {
      const readings = await backtestHistory(store, tools.caller).datasets()
      const views = await Promise.all(
        readings.map(async (reading) =>
          datasetView(
            reading,
            await readRecord(store, viewer, reading.manifest.info.id)
          )
        )
      )
      // In the reader's order: Bitcoin's datasets first, then the other coins. The page opens on the first.
      setup.datasets = views
    } catch (error) {
      logError("reading the data for backtests", error)
      setup.problems.push(
        "The data for backtests could not be read from file storage. Load the page again in a moment."
      )
    }
  try {
    const deleted = await readDeletedStrategies(store, viewer)
    setup.gone = deleted.map(({ hash }) => hash)
  } catch (error) {
    // The form then offers them too, which harms nothing.
    logError("reading which strategies were deleted", error)
  }
  try {
    const db = await tools.database()
    if (!db) setup.missing.push("database")
    else setup.rules = (await listRules(db, viewer)).map(ruleView)
  } catch (error) {
    logError("reading the saved rules", error)
    setup.problems.push(
      "The database did not answer, so saved rules are not shown. Load the page again in a moment."
    )
  }
  return setup
}

interface OpenStart {
  datasetId: string
  locked: false
  rule: unknown
  reaction: RunView["reaction"]
  from: number
  to: number
}
interface LockedStart {
  datasetId: string
  locked: true
  ruleId: string
  reaction: RunView["reaction"]
}

const isFalse: Check<false> = (value): value is false => value === false
const isTrue: Check<true> = (value): value is true => value === true
const isAnything: Check<unknown> = (value): value is unknown =>
  value !== undefined
const isOpenStart = shape<OpenStart>({
  datasetId: isId,
  locked: isFalse,
  rule: isAnything,
  reaction: isReaction,
  from: isMoment,
  to: isMoment,
})
const isLockedStart = shape<LockedStart>({
  datasetId: isId,
  locked: isTrue,
  ruleId: isId,
  reaction: isReaction,
})

const ALREADY_LOOKED = no(
  409,
  "already_looked",
  "This rule has had its look at the locked weeks. A rule gets one, whatever came of it."
)

/** Null when the data holds the contracts that this rule buys. */
const wrongMarket = (
  { market }: Rule,
  { info }: DatasetManifest
): Answer<never> | null =>
  contractKind(market) === info.kind
    ? null
    : no(
        409,
        "wrong_market",
        `This rule is for ${MARKETS[market]}, and this data holds other contracts. Pick the data that goes with the rule.`
      )

const BAD_START = no(
  400,
  "bad_request",
  "The server could not read this request. Load the page again and start the run once more."
)

/** What order books offered, without the looks of runs that were deleted by now. */
export const offersFor = ({
  store,
  viewer,
  database,
}: BacktestTools): Promise<BookOffers> =>
  readOffers(store, viewer, database).catch((error: unknown) => {
    // Nobody can say which runs of the bot were deleted, so none of their looks count. The result says so.
    logError("reading what order books offered", error)
    return {}
  })

/**
 * Counts a run and says what it may load. `body` is whatever the page sent: it
 * names a rule and days, and has no say in what is locked.
 *
 * @param isOnServer Whether the server runs it and keeps what it came to.
 */
export async function startRun(
  tools: BacktestTools,
  body: unknown,
  isOnServer = false
): Promise<Answer<RunTicket>> {
  const { store, viewer } = tools
  if (!can(viewer, "backtest")) return NOT_ALLOWED
  const request = isLockedStart(body) ? body : isOpenStart(body) ? body : null
  if (!request) return BAD_START
  if (store.kind === "memory") return NO_FILE_STORAGE
  const history = await backtestHistory(store, tools.caller).dataset(
    request.datasetId
  )
  if (!history) return NO_DATASET
  const { own, whole, sealedDays } = history
  // Before the look is counted, so that the rule still has it once the seal is lifted.
  if (request.locked && sealedDays.length > 0)
    return no(
      403,
      "sealed",
      `The look at the locked weeks waits, and this rule keeps it. ${SEALED_WORDS}`
    )
  const manifest = request.locked ? own : whole
  const { info } = manifest
  const days = manifest.shards.map(dayOf(manifest))
  const emptyDays = emptyDaysOf(manifest)
  const open = days.filter(({ locked }) => !locked)
  const nameOf = namesOn(ignoredIn(own))

  let run: RunView
  let load: DayView[]
  if (request.locked) {
    let db: Db | null
    try {
      db = await tools.database()
    } catch (error) {
      logError("connecting to the database", error)
      return UNREACHABLE
    }
    if (!db) return NO_DATABASE
    const saved = (await listRules(db, viewer)).find(
      ({ id }) => id === request.ruleId
    )
    if (!saved)
      return no(
        404,
        "not_saved",
        "This rule is not saved. Commit it first, then ask for its look at the locked weeks."
      )
    // Committed means before this look, by the one clock that stamped both.
    if (saved.committedTs === null || saved.committedTs > tools.now())
      return no(
        409,
        "not_committed",
        "This rule is not committed. Commit it first: after that it cannot be changed, and it gets one look at the locked weeks."
      )
    const wrong = wrongMarket(saved.rule, manifest)
    if (wrong) return wrong
    const locked = days.filter((day) => day.locked)
    if (locked.length === 0)
      return no(
        409,
        "nothing_locked",
        "This data has no locked weeks yet. They come with the newest days."
      )
    if (await hasLooked(db, viewer, info.id, nameOf(saved.rule), nameOf))
      return ALREADY_LOOKED
    run = {
      id: tools.newId(),
      ts: tools.now(),
      datasetVersion: info.version,
      // The record gets the rule as it was stored, and this is the hash of that.
      ruleHash: saved.ruleHash,
      rule: saved.rule,
      reaction: request.reaction,
      locked: true,
      from: info.lockedFrom,
      to: info.to,
      missing: missingEventsOf(
        locked,
        emptyDays.filter((day) => day.locked)
      ),
      end: null,
    }
    load = days
  } else {
    const parsed = parseRule(request.rule)
    if (!parsed.ok)
      return no(
        400,
        "bad_request",
        `This rule cannot run. ${parsed.problems[0]?.message ?? "It is not a valid rule."}`
      )
    const { rule } = parsed
    const wrong = wrongMarket(rule, manifest)
    if (wrong) return wrong
    const { from, to } = request
    const isAsked = (day: { to: number }): boolean =>
      day.to > from && day.to <= to
    load = open.filter(isAsked)
    if (load.length === 0)
      return no(
        409,
        "no_days",
        open.length === 0
          ? "This data has no open days yet. The newest weeks are locked."
          : `No open day lies between these dates. The open days are ${open[0]?.day} to ${open.at(-1)?.day}.`
      )
    run = {
      id: tools.newId(),
      ts: tools.now(),
      datasetVersion: info.version,
      ruleHash: ruleHash(rule),
      rule,
      reaction: request.reaction,
      locked: false,
      from,
      to,
      missing: missingEventsOf(
        load,
        emptyDays.filter((day) => !day.locked && isAsked(day))
      ),
      end: null,
    }
  }

  if (isOnServer) run = { ...run, onServer: true }
  const started = await recordStart(store, viewer, info.id, run, nameOf)
  if (started === "damaged") return damagedRecord(viewer, info.id)
  if (started === "already_looked") return ALREADY_LOOKED
  if (started === "not_tried")
    return no(
      409,
      "not_tried",
      "Run this rule on the open days first. Its look at the locked weeks cannot be repeated, so it should be known to work on this data."
    )
  return yes({
    run,
    tried: started.tried,
    dataset: {
      id: info.id,
      title: info.title,
      version: info.version,
      lockedFrom: info.lockedFrom,
      from: info.from,
      to: info.to,
    },
    days: load,
    offers: await offersFor(tools),
  })
}

const LOCKED_DAY = no(
  403,
  "locked",
  "This day is locked. A committed rule may look at the locked weeks once, and only while that run is under way."
)
const DATA_CHANGED = no(
  409,
  "data_changed",
  "The data changed while the run was loading it. Start the run again."
)

/** One day of markets, packed. A locked day only for the locked run that is under way. */
export async function readDay(
  tools: BacktestTools,
  datasetId: string,
  name: string,
  runId: string | null
): Promise<Answer<{ body: Uint8Array; locked: boolean }>> {
  const { store, viewer } = tools
  if (!can(viewer, "backtest")) return NOT_ALLOWED
  if (store.kind === "memory") return NO_FILE_STORAGE
  if (!isId(datasetId) || !isId(name)) return DATA_CHANGED
  const history = backtestHistory(store, tools.caller)
  const manifest = (await history.dataset(datasetId))?.whole
  if (!manifest) return NO_DATASET
  const shard = manifest.shards.find((one) => one.name === name)
  if (!shard) return DATA_CHANGED
  const locked = isLocked(manifest.info, shard)
  if (locked) {
    const record = await readRecord(store, viewer, datasetId)
    if (record === "damaged") return damagedRecord(viewer, datasetId)
    const run = record.runs.find((one) => one.id === runId)
    const age = run ? tools.now() - run.ts : -1
    // A look that has reported back is over, and so is one from another time.
    if (!run?.locked || run.end !== null || age < 0 || age > LOOK_MS)
      return LOCKED_DAY
  }
  const body = await history.day(manifest, shard)
  return body ? yes({ body, locked }) : DATA_CHANGED
}

const isResultReport = shape<Extract<EndReport, { kind: "result" }>>({
  kind: oneOf({ result: true }),
  stats: isStats,
  verdict: isVerdict,
  account: orMissing(isRunMoney),
  scoring: orMissing(isCount),
})
const isProblemReport = shape<Extract<EndReport, { kind: "problem" }>>({
  kind: oneOf({ problem: true }),
  problem: isText,
})
const isFinish = shape<{ datasetId: string; end: unknown }>({
  datasetId: isId,
  end: isAnything,
})

/**
 * Writes down how a run ended and answers with the dataset's record. The first
 * report stands. A result also goes into the `trials` table when there is a
 * database: the record above stays the one that counts.
 */
export async function finishRun(
  tools: BacktestTools,
  runId: string,
  body: unknown
): Promise<Answer<FinishAnswer>> {
  const { store, viewer } = tools
  if (!can(viewer, "backtest")) return NOT_ALLOWED
  const end = isFinish(body)
    ? isResultReport(body.end)
      ? {
          kind: body.end.kind,
          stats: body.end.stats,
          verdict: body.end.verdict,
          ...(body.end.scoring !== undefined && {
            scoring: body.end.scoring,
          }),
          ...(body.end.account && {
            account: {
              start: body.end.account.start,
              end: body.end.account.end,
              days: body.end.account.days,
              // Null says that there were too few days to score, missing that nobody worked it out.
              ...(body.end.account.kScores !== undefined && {
                kScores: body.end.account.kScores,
              }),
            },
          }),
        }
      : isProblemReport(body.end)
        ? {
            kind: body.end.kind,
            problem: body.end.problem.slice(0, LONGEST_PROBLEM),
          }
        : null
    : null
  if (!isFinish(body) || !end || !isId(runId))
    return no(
      400,
      "bad_request",
      "The server could not read this result, so it is not saved. The run still counts."
    )
  if (store.kind === "memory") return NO_FILE_STORAGE
  const { datasetId } = body
  const ended = await recordEnd(store, viewer, datasetId, runId, {
    ...end,
    ts: tools.now(),
  })
  if (ended === "damaged") return damagedRecord(viewer, datasetId)
  if (ended === "no_run")
    return no(
      404,
      "no_run",
      "The server has no run with this name, so the result is not saved."
    )
  const { run, runs } = ended
  if (run.end?.kind === "result") {
    const { stats, verdict } = run.end
    try {
      const db = await tools.database()
      if (db)
        await recordTrial(db, viewer, {
          id: run.id,
          ts: run.ts,
          datasetId,
          datasetVersion: run.datasetVersion,
          rule: run.rule,
          reaction: run.reaction,
          locked: run.locked,
          stats,
          verdict,
        })
    } catch (error) {
      logError("copying a result to the database", error)
      // The record in file storage has the result. The table is a second copy.
    }
  }
  const reading = (await backtestHistory(store, tools.caller).datasets()).find(
    ({ manifest }) => manifest.info.id === datasetId
  )
  if (!reading) return NO_DATASET
  return yes({ dataset: datasetView(reading, { runs }) })
}

const isCommit = shape<{ name: string; rule: unknown }>({
  name: isText,
  rule: isAnything,
})

/**
 * Saves a rule and calls it final, in one step. A committed rule cannot be
 * changed: a different rule is saved under a different name of its own.
 */
export async function commit(
  tools: BacktestTools,
  body: unknown
): Promise<Answer<CommitAnswer>> {
  const { viewer } = tools
  if (!can(viewer, "backtest")) return NOT_ALLOWED
  const name = isCommit(body) ? body.name.trim() : ""
  if (!isCommit(body) || name === "" || name.length > LONGEST_NAME)
    return no(
      400,
      "bad_request",
      `Give the rule a name of up to ${LONGEST_NAME} letters.`
    )
  const parsed = parseRule(body.rule)
  if (!parsed.ok)
    return no(
      400,
      "bad_request",
      `This rule cannot be committed. ${parsed.problems[0]?.message ?? "It is not a valid rule."}`
    )
  let db: Db | null
  try {
    db = await tools.database()
  } catch (error) {
    logError("connecting to the database", error)
    return UNREACHABLE
  }
  if (!db) return NO_DATABASE
  const hash = ruleHash(parsed.rule)
  // Named after its contents: the same rule is the same saved rule, and no other rule can take its place.
  const id = `rule-${hash}`
  const now = tools.now()
  await saveRule(db, viewer, { id, name, rule: parsed.rule }, now)
  if (!(await commitRule(db, viewer, id, hash, now)))
    return no(
      409,
      "not_saved",
      "The rule changed while it was being committed. Try again."
    )
  const rules = (await listRules(db, viewer)).map(ruleView)
  const rule = rules.find((one) => one.id === id)
  return rule ? yes({ rule, rules }) : UNREACHABLE
}
