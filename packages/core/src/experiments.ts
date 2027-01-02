/**
 * The experiment registry: what one research experiment is, and when two are the same.
 *
 * An experiment is one question about an edge that somebody set out to answer, with its
 * hypothesis and what came of it. The registry exists so that nothing is tested twice (the
 * owner's decision of 31 December 2026, `docs/agent.md`, "The experiment registry").
 * `packages/db/src/experiments.ts` stores the rows, and the capabilities `experiments_list`,
 * `experiment_read`, `experiment_register` and `experiment_record_result` are the way in.
 *
 * Its plan (`ExperimentPlan`) is fixed with its first reading (`ExperimentReading`). Readings
 * are only ever added. `strategy/record.ts` joins an experiment to strategy versions.
 *
 * It is neither of these two, which hold rules and not questions:
 * - a trial (`TrialRecord`) is one backtest of one rule on one dataset,
 * - a candidate (`watch/candidate-list.ts`) is one rule that is judged on new markets.
 */
import { sha256 } from "./strategy/sha256"

/** The compiler keeps `packages/db/src/schema.ts` to these words, and the database refuses any other. */
export const EXPERIMENT_STATUSES = [
  "planned",
  "running",
  "done",
  "abandoned",
] as const
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number]

/** What the result says about the hypothesis. */
export const EXPERIMENT_VERDICTS = ["passes", "fails", "unclear"] as const
export type ExperimentVerdict = (typeof EXPERIMENT_VERDICTS)[number]

/** An id and a subject: lower case, with hyphens between the words, such as `fast-exit-65`. The database refuses any other. */
export const EXPERIMENT_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** What sets an experiment apart from the others on its subject, such as `{ exit: "bid<=65", delaySeconds: 1 }`. */
export type ExperimentVariation = Readonly<
  Record<string, string | number | boolean>
>

/** Which data an experiment reads. Days are in UTC, as `2026-11-30`. Null is an open end. */
export interface ExperimentData {
  source: string
  from: string | null
  to: string | null
}

/** Where the rest is. `notes` is a path in the private data repository, everything else an address. */
export interface ExperimentLinks {
  issue?: string
  pullRequests?: string[]
  notes?: string
  runs?: string[]
}

/**
 * What followed from an experiment, in one word. `what` names it, such as the id of a candidate
 * or a version like `above-98@1`. Which stored versions came out of it is said by
 * `ExperimentStrategy` with the role "produced": that is the record (ADR 0014).
 */
export const EXPERIMENT_FOLLOWED = [
  "candidate",
  "version",
  "change",
  "nothing",
] as const
export interface ExperimentFollowed {
  kind: (typeof EXPERIMENT_FOLLOWED)[number]
  what?: string
}

/**
 * Where an experiment from before the registry stood. The registry began on 31 December 2026,
 * and the record of the studies before it was brought in later. One with this mark was never
 * registered: its words were written down after its result, or with it.
 */
export interface ExperimentImport {
  /** The path in the private data repository, and the line. */
  file: string
  line: number
  /** The day of the record, in UTC. */
  date: string
  /** The id of the study that this line is one variant of. */
  partOf?: string
  /** The result rests on the weeks that are shut for agents (`packages/live/src/jobs/seal.ts`). */
  fromSealedWeeks?: boolean
}

/** Somebody asked to register the same test once more, and was refused. */
export interface ExperimentRepeat {
  ts: number
  /** The way in, like `Experiment.registeredBy`. */
  by: string
  /** The id and the title that it was to have. */
  id: string
  title: string
}

/** The three things that make two experiments the same one. Nothing else goes into the fingerprint. */
export interface ExperimentIdentity {
  /** The short, stable name of the thing under test, such as `above-98`. Experiments of one kind share it. */
  subject: string
  variation: ExperimentVariation
  data: ExperimentData
}

export const DECIDING_DIRECTIONS = ["at_least", "at_most"] as const
export type DecidingDirection = (typeof DECIDING_DIRECTIONS)[number]

