import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import {
  addStrategyVersion,
  type Db,
  linkExperimentStrategy,
  memoryStore,
  publishStrategyVersion,
  registerExperiment,
  registerStrategy,
  retireStrategy,
  takeStrategyCatalog,
  type Viewer,
  withdrawStrategyVersion,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import {
  experimentWish,
  strategyWish,
  versionWish,
} from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { deleteStrategies } from "@/app/strategies/deleted"

import {
  DELETED_PROBLEM,
  differsProblem,
  readLabStrategies,
  readLabStrategy,
  STORE_PROBLEM,
} from "./load"

const viewer: Viewer = { userId: "owner", role: "owner" }
const fresh = (db: Db | null = null) => ({
  ...{ viewer, store: memoryStore(), caller: "person" as const },
  openDb: () => Promise.resolve(db),
})

it("lists every strategy of the catalog with every version, newest first", async () => {
  const { strategies, problems } = await readLabStrategies(fresh())
  expect(problems).toEqual([])
  expect(strategies.map(({ id }) => id)).toEqual(STRATEGIES.map(({ id }) => id))
  for (const [index, { versions, markets }] of strategies.entries()) {
    expect(versions.map(({ id }) => id).reverse()).toEqual(
      STRATEGIES[index]?.versions.map(({ id }) => id)
    )
    expect(markets.length).toBeGreaterThan(0)
    for (const { rule, isDeleted } of versions) {
      expect(rule).toMatch(/\.$/)
      expect(isDeleted).toBe(false)
    }
  }
})

it("names each kind of contract once", async () => {
  const { found } = await readLabStrategy("learned-odds", fresh())
  expect(found?.markets).toEqual(["15-minute up or down"])
})

it("finds none for an id that is not in the catalog", async () => {
  for (const id of ["nobody", "", "learned-odds@2", "constructor"])
    expect((await readLabStrategy(id, fresh())).found, id).toBeNull()
})

it("marks the versions that the owner deleted, and no other", async () => {
  const tools = fresh()
  const done = await deleteStrategies(
    ["version:learned-odds@2", "version:snap-back@1"],
    { ...tools, now: () => 1 }
  )
  expect(done.ok).toBe(true)
  const gone = (await readLabStrategies(tools)).strategies.flatMap(
    ({ versions }) =>
      versions.filter(({ isDeleted }) => isDeleted).map(({ id }) => id)
  )
  expect(gone).toEqual(["learned-odds@2", "snap-back@1"])
  const { found } = await readLabStrategy("snap-back", tools)
  expect(found?.versions).toMatchObject([{ isDeleted: true }])
})

it("shows the strategies and says so when nobody knows which are deleted", async () => {
  const store = {
    ...fresh().store,
    read: () => Promise.reject(new Error("Storage is down.")),
  }
  const { strategies, problems } = await readLabStrategies({
    ...fresh(),
    store,
  })
  expect(strategies).toHaveLength(STRATEGIES.length)
  expect(problems).toEqual([DELETED_PROBLEM])
})

describe("with the store of the Lab", () => {
  const NOW = Date.UTC(2027, 0, 2)
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
    await ensureSchema(test.db)
  })
  afterAll(() => test.close())
  beforeEach(() => startOver(test))
  const take = () => takeStrategyCatalog(test.db, viewer, STRATEGIES, NOW)
  const readOne = async (id: string, caller: "person" | "agent" = "person") =>
    readLabStrategy(id, { ...fresh(test.db), caller })

  it("tells when each version came, what is new in it and the experiments beside it", async () => {
    await take()
    await withdrawStrategyVersion(test.db, viewer, "above-98@2", NOW)
    const { id } = experimentWish()
    await registerExperiment(test.db, viewer, experimentWish(), NOW)
    const link = { experimentId: id, versionId: "above-98@3" }
    await linkExperimentStrategy(test.db, viewer, { ...link, role: "tests" })

    const { found, problems } = await readOne("above-98")
    expect(problems).toEqual([])
    expect(found).toMatchObject({ payer: null, retired: null })
    const [third, second, first] = found?.versions ?? []
    expect(third).toMatchObject({
      ...{ published: "2026-12-31", withdrawn: null, isInCode: true },
      changes: [{ part: "Sells" }],
      experiments: [{ id, role: "tests", status: "planned", verdict: null }],
    })
    expect(second).toMatchObject({ withdrawn: "2027-01-02", experiments: [] })
    expect(first).toMatchObject({ published: "2026-12-30", changes: [] })
  })

  it("shows a strategy and a version that are in the store alone, which no bot can trade yet", async () => {
    await take()
    const wish = strategyWish()
    const rule = (cooldown: number, contractTypeId: string) => {
      const version = versionWish(cooldown)
      return {
        ...version,
        body: { ...(version.body as object), contractTypeId },
      }
    }
    await registerStrategy(
      test.db,
      viewer,
      { ...wish, originExperimentId: null },
      NOW
    )
    await addStrategyVersion(
      test.db,
      viewer,
      wish.id,
      rule(7, wish.contractTypeId)
    )
    await publishStrategyVersion(test.db, viewer, `${wish.id}@1`, NOW)
    await retireStrategy(test.db, viewer, wish.id, "A sample reason.", NOW)
    await addStrategyVersion(test.db, viewer, "snap-back", rule(9, "btc-15m"))

    const { strategies } = await readLabStrategies(fresh(test.db))
    expect(strategies.map(({ id }) => id)).toEqual([
      ...STRATEGIES.map(({ id }) => id),
      wish.id,
    ])
    expect(strategies.at(-1)?.versions).toMatchObject([{ isInCode: false }])
    expect((await readOne(wish.id)).found).toMatchObject({
      name: wish.name,
      retired: { day: "2027-01-02", why: "A sample reason." },
    })
    expect((await readOne("snap-back")).found?.versions).toMatchObject([
      { id: "snap-back@2", isInCode: false, published: null },
      { id: "snap-back@1", isInCode: true },
    ])
  })

  it("keeps the verdict of an experiment on sealed weeks from an agent, and shows it to the owner", async () => {
    await take()
    const wish = experimentWish({
      data: { source: "KXBTC15M minute bars", from: "2026-12-06", to: null },
    })
    await registerExperiment(test.db, viewer, wish, NOW)
    for (const role of ["tests", "argues_against"] as const)
      await linkExperimentStrategy(test.db, viewer, {
        ...{ experimentId: wish.id, versionId: "snap-back@1" },
        role,
      })
    const beside = async (caller: "person" | "agent") =>
      (await readOne("snap-back", caller)).found?.versions[0]?.experiments
    expect(await beside("person")).toHaveLength(2)
    expect(await beside("agent")).toEqual([
      {
        ...{ id: wish.id, title: wish.title, status: "planned" },
        withheld: ["role", "verdict", "result"],
      },
    ])
  })

  it("shows the rule of the code where the store has another one, and says so", async () => {
    await registerStrategy(
      test.db,
      viewer,
      {
        ...{ id: "snap-back", name: "Mine", thesis: "Mine.", payer: null },
        ...{ contractTypeId: "btc-15m", originExperimentId: null },
      },
      NOW
    )
    await addStrategyVersion(test.db, viewer, "snap-back", {
      ...versionWish(9),
      body: {
        ...(versionWish(9).body as object),
        contractTypeId: "btc-15m",
      },
    })
    const { found, problems } = await readOne("snap-back")
    expect(problems).toEqual([differsProblem(["snap-back@1"])])
    expect(found?.versions).toMatchObject([
      {
        rule: (await readLabStrategy("snap-back", fresh())).found?.versions[0]
          ?.rule,
      },
    ])
  })
})

it("shows the catalog and says so when the database does not answer", async () => {
  const tools = {
    ...fresh(),
    openDb: () => Promise.reject(new Error("The database is asleep.")),
  }
  const { strategies, problems } = await readLabStrategies(tools)
  expect(strategies).toHaveLength(STRATEGIES.length)
  expect(problems).toEqual([STORE_PROBLEM])
  expect(await readLabStrategy("snap-back", tools)).toMatchObject({
    found: { id: "snap-back" },
    problems: [STORE_PROBLEM],
  })
})
