/** What the modules for customers do, and what Postgres refuses whoever asks. */
import type { SignalEntry } from "@ktrader/core"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  findSubscription,
  handleBillingEvent,
  listGrants,
  listSubscriptions,
  saveGrant,
  saveSubscription,
  type Subscription,
} from "./access"
import {
  createAccount,
  giveConsent,
  listAccounts,
  listConsents,
  listMembers,
  listMemberships,
  readAccount,
  removeMember,
  renameAccount,
  saveMember,
  setAccountState,
} from "./accounts"
import { listAllAudit, listAudit, noteForAccount } from "./audit"
import { chainSignal, checkSignals, NO_SIGNALS } from "./bot-signals"
import {
  listPrices,
  listProducts,
  publishPrice,
  readContractTypeStates,
  retirePrice,
  savePrice,
  saveContractTypeState,
  saveProduct,
} from "./catalog"
import { isNumber, shape } from "./check"
import { type Db, ensureSchema, sqlState } from "./client"
import {
  addConnection,
  KeyInUseError,
  listConnections,
  noteConnectionCheck,
  readEncryptedKey,
  revokeConnection,
  setOnlyConnection,
} from "./connections"
import {
  appendLog,
  listActiveBots,
  listBots,
  readBot,
  readControl,
  readLog,
  readState,
  readStatus,
  releaseLease,
  saveBot,
  saveControl,
  saveState,
  takeLease,
  writeStatus,
} from "./customer-bots"
import {
  listGates,
  listRights,
  readGates,
  removeRight,
  saveRight,
  setGate,
} from "./gates"
import { listFills, listOrders, listRuns, saveBotHistory } from "./personal"
import {
  addAdjustment,
  addStatementTrades,
  chargeStatement,
  finalizeStatement,
  listProfitGroups,
  listStatements,
  openStatement,
  readStatement,
  reviewStatement,
  saveStatementSums,
} from "./profit"
import { signalResults } from "./schema"
import { listSignals, recordSignalResults, recordSignals } from "./signals"
import {
  type AccountScope,
  type OperatorScope,
  withAccount,
  within,
  withOperator,
} from "./tenancy"
import {
  bot,
  customer,
  DAY,
  fillAccount,
  fillCatalog,
  grant,
  line,
  OPERATOR,
  signal,
  trade,
  TYPE,
} from "./testing/accounts"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "./testing/database"
import { fill, NOW, order, run } from "./testing/samples"

const one = customer(1)
const two = customer(2)

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  await startOver(test)
  await fillCatalog(db)
})

const asOne = <T>(work: (scope: AccountScope) => Promise<T>) =>
  withAccount(one, work, db)
const asTwo = <T>(work: (scope: AccountScope) => Promise<T>) =>
  withAccount(two, work, db)
const asOperator = <T>(work: (scope: OperatorScope) => Promise<T>) =>
  withOperator(OPERATOR, "test", work, db)
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => sqlState(error)
  )
/** What Postgres says when something that is final would change. */
const REFUSED = "23001"
const TAKEN = "23505"

