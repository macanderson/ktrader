import { describe, expect, it } from "vitest"

import type { ExperimentReading } from "./experiments"
import {
  daysBetween,
  type LabExperiment,
  labOverview,
  type LabRow,
} from "./lab-overview"

/** Made up. No experiment of ktrader is in this repository. */
const DAY = 24 * 60 * 60_000
const NOW = Date.UTC(2026, 11, 28, 13, 15)

const JUDGE: ExperimentReading = {
  ...{ experimentId: "sample", n: 1, kind: "judge", ts: NOW, addedTs: NOW },
  ...{ dataFrom: "2026-11-01", dataTo: "2026-11-30", metric: "net" },
  ...{ unit: "cents", value: 1, margin: 0.5, baselineValue: 0 },
  ...{ sampleCount: 400, sampleDays: 28, versionsTried: 3, luckShare: 0.04 },
  ...{ passed: true, provenance: "lab", program: null, commit: null },
  ...{ runUrl: null, outputSha256: null, note: null, by: "a tester" },
  corrects: null,
}

const row = (
  id: string,
  experiment: Partial<LabExperiment> = {},
  judge: Partial<ExperimentReading> | null = null,
  rest: Partial<Pick<LabRow, "nextStep" | "isWithheld">> = {}
): LabRow => ({
  experiment: {
    ...{ id, title: `The sample ${id}`, subject: "sample-rule" },
    ...{ status: "planned", verdict: null, result: null, luck: null },
    percentADay: null,
    ...{ followed: null, imported: null, notBefore: null, waitsFor: null },
    data: { source: "made-up books", from: "2026-11-01", to: "2026-11-30" },
    ...{ createdTs: NOW - 10 * DAY, updatedTs: NOW - 5 * DAY },
    ...experiment,
  },
  judge: judge && { ...JUDGE, experimentId: id, ...judge },
  ...{ nextStep: null, isWithheld: false },
  ...rest,
})
const passes = { status: "done", verdict: "passes" } as const
const fails = { status: "done", verdict: "fails" } as const
const old = { file: "notes/old.md", line: 1, date: "2026-12-01" }

const overview = (rows: LabRow[], most = 10) =>
  labOverview(rows, { now: NOW, most })
const ids = ({ first }: { first: { id: string }[] }): string[] =>
  first.map(({ id }) => id)

describe("what held up and is not used yet", () => {
  it("leaves out what failed, what could not tell and what something came of", () => {
    const { unused } = overview([
      row("nothing-yet", passes),
      row("nothing-came", { ...passes, followed: { kind: "nothing" } }),
      row("a-candidate", { ...passes, followed: { kind: "candidate" } }),
      row("a-version", { ...passes, followed: { kind: "version" } }),
      row("failed", fails),
      row("unclear", { status: "done", verdict: "unclear" }),
      row("called-off", { status: "abandoned", verdict: "passes" }),
      row("goes-on", { status: "running", verdict: "passes" }),
    ])
    expect(ids(unused)).toEqual(["nothing-came", "nothing-yet"])
    expect(unused.all).toBe(2)
  })

  it("has the strongest evidence first, and never the largest growth", () => {
    const { unused } = overview([
      row("old-and-huge", { ...passes, percentADay: 900, imported: old }),
      row("no-reading", { ...passes, percentADay: 50 }),
      row("seen", { ...passes, percentADay: 90 }, { provenance: "seen" }),
      row("lucky", { ...passes, percentADay: 40 }, { luckShare: 0.2 }),
      row("solid", { ...passes, percentADay: 0.1 }, { luckShare: 0.01 }),
      row("solid-short", passes, { luckShare: 0.01, sampleDays: 3 }),
      row("luck-not-known", passes, { luckShare: null }),
    ])
    expect(ids(unused)).toEqual([
      "solid",
      "solid-short",
      "lucky",
      "luck-not-known",
      "no-reading",
      "seen",
      "old-and-huge",
    ])
  })

  it("does not compare luck that is told in words, and puts it below a share", () => {
    const { unused } = overview([
      row("words", { ...passes, luck: "1 in 1000." }, { luckShare: null }),
      row("share", passes, { luckShare: 0.9, sampleDays: 1 }),
    ])
    expect(ids(unused)).toEqual(["share", "words"])
  })

  it("says what was found in its first line, and how each one was measured", () => {
    const { unused } = overview([
      row(
        "read",
        {
          ...{ ...passes, percentADay: 0.4, luck: "1 in 25." },
          result: "\n  It earned 1 cent. \nA second line.",
        },
        {}
      ),
      row("older", {
        ...passes,
        imported: old,
        data: { source: "made-up books", from: null, to: "2026-11-30" },
      }),
    ])
    expect(unused.first).toMatchObject([
      {
        ...{ percentADay: 0.4, luckShare: 0.04, luck: "1 in 25." },
        finding: "It earned 1 cent.",
        ...{ versionsTried: 3, days: 28, evidence: "measured", ts: NOW },
      },
      {
        ...{ luckShare: null, versionsTried: null, days: null, finding: null },
        ...{ evidence: "old_record", ts: NOW - 10 * DAY },
      },
    ])
  })
})

