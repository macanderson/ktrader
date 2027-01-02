/**
 * A strategy as its record in Postgres holds it: why somebody believes in it, its versions,
 * and the experiments that speak for or against each of them.
 *
 * `packages/db/src/strategies.ts` stores the rows. `version.ts` says what a version is, and
 * `body.ts` what it trades. No result is in here: results are joined by `contentHash`.
 */
import type { RuleProblem } from "../rules/schema"
import { parseBody, type StrategyBody } from "./body"
import { firstVersion, nextVersion, type StrategyVersion } from "./version"

export interface Strategy {
  /** Lower case with hyphens, such as `above-98` (`EXPERIMENT_SLUG`). An account has each one once. */
  id: string
  name: string
  /** What it bets on. */
  thesis: string
  /** Who loses what it earns. Null when nobody has said. */
  payer: string | null
  contractTypeId: string
  /** The experiment that it came from. */
  originExperimentId: string | null
  createdTs: number
  /** Set once, together with the reason. */
  retiredTs: number | null
  retiredWhy: string | null
}

/** One version, whole. Only its two dates are ever set later, each of them once. */
export interface StrategyVersionRecord extends StrategyVersion {
  body: StrategyBody
  /** What sets this version apart, in a few words. */
  name: string
  note: string
  /** The version that this one was made from, which can be one of another strategy. */
  parentVersionId: string | null
  /** Who made it. */
  by: string
}

/** A stored version whose body no code of today can read, and why. It trades nowhere. */
export interface UnreadableVersion extends Omit<StrategyVersionRecord, "body"> {
  problems: RuleProblem[]
}

/** A strategy with its versions, oldest first. */
export interface StrategyRecord extends Strategy {
  versions: StrategyVersionRecord[]
  unreadable: UnreadableVersion[]
}

/**
 * What an experiment has to do with a version. The links are the record of it, and
 * `Experiment.followed` is the word of whoever wrote down the result (ADR 0014).
 */
export const EXPERIMENT_STRATEGY_ROLES = [
  "tests",
  "produced",
  "argues_against",
] as const
export type ExperimentStrategyRole = (typeof EXPERIMENT_STRATEGY_ROLES)[number]

export interface ExperimentStrategy {
  experimentId: string
  versionId: string
  role: ExperimentStrategyRole
}

/** What somebody says of a new version. The rest follows from it and from the version before. */
export interface VersionWish extends Pick<
  StrategyVersionRecord,
  "name" | "note" | "parentVersionId" | "by"
> {
  /** Checked with `parseBody`, field by field. */
  body: unknown
}

export type VersionMade =
  | { ok: true; version: StrategyVersionRecord }
  | { ok: false; problems: RuleProblem[] }

/**
 * The next version of a strategy, not published yet. `previous` is its newest one, or null
 * for the first. That no other version of the account has the same hash is for the store.
 */
export function versionRecord(
  { id, contractTypeId }: Pick<Strategy, "id" | "contractTypeId">,
  previous: StrategyVersion | null,
  { body: input, name, note, parentVersionId, by }: VersionWish
): VersionMade {
  const parsed = parseBody(input)
  if (!parsed.ok) return parsed
  const { body } = parsed
  if (body.contractTypeId !== contractTypeId)
    return bad(
      "contractTypeId",
      `This strategy trades ${contractTypeId}. One for ${body.contractTypeId} is a strategy of its own.`
    )
  const told = { body, name, note, parentVersionId, by }
  if (previous === null)
    return { ok: true, version: { ...firstVersion(id, body), ...told } }
  const next = nextVersion(previous, body)
  return next.ok
    ? { ok: true, version: { ...next.version, ...told } }
    : bad("", next.problem)
}

const bad = (field: string, message: string): VersionMade => ({
  ok: false,
  problems: [{ field, message }],
})
