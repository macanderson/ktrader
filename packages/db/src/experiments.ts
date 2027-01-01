/**
 * The experiment registry in Postgres: one row is one research experiment, so that nothing
 * is tested twice (the owner's decision of 31 December 2026, `docs/agent.md`, "The
 * experiment registry"). `@ktrader/core/experiments` says what a row holds and when two
 * experiments are the same one.
 *
 * Each function takes the viewer and only ever touches that person's rows, as `personal.ts`
 * does. A row is added and changed and never removed: what was tested stays known.
 *
 * The table arrives with migration 0015 and has all its columns with 0016. The app runs
 * without both (`CAN_WAIT` in `client.ts`). Until they are there every function here answers `NO_EXPERIMENT_REGISTRY`
 * and does not throw. The types make each caller say what happens then.
 */
import {
  type Experiment,
  experimentAfter,
  experimentFingerprint,
  type ExperimentIdentity,
  type ExperimentLinks,
  type ExperimentPart,
  type ExperimentRepeat,
  type ExperimentStanding,
  type ExperimentStatus,
  type ExperimentVerdict,
} from "@ktrader/core/experiments"
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  isNotNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm"

import { type Db, sqlState } from "./client"
import {
  newestFirst,
  olderThan,
  type Page,
  type PageRequest,
  pageSize,
  toPage,
} from "./paging"
import { accountOf, ensureUser } from "./row-owner"
import { omit } from "./rows"
import { experiments } from "./schema"
import type { Viewer } from "./viewer"

/** What every function answers in a database from before migration 0016. */
export const NO_EXPERIMENT_REGISTRY = "no_experiment_registry"
export type NoExperimentRegistry = typeof NO_EXPERIMENT_REGISTRY

/** Postgres's codes for "no such table" and "no such column". */
const NOT_THERE: readonly (string | null | undefined)[] = ["42P01", "42703"]

export const orNoRegistry = <T>(
  work: Promise<T>
): Promise<T | NoExperimentRegistry> =>
  work.catch((error: unknown) => {
    if (NOT_THERE.includes(sqlState(error))) return NO_EXPERIMENT_REGISTRY
    throw error
  })

const COLUMNS = omit(getTableColumns(experiments), "userId", "accountId")

const mine = ({ userId }: Viewer, ...more: (SQL | undefined)[]) =>
  and(eq(experiments.userId, userId), ...more)

/** The lines of the old record that are one variant each of the study `id`. */
const isLineOf = (id: string): SQL =>
  sql`${experiments.imported} ->> 'partOf' = ${id}`

/** An experiment that somebody wants to register. */
export interface ExperimentWish extends ExperimentIdentity {
  id: string
  title: string
  question: string
  hypothesis: string
  links: ExperimentLinks
  /** The way in, such as `cli`. */
  registeredBy: string
  /** The ids of the experiments on the same subject that whoever asks has read. One that does not exist counts for nothing. */
  seen: readonly string[]
}

/**
 * Why an experiment is not registered, with the experiments that stand in its way:
 * - `tested_already`: one with the same fingerprint is there, so this was tested already.
 * - `id_taken`: another one has the id.
 * - `unseen`: experiments on the same subject that are not in `seen`. Whoever asks has to
 *   read them first. This is what makes an agent look before it repeats something. The
 *   lines of an old study (`partOf`) are not asked for: the study itself is, and sums them up.
 */
export type ExperimentClash =
  | { kind: "tested_already"; experiment: Experiment }
  | { kind: "id_taken"; experiment: Experiment }
  | { kind: "unseen"; experiments: Experiment[] }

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
  if (same) return { kind: "tested_already", experiment: same }
  const [taken] = await db
    .select(COLUMNS)
    .from(experiments)
    .where(mine(viewer, eq(experiments.id, wish.id)))
  if (taken) return { kind: "id_taken", experiment: taken }
  const onSubject = await db
    .select(COLUMNS)
    .from(experiments)
    .where(
      mine(
        viewer,
        eq(experiments.subject, wish.subject),
        sql`${experiments.imported} ->> 'partOf' is null`
      )
    )
    .orderBy(asc(experiments.createdTs), asc(experiments.id))
  const unseen = onSubject.filter(({ id }) => !wish.seen.includes(id))
  return unseen.length > 0 ? { kind: "unseen", experiments: unseen } : null
}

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
      const { seen: _, ...told } = wish
      const experiment: Experiment = {
        ...told,
        fingerprint: experimentFingerprint(wish),
        status: "planned",
        verdict: null,
        result: null,
        luck: null,
        percentADay: null,
        followed: null,
        imported: null,
        repeats: null,
        createdTs: now,
        updatedTs: now,
      }
      await ensureUser(db, viewer)
      const added = await db
        .insert(experiments)
        .values({
          ...experiment,
          userId: viewer.userId,
          accountId: accountOf(viewer),
        })
        .onConflictDoNothing()
        .returning({ id: experiments.id })
      if (added.length > 0) return { registered: true, experiment }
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

