/**
 * `experiments_list`, `experiment_read`, `experiment_register` and
 * `experiment_record_result` as the agent, MCP, the command line and HTTP get them.
 * Every experiment here is made up. In this order:
 *
 * 1. an empty registry, and an experiment from its card to the list
 * 2. the three refusals of `experiment_register`, and what it takes as input
 * 3. how an experiment stands: what is kept, what is added, what "done" needs
 * 4. the list: its filters and its pages
 * 5. the sealed weeks: an agent gets no result from them
 * 6. no database, a database from before the registry, and who may use it
 */
import {
  experimentFingerprint,
  NO_EXPERIMENT_PLAN,
} from "@ktrader/core/experiments"
import { addReading, readExperiment, setSteps } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { MIGRATIONS } from "@ktrader/db/migrations"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { readingWish } from "@ktrader/db/testing/samples"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { experimentChanges } from "./experiments"
import { experimentsPage, experimentWith } from "./experiments-read"
import { type Asker, invoke } from "./invoke"
import { readApprovals } from "./store"

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  await test.postgres.exec("delete from ktrader.experiments")
  tools = testTools(OWNER, () => Promise.resolve(test.db))
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})

const SAMPLE = {
  id: "sample-exit-65",
  title: "A sample exit",
  question: "Does the sample rule earn more when it sells early?",
  hypothesis: "Selling at 65 cents earns 1 cent a contract more.",
  subject: "sample-rule",
  variation: { exit: "bid<=65", delaySeconds: 1 },
  data: { source: "made-up books", from: "2026-11-01", to: "2026-11-30" },
}
/** Another experiment on the same subject. */
const variant = (n: number, seen: string[] = []) => ({
  ...SAMPLE,
  id: `exit-${n.toString()}`,
  title: `Exit ${n.toString()}`,
  variation: { exit: n },
  seen,
})

/** What a capability answered. A refusal fails the test, with its words. */
const done = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
const read = async <T>(name: string, input: object): Promise<T> =>
  (await done(name, input)).value as T
/** The words of a refusal. An answer fails the test. */
const refused = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (answer.ok) throw new Error(`${name} was not refused`)
  return { status: answer.status, ...answer.refusal }
}

interface Listed {
  older: string | null
  experiments: { id: string; result: string | null }[]
}
const listedIds = async (input: object): Promise<string[]> =>
  (await read<Listed>("experiments_list", input)).experiments.map(
    ({ id }) => id
  )
const rows = async (): Promise<unknown[]> =>
  (await test.postgres.query("select * from ktrader.experiments order by id"))
    .rows

