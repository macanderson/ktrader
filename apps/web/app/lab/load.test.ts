import { type Db, memoryStore } from "@ktrader/db"
import { beforeAll, describe, expect, it } from "vitest"

import { sampleSources } from "../../e2e/journal-lab-samples"
import type { Sources } from "../journal/sources"
import { readLab, SCORES_PROBLEM, WEIGHTS_PROBLEM } from "./load"

const DAY = 24 * 60 * 60_000
/** The owner opened the sealed weeks on this day. */
const OPENING = Date.UTC(2026, 11, 28)
/** The last midnight before the newest records of `opened`. */
const NEWEST = Date.UTC(2027, 0, 17)
const WINDOWS_SEALED_FROM = Date.UTC(2026, 11, 6)

/** Made-up records, written by the real writers: in the sealed weeks, and after they were opened. */
let stored: Sources
let opened: Sources
beforeAll(async () => {
  stored = await sampleSources("sealed")
  opened = await sampleSources("opened")
}, 120_000)

describe("the lab and the sealed weeks", () => {
  it("opens them on 28 December 2026, and not a millisecond before", async () => {
    // The same stored records, read with two clocks.
    const before = await readLab({ ...opened, now: OPENING - 1 })
    const after = await readLab({ ...opened, now: OPENING })

    expect(before.held?.until).toBe(OPENING)
    // The windows of 5 December, the hourly contracts of the 5th and the 16th,
    // and three levels in each of the last eight hours.
    expect(before.scores?.find(({ source }) => source === "blended")?.n).toBe(
      49 + 39 + 39 + 8 * 3
    )
    const [windows, hourly] = before.weights
    expect(windows?.series).toBe("KXBTC15M")
    expect(hourly?.series).toBe("KXBTCD")
    // A night says what was learned up to its midnight. The one that begins the seal is kept back too.
    expect(windows?.nights.at(-1)?.ts).toBe(WINDOWS_SEALED_FROM - DAY)
    expect(hourly?.nights.at(-1)?.ts).toBe(NEWEST - DAY)
    expect(windows?.held).toBeGreaterThan(40)
    expect(hourly?.held).toBe(0)

    expect(after.held).toBeNull()
    expect(after.scores?.map(({ source }) => source)).toContain("blended")
    for (const { nights, held } of after.weights) {
      expect(held).toBe(0)
      expect(nights.at(-1)?.ts).toBe(NEWEST - DAY)
    }
    expect(after.weights[0]?.nights.length).toBe(
      (windows?.nights.length ?? 0) + (windows?.held ?? 0)
    )
  })

  it("scores what is not sealed while they last", async () => {
    const read = await readLab(stored)
    const ours = read.scores?.find(({ source }) => source === "blended")
    // The windows of 5 December, and the hourly contracts of the 5th, the 16th and the 20th.
    expect(ours?.n).toBe(49 + 39 + 39 + 24)
    expect(read.scores?.length).toBeGreaterThan(2)
    expect(read.problems).toEqual([])
    expect(read.storage).toBe("memory")
  })
})

describe("a lab that cannot be read", () => {
  it("has nothing to show when no storage is connected", async () => {
    const read = await readLab({
      ...stored,
      store: memoryStore(),
      openDb: () => Promise.resolve(null),
    })
    expect(read).toMatchObject({
      scores: null,
      weights: [],
      problems: [],
      storage: "memory",
    })
  })

  it("names each store that does not answer and still shows the rest", async () => {
    const down = (): Promise<Db> => Promise.reject(new Error("secret://host"))
    const withoutDatabase = await readLab({ ...stored, openDb: down })
    expect(withoutDatabase.problems).toEqual([SCORES_PROBLEM])
    expect(withoutDatabase.weights).toHaveLength(2)

    const { store } = await sampleSources("failed")
    const withoutStorage = await readLab({ ...stored, store })
    expect(withoutStorage.problems).toEqual([WEIGHTS_PROBLEM])
    expect(withoutStorage.scores).toEqual((await readLab(stored)).scores)
    expect(withoutStorage.scores).not.toBeNull()

    const nothing = await readLab(await sampleSources("failed"))
    expect(nothing.scores).toBeNull()
    expect(nothing.weights).toEqual([])
    expect(nothing.problems).toEqual([SCORES_PROBLEM, WEIGHTS_PROBLEM])
  })
})
