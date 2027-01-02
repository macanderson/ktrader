import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { readLakeHealth } from "./lake"

const NOW = Date.UTC(2027, 0, 3, 10)
const told = {
  version: 1,
  at: "2027-01-03T09:55:00Z",
  first: "2026-12-31",
  health: { ok: true, problems: [], behindMinutes: 4.2, unknownFields: 7 },
  loaded: ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"].map(
    (day) => ({ day, files: 2, rows: 300 })
  ),
  counted: [
    { day: "2026-12-31", at: "2027-01-01T05:00:00Z", state: "verified" },
    { day: "2027-01-01", at: "2027-01-02T05:00:00Z", state: "verified" },
  ],
}
async function read(changes: object, now = NOW) {
  const store = memoryStore()
  await store.write("lake/health.json", JSON.stringify({ ...told, ...changes }))
  return readLakeHealth(store, now)
}

describe("how the lake is", () => {
  it("names the newest day, the days that were counted and the one that waits for it", async () => {
    expect(await read({})).toEqual({
      ok: true,
      problems: [],
      saidAt: "2027-01-03T09:55:00Z",
      firstDay: "2026-12-31",
      newestDay: "2027-01-03",
      behindMinutes: 4.2,
      verifiedDays: 2,
      lastVerifiedDay: "2027-01-01",
      unverified: ["2027-01-02"],
      differing: [],
      missing: [],
    })
  })

  it("is no longer well when a day that ended two days ago was never counted", async () => {
    const at = "2027-01-05T01:00:00Z"
    const { ok, problems } = await read(
      {
        at,
        loaded: [...told.loaded, { day: "2027-01-04", files: 1, rows: 1 }],
      },
      Date.parse(at)
    )
    expect(ok).toBe(false)
    expect(problems).toEqual([
      "Nobody has counted these days against their raw files: 2027-01-02.",
    ])
  })

  it.each([
    [{ at: "2027-01-03T09:20:00Z" }, "has said nothing since"],
    [
      { health: { ...told.health, behindMinutes: 31 } },
      "31 minutes behind the recorders",
    ],
    [
      { health: { ok: false, problems: ["Made up."], behindMinutes: 0 } },
      "Made up.",
    ],
    [{ loaded: [] }, "name no day"],
    [{ loaded: told.loaded.slice(0, 2) }, "nothing of these days: 2027-01-02"],
    [
      { counted: [{ ...told.counted[0], state: "differs" }] },
      "does not agree with the raw files of these days: 2026-12-31",
    ],
  ])("says what is wrong: %j", async (changes, words) => {
    const { ok, problems } = await read(changes)
    expect(ok).toBe(false)
    expect(problems.join(" ")).toContain(words)
  })

  it("does not take silence for health", async () => {
    const { ok, problems } = await readLakeHealth(memoryStore(), NOW)
    expect(ok).toBe(false)
    expect(problems).toHaveLength(1)
  })
})