/** The one number that decides, and the bar it has to reach. */
export interface DecidingNumber {
  metric: string
  unit: string
  bar: number
  /** On which side of the bar the experiment passes. The bar itself passes. */
  direction: DecidingDirection
  /** What the number is compared with, in words. Its number is the `baselineValue` of a reading. */
  baseline: string | null
}

/**
 * What was fixed before the first number was seen. Null is what nobody wrote down. The first
 * reading closes all of it, and the database refuses a change from then on. The same test on
 * new days is a new experiment with `followsId`, because the days are in the fingerprint.
 */
export interface ExperimentPlan {
  /** Why it should pay, and who pays. */
  mechanism: string | null
  /** What proves the hypothesis wrong. */
  killIf: string | null
  /** What was seen of this data or this idea before. */
  seenBefore: string | null
  /** The inputs, and how old each one is when it is used. */
  knownInputs: string | null
  testPlan: string | null
  /** How luck is told from an edge, with the number of versions that will be tried. */
  luckPlan: string | null
  /** What it is worth when it holds. */
  worth: string | null
  decides: DecidingNumber | null
  /** The experiment that this one continues. */
  followsId: string | null
  /** A UTC day, such as `2026-11-30`, before which it cannot start. */
  notBefore: string | null
  /** What has to be there first, in words. */
  waitsFor: string | null
  /** The address of the GitHub issue it came from. Where one of the old record stood is in `imported`. */
  origin: string | null
}

/** Whether a value reaches the bar. The bar itself does. */
export const reachesBar = (
  { bar, direction }: Pick<DecidingNumber, "bar" | "direction">,
  value: number
): boolean => (direction === "at_least" ? value >= bar : value <= bar)

/** The plan of an experiment that has none, such as each one from before there were plans. */
export const NO_EXPERIMENT_PLAN: Readonly<ExperimentPlan> = {
  mechanism: null,
  killIf: null,
  seenBefore: null,
  knownInputs: null,
  testPlan: null,
  luckPlan: null,
  worth: null,
  decides: null,
  followsId: null,
  notBefore: null,
  waitsFor: null,
  origin: null,
}

export const EXPERIMENT_PLAN_FIELDS = Object.keys(
  NO_EXPERIMENT_PLAN
) as readonly (keyof ExperimentPlan)[]

/** A plan after a change. What is left out or undefined stays, and null clears a field. Other keys of `changes` count for nothing. */
export function planAfter(
  plan: Readonly<ExperimentPlan>,
  changes: Partial<ExperimentPlan>
): ExperimentPlan {
  return Object.fromEntries(
    EXPERIMENT_PLAN_FIELDS.map((field) => [
      field,
      changes[field] === undefined ? plan[field] : changes[field],
    ])
  ) as unknown as ExperimentPlan
}

/** Whether two plans say the same, whatever the order of the keys in `decides`. */
export const samePlan = (
  a: Readonly<ExperimentPlan>,
  b: Readonly<ExperimentPlan>
): boolean =>
  EXPERIMENT_PLAN_FIELDS.every((field) =>
    field === "decides"
      ? sameDeciding(a.decides, b.decides)
      : a[field] === b[field]
  )

const sameDeciding = (
  a: DecidingNumber | null,
  b: DecidingNumber | null
): boolean =>
  a === null || b === null
    ? a === b
    : a.metric === b.metric &&
      a.unit === b.unit &&
      a.bar === b.bar &&
      a.direction === b.direction &&
      a.baseline === b.baseline

