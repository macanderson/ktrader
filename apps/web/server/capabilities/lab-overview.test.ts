/**
 * `lab_overview` as an agent gets it, and the same overview as the owner sees it on a page.
 * `packages/core/src/lab-overview.test.ts` has the groups and their order. Every experiment here
 * is made up.
 */
import { NAMES } from "@ktrader/capabilities/registry"
import {
  addReading,
  recordExperimentResult,
  registerExperiment,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { experimentWish, readingWish } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { NOW, OWNER, testTools } from "../testing/tools"

import { type Asker, forModel, invoke } from "./invoke"
import { NEXT, overviewOf } from "./lab-overview"

let test: TestDatabase
let asker: Asker
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  await startOver(test)
  const tools = testTools(OWNER, () => Promise.resolve(test.db))
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})

const overview = async (input: object = {}): Promise<string> => {
  const answer = await invoke("lab_overview", input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return forModel("lab_overview", answer.value)
}

type Wish = Partial<Parameters<typeof registerExperiment>[2]>
type Result = Partial<Parameters<typeof recordExperimentResult>[3]>

/** An experiment, with its result and its judge reading where there are any. */
async function study(
  id: string,
  {
    wish = {},
    result,
    judge,
  }: {
    wish?: Wish
    result?: Result
    judge?: Partial<ReturnType<typeof readingWish>>
  } = {}
): Promise<void> {
  const registered = await registerExperiment(
    test.db,
    OWNER,
    experimentWish({
      ...{ id, title: `The study ${id}`, subject: id, variation: { id } },
      ...wish,
    }),
    NOW
  )
  expect(registered).toMatchObject({ registered: true })
  if (judge)
    expect(
      await addReading(
        test.db,
        OWNER,
        readingWish({ experimentId: id, ...judge }),
        NOW
      )
    ).toMatchObject({ added: true })
  if (result)
    await recordExperimentResult(
      test.db,
      OWNER,
      id,
      { status: "done", result: "A sample result.", ...result },
      NOW
    )
}

it("tells in few words what stands where, with the next command for each group", async () => {
  await study("sample-pass", {
    result: { verdict: "passes", percentADay: 0.4 },
    judge: { passed: true },
  })
  await study("sample-fail", {
    result: {
      verdict: "fails",
      luck: "1 in 2.",
      followed: { kind: "nothing" },
    },
  })
  await study("sample-wait", { wish: { notBefore: "2030-01-05" } })

  const told: unknown = JSON.parse(await overview())
  const pass = {
    ...{ id: "sample-pass", title: "The study sample-pass" },
    finding: "A sample result.",
    ...{ subject: "sample-pass", verdict: "passes", percentADay: 0.4 },
    ...{ luckAlone: 0.04, versionsTried: 3, days: 30, evidence: "measured" },
    day: new Date(NOW).toISOString().slice(0, 10),
  }
  const experimentRead = expect.stringContaining("experiment_read") as unknown
  expect(told).toEqual({
    questions: {
      ...{ tried: 2, heldUp: 1, failed: 1, cannotTell: 0, withheld: 0 },
      ...{ open: 1, abandoned: 0, linesOfOldStudies: 0 },
    },
    heldUpAndUnused: { all: 1, next: experimentRead, experiments: [pass] },
    open: {
      ...{ all: 1, next: experimentRead },
      experiments: [
        {
          ...{ id: "sample-wait", title: "The study sample-wait" },
          ...{ subject: "sample-wait", state: "waiting" },
          notBefore: "2030-01-05",
        },
      ],
    },
    newest: {
      ...{ all: 2, next: experimentRead },
      experiments: [
        {
          ...{ id: "sample-fail", title: "The study sample-fail" },
          ...{ subject: "sample-fail", verdict: "fails", days: 30 },
          finding: "A sample result.",
          ...{ luckAlone: "1 in 2.", evidence: "registered" },
          ...{ followed: "nothing", day: pass.day },
        },
        pass,
      ],
    },
    subjects: {
      all: 3,
      next: expect.stringContaining("experiments_list") as unknown,
      subjects: [
        { subject: "sample-fail", tried: 1, failed: 1 },
        { subject: "sample-pass", tried: 1, heldUp: 1 },
        { subject: "sample-wait", open: 1 },
      ],
    },
  })
})

it("leads to the commands that carry an experiment on, each one by a name that exists", () => {
  const named = Object.values(NEXT).flatMap(
    (text) => text.match(/[a-z]+(?:_[a-z]+)+/g) ?? []
  )
  expect(named.filter((name) => !NAMES.some((one) => one === name))).toEqual([])
  expect(named).toEqual(
    expect.arrayContaining([
      ...["experiment_register", "experiment_run_start"],
      ...["experiment_reading_add", "experiment_record_result"],
      "strategy_version_add",
    ])
  )
})

it("is short by default, and tells more when it is asked for more", async () => {
  const title = "A sample title that goes on for as long as a title may go on. "
  for (let n = 0; n < 24; n++)
    await study(`sample-number-${n}`, {
      wish: { title: title.repeat(2) },
      ...(n % 3 > 0 && {
        result: {
          ...{ verdict: "passes", luck: title.repeat(3) },
          result: title.repeat(9),
          ...{ percentADay: n / 10 },
        },
      }),
    })
  const short = await overview()
  // About 2,000 tokens.
  expect(short.length).toBeLessThan(8_000)
  expect((await overview({ most: 20 })).length).toBeGreaterThan(
    2 * short.length
  )
})

it("keeps a result at hand until what came of it is written down, as its next command says", async () => {
  await study("sample-pass", { result: { verdict: "passes" } })
  expect(JSON.parse(await overview())).toMatchObject({
    heldUpAndUnused: {
      all: 1,
      next: expect.stringContaining(
        'experiment_record_result {"id":"<id>","status":"done","followed":{"kind":"candidate"'
      ) as unknown,
    },
  })
  const followed = { kind: "candidate", what: "sample-late" }
  const answer = await invoke(
    "experiment_record_result",
    { id: "sample-pass", status: "done", followed },
    asker
  )
  expect(answer.ok).toBe(true)
  expect(JSON.parse(await overview())).toMatchObject({
    heldUpAndUnused: { all: 0 },
  })
})

it("says what is overdue, and that first", async () => {
  const data = { source: "made-up books", from: "2020-01-01" }
  await study("sample-a-ready", {
    wish: { data: { ...data, to: "2020-01-31" } },
  })
  await study("sample-over", {
    wish: { data: { ...data, to: "2020-02-29" } },
    result: { status: "running" },
  })
  expect(JSON.parse(await overview())).toMatchObject({
    open: {
      experiments: [
        {
          ...{ id: "sample-over", state: "running" },
          overdueDataEnded: "2020-02-29",
        },
        { id: "sample-a-ready", state: "ready" },
      ],
    },
  })
})

it("leaves a judged experiment on the sealed weeks to the owner, and tells nothing of the reading", async () => {
  const answers: string[] = []
  for (const judge of [
    { passed: true, value: 9, luckShare: 0.01 },
    { passed: false, value: -9, luckShare: 0.9 },
    { passed: null, value: null, luckShare: null },
  ]) {
    await startOver(test)
    await study("sample-sealed", {
      wish: {
        data: { source: "KXBTC15M minute bars", from: "2026-12-06", to: null },
      },
      judge: { ...judge, dataFrom: null, dataTo: "2026-12-20" },
    })
    answers.push(await overview())
    const { viewer, tools } = asker
    const person = { viewer, tools, caller: "person" } as const
    const page = await overviewOf({ now: NOW, most: 5 }, person)
    expect(page.ok && page.value.open.first).toMatchObject([
      { id: "sample-sealed", state: "decide" },
    ])
  }
  expect(new Set(answers).size).toBe(1)
  expect(JSON.parse(answers[0] ?? "")).toMatchObject({
    open: { experiments: [{ id: "sample-sealed", state: "owner" }] },
  })
})

it("gives an agent the same answer whatever came out on the sealed weeks", async () => {
  const wish = {
    data: { source: "KXBTC15M minute bars", from: "2026-12-06", to: null },
    ...{ subject: "sample-open", seen: ["sample-open"] },
  }
  const outcomes = [
    {
      result: {
        verdict: "passes",
        percentADay: 7.25,
        luck: "1 in 90.",
        followed: { kind: "candidate", what: "sample-late" },
      },
      judge: { passed: true, value: 9, luckShare: 0.01 },
    },
    {
      result: { verdict: "fails", followed: { kind: "nothing" } },
      judge: { passed: false, value: -9, luckShare: 0.9 },
    },
    { result: { verdict: "unclear" }, judge: { passed: null, value: null } },
  ] as const
  const answers: string[] = []
  const pages: unknown[] = []
  for (const { result, judge } of outcomes) {
    await startOver(test)
    await study("sample-open", { result: { verdict: "passes" } })
    await study("sample-sealed", {
      ...{ wish, result },
      judge: { ...judge, dataFrom: null, dataTo: "2026-12-20" },
    })
    answers.push(await overview())
    const { viewer, tools } = asker
    const person = { viewer, tools, caller: "person" } as const
    const page = await overviewOf({ now: NOW, most: 5 }, person)
    pages.push(page.ok && page.value.counts)
  }
  expect(new Set(answers).size).toBe(1)
  expect(JSON.parse(answers[0] ?? "")).toMatchObject({
    questions: { ...{ tried: 2, heldUp: 1, withheld: 1 }, failed: 0 },
    heldUpAndUnused: { all: 1, experiments: [{ id: "sample-open" }] },
    newest: {
      experiments: [
        { id: "sample-open" },
        { id: "sample-sealed", verdict: "not shown to an agent" },
      ],
    },
  })
  // The owner sees all of it.
  expect(pages).toMatchObject([
    { heldUp: 2, withheld: 0 },
    { heldUp: 1, failed: 1 },
    { heldUp: 1, cannotTell: 1 },
  ])
})
