import { describe, expect, it } from "vitest"

import { canonicalText } from "../strategy/canonical"
import { sha256 } from "../strategy/sha256"
import { canonicalModelText, modelHash, parseModel } from "./model"
import type { ModelInput, VariableModel } from "./model"
import { COLUMNS, EXAMPLE, REGISTRY_ID } from "./testing"

const [first, second, third] = EXAMPLE.form.inputs as [
  ModelInput,
  ModelInput,
  ModelInput,
]
const withForm = (changes: object): unknown => ({
  ...EXAMPLE,
  form: { ...EXAMPLE.form, ...changes },
})
const withInput = (changes: object): unknown =>
  withForm({ inputs: [{ ...first, ...changes }, second, third] })
const withRegistry = (changes: object): unknown => ({
  ...EXAMPLE,
  registry: { ...EXAMPLE.registry, ...changes },
})
const { variables } = EXAMPLE.registry

/** The fields that are named, each with its message. */
const problems = (document: unknown): string[] => {
  const parsed = parseModel(document)
  return parsed.ok
    ? []
    : parsed.problems.map(({ field, message }) => `${field}: ${message}`)
}

/** The same document with the keys of every object the other way round. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed)
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, inner]) => [key, reversed(inner)])
  )
}

describe("parseModel", () => {
  it("takes a model and gives it back as it is", () => {
    expect(parseModel(EXAMPLE)).toEqual({ ok: true, model: EXAMPLE })
    const onColumn = { ...EXAMPLE, base: { column: "minute_log_odds_v1" } }
    expect(parseModel(onColumn)).toEqual({ ok: true, model: onColumn })
  })

  it.each([null, 7, "model", {}, { ...EXAMPLE, schemaVersion: 2 }])(
    "reads no other schema version: %j",
    (document) => {
      expect(problems(document)).toEqual([
        "schemaVersion: Has to be 1: this code reads no other model.",
      ])
    }
  )

  it.each<[string, unknown, RegExp]>([
    ["the document", { ...EXAMPLE, note: 1 }, /^: .*"note"/],
    ["the form", withForm({ bias: 1 }), /^form: .*"bias"/],
    ["an input", withInput({ power: 2 }), /^form\.inputs\.0: .*"power"/],
    ["the registry", withRegistry({ made: 1 }), /^registry: .*"made"/],
    [
      "the settings",
      withRegistry({ variables: { ...variables, extra: 1 } }),
      /^registry\.variables: .*"extra"/,
    ],
    [
      "the ages",
      withRegistry({
        variables: {
          ...variables,
          ageSeconds: { ...variables.ageSeconds, news: 1 },
        },
      }),
      /^registry\.variables\.ageSeconds: .*"news"/,
    ],
    [
      "the base",
      { ...EXAMPLE, base: { pricing: "fixed", column: "spread_v1" } },
      /^base: /,
    ],
  ])("names an unknown field in %s", (_, document, message) => {
    expect(problems(document)).toEqual([expect.stringMatching(message)])
  })

  it.each(["center", "scale", "clip", "weight"])(
    "refuses NaN and infinity in %s",
    (field) => {
      for (const bad of [NaN, Infinity, -Infinity])
        expect(problems(withInput({ [field]: bad }))).toEqual([
          expect.stringContaining(`form.inputs.0.${field}: `),
        ])
    }
  )

  it("refuses NaN and infinity elsewhere", () => {
    expect(problems(withForm({ intercept: NaN }))[0]).toMatch(/^form.intercept/)
    expect(
      problems(
        withRegistry({ variables: { ...variables, bigAbove: Infinity } })
      )[0]
    ).toMatch(/^registry.variables.bigAbove/)
  })

  it("refuses weights whose sum would have no end", () => {
    const huge = { ...first, weight: 1e308, clip: 1e308 }
    expect(problems(withForm({ inputs: [huge] }))).toEqual([
      "form: Weights and clips this large give a sum without an end.",
    ])
    // Each of the two is finite by itself.
    const half = { inputs: [{ ...first, weight: 1e308, clip: 1 }] }
    expect(problems(withForm(half))).toEqual([])
    expect(problems(withForm({ ...half, intercept: 1e308 }))).toHaveLength(1)
  })

  it.each<[string, object]>([
    ["scale", { scale: 0 }],
    ["scale", { scale: -1 }],
    ["clip", { clip: -0.5 }],
    ["part", { part: "usual" }],
    ["of", { of: "event" }],
  ])("refuses a wrong %s", (field, changes) => {
    expect(problems(withInput(changes))).toEqual([
      expect.stringContaining(`form.inputs.0.${field}: `),
    ])
  })

  it("refuses an empty list of inputs and a form that it does not know", () => {
    expect(problems(withForm({ inputs: [] }))[0]).toMatch(/^form.inputs: /)
    expect(problems(withForm({ kind: "trees" }))[0]).toMatch(/^form.kind: /)
  })

  it("refuses the same part of a column twice, and takes both parts", () => {
    expect(problems(withForm({ inputs: [first, first] }))).toEqual([
      "form.inputs.1: The raw of spread_v1 is an input already.",
    ])
    const both = [first, { ...first, part: "value" }]
    expect(problems(withForm({ inputs: both }))).toEqual([])
  })

  it("refuses a column that the registry does not have", () => {
    expect(problems(withInput({ column: "ask_volume_v1" }))).toEqual([
      "form.inputs.0.column: The registry has no column ask_volume_v1.",
    ])
    expect(problems(withInput({ of: "index" }))).toEqual([
      "form.inputs.0.of: spread_v1 is a column of the market.",
    ])
  })

  it("refuses a column that the code does not make, and one listed twice", () => {
    expect(
      problems(withRegistry({ columns: [...COLUMNS, "spread_v9"] }))
    ).toEqual(["registry.columns.4: The code makes no column spread_v9."])
    expect(
      problems(withRegistry({ columns: [...COLUMNS, "spread_v1"] }))
    ).toEqual(["registry.columns.4: spread_v1 is listed twice."])
  })

  it("refuses a registry of another id", () => {
    const other = { ...variables, bigAbove: 0.9 }
    expect(problems(withRegistry({ variables: other }))).toEqual([
      expect.stringMatching(/^registry\.id: These settings and columns give /),
    ])
    expect(problems(withRegistry({ id: `${REGISTRY_ID}0` }))).toEqual([
      expect.stringMatching(/^registry\.id: /),
    ])
  })

  it("says what is wrong with settings that make no registry", () => {
    const wrong = { ...variables, spansSeconds: [] }
    expect(problems(withRegistry({ variables: wrong }))).toEqual([
      expect.stringMatching(/^registry\.variables: Settings of the variables/),
    ])
  })

  it("refuses a base that is not there or is no log-odds of a market", () => {
    const based = (base: unknown): string[] => problems({ ...EXAMPLE, base })
    expect(based(undefined)).toEqual([expect.stringMatching(/^base: /)])
    expect(based({})).toEqual([expect.stringMatching(/^base: Has to be /)])
    expect(based({ pricing: "blended" })[0]).toMatch(/^base: /)
    expect(based({ column: "minute_middle_v1" })).toEqual([
      "base.column: The registry has no column minute_middle_v1.",
    ])
    expect(based({ column: "spread_v1" })).toEqual([
      "base.column: spread_v1 is not a market's log-odds.",
    ])
  })
})

describe("modelHash", () => {
  it("does not go by the order of the keys", () => {
    const other = reversed(EXAMPLE) as VariableModel
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(EXAMPLE))
    expect(modelHash(other)).toBe(modelHash(EXAMPLE))
  })

  it("stays the same when the text is read again", () => {
    const parsed = parseModel(JSON.parse(canonicalModelText(EXAMPLE)))
    expect(parsed.ok && modelHash(parsed.model)).toBe(modelHash(EXAMPLE))
  })

  it("changes with a weight, however little", () => {
    const moved = withInput({ weight: 0.30000000000000004 }) as VariableModel
    expect(modelHash(moved)).not.toBe(modelHash(EXAMPLE))
  })

  it("is the SHA-256 of the text, which is written as a strategy's", () => {
    const text = canonicalModelText(EXAMPLE)
    expect(text).toBe(canonicalText(EXAMPLE))
    expect(text.startsWith('{"asset":"KXTEST15M","base":')).toBe(true)
    expect(modelHash(EXAMPLE)).toBe(sha256(text))
    expect(modelHash(EXAMPLE)).toMatch(/^[0-9a-f]{64}$/)
  })
})
