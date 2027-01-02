/**
 * Everything the Lab page shows: the score lines from Postgres, and from file storage the nightly
 * learner's weights and how our odds did against Kalshi's price by slice. A store that is missing or does not
 * answer leaves its part out and says so in `problems`.
 */
import type { ScoreLine } from "@ktrader/core"
import { loadScores, loadWeights } from "@ktrader/live/jobs/readers"
import type { Scores, Weights } from "@ktrader/live/jobs/readers"
import { heldBack } from "@ktrader/live/jobs/seal"
import { readSkill, type SkillRead } from "@ktrader/live/odds-skill"

import { type Permanent, quarterOf, type Sources } from "../journal/sources"
import type { HeldBack } from "@/lib/records"

export interface LabRead {
  /** One line for every source of odds. Null until results are in. */
  scores: ScoreLine[] | null
  /** One entry for every series that something was learned about. */
  weights: Weights[]
  /** How our odds did against Kalshi's price, whole and by slice. It never has a sealed market. Null when it could not be read. */
  skill: SkillRead | null
  held: HeldBack | null
  /** What could not be read, and what to do about it. */
  problems: string[]
  /** Where file storage keeps its documents. `memory` forgets them. */
  storage: Sources["store"]["kind"]
}

export const SCORES_PROBLEM =
  "The permanent journal did not answer, so the scores are missing. Load the page again in a minute. If it stays like this, check the database of this deployment."
export const WEIGHTS_PROBLEM =
  "File storage did not answer, so what ktrader has learned is missing. Load the page again in a minute."
export const SKILL_PROBLEM =
  "File storage did not answer, so the score of ktrader's odds by part is missing. Load the page again in a minute."

/** What Postgres is asked for. `quarter` is its clock: see `quarterOf`. */
export type ReadScores = (quarter: number) => Promise<Scores | null>

/** Straight from Postgres. Null when no database is connected. */
export async function scoresFromDatabase(
  { openDb, store, caller }: Permanent,
  quarter: number
): Promise<Scores | null> {
  const db = await openDb()
  return db ? loadScores(db, store, quarter, caller) : null
}

export async function readLab(
  sources: Sources,
  fromDatabase: ReadScores = (quarter) => scoresFromDatabase(sources, quarter)
): Promise<LabRead> {
  const { now, store, caller } = sources
  const problems: string[] = []
  const [scores, weights, skill] = await Promise.all([
    fromDatabase(quarterOf(now)).catch(() => {
      problems.push(SCORES_PROBLEM)
      return null
    }),
    loadWeights(store, now, caller).catch(() => {
      problems.push(WEIGHTS_PROBLEM)
      return []
    }),
    readSkill(store, now).catch(() => {
      problems.push(SKILL_PROBLEM)
      return null
    }),
  ])
  return {
    scores: scores?.scores ?? null,
    weights,
    skill,
    held: heldBack(now),
    problems,
    storage: store.kind,
  }
}