describe("an experiment", () => {
  it("is on no list before it is registered", async () => {
    expect(await read("experiments_list", {})).toEqual({
      older: null,
      subjects: [],
      experiments: [],
    })
    expect(await refused("experiment_read", { id: SAMPLE.id })).toEqual({
      status: 404,
      reason: "no_experiment",
      error:
        'There is no experiment called "sample-exit-65". experiments_list has every one.',
    })
  })

  it("is registered at once as planned, with a card that says what it tests", async () => {
    const outcome = await done("experiment_register", {
      ...SAMPLE,
      links: { issue: "issue-1" },
    })
    expect(outcome.value).toMatchObject({
      done: 'Registered the experiment "sample-exit-65" as planned.',
    })
    expect(outcome.approval).toMatchObject({
      state: "done",
      details: [
        { label: "Experiment", value: "sample-exit-65: A sample exit" },
        { label: "Question", value: SAMPLE.question },
        { label: "Hypothesis", value: SAMPLE.hypothesis },
        { label: "Subject", value: "sample-rule" },
        { label: "Variation", value: "exit: bid<=65, delaySeconds: 1" },
        {
          label: "Data",
          value: "made-up books, from 2026-11-01 to 2026-11-30",
        },
        { label: "Fingerprint", value: experimentFingerprint(SAMPLE) },
        { label: "Links", value: "issue-1" },
      ],
    })

    expect(await read("experiments_list", {})).toEqual({
      older: null,
      subjects: [{ subject: SAMPLE.subject, experiments: 1 }],
      experiments: [
        {
          id: SAMPLE.id,
          title: SAMPLE.title,
          subject: SAMPLE.subject,
          hypothesis: SAMPLE.hypothesis,
          variation: SAMPLE.variation,
          data: SAMPLE.data,
          status: "planned",
          verdict: null,
          result: null,
          luck: null,
          percentADay: null,
          followed: null,
          registered: new Date(NOW).toISOString(),
          by: "another agent, over MCP",
          imported: null,
          repeats: 0,
        },
      ],
    })
    expect(await read("experiment_read", { id: SAMPLE.id })).toEqual({
      ...SAMPLE,
      ...NO_EXPERIMENT_PLAN,
      fingerprint: experimentFingerprint(SAMPLE),
      status: "planned",
      verdict: null,
      result: null,
      luck: null,
      percentADay: null,
      followed: null,
      links: { issue: "issue-1" },
      by: "another agent, over MCP",
      imported: null,
      repeats: [],
      lines: 0,
      registered: new Date(NOW).toISOString(),
      changed: new Date(NOW).toISOString(),
    })
  })

  it("reads no end of its data as an open one", async () => {
    const outcome = await done("experiment_register", {
      ...SAMPLE,
      variation: {},
      data: { source: "made-up books" },
    })
    expect(outcome.approval?.details).toEqual(
      expect.arrayContaining([
        { label: "Variation", value: "nothing" },
        {
          label: "Data",
          value: "made-up books, from its first day to its last day",
        },
        { label: "Links", value: "None" },
      ])
    )
    expect(await read("experiment_read", { id: SAMPLE.id })).toMatchObject({
      data: { source: "made-up books", from: null, to: null },
    })
  })
})

