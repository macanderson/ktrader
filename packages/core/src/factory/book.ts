/**
 * What the ledger says about the candidates that are programs: who was frozen, who was read on which days,
 * and who may go on. The ledger only grows, and the runner alone writes it. Everything here is worked out
 * anew from its lines, so no state can drift from it.
 *
 * Words are open to everybody, numbers are not: a line holds them sealed (`numbers`), and nothing here
 * reads them.
 *
 * In this order: the lines of the ledger, what is said of a candidate (`Standing`, `bookOf`), then the days:
 * how often they were opened and by whom (`triesOn`, `readersOn`), and who may read them (`readingProblem`).
 * Who has to be read again: `readings-due.ts`.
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
  /** The most contracts that it buys in one round: `rounds.ts`. */
  mostContracts: number
  /** What it did on open days: what its reading can see follows from this. */
  pace: { trades: number; days: number }
  /**
   * Nothing later than this moment was within reach of the run that it came out of: the cut of the lab.
   * Null when nobody can say so. Then it is an open door, and its first reading admits nobody.
   */
  openUntil: number | null
}

/**
 * Written before a day is opened. So each opening counts as a try, whether it ends with words, with a refusal
 * or not at all, and two jobs at once see each other. One that has no answer yet may be done again: with the
 * same candidates, days and seed it can only say the same.
 */
export interface StartedLine extends Line {
  kind: "started"
  ids: readonly string[]
  /** Whole UTC days, as their first moment. */
  days: readonly number[]
  /** Drawn by the runner, so that nobody can look for a good one. */
  seed: number
  /** Of days that everybody knows. It says how the judge does, and nothing about where a candidate stands. */
  isReplay: boolean
}

/** One batch, in one line: words without the check of the same batch would be words that nobody can weigh. */
export interface ReadingLine extends Line {
  kind: "reading"
  /** `at` of its `StartedLine`. */
  of: number
  /** What the bar counted. */
  tries: number
  /** `sees` is the edge in cents that could be seen, from the pace on open days. */
  results: readonly { id: string; word: Word; sees: number | null }[]
  check: PlantCheck
  /**
   * Whether a word of this line can admit (`FIRST_READING_ADMITS`). It stands in the line, so that a later
   * judge that admits never lets in who passed before.
   */
  admits: boolean
  numbers: unknown
}

/** The judge said no. */
export interface RefusedLine extends Line {
  kind: "refused"
  /** `at` of its `StartedLine`. */
  of: number
  id: string
  why: string
  /** Whether it had run on the days by then. Then it has read them, and it counts as a try. */
  hasRead: boolean
}

/** An answer of the live days of one admission. Admitted again, a candidate needs a new one. */
export interface LiveAnswer {
  id: string
  /** `Standing.admittedAt`: the reading whose word was held against them. */
  admittedAt: number
}

/** The forward judge after one more day. */
export interface ForwardLine extends Line {
  kind: "forward"
  day: number
  /** The candidates that have earned their place by then, and those whose test has ended. */
  earned: readonly string[]
  stopped: readonly string[]
  /**
   * Who wrote the live days down. "saved": whoever saved the days of the first reading too, so an index that was
   * early then is early now, and nothing shows it. "recorded": what the program did live, as it happened.
   */
  live: "saved" | "recorded"
  /** Those whose live days show the edge by themselves, and those whose days do not: `agreement.ts`. */
  agreed: readonly LiveAnswer[]
  doubted: readonly LiveAnswer[]
  /** Those whose days are not all there. Nothing is said of them. */
  missing: readonly { id: string; why: string }[]
  numbers: unknown
}

/** The same work done again by a judge at a fixed commit on another machine. */
export interface WitnessLine extends Line {
  kind: "witness"
  /** `at` of the reading or forward line that was done again. */
  of: number
  words: readonly { id: string; word: Word }[]
  earned: readonly string[]
  stopped: readonly string[]
  agreed: readonly LiveAnswer[]
  doubted: readonly LiveAnswer[]
  /** Those whose days it did not have. Of them it has nothing to compare. */
  missing: readonly string[]
}

/**
 * The check of a batch in which no candidate was read: the one that every month gets that had no other. It speaks for its
 * judge as the check of a reading does, and puts the readings around it in doubt in the same way. The judge never
 * writes it: `linesIn` of `ledger.ts` makes it out of a row of the kind plant.
 */
export interface CheckLine extends Line {
  kind: "check"
  check: PlantCheck
}

