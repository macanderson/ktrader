/**
 * The state of the research at a glance: what held up and is not used yet, what runs or waits,
 * the newest results, and how many questions each subject has had. The Results page of the Lab
 * (`/lab`) and the capability `lab_overview` both answer with `labOverview`, so a person and an
 * agent read the same numbers.
 *
 * - **A question is one experiment.** A line of the old record that is one variant of a study
 *   (`partOf`) is none: of many variants one always looks good, so the study speaks for them.
 *   `lines` counts them.
 * - **The strongest evidence comes first** (`byEvidence`), and never the largest growth: among
 *   many results the largest one is most often luck. Only a share of luck in numbers is compared.
 *   One that is told in words is shown and never parsed.
 * - **A result that is withheld from the reader** (`isWithheld`) has a count of its own and is
 *   in no group that would tell its verdict. What this answers about it depends on nothing
 *   that is withheld.
 */
import type {
  Experiment,
  ExperimentReading,
  ExperimentStep,
} from "./experiments"

const DAY = 24 * 60 * 60_000

/** What the overview needs of an experiment. Of its long texts only `result`, whose beginning is enough. */
export type LabExperiment = Pick<
  Experiment,
  | "id"
  | "title"
  | "subject"
  | "status"
  | "verdict"
  | "result"
  | "luck"
  | "percentADay"
  | "followed"
  | "data"
  | "imported"
  | "createdTs"
  | "updatedTs"
  | "notBefore"
  | "waitsFor"
>

/** An experiment with what hangs off it, as its reader may see it. */
export interface LabRow {
  experiment: LabExperiment
  /** The judge reading that counts (`standingJudge`). */
  judge: ExperimentReading | null
  /** The first step that is not done. */
  nextStep: ExperimentStep | null
  /** Its result is kept from the reader, so an empty field says nothing. */
  isWithheld: boolean
}

/**
 * How much a result can be trusted, the most first:
 * - `measured`: the lab ran a program from main, and its reading judged.
 * - `registered`: its words were written down before its result.
 * - `old_record`: it is from before the registry, so nobody knows what was written first.
 */
export const LAB_EVIDENCE = ["measured", "registered", "old_record"] as const
export type LabEvidence = (typeof LAB_EVIDENCE)[number]

/** An experiment that is done. */
export interface LabResult {
  id: string
  title: string
  subject: string
  /** Null only for one that is withheld. */
  verdict: Experiment["verdict"]
  isWithheld: boolean
  /** The first line of its result. Null for one that is withheld. */
  finding: string | null
  /** Its growth in percent a day. Null where it was not measured so. */
  percentADay: number | null
  /** From 0 to 1: how often luck alone does as well. Null where no reading says it. */
  luckShare: number | null
  /** The same in the words of whoever wrote the result down. The order does not compare it. */
  luck: string | null
  versionsTried: number | null
  /** The days that were measured, or else the span from the first day of its data to the last. */
  days: number | null
  followed: Experiment["followed"]
  evidence: LabEvidence
  /** The reading that judged was not taken by the lab, and so proves nothing. */
  isSeen: boolean
  /** When it was judged, or else when it was last changed. For one of the old record, its day. */
  ts: number
}

/**
 * How an experiment without an answer stands, the most urgent first:
 * - `decide`: its judge reading is there, and nobody has written down a verdict.
 * - `owner`: the same, and what the reading found is withheld from the reader, who therefore
 *   cannot write the verdict down. The owner can.
 * - `running`: its study has begun.
 * - `waiting`: it cannot begin before a day, or something else has to be there first.
 * - `ready`: it is registered, and nothing holds it up.
 */
export const LAB_OPEN_STATES = [
  "decide",
  "owner",
  "running",
  "waiting",
  "ready",
] as const
export type LabOpenState = (typeof LAB_OPEN_STATES)[number]

