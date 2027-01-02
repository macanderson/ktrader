/** The predictions of a bot, as a reader gets them. */
import { expect, it } from "vitest"

import { memoryStore } from "./blob"
import { savedAt } from "./bot-line-files"
import type { BotOwner } from "./bot-owner"
import { predictionFileOf, readPredictions } from "./bot-predictions"

const OWNER: BotOwner = { userId: "owner", role: "owner" }
const DAY = Date.UTC(2026, 0, 5)
const SPAN = { fromTs: DAY, toTs: DAY + 86_400_000 }

const row = (madeAt: number, over: object = {}) => ({
  ...{ kind: "prediction", id: `row-${madeAt}`, runId: "run", leg: null },
  ...{ ticker: "MADE-UP-1", event: "MADE-UP", series: "OPEN", inputs: {} },
  ...{ modelId: "engine", closeTs: madeAt + 60_000, madeAt },
  ...over,
})
const save = async (
  store: ReturnType<typeof memoryStore>,
  savedTs: number,
  lines: readonly object[]
) =>
  store.write(
    predictionFileOf(OWNER, savedTs),
    lines.map((line) => JSON.stringify(line)).join("\n") + "\n{half"
  )

it("gives the rows that were made in the span with the moment they were saved, and what is missing", async () => {
  const store = memoryStore()
  await save(store, DAY + 1_234, [
    row(DAY - 1),
    row(DAY),
    { kind: "predictions_lost", ts: DAY + 1, lines: 3, faults: 1 },
    // Damaged: nobody could tell which market it is about.
    row(DAY + 2, { series: null }),
    { kind: "of a newer bot", ts: DAY },
  ])
  // Saved after the span, as its last rows are.
  await save(store, SPAN.toTs + 1_000, [row(SPAN.toTs - 1), row(SPAN.toTs)])
  const read = await readPredictions(store, OWNER, {
    ...{ ...SPAN, mayRead: () => true, deletedRuns: new Set() },
  })
  expect(read.rows.map(({ row, savedTs }) => [row.madeAt, savedTs])).toEqual([
    [DAY, DAY + 1_234],
    [SPAN.toTs - 1, SPAN.toTs + 1_000],
  ])
  expect(read.lost).toEqual({ lines: 3, faults: 1 })
  expect(read.isHeldBack).toBe(false)
})

it("hands over nothing of a market that may not be read, nor of a run that was deleted", async () => {
  const store = memoryStore()
  await save(store, DAY + 1_000, [
    row(DAY, { series: "SEALED" }),
    row(DAY + 1),
    row(DAY + 2, { runId: "gone" }),
  ])
  const read = await readPredictions(store, OWNER, {
    ...SPAN,
    mayRead: ({ series }) => series !== "SEALED",
    deletedRuns: new Set(["gone"]),
  })
  expect(read.rows.map(({ row }) => row.madeAt)).toEqual([DAY + 1])
  // That there was something, and no number.
  expect(read).toMatchObject({ isHeldBack: true })
  expect(JSON.stringify(read)).not.toContain("SEALED")
})

it("reads the moment of a file from its name", () => {
  expect(savedAt(predictionFileOf(OWNER, DAY + 1_234))).toBe(DAY + 1_234)
  expect(savedAt("bot/owner/predictions/other.json")).toBeNull()
})