export type JudgeLine =
  | FreezeLine
  | StartedLine
  | ReadingLine
  | RefusedLine
  | ForwardLine
  | WitnessLine
  | CheckLine

/**
 * Why a reading counts no more. "its batch": the check of its batch or those around it (`reviewChecks`). "first reading
 * off": one of the last `recall` batches before its judge was found to let too much through, or its lab to be early.
 * "live days": one of those that it admitted did worse live.
 */
export interface Doubt {
  /** `at` of the reading. */
  reading: number
  why: "its batch" | "first reading off" | "live days"
}

export interface Standing {
  frozen: FreezeLine
  /** "stopped": the forward judge ended its test, whatever it had earned before. */
  state: "frozen" | Word | "in doubt" | "proven" | "stopped"
  /** Of its newest reading. Null for one that counts. */
  doubt: Doubt | null
  /** The judge and its witness do not say the same. It blocks nothing. */
  isDisputed: boolean
  /** Counts from 1, never given twice: `candidateBar`. Admitted again after a doubt it gets the next one. Null before. */
  place: number | null
  /** When it was admitted. Only markets that open later count forward. */
  admittedAt: number | null
  /** Whether it takes part in the forward judge now. */
  isForward: boolean
  /**
   * What the judge lets it in to. A first reading is enough for paper. Real money also needs live days that show
   * the edge by themselves and that were recorded as they happened (`ForwardLine.live`). Nothing records a program
   * live yet, so nobody gets there. Decided 1 January 2027 (no ADR number: cloud session). It is a word for
   * whoever picks strategies, and it holds up no bot.
   */
  admittedTo: "paper" | "real money" | null
}

export interface Book {
  firstReading: Review["firstReading"]
  /** Every reading that counts no more, by its `at`, whether its candidates have a later one or not. */
  doubted: Map<number, Doubt["why"]>
  candidates: Map<string, Standing>
}

export interface BookSettings {
  /** The judge that asks. Checks of another form say nothing about it. */
  form: string
  misses: number
  margin: number
  /** How many batches go back into doubt when the first reading is switched off, the last one among them. */
  recall: number
}

const readingsIn = (lines: readonly JudgeLine[]): ReadingLine[] =>
  lines.flatMap((line) => (line.kind === "reading" ? [line] : []))

/** All checks of one form of the judge, with the time that the ledger gives them. */
function checksIn(lines: readonly JudgeLine[], form: string): PlantCheck[] {
  let last = -Infinity
  return lines.flatMap((line) => {
    if (line.kind !== "reading" && line.kind !== "check") return []
    if (line.form !== form) return []
    // The ledger alone says when: a job that started first can end last. Whoever writes the check of a month gives its
    // time, so it can be that of another one. Then it comes right behind: two checks never have one time.
    const at = line.kind === "check" ? Math.max(line.at, last + 0.001) : line.at
    last = at
    return [{ ...line.check, at }]
  })
}

const reviewOf = (
  lines: readonly JudgeLine[],
  form: string,
  settings: BookSettings
): Review => reviewChecks(checksIn(lines, form), settings)

const isInDoubt = (review: Review, { at }: ReadingLine): boolean =>
  review.inDoubt.some(
    ({ after, before }) =>
      at > (after ?? -Infinity) && at < (before ?? Infinity)
  )

/**
 * The readings, by `at`, that a later forward line has put in doubt: one of those that they admitted did worse live.
 * The days that they read may have been saved wrong, so everybody in them is in doubt and needs other days.
 */
const refutedIn = (lines: readonly JudgeLine[]): Set<number> =>
  new Set(
    lines.flatMap((line) =>
      line.kind === "forward"
        ? line.doubted.map(({ admittedAt }) => admittedAt)
        : []
    )
  )

/**
 * The readings, by `at`, that go back into doubt because this judge's first reading was switched off: its last
 * `recall` batches up to the one that did it, and all that had begun by then and ended later. A judge that lets too
 * much through is found out only after some batches, and what it let in until then is as doubtful as the last.
 */
