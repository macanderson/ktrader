/**
 * The experiment registry: what one research experiment is, and when two are the same.
 *
 * An experiment is one question about an edge that somebody set out to answer, with its
 * hypothesis and what came of it. The registry exists so that nothing is tested twice (the
 * owner's decision of 31 December 2026, `docs/agent.md`, "The experiment registry").
 * `packages/db/src/experiments.ts` stores the rows, and the capabilities `experiments_list`,
 * `experiment_read`, `experiment_register` and `experiment_record_result` are the way in.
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

/** What followed from an experiment. `what` names it, such as the id of a candidate or a version like `above-98@1`. */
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

/** One experiment, whole. Times are epoch milliseconds. */
export interface Experiment extends ExperimentIdentity {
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
  repeats: readonly ExperimentRepeat[] | null
  /** When it was registered. For an import, the day of the record. */
  createdTs: number
  updatedTs: number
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