/**
 * Writes down how an experiment stands (`experimentAfter`): a field that is left out keeps
 * its value, and links are added to those that are there. Nothing changes when there is
 * no such experiment, or when one that is done would lack its verdict or its result.
 */
export const recordExperimentResult = (
  db: Db,
  viewer: Viewer,
  id: string,
  standing: ExperimentStanding,
  now: number
): Promise<ExperimentRecorded | NoExperimentRegistry> =>
  orNoRegistry(
    db.transaction(async (tx): Promise<ExperimentRecorded> => {
      const [old] = await tx
        .select(COLUMNS)
        .from(experiments)
        .where(mine(viewer, eq(experiments.id, id)))
        // Two changes at the same moment take turns, so the links of both are kept.
        .for("update")
      if (!old) return { recorded: false, problem: "no_experiment" }
      const after = experimentAfter(old, standing, now)
      if (!after.ok)
        return { recorded: false, problem: "not_whole", missing: after.missing }
      const { status, verdict, result, luck, percentADay } = after.experiment
      const { followed, links, updatedTs } = after.experiment
      await tx
        .update(experiments)
        .set({
          ...{ status, verdict, result, luck, percentADay },
          ...{ followed, links, updatedTs },
        })
        .where(mine(viewer, eq(experiments.id, id)))
      return { recorded: true, experiment: after.experiment }
    })
  )

/** As many as one experiment keeps of those who asked again. The first ones stay. */
const MOST_REPEATS = 50

/** Writes down that somebody asked to register the experiment `id` again. The same wish once more adds nothing. */
export const noteExperimentRepeat = (
  db: Db,
  viewer: Viewer,
  id: string,
  repeat: ExperimentRepeat
): Promise<void | NoExperimentRegistry> =>
  orNoRegistry(
    db.transaction(async (tx) => {
      const [found] = await tx
        .select({ repeats: experiments.repeats })
        .from(experiments)
        .where(mine(viewer, eq(experiments.id, id)))
        .for("update")
      const old = found?.repeats ?? []
      if (
        !found ||
        old.length >= MOST_REPEATS ||
        old.some((one) => one.id === repeat.id)
      )
        return
      await tx
        .update(experiments)
        .set({ repeats: [...old, repeat] })
        .where(mine(viewer, eq(experiments.id, id)))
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
      .then(([found]) => found ?? null)
  )

export interface ExperimentQuery extends PageRequest {
  /** Found in the title, the question, the hypothesis, the result or the id, whatever its capitals. */
  text?: string
  subject?: string
  status?: ExperimentStatus
  verdict?: ExperimentVerdict
  /** Only those that somebody asked for again and was refused. */
  isRepeated?: boolean
  /** Only the lines of this study of the old record (`ExperimentImport.partOf`). */
  partOf?: string
}

/** `text` as a pattern that stands for itself: `%`, `_` and `\` mean something to LIKE. */
const containing = (text: string): string =>
  `%${text.replace(/[\\%_]/g, String.raw`\$&`)}%`

/** The experiments that fit every filter that is given, the one registered last first. */
export const listExperiments = (
  db: Db,
  viewer: Viewer,
  {
    text,
    subject,
    status,
    verdict,
    isRepeated = false,
    partOf,
    cursor,
    limit,
  }: ExperimentQuery = {}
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
          isRepeated ? isNotNull(experiments.repeats) : undefined,
          partOf === undefined ? undefined : isLineOf(partOf),
          olderThan(experiments.createdTs, experiments.id, cursor)
        )
      )
      .orderBy(...newestFirst(experiments.createdTs, experiments.id))
      .limit(size + 1)
      .then((rows) =>
        toPage(rows, size, ({ createdTs, id }) => ({ ts: createdTs, id }))
      )
  )
}

/** How many lines of the old record belong to the study `id`. */
export const countExperimentLines = (
  db: Db,
  viewer: Viewer,
  id: string
): Promise<number | NoExperimentRegistry> =>
  orNoRegistry(
    db
      .select({ lines: count() })
      .from(experiments)
      .where(mine(viewer, isLineOf(id)))
      .then(([found]) => found?.lines ?? 0)
  )

export interface SubjectCount {
  subject: string
  experiments: number
}

/** Every subject with how many experiments it has, the one with the most first. */
export const countExperiments = (
  db: Db,
  viewer: Viewer
): Promise<SubjectCount[] | NoExperimentRegistry> =>
  orNoRegistry(
    db
      .select({ subject: experiments.subject, experiments: count() })
      .from(experiments)
      .where(mine(viewer))
      .groupBy(experiments.subject)
      .orderBy(desc(count()), asc(experiments.subject))
  )