/** One experiment, whole. Times are epoch milliseconds. */
export interface Experiment extends ExperimentIdentity, ExperimentPlan {
  /** A slug that whoever registered it chose, such as `fast-exit-65`. */
  id: string
  title: string
  /** What was asked, in plain words. */
  question: string
  /** One sentence with a number that can turn out wrong. */
  hypothesis: string
  /** `experimentFingerprint` of the identity. An account has each one once. */
  fingerprint: string
  status: ExperimentStatus
  verdict: ExperimentVerdict | null
  /** What came out, with its numbers. */
  result: string | null
  /** How likely luck alone does as well, after all versions tried. */
  luck: string | null
  /** The result as growth of an account, in percent a day. Null where it was not measured so. */
  percentADay: number | null
  /** What came of it. Null while nobody has said so. */
  followed: ExperimentFollowed | null
  links: ExperimentLinks
  /** The way in that registered it, such as `cli`. Null from before this was written down, and for an import. */
  registeredBy: string | null
  imported: ExperimentImport | null
  /** The newest last. Null when nobody asked again. */
  repeats: ExperimentRepeat[] | null
  /** When it was registered. For an import, the day of the record. */
  createdTs: number
  updatedTs: number
}

/**
 * What a reading is for:
 * - `learn`: looks at data to form an idea, and proves nothing.
 * - `judge`: the one reading that the verdict rests on.
 * - `repeat`: the same measurement once more, to see whether it holds.
 * - `live`: measured on trades of a bot.
 */
export const READING_KINDS = ["learn", "judge", "repeat", "live"] as const
export type ReadingKind = (typeof READING_KINDS)[number]

/** `lab`: the workflow of main ran the program, from any pushed commit. `seen`: anything else, and it proves nothing. */
export const READING_PROVENANCES = ["lab", "seen"] as const
export type ReadingProvenance = (typeof READING_PROVENANCES)[number]

/** One measurement. It is only ever added. A number that was not measured is null. */
export interface ExperimentReading {
  experimentId: string
  /** Counts from 1 within the experiment, in the order in which they were added. */
  n: number
  kind: ReadingKind
  /** When it was taken, in epoch milliseconds. Earlier than `addedTs` for one that was imported. */
  ts: number
  /** When its row was added. The database sets it, so a reading with an earlier `ts` always shows. */
  addedTs: number
  /** The first and the last UTC day of the data, such as `2026-11-30`. */
  dataFrom: string | null
  dataTo: string | null
  metric: string
  unit: string
  value: number | null
  /** How far the value can be off, in the same unit. */
  margin: number | null
  baselineValue: number | null
  sampleCount: number | null
  sampleDays: number | null
  versionsTried: number | null
  /** From 0 to 1: how often luck alone does as well. */
  luckShare: number | null
  /** Whether the value reached the bar. */
  passed: boolean | null
  provenance: ReadingProvenance
  program: string | null
  commit: string | null
  runUrl: string | null
  outputSha256: string | null
  note: string | null
  /** Who wrote this reading down. Who registered the experiment is in `registeredBy`. */
  by: string
  /** The `n` of the earlier reading of the same kind that this one takes the place of. */
  corrects: number | null
}

/** The judge reading that counts: the last one of the chain of corrections. */
export const standingJudge = (
  readings: readonly ExperimentReading[]
): ExperimentReading | null =>
  readings.find(
    ({ kind, n }) =>
      kind === "judge" && !readings.some(({ corrects }) => corrects === n)
  ) ?? null

/**
 * Whether a verdict says the opposite of a judge reading. `unclear` never does: a value can
 * reach the bar and still be luck. The database has the same rule (`guard_experiment`).
 */
export const contradictsReading = (
  verdict: ExperimentVerdict | null,
  passed: boolean | null
): boolean =>
  (verdict === "passes" && passed === false) ||
  (verdict === "fails" && passed === true)

/** One step on the way to an answer. */
/** As many steps as one experiment takes. */
export const MOST_STEPS = 100

export interface ExperimentStep {
  experimentId: string
  /** Counts from 1, in the order in which they are taken. */
  n: number
  text: string
  /** A UTC day before which it cannot be taken. */
  notBefore: string | null
  doneTs: number | null
}

