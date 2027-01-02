/**
 * A database from before migration 0017, as the live one is when this code arrives. The app
 * and the bots run on, and no row is another one afterwards. It may lack 0016 too, and the
 * live one passes through each of the two states.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { checkSchema, type Db, ensureSchema } from "./client"
import { addReading, listReadings } from "./experiment-readings"
import { addSteps, finishStep, listSteps, setSteps } from "./experiment-steps"
import {
  countExperimentLines,
  countExperiments,
  findExperimentClash,
  listExperiments,
  NO_EXPERIMENT_REGISTRY,
  noteExperimentRepeat,
  readExperiment,
  recordExperimentResult,
  registerExperiment,
  reviseExperimentPlan,
} from "./experiments"
import { importExperiments, planImport } from "./experiments-import"
import { listLabRecords } from "./lab-records"
import { MIGRATIONS } from "./migrations"
import { ensureUser } from "./row-owner"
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
  oldExperiment,
  readingWish,
  strategyWish,
  versionWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const experimentId = experimentWish().id

/** A database that has every migration before the one that is named. */
async function openBefore(tagOfMigration: string): Promise<TestDatabase> {
  const test = await openTestDatabase()
  const at = MIGRATIONS.findIndex(({ tag }) => tag === tagOfMigration)
  expect(at).toBeGreaterThan(0)
  await ensureSchema(test.db, MIGRATIONS.slice(0, at))
  return test
}

/** What needs migration 0017, and what each answers without it. */
const needsTheStore = (
  db: Db
): (readonly [() => Promise<unknown>, string])[] => {
  const versionId = "sample-strategy@1"
  const link = { experimentId, versionId, role: "tests" } as const
  const planned = experimentWish({
    id: "with-a-plan",
    subject: "another-rule",
    worth: "A cent.",
  })
  const ofExperiments = [
    () => registerExperiment(db, owner, planned, NOW),
    () => reviseExperimentPlan(db, owner, experimentId, {}, NOW),
    () => addReading(db, owner, readingWish(), NOW),
    () => listReadings(db, owner, experimentId),
    () => setSteps(db, owner, experimentId, [{ text: "Collect" }]),
    () => addSteps(db, owner, experimentId, [{ text: "Judge" }]),
    () => finishStep(db, owner, experimentId, 1, NOW),
    () => listSteps(db, owner, experimentId),
  ]
  const ofStrategies = [
    () => listStrategies(db, owner),
    () => readStrategyRecord(db, owner, "sample-strategy"),
    () => registerStrategy(db, owner, strategyWish(), NOW),
    () => addStrategyVersion(db, owner, "sample-strategy", versionWish(0)),
    () => publishStrategyVersion(db, owner, versionId, NOW),
    () => withdrawStrategyVersion(db, owner, versionId, NOW),
    () => retireStrategy(db, owner, "sample-strategy", "x", NOW),
    () => linkExperimentStrategy(db, owner, link),
    () => listExperimentStrategies(db, owner, { experimentId }),
  ]
  return [
    ...ofExperiments.map((ask) => [ask, NO_EXPERIMENT_REGISTRY] as const),
    ...ofStrategies.map((ask) => [ask, NO_STRATEGY_STORE] as const),
  ]
}

const rowsOf = async (test: TestDatabase) =>
  (
    await test.postgres.query<Record<string, unknown>>(
      "select * from ktrader.experiments order by id"
    )
  ).rows

/** Every row is what it was, and each column that came since is empty. */
function expectOnlyAdded(
  before: Record<string, unknown>[],
  after: Record<string, unknown>[],
  columns: number
) {
  expect(after).toMatchObject(before)
  const old = Object.keys(before[0] ?? {})
  for (const row of after) {
    const added = Object.entries(row).filter(([name]) => !old.includes(name))
    expect(added).toHaveLength(columns)
    expect(added.every(([, value]) => value === null)).toBe(true)
  }
}

