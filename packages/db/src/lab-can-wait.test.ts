/**
 * A database from before migration 0016, as the live one is when this code arrives. The app
 * and the bots run on, and no row is another one afterwards.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { checkSchema, type Db, ensureSchema } from "./client"
import { addReading, listReadings } from "./experiment-readings"
import { finishStep, listSteps, setSteps } from "./experiment-steps"
import {
  findExperimentClash,
  listExperiments,
  NO_EXPERIMENT_REGISTRY,
  readExperiment,
  recordExperimentResult,
  registerExperiment,
  reviseExperimentPlan,
} from "./experiments"
import { MIGRATIONS } from "./migrations"
import {
  addStrategyVersion,
  linkExperimentStrategy,
  listExperimentStrategies,
  listStrategies,
  NO_STRATEGY_STORE,
  publishStrategyVersion,
  readStrategyRecord,
  registerStrategy,
  retireStrategy,
  withdrawStrategyVersion,
} from "./strategies"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import {
  experimentWish,
  NOW,
  readingWish,
  strategyWish,
  versionWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const experimentId = experimentWish().id

describe("before migration 0016", () => {
  let test: TestDatabase
  let db: Db
  beforeAll(async () => {
    test = await openTestDatabase()
    db = test.db
    const at = MIGRATIONS.findIndex(({ tag }) => tag.endsWith("_lab_store"))
    expect(at).toBeGreaterThan(0)
    await ensureSchema(db, MIGRATIONS.slice(0, at))
  })
  afterAll(() => test.close())

  it("the app and the bots start", async () => {
    await expect(checkSchema(db)).resolves.toBeUndefined()
  })

  it("experiments are registered, found, read, listed and judged as before", async () => {
    const wish = experimentWish()
    expect(await findExperimentClash(db, owner, wish)).toBeNull()
    expect(await registerExperiment(db, owner, wish, NOW)).toMatchObject({
      registered: true,
      experiment: { id: experimentId, mechanism: null, decides: null },
    })
    const done = await recordExperimentResult(
      db,
      owner,
      experimentId,
      { status: "done", verdict: "fails", result: "It lost." },
      NOW + 1
    )
    const stored = await readExperiment(db, owner, experimentId)
    expect(stored).toMatchObject({ status: "done", killIf: null, origin: null })
    expect(done).toEqual({ recorded: true, experiment: stored })
    expect(await listExperiments(db, owner)).toMatchObject({ rows: [stored] })
  })

  it("what needs the new tables or columns says that they are not there, and changes nothing", async () => {
    const link = {
      experimentId,
      versionId: "sample-strategy@1",
      role: "tests",
    } as const
    const planned = experimentWish({
      id: "with-a-plan",
      subject: "another-rule",
      worth: "A cent.",
    })
    for (const answer of [
      () => registerExperiment(db, owner, planned, NOW),
      () => reviseExperimentPlan(db, owner, experimentId, {}, NOW),
      () => addReading(db, owner, readingWish(), NOW),
      () => listReadings(db, owner, experimentId),
      () => setSteps(db, owner, experimentId, [{ text: "Collect" }]),
      () => finishStep(db, owner, experimentId, 1, NOW),
      () => listSteps(db, owner, experimentId),
    ])
      expect(await answer()).toBe(NO_EXPERIMENT_REGISTRY)
    for (const answer of [
      () => listStrategies(db, owner),
      () => readStrategyRecord(db, owner, "sample-strategy"),
      () => registerStrategy(db, owner, strategyWish(), NOW),
      () => addStrategyVersion(db, owner, "sample-strategy", versionWish(0)),
      () => publishStrategyVersion(db, owner, link.versionId, NOW),
      () => withdrawStrategyVersion(db, owner, link.versionId, NOW),
      () => retireStrategy(db, owner, "sample-strategy", "x", NOW),
      () => linkExperimentStrategy(db, owner, link),
      () => listExperimentStrategies(db, owner, { experimentId }),
    ])
      expect(await answer()).toBe(NO_STRATEGY_STORE)
    expect(await readExperiment(db, owner, planned.id)).toBeNull()
  })

  // Last: it applies the migration.
  it("its rows read back unchanged once the migration has run", async () => {
    const rows = async () =>
      (
        await test.postgres.query<Record<string, unknown>>(
          "select * from ktrader.experiments order by id"
        )
      ).rows
    const before = await rows()
    const read = await readExperiment(db, owner, experimentId)
    expect(before).toHaveLength(1)

    await ensureSchema(db)
    const after = await rows()
    expect(after).toMatchObject(before)
    const columns = Object.keys(before[0] ?? {})
    const added = Object.entries(after[0] ?? {}).filter(
      ([column]) => !columns.includes(column)
    )
    expect(added).toHaveLength(12)
    expect(added.every(([, value]) => value === null)).toBe(true)
    expect(await readExperiment(db, owner, experimentId)).toEqual(read)
    // And from now on it can have a plan.
    expect(
      await reviseExperimentPlan(db, owner, experimentId, { worth: "x" }, NOW)
    ).toMatchObject({ revised: true, experiment: { worth: "x" } })
  })
})
