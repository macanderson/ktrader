/** Who works for which tenant, and what each sees of the two stores. */
import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import { readBotControl } from "./bot"
import { readBotList } from "./bot-list"
import { botFolder, ownerOfBot } from "./bot-owner"
import { sqlState } from "./client"
import * as personal from "./personal"
import { botRuns, savedRules, settings } from "./schema"
import { customer, fillAccount, fillCatalog } from "./testing/accounts"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "./testing/database"
import { NOW, RULE } from "./testing/samples"
import { withAccount } from "./tenancy"
import { isSameTenant, isSuperUser, NoTenantError, tenantOf } from "./tenant"
import { tenantDb } from "./tenant-db"
import {
  NotYoursError,
  SHARED_AREAS,
  SHARED_DOCUMENTS,
  TENANT_AREAS,
  type TenantArea,
  tenantDocuments,
  tenantFolder,
} from "./tenant-documents"
import { tenantStorage } from "./tenant-storage"
import { environmentVault, getViewer, type Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const one = customer(1)
const two = customer(2)
/** What a mistake would make of somebody: nobody knows their tenant any more. */
const lost: Viewer = { userId: one.userId, role: "member" }

describe("the tenant", () => {
  it("is the owner's for the super user, and a member's own", async () => {
    expect(tenantOf(await getViewer())).toBe("owner")
    expect(tenantOf({ ...owner, accountId: "owner" })).toBe("owner")
    expect(tenantOf(one)).toBe("account-1")
    expect([isSuperUser(owner), isSuperUser(one)]).toEqual([true, false])
    expect([isSameTenant(one, one), isSameTenant(one, two)]).toEqual([
      true,
      false,
    ])
  })

  it("is never guessed: whoever has lost theirs, or claims another's, gets none", () => {
    for (const viewer of [
      lost,
      { ...one, accountId: "owner" },
      { ...owner, accountId: "account-1" },
      { ...one, accountId: "" },
      { ...one, accountId: "a/../owner" },
      { ...one, accountId: ".." },
      { ...one, accountId: "x".repeat(65) },
    ] as Viewer[]) {
      expect(() => tenantOf(viewer), JSON.stringify(viewer)).toThrow(
        NoTenantError
      )
      expect(() => tenantStorage(viewer, { store: memoryStore() })).toThrow(
        NoTenantError
      )
    }
  })

  it("leaves the owner's documents where they are", () => {
    for (const viewer of [owner, { ...owner, accountId: "owner" }]) {
      expect(botFolder(viewer)).toBe("bot/owner/")
      expect(botFolder({ ...viewer, side: "real" })).toBe("bot/owner/real/")
      expect(botFolder({ ...viewer, side: "paper", botId: "b" })).toBe(
        "bot/owner/bots/b/"
      )
    }
  })

  it("stays with a bot of the list", () => {
    const bot = ownerOfBot(one, { id: "b", side: "real" })
    expect(tenantOf(bot)).toBe("account-1")
    expect(botFolder(bot)).toBe("bot/account-1/bots/b/")
    expect(() =>
      botFolder(ownerOfBot(lost, { id: "b", side: "real" }))
    ).toThrow(NoTenantError)
  })

  it("decides who gets a key from the environment: the owner alone", async () => {
    const vault = environmentVault({
      KALSHI_API_KEY_ID: "made-up",
      KALSHI_PRIVATE_KEY: "made-up",
      KALSHI_TRADE_API_KEY_ID: "made-up",
      KALSHI_TRADE_PRIVATE_KEY: "made-up",
      KALSHI_DEMO_API_KEY_ID: "made-up",
      KALSHI_DEMO_PRIVATE_KEY: "made-up",
    })
    for (const purpose of ["read", "demo", "trade"] as const) {
      expect(await vault.find(owner, purpose)).not.toBeNull()
      for (const viewer of [one, two, lost])
        expect(await vault.find(viewer, purpose)).toBeNull()
    }
  })
})

describe("a tenant's documents", () => {
  const areas = Object.keys(TENANT_AREAS) as TenantArea[]
  const shared = Object.keys(SHARED_AREAS)
  const filled = async () => {
    const store = memoryStore()
    for (const area of areas)
      for (const viewer of [owner, one, two])
        await store.write(
          `${tenantFolder(area, viewer)}x.json`,
          tenantOf(viewer)
        )
    for (const area of [...shared, "jobs", "watch", "journal", "new-one"])
      await store.write(`${area}/x.json`, area)
    for (const name of ["loose.json", ...Object.keys(SHARED_DOCUMENTS)])
      await store.write(name, "loose")
    return store
  }
  /** Everything that one can do with a name. Each has to be refused. */
  const acts = (store: ReturnType<typeof tenantDocuments>, name: string) => [
    store.read(name),
    store.write(name, "changed"),
    store.compareAndSwap(name, "changed", null),
    store.list(name.slice(0, name.lastIndexOf("/") + 1)),
    store.remove([name]),
  ]

  it("are its own to read and change, in every area", async () => {
    for (const viewer of [owner, one, two]) {
      const store = tenantDocuments(await filled(), viewer)
      for (const area of areas) {
        const folder = tenantFolder(area, viewer)
        const name = `${folder}x.json`
        const saved = await store.read(name)
        expect(new TextDecoder().decode(saved?.body)).toBe(tenantOf(viewer))
        const { documents } = await store.list(folder)
        expect(documents.map((found) => found.name)).toEqual([name])
        expect(
          await store.compareAndSwap(name, "new", saved?.etag ?? null)
        ).not.toBeNull()
        await store.write(name, "newer")
        await store.remove([name])
        expect(await store.read(name)).toBeNull()
      }
    }
  })

  it("are closed to every other tenant, the super user's page included", async () => {
    const raw = await filled()
    const before = JSON.stringify(await raw.list(""))
    for (const viewer of [owner, one, two])
      for (const other of [owner, one, two]) {
        if (isSameTenant(viewer, other)) continue
        const store = tenantDocuments(raw, viewer)
        for (const area of areas)
          for (const name of [
            `${tenantFolder(area, other)}x.json`,
            `${tenantFolder(area, other)}there-is-none.json`,
          ])
            for (const act of acts(store, name))
              await expect(act, name).rejects.toThrow(NotYoursError)
      }
    expect(JSON.stringify(await raw.list(""))).toBe(before)
  })

  it("cannot be reached around: no wide list, no climbing out, no half a name", async () => {
    const store = tenantDocuments(await filled(), one)
    for (const prefix of [
      "",
      "b",
      "bot",
      "bot/",
      "bot/account-1",
      "bot/account-",
      "agent/",
    ])
      await expect(store.list(prefix), prefix).rejects.toThrow(NotYoursError)
    for (const name of [
      "bot/account-1/../owner/x.json",
      "bot/account-1/./x.json",
      "bot\\owner\\x.json",
      "bot/account-1/..\\..\\owner/x.json",
      "datasets/../bot/owner/x.json",
      "bot/account-10/x.json",
      "Bot/owner/x.json",
      "/bot/owner/x.json",
      "constructor/x.json",
    ])
      await expect(store.read(name), name).rejects.toThrow(NotYoursError)
  })

  it("leave a member market data to read, and nothing that is the super user's or new", async () => {
    const store = tenantDocuments(await filled(), one)
    for (const area of shared) {
      const name = `${area}/x.json`
      expect(await store.read(name)).not.toBeNull()
      expect((await store.list(`${area}/`)).documents).toHaveLength(1)
      await expect(store.write(name, "")).rejects.toThrow(NotYoursError)
      await expect(store.compareAndSwap(name, "", null)).rejects.toThrow(
        NotYoursError
      )
      await expect(store.remove([name])).rejects.toThrow(NotYoursError)
    }
    for (const name of Object.keys(SHARED_DOCUMENTS)) {
      const [read, ...others] = acts(store, name)
      expect(await read, name).not.toBeNull()
      for (const act of others)
        await expect(act, name).rejects.toThrow(NotYoursError)
    }
    for (const name of [
      "jobs/x.json",
      "watch/x.json",
      "journal/x.json",
      "new-one/x.json",
      "loose.json",
    ])
      for (const act of acts(store, name))
        await expect(act, name).rejects.toThrow(NotYoursError)
  })

  it("leave the super user everything that is no tenant's", async () => {
    const store = tenantDocuments(await filled(), owner)
    for (const name of [
      "jobs/x.json",
      "watch/x.json",
      "journal/x.json",
      "new-one/x.json",
      "loose.json",
      "news/x.json",
    ]) {
      expect(await store.read(name), name).not.toBeNull()
      await store.write(name, "changed")
    }
  })
})

describe("a tenant's rows", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
    await signInAsOwner(test)
    // As in production: neither login is a superuser.
    await deployAndSignIn(test, "ktrader_runtime, made after accounts")
    await fillCatalog(test.db)
    await fillAccount(test.db, 1)
    await fillAccount(test.db, 2)
    await personal.saveSetting(test.db, owner, "theme", "the owner's", NOW)
  })
  afterAll(() => test.close())

  it("are all that a statement without a filter gets", async () => {
    for (const viewer of [one, two]) {
      const db = tenantDb(test.db, viewer)
      for (const table of [settings, savedRules, botRuns]) {
        const rows = await db.select().from(table)
        expect(rows.length).toBeGreaterThan(0)
        for (const row of rows)
          expect([row.accountId, row.userId]).toEqual([
            viewer.accountId,
            viewer.userId,
          ])
      }
    }
    const rows = await tenantDb(test.db, owner).select().from(settings)
    expect(rows.map((row) => row.value)).toEqual(["the owner's"])
  })

  it("are read and written by the functions that take a handle", async () => {
    const db = tenantDb(test.db, one)
    await personal.saveSetting(db, one, "risk", "low", NOW)
    await personal.saveRule(db, one, { id: "mine", name: "", rule: RULE }, NOW)
    expect(await personal.readSettings(db, one)).toEqual({
      theme: 1,
      risk: "low",
    })
    // A guessed id, asked for as somebody else: the function filters by person, and the database by tenant.
    expect(await personal.readSettings(db, two)).toEqual({})
    expect(await personal.getRun(db, two, "run-1")).toBeNull()
    expect(await personal.readSettings(tenantDb(test.db, two), two)).toEqual({
      theme: 2,
    })
  })

  it("cannot be written for another tenant, in a statement or a transaction", async () => {
    const db = tenantDb(test.db, one)
    const theirs = {
      userId: two.userId,
      accountId: two.accountId,
      key: "x",
      value: 1,
      updatedTs: NOW,
    }
    const code = (work: Promise<unknown>) => work.then(() => null, sqlState)
    expect(await code(db.insert(settings).values(theirs))).toBe("42501")
    // What leaves the tenant out would get the column's default, which is the owner's.
    expect(
      await code(
        db.insert(settings).values({ ...theirs, accountId: undefined })
      )
    ).toBe("42501")
    expect(
      await code(db.transaction((tx) => tx.insert(settings).values(theirs)))
    ).toBe("42501")
    await db.update(settings).set({ value: "taken" })
    await db.delete(settings).where(eq(settings.userId, two.userId))
    expect(await personal.readSettings(tenantDb(test.db, two), two)).toEqual({
      theme: 2,
    })
  })

  it("do not open the journal, the research or the role", async () => {
    const db = tenantDb(test.db, one)
    for (const table of [
      "predictions",
      "tier_results",
      "whale_orders",
      "billing_events",
    ])
      expect(
        await db
          .execute(sql`select * from ktrader.${sql.identifier(table)}`)
          .then(() => null, sqlState),
        table
      ).toBe("42501")
  })

  it("are read together with what markets paid, which no tenant changes", async () => {
    const db = tenantDb(test.db, one)
    for (const table of ["outcomes", "market_payouts"]) {
      const name = sql`ktrader.${sql.identifier(table)}`
      await db.execute(sql`select * from ${name}`)
      for (const change of [
        sql`delete from ${name}`,
        sql`update ${name} set close_ts = now()`,
        sql`insert into ${name} default values`,
      ])
        expect(await db.execute(change).then(() => null, sqlState), table).toBe(
          "42501"
        )
    }
    // The record of a bot joins its fills with the results.
    expect(Array.isArray(await personal.listLegTallies(db, one, "paper"))).toBe(
      true
    )
  })

  it("leave the connection as they found it, also after a failure", async () => {
    const now = () =>
      test.postgres
        .query(
          "select current_user::text as me, coalesce(current_setting('app.account_id', true), '') as tenant"
        )
        .then(({ rows }) => rows)
    const clean = [{ me: "ktrader_runtime", tenant: "" }]
    const db = tenantDb(test.db, one)
    await db.select().from(settings)
    expect(await now()).toEqual(clean)
    await db.execute(sql`select nonsense`).catch(() => undefined)
    expect(await now()).toEqual(clean)
    await db
      .transaction(() => Promise.reject(new Error("x")))
      .catch(() => undefined)
    expect(await now()).toEqual(clean)
  })

  it("start at the pool, never in the middle of other work", async () => {
    await withAccount(
      two,
      (scope) => {
        expect(() => tenantDb(scope.db, one)).toThrow("starts at the pool")
        return Promise.resolve()
      },
      test.db
    )
    expect(() => tenantDb(test.db, lost)).toThrow(NoTenantError)
  })
})

it("tenantStorage gives one viewer both stores, and a member nothing of the owner's bots", async () => {
  const raw = memoryStore()
  await raw.write("bot/owner/control.json", "{}")
  const opened = tenantStorage(one, {
    store: raw,
    openDb: () => Promise.resolve(null),
  })
  expect(await opened.openDb()).toBeNull()
  // It reads the control before every look, and says what it could not read in place of throwing.
  expect(await readBotControl(opened.store, owner)).toMatchObject({
    problem: "unreachable",
  })
  await expect(readBotList(opened.store, owner)).rejects.toThrow(NotYoursError)
  await expect(readBotControl(opened.store, one)).resolves.toBeDefined()
})