describe("accounts", () => {
  it("are made with an owner, renamed, suspended and listed", async () => {
    await asOperator((scope) =>
      createAccount(scope, { id: "account-1", name: "A", ownerId: "p" }, NOW)
    )
    await asOne((scope) => renameAccount(scope, "B"))
    await asOperator((scope) =>
      setAccountState(scope, "account-1", "suspended")
    )
    const account = {
      id: "account-1",
      name: "B",
      state: "suspended",
      createdTs: NOW,
    }
    expect(await asOne(readAccount)).toEqual(account)
    expect(await asTwo(readAccount)).toBe(null)
    const { rows } = await asOperator((scope) => listAccounts(scope))
    expect(rows).toContainEqual(account)
    expect(rows).toHaveLength(2)
    expect(
      await codeOf(
        asOperator((scope) =>
          createAccount(scope, { id: "account-1", name: "", ownerId: "q" }, NOW)
        )
      )
    ).toBe(TAKEN)
  })

  it("have members, and a person finds the accounts they belong to", async () => {
    await fillAccount(db, 1)
    await fillAccount(db, 2)
    const shared = { accountId: "account-2", userId: "person-1" }
    await asOperator((scope) =>
      saveMember(scope, { ...shared, role: "member" })
    )
    expect(
      await asOperator((scope) => listMemberships(scope, "person-1"))
    ).toEqual([
      { accountId: "account-1", userId: "person-1", role: "owner" },
      { ...shared, role: "member" },
    ])
    expect(await asTwo(listMembers)).toHaveLength(2)
    await asOperator((scope) => removeMember(scope, shared))
    expect(await asTwo(listMembers)).toEqual([
      { accountId: "account-2", userId: "person-2", role: "owner" },
    ])
  })

  it("keep the first moment of a consent", async () => {
    await fillAccount(db, 1)
    const terms = { document: "terms", version: "1" }
    await asOne((scope) => giveConsent(scope, terms, NOW + 5))
    await asOne((scope) =>
      giveConsent(scope, { ...terms, version: "2" }, NOW + 6)
    )
    expect(
      (await asOne(listConsents)).map(({ version, acceptedTs }) => [
        version,
        acceptedTs,
      ])
    ).toEqual([
      ["2", NOW + 6],
      ["1", NOW],
    ])
  })
})

it("the audit log is read page by page without a gap", async () => {
  await fillAccount(db, 1)
  await asOne(async (scope) => {
    for (let i = 0; i < 5; i++)
      await noteForAccount(scope, { action: "step", target: String(i) })
  })
  const found: string[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof listAudit>> = await asOne((scope) =>
      listAudit(scope, { cursor, limit: 2 })
    )
    found.push(...page.rows.map(({ id }) => id))
    cursor = page.next
  } while (cursor !== null && found.length < 100)
  const { rows } = await asOne((scope) => listAudit(scope))
  expect(found).toEqual(rows.map(({ id }) => id))
  expect(rows.filter(({ action }) => action === "step")).toHaveLength(5)
})

describe("the catalog", () => {
  const draft = {
    id: "next",
    productId: "product",
    kind: "flat" as const,
    interval: "month" as const,
    amountCents: 5,
    shareBps: null,
    providerPriceId: null,
  }

  it("shows customers what is not a draft", async () => {
    await asOperator(async (scope) => {
      await saveProduct(scope, {
        id: "secret",
        name: "Later",
        state: "draft",
        grants: [{ feature: "bot", contractTypeId: TYPE, strategyId: null }],
      })
      await savePrice(scope, draft)
    })
    expect(await asOne(listProducts)).toEqual([
      {
        id: "product",
        name: "Signals",
        state: "on_sale",
        grants: [
          { feature: "signals", contractTypeId: TYPE, strategyId: null },
        ],
      },
    ])
    expect((await asOne(listPrices)).map(({ id }) => id)).toEqual(["price"])
    expect(await asOperator(listProducts)).toHaveLength(2)
    expect(await asOperator(listPrices)).toHaveLength(2)
  })

  it("never changes a published price, and takes it off sale once", async () => {
    const save = (amountCents: number) =>
      asOperator((scope) => savePrice(scope, { ...draft, amountCents }))
    await save(5)
    await save(6)
    expect(await asOperator((s) => publishPrice(s, "next", NOW))).toBe(true)
    expect(await asOperator((s) => publishPrice(s, "next", NOW + 1))).toBe(
      false
    )
    expect(await codeOf(save(7))).toBe(REFUSED)
    for (const statement of [
      "update ktrader.prices set amount_cents = 1 where id = 'next'",
      "update ktrader.prices set published_ts = null where id = 'next'",
      "delete from ktrader.prices where id = 'next'",
    ])
      expect(await codeOf(test.postgres.exec(statement)), statement).toBe(
        REFUSED
      )
    expect(await asOperator((s) => retirePrice(s, "next", NOW + 2))).toBe(true)
    expect(await asOperator((s) => retirePrice(s, "next", NOW + 3))).toBe(false)
    expect(
      (await asOne(listPrices)).find(({ id }) => id === "next")
    ).toMatchObject({ amountCents: 6, publishedTs: NOW, retiredTs: NOW + 2 })
  })

  it("refuses a price or a grant that makes no sense", async () => {
    for (const wrong of [
      { amountCents: null },
      { amountCents: -1 },
      { kind: "profit_share" as const },
      { kind: "profit_share" as const, amountCents: null },
      { kind: "flat_and_profit_share" as const, shareBps: 0 },
      { shareBps: 1 },
      { shareBps: 10_001 },
    ])
      expect(
        await codeOf(
          asOperator((scope) => savePrice(scope, { ...draft, ...wrong }))
        )
      ).toBe("23514")
    expect(
      await codeOf(
        asOperator((scope) =>
          saveGrant(scope, grant({ accountId: "owner", strategyId: "x" }))
        )
      )
    ).toBe("23514")
  })

  it("remembers what is on sale", async () => {
    const state = { onSale: true, places: 5, changedTs: NOW }
    await asOperator(async (scope) => {
      await saveContractTypeState(scope, TYPE, { ...state, onSale: false })
      await saveContractTypeState(scope, TYPE, state)
    })
    expect(await asOne(readContractTypeStates)).toEqual({ [TYPE]: state })
  })
})

