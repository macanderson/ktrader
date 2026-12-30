import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { addNights, readNights } from "./nights"

const DAY = 24 * 60 * 60_000
const NIGHT = Date.UTC(2027, 2, 10)

/** A night whose numbers are the coin's fixed ones, only a little larger or smaller. */
const nightOf = (ts: number, factor = 1, coin = "ETH"): ModelNight => {
  const model = modelOf(coin)
  if (!model) throw new Error(`no numbers for ${coin}`)
  return {
    ts,
    hours: model.hours.map((hour) => hour * factor),
    minutes: [...model.minutes],
    horizons: model.horizons.map(({ minutes, weights }) => ({
      minutes,
      weights: [...weights],
    })),
  }
}

describe("the nights of a coin", () => {
  it("keeps one document for each coin, which says from which night its numbers are", async () => {
    const store = memoryStore()
    expect(await readNights(store, "ETH")).toBeNull()
    const nights = [nightOf(NIGHT - DAY), nightOf(NIGHT, 1.1)]
    await addNights(store, "ETH", nights)
    expect(await readNights(store, "ETH")).toEqual({ through: NIGHT, nights })
    expect(await readNights(store, "SOL")).toBeNull()
    expect(await store.read("model/nights/ETH.json")).not.toBeNull()
  })

  it("adds what is new and never changes a night that is there", async () => {
    const store = memoryStore()
    await addNights(store, "ETH", [nightOf(NIGHT)])
    await addNights(store, "ETH", [
      nightOf(NIGHT + DAY),
      nightOf(NIGHT, 1.5),
      nightOf(NIGHT - DAY),
    ])
    const saved = await readNights(store, "ETH")
    expect(saved?.through).toBe(NIGHT + DAY)
    expect(saved?.nights).toEqual([
      nightOf(NIGHT - DAY),
      nightOf(NIGHT),
      nightOf(NIGHT + DAY),
    ])
  })

  it("writes nothing when there is nothing to add", async () => {
    const store = memoryStore()
    await addNights(store, "ETH", [])
    expect(await store.read("model/nights/ETH.json")).toBeNull()
    await addNights(store, "ETH", [nightOf(NIGHT)])
    const before = (await store.read("model/nights/ETH.json"))?.etag
    await addNights(store, "ETH", [nightOf(NIGHT)])
    expect((await store.read("model/nights/ETH.json"))?.etag).toBe(before)
  })

  it("keeps the newest two hundred", async () => {
    const store = memoryStore()
    const all = Array.from({ length: 230 }, (_, i) => nightOf(NIGHT + i * DAY))
    await addNights(store, "ETH", all)
    const saved = await readNights(store, "ETH")
    expect(saved?.nights).toHaveLength(200)
    expect(saved?.nights.at(-1)?.ts).toBe(NIGHT + 229 * DAY)
  })

  it("takes a damaged document for none", async () => {
    const store = memoryStore()
    const name = "model/nights/ETH.json"
    await addNights(store, "ETH", [nightOf(NIGHT)])
    const saved = new TextDecoder().decode((await store.read(name))?.body)
    const parsed = JSON.parse(saved) as { nights: ModelNight[] }
    const [night] = parsed.nights
    const broken = (change: object): string =>
      JSON.stringify({ ...parsed, nights: [{ ...night, ...change }] })
    for (const damaged of [
      "{",
      JSON.stringify({ ...parsed, through: NIGHT + DAY }),
      JSON.stringify({ ...parsed, nights: [] }),
      // A rhythm without one of its hours, one that never moves, and a weight too few.
      broken({ hours: night?.hours.slice(1) }),
      broken({ minutes: night?.minutes.map(() => 0) }),
      broken({
        horizons: night?.horizons.map(({ minutes, weights }) => ({
          minutes,
          weights: weights.slice(1),
        })),
      }),
      broken({ horizons: night?.horizons.slice(1) }),
    ]) {
      await store.write(name, damaged)
      expect(await readNights(store, "ETH")).toBeNull()
    }
  })
})
