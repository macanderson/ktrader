/**
 * The steps of an experiment in Postgres: what is done on the way to its answer, in order.
 * They are a list that is written again as a whole, but a step that is done stays.
 */
import type { ExperimentStep } from "@ktrader/core/experiments"
import { and, asc, eq, getTableColumns } from "drizzle-orm"

import type { Db } from "./client"
import {
  NO_EXPERIMENT_REGISTRY,
  type NoExperimentRegistry,
} from "./experiments"
import { unlessMissing } from "./refusals"
import { accountOf } from "./row-owner"
import { omit } from "./rows"
import { experiments, experimentSteps } from "./schema"
import type { Viewer } from "./viewer"

const COLUMNS = omit(getTableColumns(experimentSteps), "userId", "accountId")

const ofExperiment = ({ userId }: Viewer, experimentId: string) =>
  and(
    eq(experimentSteps.userId, userId),
    eq(experimentSteps.experimentId, experimentId)
  )

const stepsOf = (
  db: Db,
  viewer: Viewer,
  experimentId: string
): Promise<ExperimentStep[]> =>
  db
    .select(COLUMNS)
    .from(experimentSteps)
    .where(ofExperiment(viewer, experimentId))
    .orderBy(asc(experimentSteps.n))
    .then((rows) => rows)

/** Whoever changes the steps of an experiment waits here for everybody else who does. False when it is not there. */
const lockExperiment = async (
  tx: Db,
  { userId }: Viewer,
  id: string
): Promise<boolean> =>
  (
    await tx
      .select({ id: experiments.id })
      .from(experiments)
      .where(and(eq(experiments.userId, userId), eq(experiments.id, id)))
      .for("update")
  ).length > 0

/** Every step of an experiment in order. None for an experiment that is not there. */
export const listSteps = (
  db: Db,
  viewer: Viewer,
  experimentId: string
): Promise<ExperimentStep[] | NoExperimentRegistry> =>
  unlessMissing(stepsOf(db, viewer, experimentId), NO_EXPERIMENT_REGISTRY)

export interface StepWish {
  text: string
  notBefore?: string | null
}

export type StepsSet =
  | { set: true; steps: ExperimentStep[] }
  | { set: false; problem: "no_experiment" }
  /** These are done and not in the new list. */
  | { set: false; problem: "drops_done"; steps: ExperimentStep[] }

/**
 * Makes `wishes` the steps of an experiment, numbered from 1 in their order. A step with the
 * same text as one that is done stays done.
 */
export const setSteps = (
  db: Db,
  viewer: Viewer,
  experimentId: string,
  wishes: readonly StepWish[]
): Promise<StepsSet | NoExperimentRegistry> =>
  unlessMissing(
    db.transaction(async (tx): Promise<StepsSet> => {
      // Two lists at the same moment take turns, and the later one wins whole.
      if (!(await lockExperiment(tx, viewer, experimentId)))
        return { set: false, problem: "no_experiment" }
      const done = (await stepsOf(tx, viewer, experimentId)).filter(
        ({ doneTs }) => doneTs !== null
      )
      const steps = wishes.map(
        ({ text, notBefore = null }, index): ExperimentStep => {
          const at = done.findIndex((step) => step.text === text)
          // Each done step stands for one step of the new list, also when two have one text.
          const [before] = at < 0 ? [] : done.splice(at, 1)
          return {
            experimentId,
            n: index + 1,
            text,
            notBefore,
            doneTs: before?.doneTs ?? null,
          }
        }
      )
      if (done.length > 0)
        return { set: false, problem: "drops_done", steps: done }
      await tx.delete(experimentSteps).where(ofExperiment(viewer, experimentId))
      if (steps.length > 0)
        await tx.insert(experimentSteps).values(
          steps.map((step) => ({
            ...step,
            userId: viewer.userId,
            accountId: accountOf(viewer),
          }))
        )
      return { set: true, steps }
    }),
    NO_EXPERIMENT_REGISTRY
  )

export type StepFinished =
  | { finished: true; step: ExperimentStep }
  | { finished: false; problem: "no_step" }
  /** Its `doneTs` is later than now. */
  | { finished: false; problem: "in_future" }

/**
 * Marks a step as done. One that is done already keeps the time it has. `doneTs` is only for
 * the import of steps that were done before this store was there: left out, it is now.
 */
export const finishStep = (
  db: Db,
  viewer: Viewer,
  experimentId: string,
  n: number,
  now: number,
  doneTs: number = now
): Promise<StepFinished | NoExperimentRegistry> =>
  unlessMissing(
    db.transaction(async (tx): Promise<StepFinished> => {
      if (doneTs > now) return { finished: false, problem: "in_future" }
      // It waits for a new list (`setSteps`), which takes the rows away and writes them again.
      await lockExperiment(tx, viewer, experimentId)
      const which = and(
        ofExperiment(viewer, experimentId),
        eq(experimentSteps.n, n)
      )
      const [step] = await tx.select(COLUMNS).from(experimentSteps).where(which)
      if (!step) return { finished: false, problem: "no_step" }
      if (step.doneTs !== null) return { finished: true, step }
      await tx.update(experimentSteps).set({ doneTs }).where(which)
      return { finished: true, step: { ...step, doneTs } }
    }),
    NO_EXPERIMENT_REGISTRY
  )
