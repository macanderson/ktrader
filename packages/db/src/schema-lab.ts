/**
 * The Lab's tables: experiments with their readings and steps, and strategies with their
 * versions. `@ktrader/core/experiments` and `@ktrader/core/strategy/record` say what the
 * columns hold. Research results are private, so this repository has no row of them.
 *
 * - An experiment and what hangs off it belong to a person, as every table from before
 *   accounts does: `user_id` comes first in the key.
 * - Strategies, their versions and the hash of each body belong to an account.
 *
 * What may never change is guarded by the triggers of migration 0017, for every login:
 * the plan of an experiment that has a reading, a reading, and a strategy version but for
 * its two dates.
 */
import { EXPERIMENT_SLUG } from "@ktrader/core/experiments"
import type {
  DecidingNumber,
  ExperimentData,
  ExperimentFollowed,
  ExperimentImport,
  ExperimentLinks,
  ExperimentRepeat,
  ExperimentStatus,
  ExperimentVariation,
  ExperimentVerdict,
  ReadingKind,
  ReadingProvenance,
} from "@ktrader/core/experiments"
import type { StrategyBody } from "@ktrader/core/strategy/body"
import type { ExperimentStrategyRole } from "@ktrader/core/strategy/record"
import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"

import {
  accountIdOrOwner,
  ktrader,
  moment,
  ownedBy,
  users,
  words,
} from "./schema-base"

/** `EXPERIMENT_SLUG` as Postgres reads it. */
const SLUG = sql.raw(`'${EXPERIMENT_SLUG.source}'`)

/** What the table has had since migration 0016. */
const experimentColumns = () => ({
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  accountId: accountIdOrOwner(),
  id: text("id").notNull(),
  title: text("title").notNull(),
  question: text("question").notNull(),
  hypothesis: text("hypothesis").notNull(),
  subject: text("subject").notNull(),
  variation: jsonb("variation").$type<ExperimentVariation>().notNull(),
  data: jsonb("data").$type<ExperimentData>().notNull(),
  fingerprint: text("fingerprint").notNull(),
  status: text("status").$type<ExperimentStatus>().notNull(),
  verdict: text("verdict").$type<ExperimentVerdict>(),
  result: text("result"),
  luck: text("luck"),
  percentADay: doublePrecision("percent_a_day"),
  followed: jsonb("followed").$type<ExperimentFollowed>(),
  links: jsonb("links").$type<ExperimentLinks>().notNull(),
  registeredBy: text("registered_by"),
  imported: jsonb("imported").$type<ExperimentImport>(),
  repeats: jsonb("repeats").$type<ExperimentRepeat[]>(),
  createdTs: moment("created_ts").notNull(),
  updatedTs: moment("updated_ts").notNull(),
})

/** The plan, since migration 0017. */
const planColumns = () => ({
  mechanism: text("mechanism"),
  killIf: text("kill_if"),
  seenBefore: text("seen_before"),
  knownInputs: text("known_inputs"),
  testPlan: text("test_plan"),
  luckPlan: text("luck_plan"),
  worth: text("worth"),
  decides: jsonb("decides").$type<DecidingNumber>(),
  followsId: text("follows_id"),
  notBefore: date("not_before", { mode: "string" }),
  waitsFor: text("waits_for"),
  origin: text("origin"),
})

/**
 * The same table without the plan, for a function and not for the migrations: an insert of
 * drizzle names every column of its table, and a database from before 0017 has no plan.
 */
export const experimentsWithoutPlan = () =>
  ktrader.table("experiments", experimentColumns())

/**
 * The experiment registry: one row is one research experiment, so that nothing is tested
 * twice. `experiments.ts` reads and writes it.
 */