describe("what has no answer yet", () => {
  it("stands in the order in which it wants somebody, with the day it goes on or was due", () => {
    const made = { source: "made-up books", from: "2026-12-01" }
    const step = (id: string, notBefore: string | null) => ({
      nextStep: {
        ...{ experimentId: id, n: 2, text: "Judge", notBefore },
        doneTs: null,
      },
    })
    const { open } = overview(
      [
        row("can-begin"),
        row("begins-today", { notBefore: "2026-12-28" }),
        row("begins-later", { notBefore: "2027-01-20" }),
        row("begins-sooner", { notBefore: "2026-12-29" }),
        row("waits", { waitsFor: "The sample feed.", notBefore: "2026-12-01" }),
        row("runs", { status: "running", data: { ...made, to: null } }),
        row("data-ended", { status: "running" }),
        row(
          "step-without-a-day",
          { status: "running", data: { ...made, to: "2026-12-27" } },
          null,
          step("step-without-a-day", null)
        ),
        row(
          "step-was-due",
          { status: "running", data: { ...made, to: "2027-01-05" } },
          null,
          step("step-was-due", "2026-12-20")
        ),
        row("ends-today", {
          status: "running",
          data: { ...made, to: "2026-12-28" },
        }),
        row("collects", {
          status: "running",
          data: { ...made, to: "2027-01-05" },
        }),
        row(
          "has-a-step",
          { status: "running" },
          null,
          step("has-a-step", "2027-01-03")
        ),
        row("was-read", { status: "running" }, {}),
        row("was-read-sealed", { status: "running" }, {}, { isWithheld: true }),
        row("over", fails),
        row("called-off", { status: "abandoned" }),
      ],
      20
    )
    expect(open.all).toBe(14)
    expect(
      open.first.map(({ id, state, until }) => [
        id,
        state,
        until && `${until.what} ${until.day}${until.isOver ? " over" : ""}`,
      ])
    ).toEqual([
      ["data-ended", "running", "data 2026-11-30 over"],
      ["step-was-due", "running", "step 2026-12-20 over"],
      ["step-without-a-day", "running", "data 2026-12-27 over"],
      ["was-read", "decide", null],
      ["was-read-sealed", "owner", null],
      ["ends-today", "running", "data 2026-12-28"],
      ["has-a-step", "running", "step 2027-01-03"],
      ["collects", "running", "data 2027-01-05"],
      ["runs", "running", null],
      ["begins-sooner", "waiting", "start 2026-12-29"],
      ["begins-later", "waiting", "start 2027-01-20"],
      ["waits", "waiting", null],
      ["begins-today", "ready", null],
      ["can-begin", "ready", null],
    ])
  })

  it("takes no word for a day", () => {
    const data = { source: "s", from: "2026-12-01", to: "infinity" }
    const { open } = overview([row("endless", { status: "running", data })])
    expect(open.first[0]?.until).toBeNull()
    expect(daysBetween("2026-12-01", "infinity")).toBeNull()
    expect(daysBetween("2026-12-02", "2026-12-01")).toBeNull()
    expect(daysBetween("2026-11-01", "2026-11-30")).toBe(30)
    expect(daysBetween("2026-11-30", "2026-11-30")).toBe(1)
  })
})

