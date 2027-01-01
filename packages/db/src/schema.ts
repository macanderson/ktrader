/**
 * Every Postgres table.
 *
 * - Shared tables hold market data, predictions and results: the same for everyone.
 * - Personal tables start with `user_id`, which is also the first column of the
 *   primary key, so one person's rows can never collide with another's.
 * - Every row that belongs to a customer also says which account it is in, and
 *   the database keeps accounts apart (`schema-base.ts`). The tables that came
 *   with accounts are in `schema-platform.ts`.
 *
 * Primary keys are natural keys: writing the same thing twice finds the row that
 * is already there. Prices, quantities and cash are the integers of `units.ts`.
 *
 * The database refuses a word, a price or a quantity that cannot be. The lists of
 * words are complete, or this file does not compile: a new word needs a migration.
 *
 * After a change here, from this package: `npx drizzle-kit generate`, then
 * `node scripts/embed-migrations.mjs`. A test fails until both have been run.
 * `scripts/README.md` says how a migration gets to the database.
 */
import type {
  Alert,
  BacktestStats,
  BacktestVerdict,
  BookSide,
  BotPlan,
  Confidence,
  Impact,
  LimitChange,
  MarketKind,
  NewsTopic,
  NoTradeReason,
  OrderRequest,
  OrderStatus,
  Prediction,
  Reaction,
  RiskLimits,
  Rule,
  RunMode,
  Side,
  SizeTier,
  StopReason,
} from "@ktrader/core"
import { EXPERIMENT_SLUG } from "@ktrader/core/experiments"
import type {
  ExperimentFollowed,
  ExperimentImport,
  ExperimentRepeat,
  ExperimentData,
  ExperimentLinks,
  ExperimentStatus,
  ExperimentVariation,
  ExperimentVerdict,
} from "@ktrader/core/experiments"
import { sql, type SQLWrapper } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"

import {
  accountIdOrOwner,
  ktrader,
  listed,
  micros,
  moment,
  ownedBy,
  qty,
  users,
  words,
} from "./schema-base"
import { bots } from "./schema-platform"

export * from "./schema-base"
export * from "./schema-platform"

/** From nothing to a whole dollar, in units of a hundredth of a cent. */
const isPrice = (name: string, column: SQLWrapper) =>
  check(name, sql`${column} between 0 and 10000`)

const notNegative = (name: string, column: SQLWrapper) =>
  check(name, sql`${column} >= 0`)

const SIDES: Record<Side, true> = { yes: true, no: true }
const BOOKS: Record<BookSide, true> = { bid: true, ask: true }
const KINDS: Record<MarketKind, true> = {
  updown: true,
  above: true,
  range: true,
  other: true,
}
const TIERS: Record<SizeTier, true> = {
  retail: true,
  mid: true,
  whale: true,
  mega: true,
}
const TOPICS: Record<NewsTopic, true> = {
  rates: true,
  inflation: true,
  jobs: true,
  regulation: true,
  exchange: true,
  network: true,
  options: true,
  politics: true,
  market: true,
}

const owner = () =>
  text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" })

export const settings = ktrader.table(
  "settings",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedTs: moment("updated_ts").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), ...ownedBy(t.accountId)]
)

/**
 * One row a minute for every contract being followed: by far the largest table, so
 * space counts here. A prediction's id is its ticker and minute, and those are the
 * key; the id itself is not stored. Fixed-size columns come first because Postgres
 * wastes less space that way. Old rows are in files: see `packedDays` before you
 * change a column.
 */