export const experiments = ktrader.table(
  "experiments",
  { ...experimentColumns(), ...planColumns() },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    // The same thing on the same data is one experiment. The database is what makes sure of it.
    // By person, as every query of a table from before accounts is: a refusal can then name the other one.
    uniqueIndex("experiments_one_fingerprint").on(t.userId, t.fingerprint),
    index("experiments_subject").on(t.userId, t.subject),
    words<ExperimentStatus>("experiments_status", t.status, {
      planned: true,
      running: true,
      done: true,
      abandoned: true,
    }),
    words<ExperimentVerdict>("experiments_verdict", t.verdict, {
      passes: true,
      fails: true,
      unclear: true,
    }),
    // Lower case with hyphens, so that one name is found with one search.
    check("experiments_id", sql`${t.id} ~ ${SLUG}`),
    check("experiments_subject", sql`${t.subject} ~ ${SLUG}`),
    // Nobody learns from an experiment that ended without saying how.
    check(
      "experiments_done",
      sql`${t.status} <> 'done' or (${t.verdict} is not null and ${t.result} is not null)`
    ),
    foreignKey({
      name: "experiments_follows",
      columns: [t.userId, t.followsId],
      foreignColumns: [t.userId, t.id],
    }),
    check("experiments_follows_another", sql`${t.followsId} <> ${t.id}`),
    check(
      "experiments_decides",
      sql`${t.decides} is null or coalesce(jsonb_typeof(${t.decides} -> 'metric') = 'string' and jsonb_typeof(${t.decides} -> 'unit') = 'string' and jsonb_typeof(${t.decides} -> 'bar') = 'number' and ${t.decides} ->> 'direction' in ('at_least', 'at_most'), false)`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** What hangs off an experiment points at it by person and id together, so it cannot be somebody else's. */
const ofExperiment = () => ({
  userId: text("user_id").notNull(),
  accountId: accountIdOrOwner(),
  experimentId: text("experiment_id").notNull(),
})

/** `ExperimentReading`. Only ever added to. */
export const experimentReadings = ktrader.table(
  "experiment_readings",
  {
    ...ofExperiment(),
    n: integer("n").notNull(),
    kind: text("kind").$type<ReadingKind>().notNull(),
    ts: moment("ts").notNull(),
    /** `guard_reading` sets it, whatever an insert says. */
    addedTs: moment("added_ts")
      .notNull()
      .default(sql`now()`),
    dataFrom: date("data_from", { mode: "string" }),
    dataTo: date("data_to", { mode: "string" }),
    metric: text("metric").notNull(),
    unit: text("unit").notNull(),
    value: doublePrecision("value"),
    margin: doublePrecision("margin"),
    baselineValue: doublePrecision("baseline_value"),
    sampleCount: bigint("sample_count", { mode: "number" }),
    sampleDays: integer("sample_days"),
    versionsTried: integer("versions_tried"),
    luckShare: doublePrecision("luck_share"),
    passed: boolean("passed"),
    provenance: text("provenance").$type<ReadingProvenance>().notNull(),
    program: text("program"),
    commit: text("commit"),
    runUrl: text("run_url"),
    outputSha256: text("output_sha256"),
    note: text("note"),
    by: text("by").notNull(),
    corrects: integer("corrects"),
  },
  (t) => [
    primaryKey({
      name: "experiment_readings_pk",
      columns: [t.userId, t.experimentId, t.n],
    }),
    foreignKey({
      name: "experiment_readings_experiment",
      columns: [t.userId, t.experimentId],
      foreignColumns: [experiments.userId, experiments.id],
    }),
    // These two make the judge readings of an experiment one chain: one begins it, and each
    // later one takes the place of exactly one. `guard_reading` keeps the kind the same.
    uniqueIndex("experiment_readings_first_judge")
      .on(t.userId, t.experimentId)
      .where(sql`${t.kind} = 'judge' and ${t.corrects} is null`),
    uniqueIndex("experiment_readings_corrected_once").on(
      t.userId,
      t.experimentId,
      t.corrects
    ),
    check("experiment_readings_n", sql`${t.n} >= 1`),
    words<ReadingKind>("experiment_readings_kind", t.kind, {
      learn: true,
      judge: true,
      repeat: true,
      live: true,
    }),
    words<ReadingProvenance>("experiment_readings_provenance", t.provenance, {
      lab: true,
      seen: true,
    }),
    check("experiment_readings_days", sql`${t.dataFrom} <= ${t.dataTo}`),
    check(
      "experiment_readings_luck_share",
      sql`${t.luckShare} between 0 and 1`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** `ExperimentStep`. */
export const experimentSteps = ktrader.table(
  "experiment_steps",
  {
    ...ofExperiment(),
    n: integer("n").notNull(),
    text: text("text").notNull(),
    notBefore: date("not_before", { mode: "string" }),
    doneTs: moment("done_ts"),
  },
  (t) => [
    primaryKey({
      name: "experiment_steps_pk",
      columns: [t.userId, t.experimentId, t.n],
    }),
    foreignKey({
      name: "experiment_steps_experiment",
      columns: [t.userId, t.experimentId],
      foreignColumns: [experiments.userId, experiments.id],
    }),
    check("experiment_steps_n", sql`${t.n} >= 1`),
    ...ownedBy(t.accountId),
  ]
)

/** `Strategy`. */
export const strategies = ktrader.table(
  "strategies",
  {
    accountId: accountIdOrOwner(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    thesis: text("thesis").notNull(),
    payer: text("payer"),
    contractTypeId: text("contract_type_id").notNull(),
    /** No foreign key: an experiment is named by its person too. `registerStrategy` looks. */
    originExperimentId: text("origin_experiment_id"),
    createdTs: moment("created_ts").notNull(),
    retiredTs: moment("retired_ts"),
    retiredWhy: text("retired_why"),
  },
  (t) => [
    primaryKey({ name: "strategies_pk", columns: [t.accountId, t.id] }),
    check("strategies_id", sql`${t.id} ~ ${SLUG}`),
    check(
      "strategies_retired",
      sql`(${t.retiredTs} is null) = (${t.retiredWhy} is null)`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** `StrategyVersionRecord`. The body is kept as it was written, and its hash names it. */
export const strategyVersions = ktrader.table(
  "strategy_versions",
  {
    accountId: accountIdOrOwner(),
    id: text("id").notNull(),
    strategyId: text("strategy_id").notNull(),
    n: integer("n").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    contentHash: text("content_hash").notNull(),
    contractTypeId: text("contract_type_id").notNull(),
    minEngineVersion: integer("min_engine_version").notNull(),
    publishedTs: moment("published_ts"),
    withdrawnTs: moment("withdrawn_ts"),
    body: jsonb("body").$type<StrategyBody>().notNull(),
    name: text("name").notNull(),
    note: text("note").notNull(),
    parentVersionId: text("parent_version_id"),
    by: text("by").notNull(),
  },
  (t) => [
    primaryKey({ name: "strategy_versions_pk", columns: [t.accountId, t.id] }),
    foreignKey({
      name: "strategy_versions_strategy",
      columns: [t.accountId, t.strategyId],
      foreignColumns: [strategies.accountId, strategies.id],
    }),
    foreignKey({
      name: "strategy_versions_parent",
      columns: [t.accountId, t.parentVersionId],
      foreignColumns: [t.accountId, t.id],
    }),
    uniqueIndex("strategy_versions_one_hash").on(t.accountId, t.contentHash),
    check("strategy_versions_n", sql`${t.n} >= 1`),
    check(
      "strategy_versions_id",
      sql`${t.id} = ${t.strategyId} || '@' || ${t.n}::text`
    ),
    check(
      "strategy_versions_content_hash",
      sql`${t.contentHash} ~ '^[0-9a-f]{64}$'`
    ),
    // The body names its own shape and contract type, and never a size.
    check(
      "strategy_versions_body",
      sql`coalesce(${t.body} -> 'schemaVersion' = to_jsonb(${t.schemaVersion}) and ${t.body} ->> 'contractTypeId' = ${t.contractTypeId} and ${t.body} -> 'size' is null, false)`
    ),
    check(
      "strategy_versions_withdrawn",
      sql`${t.withdrawnTs} is null or ${t.publishedTs} is not null`
    ),
    ...ownedBy(t.accountId),
  ]
)

/** `ExperimentStrategy`. */
export const experimentStrategies = ktrader.table(
  "experiment_strategies",
  {
    ...ofExperiment(),
    versionId: text("version_id").notNull(),
    role: text("role").$type<ExperimentStrategyRole>().notNull(),
  },
  (t) => [
    primaryKey({
      name: "experiment_strategies_pk",
      columns: [t.userId, t.experimentId, t.versionId, t.role],
    }),
    foreignKey({
      name: "experiment_strategies_experiment",
      columns: [t.userId, t.experimentId],
      foreignColumns: [experiments.userId, experiments.id],
    }),
    foreignKey({
      name: "experiment_strategies_version",
      columns: [t.accountId, t.versionId],
      foreignColumns: [strategyVersions.accountId, strategyVersions.id],
    }),
    index("experiment_strategies_version_id").on(t.accountId, t.versionId),
    words<ExperimentStrategyRole>("experiment_strategies_role", t.role, {
      tests: true,
      produced: true,
      argues_against: true,
    }),
    ...ownedBy(t.accountId),
  ]
)
