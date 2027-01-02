/**
 * The tables for many customers. `docs/platform.md` says what they are for.
 *
 * - Customers' tables have `account_id`, first in the primary key wherever the
 *   account picks the id, and a policy for each role (`ownedBy`). Postgres itself
 *   refuses the rows of another account, also when a query forgets to ask for its
 *   own.
 * - Market work and the catalog are the same for everybody and have no
 *   `account_id`. Customers see the part that `shownWhen` says.
 *
 * What may never change (signals, consents, the audit log, a bot's signal log,
 * published prices, final statements) is guarded by triggers.
 * They and the rights of the two roles are in the migrations, because drizzle
 * has no words for them.
 */
import type { RiskLimits, RunMode, Side, SignalLine } from "@ktrader/core"
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core"

import type {
  BotPlace,
  BotStrategy,
  ConnectionState,
  KeyType,
  Gate,
  GrantFeature,
  GrantSource,
  PriceInterval,
  PriceKind,
  ProductState,
  SourceUse,
  StatementState,
  SubscriptionState,
} from "./platform-words"
import {
  accountId,
  accounts,
  app,
  currentAccount,
  ktrader,
  micros,
  moment,
  operator,
  operatorsOnly,
  ownedBy,
  qty,
  shownWhen,
  users,
  words,
} from "./schema-base"

const FEATURES: Record<GrantFeature, true> = {
  signals: true,
  bot: true,
  strategy: true,
}

/* Customers */

/** Who belongs to an account. */
export const members = ktrader.table(
  "members",
  {
    accountId: accountId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<"owner" | "member">().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.userId] }),
    index("members_user").on(t.userId),
    words<"owner" | "member">("members_role", t.role, {
      owner: true,
      member: true,
    }),
    ...ownedBy(t.accountId),
  ]
)

/**
 * What a user is called and where their mail goes. Apart from `users`, which the login of
 * the app reads without naming a tenant. An address belongs to one user of one tenant.
 */
export const userProfiles = ktrader.table(
  "user_profiles",
  {
    accountId: accountId(),
    userId: text("user_id").notNull(),
    /** In lower case, so that one address is one user. Null until somebody gives it. */
    email: text("email"),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.userId] }),
    foreignKey({
      name: "user_profiles_member",
      columns: [t.accountId, t.userId],
      foreignColumns: [members.accountId, members.userId],
    }).onDelete("cascade"),
    uniqueIndex("user_profiles_email").on(t.email),
    check(
      "user_profiles_email_form",
      sql`${t.email} = lower(${t.email}) and ${t.email} ~ '^[^[:space:]@]+@[^[:space:]@]+$'`
    ),
    ...ownedBy(t.accountId),
  ]
)

/**
 * How far a user has come with signing in. Apart from `user_profiles`, because a tenant may
 * change what its users are called and nothing here. No row: nobody invited them, and every
 * session of theirs counts.
 */
export const userAccess = ktrader.table(
  "user_access",
  {
    accountId: accountId(),
    userId: text("user_id").notNull(),
    /** When the newest invitation was sent. */
    invitedTs: moment("invited_ts"),
    /** Null until they have signed in by email once. */
    firstTs: moment("first_ts"),
    lastTs: moment("last_ts"),
    /** A session that began before this is over: signed out everywhere, or switched off. */
    sessionsFromTs: moment("sessions_from_ts"),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.userId] }),
    foreignKey({
      name: "user_access_member",
      columns: [t.accountId, t.userId],
      foreignColumns: [members.accountId, members.userId],
    }).onDelete("cascade"),
    ...ownedBy(t.accountId),
  ]
)

/**
 * The links that sign somebody in, one row for each mail. It holds hashes alone: whoever reads
 * this table can sign nobody in. Only an operator writes one: `sign-in-links.ts` says how it is used.
 */