describe("experiment_register refuses, and changes nothing,", () => {
  beforeEach(async () => {
    await done("experiment_register", SAMPLE)
  })
  /** The refusal, and that neither the registry nor the log of changes has anything new but `repeats`, who asked again. */
  const refusedWhole = async (
    input: object,
    repeats: object[] | null = null
  ) => {
    const [before, log] = [
      (await rows()).map((row) => ({ ...(row as object), repeats })),
      await readApprovals(tools.store, OWNER),
    ]
    const refusal = await refused("experiment_register", input)
    expect(await rows()).toEqual(before)
    expect(await readApprovals(tools.store, OWNER)).toEqual(log)
    return refusal
  }

  it("what was tested already, and names that experiment", async () => {
    await done("experiment_record_result", {
      id: SAMPLE.id,
      status: "done",
      verdict: "fails",
      result: "It lost 2 cents a contract.",
    })
    expect(
      await refusedWhole(
        {
          ...SAMPLE,
          id: "the-same-again",
          title: "Under another name",
          // Another order of the keys and other capitals are no other experiment.
          variation: { DelaySeconds: 1, exit: "BID<=65" },
          seen: [SAMPLE.id],
        },
        [
          {
            ts: NOW,
            by: "mcp",
            id: "the-same-again",
            title: "Under another name",
          },
        ]
      )
    ).toEqual({
      status: 409,
      reason: "tested_already",
      error:
        'This was tested already: the experiment "sample-exit-65" (A sample exit) has the same subject, variation and data. It is done, with the verdict "fails". Read it with experiment_read instead of testing it again.',
    })
  })

  it("an id that is taken", async () => {
    expect(
      await refusedWhole({ ...SAMPLE, subject: "other-rule", title: "Other" })
    ).toEqual({
      status: 409,
      reason: "id_taken",
      error:
        'There is an experiment called "sample-exit-65" already: A sample exit. Choose another id.',
    })
  })

  it("one on a subject whose experiments were not all seen, and names each of those", async () => {
    // The oldest is named first.
    tools.clock.now = NOW + 1
    await done("experiment_register", variant(2, [SAMPLE.id]))
    await done("experiment_record_result", {
      id: "exit-2",
      status: "abandoned",
      verdict: "unclear",
    })
    expect(await refusedWhole(variant(3))).toEqual({
      status: 409,
      reason: "unseen_experiments",
      error:
        'Other experiments have tested "sample-rule", and seen does not name all of them. Missing: "sample-exit-65" (A sample exit; exit: bid<=65, delaySeconds: 1; no verdict yet), "exit-2" (Exit 2; exit: 2; unclear). Read each with experiment_read. If this one differs from them, send their ids in seen.',
    })
    // One that is seen is not named again, and an id that does not exist counts for nothing.
    const { error } = await refusedWhole(variant(3, ["exit-2", "exit-9"]))
    expect(error).toContain('Missing: "sample-exit-65" (')
    expect(error).not.toContain('"exit-2"')

    await done("experiment_register", variant(3, ["exit-2", SAMPLE.id]))
    expect(await listedIds({})).toEqual(["exit-3", "exit-2", SAMPLE.id])
    // Another subject has nothing to see.
    await done("experiment_register", {
      ...variant(4),
      subject: "other-rule",
    })
  })

  it("with a refusal that the log of changes can hold, however many were not seen", async () => {
    const seen = [SAMPLE.id]
    for (let n = 2; n <= 40; n++) {
      tools.clock.now = NOW + n
      await done("experiment_register", {
        ...variant(n, seen),
        title: "A long title ".repeat(15).trim(),
        variation: { exit: n, note: "x".repeat(400) },
      })
      seen.push(`exit-${n.toString()}`)
    }
    const { error } = await refusedWhole(variant(41))
    expect(error.length).toBeLessThan(4_000)
    expect(error).toContain('"sample-exit-65"')
    expect(error).toMatch(
      /, and \d+ more that experiments_list shows for this subject\. Read each/
    )
  })

  it.each<[string, object]>([
    ["an id with capitals", { id: "Sample Exit" }],
    ["a subject with a space", { subject: "sample rule" }],
    ["a day that is none", { data: { source: "books", from: "November" } }],
    ["a variation that is not flat", { variation: { exit: { bid: 65 } } }],
    [
      "two keys that differ only in capitals",
      { variation: { exit: 65, Exit: 66 } },
    ],
    [
      "more than 40 keys",
      {
        variation: Object.fromEntries(
          Array.from({ length: 41 }, (_, n) => [`key${n.toString()}`, n])
        ),
      },
    ],
    ["no hypothesis", { hypothesis: " " }],
  ])("%s, as bad input", async (_, changes) => {
    expect(
      await refusedWhole({ ...variant(5, [SAMPLE.id]), ...changes })
    ).toMatchObject({ status: 400, reason: "bad_input" })
  })
})

