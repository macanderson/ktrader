import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import { readOwnTrades, saveOwnTrade } from "./own-trades"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = { userId: "other", role: "owner" }
const NAME = "bot/owner/own-trades.json"
const up = { ticker: "KXBTC15M-26DEC281015-15", side: "yes", ts: 1 } as const

describe("what the owner paid by hand", () => {
  it("is written down, replaced and taken away, for its owner only", async () => {
    const store = memoryStore()
    expect(await readOwnTrades(store, owner)).toEqual([])
    await saveOwnTrade(store, owner, { ...up, price: 7_800 })
    const later = { ...up, price: 7_950, ts: 2 }
    expect(await saveOwnTrade(store, owner, later)).toEqual([later])
    expect(await readOwnTrades(store, owner)).toEqual([later])
    expect(await readOwnTrades(store, other)).toEqual([])
    expect(await saveOwnTrade(store, owner, { ...up, price: null })).toEqual([])
    expect(await readOwnTrades(store, owner)).toEqual([])
  })

  it("leaves a document alone that it cannot read", async () => {
    const store = memoryStore()
    for (const body of ["{", '{"trades":[{"ticker":"T"}]}', "[]"]) {
      await store.write(NAME, body)
      expect(await readOwnTrades(store, owner)).toBeNull()
      expect(
        await saveOwnTrade(store, owner, { ...up, price: 7_800 })
      ).toBeNull()
      const kept = await store.read(NAME)
      expect(new TextDecoder().decode(kept?.body)).toBe(body)
    }
  })
})
