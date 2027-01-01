/**
 * What the ledger says about the candidates that are programs: who was frozen, who was read on which days,
 * and who may go on. The ledger only grows, and the runner alone writes it. Everything here is worked out
 * anew from its lines, so no state can drift from it.
 *
 * Words are open to everybody, numbers are not: a line holds them sealed (`numbers`), and nothing here
 * reads them.
 */
import { MIN_DAYS } from "../sim/stats"
import { reviewChecks } from "./planted-batch"
import type { PlantCheck, Review, Word } from "./planted-batch"

interface Line {
  /** When it was written. */
  at: number
  /** `PROGRAM_JUDGE_FORM` of the judge that wrote it. */
  form: string
  /** The commit of that judge. */
  judge: string
}

/** A candidate as it stands for good. A change of anything is a new candidate. */
export interface FreezeLine extends Line {
  kind: "freeze"
  /** The checksum of all that makes it: its files, commit, variables and parameters. */
  id: string
  /** `payer | footprint | contract | holding time`: the same for every form of one idea. */
  key: string
  program: string
  commit: string
  parameters: readonly string[]
  /** `name_v2`: `columnOf` in the registry of variables. */
  variables: readonly string[]
  /** The series that it trades, and those that it only hears of. */
  trades: readonly string[]
  reads: readonly string[]
  orders: "take" | "wait"
  numbers: "nightly" | null
  /** Whole days before the first counted one that it has to hear to learn from. */
  warmDays: number
  /** The most contracts that it buys among the markets that close at one moment. */
  mostContracts: number
  /** What it did on open days: what its reading can see follows from this. */
  pace: { trades: number; days: number }
  /**
   * Nothing later than this moment was within reach of the run that it came out of: the cut of the lab.
   * Null when nobody can say so. Then it is an open door, and its first reading admits nobody.
   */
  openUntil: number | null
}

/** One batch, in one line: words without the check of the same batch would be words that nobody can weigh. */
export interface ReadingLine extends Line {
  kind: "reading"
  /** Whole UTC days, as their first moment. */
  days: readonly number[]
  /** What the bar counted. */
  tries: number
  /** `sees` is the edge in cents that could be seen, from the pace on open days. */
  results: readonly { id: string; word: Word; sees: number | null }[]
  check: PlantCheck
  numbers: unknown
}

/** The judge said no before it opened a day. */
export interface RefusedLine extends Line {
  kind: "refused"
  id: string
  why: string
}

/** The forward judge after one more day. */
export interface ForwardLine extends Line {
  kind: "forward"
  day: number
  /** The candidates that have earned their place by then, and those whose test has ended. */
  earned: readonly string[]
  stopped: readonly string[]
  numbers: unknown
}

/** The same work done again by a judge at a fixed commit on another machine. */
export interface WitnessLine extends Line {
  kind: "witness"
  /** `at` of the line that was done again. */
  of: number
  words: readonly { id: string; word: Word }[]
  earned: readonly string[]
}

export type JudgeLine =
  FreezeLine | ReadingLine | RefusedLine | ForwardLine | WitnessLine

export interface Standing {
  frozen: FreezeLine
  state: "frozen" | Word | "in doubt" | "proven"
  /** The judge and its witness do not say the same. It blocks nothing. */
  isDisputed: boolean
  /** Counts from 1, never given twice and never taken back: `candidateBar`. Null before its first reading admitted it. */
  place: number | null
  /** When it was admitted. Only markets that open later count forward. */
  admittedAt: number | null
  /** Whether it takes part in the forward judge now. */
  isForward: boolean
}

export interface Book {
  firstReading: Review["firstReading"]
  putInAgain: string[]
  candidates: Map<string, Standing>
}

export interface BookSettings {
  /** The judge that asks. Checks of another form say nothing about it. */
  form: string
  misses: number
  margin: number
}

const readingsIn = (lines: readonly JudgeLine[]): ReadingLine[] =>
  lines.flatMap((line) => (line.kind === "reading" ? [line] : []))

function reviewOf(
  lines: readonly JudgeLine[],
  form: string,
  settings: BookSettings
): Review {
  const checks = readingsIn(lines)
    .filter((line) => line.form === form)
    .map(({ check }) => check)
  return reviewChecks(checks, settings)
}

const isInDoubt = (review: Review, { check }: ReadingLine): boolean =>
  review.inDoubt.some(
    ({ after, before }) =>
      check.at > (after ?? -Infinity) && check.at < (before ?? Infinity)
  )

