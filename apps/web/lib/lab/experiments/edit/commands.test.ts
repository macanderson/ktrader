/** What the forms of the Lab send, against the capabilities that take it. */
import { describe, expect, it } from "vitest"

import { experimentWith } from "@/server/capabilities/experiments-read"
import { labBench, UNSEEN } from "@/server/testing/lab"
import { OWNER } from "@/server/testing/tools"

import {
  draftAfter,
  draftOf,
  endInput,
  idOf,
  type Made,
  readingInput,
  registeredId,
  registerInput,
  replaceable,
  reviseInput,
  stepsInput,
  studyInput,
  variationOf,
} from "./commands"
import { controlsOf } from "./controls-of"
import type { Draft } from "./fields"

const bench = labBench()

const DRAFT: Draft = {
  ...{ title: "Sell at 65¢, late", subject: "Sample rule" },
  ...{ question: "Does it earn more?", hypothesis: "It earns 1 cent more." },
  ...{ variation: "exit: 65 cents\n\ndelay: 2\nfast: yes", source: "Books" },
  ...{ from: "2026-11-01", to: "", mechanism: "Others sell too late." },
  ...{ metric: "net per contract", unit: "cents", bar: "1" },
}
const inputOf = (made: Made): Record<string, unknown> => {
  if (!made.ok) throw new Error(made.problem)
  return made.input
}
const problemOf = (made: Made): string => {
  if (made.ok) throw new Error("Nothing was wrong with it.")
  return made.problem
}
const read = async (id: string) => {
  const answer = await experimentWith(id, {
    ...{ viewer: OWNER, tools: bench.tools, caller: "person" },
  })
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
const register = async (draft: Draft = DRAFT, seen: string[] = []) => {
  const input = inputOf(registerInput(draft, seen))
  await bench.done("experiment_register", input)
  return read(String(input.id))
}

describe("the forms", () => {
  it("take an experiment from its plan to its end, and go on from it on new days", async () => {
    const planned = await register()
    expect(planned).toMatchObject({
      ...{ id: "sell-at-65-late", subject: "sample-rule" },
      variation: { exit: "65 cents", delay: 2, fast: true },
      data: { source: "Books", from: "2026-11-01", to: null },
      decides: { bar: 1, direction: "at_least", baseline: null },
      ...{ mechanism: "Others sell too late.", killIf: null },
    })
    expect(controlsOf(planned)).toMatchObject({ plan: true, work: true })

    await bench.done(
      "experiment_plan_revise",
      inputOf(
        reviseInput(planned, {
          ...draftOf(planned),
          ...{ killIf: "Less than 0.5 cents.", mechanism: "" },
        })
      )
    )
    const revised = await read(planned.id)
    expect(revised).toMatchObject({
      killIf: "Less than 0.5 cents.",
      mechanism: null,
      decides: planned.decides,
    })

    await bench.done(
      "experiment_steps_set",
      inputOf(stepsInput(planned.id, "Load the books\n\nRun it"))
    )
    await bench.done("experiment_steps_set", { id: planned.id, done: [1] })
    await bench.done(
      "experiment_steps_set",
      inputOf(stepsInput(planned.id, "Write it down"))
    )
    expect((await read(planned.id)).steps).toMatchObject([
      { text: "Load the books", done: expect.any(String) as unknown },
      { text: "Run it", done: null },
      { text: "Write it down", done: null },
    ])

    const reading = { metric: "net per contract", unit: "cents" }
    await bench.done(
      "experiment_reading_add",
      inputOf(
        readingInput(planned, {
          ...reading,
          ...{ kind: "judge", value: "1.5", sampleDays: "30" },
          runUrl: "https://example.com/run/1",
        })
      )
    )
    const judged = await read(planned.id)
    expect(judged).toMatchObject({
      judgedBy: 1,
      readings: [{ value: 1.5, passed: true, sampleDays: 30, margin: null }],
    })
    expect(controlsOf(judged).plan).toBe(false)
    const ending = { verdict: null, result: "", luck: "" }
    await bench.done(
      "experiment_record_result",
      inputOf(endInput(planned.id, { ...ending, status: "done" }, true))
    )
    const ended = await read(planned.id)
    expect(ended).toMatchObject({ status: "done", verdict: "passes" })
    expect(controlsOf(ended)).toMatchObject({ work: false, reading: true })

    const next = await register(
      {
        ...draftAfter(ended),
        ...{ title: "The same in December", from: "2026-12-01" },
      },
      [ended.id]
    )
    expect(next).toMatchObject({
      followsId: ended.id,
      variation: ended.variation,
      decides: ended.decides,
      killIf: ended.killIf,
    })
  })

  it("can give an experiment up and take it up again", async () => {
    const { id } = await register()
    const ending = { verdict: null, luck: "" }
    const abandoned = { ...ending, status: "abandoned" } as const
    expect(problemOf(endInput(id, { ...abandoned, result: " " }, false))).toBe(
      "Say why nobody will finish it."
    )
    const record = async (made: Made) =>
      bench.done("experiment_record_result", inputOf(made))
    await record(endInput(id, { ...abandoned, result: "No books." }, false))
    expect(controlsOf(await read(id))).toEqual({
      ...{ work: false, plan: false, steps: false, reading: false, end: true },
    })
    await record(
      endInput(id, { ...ending, status: "running", result: "" }, false)
    )
    expect(await read(id)).toMatchObject({ status: "running" })
  })

  it("say what is missing in words of the form", () => {
    const registered = (more: Draft) =>
      problemOf(registerInput({ ...DRAFT, ...more }, []))
    expect(registered({ title: " " })).toBe('Fill in "Title".')
    expect(registered({ subject: "¢" })).toBe('Fill in "Subject".')
    expect(registered({ hypothesis: "" })).toBe('Fill in "Hypothesis".')
    expect(registered({ bar: "NaN" })).toBe('"The bar" has to be a number.')
    expect(registered({ bar: "" })).toMatch(/needs its unit and its bar/)
    expect(registered({ variation: "late" })).toMatch(/on each line/)
    expect(problemOf(studyInput("a", {}))).toBe('Fill in "Program".')
    expect(problemOf(stepsInput("a", " \n"))).toBe("Write down a step.")
    expect(
      problemOf(
        endInput(
          "a",
          { status: "done", verdict: "passes", result: "", luck: "" },
          false
        )
      )
    ).toMatch(/verdict and a result/)
  })

  it("add steps behind those that came since the page was read, and on sealed weeks too", async () => {
    await bench.done("experiment_register", UNSEEN)
    for (const { id } of [await register({ ...DRAFT, subject: "b" }), UNSEEN]) {
      const fromThePage = inputOf(stepsInput(id, "Mine"))
      await bench.done("experiment_steps_set", {
        ...{ id, done: [1] },
        steps: [{ text: "Agent one" }, { text: "Agent two" }],
      })
      await bench.done("experiment_steps_set", fromThePage)
      expect((await read(id)).steps).toMatchObject([
        { text: "Agent one", done: expect.any(String) as unknown },
        { text: "Agent two", done: null },
        { text: "Mine", done: null },
      ])
    }
  })

  it("can mend a wrong reading that decides, before and after the verdict", async () => {
    const planned = await register()
    const draft = {
      ...{ metric: "net per contract", unit: "cents", kind: "judge" },
      runUrl: "https://example.com/run/1",
    }
    const add = (more: Draft) => async () =>
      readingInput(await read(planned.id), { ...draft, ...more })
    const send = async (made: () => Promise<Made>) =>
      bench.done("experiment_reading_add", inputOf(await made()))
    const refusal = async (made: () => Promise<Made>) =>
      bench.refused("experiment_reading_add", inputOf(await made()))
    const end = (status: "done" | "running", verdict: "fails" | null) =>
      endInput(planned.id, { status, verdict, result: "Less.", luck: "" }, true)

    await send(add({ value: "2" }))
    expect(
      await bench.refused(
        "experiment_record_result",
        inputOf(end("done", "fails"))
      )
    ).toMatchObject({ reason: "contradicts_judge" })
    expect(await refusal(add({ value: "0.5" }))).toMatchObject({
      reason: "differs",
    })
    const other = { runUrl: "https://example.com/run/2" }
    expect(await refusal(add({ ...other, value: "0.5" }))).toMatchObject({
      reason: "judged_already",
    })
    await send(add({ value: "0.5", corrects: "1" }))
    await bench.done("experiment_record_result", inputOf(end("done", "fails")))
    expect(await read(planned.id)).toMatchObject({
      ...{ judgedBy: 2, verdict: "fails" },
    })

    const again = add({ value: "3", corrects: "2" })
    expect(await refusal(again)).toMatchObject({
      reason: "contradicts_verdict",
    })
    await bench.done("experiment_record_result", inputOf(end("running", null)))
    await send(again)
    expect(await read(planned.id)).toMatchObject({ judgedBy: 3 })
  })

  it("replace only a reading of the same kind that nothing replaced yet", async () => {
    const one = {
      id: "a",
      readings: [
        { n: 1, kind: "judge", corrects: null },
        { n: 2, kind: "judge", corrects: 1 },
        { n: 3, kind: "learn", corrects: null },
      ],
    } as unknown as Parameters<typeof readingInput>[0]
    const numbers = (draft: Draft) => replaceable(one, draft).map(({ n }) => n)
    expect(numbers({ kind: "judge" })).toEqual([2])
    expect(numbers({})).toEqual([3])
    expect(replaceable({}, {})).toEqual([])
    // Picked for the judge, and then the kind was changed.
    const draft = {
      ...{ metric: "net", unit: "cents", value: "1", runUrl: "notes/a.md" },
      ...{ kind: "learn", corrects: "2" },
    }
    expect(inputOf(readingInput(one, draft))).not.toHaveProperty("corrects")
  })

  it("send only what changed in a plan, and nothing when nothing did", async () => {
    const one = await register()
    expect(problemOf(reviseInput(one, draftOf(one)))).toBe(
      "Nothing is another than before."
    )
    expect(
      inputOf(reviseInput(one, { ...draftOf(one), bar: "2", worth: "Much." }))
    ).toEqual({
      id: one.id,
      decides: { ...one.decides, bar: 2 },
      worth: "Much.",
    })
  })
})

it("registers under the name whose address is opened, also with a space that a phone adds", () => {
  for (const [id, name] of [
    ["late-exit ", "late-exit"],
    ["Late exit", "late-exit"],
    [" ", "sell-at-65-late"],
  ] as const) {
    const draft = { ...DRAFT, id }
    expect(registeredId(draft)).toBe(name)
    expect(inputOf(registerInput(draft, [])).id).toBe(name)
  }
  expect(problemOf(registerInput({ ...DRAFT, title: "¢" }, []))).toBe(
    'Fill in "Short name".'
  )
})

it("makes a name for an address out of a title", () => {
  expect(idOf("  Sell at 65¢, late! ")).toBe("sell-at-65-late")
  expect(idOf(`${"a".repeat(79)} b`)).toBe("a".repeat(79))
})

it("reads what sets a test apart, with the colons of a value", () => {
  expect(variationOf("at: 12:30\nzero: 0")).toEqual({ at: "12:30", zero: 0 })
  expect(variationOf("")).toEqual({})
  expect(variationOf(": 3")).toBeNull()
})

it("leaves the old record as it is", () => {
  const imported = { file: "notes/a.md", line: 1, date: "2026-12-30" }
  expect(controlsOf({ status: "done", imported })).toEqual({
    ...{ work: false, plan: false, steps: false, reading: false, end: false },
  })
})