function recalledBy(
  lines: readonly JudgeLine[],
  form: string,
  { offAt }: Review,
  { recall }: BookSettings
): Set<number> {
  if (offAt === null) return new Set()
  const ats = checksIn(lines, form).map(({ at }) => at)
  return new Set(ats.slice(Math.max(0, ats.indexOf(offAt) + 1 - recall)))
}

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
  const replays = new Set(
    lines.flatMap((line) =>
      line.kind === "started" && line.isReplay ? [line.at] : []
    )
  )
  const refuted = refutedIn(lines)
  const recalled = new Set(
    [...reviews].flatMap(([form, review]) => [
      ...recalledBy(lines, form, review, settings),
    ])
  )
  const doubtOf = (line: ReadingLine): Doubt["why"] | null => {
    const review = reviews.get(line.form)
    // What shuts more days to a second reading goes first: `readings-due.ts`.
    if (refuted.has(line.at)) return "live days"
    if (recalled.has(line.at)) return "first reading off"
    return !review || isInDoubt(review, line) ? "its batch" : null
  }
  let places = 0
  for (const [at, line] of lines.entries()) {
    // Frozen again for a later judge it starts anew. The days that it has read stay read: `openingsOn`.
    if (
      line.kind === "freeze" &&
      candidates.get(line.id)?.frozen.form !== line.form
    )
      candidates.set(line.id, {
        frozen: line,
        state: "frozen",
        doubt: null,
        isDisputed: false,
        place: null,
        admittedAt: null,
        isForward: false,
        admittedTo: null,
      })
    if (line.kind === "reading" && !replays.has(line.of)) {
      const why = doubtOf(line)
      const isDoubted = why !== null
      // As the ledger stood then: a place that was given is never taken back.
      const then = reviewOf(lines.slice(0, at + 1), line.form, settings)
      const isOn = then.firstReading === "on" && !isInDoubt(then, line)
      for (const { id, word } of line.results) {
        const one = candidates.get(id)
        if (!one) continue
        if (one.state !== "proven" && one.state !== "stopped")
          one.state = isDoubted ? "in doubt" : word
        one.doubt = why === null ? null : { reading: line.at, why }
        const isAdmitted =
          word === "passed" &&
          isOn &&
          one.frozen.openUntil !== null &&
          // An order that waits has no worthless copy, so no fake shows what this judge does with it. Decided
          // 1 January 2027 (no ADR number: cloud session).
          one.frozen.orders === "take" &&
          line.admits &&
          line.check.canary === "quiet"
        // Read again after a doubt it starts anew: the days that it passed on now may not count forward too.
        if (isAdmitted && !one.isForward) {
          one.place = ++places
          one.admittedAt = line.at
        }
        one.isForward = one.place !== null && word === "passed" && !isDoubted
        one.admittedTo =
          one.isForward && one.state !== "stopped" ? "paper" : null
      }
    }
    if (line.kind === "forward") {
      for (const { id, admittedAt } of line.agreed) {
        const one = candidates.get(id)
        if (one?.admittedTo && one.admittedAt === admittedAt)
          one.admittedTo = line.live === "recorded" ? "real money" : "paper"
      }
      for (const [state, ids] of [
        ["proven", line.earned],
        ["stopped", line.stopped],
      ] as const)
        for (const id of ids) {
          const one = candidates.get(id)
          if (!one?.isForward) continue
          one.state = state
          if (state === "stopped") one.admittedTo = null
        }
    }
    if (line.kind === "witness") markDisputed(line, lines, candidates)
  }
  const review = reviews.get(settings.form)
  return {
    firstReading: review?.firstReading ?? "on",
    doubted: new Map(
      readingsIn(lines).flatMap((line) => {
        const why = doubtOf(line)
        return why === null ? [] : [[line.at, why] as const]
      })
    ),
    candidates,
  }
}

type Said = Pick<
  WitnessLine,
  "words" | "earned" | "stopped" | "agreed" | "doubted"
>

/** What was said of each candidate, in one text each. */
function saidOf(line: Said): Map<string, string> {
  const said = new Map<string, string>()
  const add = (id: string, what: string): void =>
    void said.set(id, `${said.get(id) ?? ""} ${what}`)
  for (const { id, word } of line.words) add(id, word)
  for (const id of line.earned) add(id, "earned")
  for (const id of line.stopped) add(id, "stopped")
  for (const { id } of line.agreed) add(id, "agrees")
  for (const { id } of line.doubted) add(id, "in doubt")
  return said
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
  const nothing: Said = {
    ...{ words: [], earned: [], stopped: [], agreed: [], doubted: [] },
  }
  const isForward = done?.kind === "forward"
  const said = saidOf(
    done?.kind === "reading"
      ? { ...nothing, words: done.results }
      : isForward
        ? { ...done, words: [] }
        : nothing
  )
  const seen = saidOf(witness)
  const missing = new Set([
    ...witness.missing,
    ...(isForward ? done.missing.map(({ id }) => id) : []),
  ])
  for (const id of new Set([...said.keys(), ...seen.keys()])) {
    const one = candidates.get(id)
    if (one && !missing.has(id) && said.get(id) !== seen.get(id))
      one.isDisputed = true
  }
}

