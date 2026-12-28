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
 * After a change here, from this package: `npx drizzle-kit generate`, then
 * `node scripts/embed-migrations.mjs`. A test fails until both have been run.
 */
import type {
  Alert,
  BacktestStats,
  BacktestVerdict,
  BookSide,
  BotPlan,
  Impact,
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
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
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
  micros,
  moment,
  ownedBy,
  qty,
  users,
} from "./schema-base"
import { bots } from "./schema-platform"

export * from "./schema-base"
export * from "./schema-platform"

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
 * wastes less space that way.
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
  },
  (t) => [
    primaryKey({ columns: [t.ticker, t.minute] }),
    index("predictions_ts").on(t.ts),
    // Trades are rare: without this, listing them would read the whole journal.
    index("predictions_trades")
      .on(t.ts)
      .where(sql`${t.verdict} = 'trade'`),
  ]
)

export const outcomes = ktrader.table("outcomes", {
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
})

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
  ]
)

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
  (t) => [index("whale_orders_ts").on(t.ts)]
)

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
  (t) => [index("news_items_ts").on(t.ts)]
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
    ...ownedBy(t.accountId),
  ]
)

/** Which of an account's bots it was. Null for the owner's bot from before accounts could have several. */
const botId = () => text("bot_id")

export const botRuns = ktrader.table(
  "bot_runs",
  {
    userId: owner(),
    accountId: accountIdOrOwner(),
    botId: botId(),
    id: text("id").notNull(),
    mode: text("mode").$type<RunMode>().notNull(),
    plan: jsonb("plan").$type<BotPlan>().notNull(),
    limits: jsonb("limits").$type<RiskLimits>().notNull(),
    startedTs: moment("started_ts").notNull(),
    updatedTs: moment("updated_ts").notNull(),
    endedTs: moment("ended_ts"),
    stopReason: text("stop_reason").$type<StopReason>(),
    pnl: micros("pnl").notNull(),
    fees: micros("fees").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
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
    }).onDelete("cascade"),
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
    }).onDelete("cascade"),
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
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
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
    ...ownedBy(t.accountId),
  ]
)
