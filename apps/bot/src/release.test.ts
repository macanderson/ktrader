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

import { fail, finish, look, type ServerFacts } from "./release"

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
