import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { takeLease } from "./lease"

const NOW = Date.UTC(2026, 11, 28, 15)
const MINUTE = 60_000

describe("takeLease", () => {
  it("gives a job to one run at a time", async () => {
    const store = memoryStore()
    const first = await takeLease(store, "history", NOW, NOW + 5 * MINUTE)
    expect(first).not.toBeNull()
    expect(await takeLease(store, "history", NOW + 1, NOW + MINUTE)).toBeNull()
    // Another job is nobody's business.
    expect(await takeLease(store, "archive", NOW, NOW + MINUTE)).not.toBeNull()
  })

  it("is free again after a release", async () => {
    const store = memoryStore()
    const first = await takeLease(store, "history", NOW, NOW + 5 * MINUTE)
    await first?.release()
    expect(
      await takeLease(store, "history", NOW + 1, NOW + MINUTE)
    ).not.toBeNull()
  })

  it("runs out by itself when a run never came back", async () => {
    const store = memoryStore()
    await takeLease(store, "history", NOW, NOW + 5 * MINUTE)
    const late = NOW + 5 * MINUTE
    expect(
      await takeLease(store, "history", late - 1, late + MINUTE)
    ).toBeNull()
    expect(
      await takeLease(store, "history", late, late + MINUTE)
    ).not.toBeNull()
  })

  it("leaves a lease alone that somebody else took in the meantime", async () => {
    const store = memoryStore()
    const first = await takeLease(store, "history", NOW, NOW + MINUTE)
    const second = await takeLease(
      store,
      "history",
      NOW + MINUTE,
      NOW + 9 * MINUTE
    )
    await first?.release()
    expect(
      await takeLease(store, "history", NOW + 2 * MINUTE, NOW + 3 * MINUTE)
    ).toBeNull()
    await second?.release()
  })

  it("lets only one of two runs that start together through", async () => {
    const store = memoryStore()
    const both = await Promise.all([
      takeLease(store, "history", NOW, NOW + MINUTE),
      takeLease(store, "history", NOW, NOW + MINUTE),
    ])
    expect(both.filter((lease) => lease !== null)).toHaveLength(1)
  })
})
