/**
 * Everything that belongs to one person. Each function takes the viewer and only
 * ever touches that person's rows. With a viewer who works for an account, inside
 * `withAccount`, the rows belong to that account as well. Without one they are the
 * owner's, who was here before there were accounts.
 *
 * None of this is for a timer: a write keeps the database awake for five minutes.
 * The bot saves its history every quarter of an hour, when the journal does.
 */
import type {
  Alert,
  BookSide,
  BotPlan,
  EquityPoint,
  LimitChange,
  Fill,
  Micros,
  Order,
  Price,
  RiskLimits,
  Rule,
  RunMode,
  StopReason,
  TrialRecord,
} from "@ktrader/core"
import { endingAt } from "@ktrader/core"
import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import type { OrderTally, TradeTally } from "@ktrader/core/records/bot-trades"
import { ruleHash as hashOf } from "@ktrader/core/rules/schema"
import type { LegTally } from "@ktrader/core/strategy/run-legs"
import { newRuleToStore } from "@ktrader/core/strategy/upgrade"
import {
  and,
  asc,
  countDistinct,
  desc,
  eq,
  getTableColumns,
  inArray,
  sql,
  type SQL,
} from "drizzle-orm"

import { planToStore } from "./bot"
import type { Db } from "./client"
import { isRule } from "./documents"
import { seriesOfTicker } from "./left-out"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import { payoutsOf } from "./payouts"
import { chunks, incoming, omit, ROWS_AT_ONCE } from "./rows"
import { botIdOfRow, inShapeOfToday, isOfBot, planOfRun } from "./run-rows"
import {
  alerts,
  apiCredentials,
  botEquity,
  botFills,
  botOrders,
  botRuns,
  outcomes,
  savedRules,
  settings,
  trials,
  users,
} from "./schema"
import type { Viewer } from "./viewer"

/** Undefined leaves it to the database, which knows only one account without a name: the owner's. */
const accountOf = (viewer: Viewer): string | undefined =>
  "accountId" in viewer && typeof viewer.accountId === "string"
    ? viewer.accountId
    : undefined

/** The first thing somebody saves creates their row. Whoever has an account got theirs with it. */
async function ensureUser(db: Db, viewer: Viewer): Promise<void> {
  if (accountOf(viewer) !== undefined) return
  const { userId, role } = viewer
  await db.insert(users).values({ id: userId, role }).onConflictDoNothing()
}

// Settings

export async function readSettings(
  db: Db,
  { userId }: Viewer
): Promise<Record<string, unknown>> {
  const rows = await db
    .select()
    .from(settings)
    .where(eq(settings.userId, userId))
  return Object.fromEntries(rows.map(({ key, value }) => [key, value]))
}

/** Null goes back to the default. */
export async function saveSetting(
  db: Db,
  viewer: Viewer,
  key: string,
  value: unknown,
  now: number
): Promise<void> {
  const { userId } = viewer
  const accountId = accountOf(viewer)
  if (value === null || value === undefined) {
    await db
      .delete(settings)
      .where(and(eq(settings.userId, userId), eq(settings.key, key)))
    return
  }
  await ensureUser(db, viewer)
  await db
    .insert(settings)
    .values({ userId, accountId, key, value, updatedTs: now })
    .onConflictDoUpdate({
      target: [settings.userId, settings.key],
      set: incoming(settings),
    })
}

// Saved rules

export interface SavedRule {
  id: string
  name: string
  rule: Rule
  ruleHash: string
  createdTs: number
  updatedTs: number
  /** When its owner called this version final, which allows one look at the locked weeks. Null while it is a draft. */
  committedTs: number | null
}

/** What goes into the column. Its type is the rule of today, and storage keeps every shape there was. */
const column = (rule: Rule): Rule => newRuleToStore(rule) as Rule

/** The same for the plan of a run, with every rule as the bot's documents have it. */
const planColumn = (plan: BotPlan): BotPlan => planToStore(plan) as BotPlan

