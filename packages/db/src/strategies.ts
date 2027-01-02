/**
 * Strategies with their versions in Postgres, and the experiments that speak for or against
 * a version (ADR 0014). `@ktrader/core/strategy/record` says what the rows hold.
 *
 * Nothing here reaches a bot: a version that is published trades nowhere until a person or
 * an agent assigns it. The bots read `strategy/catalog.ts`, and `strategy-catalog.ts` takes it in here.
 *
 * Strategies belong to the account of the viewer, and a link belongs to the person whose
 * experiment it is. The tables arrive with migration 0017, which the app runs without.
 * Until then every function here answers `NO_STRATEGY_STORE` and does not throw.
 */
import type { RuleProblem } from "@ktrader/core/rules/schema"
import { parseBody } from "@ktrader/core/strategy/body"
import { contentHash } from "@ktrader/core/strategy/canonical"
import {
  type ExperimentStrategy,
  type Strategy,
  type StrategyRecord,
  type StrategyVersionRecord,
  type UnreadableVersion,
  versionRecord,
  type VersionWish,
} from "@ktrader/core/strategy/record"
import { readBody } from "@ktrader/core/strategy/upgrade"
import { and, asc, desc, eq, getTableColumns, type SQL, sql } from "drizzle-orm"

import type { Db } from "./client"
import { ruleBrokenBy, unlessMissing } from "./refusals"
import { accountOf } from "./row-owner"
import { omit } from "./rows"
import {
  experiments,
  experimentStrategies,
  OWNER_ACCOUNT,
  strategies,
  strategyVersions,
} from "./schema"
import type { Viewer } from "./viewer"

/** What every function answers in a database from before migration 0017. */
export const NO_STRATEGY_STORE = "no_strategy_store"
export type NoStrategyStore = typeof NO_STRATEGY_STORE

const orNoStore = <T>(work: Promise<T>): Promise<T | NoStrategyStore> =>
  unlessMissing(work, NO_STRATEGY_STORE)

const STRATEGY = omit(getTableColumns(strategies), "accountId")
const VERSION = omit(getTableColumns(strategyVersions), "accountId")
const LINK = omit(getTableColumns(experimentStrategies), "userId", "accountId")

const account = (viewer: Viewer): string => accountOf(viewer) ?? OWNER_ACCOUNT

const strategyIs = (viewer: Viewer, ...more: (SQL | undefined)[]) =>
  and(eq(strategies.accountId, account(viewer)), ...more)
const versionIs = (viewer: Viewer, ...more: (SQL | undefined)[]) =>
  and(eq(strategyVersions.accountId, account(viewer)), ...more)

/** A stored version, with its body in the shape of today. Its hash names the body as it was written. */
function versionOf(row: StrategyVersionRecord): StrategyVersionRecord {
  const read = readBody(row.body)
  if (!read.ok)
    throw new Error(
      `The strategy version ${row.id} cannot be read: ${read.problems.map(({ field, message }) => `${field} ${message}`).join(" ")}`
    )
  return { ...row, body: read.body }
}

/** One that cannot be read is told apart, so that it does not take the others with it. */
async function versionsOf(
  db: Db,
  viewer: Viewer,
  strategyId?: string
): Promise<Pick<StrategyRecord, "versions" | "unreadable">> {
  const rows = await db
    .select(VERSION)
    .from(strategyVersions)
    .where(
      versionIs(
        viewer,
        strategyId === undefined
          ? undefined
          : eq(strategyVersions.strategyId, strategyId)
      )
    )
    .orderBy(asc(strategyVersions.n))
  const versions: StrategyVersionRecord[] = []
  const unreadable: UnreadableVersion[] = []
  for (const row of rows) {
    const read = readBody(row.body)
    if (read.ok) versions.push({ ...row, body: read.body })
    else unreadable.push({ ...omit(row, "body"), problems: read.problems })
  }
  return { versions, unreadable }
}