/** An experiment that has no answer yet. */
export interface LabOpen {
  id: string
  title: string
  subject: string
  state: LabOpenState
  /**
   * A UTC day, and what it is: the day before which it cannot begin (`start`), before which its
   * next step cannot be taken (`step`), or the last one of its data (`data`). Null when nobody
   * wrote one down, and for one that can begin.
   */
  until: {
    day: string
    what: "start" | "step" | "data"
    /** The day has passed, and the experiment runs still. Never so for a `start`. */
    isOver: boolean
  } | null
  waitsFor: string | null
}

/** Questions by how they ended. `tried` is the sum of the four after it. */
export interface LabCounts {
  tried: number
  heldUp: number
  failed: number
  cannotTell: number
  /** Done, and its verdict is withheld from the reader. */
  withheld: number
  /** Registered or running. */
  open: number
  abandoned: number
}

/** The first ones of a group, and how many there are in all. */
export interface LabGroup<T> {
  all: number
  first: T[]
}

export interface LabOverview {
  /** Over every subject. */
  counts: LabCounts
  /** Lines of old studies, which are no questions of their own. */
  lines: number
  /**
   * It held up, and nobody has written down that a candidate, a version or a change came of it.
   * One that is in use without such a note is here too. The strongest evidence first.
   */
  unused: LabGroup<LabResult>
  /** What has no answer yet: first what is overdue, then in the order of `LAB_OPEN_STATES`. What ends first comes first. */
  open: LabGroup<LabOpen>
  /** Every kind of result, the newest first. */
  newest: LabGroup<LabResult>
  /** The subject with the most answers first. */
  subjects: LabGroup<LabCounts & { subject: string }>
}

/** As many subjects for each experiment of a group: a subject takes little room. */
const SUBJECTS_TO_ONE = 2

const IS_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The days from the first to the last, both of them counted. Null for an open end. */
export function daysBetween(
  from: string | null,
  to: string | null
): number | null {
  if (!IS_DAY.test(from ?? "") || !IS_DAY.test(to ?? "")) return null
  const days = (Date.parse(to ?? "") - Date.parse(from ?? "")) / DAY + 1
  return days >= 1 ? days : null
}

const evidenceOf = ({ experiment, judge }: LabRow): LabEvidence =>
  experiment.imported !== null
    ? "old_record"
    : judge?.provenance === "lab"
      ? "measured"
      : "registered"

const firstLineOf = (text: string | null): string | null =>
  text
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? null

function resultOf(row: LabRow): LabResult {
  const { experiment: one, judge, isWithheld } = row
  return {
    id: one.id,
    title: one.title,
    subject: one.subject,
    verdict: one.verdict,
    isWithheld,
    finding: isWithheld ? null : firstLineOf(one.result),
    percentADay: one.percentADay,
    luckShare: judge?.luckShare ?? null,
    luck: one.luck,
    versionsTried: judge?.versionsTried ?? null,
    days: judge?.sampleDays ?? daysBetween(one.data.from, one.data.to),
    followed: one.followed,
    evidence: evidenceOf(row),
    isSeen: judge?.provenance === "seen",
    ts: judge?.ts ?? (one.imported === null ? one.updatedTs : one.createdTs),
  }
}

function openOf(
  { experiment: one, judge, nextStep, isWithheld }: LabRow,
  today: string
): LabOpen {
  const { id, title, subject, notBefore, waitsFor } = one
  const dayOf = (
    day: string | null | undefined,
    what: "step" | "data"
  ): LabOpen["until"] =>
    day != null && IS_DAY.test(day) ? { day, what, isOver: day < today } : null
  const told = { id, title, subject, waitsFor }
  if (judge !== null)
    return { ...told, state: isWithheld ? "owner" : "decide", until: null }
  if (one.status === "running")
    return {
      ...told,
      state: "running",
      until: dayOf(nextStep?.notBefore, "step") ?? dayOf(one.data.to, "data"),
    }
  // On the day itself it can begin.
  const start: LabOpen["until"] =
    notBefore !== null && IS_DAY.test(notBefore) && notBefore > today
      ? { day: notBefore, what: "start", isOver: false }
      : null
  return {
    ...told,
    state: start === null && waitsFor === null ? "ready" : "waiting",
    until: start,
  }
}

