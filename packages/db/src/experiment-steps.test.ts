/** The steps of an experiment. Whose rows they reach is in `personal.test.ts`. */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import { addSteps, finishStep, listSteps, setSteps } from "./experiment-steps"
import { registerExperiment } from "./experiments"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "./testing/database"
import { experimentWish, NOW } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const experimentId = experimentWish().id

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
  await registerExperiment(db, owner, experimentWish(), NOW)
})

const set = (...wishes: Parameters<typeof setSteps>[3]) =>
  setSteps(db, owner, experimentId, wishes)
const list = () => listSteps(db, owner, experimentId)
const step = (n: number, text: string, changes: object = {}) => ({
  experimentId,
  n,
  text,
  notBefore: null,
  doneTs: null,
  ...changes,
})

it("are numbered from 1 in their order, and a new list takes the place of the old one", async () => {
  const steps = [
    step(1, "Collect", { notBefore: "2026-12-01" }),
    step(2, "Judge"),
  ]
  expect(
    await set({ text: "Collect", notBefore: "2026-12-01" }, { text: "Judge" })
  ).toEqual({ set: true, steps })
  expect(await list()).toEqual(steps)
  await set({ text: "Judge" })
  expect(await list()).toEqual([step(1, "Judge")])
  await set()
  expect(await list()).toEqual([])
})

it("keep what is done through a new list, and a list without it is refused", async () => {
  await set({ text: "Collect" }, { text: "Judge" })
  await finishStep(db, owner, experimentId, 1, NOW + 1)
  await set({ text: "Check" }, { text: "Collect" })
  const kept = [step(1, "Check"), step(2, "Collect", { doneTs: NOW + 1 })]
  expect(await list()).toEqual(kept)
  expect(await set({ text: "Check" })).toEqual({
    set: false,
    problem: "drops_done",
    steps: [kept[1]],
  })
  expect(await list()).toEqual(kept)
})

it("can be added behind the ones that are there, which stay as they are", async () => {
  const add = (...texts: string[]) =>
    addSteps(
      db,
      owner,
      experimentId,
      texts.map((text) => ({ text }))
    )
  expect(await add("Collect")).toEqual({
    added: true,
    steps: [step(1, "Collect")],
  })
  await finishStep(db, owner, experimentId, 1, NOW + 1)
  const all = [
    step(1, "Collect", { doneTs: NOW + 1 }),
    step(2, "Judge"),
    // The same words once more are another step.
    step(3, "Collect"),
  ]
  expect(await add("Judge", "Collect")).toEqual({ added: true, steps: all })
  expect(await list()).toEqual(all)
  expect(await add(...Array.from({ length: 98 }, () => "Look"))).toEqual({
    added: false,
    problem: "too_many",
    count: 3,
  })
  expect(await list()).toEqual(all)
})

it("are done once, and the first time is the one that counts", async () => {
  await set({ text: "Collect" }, { text: "Judge" })
  const finished = {
    finished: true,
    step: step(2, "Judge", { doneTs: NOW + 1 }),
  }
  expect(await finishStep(db, owner, experimentId, 2, NOW + 1)).toEqual(
    finished
  )
  expect(await finishStep(db, owner, experimentId, 2, NOW + 9)).toEqual(
    finished
  )
  expect(await list()).toEqual([step(1, "Collect"), finished.step])
  expect(await finishStep(db, owner, experimentId, 3, NOW)).toEqual({
    finished: false,
    problem: "no_step",
  })
})

it("can have been done before they were written down, and never later than now", async () => {
  await set({ text: "Collect" })
  const finish = (doneTs: number) =>
    finishStep(db, owner, experimentId, 1, NOW, doneTs)
  expect(await finish(NOW + 1)).toEqual({
    finished: false,
    problem: "in_future",
  })
  expect(await list()).toEqual([step(1, "Collect")])
  expect(await finish(NOW - 9)).toEqual({
    finished: true,
    step: step(1, "Collect", { doneTs: NOW - 9 }),
  })
})

it("belong to an experiment that is there", async () => {
  expect(await setSteps(db, owner, "none", [{ text: "Collect" }])).toEqual({
    set: false,
    problem: "no_experiment",
  })
  expect(await addSteps(db, owner, "none", [{ text: "Collect" }])).toEqual({
    added: false,
    problem: "no_experiment",
  })
  expect(await listSteps(db, owner, "none")).toEqual([])
})
