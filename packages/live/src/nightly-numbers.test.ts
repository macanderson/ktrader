import { learnedWith } from "@ktrader/core/learning/testing"
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { expect, it } from "vitest"

import { createNightlyReader } from "./nightly-numbers"
import { rememberNights } from "./nights"
import { leaveNightlyTrust, leaveNights, nightOf } from "./testing/nights"

const DAY = 24 * 60 * 60_000
const NIGHT = Date.UTC(2027, 2, 10)

/** A store that notes which nights were read. */
function watched(): { store: DocumentStore; reads: string[] } {
  const inner = memoryStore()
  const reads: string[] = []
  const store: DocumentStore = {
    ...inner,
    read(name) {
      if (name.startsWith("model/nights/")) reads.push(name)
      return inner.read(name)
    },
  }
  return { store, reads }
}

it("hands over the newest two nights of every coin and what was learned from their odds", async () => {
  const { store } = watched()
  const read = createNightlyReader(store)
  expect(await read()).toEqual({
    numbers: { nights: {}, learned: {} },
    through: {},
  })

  await leaveNights(store, "BTC", [NIGHT - 2 * DAY, NIGHT - DAY, NIGHT])
  await leaveNights(store, "ETH", [NIGHT])
  await leaveNightlyTrust(store, "KXBTC15M", NIGHT + 5)
  const learned = learnedWith(0.5, 0.02, NIGHT + 5)
  // Today's trust belongs to other odds.
  await store.write(
    "trust/KXETH15M.json",
    JSON.stringify({ through: NIGHT + 5, learned, nights: [] })
  )
  expect(await read()).toEqual({
    numbers: {
      nights: {
        BTC: [nightOf(NIGHT - DAY), nightOf(NIGHT)],
        ETH: [nightOf(NIGHT, 1, "ETH")],
      },
      learned: { KXBTC15M: learned },
    },
    through: { KXBTC15M: NIGHT + 5 },
  })
})

it("reads a coin's nights again only when there is a new one, and hands over the same ones until then", async () => {
  const { store, reads } = watched()
  await leaveNights(store, "BTC", [NIGHT])
  await leaveNights(store, "ETH", [NIGHT])
  reads.length = 0
  const read = createNightlyReader(store)
  const first = await read()
  const second = await read()
  expect(reads.sort()).toEqual([
    "model/nights/BTC.json",
    "model/nights/ETH.json",
  ])
  // The engine keeps its answers by the night itself, so an equal one would make it start over.
  expect(second.numbers.nights["BTC"]?.[0]).toBe(
    first.numbers.nights["BTC"]?.[0]
  )

  await leaveNights(store, "ETH", [NIGHT + DAY])
  reads.length = 0
  const third = await read()
  expect(reads).toEqual(["model/nights/ETH.json"])
  expect(third.numbers.nights["ETH"]?.at(-1)?.ts).toBe(NIGHT + DAY)
  expect(third.numbers.nights["BTC"]?.[0]).toBe(
    first.numbers.nights["BTC"]?.[0]
  )
})

it("goes on with the nights it has when their document is lost", async () => {
  const { store } = watched()
  await leaveNights(store, "BTC", [NIGHT - DAY, NIGHT])
  const read = createNightlyReader(store)
  const before = await read()
  await store.write("model/nights/BTC.json", "{")
  await rememberNights(store, { nights: { BTC: NIGHT + DAY } })
  expect(await read()).toEqual(before)
  // It comes back with the next night.
  await store.write(
    "model/nights/BTC.json",
    JSON.stringify({ through: NIGHT + DAY, nights: [nightOf(NIGHT + DAY)] })
  )
  expect((await read()).numbers.nights).toEqual({ BTC: [nightOf(NIGHT + DAY)] })
})
