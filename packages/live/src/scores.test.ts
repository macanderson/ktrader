import { SCORING } from "@ktrader/core/sim/scoring"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  readScores,
  readSetScores,
  scoresDocument,
  SET_SCORING,
  setScoresDocument,
} from "./scores"
import type { SetScore } from "./scores"
import { sampleScore } from "./testing/scores"

const OWNER: Viewer = { userId: "owner", role: "owner" }
const THROUGH = Date.UTC(2026, 11, 29)

const namesOf = (lines: object | undefined): string[] =>
  Object.keys(lines ?? {}).sort()

describe("scores that were made by another way of scoring", () => {
  it("are left out for a strategy, as if no night had tested it, and stay in the document", async () => {
    const store: DocumentStore = memoryStore()
    const line = sampleScore("a", 44, THROUGH)
    const seen = { version: "1", ts: THROUGH }
    await scoresDocument(OWNER, "btc-15m").save(store, {
      strategies: {
        old: { ...line, scoring: SCORING - 1 },
        now: line,
        // From a version of the app that was taken back.
        later: { ...line, scoring: SCORING + 1 },
      },
      seen,
    })
    const record = await readScores(store, OWNER, "btc-15m", "person")
    expect(record).toEqual({ strategies: { now: line }, seen })
    const { value } = await scoresDocument(OWNER, "btc-15m").load(store)
    expect(namesOf(value?.strategies)).toEqual(["later", "now", "old"])
  })

  it("are left out for a set in the same way", async () => {
    const store: DocumentStore = memoryStore()
    const line: SetScore = {
      ...{ parts: [], testedTs: THROUGH, versions: {}, scoring: SET_SCORING },
      problem: "Made up.",
    }
    await setScoresDocument(OWNER).save(store, {
      sets: { old: { ...line, scoring: SET_SCORING - 1 }, now: line },
    })
    expect(await readSetScores(store, OWNER, "person")).toEqual({
      sets: { now: line },
    })
    const { value } = await setScoresDocument(OWNER).load(store)
    expect(namesOf(value?.sets)).toEqual(["now", "old"])
  })
})
