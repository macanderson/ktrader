/** The job of the factory on a real ledger: a worker that dies, the daily copies, and that it touches nothing else. */
import { idea, ticket } from "@ktrader/core/factory/testing/rows"
import { LOOP } from "@ktrader/core/factory/settings"
import { type DocumentStore, memoryStore } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { addToLedger } from "@ktrader/db/factory-ledger"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  changeFactorySettings,
  factoryProblems,
  readFactorySettings,
} from "../factory-loop/settings"

import { runFactory } from "./factory"
import { clockAt } from "./testing/scores"

const START = Date.UTC(2026, 10, 2, 9)
const HOUR = 3_600_000
const DAY = 24 * HOUR

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(() => startOver(test))

/** The names of all that was written or removed. */
function watched(): { store: DocumentStore; touched: Set<string> } {
  const inner: DocumentStore = { ...memoryStore(), kind: "blob" }
  const touched = new Set<string>()
  return {
    touched,
    store: {
      ...inner,
      write: (name, body) => {
        touched.add(name)
        return inner.write(name, body)
      },
      compareAndSwap: (name, body, expected) => {
        touched.add(name)
        return inner.compareAndSwap(name, body, expected)
      },
      remove: (names) => {
        for (const name of names) touched.add(name)
        return inner.remove(names)
      },
    },
  }
}

async function factory({ isOn = true } = {}) {
  const { store, touched } = watched()
  const clock = clockAt(START)
  if (isOn) await changeFactorySettings(store, { isOn }, "test", START)
  const run = () =>
    runFactory({
      ...{ store, clock, deadline: clock.now() + 60_000 },
      openDb: () => Promise.resolve(test.db),
    })
  const add = (
    ...drafts: Parameters<typeof addToLedger>[1][number]["draft"][]
  ) =>
    addToLedger(
      test.db,
      drafts.map((draft) => ({ draft })),
      clock.now()
    )
  return { store, touched, clock, run, add }
}