/** Last changed first. */
export async function listRules(
  db: Db,
  { userId }: Viewer
): Promise<SavedRule[]> {
  const rows = await db
    .select(omit(getTableColumns(savedRules), "userId", "accountId"))
    .from(savedRules)
    .where(eq(savedRules.userId, userId))
    .orderBy(desc(savedRules.updatedTs), asc(savedRules.id))
  return rows.map(inShapeOfToday)
}

/** Creates or changes a rule. Any change to the rule itself makes it a draft again. */
export async function saveRule(
  db: Db,
  viewer: Viewer,
  { id, name, rule }: Pick<SavedRule, "id" | "name" | "rule">,
  now: number
): Promise<void> {
  if (!isRule(rule)) throw new Error("not a valid rule")
  const { userId } = viewer
  const accountId = accountOf(viewer)
  const ruleHash = hashOf(rule)
  await ensureUser(db, viewer)
  await db
    .insert(savedRules)
    .values({
      userId,
      accountId,
      id,
      name,
      rule: column(rule),
      ruleHash,
      createdTs: now,
      updatedTs: now,
    })
    .onConflictDoUpdate({
      target: [savedRules.userId, savedRules.id],
      set: {
        name,
        rule: column(rule),
        ruleHash,
        updatedTs: now,
        committedTs: sql`case when ${savedRules.ruleHash} = ${ruleHash} then ${savedRules.committedTs} end`,
      },
    })
}

/** Its trials stay: forgetting a bad rule does not make the next one better. */
export async function deleteRule(
  db: Db,
  { userId }: Viewer,
  id: string
): Promise<void> {
  await db
    .delete(savedRules)
    .where(and(eq(savedRules.userId, userId), eq(savedRules.id, id)))
}

/** False when that version of the rule is not there, for example because it was changed in another tab. */
export async function commitRule(
  db: Db,
  { userId }: Viewer,
  id: string,
  ruleHash: string,
  now: number
): Promise<boolean> {
  const committed = await db
    .update(savedRules)
    .set({
      committedTs: sql`coalesce(${savedRules.committedTs}, ${sql.param(now, savedRules.committedTs)})`,
    })
    .where(
      and(
        eq(savedRules.userId, userId),
        eq(savedRules.id, id),
        eq(savedRules.ruleHash, ruleHash)
      )
    )
    .returning({ id: savedRules.id })
  return committed.length > 0
}

// Trials. There is no way to change or remove one.

/**
 * Adds a backtest to the log. `tried` is how many different rules this person has
 * run on the dataset, this one included. `recorded` is false when a second look at
 * the locked weeks was refused.
 */
export async function recordTrial(
  db: Db,
  viewer: Viewer,
  // The count is only right when the hash is, so it is worked out here.
  trial: Omit<TrialRecord, "userId" | "ruleHash">
): Promise<{ recorded: boolean; tried: number }> {
  if (!isRule(trial.rule)) throw new Error("not a valid rule")
  const { userId } = viewer
  const accountId = accountOf(viewer)
  await ensureUser(db, viewer)
  // Refused in two cases: this trial is already there, or the rule has had its one locked look.
  await db
    .insert(trials)
    .values({
      ...trial,
      rule: column(trial.rule),
      userId,
      accountId,
      ruleHash: hashOf(trial.rule),
    })
    .onConflictDoNothing()
  const found = await db
    .select({ id: trials.id })
    .from(trials)
    .where(and(eq(trials.userId, userId), eq(trials.id, trial.id)))
  return {
    recorded: found.length > 0,
    tried: await countTried(db, viewer, trial.datasetId),
  }
}

/** How many different rules this person has run on a dataset. */
export async function countTried(
  db: Db,
  { userId }: Viewer,
  datasetId: string
): Promise<number> {
  const [row] = await db
    .select({ rules: countDistinct(trials.ruleHash) })
    .from(trials)
    .where(and(eq(trials.userId, userId), eq(trials.datasetId, datasetId)))
  return row?.rules ?? 0
}

/** The look at the locked weeks this rule has already had. Null when it still has it. */
export async function findLockedTrial(
  db: Db,
  { userId }: Viewer,
  datasetId: string,
  ruleHash: string
): Promise<TrialRecord | null> {
  const [row] = await db
    .select(omit(getTableColumns(trials), "accountId"))
    .from(trials)
    .where(
      and(
        eq(trials.userId, userId),
        eq(trials.datasetId, datasetId),
        eq(trials.ruleHash, ruleHash),
        eq(trials.locked, true)
      )
    )
  return row ? inShapeOfToday(row) : null
}

