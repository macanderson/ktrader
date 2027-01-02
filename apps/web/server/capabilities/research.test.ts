/**
 * The commands on the plan, the readings, the steps and the end of an experiment, as an agent
 * gets them. `research-sealed.test.ts` has what is kept from it, `strategy-records.test.ts`
 * the strategies, and `experiment-runs.test.ts` the runs.
 */
import { listReadings } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { DECIDES, JUDGE, labBench, SAMPLE } from "../testing/lab"
import { NOW, OWNER } from "../testing/tools"

import { nearestFirst } from "./experiment-judged"
import { readApprovals } from "./store"

const bench = labBench()
const { done, told, refused } = bench
const ID = SAMPLE.id
const readings = async () => {
  const all = await listReadings(bench.test.db, OWNER, ID)
  return all as Exclude<typeof all, string>
}
const logged = () => readApprovals(bench.tools.store, OWNER)
const REVISE = "experiment_plan_revise"
const ADD = "experiment_reading_add"
const RECORD = "experiment_record_result"
const STEPS = "experiment_steps_set"

it("takes an agent from the plan to new days with the calls that the answers name", async () => {
  const answer = await told("experiment_register", {
    ...SAMPLE,
    ...{ killIf: "Less than 1 cent.", decides: DECIDES },
  })
  // Short: nothing of what was sent comes back.
  expect(Object.keys(answer)).toEqual(["done", "next"])
  expect(answer.next).toContain(`experiment_run_start {"id":"${ID}"`)

  const added = await told(ADD, { ...JUDGE, luckShare: 0.04 })
  expect(added.done).toBe(
    `Added reading 1 to "${ID}". It passed. experiment_record_result {"id":"${ID}","status":"done"} ends the experiment with that.`
  )
  const ended = await told(RECORD, { id: ID, status: "done" })
  expect(ended.done).toBe(
    `Wrote down that the experiment "${ID}" is done, with the verdict "passes".`
  )
  expect(ended.next).toContain(`"followsId":"${ID}"`)
  expect(await told("experiment_read", { id: ID })).toMatchObject({
    killIf: "Less than 1 cent.",
    ...{ status: "done", verdict: "passes" },
    result:
      "net per contract: 1.5 cents against at least 1.\nJudge reading 1, from 2026-11-01 to 2026-11-30.",
    luck: "Luck alone does as well 4 times in 100.",
    readings: [{ n: 1, kind: "judge", value: 1.5, passed: true }],
  })

  // Whoever continues an experiment need not name it in `seen` as well.
  const next = await told("experiment_register", {
    ...{ ...SAMPLE, id: "sample-exit-65-december", followsId: ID },
    data: { source: "made-up books", from: "2026-12-01", to: "2026-12-20" },
  })
  expect(next.done).toBe(
    `Registered the experiment "sample-exit-65-december" as planned. The nearest on "sample-rule": "${ID}" (A sample exit; passes).`
  )
})

describe("experiment_register", () => {
  it("sent twice registers once, and says so", async () => {
    await done("experiment_register", SAMPLE)
    const again = await told("experiment_register", SAMPLE)
    expect(again.done).toBe(
      `"${ID}" is registered already with this subject, variation and data, so nothing was changed. It is planned and has no verdict yet. experiment_plan_revise changes its words and its plan until it has a reading.`
    )
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      repeats: [],
    })
  })

  it("names the experiments nearest to the question first", () => {
    const one = (title: string) => ({ title, question: "", hypothesis: "" })
    const [far, near, other] = [
      one("The depth of the book"),
      one("Selling early when the price falls"),
      one("News before the close"),
    ]
    expect(nearestFirst([far, near, other], one("Selling early"))).toEqual([
      near,
      far,
      other,
    ])
  })

  it("refuses to follow an experiment that is not there, and names the field", async () => {
    expect(
      await refused("experiment_register", { ...SAMPLE, followsId: "nobody" })
    ).toMatchObject({
      status: 404,
      error: expect.stringMatching(/^followsId: /) as unknown,
    })
  })
})

describe("experiment_plan_revise", () => {
  it("changes what is sent and clears what is null, and twice is as good as once", async () => {
    await done("experiment_register", { ...SAMPLE, worth: "Little." })
    const change = { id: ID, hypothesis: "It earns 2 cents.", worth: null }
    const first = await told(REVISE, change)
    expect(await told(REVISE, change)).toEqual(first)
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ hypothesis: "It earns 2 cents.", worth: null },
      question: SAMPLE.question,
    })
  })

  it("is refused after the first reading, with the call that works", async () => {
    await done("experiment_register", SAMPLE)
    await done(ADD, { ...JUDGE, kind: "learn" })
    const before = await logged()
    expect(await refused(REVISE, { id: ID, killIf: "Later." })).toEqual({
      ...{ status: 409, reason: "plan_fixed" },
      error: `"${ID}" has a reading, so its plan is fixed and nothing was changed. Write the new plan down as an experiment of its own: experiment_register with a new id, its own variation or days, and "followsId":"${ID}".`,
    })
    expect(await logged()).toEqual(before)
  })

  it("is refused without a field to change, and for an experiment to follow that is not there", async () => {
    await done("experiment_register", SAMPLE)
    expect(await refused(REVISE, { id: ID })).toMatchObject({
      reason: "bad_input",
      error: expect.stringContaining("at least one field") as unknown,
    })
    for (const followsId of [ID, "nobody"])
      expect(await refused(REVISE, { id: ID, followsId })).toMatchObject({
        ...{ status: 404, reason: "follows_nothing" },
      })
  })
})