describe("access", () => {
  beforeEach(() => fillAccount(db, 1))
  const paid = (changes: Partial<Subscription> = {}): Subscription => ({
    accountId: "account-1",
    id: "subscription",
    state: "active",
    providerCustomerId: "customer",
    providerSubscriptionId: "provider-1",
    periodEndTs: NOW + 30 * DAY,
    createdTs: NOW,
    updatedTs: NOW,
    items: [{ priceId: "price", providerItemId: "item" }],
    ...changes,
  })

  it("keeps a grant on record when it ends", async () => {
    const ended = grant({ untilTs: NOW, source: "subscription" })
    await asOperator((scope) => saveGrant(scope, ended))
    expect(await asOne(listGrants)).toEqual([ended])
  })

  it("takes news of a subscription in the order in which it happened", async () => {
    const save = (changes: Partial<Subscription>) =>
      asOperator((scope) => saveSubscription(scope, paid(changes)))
    const latest = { state: "past_due", updatedTs: NOW + 9 } as const
    expect(await save(latest)).toBe(true)
    expect(await save({ updatedTs: NOW + 5, items: [] })).toBe(false)
    expect(await asOne(listSubscriptions)).toEqual([paid(latest)])
    expect(
      await asOperator((scope) => findSubscription(scope, "provider-1"))
    ).toMatchObject({ accountId: "account-1", state: "past_due" })
    expect(await save({ updatedTs: NOW + 10, items: [] })).toBe(true)
    expect((await asOne(listSubscriptions))[0]?.items).toEqual([])
  })

  it("does what a payment event asks for once, and again after a failure", async () => {
    let times = 0
    const deliver = (work = () => Promise.resolve()) =>
      asOperator((scope) =>
        handleBillingEvent(scope, "event-1", NOW, async () => {
          times += 1
          await work()
        })
      )
    await expect(
      deliver(() => Promise.reject(new Error("no")))
    ).rejects.toThrow("no")
    expect(await deliver()).toBe(true)
    expect(await deliver()).toBe(false)
    expect(times).toBe(2)
    const { rows } = await test.postgres.query(
      "select id from ktrader.billing_events"
    )
    expect(rows).toEqual([{ id: "event-1" }])
  })
})