export async function listTrials(
  db: Db,
  { userId }: Viewer,
  { cursor, limit, datasetId }: PageRequest & { datasetId?: string } = {}
): Promise<Page<TrialRecord>> {
  const size = pageSize(limit)
  const rows = await db
    .select(omit(getTableColumns(trials), "accountId"))
    .from(trials)
    .where(
      and(
        eq(trials.userId, userId),
        datasetId === undefined ? undefined : eq(trials.datasetId, datasetId),
        olderThan(trials.ts, trials.id, cursor)
      )
    )
    .orderBy(...newestFirst(trials.ts, trials.id))
    .limit(size + 1)
  // A look at the locked weeks is found by comparing these rules with a saved one, so both need one shape.
  return toPage(rows.map(inShapeOfToday), size, (trial) => trial)
}

// The bot's history

export interface BotRun {
  id: string
  mode: RunMode
  plan: BotPlan
  /** The limits it started with. */
  limits: RiskLimits
  /** What the owner made of them while it was on, oldest first. */
  limitChanges: LimitChange[]
  startedTs: number
  updatedTs: number
  /** Null while it is running. */
  endedTs: number | null
  stopReason: StopReason | null
  pnl: Micros
  fees: Micros
}

export interface BotHistory {
  run: BotRun
  /** Which of the account's bots it was. The owner's from before there were accounts has no number. */
  botId?: string
  orders?: Order[]
  fills?: Fill[]
  equity?: EquityPoint[]
}

/**
 * Saves what happened in a run since the last time, all of it or nothing. Safe to
 * send again, with or without new rows: an order only ever moves to a later
 * state, and fills and equity never change.
 */
export async function saveBotHistory(
  db: Db,
  viewer: Viewer,
  { run, botId, orders = [], fills = [], equity = [] }: BotHistory
): Promise<void> {
  const { userId } = viewer
  const accountId = accountOf(viewer)
  const mine = { userId, accountId, botId, runId: run.id }
  // One statement may not touch the same order twice.
  const latest = new Map<string, Order>()
  for (const order of orders)
    if (order.updatedTs >= (latest.get(order.clientId)?.updatedTs ?? 0))
      latest.set(order.clientId, order)

  await ensureUser(db, viewer)
  await db.transaction(async (tx) => {
    await tx
      .insert(botRuns)
      .values({
        ...run,
        plan: planColumn(run.plan),
        userId,
        accountId,
        botId,
      })
      .onConflictDoUpdate({
        target: [botRuns.userId, botRuns.id],
        set: incoming(botRuns),
        setWhere: sql`excluded.updated_ts >= ${botRuns.updatedTs}`,
      })
    for (const rows of chunks([...latest.values()], ROWS_AT_ONCE))
      await tx
        .insert(botOrders)
        .values(rows.map((order) => ({ ...order, ...mine })))
        .onConflictDoUpdate({
          target: [botOrders.userId, botOrders.runId, botOrders.clientId],
          set: incoming(botOrders),
          setWhere: sql`excluded.updated_ts >= ${botOrders.updatedTs}`,
        })
    for (const rows of chunks(fills, ROWS_AT_ONCE))
      await tx
        .insert(botFills)
        .values(rows.map((fill) => ({ ...fill, ...mine })))
        .onConflictDoNothing()
    for (const rows of chunks(equity, ROWS_AT_ONCE))
      await tx
        .insert(botEquity)
        .values(rows.map((point) => ({ ...point, ...mine })))
        .onConflictDoNothing()
  })
}

/** Where a row of a run belongs, which whoever asked for it knows already. */
const PLACE = ["userId", "accountId", "botId", "runId"] as const

/**
 * @param request `modes` leaves out the runs that traded other money, and `botId` those of
 * the other bots on the list. `botOfRun` says of a run whose it is.
 */
