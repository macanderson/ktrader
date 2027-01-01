/**
 * The plan of an experiment and its readings. What the database itself refuses is in
 * `lab-guards.test.ts`, and that each function reaches its owner's rows only is in
 * `personal.test.ts`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import { addReading, listReadings } from "./experiment-readings"
import { finishStep, setSteps } from "./experiment-steps"
import {
  readExperiment,
  recordExperimentResult,
  registerExperiment,
  reviseExperimentPlan,
} from "./experiments"
import { importExperiments } from "./experiments-import"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "./testing/database"
import {
  experimentWish,
  NOW,
  oldExperiment,
  readingWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const { id } = experimentWish()
const addedTs = expect.any(Number) as number
const PLAN = {
  mechanism: "Made-up sellers are in a hurry.",
  killIf: "It loses on both halves.",
  seenBefore: "Nothing.",
  knownInputs: "The bid, 1 second old.",
  testPlan: "One look at 30 days.",
  luckPlan: "Shuffled days, 3 versions.",
  worth: "A cent a contract.",
  decides: {
    metric: "net per contract",
    unit: "cents",
    bar: 0.5,
    direction: "at_least",
    baseline: "the same rule without the exit",
  },
  followsId: null,
  notBefore: "2026-12-01",
  waitsFor: "The books of November.",
  origin: "https://example.com/issues/1",
} as const

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(() => startOver(test))

const register = (changes: Parameters<typeof experimentWish>[0] = {}) =>
  registerExperiment(db, owner, experimentWish(changes), NOW)
const add = (changes: Parameters<typeof readingWish>[0] = {}, now = NOW) =>
  addReading(db, owner, readingWish(changes), now)
const revise = (changes: Parameters<typeof reviseExperimentPlan>[3]) =>
  reviseExperimentPlan(db, owner, id, changes, NOW + 5)

describe("the plan", () => {
  it("is registered with the experiment and read back whole", async () => {
    const answer = await register(PLAN)
    expect(answer).toMatchObject({ registered: true, experiment: PLAN })
    expect(await readExperiment(db, owner, id)).toEqual(
      typeof answer === "object" && answer.registered && answer.experiment
    )
  })

  it("names an experiment that is there when it continues one", async () => {
    expect(await register({ followsId: "none" })).toEqual({
      registered: false,
      clash: { kind: "follows_nothing", followsId: "none" },
    })
    await register()
    const next = {
      id: "sample-exit-65-december",
      data: { source: "made-up books", from: "2026-12-01", to: null },
      seen: [id],
      followsId: id,
    }
    expect(await register(next)).toMatchObject({
      registered: true,
      experiment: { followsId: id },
    })
  })

  it("changes where something is sent while there is no reading", async () => {
    await register(PLAN)
    expect(await revise({ worth: null, killIf: "It loses." })).toMatchObject({
      revised: true,
      experiment: {
        ...PLAN,
        worth: null,
        killIf: "It loses.",
        updatedTs: NOW + 5,
      },
    })
    expect(await readExperiment(db, owner, id)).toMatchObject({
      ...PLAN,
      worth: null,
      killIf: "It loses.",
      createdTs: NOW,
      updatedTs: NOW + 5,
    })
  })

  it("has a question and a hypothesis that change until the first reading, and it stays the same test", async () => {
    await register()
    const words = { question: "Does it pay?", hypothesis: "It earns 2 cents." }
    const before = await readExperiment(db, owner, id)
    expect(await revise(words)).toMatchObject({
      revised: true,
      experiment: words,
    })
    expect(await readExperiment(db, owner, id)).toEqual({
      ...(before as object),
      ...words,
      updatedTs: NOW + 5,
    })
    // Neither is in the fingerprint, so the same test is refused with any words.
    for (const hypothesis of [words.hypothesis, experimentWish().hypothesis])
      expect(
        await register({ id: "again", hypothesis, seen: [id] })
      ).toMatchObject({
        registered: false,
        clash: { kind: "tested_already", experiment: { id } },
      })
    await add({ kind: "learn" })
    for (const change of [{ question: "x" }, { hypothesis: "x" }])
      expect(await revise(change)).toEqual({
        revised: false,
        problem: "has_reading",
      })
    expect(await revise(words)).toMatchObject({ revised: true })
    expect(await readExperiment(db, owner, id)).toMatchObject(words)
  })

  it("continues neither itself nor one that is not there", async () => {
    await register()
    for (const followsId of [id, "none"])
      expect(await revise({ followsId })).toEqual({
        revised: false,
        problem: "follows_nothing",
        followsId,
      })
    expect(
      await reviseExperimentPlan(db, owner, "none", { worth: "x" }, NOW)
    ).toEqual({ revised: false, problem: "no_experiment" })
  })

  it("is fixed by the first reading, of whatever kind", async () => {
    await register(PLAN)
    await add({ kind: "learn" })
    const before = await readExperiment(db, owner, id)
    expect(await revise({ killIf: "Never." })).toEqual({
      revised: false,
      problem: "has_reading",
    })
    // What is there already is no change.
    expect(
      await revise({
        killIf: PLAN.killIf,
        decides: {
          ...PLAN.decides,
        },
      })
    ).toEqual({ revised: true, experiment: before })
    expect(await readExperiment(db, owner, id)).toEqual(before)
  })
})

describe("addReading", () => {
  beforeEach(async () => {
    await register()
  })

  it("numbers the readings from 1 and reads them back whole, also without one number", async () => {
    const bare = {
      kind: "learn",
      dataFrom: null,
      dataTo: null,
      value: null,
      margin: null,
      baselineValue: null,
      sampleCount: null,
      sampleDays: null,
      versionsTried: null,
      luckShare: null,
      passed: null,
      provenance: "seen",
      program: null,
      commit: null,
      runUrl: null,
      outputSha256: null,
    } as const
    expect(await add(bare)).toEqual({
      added: true,
      reading: { ...readingWish(bare), n: 1, ts: NOW, addedTs },
    })
    await add({}, NOW + 1)
    expect(await listReadings(db, owner, id)).toEqual([
      { ...readingWish(bare), n: 1, ts: NOW, addedTs },
      { ...readingWish(), n: 2, ts: NOW + 1, addedTs },
    ])
    expect(await listReadings(db, owner, "none")).toEqual([])
  })

  it("adds the same reading of one run once, and another metric or kind of it as well", async () => {
    await add()
    const first = { added: false, reading: { n: 1, value: 0.1 + 0.2 } }
    expect(await add({ note: "Again." }, NOW + 1)).toMatchObject({
      ...first,
      problem: "repeated",
    })
    // Other numbers for the same thing are not the same reading, and nobody is told that they are.
    for (const changes of [
      { value: 9 },
      { passed: false },
      { unit: "dollars" },
      { luckShare: null },
    ])
      expect(await add(changes)).toMatchObject({ ...first, problem: "differs" })
    expect(await add({ kind: "repeat" })).toMatchObject({ added: true })
    expect(await add({ kind: "repeat", metric: "hit rate" })).toMatchObject({
      added: true,
    })
    // Two readings by hand have no run that tells them apart.
    for (const n of [4, 5])
      expect(await add({ kind: "learn", runUrl: null })).toMatchObject({
        added: true,
        reading: { n },
      })
  })

  it("adds another one of the same run for other days", async () => {
    await add({ kind: "learn" })
    for (const [n, days] of [
      [2, { dataFrom: "2026-11-15" }],
      [3, { dataTo: "2026-11-14" }],
    ] as const)
      expect(await add({ kind: "learn", ...days })).toMatchObject({
        added: true,
        reading: { n, ...days },
      })
  })

  it("refuses a judge reading of days after the last day of the experiment, and of days that nobody names", async () => {
    for (const dataTo of ["2026-12-01", "2026-12-07", "infinity", null])
      expect(await add({ dataTo })).toEqual({
        added: false,
        problem: "outside_data",
      })
    expect(await listReadings(db, owner, id)).toEqual([])
    // Where the data has no last day, neither has the judge.
    const open = {
      id: "open-end",
      data: { source: "made-up books", from: "2026-11-01", to: null },
      seen: [id],
    }
    await register(open)
    expect(await add({ experimentId: open.id, dataTo: null })).toMatchObject({
      added: true,
    })
  })

  it("takes any other reading of later days, and of days that nobody names", async () => {
    for (const [kind, dataTo] of [
      ["live", "2026-12-07"],
      ["learn", "2026-12-07"],
      ["repeat", null],
    ] as const)
      expect(await add({ kind, dataTo })).toMatchObject({
        added: true,
        reading: { kind, dataTo },
      })
  })

  it("names what is wrong with its days or its luck share, and adds nothing", async () => {
    expect(await add({ dataFrom: "2026-11-30", dataTo: "2026-11-01" })).toEqual(
      { added: false, problem: "days_reversed" }
    )
    for (const luckShare of [-0.01, 1.01])
      expect(await add({ luckShare })).toEqual({
        added: false,
        problem: "bad_luck_share",
      })
    expect(await listReadings(db, owner, id)).toEqual([])
  })

  it("refuses a second judge reading that does not name the first one", async () => {
    await add()
    const second = { runUrl: "https://example.com/run/2" }
    expect(await add(second)).toMatchObject({
      added: false,
      problem: "judged_already",
      reading: { n: 1 },
    })
    expect(await add({ ...second, corrects: 1 })).toMatchObject({
      added: true,
      reading: { n: 2, corrects: 1 },
    })
    // The next one corrects the one that counts now.
    const third = { runUrl: "https://example.com/run/3" }
    expect(await add(third)).toMatchObject({
      problem: "judged_already",
      reading: { n: 2 },
    })
    expect(await add({ ...third, corrects: 1 })).toEqual({
      added: false,
      problem: "corrects_nothing",
    })
    expect(await add({ ...third, corrects: 2 })).toMatchObject({ added: true })
  })

  it("corrects only a reading of the same kind that is there", async () => {
    await add({ kind: "learn" })
    for (const corrects of [1, 9])
      expect(await add({ corrects })).toEqual({
        added: false,
        problem: "corrects_nothing",
      })
  })

  it("takes the time of a reading from before, numbers it in the order added, and shows when it came in", async () => {
    const clock = async () => {
      const { rows } = await test.postgres.query<{ ms: number }>(
        "select floor(extract(epoch from now()) * 1000)::float8 as ms"
      )
      return rows[0]?.ms ?? NaN
    }
    const start = await clock()
    await add({ kind: "learn" })
    expect(await add({ ts: NOW - 86_400_000 })).toMatchObject({
      added: true,
      reading: { n: 2, ts: NOW - 86_400_000 },
    })
    // Not even an insert by hand can say that it was there earlier.
    await test.postgres.exec(`
      insert into ktrader.experiment_readings (user_id, experiment_id, n, kind, ts, added_ts, data_to, metric, unit, provenance, by)
      values ('owner', '${id}', 3, 'learn', '2026-01-01', '2026-01-01', '2026-11-30', 'm', 'u', 'seen', 'tester')`)
    const end = await clock()
    const readings = await listReadings(db, owner, id)
    if (typeof readings === "string") throw new Error(readings)
    expect(readings.map(({ n }) => n)).toEqual([1, 2, 3])
    for (const reading of readings) {
      expect(reading.addedTs).toBeGreaterThanOrEqual(start)
      expect(reading.addedTs).toBeLessThanOrEqual(end)
    }
  })

  it("refuses a time in the future", async () => {
    expect(await add({ ts: NOW + 1 })).toEqual({
      added: false,
      problem: "in_future",
    })
    expect(await listReadings(db, owner, id)).toEqual([])
  })

  it("says so when there is no such experiment", async () => {
    expect(await add({ experimentId: "none" })).toEqual({
      added: false,
      problem: "no_experiment",
    })
  })
})

describe("a verdict and the judge reading", () => {
  const done = (verdict: "passes" | "fails" | "unclear") =>
    recordExperimentResult(
      db,
      owner,
      id,
      { status: "done", verdict, result: "Made up." },
      NOW + 9
    )
  beforeEach(async () => {
    await register()
  })

  it.each([
    [true, "fails", "passes"],
    [false, "passes", "fails"],
  ] as const)(
    "with passed %s the experiment cannot be done as %s",
    async (passed, wrong, right) => {
      await add({ passed })
      const before = await readExperiment(db, owner, id)
      expect(await done(wrong)).toEqual({
        recorded: false,
        problem: "contradicts_judge",
      })
      expect(await readExperiment(db, owner, id)).toEqual(before)
      expect(await done("unclear")).toMatchObject({ recorded: true })
      expect(await done(right)).toMatchObject({ recorded: true })
    }
  )

  it("only the reading that no other corrects counts", async () => {
    await add({ passed: true })
    await add({ passed: false, corrects: 1 })
    expect(await done("passes")).toMatchObject({ problem: "contradicts_judge" })
    expect(await done("fails")).toMatchObject({ recorded: true })
  })

  it("readings of other kinds and one without an answer stand in nobody's way", async () => {
    await add({ kind: "learn", passed: false })
    await add({ passed: null })
    expect(await done("passes")).toMatchObject({ recorded: true })
  })

  it("refuses a judge reading against an experiment that is done", async () => {
    await done("passes")
    expect(await add({ passed: false })).toEqual({
      added: false,
      problem: "contradicts_verdict",
      verdict: "passes",
    })
    await recordExperimentResult(db, owner, id, { status: "running" }, NOW + 10)
    expect(await add({ passed: false })).toMatchObject({ added: true })
  })
})

describe("an experiment of the old record", () => {
  const old = oldExperiment(1)
  const bring = (record: Partial<Parameters<typeof importExperiments>[2]>) =>
    importExperiments(db, owner, { experiments: [], marks: [], ...record }, NOW)

  it("takes a plan, readings and steps like any other, and is brought in again without a change", async () => {
    await bring({ experiments: [old] })
    expect(
      await reviseExperimentPlan(db, owner, old.id, PLAN, NOW)
    ).toMatchObject({ revised: true, experiment: PLAN })
    expect(
      await setSteps(db, owner, old.id, [{ text: "Collect" }])
    ).toMatchObject({ set: true })
    expect(
      await finishStep(db, owner, old.id, 1, NOW, NOW - 1_000)
    ).toMatchObject({ finished: true })
    // It came in done, so its judge reading has to fit its verdict, as with any other.
    expect(await add({ experimentId: old.id, passed: true })).toMatchObject({
      problem: "contradicts_verdict",
    })
    const ts = NOW - 86_400_000
    expect(
      await add({ experimentId: old.id, passed: false, ts })
    ).toMatchObject({ added: true, reading: { n: 1, ts } })
    expect(
      await reviseExperimentPlan(db, owner, old.id, { worth: "x" }, NOW)
    ).toEqual({ revised: false, problem: "has_reading" })
    const before = await readExperiment(db, owner, old.id)
    expect(before).toMatchObject({ ...old, ...PLAN })
    expect(await bring({ experiments: [old] })).toMatchObject({
      plan: { added: [], known: 1 },
    })
    expect(await readExperiment(db, owner, old.id)).toEqual(before)
  })

  it("gets its mark even when it has a reading already", async () => {
    await register()
    // One from before migration 0016 says nobody registered it.
    await test.postgres.exec(
      "update ktrader.experiments set registered_by = null"
    )
    expect(await add()).toMatchObject({ added: true })
    const { imported } = old
    expect(await bring({ marks: [{ id, imported }] })).toMatchObject({
      plan: { marked: [{ id }] },
    })
    expect(await readExperiment(db, owner, id)).toMatchObject({
      imported,
      createdTs: Date.parse(imported.date),
    })
  })
})
