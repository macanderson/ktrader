/**
 * Every experiment of a person in the few words that the overview of the Lab is worked out
 * from (`labOverview` in `@ktrader/core/lab-overview`), with the reading that judged it and its
 * next step. It is for the server: it has hundreds of rows, and a reader may not know all of them.
 *
 * A database from before migration 0017 has no plans, readings or steps, and then each of them
 * is null. One from before 0016 answers `NO_EXPERIMENT_REGISTRY`.
 */
import {
  type ExperimentReading,
  type ExperimentStep,
  standingJudge,
} from "@ktrader/core/experiments"
import type { LabExperiment } from "@ktrader/core/lab-overview"
import {
  and,
  asc,
  eq,
  getTableColumns,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm"

import type { Db } from "./client"
import { type NoExperimentRegistry, orNoRegistry } from "./experiments"
import { unlessMissing } from "./refusals"
import { omit } from "./rows"
import { experimentReadings, experiments, experimentSteps } from "./schema"
import type { Viewer } from "./viewer"

const { result: RESULT } = experiments
const BLANKS = " \n\r\t"

/** Only the beginning of a result: its first line is what is shown, and whole they are megabytes. */
const COLUMNS = {
  id: experiments.id,
  title: experiments.title,
  subject: experiments.subject,
  status: experiments.status,
  verdict: experiments.verdict,
  result: sql<string | null>`left(ltrim(${RESULT}, ${BLANKS}), 300)`,
  luck: experiments.luck,
  percentADay: experiments.percentADay,
  followed: experiments.followed,
  data: experiments.data,
  imported: experiments.imported,
  createdTs: experiments.createdTs,
  updatedTs: experiments.updatedTs,
}

type PlanColumns = Record<"notBefore" | "waitsFor", SQL<string | null>>
const PLAN_COLUMNS: PlanColumns = {
  notBefore: sql`${experiments.notBefore}::text`,
  waitsFor: sql`${experiments.waitsFor}`,
}
/** Before migration 0017 a query that names one of them fails. */
const NO_PLAN_COLUMNS: PlanColumns = {
  notBefore: sql`null::text`,
  waitsFor: sql`null::text`,
}

const experimentsOf = (
  db: Db,
  { userId }: Viewer,
  plan: PlanColumns
): Promise<LabExperiment[]> =>
  db
    .select({ ...COLUMNS, ...plan })
    .from(experiments)
    .where(eq(experiments.userId, userId))
    .orderBy(asc(experiments.id))
    .then((rows) => rows)

export interface LabRecord {
  experiment: LabExperiment
  /** The judge reading that counts. */
  judge: ExperimentReading | null
  /** The first step that is not done. */
  nextStep: ExperimentStep | null
}

const judgesOf = (db: Db, { userId }: Viewer): Promise<ExperimentReading[]> =>
  db
    .select(omit(getTableColumns(experimentReadings), "userId", "accountId"))
    .from(experimentReadings)
    .where(
      and(
        eq(experimentReadings.userId, userId),
        eq(experimentReadings.kind, "judge")
      )
    )
    .orderBy(asc(experimentReadings.experimentId), asc(experimentReadings.n))
    .then((rows) => rows)

const nextStepsOf = (db: Db, { userId }: Viewer): Promise<ExperimentStep[]> =>
  db
    .selectDistinctOn(
      [experimentSteps.experimentId],
      omit(getTableColumns(experimentSteps), "userId", "accountId")
    )
    .from(experimentSteps)
    .where(
      and(eq(experimentSteps.userId, userId), isNull(experimentSteps.doneTs))
    )
    .orderBy(asc(experimentSteps.experimentId), asc(experimentSteps.n))
    .then((rows) => rows)

export const listLabRecords = (
  db: Db,
  viewer: Viewer
): Promise<LabRecord[] | NoExperimentRegistry> =>
  orNoRegistry(
    (async (): Promise<LabRecord[]> => {
      const [planned, judges, steps] = await Promise.all([
        unlessMissing(experimentsOf(db, viewer, PLAN_COLUMNS), "none"),
        unlessMissing(judgesOf(db, viewer), "none"),
        unlessMissing(nextStepsOf(db, viewer), "none"),
      ])
      const rows =
        planned === "none"
          ? await experimentsOf(db, viewer, NO_PLAN_COLUMNS)
          : planned
      const judging = new Map<string, ExperimentReading[]>()
      if (judges !== "none")
        for (const one of judges)
          judging.set(one.experimentId, [
            ...(judging.get(one.experimentId) ?? []),
            one,
          ])
      const next = new Map(
        steps === "none" ? [] : steps.map((one) => [one.experimentId, one])
      )
      return rows.map((experiment) => ({
        experiment,
        judge: standingJudge(judging.get(experiment.id) ?? []),
        nextStep: next.get(experiment.id) ?? null,
      }))
    })()
  )