/** Every strategy of the account with its versions, the one made first first. Retired ones too. */
export const listStrategies = (
  db: Db,
  viewer: Viewer
): Promise<StrategyRecord[] | NoStrategyStore> =>
  orNoStore(
    (async () => {
      const rows = await db
        .select(STRATEGY)
        .from(strategies)
        .where(strategyIs(viewer))
        .orderBy(asc(strategies.createdTs), asc(strategies.id))
      const { versions, unreadable } = await versionsOf(db, viewer)
      return rows.map((strategy) => {
        const isOfIt = ({ strategyId }: { strategyId: string }) =>
          strategyId === strategy.id
        return {
          ...strategy,
          versions: versions.filter(isOfIt),
          unreadable: unreadable.filter(isOfIt),
        }
      })
    })()
  )

/** One strategy with its versions. Null when there is none with this id. */
export const readStrategyRecord = (
  db: Db,
  viewer: Viewer,
  id: string
): Promise<StrategyRecord | null | NoStrategyStore> =>
  orNoStore(
    (async () => {
      const strategy = await strategyWith(db, viewer, id)
      return strategy && { ...strategy, ...(await versionsOf(db, viewer, id)) }
    })()
  )

const strategyWith = (
  db: Db,
  viewer: Viewer,
  id: string
): Promise<Strategy | null> =>
  db
    .select(STRATEGY)
    .from(strategies)
    .where(strategyIs(viewer, eq(strategies.id, id)))
    .then(([found]) => found ?? null)

const versionWith = (
  db: Db,
  viewer: Viewer,
  which: SQL
): Promise<StrategyVersionRecord | null> =>
  db
    .select(VERSION)
    .from(strategyVersions)
    .where(versionIs(viewer, which))
    .then(([found]) => (found ? versionOf(found) : null))

/** Whether there is such a version, also when its body cannot be read. */
const versionIsThere = async (
  db: Db,
  viewer: Viewer,
  id: string
): Promise<boolean> =>
  (
    await db
      .select({ id: strategyVersions.id })
      .from(strategyVersions)
      .where(versionIs(viewer, eq(strategyVersions.id, id)))
  ).length > 0

const experimentIsThere = async (
  db: Db,
  { userId }: Viewer,
  id: string
): Promise<boolean> =>
  (
    await db
      .select({ id: experiments.id })
      .from(experiments)
      .where(and(eq(experiments.userId, userId), eq(experiments.id, id)))
  ).length > 0

export type StrategyWish = Omit<
  Strategy,
  "createdTs" | "retiredTs" | "retiredWhy"
>

export type StrategyRegistered =
  | { registered: true; strategy: Strategy }
  | { registered: false; problem: "id_taken"; strategy: Strategy }
  /** There is no experiment with this `originExperimentId`. */
  | { registered: false; problem: "no_experiment" }
  /** The id is not lower case with hyphens (`EXPERIMENT_SLUG`). */
  | { registered: false; problem: "bad_id" }

/** Adds a strategy without a version. */
export const registerStrategy = (
  db: Db,
  viewer: Viewer,
  wish: StrategyWish,
  now: number
): Promise<StrategyRegistered | NoStrategyStore> =>
  orNoStore(
    (async (): Promise<StrategyRegistered> => {
      const taken = await strategyWith(db, viewer, wish.id)
      if (taken)
        return { registered: false, problem: "id_taken", strategy: taken }
      const { originExperimentId } = wish
      if (
        originExperimentId !== null &&
        !(await experimentIsThere(db, viewer, originExperimentId))
      )
        return { registered: false, problem: "no_experiment" }
      const [strategy] = await db
        .insert(strategies)
        .values({ ...wish, createdTs: now, accountId: account(viewer) })
        .onConflictDoNothing()
        .returning(STRATEGY)
      if (strategy) return { registered: true, strategy }
      // Another request took the id since the look above.
      const late = await strategyWith(db, viewer, wish.id)
      if (late)
        return { registered: false, problem: "id_taken", strategy: late }
      throw new Error(`The strategy ${wish.id} was not registered.`)
    })().catch((error: unknown): StrategyRegistered => {
      if (ruleBrokenBy(error) === "strategies_id")
        return { registered: false, problem: "bad_id" }
      throw error
    })
  )