/** Nothing comes last, whichever way the rest is ordered. */
const nullLast = <T>(
  a: T | null,
  b: T | null,
  compare: (a: T, b: T) => number
): number =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : compare(a, b)

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const byNewest = (a: LabResult, b: LabResult): number =>
  b.ts - a.ts || byText(a.id, b.id)

/**
 * The strongest evidence first: how the result came about, then how rarely luck alone does as
 * well, then the days of data, then the newest. The size of the growth plays no part. A reading
 * that proves nothing (`isSeen`) stands below every other of its class, and so does its share of
 * luck. Among the others, one without a share stands below each one that has it.
 */
const byEvidence = (a: LabResult, b: LabResult): number =>
  LAB_EVIDENCE.indexOf(a.evidence) - LAB_EVIDENCE.indexOf(b.evidence) ||
  Number(a.isSeen) - Number(b.isSeen) ||
  nullLast(a.luckShare, b.luckShare, (one, other) => one - other) ||
  nullLast(a.days, b.days, (one, other) => other - one) ||
  byNewest(a, b)

const byUrgency = (a: LabOpen, b: LabOpen): number =>
  Number(b.until?.isOver ?? false) - Number(a.until?.isOver ?? false) ||
  LAB_OPEN_STATES.indexOf(a.state) - LAB_OPEN_STATES.indexOf(b.state) ||
  nullLast(a.until?.day ?? null, b.until?.day ?? null, byText) ||
  byText(a.id, b.id)

function countsOf(rows: readonly LabRow[]): LabCounts {
  const count = (fits: (row: LabRow) => boolean): number =>
    rows.filter(fits).length
  const done = rows.filter(({ experiment }) => experiment.status === "done")
  const told = done.filter(({ isWithheld }) => !isWithheld)
  const ended = (verdict: Experiment["verdict"]): number =>
    told.filter(({ experiment }) => experiment.verdict === verdict).length
  return {
    tried: done.length,
    heldUp: ended("passes"),
    failed: ended("fails"),
    cannotTell: ended("unclear"),
    withheld: done.length - told.length,
    open: count(
      ({ experiment: { status } }) =>
        status === "planned" || status === "running"
    ),
    abandoned: count(({ experiment }) => experiment.status === "abandoned"),
  }
}

const isUnused = ({ verdict, isWithheld, followed }: LabResult): boolean =>
  !isWithheld &&
  verdict === "passes" &&
  (followed === null || followed.kind === "nothing")

export interface OverviewAsked {
  now: number
  /** How many experiments of each group are told. The counts are always of all. */
  most: number
  /** Every experiment of `unused` is told, however many there are. */
  isUnusedWhole?: boolean
}

export function labOverview(
  rows: readonly LabRow[],
  { now, most, isUnusedWhole = false }: OverviewAsked
): LabOverview {
  const today = new Date(now).toISOString().slice(0, 10)
  const firstOf = <T>(
    all: readonly T[],
    compare: (a: T, b: T) => number,
    size = most
  ): LabGroup<T> => ({
    all: all.length,
    first: [...all].sort(compare).slice(0, size),
  })
  const questions = rows.filter(
    ({ experiment }) => experiment.imported?.partOf === undefined
  )
  const results = questions
    .filter(({ experiment }) => experiment.status === "done")
    .map(resultOf)
  const names = new Set(questions.map(({ experiment }) => experiment.subject))
  return {
    counts: countsOf(questions),
    lines: rows.length - questions.length,
    unused: firstOf(
      results.filter(isUnused),
      byEvidence,
      isUnusedWhole ? results.length : most
    ),
    open: firstOf(
      questions
        .filter(
          ({ experiment: { status } }) =>
            status === "planned" || status === "running"
        )
        .map((row) => openOf(row, today)),
      byUrgency
    ),
    newest: firstOf(results, byNewest),
    subjects: firstOf(
      [...names].map((subject) => ({
        subject,
        ...countsOf(
          questions.filter(({ experiment }) => experiment.subject === subject)
        ),
      })),
      (a, b) => b.tried - a.tried || byText(a.subject, b.subject),
      SUBJECTS_TO_ONE * most
    ),
  }
}
