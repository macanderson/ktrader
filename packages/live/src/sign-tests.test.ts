import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import { gapSignsDocument, startSavedGapSign } from "./gap-signs"
import { blobLike } from "./jobs/testing/market"
import {
  readVerdicts,
  readWatchRecords,
  signTests,
  writeVerdict,
} from "./sign-tests"
import type { MarketVerdict } from "./sign-tests"

const DAY = 86_400_000
const PLACE = Date.UTC(2027, 0, 10) / DAY
/** The first moment on which an alarm of `PLACE` can be judged. */
const OVER = (PLACE + 57) * DAY

const verdict = (changes: Partial<MarketVerdict> = {}): MarketVerdict => ({
  ...{ sign: "gap", dataset: "eth-15m", place: PLACE, verdict: "false" },
  ...{ why: "The trades went on.", ts: OVER },
  ...changes,
})

let store: DocumentStore
beforeEach(async () => {
  store = blobLike()
  await gapSignsDocument.save(store, {
    signs: {
      "eth-15m": { ...startSavedGapSign(), alarms: [PLACE, PLACE + 80] },
    },
  })
})
const gapTest = async (now = OVER) =>
  signTests(await readWatchRecords(store), now).gap

describe("the verdict on an alarm of a sign that reads the markets", () => {
  it("counts from the moment on which it was written down", async () => {
    expect(await gapTest()).toMatchObject({ falseAlarms: 0, openAlarms: 2 })
    expect(await writeVerdict(store, verdict())).toBeNull()
    const second = verdict({ place: PLACE + 80, ts: OVER + 90 * DAY })
    expect(await gapTest()).toMatchObject({ falseAlarms: 1, failedTs: null })
    expect(await writeVerdict(store, second)).toBeNull()
    expect(await readVerdicts(store)).toEqual([verdict(), second])
    expect(await gapTest()).toMatchObject({
      falseAlarms: 2,
      openAlarms: 0,
      failedTs: OVER + 90 * DAY,
    })
  })

  it("is refused for a day without an alarm, before the days after it are over, and a second time", async () => {
    for (const [changes, says] of [
      [{ place: PLACE + 1 }, /did not ring on that day/],
      [{ sign: "fall" }, /did not ring on that day/],
      [{ dataset: "sol-15m" }, /did not ring on that day/],
      [{ ts: OVER - 1 }, /are not over yet/],
    ] as const)
      expect(await writeVerdict(store, verdict(changes))).toMatch(says)
    expect(await readVerdicts(store)).toEqual([])
    await writeVerdict(store, verdict())
    expect(await writeVerdict(store, verdict({ verdict: "right" }))).toMatch(
      /given once/
    )
    expect(await readVerdicts(store)).toEqual([verdict()])
  })

  it("is not written over a document that cannot be read, or to storage that is gone with the process", async () => {
    await store.write("watch/verdicts.json", "{")
    expect(await writeVerdict(store, verdict())).toMatch(/cannot be read/)
    expect(await writeVerdict(memoryStore(), verdict())).toMatch(
      /need file storage/
    )
  })
})
