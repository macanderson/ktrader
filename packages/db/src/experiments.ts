/**
 * The experiment registry in Postgres: one row is one research experiment, so that nothing
 * is tested twice (the owner's decision of 31 December 2026, `docs/agent.md`, "The
 * experiment registry"). `@ktrader/core/experiments` says what a row holds and when two
 * experiments are the same one.
 *
 * Each function takes the viewer and only ever touches that person's rows, as `personal.ts`
 * does. A row is added and changed and never removed: what was tested stays known.
 *
 * The table arrives with migration 0015 and the plan with 0016. The app runs without both
 * (`CAN_WAIT` in `client.ts`). Until the table is there every function here answers
 * `NO_EXPERIMENT_REGISTRY` and does not throw, and so does each one that has to write a plan
 * until the plan is there. The types make each caller say what happens then.
 *
 * `experiment-readings.ts` and `experiment-steps.ts` keep what hangs off an experiment, and
 * `strategies.ts` the strategy versions that it is about.
 */
import {
  type Experiment,
  EXPERIMENT_PLAN_FIELDS,
  experimentAfter,
  experimentFingerprint,
  type ExperimentIdentity,
  type ExperimentLinks,
  type ExperimentPart,
  type ExperimentPlan,
  type ExperimentStanding,
  type ExperimentStatus,
  type ExperimentVerdict,
  NO_EXPERIMENT_PLAN,
  planAfter,
  samePlan,
} from "@ktrader/core/experiments"
import {
  and,
  asc,
  eq,
  getTableColumns,
  ilike,
  or,
  type SQL,
  sql,
} from "drizzle-orm"

import type { Db } from "./client"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import { ruleBrokenBy, unlessMissing } from "./refusals"
import { accountOf, ensureUser } from "./row-owner"
import { omit } from "./rows"
import {
  experimentReadings,
  experiments,
  experimentsWithoutPlan,
} from "./schema"
import type { Viewer } from "./viewer"

/** What a function answers in a database from before the migration that it needs. */
export const NO_EXPERIMENT_REGISTRY = "no_experiment_registry"
export type NoExperimentRegistry = typeof NO_EXPERIMENT_REGISTRY

const orNoRegistry = <T>(work: Promise<T>): Promise<T | NoExperimentRegistry> =>
  unlessMissing(work, NO_EXPERIMENT_REGISTRY)

const WITHOUT_PLAN = experimentsWithoutPlan()

/**
 * The plan is read out of the whole row, because a database from before migration 0016 has
 * no such columns and would refuse a query that names one.
 */
const COLUMNS = {
  ...omit(getTableColumns(WITHOUT_PLAN), "userId", "accountId"),
  row: sql<Record<string, unknown>>`to_jsonb(${sql.identifier("experiments")})`,
}

const PLAN_COLUMNS = getTableColumns(experiments)

type Row = Omit<Experiment, keyof ExperimentPlan> & {
  row: Record<string, unknown>
}

const experimentOf = ({ row, ...told }: Row): Experiment => ({
  ...told,
  ...(Object.fromEntries(
    EXPERIMENT_PLAN_FIELDS.map((field) => [
      field,
      row[PLAN_COLUMNS[field].name] ?? null,
    ])
  ) as unknown as ExperimentPlan),
})

const mine = ({ userId }: Viewer, ...more: (SQL | undefined)[]) =>
  and(eq(experiments.userId, userId), ...more)

/** An experiment that somebody wants to register. What is left out of the plan is null. */
export interface ExperimentWish
  extends ExperimentIdentity, Partial<ExperimentPlan> {
  id: string
  title: string
  question: string
  hypothesis: string
  links: ExperimentLinks
  /** The ids of the experiments on the same subject that whoever asks has read. One that does not exist counts for nothing. */
  seen: readonly string[]
}

/**
 * Why an experiment is not registered, with the experiments that stand in its way:
 * - `tested_already`: one with the same fingerprint is there, so this was tested already.
 * - `id_taken`: another one has the id.
 * - `unseen`: experiments on the same subject that are not in `seen`. Whoever asks has to
 *   read them first. This is what makes an agent look before it repeats something.
 * - `follows_nothing`: there is no experiment with the id in `followsId`.
 */
export type ExperimentClash =
  | { kind: "tested_already"; experiment: Experiment }
  | { kind: "id_taken"; experiment: Experiment }
  | { kind: "unseen"; experiments: Experiment[] }
  | { kind: "follows_nothing"; followsId: string }