export const signInLinks = ktrader.table(
  "sign_in_links",
  {
    accountId: accountId(),
    /** SHA-256 of what the link holds, in hex. */
    linkHash: text("link_hash").notNull(),
    userId: text("user_id").notNull(),
    /** SHA-256 of the cookie of the browser that asked for the mail. */
    browserHash: text("browser_hash").notNull(),
    createdTs: moment("created_ts").notNull(),
    /** Of the link, and once it was opened elsewhere, of the code. */
    expiresTs: moment("expires_ts").notNull(),
    /** When the button behind the link was pressed. It works once. */
    usedTs: moment("used_ts"),
    /** Only after it was pressed in another browser: what the first one has to type. */
    codeHash: text("code_hash"),
    codeTries: integer("code_tries").notNull().default(0),
    /** When somebody came in with it, or when it was called off. */
    doneTs: moment("done_ts"),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.linkHash] }),
    foreignKey({
      name: "sign_in_links_member",
      columns: [t.accountId, t.userId],
      foreignColumns: [members.accountId, members.userId],
    }).onDelete("cascade"),
    uniqueIndex("sign_in_links_hash").on(t.linkHash),
    index("sign_in_links_browser").on(t.browserHash),
    check(
      "sign_in_links_hashes",
      sql`${t.linkHash} ~ '^[0-9a-f]{64}$' and ${t.browserHash} ~ '^[0-9a-f]{64}$' and (${t.codeHash} is null or ${t.codeHash} ~ '^[0-9a-f]{64}$')`
    ),
    ...ownedBy(t.accountId),
  ]
)

/**
 * Which version of a strategy the super user gave to which user. A tenant reads its own
 * rows, and only an operator writes one. No row means no: nothing is shared by itself.
 */
export const strategyShares = ktrader.table(
  "strategy_shares",
  {
    /** The tenant that it is given to. */
    accountId: accountId(),
    userId: text("user_id").notNull(),
    /** As `CatalogVersion.id` and `strategy_versions.id` have it: `name@1`. */
    versionId: text("version_id").notNull(),
    sharedTs: moment("shared_ts").notNull(),
    /** Null while the user may use it. */
    endedTs: moment("ended_ts"),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.userId, t.versionId] }),
    foreignKey({
      name: "strategy_shares_member",
      columns: [t.accountId, t.userId],
      foreignColumns: [members.accountId, members.userId],
    }).onDelete("cascade"),
    check(
      "strategy_shares_version",
      sql`${t.versionId} ~ '^[^@]+@[1-9][0-9]*$'`
    ),
    ...ownedBy(t.accountId),
  ]
)

/**
 * What the super user wrote about a strategy to share it with users, and whether all of them
 * may use it. A tenant sees the rows that it may use now, without the rule, and nobody but an
 * operator writes one. This has nothing to do with a version that is published in the catalog.
 */