/** One time that days were opened, and who was told of them. */
interface Opening {
  ids: readonly string[]
  reading: ReadingLine | undefined
}

function openingsOn(
  lines: readonly JudgeLine[],
  days: readonly number[]
): Opening[] {
  const asked = new Set(days)
  return lines.flatMap((started): Opening[] => {
    if (started.kind !== "started") return []
    if (!started.days.some((day) => asked.has(day))) return []
    const reading = readingsIn(lines).find(({ of }) => of === started.at)
    const hasRead = new Set([
      ...(reading?.results.map(({ id }) => id) ?? []),
      ...lines.flatMap((line) =>
        line.kind === "refused" && line.of === started.at && line.hasRead
          ? [line.id]
          : []
      ),
    ])
    // Who was refused and read after all, by a second job or when its variable was there, has read.
    const never = new Set(
      lines.flatMap((line) =>
        line.kind === "refused" &&
        line.of === started.at &&
        !line.hasRead &&
        !hasRead.has(line.id)
          ? [line.id]
          : []
      )
    )
    return [
      {
        ids: started.ids.filter((id) => !never.has(id)),
        reading,
      },
    ]
  })
}

/**
 * How many readings the bar counts for a batch on these days, beside its own: every one before that touched
 * one of them, of whatever candidate. Fakes and plants are none of them: see `reading.ts`.
 */
export const triesOn = (
  lines: readonly JudgeLine[],
  days: readonly number[]
): number =>
  openingsOn(lines, days).reduce((sum, { ids }) => sum + ids.length, 0)

export interface Reader {
  id: string
  /** What is in doubt runs again, so it stands in nobody's way but that of its family. */
  isDoubted: boolean
}

/** The candidates whose readings saw one of these days. Whoever is of the family of one of them may not read there. */
export const readersOn = (
  lines: readonly JudgeLine[],
  days: readonly number[],
  settings: BookSettings
): Reader[] =>
  openingsOn(lines, days).flatMap(({ ids, reading }) => {
    const isDoubted =
      reading !== undefined &&
      isInDoubt(reviewOf(lines, reading.form, settings), reading)
    return ids.map((id) => ({ id, isDoubted }))
  })

/**
 * Who the days of a candidate may be at fault with: everybody in a batch of it that was put in doubt by live days, or
 * because the first reading was switched off. The days themselves may have been saved wrong or be kind by luck, so what
 * one of them has read stays shut, also after the candidate was frozen again for another judge. A doubt of its batch alone
 * comes from the checks of that batch and shuts nothing.
 */
export function shutWith(
  lines: readonly JudgeLine[],
  { doubted }: Book,
  id: string
): Set<string> {
  const replays = new Set(
    lines.flatMap((line) =>
      line.kind === "started" && line.isReplay ? [line.at] : []
    )
  )
  return new Set(
    readingsIn(lines).flatMap(({ at, of, results }) => {
      const why = doubted.get(at)
      const isShut = why === "live days" || why === "first reading off"
      return isShut && !replays.has(of) && results.some((one) => one.id === id)
        ? results.map((one) => one.id)
        : []
    })
  )
}

/** Why this candidate gets no first reading on these days, as far as the ledger says it. Null when it may. */
export function readingProblem(
  lines: readonly JudgeLine[],
  id: string,
  days: readonly number[],
  settings: BookSettings
): string | null {
  const book = bookOf(lines, settings)
  const { firstReading, candidates } = book
  const one = candidates.get(id)
  if (!one) return "It was never frozen."
  if (firstReading === "off")
    return "The first reading is off: the canary found the lab early, or more fakes passed than this judge may let through."
  const { form, openUntil, key } = one.frozen
  if (form !== settings.form)
    return "It was frozen for another judge. Freeze it again."
  if (new Set(days).size !== days.length || days.length < MIN_DAYS)
    return `A reading takes ${MIN_DAYS.toString()} different days at least.`
  if (openUntil !== null && days.some((day) => !(day >= openUntil)))
    return "One of these days was open when it was made."
  // The days of its own batch. `readings-due.ts` also leaves out what the others of that batch have read elsewhere.
  const isShut = shutWith(lines, book, id).has(id)
  for (const reader of readersOn(lines, days, settings)) {
    if (reader.id === id) {
      if (reader.isDoubted && !isShut) continue
      return "It has read one of these days."
    }
    if (candidates.get(reader.id)?.frozen.key === key)
      return "One of its family has read one of these days."
  }
  return null
}
