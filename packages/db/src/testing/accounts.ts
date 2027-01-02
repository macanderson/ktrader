/**
 * Made-up customers with a row in every table that customers have. All of them
 * use the same ids, and the number of the customer is in everything else.
 */
import { DEFAULT_LIMITS, type SignalLine } from "@ktrader/core"

import { addBenchMoves } from "../bench-moves"
import { addConnection } from "../connections"
import { createAccount, giveConsent } from "../accounts"
import { type AccessGrant, saveGrant, saveSubscription } from "../access"
import { noteForAccount } from "../audit"
import { chainSignal, NO_SIGNALS } from "../bot-signals"
import { publishPrice, savePrice, saveProduct } from "../catalog"
import type { Db } from "../client"
import {
  appendLog,
  type Bot,
  saveBot,
  saveControl,
  takeLease,
  writeStatus,
} from "../customer-bots"
import { deleteWholeRun } from "../deleted-runs"
import { addReading } from "../experiment-readings"
import { setSteps } from "../experiment-steps"
import { registerExperiment } from "../experiments"
import {
  saveAlerts,
  saveBotHistory,
  saveCredential,
  saveRule,
  saveSetting,
  recordTrial,
} from "../personal"
import {
  addAdjustment,
  addStatementTrades,
  openStatement,
  saveStatementSums,
  type StatementTrade,
} from "../profit"
import { accounts, members, users } from "../schema"
import { addSignInLink, noteInvited } from "../sign-in-links"
import type { StoredSignal } from "../signals"
import { shareStrategy } from "../strategy-shares"
import {
  addStrategyVersion,
  linkExperimentStrategy,
  registerStrategy,
} from "../strategies"
import { type Operator, withAccount, withOperator } from "../tenancy"
import { saveUserProfile } from "../tenant-users"
import type { AccountViewer, Viewer } from "../viewer"
import {
  benchMove,
  experimentWish,
  fill,
  newsItem,
  NOW,
  order,
  readingWish,
  RULE,
  run,
  strategyWish,
  trial,
  versionWish,
} from "./samples"

export const OPERATOR: Operator = { operatorId: "tester" }
export const TYPE = "test-15m"
export const DAY = 86_400_000
export const isAnything = (_value: unknown): _value is unknown => true

export const customer = (n: number): AccountViewer => ({
  accountId: `account-${n}`,
  userId: `person-${n}`,
  role: "member",
})

export const grant = (changes: Partial<AccessGrant> = {}): AccessGrant => ({
  accountId: "account-1",
  id: "grant",
  feature: "signals",
  contractTypeId: TYPE,
  strategyId: null,
  fromTs: 0,
  untilTs: null,
  source: "operator",
  ...changes,
})

export const signal = (changes: Partial<StoredSignal> = {}): StoredSignal => ({
  id: "signal-1",
  contractTypeId: TYPE,
  strategyId: "sold",
  strategyVersion: 1,
  strategyChecksum: "r1-0000000000000000000000000000",
  ticker: "TEST-A",
  eventTicker: "TEST",
  ts: NOW,
  expiresTs: NOW + 60_000,
  side: "yes",
  odds: 0.1 + 0.2,
  price: 5_600,
  maxPrice: 5_900,
  edge: 123.45,
  capacity: 10_000,
  modelVersion: "test-1",
  ...changes,
})

export const bot = (changes: Partial<Bot> = {}): Omit<Bot, "accountId"> => ({
  id: "bot",
  contractTypeId: TYPE,
  connectionId: null,
  mode: "paper",
  limits: DEFAULT_LIMITS,
  plan: null,
  state: "active",
  ...changes,
})

export const trade = (
  changes: Partial<StatementTrade> = {}
): StatementTrade => ({
  id: "trade",
  botId: "bot",
  priceId: "price",
  ticker: "TEST-A",
  closedTs: NOW,
  profit: 1_000_000,
  fees: 20_000,
  ...changes,
})

export const line = (ts: number): SignalLine => ({
  kind: "run",
  ts,
  runId: "run-1",
  mode: "paper",
  rule: { checksum: "r1-0f3a9c2d41b7e85c6a1d9e04b3f7", counted: true },
  limits: DEFAULT_LIMITS,
})

/** One product with one published price. */
export const fillCatalog = (db: Db): Promise<void> =>
  withOperator(
    OPERATOR,
    "test",
    async (scope) => {
      await saveProduct(scope, {
        id: "product",
        name: "Signals",
        state: "on_sale",
        grants: [
          { feature: "signals", contractTypeId: TYPE, strategyId: null },
        ],
      })
      await savePrice(scope, {
        id: "price",
        productId: "product",
        kind: "flat_and_profit_share",
        interval: "month",
        amountCents: 1,
        shareBps: 100,
        providerPriceId: null,
      })
      await publishPrice(scope, "price", NOW)
    },
    db
  )

