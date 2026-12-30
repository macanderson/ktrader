import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { runRelay } from "./testing/relay"

/**
 * How many seeds the normal run tries. Set RECORDER_RELAY_SEEDS to run more,
 * and RECORDER_RELAY_FIRST to start somewhere else:
 * RECORDER_RELAY_SEEDS=2000 pnpm --filter recorder test relay
 */
const SEEDS = Number(process.env.RECORDER_RELAY_SEEDS ?? 30)
const FIRST = Number(process.env.RECORDER_RELAY_FIRST ?? 1)

/** Counts every try to open a real connection. The relay must never make one. */
let dialled = 0
beforeAll(() => {
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        dialled += 1
        throw new Error("A test tried to open a real connection.")
      }
    }
  )
})
afterAll(() => {
  vi.unstubAllGlobals()
})

describe("a relay of shifts on a bad line", () => {
  it(
    "packs every book as the exchange had it wherever a shift knew it, and marks the rest as a gap",
    async () => {
      const failures: string[] = []
      const seen = { checks: 0, shifts: 0, died: 0, handovers: 0, gaps: 0 }
      for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
        const result = await runRelay(seed)
        if (result.problem !== null)
          failures.push(`seed ${seed}: ${result.problem}`)
        seen.checks += result.checks
        seen.shifts += result.shifts
        seen.died += result.died
        seen.handovers += result.handovers
        seen.gaps += result.gaps
      }
      expect(failures).toEqual([])
      expect(dialled).toBe(0)
      // The run is only worth something when things did go wrong in it.
      expect(seen.checks).toBeGreaterThan(SEEDS * 1_000)
      expect(seen.handovers).toBeGreaterThan(SEEDS)
      if (SEEDS >= 10) {
        expect(seen.died).toBeGreaterThan(0)
        expect(seen.gaps).toBeGreaterThan(0)
      }
    },
    // In CI a seed took three seconds in one run and more than five in another.
    Math.max(60_000, SEEDS * 10_000)
  )

  it("hands every book over without a gap when nothing goes wrong", async () => {
    const result = await runRelay(7, { calm: true })
    expect(result.problem).toBeNull()
    expect(result.died).toBe(0)
    expect(result.handovers).toBeGreaterThan(0)
    // Two gaps only: before the first shift had its books, and after the last one ended.
    expect(result.gaps).toBe(2)
    expect(result.openGaps).toBe(1)
  })
})