describe("gates and rights", () => {
  it("are shut until somebody opens them on record", async () => {
    const shut = { signals: false, bots: false, profit_share: false }
    expect(await asOne(readGates)).toEqual(shut)
    const open = (evidence: string | null) =>
      asOperator((scope) =>
        setGate(scope, { gate: "bots", open: true, evidence }, NOW)
      )
    for (const none of ["", null])
      expect(await codeOf(open(none))).toBe("23514")
    await open("letter-1")
    expect(await asOne(readGates)).toEqual({ ...shut, bots: true })
    expect(await asOperator(listGates)).toEqual([
      {
        gate: "bots",
        open: true,
        evidence: "letter-1",
        changedBy: "tester",
        changedTs: NOW,
      },
    ])
    const { rows } = await asOperator((scope) => listAllAudit(scope))
    expect(rows.find(({ action }) => action === "gate.open")).toMatchObject({
      actor: "operator:tester",
      target: "bots",
      detail: { evidence: "letter-1" },
    })
  })

  it("keep one right for each use of a source", async () => {
    const right = {
      source: "kraken",
      use: "internal",
      untilTs: null,
      evidence: "terms",
    } as const
    await asOperator((scope) => saveRight(scope, right))
    await asOperator((scope) => saveRight(scope, { ...right, untilTs: NOW }))
    expect(await asOperator(listRights)).toEqual([{ ...right, untilTs: NOW }])
    await asOperator((scope) => removeRight(scope, right))
    expect(await asOperator(listRights)).toEqual([])
  })
})

describe("signals", () => {
  const idsFor = async (who: typeof asOne) =>
    (await who((scope) => listSignals(scope))).rows.map(({ id }) => id)

  it("are stored once, and so are their results", async () => {
    await recordSignals(db, [signal(), signal({ id: "signal-2", ts: NOW + 1 })])
    await recordSignals(db, [signal({ price: 1 })])
    const result = { result: "yes", profit: 5, settledTs: NOW + 9 } as const
    await recordSignalResults(db, [{ ...result, signalId: "signal-1" }])
    await recordSignalResults(db, [
      { ...result, signalId: "signal-1", profit: 6 },
    ])
    const all = await asOperator((scope) => listSignals(scope))
    expect(all.rows).toEqual([
      { ...signal({ id: "signal-2", ts: NOW + 1 }), result: null },
      { ...signal(), result },
    ])
    const missed = await asOperator((scope) =>
      listSignals(scope, { after: NOW, contractTypeId: TYPE })
    )
    expect(missed.rows.map(({ id }) => id)).toEqual(["signal-2"])
  })

  it("go only to whoever has a grant for signals and one that names the strategy", async () => {
    await fillAccount(db, 1)
    await fillAccount(db, 2)
    await recordSignals(db, [
      signal({ id: "one" }),
      signal({ id: "two", strategyId: "second" }),
      signal({ id: "elsewhere", contractTypeId: "other" }),
    ])
    await recordSignalResults(
      db,
      ["one", "two", "elsewhere"].map((signalId) => ({
        signalId,
        result: "no" as const,
        profit: 0,
        settledTs: NOW,
      }))
    )
    const give = (changes: Parameters<typeof grant>[0]) =>
      asOperator((scope) => saveGrant(scope, grant(changes)))
    // The result of a signal never says more than the signal may.
    const results = (who: typeof asOne) =>
      who(async (scope) => {
        const rows = await scope.db.select().from(signalResults)
        return rows.map(({ signalId }) => signalId)
      })
    const shows = async (who: typeof asOne, ids: string[]) => {
      expect(await idsFor(who)).toEqual(ids)
      expect(await results(who)).toEqual(ids)
    }

    // Both accounts have a live grant for signals. That is not enough, because
    // nothing says yet which strategies are on sale.
    expect(await asOne(listGrants)).toEqual([grant()])
    await shows(asOne, [])

    const named = {
      id: "by-name",
      feature: "strategy" as const,
      strategyId: "second",
    }
    await give(named)
    await shows(asOne, ["two"])
    await shows(asTwo, [])

    // Neither of the two counts when it is over or has not begun.
    for (const dead of [{ untilTs: 1 }, { fromTs: Date.UTC(2200, 0) }]) {
      await give({ ...named, ...dead })
      await shows(asOne, [])
      await give(named)
      await give(dead)
      await shows(asOne, [])
      await give({})
      await shows(asOne, ["two"])
    }
  })
})