/** Capitals and spaces around a text are no difference between two experiments. */
const plain = (text: string): string => text.trim().toLowerCase()

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The name of what an experiment tests: SHA-256, in 64 hexadecimal digits, of its subject,
 * variation and data as JSON with the keys in order. The same content in another order of
 * keys gives the same fingerprint, and so does a text that differs only in capitals or in
 * spaces around it. What is stored keeps its capitals: only the fingerprint drops them.
 *
 * Two keys of a variation that differ only so are one key here, and which of their values
 * counts is fixed (the last by the order of the keys as written), so no order of keys
 * changes the fingerprint. `experiment_register` refuses such a variation.
 */
export function experimentFingerprint({
  subject,
  variation,
  data,
}: ExperimentIdentity): string {
  const entries = Object.entries(variation)
    .sort(([a], [b]) => byText(a, b))
    .map(([key, value]) => [
      plain(key),
      typeof value === "string" ? plain(value) : value,
    ])
    .sort(([a], [b]) => byText(String(a), String(b)))
  return sha256(
    JSON.stringify({
      data: {
        from: data.from === null ? null : plain(data.from),
        source: plain(data.source),
        to: data.to === null ? null : plain(data.to),
      },
      subject: plain(subject),
      variation: Object.fromEntries(entries) as ExperimentVariation,
    })
  )
}

/** The keys of a variation that the fingerprint cannot tell apart. Empty for a variation that is fine. */
export function sameVariationKeys(variation: ExperimentVariation): string[] {
  const keys = Object.keys(variation)
  return keys.filter((key) =>
    keys.some((other) => other !== key && plain(other) === plain(key))
  )
}

const united = (
  old: readonly string[] | undefined,
  added: readonly string[] | undefined
): string[] | undefined =>
  old || added ? [...new Set([...(old ?? []), ...(added ?? [])])] : undefined

/**
 * The links of an experiment after more were sent: a list keeps what it had and gets what
 * is new, each address once. An issue or a path that is sent takes the place of the old one.
 */
export function mergeExperimentLinks(
  old: ExperimentLinks,
  added: ExperimentLinks
): ExperimentLinks {
  const merged: ExperimentLinks = {
    issue: added.issue ?? old.issue,
    pullRequests: united(old.pullRequests, added.pullRequests),
    notes: added.notes ?? old.notes,
    runs: united(old.runs, added.runs),
  }
  // Nothing is stored for a link that is not there: JSON has no `undefined`.
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined)
  )
}

/** What a change of how an experiment stands may hold. A field that is left out keeps its value. */
export interface ExperimentStanding {
  status: ExperimentStatus
  verdict?: ExperimentVerdict
  result?: string
  luck?: string
  percentADay?: number
  followed?: ExperimentFollowed
  links?: ExperimentLinks
}

export type ExperimentPart = "verdict" | "result"

/**
 * An experiment after a change of how it stands. `missing` names what an experiment that is
 * done still lacks: it needs a verdict and a result, or nobody learns from it.
 */
export function experimentAfter(
  experiment: Experiment,
  {
    status,
    verdict,
    result,
    luck,
    percentADay,
    followed,
    links,
  }: ExperimentStanding,
  now: number
):
  | { ok: true; experiment: Experiment }
  | { ok: false; missing: ExperimentPart[] } {
  const next: Experiment = {
    ...experiment,
    status,
    verdict: verdict ?? experiment.verdict,
    result: result ?? experiment.result,
    luck: luck ?? experiment.luck,
    percentADay: percentADay ?? experiment.percentADay,
    followed: followed ?? experiment.followed,
    links: mergeExperimentLinks(experiment.links, links ?? {}),
    updatedTs: now,
  }
  const missing: ExperimentPart[] =
    status === "done"
      ? (["verdict", "result"] as const).filter((part) => next[part] === null)
      : []
  return missing.length > 0
    ? { ok: false, missing }
    : { ok: true, experiment: next }
}