export async function listRuns(
  db: Db,
  { userId }: Viewer,
  {
    cursor,
    limit,
    modes,
    botId,
  }: PageRequest & { modes?: readonly RunMode[]; botId?: string } = {}
): Promise<Page<BotRun>> {
  const size = pageSize(limit)
  const rows = await db
    .select(omit(getTableColumns(botRuns), "userId", "accountId", "botId"))
    .from(botRuns)
    .where(
      and(
        eq(botRuns.userId, userId),
        modes && inArray(botRuns.mode, [...modes]),
        botId === undefined ? undefined : isOfBot(botId),
        olderThan(botRuns.startedTs, botRuns.id, cursor)
      )
    )
    .orderBy(...newestFirst(botRuns.startedTs, botRuns.id))
    .limit(size + 1)
  const runs = rows.map((run) => ({ ...run, plan: planOfRun(run.plan) }))
  return toPage(runs, size, ({ startedTs, id }) => ({ ts: startedTs, id }))
}

/** The newest run of every bot that ever ran, in no order. `botOfRun` says whose each is. */
export async function listNewestRuns(
  db: Db,
  { userId }: Viewer
): Promise<BotRun[]> {
  const bot = botIdOfRow()
  const rows = await db
    .selectDistinctOn(
      [bot],
      omit(getTableColumns(botRuns), "userId", "accountId", "botId")
    )
    .from(botRuns)
    .where(eq(botRuns.userId, userId))
    .orderBy(bot, ...newestFirst(botRuns.startedTs, botRuns.id))
  return rows.map((run) => ({ ...run, plan: planOfRun(run.plan) }))
}

/** One run with the rule it traded. Null when there is none with this id. */
export async function getRun(
  db: Db,
  { userId }: Viewer,
  id: string
): Promise<BotRun | null> {
  const [run] = await db
    .select(omit(getTableColumns(botRuns), "userId", "accountId", "botId"))
    .from(botRuns)
    .where(and(eq(botRuns.userId, userId), eq(botRuns.id, id)))
  return run ? { ...run, plan: planOfRun(run.plan) } : null
}

export async function listOrders(
  db: Db,
  { userId }: Viewer,
  runId: string,
  {
    cursor,
    limit,
    series,
  }: PageRequest & {
    /** Only orders on markets of these series. Left out: on every market. */
    series?: readonly string[]
  } = {}
): Promise<Page<Order>> {
  const size = pageSize(limit)
  const rows = await db
    .select(omit(getTableColumns(botOrders), ...PLACE))
    .from(botOrders)
    .where(
      and(
        eq(botOrders.userId, userId),
        eq(botOrders.runId, runId),
        series && inArray(seriesOfTicker(botOrders.ticker), [...series]),
        olderThan(botOrders.createdTs, botOrders.clientId, cursor)
      )
    )
    .orderBy(...newestFirst(botOrders.createdTs, botOrders.clientId))
    .limit(size + 1)
  return toPage(rows, size, ({ createdTs, clientId }) => ({
    ts: createdTs,
    id: clientId,
  }))
}

export async function listFills(
  db: Db,
  { userId }: Viewer,
  runId: string,
  { cursor, limit }: PageRequest = {}
): Promise<Page<Fill>> {
  const size = pageSize(limit)
  const rows = await db
    .select(omit(getTableColumns(botFills), ...PLACE))
    .from(botFills)
    .where(
      and(
        eq(botFills.userId, userId),
        eq(botFills.runId, runId),
        olderThan(botFills.ts, botFills.id, cursor)
      )
    )
    .orderBy(...newestFirst(botFills.ts, botFills.id))
    .limit(size + 1)
  return toPage(rows, size, (fill) => fill)
}

/** The fills of one run on one market, added up. */
export type RunTally = TradeTally & { runId: string }

/** The columns that add the fills of a group up. */
function tallyColumns() {
  const { book, price, qty, fee, ts, ticker, runId } = botFills
  const total = (value: SQL, side: BookSide) =>
    sql`coalesce(sum(${value}) filter (where ${book} = ${side}), 0)`.mapWith(
      Number
    )
  const value = sql`${price}::bigint * ${qty}`
  return {
    runId,
    ticker,
    ts: sql`max(${ts})`.mapWith(ts),
    result: outcomes.result,
    yesQty: total(sql`${qty}`, "bid"),
    yesValue: total(value, "bid"),
    noQty: total(sql`${qty}`, "ask"),
    noValue: total(value, "ask"),
    fees: sql`sum(${fee})`.mapWith(Number),
  }
}