describe("before migrations 0016 and 0017", () => {
  let test: TestDatabase
  let db: Db
  beforeAll(async () => {
    test = await openBefore("0016_experiment_origin")
    db = test.db
    await ensureUser(db, owner)
    // As the code of that time wrote it.
    await test.postgres.exec(
      `insert into ktrader.experiments (user_id, id, title, question, hypothesis, subject, variation, data, fingerprint, status, links, created_ts, updated_ts)
       values ('owner', '${experimentId}', 'T', 'Q', 'H', 'sample-rule', '{}', '{"source": "s", "from": null, "to": null}', 'f', 'planned', '{}', '2026-12-28T13:15:00Z', '2026-12-28T13:15:00Z')`
    )
  })
  afterAll(() => test.close())

  it("the app and the bots start", async () => {
    await expect(checkSchema(db)).resolves.toBeUndefined()
  })

  it("everything says what is not there yet, and changes nothing", async () => {
    const before = await rowsOf(test)
    const record = { experiments: [oldExperiment(1)], marks: [] }
    for (const [ask, answer] of needsTheStore(db))
      expect(await ask()).toBe(answer)
    for (const ask of [
      () => registerExperiment(db, owner, experimentWish(), NOW),
      () => readExperiment(db, owner, experimentId),
      () => listExperiments(db, owner),
      () => listLabRecords(db, owner),
      () => importExperiments(db, owner, record, NOW),
    ])
      expect(await ask()).toBe(NO_EXPERIMENT_REGISTRY)
    expect(await rowsOf(test)).toEqual(before)
  })

  // Last: it applies the migrations.
  it("its rows read back unchanged once both migrations have run", async () => {
    const before = await rowsOf(test)
    expect(before).toHaveLength(1)
    await ensureSchema(db)
    expectOnlyAdded(before, await rowsOf(test), 17)
    expect(await readExperiment(db, owner, experimentId)).toMatchObject({
      title: "T",
      createdTs: NOW,
      registeredBy: null,
      worth: null,
    })
  })
})

describe("with migration 0016 and before 0017", () => {
  let test: TestDatabase
  let db: Db
  beforeAll(async () => {
    test = await openBefore("0017_lab_store")
    db = test.db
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
    expect(await listLabRecords(db, owner)).toMatchObject([
      {
        experiment: { id: experimentId, notBefore: null, waitsFor: null },
        ...{ judge: null, nextStep: null },
      },
    ])
  })

  it("the old record is brought in, and repeats, lines and subjects are kept and counted", async () => {
    const record = {
      experiments: [oldExperiment(1), oldExperiment(2, "old-1")],
      marks: [],
    }
    expect(await planImport(db, owner, record)).toMatchObject({ ok: true })
    expect(await importExperiments(db, owner, record, NOW)).toMatchObject({
      ok: true,
      plan: { known: 0 },
    })
    expect(await importExperiments(db, owner, record, NOW)).toMatchObject({
      plan: { added: [], known: 2 },
    })
    expect(await readExperiment(db, owner, "old-2")).toMatchObject({
      ...oldExperiment(2, "old-1"),
      mechanism: null,
    })
    expect(await countExperimentLines(db, owner, "old-1")).toBe(1)
    expect(await listExperiments(db, owner, { partOf: "old-1" })).toMatchObject(
      { rows: [{ id: "old-2" }] }
    )
    const repeat = { ts: NOW, by: "cli", id: "again", title: "Again" }
    await noteExperimentRepeat(db, owner, experimentId, repeat)
    expect(
      await listExperiments(db, owner, { isRepeated: true })
    ).toMatchObject({ rows: [{ id: experimentId, repeats: [repeat] }] })
    expect(await countExperiments(db, owner)).toEqual(
      expect.arrayContaining([
        { subject: experimentWish().subject, experiments: 1 },
        { subject: oldExperiment(1).subject, experiments: 2 },
      ])
    )
  })

  it("what needs the new tables or columns says that they are not there, and changes nothing", async () => {
    for (const [ask, answer] of needsTheStore(db))
      expect(await ask()).toBe(answer)
    expect(await readExperiment(db, owner, "with-a-plan")).toBeNull()
  })

  // Last: it applies the migration.
  it("its rows read back unchanged once the migration has run", async () => {
    const before = await rowsOf(test)
    const read = await readExperiment(db, owner, experimentId)
    expect(before).toHaveLength(3)

    await ensureSchema(db)
    expectOnlyAdded(before, await rowsOf(test), 12)
    expect(await readExperiment(db, owner, experimentId)).toEqual(read)
    // And from now on it can have a plan.
    expect(
      await reviseExperimentPlan(db, owner, experimentId, { worth: "x" }, NOW)
    ).toMatchObject({ revised: true, experiment: { worth: "x" } })
  })
})