describe("connections", () => {
  const connection = {
    id: "second",
    exchange: "kalshi",
    subaccount: 3,
    keyName: "Mine",
    scopes: ["read", "write::trade"],
    checkedTs: null,
    keyType: "ed25519",
    keyHint: "0b6f…c1e0",
    addedTs: NOW,
  } as const
  const add = (encryptedKey: string) =>
    asOne((scope) =>
      addConnection(scope, {
        ...connection,
        scopes: [...connection.scopes],
        encryptedKey,
      })
    )
  beforeEach(async () => {
    await fillAccount(db, 1)
    await fillAccount(db, 2)
  })

  it("never show the key, except to an operator and on record", async () => {
    await add("sealed")
    const shown = await asOne(listConnections)
    expect(shown).toHaveLength(2)
    expect(shown[1]).toEqual({
      ...connection,
      accountId: "account-1",
      state: "active",
    })
    expect(JSON.stringify(shown)).not.toContain("sealed")
    expect(
      await asOperator((scope) =>
        readEncryptedKey(scope, "account-1", "second")
      )
    ).toBe("sealed")
    const { rows } = await asOperator((scope) => listAllAudit(scope))
    expect(
      rows.filter(({ action }) => action === "connection.key_read")
    ).toMatchObject([{ accountId: "account-1", target: "second" }])
  })

  it("refuse a key that is not encrypted", async () => {
    for (const key of ["", "-----BEGIN RSA PRIVATE KEY-----\nabc"])
      await expect(add(key)).rejects.toThrow("not an encrypted key")
  })

  it("forget the key when they are revoked, for good", async () => {
    await add("sealed")
    const check = (accepted: boolean, now: number) =>
      asOne((scope) => noteConnectionCheck(scope, "second", { accepted, now }))
    const state = async () => {
      const found = await asOne(listConnections)
      return found.find(({ id }) => id === "second")
    }
    await check(true, NOW + 1)
    await check(false, NOW + 2)
    expect(await state()).toMatchObject({
      state: "failing",
      checkedTs: NOW + 1,
    })
    await asOne((scope) => revokeConnection(scope, "second"))
    await check(true, NOW + 3)
    expect(await state()).toMatchObject({ state: "revoked" })
    expect(
      await asOperator((scope) =>
        readEncryptedKey(scope, "account-1", "second")
      )
    ).toBe(null)
  })

  it("can be one alone at an exchange, and the key before it is forgotten", async () => {
    const set = (who: typeof asOne, id: string | null) =>
      who((scope) =>
        setOnlyConnection(
          scope,
          "kalshi",
          id === null
            ? null
            : {
                ...connection,
                id,
                scopes: [...connection.scopes],
                encryptedKey: `sealed ${id}`,
              }
        )
      )
    const states = async (who: typeof asOne) =>
      Object.fromEntries(
        (await who(listConnections)).map(({ id, state }) => [id, state])
      )
    await set(asOne, "first")
    await set(asTwo, "first")
    await set(asOne, "next")
    // The one that the samples bring is at the practice exchange, and stays.
    const mine = { connection: "active", first: "revoked" }
    expect(await states(asOne)).toEqual({ ...mine, next: "active" })
    await set(asOne, null)
    expect(await states(asOne)).toEqual({ ...mine, next: "revoked" })
    expect(await states(asTwo)).toEqual({
      connection: "active",
      first: "active",
    })
    const read = (id: string) =>
      asOperator((scope) => readEncryptedKey(scope, "account-1", id))
    expect([await read("first"), await read("next")]).toEqual([null, null])
  })

  it("keep the key of a bot that trades with it", async () => {
    await asOne((scope) =>
      setOnlyConnection(scope, "kalshi", {
        ...connection,
        scopes: [...connection.scopes],
        encryptedKey: "sealed",
      })
    )
    const live = bot({ id: "live", mode: "live", connectionId: "second" })
    await asOne((scope) => saveBot(scope, live))
    const forget = () =>
      asOne((scope) => setOnlyConnection(scope, "kalshi", null))
    await expect(forget()).rejects.toThrow(KeyInUseError)
    expect(await asOne(listConnections)).toContainEqual(
      expect.objectContaining({ id: "second", state: "active" })
    )
    await asOne((scope) => saveBot(scope, { ...live, state: "archived" }))
    await forget()
    expect(await asOne(listConnections)).toContainEqual(
      expect.objectContaining({ id: "second", state: "revoked" })
    )
  })

  it("cannot be used by a bot of another account", async () => {
    await add("sealed")
    const use = (who: typeof asOne) =>
      who((scope) =>
        saveBot(
          scope,
          bot({ id: "live", mode: "live", connectionId: "second" })
        )
      )
    expect(await codeOf(use(asTwo))).toBe("23503")
    expect(await codeOf(use(asOne))).toBe(null)
  })
})