describe("experiment_record_result", () => {
  beforeEach(async () => {
    await done("experiment_register", {
      ...SAMPLE,
      links: { issue: "issue-1", pullRequests: ["pr-1"] },
    })
    tools.clock.now = NOW + 60_000
  })

  it("changes what is sent, keeps the rest, and adds the links to those that are there", async () => {
    const running = await done("experiment_record_result", {
      id: SAMPLE.id,
      status: "running",
    })
    expect(running.value).toMatchObject({
      done: 'Wrote down that the experiment "sample-exit-65" is running.',
    })
    expect(running.approval?.details).toEqual([
      { label: "Experiment", value: "sample-exit-65: A sample exit" },
      { label: "Status", value: "From planned to running" },
      { label: "Verdict", value: "None yet" },
      { label: "Result", value: "None yet" },
      { label: "Luck", value: "Not said yet" },
      { label: "Growth", value: "Not said" },
      { label: "What followed", value: "Not said yet" },
      { label: "Links", value: "issue-1, pr-1" },
    ])

    const result = "It lost 2 cents a contract.\nOn 40 made-up markets."
    const finished = await done("experiment_record_result", {
      id: SAMPLE.id,
      status: "done",
      verdict: "fails",
      result,
      luck: "One in three.",
      links: { pullRequests: ["pr-1", "pr-2"], runs: ["run-1"] },
    })
    expect(finished.value).toMatchObject({
      done: 'Wrote down that the experiment "sample-exit-65" is done, with the verdict "fails".',
    })
    expect(finished.approval?.details).toEqual([
      { label: "Experiment", value: "sample-exit-65: A sample exit" },
      { label: "Status", value: "From running to done" },
      { label: "Verdict", value: "fails" },
      { label: "Result", value: "It lost 2 cents a contract." },
      { label: "Luck", value: "One in three." },
      { label: "Growth", value: "Not said" },
      { label: "What followed", value: "Not said yet" },
      { label: "Links", value: "issue-1, pr-1, pr-2, run-1" },
    ])
    expect(await read("experiment_read", { id: SAMPLE.id })).toMatchObject({
      title: SAMPLE.title,
      status: "done",
      verdict: "fails",
      result,
      luck: "One in three.",
      links: {
        issue: "issue-1",
        pullRequests: ["pr-1", "pr-2"],
        runs: ["run-1"],
      },
      registered: new Date(NOW).toISOString(),
      changed: new Date(NOW + 60_000).toISOString(),
    })
    // The list has the first line of the result.
    expect(
      (await read<Listed>("experiments_list", {})).experiments[0]
    ).toMatchObject({
      status: "done",
      verdict: "fails",
      result: "It lost 2 cents a contract.",
    })

    // A later change that names only the status keeps the verdict and the result.
    const again = await done("experiment_record_result", {
      id: SAMPLE.id,
      status: "done",
    })
    expect(again.approval?.details).toContainEqual({
      label: "Status",
      value: "Still done",
    })
  })

  it("refuses to call an experiment done without a verdict and a result, and says what is missing", async () => {
    const before = await rows()
    expect(
      await refused("experiment_record_result", {
        id: SAMPLE.id,
        status: "done",
      })
    ).toEqual({
      status: 400,
      reason: "not_whole",
      error:
        "An experiment that is done needs a verdict and a result. Send a verdict (passes, fails or unclear) and a result, with its numbers too.",
    })
    expect(
      (
        await refused("experiment_record_result", {
          id: SAMPLE.id,
          status: "done",
          verdict: "passes",
        })
      ).error
    ).toBe(
      "An experiment that is done needs a verdict and a result. Send a result, with its numbers too."
    )
    expect(
      (
        await refused("experiment_record_result", {
          id: SAMPLE.id,
          status: "done",
          result: "It earned 1 cent.",
        })
      ).error
    ).toContain("Send a verdict (passes, fails or unclear) too.")
    expect(await rows()).toEqual(before)
  })

  it("says so when there is no such experiment", async () => {
    expect(
      await refused("experiment_record_result", {
        id: "none",
        status: "running",
      })
    ).toMatchObject({ status: 404, reason: "no_experiment" })
  })
})

describe("experiments_list", () => {
  beforeEach(async () => {
    const seen: string[] = []
    for (const n of [1, 2, 3]) {
      tools.clock.now = NOW + n
      await done("experiment_register", variant(n, seen))
      seen.push(`exit-${n.toString()}`)
    }
    await done("experiment_register", {
      ...variant(4),
      subject: "other-rule",
      title: "Another rule",
    })
    await done("experiment_record_result", {
      id: "exit-2",
      status: "done",
      verdict: "passes",
      result: "It EARNED 3 cents.",
    })
  })

  it("has the one registered last first, and filters by text, subject, status and verdict", async () => {
    expect(await listedIds({})).toEqual([
      "exit-4",
      "exit-3",
      "exit-2",
      "exit-1",
    ])
    expect(await listedIds({ text: "earned" })).toEqual(["exit-2"])
    expect(await listedIds({ text: "ANOTHER" })).toEqual(["exit-4"])
    expect(await listedIds({ subject: "other-rule" })).toEqual(["exit-4"])
    expect(await listedIds({ status: "planned" })).toEqual([
      "exit-4",
      "exit-3",
      "exit-1",
    ])
    expect(await listedIds({ verdict: "passes" })).toEqual(["exit-2"])
    expect(
      await listedIds({ subject: "sample-rule", status: "planned" })
    ).toEqual(["exit-3", "exit-1"])
    expect(await listedIds({ subject: "nothing-yet" })).toEqual([])
  })

  it("counts the experiments of each subject, whatever the filter", async () => {
    expect(
      await read("experiments_list", { subject: "other-rule" })
    ).toMatchObject({
      subjects: [
        { subject: "sample-rule", experiments: 3 },
        { subject: "other-rule", experiments: 1 },
      ],
      experiments: [{ id: "exit-4" }],
    })
  })

  it("goes on page by page with what the answer before names", async () => {
    const first = await read<Listed>("experiments_list", { most: 3 })
    expect(first.experiments.map(({ id }) => id)).toEqual([
      "exit-4",
      "exit-3",
      "exit-2",
    ])
    expect(first.older).toEqual(expect.any(String))
    expect(
      await read("experiments_list", { most: 3, before: first.older })
    ).toMatchObject({ older: null, experiments: [{ id: "exit-1" }] })
  })
})