/** All that the lines say, the oldest first. */
export function bookOf(
  lines: readonly JudgeLine[],
  settings: BookSettings
): Book {
  const reviews = new Map(
    [settings.form, ...lines.map(({ form }) => form)].map((form) => [
      form,
      reviewOf(lines, form, settings),
    ])
  )
  const candidates = new Map<string, Standing>()
  let places = 0
  for (const [at, line] of lines.entries()) {
    if (line.kind === "freeze" && !candidates.has(line.id))
      candidates.set(line.id, {
        frozen: line,
        state: "frozen",
        isDisputed: false,
        place: null,
        admittedAt: null,
        isForward: false,
      })
    if (line.kind === "reading") {
      const review = reviews.get(line.form)
      const isDoubted = !review || isInDoubt(review, line)
      const isOn =
        reviewOf(lines.slice(0, at + 1), line.form, settings).firstReading ===
        "on"
      for (const { id, word } of line.results) {
        const one = candidates.get(id)
        if (!one) continue
        if (one.state !== "proven") one.state = isDoubted ? "in doubt" : word
        const isAdmitted =
          word === "passed" && isOn && one.frozen.openUntil !== null
        if (isAdmitted && one.place === null) {
          one.place = ++places
          one.admittedAt = line.at
        }
        one.isForward = one.place !== null && word === "passed" && !isDoubted
      }
    }
    if (line.kind === "forward")
      for (const id of line.earned) {
        const one = candidates.get(id)
        if (one?.isForward) one.state = "proven"
      }
    if (line.kind === "witness") markDisputed(line, lines, candidates)
  }
  const review = reviews.get(settings.form)
  return {
    firstReading: review?.firstReading ?? "on",
    putInAgain: review?.putInAgain ?? [],
    candidates,
  }
}

function markDisputed(
  witness: WitnessLine,
  lines: readonly JudgeLine[],
  candidates: ReadonlyMap<string, Standing>
): void {
  const done = lines.find(
    (line) =>
      line.at === witness.of &&
      (line.kind === "reading" || line.kind === "forward")
  )
  const said = new Map<string, string>()
  if (done?.kind === "reading")
    for (const { id, word } of done.results) said.set(id, word)
  if (done?.kind === "forward")
    for (const id of done.earned) said.set(id, "earned")
  const seen = new Map<string, string>([
    ...witness.words.map(({ id, word }) => [id, word] as const),
    ...witness.earned.map((id) => [id, "earned"] as const),
  ])
  for (const id of new Set([...said.keys(), ...seen.keys()])) {
    const one = candidates.get(id)
    if (one && said.get(id) !== seen.get(id)) one.isDisputed = true
  }
}

const touches = (
  one: Pick<ReadingLine, "days">,
  days: ReadonlySet<number>
): boolean => one.days.some((day) => days.has(day))

/**
 * How many readings the bar counts for a batch on these days: every one before that touched one of them,
 * of whatever candidate, and every item of this batch.
 */
export const triesOn = (
  lines: readonly JudgeLine[],
  days: readonly number[],
  items: number
): number => {
  const asked = new Set(days)
  return readingsIn(lines)
    .filter((line) => touches(line, asked))
    .reduce((sum, { results }) => sum + results.length, items)
}

/** The candidates whose readings saw one of these days. Whoever is of the family of one of them may not read there. */
export function readersOn(
  lines: readonly JudgeLine[],
  days: readonly number[],
  settings: BookSettings
): string[] {
  const asked = new Set(days)
  const readers = new Set<string>()
  for (const line of readingsIn(lines)) {
    if (!touches(line, asked)) continue
    // What is in doubt runs again, so it stands in nobody's way but that of its family.
    const isDoubted = isInDoubt(reviewOf(lines, line.form, settings), line)
    for (const { id } of line.results)
      readers.add(isDoubted ? `doubted ${id}` : id)
  }
  return [...readers]
}

/** Why this candidate gets no first reading on these days, as far as the ledger says it. Null when it may. */
export function readingProblem(
  lines: readonly JudgeLine[],
  id: string,
  days: readonly number[],
  settings: BookSettings
): string | null {
  const { firstReading, candidates } = bookOf(lines, settings)
  const one = candidates.get(id)
  if (!one) return "It was never frozen."
  if (firstReading === "off")
    return "The first reading is off: more fakes passed than this judge may let through."
  const { form, openUntil, key } = one.frozen
  if (form !== settings.form)
    return "It was frozen for another judge. Freeze it again."
  if (new Set(days).size !== days.length || days.length < MIN_DAYS)
    return `A reading takes ${MIN_DAYS.toString()} different days at least.`
  if (openUntil !== null && days.some((day) => !(day >= openUntil)))
    return "One of these days was open when it was made."
  for (const reader of readersOn(lines, days, settings)) {
    if (reader === id) return "It has read one of these days."
    const other = candidates.get(reader.replace(/^doubted /, ""))
    if (other && other.frozen.id !== id && other.frozen.key === key)
      return "One of its family has read one of these days."
  }
  return null
}
