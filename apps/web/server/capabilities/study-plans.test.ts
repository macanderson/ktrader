/** The rules of the Study workflow, as `registry.mjs` and `research.mjs` of the private data repository have them. */
import { describe, expect, it } from "vitest"

import {
  experimentsOf,
  holdsHypothesis,
  hypothesisOf,
  plansAbove,
} from "./study-plans"

it.each([
  ["notes/sample/run.py", ["notes/sample"]],
  ["notes/sample/deep/run.py", ["notes/sample/deep", "notes/sample"]],
  ["notes/run.py", ["notes"]],
  // Inside these three every folder is a study of its own, so a plan above it is not its plan.
  ["notes/edge/sample/run.py", ["notes/edge/sample"]],
  ["notes/edge/a/b/run.py", ["notes/edge/a/b", "notes/edge/a"]],
  ["notes/universe/sample/run.py", ["notes/universe/sample"]],
  ["notes/platform/run.py", ["notes/platform"]],
  // No studies: the workflow would run them without an experiment.
  ["notes/specs/sample/run.py", []],
  ["notes/universe/load.py", []],
  ["ktrader/run.py", []],
])("looks for the plan of %s in its study alone", (program, folders) => {
  expect(plansAbove(program)).toEqual(
    folders.map((folder) => `${folder}/PLAN.md`)
  )
})

describe("the hypothesis of a plan", () => {
  it.each([
    ["## Hypothesis\n\nIt pays.\n\n## Test\n\nLook.", "It pays."],
    [
      "# The hypotheses #\nIt pays.\n### More\nA lot.\n# Test",
      "It pays.\n### More\nA lot.",
    ],
    [
      "## Hypothesis\n```\n# no heading\n```\n## Test",
      "```\n# no heading\n```",
    ],
    ["## Hypothesis\n<!-- write it here -->\nIt pays.", "It pays."],
  ])("is what stands under its heading: %j", (plan, text) => {
    expect(hypothesisOf(plan)).toBe(text)
  })

  it.each([
    "# A plan\n\nIt pays, says the hypothesis.",
    "## Hypothesis",
    "## Hypothesis\n\n## Test\n\nLook.",
    "## Hypothesis\n\nTBD\n",
    "## Hypothesis\n<!-- It pays. -->",
    "```\n## Hypothesis\nIt pays.\n```",
  ])("is missing in %j", (plan) => {
    expect(hypothesisOf(plan)).toBeNull()
  })

  it("is the one of the registry whatever its bold type, its line breaks and its capitals", () => {
    const section =
      "We say:\n\n> **It pays** 1 cent\n> a contract.\n\nAnd more."
    expect(holdsHypothesis(section, "it pays 1 cent a contract.")).toBe(true)
    expect(holdsHypothesis(section, "It pays 2 cents a contract.")).toBe(false)
  })
})

it("takes the ids in backticks on the lines that name experiments", () => {
  expect(
    experimentsOf(
      "# Plan of `one-a`\n\n- **Experiments:** `two` and `three`\n\nExperiment: four\n\nThe experiment `five` is another."
    )
  ).toEqual(["one-a", "two", "three"])
})
