import { memoryStore } from "@ktrader/db"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import { OWNER } from "../testing/tools"

import {
  readShepherdState,
  readWakes,
  saveShepherdState,
  saveWake,
  type ShepherdWake,
} from "./store"
import { begun, dayOf, NEVER_AWAKE, type ShepherdState } from "./wake"

const HOUR = 3_600_000
const NOON = Date.UTC(2026, 11, 31, 12)
const SOMEBODY: Viewer = {
  userId: "somebody",
  role: "member",
  accountId: "somebodys",
}

const wakeAt = (startedTs: number, id: string): ShepherdWake => ({
  id,
  startedTs,
  endedTs: startedTs + 60_000,
  why: {
    day: "2026-12-31",
    alarms: [{ id: "a", ts: NOON, title: "an edge may have faded", text: "." }],
  },
  tries: 1,
  brief: [
    { capability: "bot_status", input: { bot: "real" }, ok: true, text: "{}" },
  ],
  asked: [{ capability: "watch_read", input: {}, ok: false }],
  report: "All is quiet.",
  problem: null,
  costUsd: 0.31,
  countedUsd: 0.31,
  models: ["maker/small"],
})

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})
const idsOf = async (before: string | null, most: number) => {
  const { wakes, older } = await readWakes(store, OWNER, {
    before,
    most,
  })
  return { ids: wakes.map(({ wake }) => wake?.id ?? null), older }
}

describe("the state", () => {
  const state: ShepherdState = {
    over: [{ reason: "day-2026-12-30", ts: NOON }],
    open: { wake: "w", reasons: ["day-2026-12-31"], tries: 2, ts: NOON },
    problem: "No model could answer.",
  }

  it("comes back as it was saved, for its own account", async () => {
    expect(await readShepherdState(store, OWNER)).toEqual(NEVER_AWAKE)
    await saveShepherdState(store, OWNER, state)
    expect(await readShepherdState(store, OWNER)).toEqual(state)
    expect(await readShepherdState(store, SOMEBODY)).toEqual(NEVER_AWAKE)
  })

  it("has the end of its last wake from the wake itself", async () => {
    const day = dayOf(NOON)
    const open = begun(
      NEVER_AWAKE,
      { why: { day, alarms: [] }, tries: 1 },
      { wake: "w", now: NOON }
    )
    await saveShepherdState(store, OWNER, open)
    const wake = wakeAt(NOON, "w")
    await saveWake(store, OWNER, { ...wake, endedTs: null, report: null })
    expect(await readShepherdState(store, OWNER)).toEqual(open)

    const problem = { text: "No model could answer.", again: true }
    await saveWake(store, OWNER, { ...wake, report: null, problem })
    expect(await readShepherdState(store, OWNER)).toEqual({
      ...open,
      problem: problem.text,
    })

    await saveWake(store, OWNER, wake)
    expect(await readShepherdState(store, OWNER)).toEqual({
      over: [{ reason: `day-${day}`, ts: wake.endedTs }],
      open: null,
      problem: null,
    })
  })

  it("counts as none when it is damaged", async () => {
    await saveShepherdState(store, OWNER, state)
    const [saved] = (await store.list("agent/")).documents
    await store.write(saved?.name ?? "", '{"over":7}')
    expect(await readShepherdState(store, OWNER)).toEqual(NEVER_AWAKE)
  })
})

describe("the wakes", () => {
  it("come newest first, a page at a time", async () => {
    for (let hour = 0; hour < 5; hour++)
      await saveWake(store, OWNER, wakeAt(NOON + hour * HOUR, `w${hour}`))
    const newest = await idsOf(null, 2)
    expect(newest.ids).toEqual(["w4", "w3"])
    const next = await idsOf(newest.older, 2)
    expect(next.ids).toEqual(["w2", "w1"])
    expect(await idsOf(next.older, 2)).toEqual({ ids: ["w0"], older: null })
    expect(
      (await readWakes(store, SOMEBODY, { before: null, most: 2 })).wakes
    ).toEqual([])
  })

  it("keep one document each, whole, however often it is saved", async () => {
    const wake = wakeAt(NOON, "w")
    await saveWake(store, OWNER, {
      ...wake,
      endedTs: null,
      report: null,
    })
    await saveWake(store, OWNER, wake)
    const { wakes } = await readWakes(store, OWNER, {
      before: null,
      most: 5,
    })
    expect(wakes.map((one) => one.wake)).toEqual([wake])
  })

  it("leave a gap for one that cannot be read, and show the others", async () => {
    await saveWake(store, OWNER, wakeAt(NOON, "old"))
    await saveWake(store, OWNER, wakeAt(NOON + HOUR, "new"))
    const [first] = (await store.list(`agent/${OWNER.userId}/shepherd/wakes/`))
      .documents
    await store.write(first?.name ?? "", "{}")
    expect(await idsOf(null, 5)).toEqual({ ids: [null, "old"], older: null })
  })
})
