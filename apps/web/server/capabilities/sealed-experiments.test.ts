import {
  type Experiment,
  type ExperimentReading,
  NO_EXPERIMENT_PLAN,
} from "@ktrader/core/experiments"
import { addReading, setSteps } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { listExperiments, registerExperiment } from "@ktrader/db/experiments"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { experimentWish, NOW, readingWish } from "@ktrader/db/testing/samples"
import { expect, it } from "vitest"

import { OWNER } from "../testing/tools"

import {
  EXPERIMENT_SEAL,
  isSealedExperiment,
  partsShownTo,
  READING_SEAL,
  SEALED_RESULT,
  SEALED_TEXT,
  STEP_SEAL,
} from "./sealed-experiments"

it.each([
  ["Kalshi KXBTC15M minute bars", "2026-12-06", true],
  ["Kalshi KXBTC15M minute bars", "2026-12-05", false],
  ["Kalshi KXBTC15M minute bars", null, true],
  ["15-minute minute bars of BTC, ETH and SOL", "2026-12-29", true],
  ["15-minute minute bars of ETH and SOL", "2026-12-29", false],
  ["Kalshi KXBTCD hourly ladder", "2026-12-29", false],
])("%s up to %s: %s", (source, to, isSealed) => {
  const data = { source, from: "2026-03-01", to }
  expect(isSealedExperiment({ data }, "agent")).toBe(isSealed)
  expect(isSealedExperiment({ data }, "person")).toBe(false)
})

it("goes by the mark of the old record, whatever its data", () => {
  const data = { source: "the old record", from: null, to: "2026-12-30" }
  const imported = { file: "notes/old.md", line: 3, date: "2026-12-30" }
  const marked = { ...imported, fromSealedWeeks: true }
  expect(isSealedExperiment({ data, imported }, "agent")).toBe(false)
  expect(isSealedExperiment({ data, imported: marked }, "agent")).toBe(true)
  expect(isSealedExperiment({ data, imported: marked }, "person")).toBe(false)
})

it("every field that the database gives back is shown or withheld on purpose", async () => {
  const test = await openTestDatabase()
  try {
    await ensureSchema(test.db)
    const wish = experimentWish()
    await registerExperiment(test.db, OWNER, wish, NOW)
    const page = await listExperiments(test.db, OWNER)
    const added = await addReading(test.db, OWNER, readingWish(), NOW)
    const steps = await setSteps(test.db, OWNER, wish.id, [{ text: "Look" }])
    if (
      typeof page === "string" ||
      typeof added === "string" ||
      typeof steps === "string" ||
      !added.added ||
      !steps.set
    )
      throw new Error("nothing was stored")
    for (const [row, seal] of [
      [page.rows[0], EXPERIMENT_SEAL],
      [added.reading, READING_SEAL],
      [steps.steps[0], STEP_SEAL],
    ] as const)
      expect(Object.keys(seal).sort()).toEqual(Object.keys(row ?? {}).sort())
  } finally {
    await test.close()
  }
})

const TEXTS = {
  mechanism: "It made 7 cents.",
  killIf: "Under 7 cents.",
  seenBefore: "7 cents in December.",
  knownInputs: "The 7 cents.",
  testPlan: "Look for 7 cents.",
  luckPlan: "7 versions.",
  worth: "7 cents.",
  waitsFor: "The 7 cents.",
}
const planned: Experiment = {
  ...{ id: "sample", title: "T", question: "Q", hypothesis: "H" },
  ...{ subject: "sample-rule", variation: {}, fingerprint: "f", links: {} },
  data: { source: "KXBTC15M minute bars", from: "2026-12-06", to: null },
  ...{ status: "planned", verdict: null, result: null, luck: null },
  ...{ percentADay: null, followed: null, registeredBy: "cli" },
  ...{ imported: null, repeats: null, createdTs: NOW, updatedTs: NOW },
  ...NO_EXPERIMENT_PLAN,
  ...TEXTS,
  decides: {
    ...{ metric: "net", unit: "cents", bar: 7, direction: "at_least" },
    baseline: "the 7 cents of before",
  },
  notBefore: "2027-01-02",
}
const reading: ExperimentReading = {
  ...readingWish({ experimentId: "sample", note: "7 cents" }),
  ...{ n: 1, ts: NOW, addedTs: NOW },
}
const step = {
  ...{ experimentId: "sample", n: 1, text: "Beat the 7 cents" },
  ...{ notBefore: null, doneTs: null },
}

it("an agent gets no word of the plan of a sealed experiment, also before there is a result", () => {
  const shown = partsShownTo("agent", { experiment: planned })
  expect(shown.experiment).toEqual({
    ...planned,
    ...Object.fromEntries(
      Object.keys(TEXTS).map((field) => [field, SEALED_TEXT])
    ),
    decides: null,
  })
  // What is null because it is kept back is named, and so is not taken for empty.
  expect(shown.withheld).toEqual(
    expect.arrayContaining(["decides", "verdict", ...Object.keys(TEXTS)])
  )
  // A text that nobody wrote stays empty.
  const bare = { ...planned, worth: null }
  expect(partsShownTo("agent", { experiment: bare }).experiment.worth).toBe(
    null
  )
  const done: Experiment = {
    ...planned,
    ...{ status: "done", verdict: "passes", result: "7 cents", luck: "x" },
  }
  expect(partsShownTo("agent", { experiment: done }).experiment).toMatchObject({
    ...{ status: "done", verdict: null, result: SEALED_RESULT, luck: null },
  })
})

it("an agent gets no number of its readings and no text of its steps", () => {
  const parts = { experiment: planned, readings: [reading], steps: [step] }
  const shown = partsShownTo("agent", parts)
  expect(shown.readings).toMatchObject([
    {
      ...{ n: 1, kind: "judge", metric: reading.metric, by: reading.by },
      ...{ value: null, margin: null, baselineValue: null, passed: null },
      ...{ luckShare: null, note: SEALED_TEXT, runUrl: SEALED_TEXT },
    },
  ])
  expect(shown.steps).toEqual([{ ...step, text: SEALED_TEXT }])
})

it("the owner gets all of it, and so does an agent of one that is not sealed", () => {
  const parts = { experiment: planned, readings: [reading], steps: [step] }
  expect(partsShownTo("person", parts)).toEqual({ ...parts, withheld: [] })
  const data = { source: "made-up books", from: null, to: null }
  const open = { ...parts, experiment: { ...planned, data } }
  expect(partsShownTo("agent", open)).toEqual({ ...open, withheld: [] })
})