export const strategyOffers = ktrader.table(
  "strategy_offers",
  {
    /** `name@1`, as in `strategy_shares`. A rule that the owner saved has `own-<hash>@1`, so a changed one is another. */
    versionId: text("version_id").primaryKey(),
    /** What users read. */
    name: text("name").notNull(),
    explanation: text("explanation").notNull(),
    /** As it was when it was shared. No tenant may read it. */
    rule: jsonb("rule").$type<unknown>().notNull(),
    /** `bodyHash` of the rule. The bots compare what they trade with it. */
    ruleHash: text("rule_hash").notNull(),
    /** What it made in tests and since, as `OfferResults` of `strategy-offers.ts`. Null while nobody wrote it down. */
    results: jsonb("results").$type<unknown>(),
    /** Since when every user may use it. Null while only those in `strategy_shares` may. */
    forAllTs: moment("for_all_ts"),
    updatedTs: moment("updated_ts").notNull(),
  },
  (t) => [
    check(
      "strategy_offers_version",
      sql`${t.versionId} ~ '^[^@]+@[1-9][0-9]*$'`
    ),
    check("strategy_offers_hash", sql`${t.ruleHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "strategy_offers_words",
      sql`btrim(${t.name}) <> '' and btrim(${t.explanation}) <> ''`
    ),
    ...shownWhen(
      sql`${currentAccount} is not null and (${t.forAllTs} is not null or exists (select 1 from ${strategyShares} where ${strategyShares.versionId} = ${t.versionId} and ${strategyShares.accountId} = ${currentAccount} and ${strategyShares.endedTs} is null))`
    ),
  ]
)

/** Who agreed to which version of which document. Only added to. */
export const consents = ktrader.table(
  "consents",
  {
    accountId: accountId(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    document: text("document").notNull(),
    version: text("version").notNull(),
    acceptedTs: moment("accepted_ts").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.userId, t.document, t.version] }),
    ...ownedBy(t.accountId),
  ]
)

/**
 * Who did what. Only added to. The time and the id come from the database, so
 * that whoever is written about here has no say in them.
 */
export const auditLog = ktrader.table(
  "audit_log",
  {
    id: text("id")
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    /** Null for something that is about no single account. */
    accountId: text("account_id").references(() => accounts.id),
    /** `user:<id>` or `operator:<id>`. */
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    ts: moment("ts")
      .notNull()
      // In whole milliseconds, like every moment here: pages of the log are cut at one.
      .default(sql`date_trunc('milliseconds', clock_timestamp())`),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    index("audit_log_account").on(t.accountId, t.ts),
    index("audit_log_ts").on(t.ts),
    // Customers see and write what their own people did. What an operator noted is for operators.
    pgPolicy("account", {
      to: app,
      using: sql`${t.accountId} = ${currentAccount} and ${t.actor} like 'user:%'`,
      withCheck: sql`${t.accountId} = ${currentAccount} and ${t.actor} like 'user:%'`,
    }),
    pgPolicy("operator", {
      to: operator,
      using: sql`true`,
      withCheck: sql`true`,
    }),
  ]
)

/* The catalog */

export const products = ktrader.table(
  "products",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    state: text("state").$type<ProductState>().notNull(),
  },
  (t) => [
    words<ProductState>("products_state", t.state, {
      draft: true,
      on_sale: true,
      retired: true,
    }),
    ...shownWhen(sql`${t.state} <> 'draft'`),
  ]
)

/** What a product opens. A bundle has several. */
export const productGrants = ktrader.table(
  "product_grants",
  {
    productId: text("product_id")
      .notNull()
      .references(() => products.id),
    feature: text("feature").$type<GrantFeature>().notNull(),
    contractTypeId: text("contract_type_id").notNull(),
    /** Only for a strategy, and always there. */
    strategyId: text("strategy_id"),
  },
  (t) => [
    uniqueIndex("product_grants_once").on(
      t.productId,
      t.feature,
      t.contractTypeId,
      sql`coalesce(strategy_id, '')`
    ),
    words<GrantFeature>("product_grants_feature", t.feature, FEATURES),
    check(
      "product_grants_strategy",
      sql`(${t.feature} = 'strategy') = (${t.strategyId} is not null)`
    ),
    // The product's own policy decides: its rows are looked up with the same role.
    ...shownWhen(
      sql`exists (select 1 from ktrader.products p where p.id = ${t.productId})`
    ),
  ]
)

/**
 * A price never changes once it is published: customers keep what they bought.
 * A new price is a new row, and the old one is retired.
 */
export const prices = ktrader.table(
  "prices",
  {
    id: text("id").primaryKey(),
    productId: text("product_id")
      .notNull()
      .references(() => products.id),
    kind: text("kind").$type<PriceKind>().notNull(),
    interval: text("interval").$type<PriceInterval>().notNull(),
    amountCents: integer("amount_cents"),
    /** Of the profit, in 1/100 of a percent. What an empty one means depends on the product: see `docs/platform.md`. */
    shareBps: integer("share_bps"),
    /** What the payment provider calls it. */
    providerPriceId: text("provider_price_id").unique(),
    /** Null while it is a draft. */
    publishedTs: moment("published_ts"),
    /** When it was taken off sale. Whoever has it keeps it. */
    retiredTs: moment("retired_ts"),
  },
  (t) => [
    index("prices_product").on(t.productId),
    words<PriceKind>("prices_kind", t.kind, {
      flat: true,
      profit_share: true,
      flat_and_profit_share: true,
    }),
    words<PriceInterval>("prices_interval", t.interval, {
      month: true,
      year: true,
    }),
    check(
      "prices_amount",
      sql`case when ${t.kind} = 'profit_share' then ${t.amountCents} is null else ${t.amountCents} is not null and ${t.amountCents} >= 0 end`
    ),
    check(
      "prices_share",
      sql`case when ${t.kind} = 'flat' then coalesce(${t.shareBps}, 0) = 0 else ${t.shareBps} is not null and ${t.shareBps} between 1 and 10000 end`
    ),
    ...shownWhen(sql`${t.publishedTs} is not null`),
  ]
)

/** What an account pays for. The payment provider is the source, so only operators and jobs write it. */
export const subscriptions = ktrader.table(
  "subscriptions",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    state: text("state").$type<SubscriptionState>().notNull(),
    providerCustomerId: text("provider_customer_id"),
    providerSubscriptionId: text("provider_subscription_id").unique(),
    /** What is paid for now ends here. */
    periodEndTs: moment("period_end_ts"),
    createdTs: moment("created_ts").notNull(),
    /** When the provider said this. News that is older than what is here is left out. */
    updatedTs: moment("updated_ts").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    words<SubscriptionState>("subscriptions_state", t.state, {
      trialing: true,
      active: true,
      past_due: true,
      paused: true,
      ended: true,
    }),
    ...ownedBy(t.accountId),
  ]
)

export const subscriptionItems = ktrader.table(
  "subscription_items",
  {
    accountId: accountId(),
    subscriptionId: text("subscription_id").notNull(),
    priceId: text("price_id")
      .notNull()
      .references(() => prices.id),
    providerItemId: text("provider_item_id"),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.subscriptionId, t.priceId] }),
    foreignKey({
      columns: [t.accountId, t.subscriptionId],
      foreignColumns: [subscriptions.accountId, subscriptions.id],
    }).onDelete("cascade"),
    ...ownedBy(t.accountId),
  ]
)

/** What an account may use, and from when until when. */
export const accessGrants = ktrader.table(
  "access_grants",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    feature: text("feature").$type<GrantFeature>().notNull(),
    contractTypeId: text("contract_type_id").notNull(),
    /** Only for a strategy, and always there. */
    strategyId: text("strategy_id"),
    fromTs: moment("from_ts").notNull(),
    /** Null for one without an end. */
    untilTs: moment("until_ts"),
    source: text("source").$type<GrantSource>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    words<GrantFeature>("access_grants_feature", t.feature, FEATURES),
    words<GrantSource>("access_grants_source", t.source, {
      subscription: true,
      operator: true,
    }),
    check(
      "access_grants_strategy",
      sql`(${t.feature} = 'strategy') = (${t.strategyId} is not null)`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** What the payment provider sent. Its own id is the key, so an event that arrives twice counts once. */
export const billingEvents = ktrader.table(
  "billing_events",
  {
    id: text("id").primaryKey(),
    receivedTs: moment("received_ts").notNull(),
    /** Null until everything it asked for is done. */
    handledTs: moment("handled_ts"),
  },
  operatorsOnly
)

/* What may be sold */

/** What each data source allows, and which document says so. No row means no. */
export const sourceRights = ktrader.table(
  "source_rights",
  {
    source: text("source").notNull(),
    use: text("use").$type<SourceUse>().notNull(),
    /** Null for a right without an end. */
    untilTs: moment("until_ts"),
    evidence: text("evidence").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.use] }),
    words<SourceUse>("source_rights_use", t.use, {
      internal: true,
      derived: true,
      display: true,
    }),
    check("source_rights_evidence", sql`${t.evidence} <> ''`),
    ...operatorsOnly(),
  ]
)

/** What waits for a permission from outside. No row means shut. */
export const launchGates = ktrader.table(
  "launch_gates",
  {
    gate: text("gate").$type<Gate>().primaryKey(),
    open: boolean("open").notNull(),
    evidence: text("evidence"),
    changedBy: text("changed_by").notNull(),
    changedTs: moment("changed_ts").notNull(),
  },
  (t) => [
    words<Gate>("launch_gates_gate", t.gate, {
      signals: true,
      bots: true,
      profit_share: true,
    }),
    check(
      "launch_gates_evidence",
      sql`not ${t.open} or coalesce(${t.evidence}, '') <> ''`
    ),
    ...shownWhen(sql`true`),
  ]
)

export const contractTypeState = ktrader.table(
  "contract_type_state",
  {
    contractTypeId: text("contract_type_id").primaryKey(),
    onSale: boolean("on_sale").notNull(),
    /** How many bots there is room for. Null for no limit. */
    places: integer("places"),
    changedTs: moment("changed_ts").notNull(),
  },
  () => shownWhen(sql`true`)
)

/* Market work: the same for everybody */

/** Every signal ever given. Never changed and never removed. */
export const signals = ktrader.table(
  "signals",
  {
    id: text("id").primaryKey(),
    contractTypeId: text("contract_type_id").notNull(),
    strategyId: text("strategy_id").notNull(),
    strategyVersion: integer("strategy_version").notNull(),
    strategyChecksum: text("strategy_checksum").notNull(),
    ticker: text("ticker").notNull(),
    eventTicker: text("event_ticker").notNull(),
    ts: moment("ts").notNull(),
    expiresTs: moment("expires_ts").notNull(),
    side: text("side").$type<Side>().notNull(),
    odds: doublePrecision("odds").notNull(),
    price: integer("price").notNull(),
    maxPrice: integer("max_price").notNull(),
    edge: doublePrecision("edge").notNull(),
    /** How many contracts the order book can take before the edge is gone. */
    capacity: qty("capacity").notNull(),
    modelVersion: text("model_version").notNull(),
  },
  (t) => [
    index("signals_contract_type").on(t.contractTypeId, t.ts),
    index("signals_strategy").on(t.strategyId, t.ts),
    // It takes a grant for signals and one that names the strategy. Whether a strategy
    // is on sale is not known here yet, so the first alone shows nothing.
    ...shownWhen(
      sql`exists (select 1 from ktrader.access_grants g where g.account_id = ${currentAccount} and g.contract_type_id = ${t.contractTypeId} and g.feature = 'signals' and g.from_ts <= now() and (g.until_ts is null or g.until_ts > now())) and exists (select 1 from ktrader.access_grants g where g.account_id = ${currentAccount} and g.contract_type_id = ${t.contractTypeId} and g.strategy_id = ${t.strategyId} and g.from_ts <= now() and (g.until_ts is null or g.until_ts > now()))`
    ),
  ]
)

export const signalResults = ktrader.table(
  "signal_results",
  {
    signalId: text("signal_id")
      .primaryKey()
      .references(() => signals.id),
    result: text("result").$type<Side>().notNull(),
    /** For one contract, after fees. */
    profit: micros("profit").notNull(),
    settledTs: moment("settled_ts").notNull(),
  },
  // The signal's own policy decides: its rows are looked up with the same role.
  (t) =>
    shownWhen(
      sql`exists (select 1 from ktrader.signals s where s.id = ${t.signalId})`
    )
)

/* Bots */

/**
 * A customer's key at an exchange, encrypted. The role for customers may write
 * `encrypted_key` and not read it back.
 */
export const tradingConnections = ktrader.table(
  "trading_connections",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    exchange: text("exchange").$type<"kalshi" | "kalshi_demo">().notNull(),
    /** Null for a key that is not locked to one. */
    subaccount: integer("subaccount"),
    /** Null once it is revoked. */
    encryptedKey: text("encrypted_key"),
    keyName: text("key_name").notNull(),
    scopes: text("scopes").array().notNull(),
    /** The last time the exchange accepted it. */
    checkedTs: moment("checked_ts"),
    state: text("state").$type<ConnectionState>().notNull(),
    /** What kind of key it is. Null for one from before this was written down. */
    keyType: text("key_type").$type<KeyType>(),
    /** The first and the last characters of its ID. */
    keyHint: text("key_hint"),
    addedTs: moment("added_ts"),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    words<KeyType>("trading_connections_key_type", t.keyType, {
      ed25519: true,
      rsa: true,
    }),
    words<"kalshi" | "kalshi_demo">(
      "trading_connections_exchange",
      t.exchange,
      {
        kalshi: true,
        kalshi_demo: true,
      }
    ),
    words<ConnectionState>("trading_connections_state", t.state, {
      active: true,
      failing: true,
      revoked: true,
    }),
    check(
      "trading_connections_key",
      sql`(${t.state} = 'revoked') = (${t.encryptedKey} is null)`
    ),
    ...ownedBy(t.accountId),
  ]
)

export const bots = ktrader.table(
  "bots",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    contractTypeId: text("contract_type_id").notNull(),
    /** Null for a bot that only trades on paper. */
    connectionId: text("connection_id"),
    mode: text("mode").$type<RunMode>().notNull(),
    limits: jsonb("limits").$type<RiskLimits>().notNull(),
    /** Null until the customer has chosen what it trades. */
    plan: jsonb("plan").$type<BotStrategy>(),
    state: text("state").$type<BotPlace>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    // The account is part of it, so a bot can never use somebody else's key.
    foreignKey({
      columns: [t.accountId, t.connectionId],
      foreignColumns: [tradingConnections.accountId, tradingConnections.id],
    }),
    words<RunMode>("bots_mode", t.mode, {
      paper: true,
      demo: true,
      live: true,
    }),
    words<BotPlace>("bots_state", t.state, { active: true, archived: true }),
    check(
      "bots_connection",
      sql`${t.mode} = 'paper' or ${t.connectionId} is not null`
    ),
    ...ownedBy(t.accountId),
  ]
)

const botId = () => text("bot_id").notNull()

/**
 * What a bot has to remember, and the lease of the one process that may run it.
 * A save names the version it read and fails when that has moved on.
 */
export const botState = ktrader.table(
  "bot_state",
  {
    accountId: accountId(),
    botId: botId(),
    version: bigint("version", { mode: "number" }).notNull(),
    /** Null while nobody runs it. */
    holder: text("holder"),
    leaseUntil: moment("lease_until").notNull(),
    body: jsonb("body").$type<unknown>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.botId] }),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

/** What a bot says about itself. Only the bot writes it. */
export const botStatus = ktrader.table(
  "bot_status",
  {
    accountId: accountId(),
    botId: botId(),
    /** The last sign of life. */
    ts: moment("ts").notNull(),
    body: jsonb("body").$type<unknown>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.botId] }),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

/** What the customer wants from a bot. No row means off. */
export const botControl = ktrader.table(
  "bot_control",
  {
    accountId: accountId(),
    botId: botId(),
    /** See `botState`: the page and the bot both write this one. */
    version: bigint("version", { mode: "number" }).notNull(),
    updatedTs: moment("updated_ts").notNull(),
    body: jsonb("body").$type<unknown>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.botId] }),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

/** The chain of `bot-signals.ts`, one row a line. Only added to. */
export const botSignalLog = ktrader.table(
  "bot_signal_log",
  {
    accountId: accountId(),
    botId: botId(),
    seq: integer("seq").notNull(),
    prev: text("prev").notNull(),
    hash: text("hash").notNull(),
    line: jsonb("line").$type<SignalLine>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.botId, t.seq] }),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

/* Profit share. Each contract type of an account stands alone. */

/** The running total of one account in one contract type, and the highest it was ever billed up to. */
export const profitGroups = ktrader.table(
  "profit_groups",
  {
    accountId: accountId(),
    contractTypeId: text("contract_type_id").notNull(),
    highWater: micros("high_water").notNull(),
    total: micros("total").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.contractTypeId] }),
    check(
      "profit_groups_high_water",
      sql`${t.highWater} >= 0 and ${t.highWater} >= ${t.total}`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** One month of one group. Once it is final only the invoice can be added. */
export const profitStatements = ktrader.table(
  "profit_statements",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    /** Names the group, together with the account. */
    contractTypeId: text("contract_type_id").notNull(),
    /** As in `2027-01`. */
    month: text("month").notNull(),
    netProfit: micros("net_profit").notNull(),
    billable: micros("billable").notNull(),
    feeCents: bigint("fee_cents", { mode: "number" }).notNull(),
    state: text("state").$type<StatementState>().notNull(),
    providerInvoiceId: text("provider_invoice_id"),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    unique("profit_statements_month").on(
      t.accountId,
      t.contractTypeId,
      t.month
    ),
    foreignKey({
      columns: [t.accountId, t.contractTypeId],
      foreignColumns: [profitGroups.accountId, profitGroups.contractTypeId],
    }),
    words<StatementState>("profit_statements_state", t.state, {
      draft: true,
      in_review: true,
      final: true,
      charged: true,
    }),
    check(
      "profit_statements_month_word",
      sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`
    ),
    check(
      "profit_statements_amounts",
      sql`${t.billable} >= 0 and ${t.feeCents} >= 0`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** What each price brought to a statement, and the rate it was billed at. */
export const statementParts = ktrader.table(
  "statement_parts",
  {
    accountId: accountId(),
    statementId: text("statement_id").notNull(),
    priceId: text("price_id")
      .notNull()
      .references(() => prices.id),
    netProfit: micros("net_profit").notNull(),
    shareBps: integer("share_bps").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.statementId, t.priceId] }),
    foreignKey({
      columns: [t.accountId, t.statementId],
      foreignColumns: [profitStatements.accountId, profitStatements.id],
    }).onDelete("cascade"),
    check("statement_parts_share", sql`${t.shareBps} between 0 and 10000`),
    ...ownedBy(t.accountId),
  ]
)