async function clashOf(
  db: Db,
  viewer: Viewer,
  wish: ExperimentWish
): Promise<ExperimentClash | null> {
  const [same] = await db
    .select(COLUMNS)
    .from(experiments)
    .where(
      mine(viewer, eq(experiments.fingerprint, experimentFingerprint(wish)))
    )
  if (same) return { kind: "tested_already", experiment: experimentOf(same) }
  const [taken] = await db
    .select(COLUMNS)
    .from(experiments)
    .where(mine(viewer, eq(experiments.id, wish.id)))
  if (taken) return { kind: "id_taken", experiment: experimentOf(taken) }
  const onSubject = await db
    .select(COLUMNS)
    .from(experiments)
    .where(mine(viewer, eq(experiments.subject, wish.subject)))
    .orderBy(asc(experiments.createdTs), asc(experiments.id))
  const unseen = onSubject.filter(({ id }) => !wish.seen.includes(id))
  if (unseen.length > 0)
    return { kind: "unseen", experiments: unseen.map(experimentOf) }
  const followsId = wish.followsId ?? null
  return followsId === null || (await isThere(db, viewer, followsId))
    ? null
    : { kind: "follows_nothing", followsId }
}

const isThere = async (db: Db, viewer: Viewer, id: string): Promise<boolean> =>
  (
    await db
      .select({ id: experiments.id })
      .from(experiments)
      .where(mine(viewer, eq(experiments.id, id)))
  ).length > 0

/** What stands in the way of registering `wish`. Null when nothing does. It only reads. */
export const findExperimentClash = (
  db: Db,
  viewer: Viewer,
  wish: ExperimentWish
): Promise<ExperimentClash | null | NoExperimentRegistry> =>
  orNoRegistry(clashOf(db, viewer, wish))

export type ExperimentRegistered =
  | { registered: true; experiment: Experiment }
  | { registered: false; clash: ExperimentClash }

/** Adds an experiment as `planned`, unless something stands in its way: then nothing changes. */
export const registerExperiment = (
  db: Db,
  viewer: Viewer,
  wish: ExperimentWish,
  now: number
): Promise<ExperimentRegistered | NoExperimentRegistry> =>
  orNoRegistry(
    (async (): Promise<ExperimentRegistered> => {
      const clash = await clashOf(db, viewer, wish)
      if (clash) return { registered: false, clash }
      const { id, title, question, hypothesis, links } = wish
      const { subject, variation, data } = wish
      const plan = planAfter(NO_EXPERIMENT_PLAN, wish)
      const told = {
        id,
        title,
        question,
        hypothesis,
        subject,
        variation,
        data,
        links,
        fingerprint: experimentFingerprint(wish),
        status: "planned" as const,
        verdict: null,
        result: null,
        luck: null,
        createdTs: now,
        updatedTs: now,
      }
      const whose = { userId: viewer.userId, accountId: accountOf(viewer) }
      await ensureUser(db, viewer)
      const added = samePlan(plan, NO_EXPERIMENT_PLAN)
        ? await db
            .insert(WITHOUT_PLAN)
            .values({ ...told, ...whose })
            .onConflictDoNothing()
            .returning({ id: WITHOUT_PLAN.id })
        : await db
            .insert(experiments)
            .values({ ...told, ...plan, ...whose })
            .onConflictDoNothing()
            .returning({ id: experiments.id })
      if (added.length > 0)
        return { registered: true, experiment: { ...told, ...plan } }
      // Another request registered the same id or the same thing since the look above.
      const late = await clashOf(db, viewer, wish)
      if (late) return { registered: false, clash: late }
      throw new Error(`The experiment ${wish.id} was not registered.`)
    })()
  )

export type ExperimentRecorded =
  | { recorded: true; experiment: Experiment }
  | { recorded: false; problem: "no_experiment" }
  /** An experiment that is done needs a verdict and a result. */
  | { recorded: false; problem: "not_whole"; missing: ExperimentPart[] }
  /** Its judge reading says the opposite of this verdict (`contradictsReading`). */
  | { recorded: false; problem: "contradicts_judge" }

/**
 * Writes down how an experiment stands (`experimentAfter`): a field that is left out keeps
 * its value, and links are added to those that are there. Nothing changes when there is
 * no such experiment, when one that is done would lack its verdict or its result, or when
 * its verdict would say the opposite of its judge reading.
 */
export const recordExperimentResult = (
  db: Db,
  viewer: Viewer,
  id: string,
  standing: ExperimentStanding,
  now: number
): Promise<ExperimentRecorded | NoExperimentRegistry> =>
  orNoRegistry(
    db
      .transaction(async (tx): Promise<ExperimentRecorded> => {
        // Two changes at the same moment take turns, so the links of both are kept.
        const old = await lockExperiment(tx, viewer, id)
        if (!old) return { recorded: false, problem: "no_experiment" }
        const after = experimentAfter(old, standing, now)
        if (!after.ok)
          return {
            recorded: false,
            problem: "not_whole",
            missing: after.missing,
          }
        const { status, verdict, result, luck, links, updatedTs } =
          after.experiment
        await tx
          .update(experiments)
          .set({ status, verdict, result, luck, links, updatedTs })
          .where(mine(viewer, eq(experiments.id, id)))
        return { recorded: true, experiment: after.experiment }
      })
      .catch((error: unknown): ExperimentRecorded => {
        // Left to the database: one from before migration 0016 has no readings to look at.
        if (ruleBrokenBy(error) === "experiments_verdict_fits_judge")
          return { recorded: false, problem: "contradicts_judge" }
        throw error
      })
  )

