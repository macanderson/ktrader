/** What the forms of the Lab send, against the capabilities that take it. */
import { describe, expect, it } from "vitest"

import { experimentWith } from "@/server/capabilities/experiments-read"
import { labBench } from "@/server/testing/lab"
import { OWNER } from "@/server/testing/tools"

import {
  draftAfter,
  draftOf,
  endInput,
  idOf,
  type Made,
  readingInput,
  registerInput,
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
      inputOf(stepsInput(revised, "Load the books\n\nRun it"))
    )
    await bench.done("experiment_steps_set", { id: planned.id, done: [1] })
    await bench.done(
      "experiment_steps_set",
      inputOf(stepsInput(await read(planned.id), "Write it down"))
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
        readingInput(planned.id, {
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
    expect(problemOf(stepsInput({ id: "a" }, " \n"))).toBe("Write down a step.")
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