describe("what an agent gets of the sealed weeks", () => {
  const person = () => ({
    viewer: OWNER,
    tools,
    caller: "person" as const,
  })
  beforeEach(async () => {
    await done("experiment_register", {
      ...SAMPLE,
      data: { source: "KXBTC15M minute bars", from: "2026-12-06" },
    })
    await done("experiment_record_result", {
      id: SAMPLE.id,
      status: "done",
      verdict: "passes",
      result: "It earned 7 cents.",
      luck: "1 in 90.",
    })
  })

  it("is that there is a result, and never the result", async () => {
    const told = {
      status: "done",
      verdict: null,
      luck: null,
      result: expect.stringContaining("kept unseen for agents") as unknown,
    }
    expect(await read("experiment_read", { id: SAMPLE.id })).toMatchObject(told)
    expect(await read("experiments_list", {})).toMatchObject({
      experiments: [told],
    })
  })

  it("is all there for the owner on the page", async () => {
    const shown = { verdict: "passes", luck: "1 in 90." }
    const one = await experimentWith(SAMPLE.id, person())
    expect(one).toMatchObject({
      value: { ...shown, result: "It earned 7 cents." },
    })
    const list = await experimentsPage({}, person())
    expect(list).toMatchObject({ value: { experiments: [shown] } })
  })
})