/** The part of `tallyColumns` that orders which closed a position made (`isSaleOrder`). A fill whose order was never saved is a purchase. */
function closedColumns() {
  const { book, price, qty } = botFills
  const { reduceOnly, reason } = botOrders
  const total = (value: SQL, side: BookSide) =>
    sql`coalesce(sum(${value}) filter (where ${book} = ${side} and (${reduceOnly} or ${reason} = ${WAITING_AT_TARGET})), 0)`.mapWith(
      Number
    )
  const value = sql`${price}::bigint * ${qty}`
  return {
    yesQty: total(sql`${qty}`, "bid"),
    yesValue: total(value, "bid"),
    noQty: total(sql`${qty}`, "ask"),
    noValue: total(value, "ask"),
  }
}

/**
 * The strategy that sent the order of a fill, read off the order's own id the way
 * `legIdOf` of `@ktrader/core/plan-legs` reads it: what stands between the run's
 * id and the market, when that can name a strategy. A test holds the two together.
 */
function legOfFill(): SQL<string | null> {
  const { clientId, runId, ticker } = botFills
  // An order id writes a ticker without its dots.
  const market = sql`replace(${ticker}, '.', '_')`
  const rest = sql`substr(${clientId}, length(${runId}) + 2)`
  const at = sql`strpos(${rest}, '-' || ${market} || '-')`
  const leg = sql`left(${rest}, ${at} - 1)`
  return sql<
    string | null
  >`case when left(${clientId}, length(${runId}) + 1) = ${runId} || '-' and left(${rest}, length(${market}) + 1) <> ${market} || '-' and ${at} > 1 and ${leg} ~ '^[a-z0-9]{1,8}$' then ${leg} end`
}

/**
 * The lines with what a market paid that was settled between yes and no, from
 * `noted` or from the database.
 */
async function withPayouts<T extends TradeTally>(
  db: Db,
  tallies: readonly T[],
  noted: ReadonlyMap<string, Price>
): Promise<T[]> {
  // Few markets have no result, so only those are looked up.
  const open = new Set(
    tallies.flatMap((one) => (one.result === null ? [one.ticker] : []))
  )
  const paid = await payoutsOf(db, [...open])
  return tallies.map((one) => {
    const payout = noted.get(one.ticker) ?? paid.get(one.ticker)
    return one.result === null && payout !== undefined
      ? { ...one, result: endingAt(payout) }
      : one
  })
}

/** Which runs a tally counts: those of one bot on the list, as in `listRuns`, or one run by its id. Left out, every run in the mode. */
export interface TalliedRuns {
  botId?: string
  runId?: string
}

/** The payouts that are not in the database yet. */
interface Noted {
  noted?: ReadonlyMap<string, Price>
}

const isCounted = ({ botId, runId }: TalliedRuns): SQL | undefined =>
  and(
    botId === undefined ? undefined : isOfBot(botId),
    runId === undefined ? undefined : eq(botRuns.id, runId)
  )

/**
 * Every market that the owner's runs in this mode traded, a line for each run,
 * with the result of the market once the journal has it. Newest first, up to
 * 5,000. Postgres adds the fills up, so that only one line a market is sent.
 * For a market that was settled between yes and no the result is what one YES
 * contract paid.
 */
export async function listTradeTallies(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  {
    limit = 5_000,
    noted = new Map(),
    ...runs
  }: TalliedRuns & Noted & { limit?: number } = {}
): Promise<RunTally[]> {
  const { ticker, runId } = botFills
  const columns = tallyColumns()
  const tallies = await db
    .select(columns)
    .from(botFills)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
    )
    .leftJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(
      and(eq(botFills.userId, userId), eq(botRuns.mode, mode), isCounted(runs))
    )
    .groupBy(runId, ticker, outcomes.result)
    .orderBy(desc(columns.ts), desc(ticker), desc(runId))
    .limit(pageSize(limit, 5_000))
  return withPayouts(db, tallies, noted)
}

