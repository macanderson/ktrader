/**
 * What the forms of the Lab ask the backend to do: the values of a form (`fields.ts`) as the
 * input of a capability. `components/lab/experiments/edit/send.ts` sends it. The capability
 * checks everything again. Here is only what a person should hear before that.
 */
import type {
  ExperimentPlan,
  ExperimentVerdict,
  ReadingKind,
} from "@ktrader/core/experiments"
import { numberOf } from "@ktrader/ui/kit/field"

import type { WholeExperiment } from "@/server/capabilities/experiments-read"

import {
  type Draft,
  type FieldSpec,
  IDENTITY,
  PLAN,
  READING,
  STUDY,
  WORDS,
} from "./fields"

/** The input of a capability, or what is wrong with the form, as a sentence. */
export type Made =
  { ok: true; input: Record<string, unknown> } | { ok: false; problem: string }

const made = (input: Record<string, unknown>): Made => ({ ok: true, input })
const wrong = (problem: string): Made => ({ ok: false, problem })

const said = (draft: Draft, name: string): string => draft[name]?.trim() ?? ""
const orNull = (draft: Draft, name: string): string | null =>
  said(draft, name) || null
/** Null for an empty field. `problemIn` has refused what is no number. */
const numberIn = (draft: Draft, name: string): number | null =>
  numberOf(said(draft, name))

/** The first field that is empty and may not be, or that holds no number. */
function problemIn(fields: readonly FieldSpec[], draft: Draft): string | null {
  for (const { name, label, kind, isNeeded } of fields) {
    if (isNeeded && said(draft, name) === "") return `Fill in "${label}".`
    if (kind === "number" && Number.isNaN(numberIn(draft, name)))
      return `"${label}" has to be a number.`
  }
  return null
}

/** "exit: 65 cents" on each line. A number and a yes or no count as such, so that two tests are told apart by them. */
export function variationOf(
  text: string
): Record<string, string | number | boolean> | null {
  const pairs = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const at = line.indexOf(":")
      const value = line.slice(at + 1).trim()
      return at < 1 || value === ""
        ? null
        : ([line.slice(0, at).trim(), valueOf(value)] as const)
    })
  return pairs.includes(null)
    ? null
    : Object.fromEntries(pairs.filter((pair) => pair !== null))
}
const valueOf = (text: string): string | number | boolean => {
  if (text === "yes" || text === "no") return text === "yes"
  const number = Number(text)
  return Number.isFinite(number) ? number : text
}

/** The name for an address, from a title: "Sell at 65¢, late" is sell-at-65-late. */
export const idOf = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "")

type PlanInput = Omit<ExperimentPlan, "followsId" | "origin">

/** The plan as the form has it. An empty field is null. */
const planOf = (draft: Draft): PlanInput => ({
  mechanism: orNull(draft, "mechanism"),
  killIf: orNull(draft, "killIf"),
  seenBefore: orNull(draft, "seenBefore"),
  knownInputs: orNull(draft, "knownInputs"),
  testPlan: orNull(draft, "testPlan"),
  luckPlan: orNull(draft, "luckPlan"),
  worth: orNull(draft, "worth"),
  decides:
    said(draft, "metric") === ""
      ? null
      : {
          metric: said(draft, "metric"),
          unit: said(draft, "unit"),
          bar: numberIn(draft, "bar") ?? 0,
          direction:
            said(draft, "direction") === "at_most" ? "at_most" : "at_least",
          baseline: orNull(draft, "baseline"),
        },
  notBefore: orNull(draft, "notBefore"),
  waitsFor: orNull(draft, "waitsFor"),
})

/** A number that decides needs all of its parts, or the bar would be a guess. */
const decidesProblem = (draft: Draft): string | null => {
  const given = ["metric", "unit", "bar"].filter(
    (name) => said(draft, name) !== ""
  )
  return given.length === 0 || given.length === 3
    ? null
    : "The number that decides needs its unit and its bar. Fill in all three, or none."
}

/** An experiment as the form of its plan shows it. */
export const draftOf = (one: WholeExperiment): Draft => ({
  question: one.question,
  hypothesis: one.hypothesis,
  ...Object.fromEntries(
    (
      [
        ...(["mechanism", "killIf", "seenBefore", "knownInputs"] as const),
        ...(["testPlan", "luckPlan", "worth", "notBefore"] as const),
        "waitsFor",
      ] as const
    ).map((name) => [name, one[name] ?? ""])
  ),
  metric: one.decides?.metric ?? "",
  unit: one.decides?.unit ?? "",
  bar: one.decides ? String(one.decides.bar) : "",
  direction: one.decides?.direction ?? "at_least",
  baseline: one.decides?.baseline ?? "",
})

/** The form of an experiment that does the same as `one` on new days. */
export const draftAfter = (one: WholeExperiment): Draft => ({
  ...draftOf(one),
  title: one.title,
  subject: one.subject,
  source: one.data.source,
  variation: Object.entries(one.variation)
    .map(
      ([key, value]) =>
        `${key}: ${typeof value === "boolean" ? (value ? "yes" : "no") : String(value)}`
    )
    .join("\n"),
  followsId: one.id,
  seenBefore: "",
  notBefore: "",
  waitsFor: "",
})