/** The closed trades behind a statement. The statement is no part of the key: a trade counts in one of them only. */
export const statementTrades = ktrader.table(
  "statement_trades",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    statementId: text("statement_id").notNull(),
    botId: botId(),
    priceId: text("price_id")
      .notNull()
      .references(() => prices.id),
    ticker: text("ticker").notNull(),
    closedTs: moment("closed_ts").notNull(),
    /** Before the exchange's fees. */
    profit: micros("profit").notNull(),
    fees: micros("fees").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    index("statement_trades_statement").on(t.accountId, t.statementId),
    foreignKey({
      columns: [t.accountId, t.statementId],
      foreignColumns: [profitStatements.accountId, profitStatements.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.accountId, t.botId],
      foreignColumns: [bots.accountId, bots.id],
    }),
    ...ownedBy(t.accountId),
  ]
)

/** What an operator added or took off, and why. A mistake in a final statement is put right in a later one. */
export const statementAdjustments = ktrader.table(
  "statement_adjustments",
  {
    accountId: accountId(),
    id: text("id").notNull(),
    statementId: text("statement_id").notNull(),
    priceId: text("price_id")
      .notNull()
      .references(() => prices.id),
    amount: micros("amount").notNull(),
    /** The customer reads this. */
    reason: text("reason").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.id] }),
    index("statement_adjustments_statement").on(t.accountId, t.statementId),
    foreignKey({
      columns: [t.accountId, t.statementId],
      foreignColumns: [profitStatements.accountId, profitStatements.id],
    }).onDelete("cascade"),
    ...ownedBy(t.accountId),
  ]
)
