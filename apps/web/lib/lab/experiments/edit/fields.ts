/**
 * The fields of the forms with which the owner changes an experiment in the Lab. Each form is
 * a list of these and holds its values as texts by name (`Draft`), and `commands.ts` turns
 * them into what a capability takes. To add a field: one line here and one there.
 */
import { READING_KINDS } from "@ktrader/core/experiments"

import { READING_WORDS } from "@/lib/lab/results/words"

export type Draft = Readonly<Record<string, string>>

export interface FieldSpec {
  name: string
  label: string
  /** "text" has several lines. */
  kind: "line" | "text" | "number" | "day" | "choice"
  /** What it is for. It stands behind an icon. */
  hint?: string
  choices?: readonly { value: string; label: string }[]
  /** As many letters as the capability takes. */
  most?: number
  isNeeded?: boolean
}

const text = (
  name: string,
  label: string,
  hint?: string,
  most = 4_000
): FieldSpec => ({ name, label, kind: "text", most, ...(hint && { hint }) })

export const WORDS: readonly FieldSpec[] = [
  {
    ...text("question", "Question", "What is asked, in plain words.", 2_000),
    isNeeded: true,
  },
  {
    ...text(
      "hypothesis",
      "Hypothesis",
      "One sentence with a number that can turn out wrong.",
      1_000
    ),
    isNeeded: true,
  },
]

const DECIDES: readonly FieldSpec[] = [
  {
    ...{ name: "metric", label: "The number that decides", kind: "line" },
    ...{ most: 200, hint: "What is measured, such as net per contract." },
  },
  {
    ...{ name: "unit", label: "Its unit", kind: "line", most: 60 },
    hint: "Such as cents or percent a day.",
  },
  {
    ...{ name: "direction", label: "It passes with", kind: "choice" },
    choices: [
      { value: "at_least", label: "At least the bar" },
      { value: "at_most", label: "At most the bar" },
    ],
  },
  { name: "bar", label: "The bar", kind: "number" },
  {
    ...{ name: "baseline", label: "Compared with", kind: "line", most: 400 },
    hint: "What the number has to beat, in words. It can stay empty.",
  },
]

/** The plan, in the words of `PlanPart` (`components/lab/experiments/record.tsx`). The first reading fixes it. */
export const PLAN: readonly FieldSpec[] = [
  text("mechanism", "Why it should pay", "And who pays."),
  text("killIf", "What proves it wrong", "With its number."),
  text("testPlan", "The test", "How it is tested, step by step."),
  ...DECIDES,
  text(
    "knownInputs",
    "What goes in",
    "The inputs, and how old each one is at the moment it is used."
  ),
  text(
    "luckPlan",
    "Telling luck apart",
    "With the number of versions that will be tried."
  ),
  text(
    "seenBefore",
    "Seen before",
    "What somebody saw of this data or this idea already."
  ),
  text("worth", "What it is worth"),
  {
    ...{ name: "notBefore", label: "Begins on or after", kind: "day" },
    hint: "A day in UTC. Empty when it can begin now.",
  },
  text("waitsFor", "Waits for", "What has to be there first."),
]

/** What says which test it is. It never changes. */
export const IDENTITY: readonly FieldSpec[] = [
  {
    ...{ name: "variation", label: "What sets it apart", kind: "text" },
    most: 8_000,
    hint: "How it differs from the other experiments on the same subject, a line each: exit: 65 cents.",
  },
  {
    ...{ name: "source", label: "Data", kind: "line", most: 200 },
    isNeeded: true,
    hint: "Which data it reads, by the name that other experiments use for it.",
  },
  {
    ...{ name: "from", label: "First day", kind: "day" },
    hint: "In UTC. Empty for an open end.",
  },
  {
    ...{ name: "to", label: "Last day", kind: "day" },
    hint: "In UTC. Empty for an open end.",
  },
]

export const READING: readonly FieldSpec[] = [
  {
    ...{ name: "kind", label: "What it is for", kind: "choice" },
    choices: READING_KINDS.map((value) => ({
      value,
      label: READING_WORDS[value],
    })),
    hint: "The one that decides is held against the bar of the plan, and the verdict rests on it.",
  },
  {
    ...{ name: "metric", label: "What was measured", kind: "line", most: 200 },
    isNeeded: true,
  },
  {
    ...{ name: "unit", label: "Unit", kind: "line", most: 60 },
    isNeeded: true,
  },
  { name: "value", label: "Value", kind: "number", isNeeded: true },
  {
    ...{ name: "margin", label: "Give or take", kind: "number" },
    hint: "How far the value can be off, in the same unit.",
  },
  { name: "sampleCount", label: "Trades or markets", kind: "number" },
  { name: "sampleDays", label: "Days", kind: "number" },
  {
    ...{ name: "versionsTried", label: "Versions tried", kind: "number" },
    hint: "Before this one, and with it.",
  },
  {
    ...{ name: "runUrl", label: "Where it stands", kind: "line", most: 500 },
    isNeeded: true,
    hint: "The address of the run that measured it, or the path of the file that has the number.",
  },
  text("note", "Note"),
]

/** Stands for "leave it as it is". */
export const AS_IT_IS = ""

export const STUDY: readonly FieldSpec[] = [
  {
    ...{ name: "program", label: "Program", kind: "line", most: 400 },
    isNeeded: true,
    hint: "Its path in the data repository, such as notes/sample/run.py. It is pushed there, with a PLAN.md above it that names this experiment.",
  },
  {
    ...{ name: "arguments", label: "Arguments", kind: "line", most: 1_000 },
    hint: "What the program is given, with spaces in between.",
  },
  {
    ...{ name: "data", label: "Data folders", kind: "line", most: 1_000 },
    hint: "With spaces in between. Empty for the average and the quotes of Kalshi.",
  },
]