export const predictions = ktrader.table(
  "predictions",
  {
    ts: moment("ts").notNull(),
    closeTs: moment("close_ts").notNull(),
    floorStrike: doublePrecision("floor_strike"),
    capStrike: doublePrecision("cap_strike"),
    /** Empty when the reading was the licensed index, which may be used but not stored. */
    indexValue: doublePrecision("index_value"),
    model: doublePrecision("model").notNull(),
    market: doublePrecision("market"),
    blended: doublePrecision("blended").notNull(),
    // `verdict` says "trade" or why not. These four and `side` are only filled for a trade.
    edge: doublePrecision("edge"),
    contracts: doublePrecision("contracts"),
    price: integer("price"),
    maxPrice: integer("max_price"),
    bid: integer("bid"),
    ask: integer("ask"),
    featureVersion: integer("feature_version").notNull(),
    /** Minutes since 1970. */
    minute: integer("minute").notNull(),
    verdict: text("verdict").$type<"trade" | NoTradeReason>().notNull(),
    side: text("side").$type<Side>(),
    ticker: text("ticker").notNull(),
    eventTicker: text("event_ticker").notNull(),
    seriesTicker: text("series_ticker").notNull(),
    kind: text("kind").$type<MarketKind>().notNull(),
    indexSource: text("index_source")
      .$type<Prediction["indexSource"]>()
      .notNull(),
    modelVersion: text("model_version").notNull(),
    features: doublePrecision("features").array().notNull(),
    // What the card said, for rows from after 0003. Prices are those of `pick_side`.
    pickBuyUpTo: integer("pick_buy_up_to"),
    pickSellFrom: integer("pick_sell_from"),
    pickFinish: text("pick_finish").$type<Side>(),
    pickSide: text("pick_side").$type<Side>(),
    pickConfidence: text("pick_confidence").$type<Confidence>(),
  },
  (t) => [
    primaryKey({ columns: [t.ticker, t.minute] }),
    index("predictions_ts").on(t.ts),
    // Trades are rare: without this, listing them would read the whole journal.
    index("predictions_trades")
      .on(t.ts)
      .where(sql`${t.verdict} = 'trade'`),
    words<"trade" | NoTradeReason>("predictions_verdict", t.verdict, {
      trade: true,
      fair_price: true,
      unproven: true,
      no_quote: true,
      wide_spread: true,
      stale_data: true,
      no_model: true,
      just_opened: true,
      closing: true,
      news_window: true,
      no_room: true,
    }),
    words("predictions_side", t.side, SIDES),
    words("predictions_kind", t.kind, KINDS),
    words<Prediction["indexSource"]>(
      "predictions_index_source",
      t.indexSource,
      {
        official: true,
        estimate: true,
      }
    ),
    isPrice("predictions_price", t.price),
    isPrice("predictions_max_price", t.maxPrice),
    isPrice("predictions_bid", t.bid),
    isPrice("predictions_ask", t.ask),
    notNegative("predictions_contracts", t.contracts),
    words("predictions_pick_finish", t.pickFinish, SIDES),
    words("predictions_pick_side", t.pickSide, SIDES),
    words<Confidence>("predictions_pick_confidence", t.pickConfidence, {
      against: true,
      unproven: true,
      unknown: true,
      margin: true,
      backed: true,
    }),
    isPrice("predictions_pick_buy_up_to", t.pickBuyUpTo),
    isPrice("predictions_pick_sell_from", t.pickSellFrom),
    // A pick is there as a whole or not at all. Only its prices may be missing.
    check(
      "predictions_pick_whole",
      sql`num_nulls(${t.pickFinish}, ${t.pickSide}, ${t.pickConfidence}) = 0 or num_nonnulls(${t.pickFinish}, ${t.pickSide}, ${t.pickConfidence}, ${t.pickBuyUpTo}, ${t.pickSellFrom}) = 0`
    ),
  ]
)

