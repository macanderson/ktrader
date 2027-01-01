import { describe, expect, it } from "vitest"

import {
  contradictsReading,
  type Experiment,
  experimentAfter,
  experimentFingerprint,
  type ExperimentIdentity,
  type ExperimentPlan,
  type ExperimentReading,
  mergeExperimentLinks,
  NO_EXPERIMENT_PLAN,
  planAfter,
  reachesBar,
  samePlan,
  sameVariationKeys,
  standingJudge,
} from "./experiments"
import { sha256 } from "./strategy/sha256"

/** Made up. No experiment of ktrader is in this repository. */
const IDENTITY: ExperimentIdentity = {
  subject: "sample-rule",
  variation: { exit: "bid<=65", delaySeconds: 1, sells: true },
  data: { source: "made-up books", from: "2026-11-01", to: null },
}

describe("experimentFingerprint", () => {
  it("is the SHA-256 of the subject, the variation and the data with their keys in order", () => {
    expect(experimentFingerprint(IDENTITY)).toBe(
      sha256(
        '{"data":{"from":"2026-11-01","source":"made-up books","to":null},"subject":"sample-rule","variation":{"delayseconds":1,"exit":"bid<=65","sells":true}}'
      )
    )
    expect(experimentFingerprint(IDENTITY)).toMatch(/^[0-9a-f]{64}$/)
  })

  it("is the same for the same content in another order of keys", () => {
    expect(
      experimentFingerprint({
        data: { to: null, from: "2026-11-01", source: "made-up books" },
        variation: { sells: true, delaySeconds: 1, exit: "bid<=65" },
        subject: "sample-rule",
      })
    ).toBe(experimentFingerprint(IDENTITY))
  })

  it("takes no notice of capitals or of spaces around a text", () => {
    expect(
      experimentFingerprint({
        subject: " Sample-Rule ",
        variation: { " Exit": " BID<=65", DelaySeconds: 1, sells: true },
        data: { source: "Made-up books ", from: "2026-11-01", to: null },
      })
    ).toBe(experimentFingerprint(IDENTITY))
  })

  it.each<[string, ExperimentIdentity]>([
    ["subject", { ...IDENTITY, subject: "other-rule" }],
    [
      "value of the variation",
      { ...IDENTITY, variation: { ...IDENTITY.variation, delaySeconds: 2 } },
    ],
    [
      "kind of a value",
      { ...IDENTITY, variation: { ...IDENTITY.variation, delaySeconds: "1" } },
    ],
    [
      "key of the variation",
      { ...IDENTITY, variation: { ...IDENTITY.variation, hours: "all" } },
    ],
    ["source", { ...IDENTITY, data: { ...IDENTITY.data, source: "trades" } }],
    ["first day", { ...IDENTITY, data: { ...IDENTITY.data, from: null } }],
    ["last day", { ...IDENTITY, data: { ...IDENTITY.data, to: "2026-11-30" } }],
  ])("is another one for another %s", (_, other) => {
    expect(experimentFingerprint(other)).not.toBe(
      experimentFingerprint(IDENTITY)
    )
  })

  it("does not change with the order of two keys that differ only in capitals", () => {
    expect(
      experimentFingerprint({ ...IDENTITY, variation: { a: 1, A: 2 } })
    ).toBe(experimentFingerprint({ ...IDENTITY, variation: { A: 2, a: 1 } }))
  })
})

it("names the keys of a variation that differ only in capitals or spaces", () => {
  expect(sameVariationKeys(IDENTITY.variation)).toEqual([])
  expect(sameVariationKeys({ exit: 1, "Exit ": 2, delay: 3 })).toEqual([
    "exit",
    "Exit ",
  ])
})

describe("mergeExperimentLinks", () => {
  it("unites the lists without a second copy, and keeps the order", () => {
    expect(
      mergeExperimentLinks(
        { pullRequests: ["a", "b"], runs: ["r1"] },
        { pullRequests: ["b", "c"], runs: ["r1"] }
      )
    ).toEqual({ pullRequests: ["a", "b", "c"], runs: ["r1"] })
  })

  it("lets a new issue or path take the place of the old one, and keeps what was not sent", () => {
    expect(
      mergeExperimentLinks(
        { issue: "old", notes: "notes/a.md" },
        { issue: "new", runs: ["r1"] }
      )
    ).toEqual({ issue: "new", notes: "notes/a.md", runs: ["r1"] })
    expect(mergeExperimentLinks({ issue: "old" }, {})).toEqual({ issue: "old" })
    expect(Object.keys(mergeExperimentLinks({}, {}))).toEqual([])
  })
})