describe("a customer's bot", () => {
  const isBody = shape<{ n: number }>({ n: isNumber })
  const lease = (holder: string, now: number) =>
    asOne((scope) =>
      takeLease(
        scope,
        "bot",
        { holder, now, until: now + 100 },
        { n: 0 },
        isBody
      )
    )
  beforeEach(async () => {
    await fillAccount(db, 1)
    await fillAccount(db, 2)
  })

  it("can be changed and put away", async () => {
    const changed = bot({
      plan: {
        kind: "strategy",
        contractTypeId: TYPE,
        strategyId: "sold",
        version: 1,
      },
      state: "archived",
    })
    await asOne((scope) => saveBot(scope, changed))
    expect(await asOne((scope) => readBot(scope, "bot"))).toEqual({
      ...changed,
      accountId: "account-1",
    })
    expect(await asOne(listBots)).toHaveLength(1)
    expect(
      (await asOperator(listActiveBots)).map(({ accountId }) => accountId)
    ).toEqual(["account-2"])
    expect(
      await codeOf(asOne((scope) => saveBot(scope, bot({ mode: "demo" }))))
    ).toBe("23514")
  })

  it("is run by one process at a time", async () => {
    // `worker-1` took it first, until NOW + 1.
    expect(await lease("a", NOW)).toBe(null)
    expect(await lease("a", NOW + 1)).toEqual({
      version: 2,
      holder: "a",
      leaseUntil: NOW + 101,
      body: { n: 1 },
    })
    expect(await lease("b", NOW + 50)).toBe(null)
    expect((await lease("a", NOW + 50))?.version).toBe(3)
    await asOne((scope) => releaseLease(scope, "bot", "b"))
    expect(await lease("b", NOW + 60)).toBe(null)
    await asOne((scope) => releaseLease(scope, "bot", "a"))
    expect((await lease("b", NOW + 60))?.version).toBe(4)
  })

  it("saves only on top of what it read", async () => {
    const save = (version: number, holder: string, n: number) =>
      asOne((scope) =>
        saveState(scope, "bot", {
          version,
          holder,
          until: NOW + 500,
          body: { n },
        })
      )
    expect(await save(1, "worker-1", 5)).toBe(2)
    expect(await save(1, "worker-1", 6)).toBe(null)
    expect(await save(2, "somebody", 7)).toBe(null)
    expect(await asOne((scope) => readState(scope, "bot", isBody))).toEqual({
      version: 2,
      holder: "worker-1",
      leaseUntil: NOW + 500,
      body: { n: 5 },
    })
    expect(
      await asTwo((scope) => readState(scope, "bot", isBody))
    ).toMatchObject({ version: 1, body: { n: 2 } })
    expect(await asOne((scope) => readState(scope, "none", isBody))).toBe(null)
    await expect(
      asOne((scope) =>
        readState(scope, "bot", shape<{ other: number }>({ other: isNumber }))
      )
    ).rejects.toThrow("damaged")
  })

  it("does not take an old status or a control that has moved on", async () => {
    const status = (ts: number, n: number) =>
      asOne((scope) => writeStatus(scope, "bot", { ts, body: { n } }))
    await status(NOW + 5, 5)
    await status(NOW + 4, 4)
    expect(await asOne((scope) => readStatus(scope, "bot", isBody))).toEqual({
      ts: NOW + 5,
      body: { n: 5 },
    })
    const control = (version: number | null, n: number) =>
      asOne((scope) =>
        saveControl(scope, "bot", { version, body: { n } }, NOW + n)
      )
    expect(await control(null, 3)).toBe(null)
    expect(await control(1, 4)).toBe(2)
    expect(await control(1, 5)).toBe(null)
    expect(await asOne((scope) => readControl(scope, "bot", isBody))).toEqual({
      version: 2,
      updatedTs: NOW + 4,
      body: { n: 4 },
    })
  })

  it("adds to its signal log, once and without a gap", async () => {
    const chain: SignalEntry[] = []
    for (let i = 0; i < 4; i++)
      chain.push(
        chainSignal(chain.at(-1) ?? NO_SIGNALS, line(NOW + (i === 0 ? 1 : i)))
      )
    const append = (entries: SignalEntry[]) =>
      asOne((scope) => appendLog(scope, "bot", entries))
    await append([])
    await append(chain.slice(1, 3))
    await append(chain.slice(0, 3))
    const read = await asOne((scope) => readLog(scope, "bot"))
    expect(read).toEqual(chain.slice(0, 3))
    expect(checkSignals(read)).toMatchObject({ ok: true, count: 3 })
    expect(
      await asOne((scope) => readLog(scope, "bot", { after: 1, limit: 1 }))
    ).toEqual(chain.slice(1, 2))

    const other = chainSignal(chain[1] ?? NO_SIGNALS, line(NOW + 99))
    const later = chainSignal(chain[3] ?? NO_SIGNALS, line(NOW + 100))
    for (const wrong of [[other], [later], [...chain.slice(0, 1), other]])
      await expect(append(wrong)).rejects.toThrow("signal log")
    expect(await asOne((scope) => readLog(scope, "bot"))).toHaveLength(3)
  })

  it("keeps an order and a fill once, under the account that made them", async () => {
    const save = () =>
      asOne(({ db: tx, viewer }) =>
        saveBotHistory(tx, viewer, {
          run: run(),
          botId: "bot",
          orders: [order()],
          fills: [fill(), fill()],
        })
      )
    await save()
    await save()
    const read = <T>(
      list: (tx: Db, viewer: typeof one, runId: string) => Promise<T>
    ) => asOne(({ db: tx, viewer }) => list(tx, viewer, "run-1"))
    expect((await read(listFills)).rows).toEqual([fill()])
    expect((await read(listOrders)).rows).toEqual([order()])
    expect(
      (await asOne(({ db: tx, viewer }) => listRuns(tx, viewer))).rows
    ).toEqual([run()])
    const { rows } = await test.postgres.query(
      "select account_id, bot_id from ktrader.bot_fills where user_id = 'person-1'"
    )
    expect(rows).toEqual([{ account_id: "account-1", bot_id: "bot" }])
  })
})

