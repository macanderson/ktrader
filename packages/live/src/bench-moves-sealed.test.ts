/** Which rows of the log of moves an agent may not hear. Two whole worlds are compared in `apps/web/server/capabilities/bench-moves-sealed.test.ts`. */
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { beforeEach, expect, it, vi } from "vitest"

import { type BenchListed, benchMovesKept } from "./bench-moves-sealed"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("./jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

const BITCOIN = BITCOIN_15M.series
const OPEN = "KXETH15M"
const OPENS = 500
const entry = (hash: string, ts: number, ...series: string[]) => ({
  hash,
  entry: { ts, series },
})
const listed: BenchListed = {
  entries: [
    entry("sealed", 100, BITCOIN),
    entry("both", 200, BITCOIN, OPEN),
    entry("open", 300, OPEN),
    entry("late", 900, OPEN),
  ],
  sealedOpens: OPENS,
}

it("keeps a sealed rule from its entry on, and every other one from when sealed markets began to count", () => {
  expect(benchMovesKept("agent", listed)).toEqual([
    { hash: "sealed", series: BITCOIN, from: 100 },
    // One trial is about both, so the open series tells of the sealed one.
    { hash: "both", series: BITCOIN, from: 200 },
    { hash: "both", series: OPEN, from: 200 },
    { hash: "open", series: OPEN, from: OPENS },
    { hash: "late", series: OPEN, from: 900 },
  ])
})

it("keeps nothing while no sealed rule is on the list", () => {
  const entries = [entry("open", 300, OPEN)]
  expect(benchMovesKept("agent", { entries, sealedOpens: Infinity })).toEqual(
    []
  )
})

it("does not know what to keep while the list was not read whole", () => {
  expect(benchMovesKept("agent", null)).toBeNull()
})

it("keeps nothing from a person, and from nobody once the January test has its result", () => {
  for (const what of [listed, null])
    expect(benchMovesKept("person", what)).toEqual([])
  seal.result = "made up"
  for (const what of [listed, null])
    expect(benchMovesKept("agent", what)).toEqual([])
})