export type VersionAdded =
  | { added: true; version: StrategyVersionRecord }
  | { added: false; problem: "no_strategy" }
  /** `parseBody` refuses the body. Each problem names its field. */
  | { added: false; problem: "bad_body"; problems: RuleProblem[] }
  /** A version of the account trades exactly this, maybe one of another strategy. */
  | { added: false; problem: "same_body"; version: StrategyVersionRecord }
  /** There is no version with this `parentVersionId`. */
  | { added: false; problem: "no_parent" }

/** Adds the next version of a strategy. It is not published yet. */
export const addStrategyVersion = (
  db: Db,
  viewer: Viewer,
  strategyId: string,
  wish: VersionWish
): Promise<VersionAdded | NoStrategyStore> =>
  orNoStore(
    db.transaction(async (tx): Promise<VersionAdded> => {
      const [strategy] = await tx
        .select(STRATEGY)
        .from(strategies)
        .where(strategyIs(viewer, eq(strategies.id, strategyId)))
        // Two versions at the same moment take turns, so each gets a number of its own.
        .for("update")
      if (!strategy) return { added: false, problem: "no_strategy" }
      const parsed = parseBody(wish.body)
      if (!parsed.ok)
        return { added: false, problem: "bad_body", problems: parsed.problems }
      const hash = contentHash(parsed.body)
      const sameBody = () =>
        versionWith(tx, viewer, eq(strategyVersions.contentHash, hash))
      const same = await sameBody()
      if (same) return { added: false, problem: "same_body", version: same }
      if (
        wish.parentVersionId !== null &&
        !(await versionIsThere(tx, viewer, wish.parentVersionId))
      )
        return { added: false, problem: "no_parent" }
      const [newest] = await tx
        .select(VERSION)
        .from(strategyVersions)
        .where(versionIs(viewer, eq(strategyVersions.strategyId, strategyId)))
        .orderBy(desc(strategyVersions.n))
        .limit(1)
      const made = versionRecord(strategy, newest ?? null, wish)
      if (!made.ok)
        return { added: false, problem: "bad_body", problems: made.problems }
      const added = await tx
        .insert(strategyVersions)
        .values({ ...made.version, accountId: account(viewer) })
        .onConflictDoNothing()
        .returning({ id: strategyVersions.id })
      if (added.length > 0) return { added: true, version: made.version }
      // Another strategy got a version with the same body since the look above.
      const late = await sameBody()
      if (late) return { added: false, problem: "same_body", version: late }
      throw new Error(`The version ${made.version.id} was not added.`)
    })
  )

/** Sets one of the two dates of a version, once. Null when there was nothing to set. A body that cannot be read throws, and then nothing is set. */
const setDate = (
  db: Db,
  viewer: Viewer,
  id: string,
  dates: { publishedTs: number } | { withdrawnTs: number },
  only: SQL
): Promise<StrategyVersionRecord | null> =>
  db.transaction(async (tx) => {
    const [found] = await tx
      .update(strategyVersions)
      .set(dates)
      .where(versionIs(viewer, eq(strategyVersions.id, id), only))
      .returning(VERSION)
    return found ? versionOf(found) : null
  })

export type VersionPublished =
  | { published: true; version: StrategyVersionRecord }
  | { published: false; problem: "no_version" }
  | {
      published: false
      problem: "published_already"
      version: StrategyVersionRecord
    }

/** Publishes a version. No bot changes with it. */
export const publishStrategyVersion = (
  db: Db,
  viewer: Viewer,
  versionId: string,
  now: number
): Promise<VersionPublished | NoStrategyStore> =>
  orNoStore(
    (async (): Promise<VersionPublished> => {
      const version = await setDate(
        db,
        viewer,
        versionId,
        { publishedTs: now },
        sql`${strategyVersions.publishedTs} is null`
      )
      if (version) return { published: true, version }
      const old = await versionWith(
        db,
        viewer,
        eq(strategyVersions.id, versionId)
      )
      return old
        ? { published: false, problem: "published_already", version: old }
        : { published: false, problem: "no_version" }
    })()
  )

export type VersionWithdrawn =
  | { withdrawn: true; version: StrategyVersionRecord }
  | { withdrawn: false; problem: "no_version" }
  | {
      withdrawn: false
      problem: "not_published" | "withdrawn_already"
      version: StrategyVersionRecord
    }