/** Makes customer `n` and gives it a row in every table. Needs the catalog. */
export async function fillAccount(db: Db, n: number): Promise<AccountViewer> {
  const viewer = customer(n)
  const { accountId, userId } = viewer
  await withOperator(
    OPERATOR,
    "test",
    async (scope) => {
      await createAccount(
        scope,
        { id: accountId, name: `Customer ${n}`, ownerId: userId },
        NOW
      )
      await saveUserProfile(scope, {
        ...{ accountId, userId, email: `person-${n}@example.com` },
        ...{ firstName: `First ${n}`, lastName: `Last ${n}` },
      })
      await addSignInLink(
        scope,
        {
          ...{ accountId, userId },
          linkHash: String(n).padStart(64, "a"),
          browserHash: String(n).padStart(64, "b"),
          expiresTs: NOW + DAY,
        },
        NOW
      )
      await noteInvited(scope, { accountId, userId }, NOW)
      await shareStrategy(
        scope,
        { accountId, userId, versionId: `given-${n}@1` },
        NOW
      )
      await saveGrant(scope, grant({ accountId }))
      await saveSubscription(scope, {
        accountId,
        id: "subscription",
        state: "active",
        providerCustomerId: null,
        providerSubscriptionId: `provider-${n}`,
        periodEndTs: null,
        createdTs: NOW,
        updatedTs: NOW,
        items: [{ priceId: "price", providerItemId: null }],
      })
    },
    db
  )
  await withAccount(
    viewer,
    async (scope) => {
      const { db: tx } = scope
      await giveConsent(scope, { document: "terms", version: "1" }, NOW)
      await noteForAccount(scope, { action: "test" })
      await addConnection(scope, {
        id: "connection",
        exchange: "kalshi_demo",
        subaccount: null,
        encryptedKey: `sealed-${n}`,
        keyName: `Key ${n}`,
        scopes: ["read"],
        checkedTs: null,
        keyType: null,
        keyHint: null,
        addedTs: null,
      })
      await saveBot(scope, bot())
      const lease = { holder: `worker-${n}`, now: NOW, until: NOW + 1 }
      await takeLease(scope, "bot", lease, { n }, isAnything)
      await writeStatus(scope, "bot", { ts: NOW, body: { n } })
      await saveControl(scope, "bot", { version: null, body: { n } }, NOW)
      await appendLog(scope, "bot", [chainSignal(NO_SIGNALS, line(NOW + n))])
      await saveSetting(tx, viewer, "theme", n, NOW)
      await saveRule(tx, viewer, { id: "rule", name: "", rule: RULE }, NOW)
      await recordTrial(tx, viewer, trial())
      await registerExperiment(tx, viewer, experimentWish(), NOW)
      const experimentId = experimentWish().id
      await addReading(tx, viewer, readingWish({ value: n }), NOW)
      await setSteps(tx, viewer, experimentId, [{ text: `Step ${n}` }])
      await registerStrategy(tx, viewer, strategyWish(), NOW)
      await addStrategyVersion(tx, viewer, "sample-strategy", versionWish(n))
      await linkExperimentStrategy(tx, viewer, {
        experimentId,
        versionId: "sample-strategy@1",
        role: "tests",
      })
      await addBenchMoves(tx, viewer, [benchMove({ name: `Move ${n}` })])
      await saveBotHistory(tx, viewer, {
        run: run(),
        botId: "bot",
        orders: [order()],
        fills: [fill()],
        equity: [{ ts: NOW, pnl: n }],
      })
      await saveBotHistory(tx, viewer, {
        run: run({ id: "deleted" }),
        orders: [],
        fills: [],
        equity: [],
      })
      await deleteWholeRun(tx, viewer, "deleted")
      await saveAlerts(tx, viewer, [
        { id: "alert", ts: NOW, kind: "news", item: newsItem() },
      ])
      await saveCredential(tx, viewer, {
        vaultEntry: "env:TEST",
        exchange: "kalshi",
        permission: "read",
        createdTs: NOW,
        checkedTs: null,
      })
    },
    db
  )
  await withOperator(
    OPERATOR,
    "test",
    async (scope) => {
      await openStatement(scope, {
        accountId,
        id: "statement",
        contractTypeId: TYPE,
        month: "2027-01",
      })
      await addStatementTrades(scope, accountId, "statement", [trade()])
      await addAdjustment(scope, accountId, "statement", {
        id: "adjustment",
        priceId: "price",
        amount: n,
        reason: `Reason ${n}`,
      })
      await saveStatementSums(scope, accountId, "statement", {
        parts: [{ priceId: "price", netProfit: 980_000 + n, shareBps: 100 }],
        netProfit: 980_000 + n,
        billable: 980_000 + n,
        feeCents: 0,
      })
    },
    db
  )
  return viewer
}

/** Everything that is wrong with an error, down to what Postgres itself said. */
export function reasonOf(error: unknown): string {
  let text = ""
  for (let e = error; e instanceof Error; e = e.cause) text += `${e.message}\n`
  return text
}

/** A tenant with its one user and nothing else. For a database without roles, as most tests have. */
export async function addTenant(
  db: Db,
  { accountId = "", userId, role }: Viewer
): Promise<void> {
  const active = { state: "active", createdTs: NOW } as const
  await db
    .insert(accounts)
    .values({ id: accountId, name: accountId, ...active })
    .onConflictDoNothing()
  await db.insert(users).values({ id: userId, role }).onConflictDoNothing()
  await db.insert(members).values({ accountId, userId, role: "owner" })
}
