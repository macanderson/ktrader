import { afterEach, describe, expect, it, vi } from "vitest"

import { columnOf, createRegistry } from "./registry"
import type { Registry } from "./registry"
import { BOOK_CHOICES } from "./settings"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  NOON,
  pastDay,
  withLargeSizes,
} from "./testing"
import { valuesOf } from "./testing.by-hand"

const DAY_MS = 86_400_000
const eventsFrom = (seed: number, from: number) =>
  inOrder([
    madeUpFacts(from),
    ...withLargeSizes(madeUpMarket({ seed, seconds: 120, from })),
  ])
const events = eventsFrom(12, NOON)
const past = eventsFrom(13, NOON - DAY_MS)

/** What each column says of itself, and its numbers at some moments of a made-up market, by its name. */
const readingsOf = (registry: Registry) => {
  const tallies = pastDay(registry, past)
  const rows = [64, 80, 101, 119].map((at) =>
    valuesOf(registry, events, at, tallies)
  )
  return new Map(
    registry.variables.map((one) => [
      columnOf(one),
      { meaning: one.meaning, raw: rows.map((row) => row[one.name]) },
    ])
  )
}

/** Another number for each choice. TypeScript asks for the one of a choice that is added. */
const OTHERS: Record<keyof typeof BOOK_CHOICES, unknown> = {
  deeperLevels: [2, 3, 4, 6],
  // So that the made-up large sizes behind the best price count with one and not with the other.
  nearCents: 0,
  orderContracts: [10, 100, 500],
  largeTimes: 3,
}

afterEach(() => {
  vi.doUnmock("./settings")
  vi.resetModules()
})

/**
 * A kept registry and its tallies go by the names of columns. So a column whose numbers another choice changes needs
 * that choice in its name. When this fails: put it there.
 */
describe("another number for a choice of the book", () => {
  const before = readingsOf(createRegistry(ALL_SETTINGS))

  it.each(Object.entries(OTHERS))(
    "%s: gives other columns, and changes none that keeps its name",
    async (choice, other) => {
      vi.resetModules()
      vi.doMock("./settings", async (original) => ({
        ...(await original<object>()),
        BOOK_CHOICES: { ...BOOK_CHOICES, [choice]: other },
      }))
      const again = await import("./registry")
      const after = readingsOf(again.createRegistry(ALL_SETTINGS))
      const kept = [...after].filter(([column]) => before.has(column))
      expect(kept.length).toBeLessThan(before.size)
      for (const [column, reading] of kept)
        expect([column, reading]).toEqual([column, before.get(column)])
    }
  )
})