export const outcomes = ktrader.table(
  "outcomes",
  {
    ticker: text("ticker").primaryKey(),
    eventTicker: text("event_ticker").notNull(),
    seriesTicker: text("series_ticker").notNull(),
    kind: text("kind").$type<MarketKind>().notNull(),
    openTs: moment("open_ts").notNull(),
    closeTs: moment("close_ts").notNull(),
    floorStrike: doublePrecision("floor_strike"),
    capStrike: doublePrecision("cap_strike"),
    settledAt: doublePrecision("settled_at"),
    result: text("result").$type<Side>().notNull(),
    volume: doublePrecision("volume").notNull(),
    settledTs: moment("settled_ts").notNull(),
    /** The journal minute that brought this version. A later minute replaces an earlier one, never the reverse. */
    recordedTs: moment("recorded_ts").notNull(),
  },
  (t) => [
    words("outcomes_kind", t.kind, KINDS),
    words("outcomes_result", t.result, SIDES),
    notNegative("outcomes_volume", t.volume),
  ]
)

/**
 * Markets that were settled at a value between yes and no. They are not in
 * `outcomes`, whose readers ask which side won. Migration 0011 makes this table, and
 * the app runs without it: see `payouts.ts`.
 */
export const marketPayouts = ktrader.table(
  "market_payouts",
  {
    ticker: text("ticker").primaryKey(),
    eventTicker: text("event_ticker").notNull(),
    seriesTicker: text("series_ticker").notNull(),
    closeTs: moment("close_ts").notNull(),
    /** What one YES contract paid. */
    payout: integer("payout").notNull(),
    settledTs: moment("settled_ts").notNull(),
  },
  (t) => [check("market_payouts_payout", sql`${t.payout} between 1 and 9999`)]
)

/** Old rows are in files: see `packedDays` before you change a column. */
export const tierResults = ktrader.table(
  "tier_results",
  {
    ticker: text("ticker").notNull(),
    tier: text("tier").$type<SizeTier>().notNull(),
    closeTs: moment("close_ts").notNull(),
    orders: integer("orders").notNull(),
    yes: micros("yes").notNull(),
    no: micros("no").notNull(),
    profit: micros("profit").notNull(),
    after60s: doublePrecision("after_60s"),
    /** See `outcomes.recordedTs`. */
    recordedTs: moment("recorded_ts").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ticker, t.tier] }),
    index("tier_results_close_ts").on(t.closeTs),
    words("tier_results_tier", t.tier, TIERS),
  ]
)

/** Old rows are in files: see `packedDays` before you change a column. */
export const whaleOrders = ktrader.table(
  "whale_orders",
  {
    id: text("id").primaryKey(),
    ticker: text("ticker").notNull(),
    ts: moment("ts").notNull(),
    taker: text("taker").$type<Side>().notNull(),
    qty: qty("qty").notNull(),
    avgPrice: doublePrecision("avg_price").notNull(),
    worstPrice: integer("worst_price").notNull(),
    cost: micros("cost").notNull(),
    effective: micros("effective").notNull(),
    tier: text("tier").$type<SizeTier>().notNull(),
    prints: integer("prints").notNull(),
    levels: integer("levels").notNull(),
    sweep: boolean("sweep").notNull(),
    tail: boolean("tail").notNull(),
    direction: smallint("direction").$type<1 | -1 | 0>().notNull(),
    msToClose: bigint("ms_to_close", { mode: "number" }).notNull(),
  },
  (t) => [
    index("whale_orders_ts").on(t.ts),
    words("whale_orders_taker", t.taker, SIDES),
    words("whale_orders_tier", t.tier, TIERS),
    check("whale_orders_direction", sql`${t.direction} in (-1, 0, 1)`),
    isPrice("whale_orders_avg_price", t.avgPrice),
    isPrice("whale_orders_worst_price", t.worstPrice),
    notNegative("whale_orders_qty", t.qty),
  ]
)

/**
 * The UTC days of `predictions`, `tierResults` and `whaleOrders` that were moved into files:
 * `journal-packed.ts`. Those files hold each row by the names that the columns have here in
 * TypeScript, and they are the only copy. A column of the three may be added. To rename,
 * retype or drop one, every file has to be written again first.
 */
