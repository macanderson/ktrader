import { expect, it } from "vitest"

import { signalId } from "./signal"

const FIRST = { strategyId: "sample-first", ticker: "SAMPLE-1", ts: 1_000 }

it("gives the same signal the same id, and every other one another", () => {
  expect(signalId(FIRST)).toBe("sample-first:SAMPLE-1:1000")
  expect(signalId({ ...FIRST })).toBe(signalId(FIRST))
  const ids = [
    FIRST,
    { ...FIRST, strategyId: "sample-second" },
    { ...FIRST, ticker: "SAMPLE-2" },
    { ...FIRST, ts: 1_001 },
  ].map(signalId)
  expect(new Set(ids).size).toBe(4)
})
