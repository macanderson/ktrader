import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import {
  type DocumentStore,
  listRules,
  memoryStore,
  saveRule,
  type Viewer,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, expect, it } from "vitest"

import {
  deleteStrategies,
  readDeletedStrategies,
  restoreStrategies,
  strategiesAsked,
} from "./deleted"
import type { StrategyRef } from "./names"

const NOW = Date.UTC(2026, 11, 29, 19)
const ONE: StrategyRef = "version:learned-odds@2"
const OTHER: StrategyRef = "version:learned-odds@5"
const hashNamed = (ref: StrategyRef): string =>
  findVersion(ref.slice("version:".length))?.hash ?? ""

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

const toolsFor = (userId: string, hasDatabase = true) => {
  const store: DocumentStore = { ...memoryStore(), kind: "blob" }
  const viewer: Viewer = { userId, role: "owner" }
  return {
    ...{ store, viewer, now: () => NOW },
    openDb: () => Promise.resolve(hasDatabase ? test.db : null),
    hashes: async () =>
      (await readDeletedStrategies(store, viewer)).map(({ hash }) => hash),
  }
}

it("remembers what was deleted until it is put back", async () => {
  const tools = toolsFor("remembers")
  expect(await tools.hashes()).toEqual([])
  expect(await deleteStrategies([ONE, OTHER, ONE], tools)).toMatchObject({
    ok: true,
    value: { deleted: [/^Learned odds 2/, /^Learned odds 5/].map(matching) },
  })
  // Once more changes nothing.
  await deleteStrategies([ONE], tools)
  expect((await tools.hashes()).toSorted()).toEqual(
    [ONE, OTHER].map(hashNamed).toSorted()
  )
  expect(await restoreStrategies([ONE], tools)).toMatchObject({ ok: true })
  expect(await tools.hashes()).toEqual([hashNamed(OTHER)])
  // One that is not deleted can be put back too: nothing happens.
  expect(await restoreStrategies([ONE], tools)).toMatchObject({ ok: true })
  expect(await tools.hashes()).toEqual([hashNamed(OTHER)])
})

const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern)

it("deletes nothing when one of the names is unknown", async () => {
  const tools = toolsFor("unknown")
  expect(await deleteStrategies([ONE, "version:gone@1"], tools)).toMatchObject({
    ...{ ok: false, status: 404 },
    refusal: { reason: "no_such_strategy" },
  })
  expect(await tools.hashes()).toEqual([])
})

it("keeps the lists of two people apart", async () => {
  const mine = toolsFor("mine")
  const theirs = {
    ...mine,
    viewer: { userId: "theirs", role: "owner" } as const,
  }
  await deleteStrategies([ONE], mine)
  expect(await readDeletedStrategies(mine.store, theirs.viewer)).toEqual([])
})

it("takes a saved rule out of the database for good", async () => {
  const tools = toolsFor("owner")
  const { viewer, store } = tools
  const own = { ...EVERY_MINUTE, cooldown: 120 }
  await saveRule(test.db, viewer, { id: "own", name: "Mine", rule: own }, NOW)
  // A copy of a version of the catalog under a name of its own.
  await saveRule(
    test.db,
    viewer,
    { id: "copy", name: "My copy", rule: EVERY_MINUTE },
    NOW
  )
  expect(
    await deleteStrategies(["saved:own", "saved:copy"], tools)
  ).toMatchObject({ ok: true, value: { deleted: ["Mine", "My copy"] } })
  expect(await listRules(test.db, viewer)).toEqual([])
  // The version itself stays on the page.
  expect(await readDeletedStrategies(store, viewer)).toEqual([
    { hash: bodyHash(own), name: "Mine", deletedTs: NOW, wasSaved: true },
  ])
})

it("says that no database is there for a saved rule, and needs none for a version", async () => {
  const tools = toolsFor("without", false)
  expect(await deleteStrategies(["saved:own"], tools)).toMatchObject({
    ...{ ok: false, status: 503 },
    refusal: { reason: "no_database" },
  })
  expect(await deleteStrategies([ONE], tools)).toMatchObject({ ok: true })
})

it("takes only names of strategies, and at least one", () => {
  expect(strategiesAsked({ strategies: [ONE, "saved:a"] })).toBe(true)
  for (const strategies of [[], ["learned-odds@2"], [3], "version:a", null])
    expect(strategiesAsked({ strategies })).toBe(false)
  expect(strategiesAsked({ strategies: Array(101).fill(ONE) })).toBe(false)
})
