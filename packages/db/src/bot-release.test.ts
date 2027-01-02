import type { BotRelease } from "@ktrader/core/release"
import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import {
  changeBotRelease,
  isCommit,
  isStrategyPicks,
  readBotRelease,
} from "./bot-release"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = { userId: "other", role: "owner" }
const NAME = "bot/owner/release.json"
const COMMIT = "c".repeat(40)

const RELEASE: BotRelease = {
  checkedTs: 5,
  current: { commit: "b".repeat(40), ts: 1 },
  ready: { commit: COMMIT, ts: 3, readyTs: 4, changes: ["A change"], count: 1 },
  previous: null,
  strategies: { [COMMIT]: ["learned-odds@2"] },
  move: {
    id: "m1",
    commit: COMMIT,
    strategies: { paper: "learned-odds@2", real: null },
    askedTs: 5,
    state: "asked",
    ts: 5,
    problem: null,
  },
  problem: null,
}

describe("the versions of the bot on its server", () => {
  it("are written down and read again, for their owner only", async () => {
    const store = memoryStore()
    expect(await readBotRelease(store, owner)).toBeNull()
    await changeBotRelease(store, owner, () => RELEASE)
    expect(await readBotRelease(store, owner)).toEqual(RELEASE)
    expect(await readBotRelease(store, other)).toBeNull()
  })

  it("keep which settings each version reads, and are read without that from an older server", async () => {
    const store = memoryStore()
    const release = { ...RELEASE, settings: { [COMMIT]: ["moveCash"] } }
    await changeBotRelease(store, owner, () => release)
    expect(await readBotRelease(store, owner)).toEqual(release)
    await changeBotRelease(store, owner, () => RELEASE)
    expect(await readBotRelease(store, owner)).toEqual(RELEASE)
  })

  it("keep the plan that each new strategy was picked for, and what a later version adds to a move", async () => {
    const store = memoryStore()
    const move = { ...RELEASE.move, onPlan: { paper: "rule-1" }, later: 1 }
    const release = { ...RELEASE, move } as BotRelease
    await changeBotRelease(store, owner, () => release)
    expect(await readBotRelease(store, owner)).toEqual(release)
  })

  it("keep which version of the private package each one has, and that a move asks for none", async () => {
    const store = memoryStore()
    const release: BotRelease = {
      ...RELEASE,
      current: { ...RELEASE.current, package: "0.1.0" },
      ready: { ...RELEASE.ready!, package: "0.2.0" },
      previous: { commit: COMMIT, ts: 2 },
      move: { ...RELEASE.move!, package: null },
    }
    await changeBotRelease(store, owner, () => release)
    expect(await readBotRelease(store, owner)).toEqual(release)
  })

  it("stay as they are when a change has nothing to say", async () => {
    const store = memoryStore()
    await changeBotRelease(store, owner, () => RELEASE)
    await changeBotRelease(store, owner, (saved) => {
      expect(saved).toEqual(RELEASE)
      return null
    })
    expect(await readBotRelease(store, owner)).toEqual(RELEASE)
  })

  it("read as none when the document is damaged, and the next look writes a new one", async () => {
    const store = memoryStore()
    for (const damaged of [
      { ...RELEASE, current: { commit: "main", ts: 1 } },
      { ...RELEASE, move: { ...RELEASE.move, state: "lost" } },
      { ...RELEASE, move: { ...RELEASE.move, onPlan: { real: 1 } } },
      { ...RELEASE, strategies: { [COMMIT]: "learned-odds@2" } },
      { ...RELEASE, settings: { [COMMIT]: "moveCash" } },
    ]) {
      await store.write(NAME, JSON.stringify(damaged))
      expect(await readBotRelease(store, owner)).toBeNull()
    }
    await changeBotRelease(store, owner, () => RELEASE)
    expect(await readBotRelease(store, owner)).toEqual(RELEASE)
  })

  it("are named by a whole commit, and a strategy by its id", () => {
    expect(isCommit(COMMIT)).toBe(true)
    for (const wrong of ["c0c0c0c", "C".repeat(40), `${COMMIT} `, null])
      expect(isCommit(wrong)).toBe(false)
    expect(isStrategyPicks({ paper: null, real: "learned-odds@2" })).toBe(true)
    expect(isStrategyPicks({ paper: null })).toBe(false)
    expect(isStrategyPicks({ paper: 3, real: null })).toBe(false)
  })
})