it("has every kind of result among the newest, and the day of the record for an old one", () => {
  const { newest } = overview([
    row("old", { ...fails, imported: old, updatedTs: NOW + DAY }),
    row("changed-last", { ...fails, updatedTs: NOW - DAY }),
    row("read-last", passes, { ts: NOW }),
    row("before", { status: "done", verdict: "unclear" }),
  ])
  expect(ids(newest)).toEqual(["read-last", "changed-last", "before", "old"])
})

it("counts the questions of each subject, and no line of an old study", () => {
  const line = (n: number) =>
    row(`line-${n}`, {
      ...passes,
      imported: { ...old, line: n, partOf: "study" },
    })
  const told = overview([
    row("study", { ...fails, imported: old }),
    line(2),
    line(3),
    row("a", passes),
    row("b", { status: "done", verdict: "unclear" }),
    row("c", { status: "running" }),
    row("d", { status: "abandoned" }),
    row("e", { ...fails, subject: "a-rule" }),
  ])
  const rule = {
    ...{ tried: 3, heldUp: 1, failed: 1, cannotTell: 1, withheld: 0 },
    ...{ open: 1, abandoned: 1 },
  }
  expect(told.subjects).toEqual({
    all: 2,
    first: [
      { subject: "sample-rule", ...rule },
      {
        ...{ subject: "a-rule", tried: 1, heldUp: 0, failed: 1 },
        ...{ cannotTell: 0, withheld: 0, open: 0, abandoned: 0 },
      },
    ],
  })
  expect(told.counts).toEqual({ ...rule, tried: 4, failed: 2 })
  expect(told.lines).toBe(2)
  expect(ids(told.unused)).toEqual(["a"])
})

it("tells as many as it is asked for, and counts all of them", () => {
  const rows = Array.from({ length: 12 }, (_, n) =>
    row(`r-${n}`, { ...passes, subject: `subject-${n}` })
  )
  const told = overview(rows, 2)
  expect(told.unused).toMatchObject({ all: 12 })
  expect(told.unused.first).toHaveLength(2)
  const whole = labOverview(rows, { now: NOW, most: 2, isUnusedWhole: true })
  expect(whole.unused.first).toHaveLength(12)
  expect(whole.newest.first).toHaveLength(2)
  expect(told.newest.first).toHaveLength(2)
  expect(told.subjects.all).toBe(12)
  expect(told.subjects.first).toHaveLength(4)
})

it("puts a withheld result into no group that would tell its verdict", () => {
  const withheld = row(
    "kept",
    { status: "done", result: "Not shown." },
    { luckShare: null },
    { isWithheld: true }
  )
  const told = overview([withheld, row("open", passes)])
  expect(ids(told.unused)).toEqual(["open"])
  expect(told.counts).toMatchObject({
    ...{ tried: 2, heldUp: 1, failed: 0, cannotTell: 0, withheld: 1 },
  })
  expect(told.newest.first).toMatchObject([
    { id: "kept", verdict: null, isWithheld: true, finding: null },
    { id: "open", isWithheld: false },
  ])
})

it("says of no research at all that there is none", () => {
  const none = { all: 0, first: [] }
  expect(overview([])).toMatchObject({
    ...{ lines: 0, unused: none, open: none, newest: none, subjects: none },
    counts: { tried: 0, open: 0 },
  })
})