describe("experiment_reading_add", () => {
  it("adds one reading when the same one is sent twice", async () => {
    await done("experiment_register", SAMPLE)
    await done(ADD, JUDGE)
    const again = await told(ADD, JUDGE)
    expect(again.done).toBe(
      `Reading 1 of "${ID}" says this already, so nothing was added.`
    )
    expect(await readings()).toHaveLength(1)
  })

  it("fills in the days of the experiment, who sent it and when", async () => {
    await done("experiment_register", SAMPLE)
    await done(ADD, JUDGE)
    await done(ADD, { ...JUDGE, kind: "live", runUrl: "bot run 1" })
    expect(await readings()).toMatchObject([
      {
        ...{ dataFrom: "2026-11-01", dataTo: "2026-11-30", by: "tester" },
        ...{ provenance: "seen", ts: NOW, passed: null },
      },
      { kind: "live", dataFrom: null, dataTo: null },
    ])
  })

  it.each([
    [0.5, false],
    [1, true],
    [null, null],
  ])("works out from the plan whether %s passed: %s", async (value, passed) => {
    await done("experiment_register", { ...SAMPLE, decides: DECIDES })
    await done(ADD, { ...JUDGE, value })
    expect(await readings()).toMatchObject([{ passed }])
  })

  it("refuses with the field, what is wrong and what to send", async () => {
    await done("experiment_register", { ...SAMPLE, decides: DECIDES })
    const cases: [object, string, RegExp][] = [
      [{ passed: false }, "passed_wrong", /^passed: 1\.5 reaches the bar/],
      [{ dataTo: "2026-12-02" }, "outside_data", /^dataTo: .*"followsId"/],
      [{ provenance: "lab" }, "bad_input", /provenance: .*program and commit/],
      [{ luckShare: 4 }, "bad_input", /luckShare/],
      [
        { dataFrom: "2026-11-09", dataTo: "2026-11-01" },
        "bad_input",
        /dataTo: It is before dataFrom/,
      ],
      [
        { metric: "hit rate" },
        "other_metric",
        /^metric: .*"metric":"net per contract","unit":"cents"/,
      ],
      [{ unit: "percent" }, "other_metric", /^unit: .*"kind":"learn"/],
      [{ corrects: 7 }, "corrects_nothing", /^corrects: .*Leave corrects out/],
    ]
    for (const [changes, reason, words] of cases) {
      const refusal = await refused(ADD, { ...JUDGE, ...changes })
      expect(refusal).toMatchObject({ reason })
      expect(refusal.error).toMatch(words)
    }
    expect(await readings()).toEqual([])
  })

  it("refuses another number for the same measurement and a second judge, and takes a correction", async () => {
    await done("experiment_register", { ...SAMPLE, decides: DECIDES })
    await done(ADD, JUDGE)
    const other = { ...JUDGE, value: 0.5 }
    expect((await refused(ADD, other)).error).toBe(
      `Reading 1 of "${ID}" has the same runUrl, metric, kind and days with other numbers: value is 1.5 there, passed is true there. If it is wrong, send yours again with "corrects":1. If yours measures something else, give it a metric of its own.`
    )
    expect(await refused(ADD, { ...other, runUrl: "run-2" })).toMatchObject({
      reason: "judged_already",
      error: expect.stringContaining('"corrects":1') as unknown,
    })
    await done(RECORD, { id: ID, status: "done" })
    // The experiment is done with the other verdict, and the refusal says how to go on.
    const correction = { ...other, corrects: 1 }
    expect(await refused(ADD, correction)).toMatchObject({
      reason: "contradicts_verdict",
      error: expect.stringContaining('"status":"running"') as unknown,
    })
    await done(RECORD, { id: ID, status: "running" })
    await done(ADD, correction)
    // What was written down of the wrong reading does not stay.
    await done(RECORD, { id: ID, status: "done" })
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      verdict: "fails",
      result: expect.stringContaining("0.5 cents") as unknown,
    })
  })

  it("writes down in the log of changes what was sent and who sent it", async () => {
    await done("experiment_register", SAMPLE)
    await done(ADD, JUDGE)
    const entry = (await logged()).at(-1)
    expect(entry).toMatchObject({
      ...{ capability: ADD, via: "mcp", state: "done", input: JUDGE },
      outcome: expect.stringContaining("Added reading 1") as unknown,
    })
    expect(entry?.details).toContainEqual({ label: "value", value: "1.5" })
  })
})

