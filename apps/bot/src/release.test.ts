import { withMove } from "@ktrader/core/release"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  changeBotRelease,
  type DocumentStore,
  getViewer,
  memoryStore,
  readBotControl,
  readBotRelease,
  readBotState,
  takeBotLease,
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
  it("says what is ready, with the strategies and settings that this version knows", async () => {
    const store = memoryStore()
    await look(store, FACTS, NOW)
    expect(await release(store)).toMatchObject({
      current: CURRENT,
      ready: { ...NEW, readyTs: NOW },
      strategies: { [NEW.commit]: STRATEGY_VERSIONS.map(({ id }) => id) },
      settings: { [NEW.commit]: ["moveCash"] },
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
    const plan = await planOf(store, "paper")
    expect(plan?.kind === "rule" ? plan.rule : null).toEqual(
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

  /** The clock of the check is the bench's, and the bots live while it waits. */
  const clockOf = (desk: Awaited<ReturnType<typeof started>>) => ({
    now: () => desk.now,
    wait: (ms: number) => desk.run(ms),
  })

  it("is seen once each of them has renewed its lease", async () => {
    const desk = await started()
    const before = desk.now
    expect(await trades(desk.store, NOW, clockOf(desk))).toBe("yes")
    // Holding the lease is not enough. It has to be renewed while somebody watches.
    expect(desk.now).toBeGreaterThan(before)
  })

  it("is not so when one of them does not trade, or when only an older process does", async () => {
    const desk = await started({ without: "real" })
    expect(await trades(desk.store, NOW, clockOf(desk))).toBe("no")
    const older = await started()
    expect(await trades(older.store, NOW + MINUTE, clockOf(older))).toBe("no")
  })

  it("is not so for one that fails while it takes over, and takes the lease again and again", async () => {
    const desk = await started({ without: "real" })
    const viewer = await getViewer()
    const { saved } = await readBotState(desk.store, viewer)
    if (!saved) throw new Error("The bot on paper has no books.")
    const { lease: _, ...books } = saved
    const real = { ...viewer, side: "real" } as const
    const me = { holder: "stuck", startedTs: NOW, endsTs: null }
    const wait = async (ms: number) => {
      await takeBotLease(desk.store, real, me, desk.now, 90_000, () => books)
      await desk.run(ms)
    }
    expect(await trades(desk.store, NOW, { now: () => desk.now, wait })).toBe(
      "no"
    )
  })

  it("is not known while the store does not answer", async () => {
    const desk = await started()
    const store: DocumentStore = {
      ...desk.store,
      read: () => Promise.reject(new Error("no answer")),
    }
    expect(await trades(store, NOW, clockOf(desk))).toBe("unknown")
  })

  it("is not so for a process that took the lease and then got nowhere", async () => {
    const desk = await started()
    let now = desk.now
    const wait = (ms: number) => {
      now += ms
      return Promise.resolve()
    }
    expect(await trades(desk.store, NOW, { now: () => now, wait })).toBe("no")
  })
})
