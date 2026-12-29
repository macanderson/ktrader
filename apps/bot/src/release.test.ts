import { withMove } from "@ktrader/core/release"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  changeBotRelease,
  type DocumentStore,
  getViewer,
  memoryStore,
  readBotControl,
  readBotRelease,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { fail, finish, look, type ServerFacts, trades } from "./release"
import { bench } from "./testing/bench"

const NOW = Date.UTC(2026, 11, 29, 15)
const MINUTE = 60_000
const CURRENT = { commit: "b".repeat(40), ts: NOW - 200 * MINUTE }
const NEW = { commit: "c".repeat(40), ts: NOW - 20 * MINUTE }
const PICK = "learned-odds@4"
const FACTS: ServerFacts = {
  current: CURRENT,
  ready: { ...NEW, changes: ["A change"], count: 1 },
  previous: null,
  own: NEW.commit,
  problem: null,
}

const release = async (store: DocumentStore) =>
  readBotRelease(store, await getViewer())

/** A server that has a new version, and an owner who has asked for it. */
async function asked(paper: string | null = null) {
  const store = memoryStore()
  expect(await look(store, FACTS, NOW)).toBeNull()
  await changeBotRelease(
    store,
    await getViewer(),
    (saved) =>
      saved &&
      withMove(
        saved,
        { id: "m1", commit: NEW.commit, strategies: { paper, real: null } },
        NOW + MINUTE
      )
  )
  return store
}

const planOf = async (store: DocumentStore, side: "paper" | "real") =>
  (
    await readBotControl(store, { ...(await getViewer()), side }, (error) => {
      throw error
    })
  ).control.plan

describe("the server's word about the versions of the bot", () => {
  it("says what is ready, with the strategies that this version knows", async () => {
    const store = memoryStore()
    await look(store, FACTS, NOW)
    expect(await release(store)).toMatchObject({
      current: CURRENT,
      ready: { ...NEW, readyTs: NOW },
      strategies: { [NEW.commit]: STRATEGY_VERSIONS.map(({ id }) => id) },
    })
  })

  it("answers with the move that the owner asked for, once", async () => {
    const store = await asked()
    expect(await look(store, FACTS, NOW + 2 * MINUTE)).toMatchObject({
      kind: "move",
      move: { id: "m1", commit: NEW.commit },
    })
    expect((await release(store))?.move?.state).toBe("moving")
  })

  it("puts the picked strategy on duty once the new version trades, and no other", async () => {
    const store = await asked(PICK)
    await look(store, FACTS, NOW + 2 * MINUTE)
    expect(await planOf(store, "paper")).toBeNull()
    await finish(store, "m1", NOW + 4 * MINUTE)
    expect((await planOf(store, "paper"))?.rule).toEqual(
      findVersion(PICK)?.rule
    )
    expect(await planOf(store, "real")).toBeNull()
    expect(await release(store)).toMatchObject({
      current: NEW,
      previous: CURRENT,
      move: { state: "done", problem: null },
    })
  })

  it("says so when a picked strategy is not there", async () => {
    const store = await asked("gone@1")
    await look(store, FACTS, NOW + 2 * MINUTE)
    await finish(store, "m1", NOW + 4 * MINUTE)
    expect((await release(store))?.move).toMatchObject({
      state: "done",
      problem:
        '"gone@1" could not be assigned to the bot on paper. Assign it on the Strategies page.',
    })
  })

  it("says why the old version goes on, and assigns nothing", async () => {
    const store = await asked(PICK)
    await look(store, FACTS, NOW + 2 * MINUTE)
    await fail(store, "m1", "It did not come up.", NOW + 4 * MINUTE)
    expect(await release(store)).toMatchObject({
      current: CURRENT,
      move: { state: "failed", problem: "It did not come up." },
    })
    await finish(store, "m1", NOW + 5 * MINUTE)
    expect(await planOf(store, "paper")).toBeNull()
  })
})

describe("whether both bots trade after a move", () => {
  const SIDES = ["paper", "real"] as const

  /** One process for both bots. Each wait of the check lets it live for as long. */
  async function started(changes: { without?: "paper" | "real" } = {}) {
    const desk = bench(NOW)
    const viewer = await getViewer()
    for (const side of SIDES)
      if (side !== changes.without)
        desk.trader("new", { viewer: { ...viewer, side } })
    await desk.run(1_000)
    return desk
  }

  it("is seen once each of them has renewed its lease", async () => {
    const desk = await started()
    let waited = 0
    const wait = async (ms: number) => {
      waited += ms
      await desk.run(ms)
    }
    expect(await trades(desk.store, NOW, wait)).toBe(true)
    // Holding the lease is not enough. It has to be renewed while somebody watches.
    expect(waited).toBeGreaterThan(0)
  })

  it("is not so when one of them does not trade, or when only an older process does", async () => {
    const desk = await started({ without: "real" })
    const wait = (ms: number) => desk.run(ms)
    expect(await trades(desk.store, NOW, wait)).toBe(false)
    const older = await started()
    expect(await trades(older.store, NOW + MINUTE, (ms) => older.run(ms))).toBe(
      false
    )
  })

  it("is not so for a process that took the lease and then got nowhere", async () => {
    const desk = await started()
    expect(await trades(desk.store, NOW, () => Promise.resolve())).toBe(false)
  })
})