describe("the profit share", () => {
  const id = "statement"
  const account = "account-1"
  const start = { highWater: 0, total: 0 }
  const end = { highWater: 980_001, total: 980_001 }
  const review = () => asOperator((s) => reviewStatement(s, account, id))
  const finalize = (from = start) =>
    asOperator((s) => finalizeStatement(s, account, id, { from, to: end }))
  const read = () => asOne((scope) => readStatement(scope, id))
  beforeEach(async () => {
    await fillAccount(db, 1)
    await fillAccount(db, 2)
  })

  it("counts a trade in one statement only", async () => {
    const add = (statementId: string, ...ids: string[]) =>
      asOperator((scope) =>
        addStatementTrades(
          scope,
          account,
          statementId,
          ids.map((name) => trade({ id: name }))
        )
      )
    await asOperator((scope) =>
      openStatement(scope, {
        accountId: account,
        id: "next",
        contractTypeId: TYPE,
        month: "2027-02",
      })
    )
    expect(await add(id, "trade", "b")).toEqual(["b"])
    expect(await add("next", "trade", "b", "c")).toEqual(["c"])
    expect((await read())?.trades.map((row) => row.id)).toEqual(["b", "trade"])
    expect((await asOne(listStatements)).map(({ month }) => month)).toEqual([
      "2027-02",
      "2027-01",
    ])
  })

  it("has one statement for a month", async () => {
    const open = (name: string) =>
      asOperator((scope) =>
        openStatement(scope, {
          accountId: account,
          id: name,
          contractTypeId: TYPE,
          month: "2027-01",
        })
      )
    expect(await codeOf(open(id))).toBe(null)
    expect((await read())?.netProfit).toBe(980_001)
    expect(await codeOf(open("another"))).toBe(TAKEN)
  })

  it("moves the running total once, and only from where the sums began", async () => {
    expect(await finalize()).toBe(false)
    expect(await review()).toBe(true)
    expect(await review()).toBe(false)
    expect(await finalize({ highWater: 0, total: 5 })).toBe(false)
    expect((await read())?.state).toBe("in_review")
    expect(await finalize()).toBe(true)
    expect(await finalize()).toBe(false)
    expect(await asOne(listProfitGroups)).toEqual([
      { accountId: account, contractTypeId: TYPE, ...end },
    ])
    expect(await asTwo(listProfitGroups)).toMatchObject([start])
  })

  it("never changes a final statement or anything it is made of", async () => {
    await review()
    await finalize()
    const before = await read()
    const adjustment = { id: "x", priceId: "price", amount: 1, reason: "x" }
    for (const [name, attempt] of Object.entries({
      sums: (s: OperatorScope) =>
        saveStatementSums(s, account, id, {
          parts: [],
          netProfit: 0,
          billable: 0,
          feeCents: 0,
        }),
      trade: (s: OperatorScope) =>
        addStatementTrades(s, account, id, [trade({ id: "late" })]),
      adjustment: (s: OperatorScope) =>
        addAdjustment(s, account, id, adjustment),
    }))
      expect(await codeOf(asOperator<unknown>(attempt)), name).toBe(REFUSED)
    for (const table of [
      "statement_parts",
      "statement_trades",
      "statement_adjustments",
      "profit_statements",
    ])
      expect(
        await codeOf(
          test.postgres.exec(
            `delete from ktrader.${table} where account_id = 'account-1'`
          )
        ),
        table
      ).toBe(REFUSED)
    expect(await read()).toEqual(before)

    const charge = (invoice: string) =>
      asOperator((s) => chargeStatement(s, account, id, invoice))
    expect(await charge("invoice-1")).toBe(true)
    expect(await charge("invoice-2")).toBe(false)
    expect(await read()).toEqual({
      ...before,
      state: "charged",
      providerInvoiceId: "invoice-1",
    })
  })

  it("throws away a draft with everything in it", async () => {
    await test.postgres.exec(
      "delete from ktrader.profit_statements where account_id = 'account-1'"
    )
    expect(await read()).toBe(null)
    const { rows } = await test.postgres.query(
      "select account_id from ktrader.statement_trades"
    )
    expect(rows).toEqual([{ account_id: "account-2" }])
  })

  it("shows an operator the statement of one account", async () => {
    const statement = await asOperator((scope) =>
      readStatement(within(scope, "account-2"), id)
    )
    expect(statement?.adjustments).toEqual([
      { id: "adjustment", priceId: "price", amount: 2, reason: "Reason 2" },
    ])
  })
})
