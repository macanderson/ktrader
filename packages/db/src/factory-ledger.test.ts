/** The ledger of the factory in Postgres: what it refuses, two writers at once, and that it answers as its loop expects. */
import type { LedgerRow } from "@ktrader/core/factory/ledger"
import { chainProblem } from "@ktrader/core/factory/ledger-chain"
import { viewOf } from "@ktrader/core/factory/testing/made-up-loop"
import { idea, ticket } from "@ktrader/core/factory/testing/rows"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { ensureSchema, sqlState } from "./client"
import {
  addToLedger,
  knownIds,
  listLedger,
  listLinks,
  NO_FACTORY_LEDGER,
  readFactory,
  readLedgerThing,
} from "./factory-ledger"
import { MIGRATIONS } from "./migrations"
import {
  deployAndSignIn,
  openTestDatabase,
  SETUP_NAMES,
  signInAsOwner,
  startOver,
  type TestDatabase,
} from "./testing/database"

const NOW = Date.UTC(2026, 10, 2, 12)
const DAY = 86_400_000

const open: TestDatabase[] = []
const start = async (): Promise<TestDatabase> => {
  const test = await openTestDatabase()
  open.push(test)
  return test
}
afterAll(() => Promise.all(open.map((test) => test.close())))

let test: TestDatabase
beforeAll(async () => {
  test = await start()
  await ensureSchema(test.db)
})
beforeEach(() => startOver(test))

const everything = async (): Promise<LedgerRow[]> => {
  const rows = await listLedger(test.db, {
    ...{ after: 0, before: NOW + 1_000 * DAY, limit: 1_000 },
  })
  if (rows === NO_FACTORY_LEDGER) throw new Error(rows)
  return rows
}
const add = (...drafts: Parameters<typeof addToLedger>[1][number]["draft"][]) =>
  addToLedger(
    test.db,
    drafts.map((draft) => ({ draft })),
    NOW
  )

describe("adding", () => {
  it("chains the rows, and reads them back as they were", async () => {
    const body = { paysCents: 0.1 + 0.2, tradesADay: 1e-7 }
    await add(idea("a", body), ticket("t"))
    const later = { draft: idea("a", body, { rev: 2, state: "dead" }) }
    const added = await addToLedger(test.db, [later], NOW + 5)
    expect(added).toMatchObject({ added: true, rows: [{ place: 3, rev: 2 }] })
    const rows = await everything()
    expect(rows.map(({ id, rev }) => [id, rev])).toEqual([
      ["a", 1],
      ["t", 1],
      ["a", 2],
    ])
    expect(rows[0]?.body).toEqual(idea("a", body).body)
    expect(chainProblem(null, rows)).toBeNull()
  })

  it("writes nothing when somebody else has changed a thing meanwhile", async () => {
    await add(idea("a"))
    const two = [1, 2].map(() =>
      add(idea("new"), idea("a", {}, { rev: 2, state: "dead" }))
    )
    const answers = await Promise.all(two)
    expect(answers).toContainEqual({ added: false, moved: ["new", "a"] })
    expect(await everything()).toHaveLength(3)
  })

  it("refuses a body that does not fit, and all that came with it", async () => {
    const wrong = { ...idea("b"), body: { text: "no idea" } } as never
    await expect(add(idea("a"), wrong)).rejects.toThrow("cannot be written")
    expect(await everything()).toEqual([])
  })

  it("leaves out what is there already when it comes in again", async () => {
    await add(idea("a"))
    const again = ["a", "b"].map((id) => ({ draft: idea(id) }))
    const added = await addToLedger(test.db, again, NOW, {
      isSafeToRepeat: true,
    })
    expect(added).toMatchObject({ added: true, rows: [{ id: "b" }] })
  })

  it("keeps each link once, and finds it from both ends", async () => {
    const link = { from: "a", to: "test:a", how: "tested_by" } as const
    for (const rev of [1, 2])
      await addToLedger(
        test.db,
        [{ draft: idea("a", {}, { rev }), links: [link] }],
        NOW
      )
    expect(await listLinks(test.db, ["a"])).toEqual([link])
    for (const id of ["a", "test:a"])
      expect(await readLedgerThing(test.db, id)).toMatchObject({
        links: [link],
      })
    expect(await knownIds(test.db, ["a", "x"])).toEqual(new Set(["a"]))
  })
})