describe("an agent that asks about the sealed weeks in another way", () => {
  const sealed = {
    ...SAMPLE,
    data: { source: "KXBTC15M minute bars", from: "2026-12-06" },
  }
  const record = (input: object) => ({ id: SAMPLE.id, ...input })
  const result = "It earned 7 cents."
  beforeEach(async () => {
    await startOver(test)
    await done("experiment_register", sealed)
  })
  afterEach(() => startOver(test))
  const judge = async (passed: boolean | null) => {
    const wish = readingWish({ passed })
    expect(await addReading(test.db, OWNER, wish, NOW)).toMatchObject({
      added: true,
    })
  }

  it.each([true, false, null])(
    "gets one answer to every verdict when the judge said %s, and changes nothing",
    async (passed) => {
      await judge(passed)
      const before = await rows()
      const answers = []
      for (const verdict of ["passes", "fails", "unclear"])
        answers.push(
          await refused(
            "experiment_record_result",
            record({ status: "done", verdict, result })
          )
        )
      answers.push(
        await refused("experiment_record_result", record({ status: "done" }))
      )
      // Nor can it be opened again, called off, or given another result.
      for (const input of [
        { status: "running", verdict: "fails" },
        { status: "running" },
        { status: "abandoned" },
        { status: "planned", result: "x" },
        { status: "planned", luck: "x" },
        { status: "planned", percentADay: 1 },
      ])
        answers.push(await refused("experiment_record_result", record(input)))
      expect(new Set(answers.map((one) => JSON.stringify(one))).size).toBe(1)
      expect(answers[0]).toMatchObject({ reason: "judged_on_sealed_weeks" })
      expect(JSON.stringify(answers[0])).not.toMatch(
        /opposite|passes|fails|unclear/
      )
      expect(await rows()).toEqual(before)
    }
  )

  it.each([true, false, null])(
    "gets the same answer from the change itself when the judge came in after the plan and said %s",
    async (passed) => {
      await judge(passed)
      const before = await rows()
      const { run } = experimentChanges.experiment_record_result
      const answers = []
      for (const sent of [
        { status: "done", verdict: "passes", result },
        { status: "done", verdict: "fails", result },
        { status: "done", verdict: "unclear", result },
        { status: "running", verdict: "fails" },
      ] as const)
        answers.push(await run({ id: SAMPLE.id, ...sent }, asker))
      // The database would take "unclear" and the verdict that fits, so this is the check in `run`.
      for (const answer of answers) {
        expect(answer).toMatchObject({
          ok: false,
          refusal: { reason: "judged_on_sealed_weeks" },
        })
        expect(answer).toEqual(answers[0])
      }
      expect(await rows()).toEqual(before)
    }
  )

  it("can add links and what followed after the judge, and is not told how it stands", async () => {
    await done(
      "experiment_record_result",
      record({ status: "done", verdict: "passes", result })
    )
    await judge(true)
    for (const sent of [
      { links: { runs: ["run-9"] } },
      { followed: { kind: "nothing" } },
    ]) {
      const { value, approval } = await done(
        "experiment_record_result",
        record({ status: "done", ...sent })
      )
      expect(value).toMatchObject({
        done: 'Added what was sent to the experiment "sample-exit-65". How it stands was not touched.',
      })
      expect(JSON.stringify(approval)).not.toMatch(/passes|7 cents/)
    }
    expect(await readExperiment(test.db, OWNER, SAMPLE.id)).toMatchObject({
      ...{ status: "done", verdict: "passes", result },
      links: { runs: ["run-9"] },
      followed: { kind: "nothing" },
    })
  })

  it("learns no verdict from what it wrote down, from a refusal or from a search", async () => {
    await done(
      "experiment_record_result",
      record({ status: "done", verdict: "passes", result })
    )
    const again = await done(
      "experiment_record_result",
      record({ status: "done" })
    )
    expect(again.value).toMatchObject({
      done: 'Added what was sent to the experiment "sample-exit-65". How it stands was not touched.',
    })
    expect(again.approval?.details).toEqual(
      expect.arrayContaining(
        ["Verdict", "Result", "Luck", "Growth", "What followed"].map(
          (label) => ({ label, value: "Not shown to an agent" })
        )
      )
    )
    const same = await refused("experiment_register", {
      ...sealed,
      id: "again",
    })
    expect(same).toMatchObject({ reason: "tested_already" })
    const unseen = await refused("experiment_register", variant(2))
    expect(unseen).toMatchObject({ reason: "unseen_experiments" })
    for (const { error } of [same, unseen]) expect(error).not.toMatch(/passes/)

    for (const input of [{ verdict: "passes" }, { text: "7 cents" }])
      expect(await read("experiments_list", input)).toMatchObject({
        older: null,
        experiments: [],
      })
    expect(await listedIds({ text: "sells early" })).toEqual([SAMPLE.id])
    // The owner finds it by both, and it is all there.
    const person = { viewer: OWNER, tools, caller: "person" } as const
    for (const query of [{ verdict: "passes" as const }, { text: "7 cents" }])
      expect(await experimentsPage(query, person)).toMatchObject({
        value: { experiments: [{ id: SAMPLE.id, verdict: "passes" }] },
      })
  })

  it("is told which fields of it are kept back", async () => {
    expect(await read("experiment_read", { id: SAMPLE.id })).toMatchObject({
      withheld: expect.arrayContaining([
        "decides.bar",
        "seenBefore",
      ]) as unknown,
    })
    const stored = await readExperiment(test.db, OWNER, SAMPLE.id)
    expect(stored).toMatchObject({ status: "planned" })
  })

  it("is told that there is a reading and a step, and not what they say", async () => {
    await setSteps(test.db, OWNER, SAMPLE.id, [{ text: "Judge at 7 cents" }])
    await judge(true)
    const one = await read("experiment_read", { id: SAMPLE.id })
    expect(one).toMatchObject({
      readings: [
        { n: 1, kind: "judge", value: null, luckShare: null, passed: null },
      ],
      ...{ judgedBy: 1, withheldReadings: [1] },
      steps: [{ n: 1, done: null }],
    })
    expect(JSON.stringify(one)).not.toContain("7 cents")
  })

  it("is told of the judge when the data is not sealed", async () => {
    await startOver(test)
    await done("experiment_register", SAMPLE)
    await judge(false)
    expect(
      await refused(
        "experiment_record_result",
        record({ status: "done", verdict: "passes", result })
      )
    ).toMatchObject({
      ...{ status: 409, reason: "contradicts_judge" },
      error: expect.stringContaining("says the opposite") as unknown,
    })
    // And nothing was written down that did not happen.
    expect(await readApprovals(tools.store, OWNER)).toHaveLength(2)
  })
})

