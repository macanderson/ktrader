/**
 * What the overview of the Lab is worked out from. Whose rows it reaches is in `personal.test.ts`,
 * and a database from before migration 0017 in `lab-can-wait.test.ts`.
 */
import { afterAll, beforeAll, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import { addReading } from "./experiment-readings"
import { finishStep, setSteps } from "./experiment-steps"
import {
  NO_EXPERIMENT_REGISTRY,
  recordExperimentResult,
  registerExperiment,
} from "./experiments"
import { importExperiments } from "./experiments-import"
import { listLabRecords } from "./lab-records"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import {
  experimentWish,
  NOW,
  oldExperiment,
  readingWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const experimentId = experimentWish().id

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())

it("has every experiment with the reading that judged it and its next step", async () => {
  expect(await listLabRecords(db, owner)).toEqual([])
  await registerExperiment(
    db,
    owner,
    experimentWish({ notBefore: "2026-12-30", waitsFor: "The sample feed." }),
    NOW
  )
  await setSteps(db, owner, experimentId, [
    { text: "Collect" },
    { text: "Judge", notBefore: "2026-12-31" },
    { text: "Write it down" },
  ])
  await finishStep(db, owner, experimentId, 1, NOW)
  for (const changes of [
    { kind: "learn" },
    { luckShare: 0.5 },
    { luckShare: 0.04, corrects: 2, note: "The one before was wrong." },
    { kind: "live", dataTo: "2026-12-20" },
  ] as const)
    expect(
      await addReading(
        db,
        owner,
        readingWish({ runUrl: null, ...changes }),
        NOW
      )
    ).toMatchObject({ added: true })
  await recordExperimentResult(
    db,
    owner,
    experimentId,
    {
      status: "done",
      verdict: "passes",
      luck: "x",
      result: `\n The finding.\n${"A long text. ".repeat(100)}The end.`,
    },
    NOW + 1
  )
  await importExperiments(
    db,
    owner,
    { experiments: [oldExperiment(1)], marks: [] },
    NOW
  )

  const records = await listLabRecords(db, owner)
  expect(records).toMatchObject([
    {
      experiment: { id: "old-1", imported: { line: 1 }, notBefore: null },
      ...{ judge: null, nextStep: null },
    },
    {
      experiment: {
        ...{ id: experimentId, status: "done", verdict: "passes", luck: "x" },
        ...{ notBefore: "2026-12-30", waitsFor: "The sample feed." },
        ...{ createdTs: NOW, updatedTs: NOW + 1 },
      },
      judge: { n: 3, kind: "judge", luckShare: 0.04 },
      nextStep: { n: 2, text: "Judge", notBefore: "2026-12-31" },
    },
  ])
  // The long texts stay in the database, but for the beginning of the result.
  const [, sample] = records === NO_EXPERIMENT_REGISTRY ? [] : records
  expect(sample?.experiment.result).toMatch(/^The finding\.\nA long text\./)
  expect(sample?.experiment.result).toHaveLength(300)
  expect(JSON.stringify(records)).not.toContain("The end.")
})