it("answers what the loop goes by, as its own tests work it out", async () => {
  const spent = (id: string, cost: number | null, usage: number | null) =>
    idea(id, {}, { cost, usage })
  for (const [at, ...drafts] of [
    [NOW - 40 * DAY, spent("old", 9_000_000, 1)],
    [NOW - 1.5 * DAY, spent("month", 200, null), spent("unsaid", null, 3)],
    [NOW, spent("today", null, 7), ticket("t", {}, { state: "done" })],
    [NOW + 1, idea("today", {}, { rev: 2, state: "dead" })],
    [NOW + 2, ticket("t", {}, { rev: 2 }), ticket("j", { job: "judge" })],
  ] as const)
    await addToLedger(
      test.db,
      drafts.map((draft) => ({ draft })),
      at
    )
  const view = await readFactory(test.db, NOW + 3)
  if (view === NO_FACTORY_LEDGER) throw new Error(view)
  const expected = viewOf(await everything(), NOW + 3)
  const byPlace = [...expected.rows].sort((a, b) => a.place - b.place)
  expect(view).toEqual({ ...expected, rows: byPlace })
  expect(view.spent.monthCost).toEqual({ sum: 1_200, unsaid: 2 })
  expect(view.last).toEqual({ test: NOW, idea: NOW })
})

describe("the database itself", () => {
  const PUT = "insert into ktrader.factory_ledger values"
  const row = (place: number, id: string, rev: number, before: string) =>
    `${PUT} (${place.toString()}, '${id}', ${rev.toString()}, '2026-11-02', 'idea', 'new', '{}', 'x', 0, 0, repeat('${before}', 64), repeat('1', 64))`

  it("refuses a row that does not follow, and every change of one", async () => {
    await test.postgres.exec(row(1, "a", 1, "0"))
    for (const [statement, words] of [
      [row(3, "b", 1, "1"), "does not follow"],
      [row(2, "b", 1, "0"), "does not follow"],
      [row(2, "a", 3, "1"), "not the next revision"],
      [row(2, "b", 2, "1"), "not the next revision"],
      [row(2, "a", 2, "1").replace("'idea'", "'scan'"), "not the next"],
      [row(2, "b", 1, "1").replace("2026-11-02", "2026-11-01"), "follow"],
      ["update ktrader.factory_ledger set state = 'dead'", "only ever added"],
      ["delete from ktrader.factory_ledger", "only ever added"],
      ["truncate ktrader.factory_ledger", "only ever added"],
    ] as const)
      await expect(test.postgres.exec(statement), statement).rejects.toThrow(
        words
      )
    await test.postgres.exec(
      "insert into ktrader.factory_link values ('a', 'b', 'rests_on')"
    )
    for (const statement of [
      "update ktrader.factory_link set how = 'came_from'",
      "delete from ktrader.factory_link",
      "truncate ktrader.factory_link",
    ])
      await expect(test.postgres.exec(statement)).rejects.toThrow("only ever")
    await test.postgres.exec(row(2, "a", 2, "1"))
  })

  it.each(SETUP_NAMES)(
    "lets the app add and read, and nobody who works for a customer: %s",
    async (setup) => {
      const signedIn = await start()
      await signInAsOwner(signedIn)
      await deployAndSignIn(signedIn, setup)
      const addition = { draft: idea("a") }
      expect(await addToLedger(signedIn.db, [addition], NOW)).toMatchObject({
        added: true,
      })
      expect(await readFactory(signedIn.db, NOW)).toMatchObject({
        rows: [{ id: "a" }],
      })
      for (const table of ["factory_ledger", "factory_link"]) {
        const asCustomer = signedIn.postgres.exec(
          `begin; set local role ktrader_app; select * from ktrader.${table}`
        )
        expect(
          await asCustomer.then(
            () => null,
            (error: unknown) => sqlState(error)
          )
        ).toBe("42501")
        await signedIn.postgres.exec("rollback")
      }
    }
  )

  it("says so, and throws nothing, before its migration has run", async () => {
    const before = await start()
    const at = MIGRATIONS.findIndex(({ tag }) =>
      tag.endsWith("_factory_ledger")
    )
    await ensureSchema(before.db, MIGRATIONS.slice(0, at))
    const { db } = before
    for (const answer of [
      addToLedger(db, [{ draft: idea("a") }], NOW),
      readFactory(db, NOW),
      readLedgerThing(db, "a"),
      listLedger(db, { after: 0, before: NOW, limit: 1 }),
    ])
      expect(await answer).toBe(NO_FACTORY_LEDGER)
  })
})