describe("the job of the factory", () => {
  it("does nothing while it is off, and asks no database", async () => {
    const { store, clock, touched } = await factory({ isOn: false })
    const openDb = () => Promise.reject(new Error("It asked the database."))
    const { did } = await runFactory({
      ...{ store, clock, openDb, deadline: START + 1 },
    })
    expect(did.state).toBe("off")
    expect([...touched]).toEqual([])
  })

  it("gives the ticket of a dead worker to others", async () => {
    const { run, add, clock } = await factory()
    await add(idea("a"))
    expect((await run()).did.changed).toEqual([
      "test:a waiting",
      "ideas:1 waiting",
    ])
    expect((await run()).did.changed).toEqual([])
    const lease = { holder: "worker-1", until: clock.now() + LOOP.leaseMs }
    const body = { about: "a", hasBegun: true, lease }
    await add(ticket("test:a", body, { rev: 2, state: "leased" }))
    clock.pass(LOOP.leaseMs - 1)
    expect((await run()).did.changed).toEqual([])
    clock.pass(1)
    expect((await run()).did.changed).toEqual(["test:a waiting"])
  })

  it("never starts, stops or changes a bot: it writes to its ledger and its own folder alone", async () => {
    const { run, add, clock, touched, store } = await factory()
    await store.write("bot/paper/control.json", "{}")
    touched.clear()
    const counts = async () => {
      const { rows } = await test.postgres.query<{ name: string }>(
        "select tablename as name from pg_tables where schemaname = 'ktrader'"
      )
      const all: Record<string, unknown> = {}
      for (const { name } of rows)
        if (!name.startsWith("factory_"))
          all[name] = (
            await test.postgres.query(`select * from ktrader."${name}"`)
          ).rows
      return all
    }
    const before = await counts()
    const lease = { holder: "w", until: START + 1 }
    await add(
      idea("a"),
      idea("b", {}, { state: "proven" }),
      ticket("t", { lease }, { state: "leased" }),
      ticket(
        "s",
        { sleep: { why: "x", wake: { at: START } } },
        { state: "asleep" }
      )
    )
    for (let day = 0; day < 10; day++) {
      await run()
      clock.pass(DAY)
    }
    expect([...touched].every((name) => name.startsWith("factory/"))).toBe(true)
    expect(touched.size).toBeGreaterThan(1)
    expect(await counts()).toEqual(before)
  })

  it("copies each day once it is over, and never a second time", async () => {
    const { run, add, clock, store } = await factory()
    await add(idea("a"))
    expect((await run()).did.copied).toEqual([])
    // A row from just before midnight may still be on its way.
    clock.pass(15 * HOUR + 1)
    expect((await run()).did.copied).toEqual([])
    clock.pass(9 * HOUR)
    await add(idea("b"))
    expect((await run()).did.copied).toEqual(["2026-11-02"])
    expect((await run()).did.copied).toEqual([])
    const name = "factory/ledger/2026-11-02.json"
    const first = await store.read(name)
    clock.pass(3 * DAY)
    expect((await run()).did.copied).toEqual(["2026-11-03"])
    expect((await store.read(name))?.etag).toBe(first?.etag)
    const copy = JSON.parse(new TextDecoder().decode(first?.body)) as {
      rows: { id: string }[]
      links: unknown[]
    }
    expect(copy.rows.map(({ id }) => id)).toEqual(["a", "test:a", "ideas:1"])
    expect(copy.links).toHaveLength(1)
  })

  it("fails when rows were cut off or changed since the last copy, and builds nothing on them", async () => {
    const { run, add, clock } = await factory()
    await add(idea("a"), idea("b"))
    clock.pass(DAY)
    await run()
    const tamper = (statement: string) =>
      test.postgres.exec(
        `set session_replication_role = replica; ${statement}; set session_replication_role = origin`
      )
    await tamper("update ktrader.factory_ledger set by = 'x' where place = 3")
    clock.pass(DAY)
    const changed = await run()
    expect(changed.failed).toContain("place 3")
    expect(changed.did.changed).toEqual([])
    await tamper("delete from ktrader.factory_ledger where place >= 2")
    expect((await run()).failed).toContain("Rows were taken out")
  })

  it("says that the factory stands still, and nothing once it is off", async () => {
    const { run, clock, store } = await factory()
    await run()
    expect(await factoryProblems(store)).toEqual([])
    clock.pass(LOOP.idleIdeaMs + 1)
    expect((await run()).did.problems).toHaveLength(2)
    expect(await factoryProblems(store)).toEqual([
      expect.stringContaining("no test"),
      expect.stringContaining("no new idea"),
    ])
    await changeFactorySettings(store, { isOn: false }, "test", clock.now())
    expect(await factoryProblems(store)).toEqual([])
    await changeFactorySettings(store, { isOn: true }, "test", clock.now())
    expect((await run()).did.problems).toEqual([])
  })

  it("does without a database, and says so", async () => {
    const { store, clock } = await factory()
    const report = await runFactory({
      ...{ store, clock, deadline: START + 1 },
      openDb: () => Promise.resolve(null),
    })
    expect(report.missing).toEqual(["database"])
  })
})

describe("the settings", () => {
  it("keep what is left out, and never lose a limit in silence", async () => {
    const { store } = await factory()
    const budget = { dayCost: 5_000_000 }
    await changeFactorySettings(store, { budget, workers: 2 }, "a", START + 1)
    await changeFactorySettings(
      store,
      { budget: { monthUsage: 9 } },
      "b",
      START + 2
    )
    expect(await readFactorySettings(store)).toMatchObject({
      ...{ isOn: true, workers: 2, sinceTs: START, changedBy: "b" },
      budget: { dayCost: 5_000_000, monthCost: null, monthUsage: 9 },
    })
    await store.write("factory/settings.json", '{"isOn": true}')
    await expect(readFactorySettings(store)).rejects.toThrow("factory_set")
    expect(await factoryProblems(store)).toHaveLength(1)
    // Changing one thing would set the rest back to no limit.
    await expect(
      changeFactorySettings(store, { workers: 1 }, "a", START)
    ).rejects.toThrow("Give every setting")
    const all = { dayCost: 1, monthCost: 2, dayUsage: null, monthUsage: null }
    const whole = { isOn: true, workers: 1, budget: all }
    await changeFactorySettings(store, whole, "a", START)
    expect(await readFactorySettings(store)).toMatchObject(whole)
  })
})