describe("experimentAfter", () => {
  const PLANNED: Experiment = {
    ...IDENTITY,
    ...NO_EXPERIMENT_PLAN,
    worth: "A cent a contract.",
    id: "sample-exit-65",
    title: "A sample",
    question: "Does it earn?",
    hypothesis: "It earns more than 1 cent a contract.",
    fingerprint: experimentFingerprint(IDENTITY),
    status: "planned",
    verdict: null,
    result: null,
    luck: null,
    percentADay: null,
    followed: null,
    links: { issue: "issue-1" },
    registeredBy: "cli",
    imported: null,
    repeats: null,
    createdTs: 1_000,
    updatedTs: 1_000,
  }

  it("changes what was sent and keeps the rest", () => {
    expect(experimentAfter(PLANNED, { status: "running" }, 2_000)).toEqual({
      ok: true,
      experiment: { ...PLANNED, status: "running", updatedTs: 2_000 },
    })
    const done = experimentAfter(
      PLANNED,
      {
        status: "done",
        verdict: "fails",
        result: "It lost 2 cents a contract.",
        luck: "One in three.",
        links: { runs: ["run-1"] },
      },
      3_000
    )
    expect(done).toEqual({
      ok: true,
      experiment: {
        ...PLANNED,
        status: "done",
        verdict: "fails",
        result: "It lost 2 cents a contract.",
        luck: "One in three.",
        links: { issue: "issue-1", runs: ["run-1"] },
        updatedTs: 3_000,
      },
    })
    // A later change that names only the status keeps the verdict and the result.
    if (!done.ok) throw new Error("not done")
    expect(
      experimentAfter(done.experiment, { status: "done" }, 4_000)
    ).toMatchObject({ ok: true, experiment: { verdict: "fails" } })
  })

  it("says what an experiment that is done still lacks", () => {
    expect(experimentAfter(PLANNED, { status: "done" }, 2_000)).toEqual({
      ok: false,
      missing: ["verdict", "result"],
    })
    expect(
      experimentAfter(PLANNED, { status: "done", verdict: "passes" }, 2_000)
    ).toEqual({ ok: false, missing: ["result"] })
    expect(
      experimentAfter(PLANNED, { status: "done", result: "It earned." }, 2_000)
    ).toEqual({ ok: false, missing: ["verdict"] })
    // Only an experiment that is done needs them.
    expect(experimentAfter(PLANNED, { status: "abandoned" }, 2_000).ok).toBe(
      true
    )
  })
})

describe("the plan of an experiment", () => {
  const PLAN: ExperimentPlan = {
    ...NO_EXPERIMENT_PLAN,
    killIf: "It loses on both halves.",
    decides: {
      metric: "net per contract",
      unit: "cents",
      bar: 0,
      direction: "at_least",
      baseline: "the same rule without the exit",
    },
  }

  it("changes where something is sent, and null clears a field", () => {
    expect(
      planAfter(PLAN, { killIf: null, worth: "A cent.", followsId: undefined })
    ).toEqual({ ...PLAN, killIf: null, worth: "A cent." })
    expect(planAfter(PLAN, {})).toEqual(PLAN)
  })

  it("takes nothing from an object that is not part of a plan", () => {
    const more = { ...IDENTITY, status: "done", worth: "A cent." }
    expect(planAfter(NO_EXPERIMENT_PLAN, more)).toEqual({
      ...NO_EXPERIMENT_PLAN,
      worth: "A cent.",
    })
  })

  it("is the same plan whatever the order of the keys, and another one for any other value", () => {
    const { decides } = PLAN
    if (!decides) throw new Error("no deciding number")
    const { bar, ...rest } = decides
    expect(samePlan(PLAN, { ...PLAN, decides: { bar, ...rest } })).toBe(true)
    expect(samePlan(PLAN, { ...PLAN, worth: "A cent." })).toBe(false)
    expect(samePlan(PLAN, { ...PLAN, decides: null })).toBe(false)
    for (const change of [
      { metric: "hit rate" },
      { unit: "dollars" },
      { bar: 1 },
      { direction: "at_most" },
      { baseline: null },
    ] as const)
      expect(
        samePlan(PLAN, { ...PLAN, decides: { ...decides, ...change } })
      ).toBe(false)
  })
})

describe("the judge reading that counts", () => {
  const reading = (
    n: number,
    changes: Partial<ExperimentReading> = {}
  ): ExperimentReading => ({
    experimentId: "sample-exit-65",
    n,
    kind: "judge",
    ts: 1_000 + n,
    addedTs: 1_000 + n,
    dataFrom: null,
    dataTo: null,
    metric: "net per contract",
    unit: "cents",
    value: 1,
    margin: null,
    baselineValue: null,
    sampleCount: null,
    sampleDays: null,
    versionsTried: null,
    luckShare: null,
    passed: true,
    provenance: "lab",
    program: null,
    commit: null,
    runUrl: null,
    outputSha256: null,
    note: null,
    by: "tester",
    corrects: null,
    ...changes,
  })

  it("is the one that no other corrects, and none while there is no judge reading", () => {
    const learn = reading(1, { kind: "learn" })
    expect(standingJudge([])).toBeNull()
    expect(standingJudge([learn])).toBeNull()
    const chain = [learn, reading(2), reading(3, { corrects: 2 })]
    expect(standingJudge(chain)?.n).toBe(3)
    expect(standingJudge([...chain, reading(4, { kind: "repeat" })])?.n).toBe(3)
  })

  it("contradicts a verdict only when one says yes and the other no", () => {
    expect(contradictsReading("passes", false)).toBe(true)
    expect(contradictsReading("fails", true)).toBe(true)
    for (const [verdict, passed] of [
      ["passes", true],
      ["fails", false],
      ["passes", null],
      ["fails", null],
      ["unclear", true],
      ["unclear", false],
      [null, true],
    ] as const)
      expect(contradictsReading(verdict, passed)).toBe(false)
  })
})

describe("reachesBar", () => {
  it.each([
    ["at_least", 0.9, false],
    ["at_least", 1, true],
    ["at_least", 1.1, true],
    ["at_most", 0.9, true],
    ["at_most", 1, true],
    ["at_most", 1.1, false],
  ] as const)("%s 1 is for %s: %s", (direction, value, passes) => {
    expect(reachesBar({ bar: 1, direction }, value)).toBe(passes)
  })
})