/** The short name that a form registers, and so the address of its experiment. Empty without a title and a name. */
export const registeredId = (draft: Draft): string =>
  idOf(said(draft, "id")) || idOf(said(draft, "title"))

/** @param seen The experiments on the same subject that the person has looked at. */
export function registerInput(draft: Draft, seen: readonly string[]): Made {
  if (said(draft, "title") === "") return wrong('Fill in "Title".')
  const id = registeredId(draft)
  if (id === "") return wrong('Fill in "Short name".')
  const subject = idOf(said(draft, "subject"))
  if (subject === "") return wrong('Fill in "Subject".')
  const problem =
    problemIn([...WORDS, ...IDENTITY, ...PLAN], draft) ?? decidesProblem(draft)
  if (problem) return wrong(problem)
  const variation = variationOf(said(draft, "variation"))
  if (variation === null)
    return wrong(
      '"What sets it apart" needs a name and a value on each line, such as exit: 65 cents.'
    )
  const followsId = orNull(draft, "followsId")
  return made({
    ...{ id, title: said(draft, "title"), subject, variation, seen },
    ...{
      question: said(draft, "question"),
      hypothesis: said(draft, "hypothesis"),
    },
    data: {
      source: said(draft, "source"),
      from: orNull(draft, "from"),
      to: orNull(draft, "to"),
    },
    ...planOf(draft),
    ...(followsId !== null && { followsId }),
  })
}

/** Only what is another than before, so that a change of somebody else in the meantime stays. */
export function reviseInput(one: WholeExperiment, draft: Draft): Made {
  const problem = problemIn([...WORDS, ...PLAN], draft) ?? decidesProblem(draft)
  if (problem) return wrong(problem)
  const before: Record<string, unknown> = {
    question: one.question,
    hypothesis: one.hypothesis,
    ...planOf(draftOf(one)),
  }
  const changes = Object.entries({
    question: said(draft, "question"),
    hypothesis: said(draft, "hypothesis"),
    ...planOf(draft),
  }).filter(
    ([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name])
  )
  return changes.length === 0
    ? wrong("Nothing is another than before.")
    : made({ id: one.id, ...Object.fromEntries(changes) })
}

const kindOf = (draft: Draft): ReadingKind =>
  (said(draft, "kind") || "learn") as ReadingKind

/** The readings that the one in the form can take the place of: of its kind, and not replaced yet. */
export const replaceable = (
  { readings = [] }: Pick<WholeExperiment, "readings">,
  draft: Draft
) =>
  readings.filter(
    ({ n, kind }) =>
      kind === kindOf(draft) && !readings.some(({ corrects }) => corrects === n)
  )

export function readingInput(
  one: Pick<WholeExperiment, "id" | "readings">,
  draft: Draft
): Made {
  const problem = problemIn(READING, draft)
  if (problem) return wrong(problem)
  const numbers = Object.fromEntries(
    ["margin", "sampleCount", "sampleDays", "versionsTried"].map((name) => [
      name,
      numberIn(draft, name),
    ])
  )
  // One that was picked before the kind was changed is not meant any more.
  const wrongOne = replaceable(one, draft).find(
    ({ n }) => String(n) === said(draft, "corrects")
  )
  return made({
    id: one.id,
    kind: kindOf(draft),
    metric: said(draft, "metric"),
    unit: said(draft, "unit"),
    value: numberIn(draft, "value"),
    ...numbers,
    runUrl: said(draft, "runUrl"),
    note: orNull(draft, "note"),
    ...(wrongOne && { corrects: wrongOne.n }),
  })
}

/** Adds a step for each line of `text`, and never sends the ones of the page: others may have come since it was read. */
export function stepsInput(id: string, text: string): Made {
  const added = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  return added.length === 0
    ? wrong("Write down a step.")
    : made({ id, add: added.map((line) => ({ text: line })) })
}

export interface Ending {
  status: "running" | "done" | "abandoned"
  /** Null when the judge reading says it. */
  verdict: ExperimentVerdict | null
  result: string
  luck: string
}

/** @param hasJudge Whether a reading says already what came out. */
export function endInput(
  id: string,
  { status, verdict, result, luck }: Ending,
  hasJudge: boolean
): Made {
  if (status === "done" && !hasJudge && (!verdict || result.trim() === ""))
    return wrong("Say what came out: a verdict and a result.")
  if (status === "abandoned" && result.trim() === "")
    return wrong("Say why nobody will finish it.")
  return made({
    ...{ id, status },
    ...(status === "done" && verdict && { verdict }),
    ...(result.trim() !== "" && { result: result.trim() }),
    ...(luck.trim() !== "" && { luck: luck.trim() }),
  })
}

export function studyInput(id: string, draft: Draft): Made {
  const problem = problemIn(STUDY, draft)
  if (problem) return wrong(problem)
  return made({
    id,
    program: said(draft, "program"),
    ...Object.fromEntries(
      ["arguments", "data"]
        .filter((name) => said(draft, name) !== "")
        .map((name) => [name, said(draft, name)])
    ),
  })
}