/**
 * The same with a line for each strategy of a run that traded the market, so
 * that every trade can be given to the rule that made it: `legRuns` of
 * `@ktrader/core/strategy/run-legs` does that. A run of one rule has one line a
 * market, as in `listTradeTallies`. In a run of several strategies, a line
 * without one is the sale of everything after a stop.
 *
 * Every line there is: totals and the record of the tests are made of them, and a sum of
 * the newest only would be wrong without a word.
 */
export async function listLegTallies(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  { noted = new Map(), ...runs }: TalliedRuns & Noted = {}
): Promise<LegTally[]> {
  const { ticker, runId, clientId } = botFills
  const columns = tallyColumns()
  const leg = legOfFill()
  const tallies = await db
    .select({ ...columns, leg, closed: closedColumns() })
    .from(botFills)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botFills.userId), eq(botRuns.id, runId))
    )
    .leftJoin(
      botOrders,
      and(
        eq(botOrders.userId, botFills.userId),
        eq(botOrders.runId, runId),
        eq(botOrders.clientId, clientId)
      )
    )
    .leftJoin(outcomes, eq(outcomes.ticker, ticker))
    .where(
      and(eq(botFills.userId, userId), eq(botRuns.mode, mode), isCounted(runs))
    )
    .groupBy(runId, ticker, outcomes.result, leg)
    .orderBy(desc(columns.ts), desc(ticker), desc(runId), asc(leg))
  return withPayouts(
    db,
    tallies.map(({ closed, ...tally }): LegTally =>
      closed && closed.yesQty + closed.noQty > 0 ? { ...tally, closed } : tally
    ),
    noted
  )
}

/** What became of the orders of the runs in this mode, a line for each run and each series that it had orders on. */
export function listOrderTallies(
  db: Db,
  { userId }: Viewer,
  mode: RunMode,
  runs: TalliedRuns = {}
): Promise<(OrderTally & { runId: string; series: string })[]> {
  const { runId, status, qty, filledQty, ticker } = botOrders
  const series = seriesOfTicker(ticker)
  const isOpen = sql`${status} in ('pending', 'resting', 'unknown')`
  const count = (where: SQL) =>
    sql`count(*) filter (where ${where})`.mapWith(Number)
  return db
    .select({
      runId,
      series: series.mapWith(String),
      sent: sql`count(*)`.mapWith(Number),
      filled: count(sql`not ${isOpen} and ${filledQty} = ${qty}`),
      partly: count(
        sql`not ${isOpen} and ${filledQty} > 0 and ${filledQty} < ${qty}`
      ),
      unfilled: count(sql`not ${isOpen} and ${filledQty} = 0`),
      open: count(isOpen),
      qty: sql`sum(${qty})`.mapWith(Number),
      filledQty: sql`sum(${filledQty})`.mapWith(Number),
    })
    .from(botOrders)
    .innerJoin(
      botRuns,
      and(eq(botRuns.userId, botOrders.userId), eq(botRuns.id, runId))
    )
    .where(
      and(eq(botOrders.userId, userId), eq(botRuns.mode, mode), isCounted(runs))
    )
    .groupBy(runId, series)
}

/** The most points of one curve: more only repeat pixels of the chart. */
const MOST_POINTS = 400

/**
 * The profit curve of a whole run, oldest first, in at most 400 points. A longer
 * curve is cut into steps of the same length in time. Its first and last point
 * stay, and so do the lowest and highest of each step, so that no dip is lost.
 *
 * The curves of the oldest runs include the profit their day had brought before
 * the run. They are shown as they were written: no row says how much that was,
 * and one run can hold points with it and without it.
 */