export const packedDays = ktrader.table("packed_days", {
  /** The first moment of the day. */
  day: moment("day").primaryKey(),
})

export const newsItems = ktrader.table(
  "news_items",
  {
    id: text("id").primaryKey(),
    ts: moment("ts").notNull(),
    seenTs: moment("seen_ts").notNull(),
    source: text("source").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    impact: smallint("impact").$type<Impact>().notNull(),
    topics: text("topics").array().$type<NewsTopic[]>().notNull(),
  },
  (t) => [
    index("news_items_ts").on(t.ts),
    check("news_items_impact", sql`${t.impact} in (1, 2, 3)`),
    check(
      "news_items_topics",
      sql`${t.topics} <@ array[${listed(TOPICS)}]::text[]`
    ),
  ]
)

export const savedRules = ktrader.table(
  "saved_rules",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    rule: jsonb("rule").$type<Rule>().notNull(),
    ruleHash: text("rule_hash").notNull(),
    createdTs: moment("created_ts").notNull(),
    updatedTs: moment("updated_ts").notNull(),
    /** When its owner said "this is the final version". Needed before a look at the locked weeks. */
    committedTs: moment("committed_ts"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), ...ownedBy(t.accountId)]
)

/** Every backtest ever run. Only added to: hiding the bad ones would make the good ones look better than they are. */
export const trials = ktrader.table(
  "trials",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    id: text("id").notNull(),
    ts: moment("ts").notNull(),
    datasetId: text("dataset_id").notNull(),
    datasetVersion: text("dataset_version").notNull(),
    ruleHash: text("rule_hash").notNull(),
    rule: jsonb("rule").$type<Rule>().notNull(),
    reaction: jsonb("reaction").$type<Reaction>().notNull(),
    locked: boolean("locked").notNull(),
    stats: jsonb("stats").$type<BacktestStats>().notNull(),
    verdict: text("verdict").$type<BacktestVerdict>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    index("trials_rules").on(t.userId, t.datasetId, t.ruleHash),
    // The locked weeks may be looked at once per rule. The database is what makes sure of it.
    uniqueIndex("trials_one_locked_look")
      .on(t.userId, t.datasetId, t.ruleHash)
      .where(sql`${t.locked}`),
    words<BacktestVerdict>("trials_verdict", t.verdict, {
      loses: true,
      too_few: true,
      could_be_luck: true,
      promising: true,
    }),
    ...ownedBy(t.accountId),
  ]
)

/** `EXPERIMENT_SLUG` as Postgres reads it. */
const SLUG = sql.raw(`'${EXPERIMENT_SLUG.source}'`)

/**
 * The experiment registry: one row is one research experiment, so that nothing is tested
 * twice. `experiments.ts` reads and writes it. `@ktrader/core/experiments` says what the
 * columns hold. Research results are private, so this repository has no row of it.
 */
export const experiments = ktrader.table(
  "experiments",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    id: text("id").notNull(),
    title: text("title").notNull(),
    question: text("question").notNull(),
    hypothesis: text("hypothesis").notNull(),
    subject: text("subject").notNull(),
    variation: jsonb("variation").$type<ExperimentVariation>().notNull(),
    data: jsonb("data").$type<ExperimentData>().notNull(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").$type<ExperimentStatus>().notNull(),
    verdict: text("verdict").$type<ExperimentVerdict>(),
    result: text("result"),
    luck: text("luck"),
    percentADay: doublePrecision("percent_a_day"),
    followed: jsonb("followed").$type<ExperimentFollowed>(),
    links: jsonb("links").$type<ExperimentLinks>().notNull(),
    registeredBy: text("registered_by"),
    imported: jsonb("imported").$type<ExperimentImport>(),
    repeats: jsonb("repeats").$type<ExperimentRepeat[]>(),
    createdTs: moment("created_ts").notNull(),
    updatedTs: moment("updated_ts").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    // The same thing on the same data is one experiment. The database is what makes sure of it.
    // By person, as every query of a table from before accounts is: a refusal can then name the other one.
    uniqueIndex("experiments_one_fingerprint").on(t.userId, t.fingerprint),
    index("experiments_subject").on(t.userId, t.subject),
    words<ExperimentStatus>("experiments_status", t.status, {
      planned: true,
      running: true,
      done: true,
      abandoned: true,
    }),
    words<ExperimentVerdict>("experiments_verdict", t.verdict, {
      passes: true,
      fails: true,
      unclear: true,
    }),
    // Lower case with hyphens, so that one name is found with one search.
    check("experiments_id", sql`${t.id} ~ ${SLUG}`),
    check("experiments_subject", sql`${t.subject} ~ ${SLUG}`),
    // Nobody learns from an experiment that ended without saying how.
    check(
      "experiments_done",
      sql`${t.status} <> 'done' or (${t.verdict} is not null and ${t.result} is not null)`
    ),
    ...ownedBy(t.accountId),
  ]
)