async function lockExperiment(
  tx: Db,
  viewer: Viewer,
  id: string
): Promise<Experiment | null> {
  const [found] = await tx
    .select(COLUMNS)
    .from(experiments)
    .where(mine(viewer, eq(experiments.id, id)))
    .for("update")
  return found ? experimentOf(found) : null
}

export type ExperimentRevised =
  | { revised: true; experiment: Experiment }
  | { revised: false; problem: "no_experiment" }
  /** It has a reading, so its plan is fixed. Go on with a new one that has `followsId`. */
  | { revised: false; problem: "has_reading" }
  /** There is no experiment with this `followsId`, or it is this one. */
  | { revised: false; problem: "follows_nothing"; followsId: string }

/**
 * Changes the plan of an experiment that has no reading yet. A field that is left out keeps
 * its value, and null clears it. Sending what is there already changes nothing, whether
 * there is a reading or not.
 */
export const reviseExperimentPlan = (
  db: Db,
  viewer: Viewer,
  id: string,
  changes: Partial<ExperimentPlan>,
  now: number
): Promise<ExperimentRevised | NoExperimentRegistry> =>
  orNoRegistry(
    db.transaction(async (tx): Promise<ExperimentRevised> => {
      const old = await lockExperiment(tx, viewer, id)
      if (!old) return { revised: false, problem: "no_experiment" }
      // Before the comparison: a database without plans says so, whatever is sent.
      const readings = await tx
        .select({ n: experimentReadings.n })
        .from(experimentReadings)
        .where(
          and(
            eq(experimentReadings.userId, viewer.userId),
            eq(experimentReadings.experimentId, id)
          )
        )
        .limit(1)
      const plan = planAfter(old, changes)
      if (samePlan(old, plan)) return { revised: true, experiment: old }
      if (readings.length > 0) return { revised: false, problem: "has_reading" }
      const { followsId } = plan
      if (
        followsId !== null &&
        (followsId === id || !(await isThere(tx, viewer, followsId)))
      )
        return { revised: false, problem: "follows_nothing", followsId }
      await tx
        .update(experiments)
        .set({ ...plan, updatedTs: now })
        .where(mine(viewer, eq(experiments.id, id)))
      return {
        revised: true,
        experiment: { ...old, ...plan, updatedTs: now },
      }
    })
  )

/** One experiment, whole. Null when there is none with this id. */
export const readExperiment = (
  db: Db,
  viewer: Viewer,
  id: string
): Promise<Experiment | null | NoExperimentRegistry> =>
  orNoRegistry(
    db
      .select(COLUMNS)
      .from(experiments)
      .where(mine(viewer, eq(experiments.id, id)))
      .then(([found]) => (found ? experimentOf(found) : null))
  )

export interface ExperimentQuery extends PageRequest {
  /** Found in the title, the question, the hypothesis, the result or the id, whatever its capitals. */
  text?: string
  subject?: string
  status?: ExperimentStatus
  verdict?: ExperimentVerdict
}

/** `text` as a pattern that stands for itself: `%`, `_` and `\` mean something to LIKE. */
const containing = (text: string): string =>
  `%${text.replace(/[\\%_]/g, String.raw`\$&`)}%`

/** The experiments that fit every filter that is given, the one registered last first. */
export const listExperiments = (
  db: Db,
  viewer: Viewer,
  { text, subject, status, verdict, cursor, limit }: ExperimentQuery = {}
): Promise<Page<Experiment> | NoExperimentRegistry> => {
  const size = pageSize(limit)
  const pattern = text === undefined ? undefined : containing(text)
  return orNoRegistry(
    db
      .select(COLUMNS)
      .from(experiments)
      .where(
        mine(
          viewer,
          pattern === undefined
            ? undefined
            : or(
                ilike(experiments.title, pattern),
                ilike(experiments.question, pattern),
                ilike(experiments.hypothesis, pattern),
                ilike(experiments.result, pattern),
                ilike(experiments.id, pattern)
              ),
          subject === undefined ? undefined : eq(experiments.subject, subject),
          status === undefined ? undefined : eq(experiments.status, status),
          verdict === undefined ? undefined : eq(experiments.verdict, verdict),
          olderThan(experiments.createdTs, experiments.id, cursor)
        )
      )
      .orderBy(...newestFirst(experiments.createdTs, experiments.id))
      .limit(size + 1)
      .then((rows) =>
        toPage(rows.map(experimentOf), size, ({ createdTs, id }) => ({
          ts: createdTs,
          id,
        }))
      )
  )
}