export async function listEquity(
  db: Db,
  { userId }: Viewer,
  runId: string
): Promise<EquityPoint[]> {
  const { ts, pnl } = botEquity
  const points = db.$with("points").as(
    db
      .select({
        ts,
        pnl,
        count: sql<string>`count(*) over ()`.as("count"),
        first: sql`min(${ts}) over ()`.as("first"),
        last: sql`max(${ts}) over ()`.as("last"),
      })
      .from(botEquity)
      .where(and(eq(botEquity.userId, userId), eq(botEquity.runId, runId)))
  )
  // Two points a step, besides the first and the last. Rounded up to a whole
  // millisecond, so that nothing but the last point can fall behind the steps.
  const steps = MOST_POINTS / 2 - 1
  const seconds = sql`greatest(ceil(extract(epoch from ${points.last} - ${points.first}) * 1000 / ${steps}::int), 1) / 1000`
  const step = sql`date_bin(make_interval(secs => ${seconds}), ${points.ts}, ${points.first})`
  const ranked = db.$with("ranked").as(
    db
      .select({
        ts: points.ts,
        pnl: points.pnl,
        isEnd:
          sql<boolean>`${points.ts} in (${points.first}, ${points.last})`.as(
            "is_end"
          ),
        isShort: sql<boolean>`${points.count} <= ${MOST_POINTS}::int`.as(
          "is_short"
        ),
        low: sql`row_number() over (partition by ${step} order by ${points.pnl}, ${points.ts})`.as(
          "low"
        ),
        high: sql`row_number() over (partition by ${step} order by ${points.pnl} desc, ${points.ts})`.as(
          "high"
        ),
      })
      .from(points)
  )
  return db
    .with(points, ranked)
    .select({ ts: ranked.ts, pnl: ranked.pnl })
    .from(ranked)
    .where(
      sql`${ranked.isShort} or ${ranked.isEnd} or ${ranked.low} = 1 or ${ranked.high} = 1`
    )
    .orderBy(asc(ranked.ts))
}

// Alerts

/** Collect them first: this is not for one at a time. */
export async function saveAlerts(
  db: Db,
  viewer: Viewer,
  list: readonly Alert[]
): Promise<void> {
  if (list.length === 0) return
  const { userId } = viewer
  const accountId = accountOf(viewer)
  await ensureUser(db, viewer)
  for (const rows of chunks(list, ROWS_AT_ONCE))
    await db
      .insert(alerts)
      .values(
        rows.map((alert) => ({
          userId,
          accountId,
          id: alert.id,
          ts: alert.ts,
          alert,
        }))
      )
      .onConflictDoNothing()
}

export async function listAlerts(
  db: Db,
  { userId }: Viewer,
  { cursor, limit }: PageRequest = {}
): Promise<Page<Alert>> {
  const size = pageSize(limit)
  const rows = await db
    .select({ alert: alerts.alert })
    .from(alerts)
    .where(
      and(eq(alerts.userId, userId), olderThan(alerts.ts, alerts.id, cursor))
    )
    .orderBy(...newestFirst(alerts.ts, alerts.id))
    .limit(size + 1)
  return toPage(
    rows.map(({ alert }) => alert),
    size,
    (alert) => alert
  )
}

// Connected keys

export interface ApiCredential {
  /** Where the vault keeps the key: `KeyHandle.vaultEntry`. */
  vaultEntry: string
  exchange: "kalshi" | "kalshi_demo"
  permission: "read" | "trade"
  createdTs: number
  /** The last time the exchange accepted it. */
  checkedTs: number | null
}

/** Notes that a key exists and what it may do. Never the key: anything that is not the name of a vault entry is refused. */
export async function saveCredential(
  db: Db,
  viewer: Viewer,
  credential: ApiCredential
): Promise<void> {
  if (!/^[a-z]+:\w{1,64}$/.test(credential.vaultEntry))
    throw new Error("not the name of a vault entry")
  await ensureUser(db, viewer)
  await db
    .insert(apiCredentials)
    .values({
      ...credential,
      userId: viewer.userId,
      accountId: accountOf(viewer),
    })
    .onConflictDoUpdate({
      target: [apiCredentials.userId, apiCredentials.vaultEntry],
      set: omit(incoming(apiCredentials), "createdTs"),
    })
}

export async function listCredentials(
  db: Db,
  { userId }: Viewer
): Promise<ApiCredential[]> {
  return db
    .select(omit(getTableColumns(apiCredentials), "userId", "accountId"))
    .from(apiCredentials)
    .where(eq(apiCredentials.userId, userId))
    .orderBy(asc(apiCredentials.vaultEntry))
}