// What was traded is needed for a dispute, a refund or tax. The database refuses to
// delete a person or a run that has any of it: accounts are closed, not deleted.

/** Which of an account's bots it was. Null for the owner's bot from before accounts could have several. */
const botId = () => text("bot_id")

export const botRuns = ktrader.table(
  "bot_runs",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    accountId: accountIdOrOwner(),
    botId: botId(),
    id: text("id").notNull(),
    mode: text("mode").$type<RunMode>().notNull(),
    plan: jsonb("plan").$type<BotPlan>().notNull(),
    limits: jsonb("limits").$type<RiskLimits>().notNull(),
    limitChanges: jsonb("limit_changes")
      .$type<LimitChange[]>()
      .notNull()
      .default([]),
    startedTs: moment("started_ts").notNull(),
    updatedTs: moment("updated_ts").notNull(),
    endedTs: moment("ended_ts"),
    stopReason: text("stop_reason").$type<StopReason>(),
    pnl: micros("pnl").notNull(),
    fees: micros("fees").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    words<RunMode>("bot_runs_mode", t.mode, {
      paper: true,
      demo: true,
      live: true,
    }),
    words<StopReason>("bot_runs_stop_reason", t.stopReason, {
      stopped_by_owner: true,
      daily_loss: true,
      total_loss: true,
      drawdown: true,
      stale_data: true,
      too_many_errors: true,
      unknown_order: true,
      position_mismatch: true,
      expired: true,
      shutdown: true,
    }),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

// Orders, fills and equity point at a run by owner and id together, so the
// database itself refuses a row that belongs to somebody else's run.

export const botOrders = ktrader.table(
  "bot_orders",
  {
    userId: text("user_id").notNull(),
    accountId: accountIdOrOwner(),
    botId: botId(),
    runId: text("run_id").notNull(),
    clientId: text("client_id").notNull(),
    orderId: text("order_id"),
    ticker: text("ticker").notNull(),
    book: text("book").$type<BookSide>().notNull(),
    price: integer("price").notNull(),
    qty: qty("qty").notNull(),
    tif: text("tif").$type<OrderRequest["tif"]>().notNull(),
    postOnly: boolean("post_only").notNull(),
    reduceOnly: boolean("reduce_only").notNull(),
    expiresTs: moment("expires_ts"),
    reason: text("reason").notNull(),
    status: text("status").$type<OrderStatus>().notNull(),
    filledQty: qty("filled_qty").notNull(),
    avgPrice: doublePrecision("avg_price"),
    fees: micros("fees").notNull(),
    createdTs: moment("created_ts").notNull(),
    updatedTs: moment("updated_ts").notNull(),
    error: text("error"),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.runId, t.clientId] }),
    foreignKey({
      columns: [t.userId, t.runId],
      foreignColumns: [botRuns.userId, botRuns.id],
    }).onDelete("restrict"),
    words("bot_orders_book", t.book, BOOKS),
    words<OrderRequest["tif"]>("bot_orders_tif", t.tif, {
      ioc: true,
      gtc: true,
    }),
    words<OrderStatus>("bot_orders_status", t.status, {
      pending: true,
      resting: true,
      filled: true,
      canceled: true,
      rejected: true,
      unknown: true,
    }),
    isPrice("bot_orders_price", t.price),
    isPrice("bot_orders_avg_price", t.avgPrice),
    // Which also keeps `qty` from being negative.
    check(
      "bot_orders_filled_qty",
      sql`${t.filledQty} >= 0 and ${t.filledQty} <= ${t.qty}`
    ),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

