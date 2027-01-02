import { independentEdges } from "@ktrader/core/search/together"
import { describe, expect, it } from "vitest"

import { blobLike } from "../jobs/testing/market"
import { tracksDocument } from "./records"
import type { StoredTrack } from "./records"
import { storedDays } from "./tracks"

const track = (hash: string, growth: readonly number[]): StoredTrack => ({
  hash,
  days: growth.map((one, at) => [`2026-05-${at + 10}`, 0, 1, one]),
  windows: [],
})
const wave = (shift: number): number[] =>
  Array.from({ length: 20 }, (_, at) => Math.sin(2.4 * at + shift))

describe("the stored days of rules from several rounds", () => {
  it("stand on one list of days, so that they can be compared", async () => {
    const store = blobLike()
    const write = (round: number, tracks: StoredTrack[]) =>
      tracksDocument(round).replace(store, { tracks }, null)
    await write(1, [track("a", wave(0)), track("other", [9])])
    await write(2, [track("b", wave(0)), track("short", [1, 2])])
    const rules = [
      { round: 1, hash: "a" },
      { round: 2, hash: "b" },
    ]
    const both = await storedDays(store, rules)
    expect(both.map(({ growth }) => growth.length)).toEqual([20, 20])
    expect(independentEdges(both, 1)?.value).toBeCloseTo(1)
    const [, short] = await storedDays(store, [
      ...rules.slice(0, 1),
      { round: 2, hash: "short" },
    ])
    expect([...(short?.traded ?? [])].slice(0, 3)).toEqual([1, 1, 0])
  })

  it("are never left out in silence", async () => {
    const store = blobLike()
    await expect(storedDays(store, [{ round: 1, hash: "a" }])).rejects.toThrow(
      /round 1 are missing/
    )
  })
})
