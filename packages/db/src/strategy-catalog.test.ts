/** The strategies of the code, as the store of the Lab takes them in. */
import { bodyHash, STRATEGIES } from "@ktrader/core/strategy/catalog"
import { catalogDay } from "@ktrader/core/strategy/catalog-days"
import { toRule } from "@ktrader/core/strategy/body"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import { recordExperimentResult, registerExperiment } from "./experiments"
import {
  addStrategyVersion,
  listExperimentStrategies,
  listStrategies,
  NO_STRATEGY_STORE,
  readStrategyRecord,
  registerStrategy,
  retireStrategy,
  withdrawStrategyVersion,
} from "./strategies"
import { FROM_CATALOG, takeStrategyCatalog } from "./strategy-catalog"
import { startOver, openTestDatabase, type TestDatabase } from "./testing/database"
import { experimentWish, NOW, versionWish } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(() => startOver(test))

const take = (catalog = STRATEGIES, now = NOW) =>
  takeStrategyCatalog(db, owner, catalog, now)
const stored = async () => {
  const all = await listStrategies(db, owner)
  if (all === NO_STRATEGY_STORE) throw new Error("There is no store.")
  return all
}
const sample = (id: string) => {
  const found = STRATEGIES.find((one) => one.id === id)
  if (!found) throw new Error(`The catalog has no ${id}.`)
  return found
}

it("keeps every id, number, hash and rule of the catalog, and a version trades what it traded", async () => {
  const taken = await take()
  const all = await stored()
  expect(taken).toMatchObject({ linked: 0, differs: [] })
  expect(all).toHaveLength(STRATEGIES.length)
  for (const { id, name, note, versions } of STRATEGIES) {
    const one = all.find((record) => record.id === id)
    expect(one).toMatchObject({ name, thesis: note, unreadable: [] })
    expect(one?.versions).toMatchObject(
      versions.map((version) => ({
        ...{ id: version.id, n: version.n, contentHash: version.hash },
        ...{ name: version.name, note: version.note, by: FROM_CATALOG },
        publishedTs: catalogDay(version.id) ?? NOW,
        withdrawnTs: null,
      }))
    )
    for (const { body, contentHash } of one?.versions ?? [])
      expect(
        bodyHash(toRule(body, { kind: "contracts", contracts: 3 }))
      ).toBe(contentHash)
  }
})

it("adds nothing the second time, and takes only what is new later", async () => {
  const above = sample("above-98")
  const older = { ...above, versions: above.versions.slice(0, 1) }
  expect(await take([older])).toMatchObject({ added: ["above-98@1"] })
  expect(await take([above], NOW + 1)).toMatchObject({
    added: above.versions.slice(1).map(({ id }) => id),
  })
  const before = await stored()
  const nothing = { added: [], linked: 0, differs: [] }
  expect(await take([above], NOW + 2)).toEqual(nothing)
  expect(await stored()).toEqual(before)
})

it("leaves what was withdrawn or retired in the store as it is", async () => {
  const snap = sample("snap-back")
  await take([snap])
  await withdrawStrategyVersion(db, owner, "snap-back@1", NOW + 1)
  await retireStrategy(db, owner, "snap-back", "It lost.", NOW + 1)
  const before = await stored()
  await take([snap], NOW + 2)
  expect(await stored()).toEqual(before)
})

it("says which version is another rule in the store, and takes the strategies beside it", async () => {
  const contractTypeId = "btc-15m"
  await registerStrategy(
    db,
    owner,
    {
      ...{ id: "above-98", name: "Mine", thesis: "Mine.", payer: null },
      ...{ contractTypeId, originExperimentId: null },
    },
    NOW
  )
  const wish = versionWish(7)
  await addStrategyVersion(db, owner, "above-98", {
    ...wish,
    body: { ...(wish.body as object), contractTypeId },
  })
  const taken = await take([sample("above-98"), sample("snap-back")])
  expect(taken).toMatchObject({
    added: ["snap-back@1"],
    differs: [expect.stringMatching(/^above-98@1 is another rule/)],
  })
  expect(await readStrategyRecord(db, owner, "above-98")).toMatchObject({
    name: "Mine",
    versions: [{ name: wish.name }],
  })
})

it("links an experiment to the version that it said came out of it, once", async () => {
  const followed = async (id: string, what: string) => {
    const wish = experimentWish({ id, variation: { id } })
    const seen = ["a", "b", "c"].filter((other) => other !== id)
    await registerExperiment(db, owner, { ...wish, seen }, NOW)
    await recordExperimentResult(
      db,
      owner,
      id,
      { status: "running", followed: { kind: "version", what } },
      NOW
    )
  }
  await followed("a", "snap-back@1")
  await followed("b", "a rule of its own")
  expect(await take([sample("snap-back")])).toMatchObject({ linked: 1 })
  expect(await take([sample("snap-back")])).toMatchObject({ linked: 0 })
  expect(
    await listExperimentStrategies(db, owner, { strategyId: "snap-back" })
  ).toEqual([
    { experimentId: "a", versionId: "snap-back@1", role: "produced" },
  ])
})