export const botFills = ktrader.table(
  "bot_fills",
  {
    userId: text("user_id").notNull(),
    accountId: accountIdOrOwner(),
    botId: botId(),
    runId: text("run_id").notNull(),
    id: text("id").notNull(),
    orderId: text("order_id").notNull(),
    clientId: text("client_id").notNull(),
    ticker: text("ticker").notNull(),
    book: text("book").$type<BookSide>().notNull(),
    price: integer("price").notNull(),
    qty: qty("qty").notNull(),
    maker: boolean("maker").notNull(),
    fee: micros("fee").notNull(),
    ts: moment("ts").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.runId, t.id] }),
    foreignKey({
      columns: [t.userId, t.runId],
      foreignColumns: [botRuns.userId, botRuns.id],
    }).onDelete("restrict"),
    words("bot_fills_book", t.book, BOOKS),
    isPrice("bot_fills_price", t.price),
    notNegative("bot_fills_qty", t.qty),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

export const botEquity = ktrader.table(
  "bot_equity",
  {
    userId: text("user_id").notNull(),
    accountId: accountIdOrOwner(),
    botId: botId(),
    runId: text("run_id").notNull(),
    ts: moment("ts").notNull(),
    pnl: micros("pnl").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.runId, t.ts] }),
    foreignKey({
      columns: [t.userId, t.runId],
      foreignColumns: [botRuns.userId, botRuns.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

/**
 * The runs on paper that a person deleted. A row here is the delete: the database then
 * removes the run with its orders, fills and equity in the same step, and refuses any other
 * way to remove one of them. It also turns away what a bot still sends for the run. It
 * fills in the times itself. `0012_deleted_runs` has the triggers.
 */
export const deletedRuns = ktrader.table(
  "deleted_runs",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    accountId: accountIdOrOwner(),
    runId: text("run_id").notNull(),
    startedTs: moment("started_ts").notNull(),
    endedTs: moment("ended_ts"),
    deletedTs: moment("deleted_ts").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.runId] }), ...ownedBy(t.accountId)]
)

/** What one person was told, and when. */
export const alerts = ktrader.table(
  "alerts",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    id: text("id").notNull(),
    ts: moment("ts").notNull(),
    alert: jsonb("alert").$type<Alert>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    index("alerts_ts").on(t.userId, t.ts),
    ...ownedBy(t.accountId),
  ]
)

/** Which keys somebody has connected. Says where the vault keeps each one; no part of a key is ever in here. */
export const apiCredentials = ktrader.table(
  "api_credentials",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    vaultEntry: text("vault_entry").notNull(),
    exchange: text("exchange").$type<"kalshi" | "kalshi_demo">().notNull(),
    permission: text("permission").$type<"read" | "trade">().notNull(),
    createdTs: moment("created_ts").notNull(),
    /** The last time the exchange accepted it. */
    checkedTs: moment("checked_ts"),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.vaultEntry] }),
    words<"kalshi" | "kalshi_demo">("api_credentials_exchange", t.exchange, {
      kalshi: true,
      kalshi_demo: true,
    }),
    words<"read" | "trade">("api_credentials_permission", t.permission, {
      read: true,
      trade: true,
    }),
    ...ownedBy(t.accountId),
  ]
)