describe("the experiment that a change follows from", () => {
  const stop = (experiment: string) =>
    invoke(
      "strategy_restore",
      {
        strategies: ["version:above-98@1"],
        ...{ reason: "A test.", expected: "Nothing.", experiment },
      },
      asker
    )

  it("has to be in the registry", async () => {
    expect(await stop("nobody-knows")).toMatchObject({
      status: 404,
      refusal: { reason: "no_experiment" },
    })
    expect(await readApprovals(tools.store, OWNER)).toEqual([])
    await done("experiment_register", SAMPLE)
    const answer = await stop(SAMPLE.id)
    expect(answer.ok || answer.refusal.reason).not.toBe("no_experiment")
  })

  it("holds up no change when the registry does not answer", async () => {
    tools.openDb = () => Promise.reject(new Error("down"))
    const answer = await stop("nobody-knows")
    expect(answer.ok || answer.refusal.reason).not.toBe("no_experiment")
  })
})

const EVERY: [string, object][] = [
  ["lab_overview", {}],
  ["experiments_list", {}],
  ["experiment_read", { id: SAMPLE.id }],
  ["experiment_register", SAMPLE],
  ["experiment_record_result", { id: SAMPLE.id, status: "running" }],
  ["experiment_plan_revise", { id: SAMPLE.id, killIf: "It earns less." }],
  [
    "experiment_reading_add",
    {
      ...{ id: SAMPLE.id, kind: "learn", metric: "net", unit: "cents" },
      ...{ value: 1, runUrl: "run-1" },
    },
  ],
  ["experiment_steps_set", { id: SAMPLE.id, done: [1] }],
  ["experiment_run_start", { id: SAMPLE.id, program: "notes/sample/run.py" }],
]

describe("without the registry", () => {
  it.each(EVERY)(
    "%s says that no database is connected",
    async (name, input) => {
      asker.tools = testTools()
      expect(await refused(name, input)).toEqual({
        status: 503,
        reason: "no_database",
        error: "No database is connected, so there is no experiment registry.",
      })
    }
  )

  describe("in a database from before migration 0015", () => {
    let old: TestDatabase
    beforeAll(async () => {
      old = await openTestDatabase()
      const at = MIGRATIONS.findIndex(({ tag }) => tag === "0015_experiments")
      await ensureSchema(old.db, MIGRATIONS.slice(0, at))
    })
    afterAll(() => old.close())

    it.each(EVERY)(
      "%s says that the registry is not there yet, and changes nothing",
      async (name, input) => {
        asker.tools = testTools(OWNER, () => Promise.resolve(old.db))
        expect(await refused(name, input)).toEqual({
          status: 503,
          reason: "no_experiment_registry",
          error:
            "The experiment registry is not in the database yet. It arrives with the next update of the backend.",
        })
        expect(await readApprovals(asker.tools.store, OWNER)).toEqual([])
      }
    )
  })
})

it.each(EVERY)(
  "%s is for an account that may test rules",
  async (name, input) => {
    const member = {
      userId: "somebody",
      role: "member",
      accountId: "someones",
    } as const
    expect(
      await invoke(name, input, { ...asker, viewer: member })
    ).toMatchObject({
      ok: false,
      status: 403,
      refusal: { reason: "not_allowed" },
    })
  }
)