it("names a next call that fits what was just done", async () => {
  const next = async (name: string, input: object) =>
    (await told(name, input)).next
  await done("experiment_register", { ...SAMPLE, decides: DECIDES })
  expect(await next("experiment_register", SAMPLE)).toContain("experiment_read")
  const read = `experiment_read {"id":"${ID}"}`
  expect(await next(ADD, { ...JUDGE, kind: "learn" })).toContain(
    `${ADD} {"id":"${ID}","kind":"judge"}`
  )
  for (const kind of ["judge", "live", "repeat"])
    expect(await next(ADD, { ...JUDGE, kind }), kind).toContain(read)
  expect(await next(RECORD, { id: ID, links: { runs: ["run-1"] } })).toContain(
    read
  )
  expect(await next(RECORD, { id: ID, status: "running" })).toContain(ADD)
  expect(
    await next(RECORD, { id: ID, status: "abandoned", result: "No data." })
  ).toContain(`${RECORD} {"id":"${ID}","status":"running"}`)
  await done(STEPS, { id: ID, steps: [{ text: "One" }, { text: "Two" }] })
  expect(await next(STEPS, { id: ID, done: [1] })).toContain('"done":[2]')
  expect(await next(STEPS, { id: ID, done: [2] })).toContain(read)
})

describe("experiment_record_result", () => {
  it("keeps what is sent over what the judge reading says", async () => {
    await done("experiment_register", { ...SAMPLE, decides: DECIDES })
    await done(ADD, JUDGE)
    await done(RECORD, {
      ...{ id: ID, status: "done", verdict: "unclear", result: "Too few." },
    })
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ verdict: "unclear", result: "Too few." },
    })
  })

  it("asks for a verdict when the judge reading has none", async () => {
    await done("experiment_register", SAMPLE)
    await done(ADD, JUDGE)
    const refusal = await refused(RECORD, { id: ID, status: "done" })
    expect(refusal.reason).toBe("not_whole")
    expect(refusal.error).toContain("Send a verdict")
    expect(refusal.error).not.toContain("a result, with")
  })

  it("adds links without a status", async () => {
    await done("experiment_register", SAMPLE)
    await done(RECORD, { id: ID, links: { runs: ["run-1"] } })
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      ...{ status: "planned", links: { runs: ["run-1"] } },
    })
  })
})

describe("experiment_steps_set", () => {
  const steps = [{ text: "Get the data" }, { text: "Judge it" }]
  it("writes the list and marks what is done, and twice is as good as once", async () => {
    await done("experiment_register", SAMPLE)
    await done(STEPS, { id: ID, steps })
    for (let time = 0; time < 2; time++)
      expect((await told(STEPS, { id: ID, done: [1] })).done).toBe(
        `"${ID}" has 2 steps, 1 of them done. Step 2 is next.`
      )
    expect(await told("experiment_read", { id: ID })).toMatchObject({
      steps: [
        { n: 1, text: "Get the data", done: new Date(NOW).toISOString() },
        { n: 2, text: "Judge it", done: null },
      ],
    })
  })

  it("adds steps behind those that are there, up to 100, and never with a whole list", async () => {
    await done("experiment_register", SAMPLE)
    await done(STEPS, { id: ID, steps, done: [1] })
    const add = [{ text: "Write it down" }]
    expect((await told(STEPS, { id: ID, add })).done).toBe(
      `"${ID}" has 3 steps, 1 of them done. Step 2 is next.`
    )
    const many = Array.from({ length: 98 }, () => ({ text: "Look" }))
    expect(await refused(STEPS, { id: ID, add: many })).toMatchObject({
      ...{ status: 409, reason: "too_many_steps" },
    })
    expect(await refused(STEPS, { id: ID, add, steps })).toMatchObject({
      reason: "bad_input",
      error: expect.stringContaining("not both") as unknown,
    })
    expect((await told("experiment_read", { id: ID })).steps).toHaveLength(3)
  })

  it("refuses to drop a step that is done and to finish one that is not there", async () => {
    await done("experiment_register", SAMPLE)
    await done(STEPS, { id: ID, steps, done: [1] })
    expect(await refused(STEPS, { id: ID, steps: [] })).toMatchObject({
      reason: "drops_done",
      error: expect.stringContaining('"Get the data"') as unknown,
    })
    // Nothing of a call that is refused stays, also when its first half would have worked.
    expect(
      await refused(STEPS, { id: ID, steps: [...steps, steps[1]], done: [9] })
    ).toMatchObject({ status: 404, reason: "no_step" })
    expect((await told("experiment_read", { id: ID })).steps).toHaveLength(2)
  })
})