/** From now on nobody new gets this version. A bot that trades it goes on. */
export const withdrawStrategyVersion = (
  db: Db,
  viewer: Viewer,
  versionId: string,
  now: number
): Promise<VersionWithdrawn | NoStrategyStore> =>
  orNoStore(
    (async (): Promise<VersionWithdrawn> => {
      const version = await setDate(
        db,
        viewer,
        versionId,
        { withdrawnTs: now },
        sql`${strategyVersions.publishedTs} is not null and ${strategyVersions.withdrawnTs} is null`
      )
      if (version) return { withdrawn: true, version }
      const old = await versionWith(
        db,
        viewer,
        eq(strategyVersions.id, versionId)
      )
      if (!old) return { withdrawn: false, problem: "no_version" }
      return {
        withdrawn: false,
        problem:
          old.withdrawnTs === null ? "not_published" : "withdrawn_already",
        version: old,
      }
    })()
  )

export type StrategyRetired =
  | { retired: true; strategy: Strategy }
  | { retired: false; problem: "no_strategy" }
  | { retired: false; problem: "retired_already"; strategy: Strategy }

/** Marks a strategy as retired, once and with the reason. Its versions stay as they are, and so does a bot that trades one. */
export const retireStrategy = (
  db: Db,
  viewer: Viewer,
  id: string,
  why: string,
  now: number
): Promise<StrategyRetired | NoStrategyStore> =>
  orNoStore(
    (async (): Promise<StrategyRetired> => {
      const [strategy] = await db
        .update(strategies)
        .set({ retiredTs: now, retiredWhy: why })
        .where(
          strategyIs(
            viewer,
            eq(strategies.id, id),
            sql`${strategies.retiredTs} is null`
          )
        )
        .returning(STRATEGY)
      if (strategy) return { retired: true, strategy }
      const old = await strategyWith(db, viewer, id)
      return old
        ? { retired: false, problem: "retired_already", strategy: old }
        : { retired: false, problem: "no_strategy" }
    })()
  )

export type ExperimentLinked =
  | { linked: true; link: ExperimentStrategy }
  | { linked: false; problem: "no_experiment" | "no_version" }

/** Links an experiment to a strategy version. The same link twice is one link. */
export const linkExperimentStrategy = (
  db: Db,
  viewer: Viewer,
  link: ExperimentStrategy
): Promise<ExperimentLinked | NoStrategyStore> =>
  orNoStore(
    (async (): Promise<ExperimentLinked> => {
      const { experimentId, versionId, role } = link
      if (!(await versionIsThere(db, viewer, versionId)))
        return { linked: false, problem: "no_version" }
      if (!(await experimentIsThere(db, viewer, experimentId)))
        return { linked: false, problem: "no_experiment" }
      await db
        .insert(experimentStrategies)
        .values({
          experimentId,
          versionId,
          role,
          userId: viewer.userId,
          accountId: account(viewer),
        })
        .onConflictDoNothing()
      return { linked: true, link: { experimentId, versionId, role } }
    })()
  )

/** The links of one experiment, or of every version of one strategy, in the order of their ids. */
export const listExperimentStrategies = (
  db: Db,
  viewer: Viewer,
  of: { experimentId: string } | { strategyId: string }
): Promise<ExperimentStrategy[] | NoStrategyStore> =>
  orNoStore(
    db
      .select(LINK)
      .from(experimentStrategies)
      .where(
        and(
          eq(experimentStrategies.userId, viewer.userId),
          eq(experimentStrategies.accountId, account(viewer)),
          "experimentId" in of
            ? eq(experimentStrategies.experimentId, of.experimentId)
            : // A version is named by its strategy, and no strategy has an "@" in its id.
              sql`starts_with(${experimentStrategies.versionId}, ${`${of.strategyId}@`})`
        )
      )
      .orderBy(
        asc(experimentStrategies.experimentId),
        asc(experimentStrategies.versionId),
        asc(experimentStrategies.role)
      )
      .then((rows) => rows)
  )
