import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { memoryStore, type Viewer } from "@ktrader/db"
import { expect, it } from "vitest"

import { deleteStrategies } from "@/app/strategies/deleted"

import { DELETED_PROBLEM, readLabStrategies, readLabStrategy } from "./load"

const viewer: Viewer = { userId: "owner", role: "owner" }
const fresh = () => ({ viewer, store: memoryStore() })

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
    { ...tools, openDb: () => Promise.resolve(null), now: () => 1 }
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
    ...memoryStore(),
    read: () => Promise.reject(new Error("Storage is down.")),
  }
  const { strategies, problems } = await readLabStrategies({ viewer, store })
  expect(strategies).toHaveLength(STRATEGIES.length)
  expect(problems).toEqual([DELETED_PROBLEM])
})
