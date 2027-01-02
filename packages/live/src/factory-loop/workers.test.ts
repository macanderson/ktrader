/** Who is there, as the loop hears of it at each of its runs. */
import { LOOP } from "@ktrader/core/factory/settings"
import { memoryStore } from "@ktrader/db"
import { expect, it } from "vitest"

import { factoryWorkers, sawWorker, workersThere } from "./workers"

const START = Date.UTC(2026, 10, 2)
const session = { name: "a", kind: "session", jobs: ["critique"] } as const
const box = { name: "box", kind: "lab", jobs: ["judge"] } as const
const open = (one: typeof session | typeof box) => ({
  ...one,
  jobs: [...one.jobs],
})

it("is who asked lately, and nobody who needs a model while none is wanted", async () => {
  const store = memoryStore()
  const names = async (now: number, workers = 1) =>
    (await workersThere(store, { workers }, now)).map(({ name }) => name)
  expect(await names(START)).toEqual([])
  await sawWorker(store, open(session), START)
  await sawWorker(store, open(box), START + 1)
  expect(await names(START + 2)).toEqual(["a", "box"])
  expect(await names(START + 2, 0)).toEqual(["box"])
  expect(await names(START + LOOP.thereMs)).toEqual(["box"])
  // Whoever has gone leaves the document with the next one that asks.
  await sawWorker(store, open(box), START + LOOP.thereMs)
  expect((await factoryWorkers.load(store)).value?.asked).toHaveLength(1)
})

it("writes nothing when the same worker asks again at once, and counts a damaged document as nobody", async () => {
  const store = memoryStore()
  await sawWorker(store, open(box), START)
  const first = await factoryWorkers.load(store)
  await sawWorker(store, open(box), START + 1_000)
  expect((await factoryWorkers.load(store)).etag).toBe(first.etag)
  await store.write("factory/workers.json", "{}")
  expect(await workersThere(store, { workers: 1 }, START)).toEqual([])
  await sawWorker(store, open(box), START)
  expect(await workersThere(store, { workers: 1 }, START)).toHaveLength(1)
})
