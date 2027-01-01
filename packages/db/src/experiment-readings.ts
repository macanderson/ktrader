/**
 * The readings of an experiment in Postgres. A reading is only ever added: one that was
 * wrong gets another one of its kind that corrects it. The first one fixes the plan
 * (`reviseExperimentPlan` in `experiments.ts`).
 *
 * What is refused here the database refuses too, for every login (migration 0017). Here it
 * gets a name that a caller can act on.
 */
import {
  contradictsReading,
  type ExperimentReading,
  type ExperimentVerdict,
  standingJudge,
} from "@ktrader/core/experiments"
import { and, asc, eq, getTableColumns } from "drizzle-orm"

import type { Db } from "./client"
import {
  NO_EXPERIMENT_REGISTRY,
  type NoExperimentRegistry,
} from "./experiments"
import { ruleBrokenBy, unlessMissing } from "./refusals"
import { accountOf } from "./row-owner"
import { omit } from "./rows"
import { experimentReadings, experiments } from "./schema"
import type { Viewer } from "./viewer"

const COLUMNS = omit(getTableColumns(experimentReadings), "userId", "accountId")

const readingsOf = (
  db: Db,
  { userId }: Viewer,
  experimentId: string
): Promise<ExperimentReading[]> =>
  db
    .select(COLUMNS)
    .from(experimentReadings)
    .where(
      and(
        eq(experimentReadings.userId, userId),
        eq(experimentReadings.experimentId, experimentId)
      )
    )
    .orderBy(asc(experimentReadings.n))
    .then((rows) => rows)

/** Every reading of an experiment, the first one first. None for an experiment that is not there. */
export const listReadings = (
  db: Db,
  viewer: Viewer,
  experimentId: string
): Promise<ExperimentReading[] | NoExperimentRegistry> =>
  unlessMissing(readingsOf(db, viewer, experimentId), NO_EXPERIMENT_REGISTRY)

/** A reading that somebody wants to add. Its number is given to it. */
export interface ReadingWish extends Omit<
  ExperimentReading,
  "n" | "ts" | "addedTs"
> {
  /**
   * When it was taken. Only for the import of readings from before this store: left out, it
   * is now. `addedTs` shows when it came in all the same.
   */
  ts?: number
}

export type ReadingAdded =
  | { added: true; reading: ExperimentReading }
  | { added: false; problem: "no_experiment" }
  /** Its `ts` is later than now. */
  | { added: false; problem: "in_future" }
  /** This run has this metric, kind and days already with the same numbers, so it was sent twice. */
  | { added: false; problem: "repeated"; reading: ExperimentReading }
  /** The same, but with other numbers. One of the two is wrong, so send it with `corrects`. */
  | { added: false; problem: "differs"; reading: ExperimentReading }
  /** `dataTo` is before `dataFrom`, or `luckShare` is not from 0 to 1. */
  | { added: false; problem: "days_reversed" | "bad_luck_share" }
  /**
   * A judge reading, the experiment names the last day of its data, and `dataTo` is later or
   * null. A test on other days is a new experiment with `followsId`.
   */
  | { added: false; problem: "outside_data" }
  /** There is a judge reading. Another one has to name it in `corrects`. */
  | { added: false; problem: "judged_already"; reading: ExperimentReading }
  /** `corrects` names no reading of this kind, or one that was corrected already. */
  | { added: false; problem: "corrects_nothing" }
  /** The experiment is done, with the opposite verdict. Set it back to running first. */
  | {
      added: false
      problem: "contradicts_verdict"
      verdict: ExperimentVerdict | null
    }

export type ReadingProblem = Extract<ReadingAdded, { added: false }>["problem"]

/** What makes two readings of one run the same measurement. */
const SAME_MEASUREMENT = [
  "runUrl",
  "metric",
  "kind",
  "corrects",
  "dataFrom",
  "dataTo",
] as const
/** What one measurement has one of. */
const MEASURED = [
  "unit",
  "value",
  "margin",
  "baselineValue",
  "sampleCount",
  "sampleDays",
  "versionsTried",
  "luckShare",
  "passed",
  "outputSha256",
] as const

const agree = (
  a: Readonly<ReadingWish>,
  b: Readonly<ReadingWish>,
  fields: readonly (keyof ReadingWish)[]
): boolean => fields.every((field) => a[field] === b[field])

/** The checks of the database that a wish can break, and what each one means to a caller. */
const PROBLEM_OF: Readonly<
  Record<string, "days_reversed" | "bad_luck_share" | "outside_data">
> = {
  experiment_readings_days: "days_reversed",
  experiment_readings_luck_share: "bad_luck_share",
  experiment_readings_within_data: "outside_data",
}

/**
 * Adds a reading. The same one sent twice is added once (`SAME_MEASUREMENT`), so whoever got
 * no answer may send it again. With other numbers it is refused and not taken for the same.
 */
export const addReading = (
  db: Db,
  viewer: Viewer,
  wish: ReadingWish,
  now: number
): Promise<ReadingAdded | NoExperimentRegistry> =>
  unlessMissing(
    db
      .transaction(async (tx): Promise<ReadingAdded> => {
        const [about] = await tx
          .select({ status: experiments.status, verdict: experiments.verdict })
          .from(experiments)
          .where(
            and(
              eq(experiments.userId, viewer.userId),
              eq(experiments.id, wish.experimentId)
            )
          )
          // Two readings at the same moment take turns, so each gets a number of its own.
          .for("update")
        if (!about) return { added: false, problem: "no_experiment" }
        const { ts = now } = wish
        if (ts > now) return { added: false, problem: "in_future" }
        const before = await readingsOf(tx, viewer, wish.experimentId)
        const same = before.find(
          (one) => one.runUrl !== null && agree(one, wish, SAME_MEASUREMENT)
        )
        if (same)
          return {
            added: false,
            problem: agree(same, wish, MEASURED) ? "repeated" : "differs",
            reading: same,
          }
        const judge = standingJudge(before)
        if (wish.kind === "judge" && wish.corrects === null && judge)
          return { added: false, problem: "judged_already", reading: judge }
        if (
          wish.corrects !== null &&
          (!before.some(
            ({ n, kind }) => n === wish.corrects && kind === wish.kind
          ) ||
            before.some(({ corrects }) => corrects === wish.corrects))
        )
          return { added: false, problem: "corrects_nothing" }
        if (
          wish.kind === "judge" &&
          about.status === "done" &&
          contradictsReading(about.verdict, wish.passed)
        )
          return {
            added: false,
            problem: "contradicts_verdict",
            verdict: about.verdict,
          }
        const [reading] = await tx
          .insert(experimentReadings)
          .values({
            ...wish,
            n: (before.at(-1)?.n ?? 0) + 1,
            ts,
            userId: viewer.userId,
            accountId: accountOf(viewer),
          })
          .returning(COLUMNS)
        if (!reading)
          throw new Error(`The reading of ${wish.experimentId} was not added.`)
        return { added: true, reading }
      })
      .catch((error: unknown): ReadingAdded => {
        const problem = PROBLEM_OF[ruleBrokenBy(error) ?? ""]
        if (problem) return { added: false, problem }
        throw error
      }),
    NO_EXPERIMENT_REGISTRY
  )
