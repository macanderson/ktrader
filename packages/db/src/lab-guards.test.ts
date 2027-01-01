/**
 * What the database refuses of the Lab's rows whoever asks, with plain SQL and without
 * `experiments.ts`, `experiment-readings.ts` or `strategies.ts` (migration 0017).
 */
import { sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { type Db, ensureSchema, sqlState } from "./client"
import { addReading } from "./experiment-readings"
import { registerExperiment } from "./experiments"
import { ruleBrokenBy } from "./refusals"
import {
  addStrategyVersion,
  linkExperimentStrategy,
  registerStrategy,
} from "./strategies"
import { withAccount, withOperator } from "./tenancy"
import { OPERATOR } from "./testing/accounts"
import {
  deployAndSignIn,
  openTestDatabase,
  SETUP_NAMES,
  signInAsOwner,
  type TestDatabase,
} from "./testing/database"
import {
  experimentWish,
  NOW,
  readingWish,
  strategyWish,
  versionWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const TS = "'2026-12-28T13:15:00Z'"
const SUPERUSER = "a superuser"
/** Who may do everything with the tables, so that only a trigger stands in the way. */
const ALL_RIGHTS: readonly string[] = [SUPERUSER, "the owner of the tables"]
/** `restrict_violation` of a trigger, and "this login may not do this at all". */
const REFUSED = "23001"
const NO_RIGHT = "42501"

/** Every field of the plan, with a value that it can take. */
const PLAN_VALUES: Record<string, string> = {
  mechanism: "'x'",
  kill_if: "'x'",
  seen_before: "'x'",
  known_inputs: "'x'",
  test_plan: "'x'",
  luck_plan: "'x'",
  worth: "'x'",
  decides: `'{"metric": "m", "unit": "u", "bar": 1, "direction": "at_most", "baseline": null}'`,
  follows_id: "'another-exit'",
  not_before: "'2026-12-01'",
  waits_for: "'x'",
  origin: "'x'",
}

/** Two experiments, and a strategy version that is not published, with a link. */
async function fillIn(db: Db): Promise<void> {
  const another = { id: "another-exit", subject: "another-rule" }
  await registerExperiment(db, owner, experimentWish(another), NOW)
  await registerExperiment(db, owner, experimentWish(), NOW)
  await registerStrategy(db, owner, strategyWish(), NOW)
  await addStrategyVersion(db, owner, "sample-strategy", versionWish(0))
  await linkExperimentStrategy(db, owner, {
    experimentId: another.id,
    versionId: "sample-strategy@1",
    role: "tests",
  })
}

/** What came of a statement: null, or the code and the rule that refused it. */
type Outcome = { code: string | null; rule: string | null } | null
const outcome = (work: Promise<unknown>): Promise<Outcome> =>
  work.then(
    () => null,
    (error: unknown) => ({ code: sqlState(error), rule: ruleBrokenBy(error) })
  )

const plan = (column: string, value: string) =>
  `update ktrader.experiments set ${column} = ${value} where id = 'sample-exit-65'`
const standing = (status: string, verdict: string) =>
  `update ktrader.experiments set status = '${status}', verdict = '${verdict}', result = 'R' where id = 'sample-exit-65'`
const judge = (n: number, passed: boolean | null, corrects: number | null) =>
  `insert into ktrader.experiment_readings (user_id, experiment_id, n, kind, ts, data_to, metric, unit, provenance, by, passed, corrects)
   values ('owner', 'sample-exit-65', ${n}, 'judge', ${TS}, '2026-11-30', 'm', 'u', 'lab', 'tester', ${String(passed)}, ${String(corrects)})`
const version = (set: string) => `update ktrader.strategy_versions set ${set}`

describe.each([...SETUP_NAMES, SUPERUSER] as const)("for %s", (login) => {
  let test: TestDatabase
  const run = (statement: string) =>
    outcome(test.db.execute(sql.raw(statement)))
  beforeAll(async () => {
    test = await openTestDatabase()
    if (login === SUPERUSER) await ensureSchema(test.db)
    else {
      await signInAsOwner(test)
      await deployAndSignIn(test, login)
    }
    await fillIn(test.db)
  })
  afterAll(() => test.close())

  /** Refused by a trigger. A login without the right gets no further than that. */
  const expectRefused = (found: Outcome, rule: string | null) => {
    if (found?.code === NO_RIGHT && !ALL_RIGHTS.includes(login)) return
    expect(found).toEqual({ code: REFUSED, rule })
  }

  it("a plan changes until there is a reading, and no field of it afterwards", async () => {
    for (const [column, value] of Object.entries(PLAN_VALUES))
      expect(await run(plan(column, value)), column).toBeNull()

    expect(
      await addReading(test.db, owner, readingWish({ kind: "learn" }), NOW)
    ).toMatchObject({ added: true })
    const fixed: Record<string, string> = {
      user_id: "'x'",
      id: "'x'",
      ...Object.fromEntries(
        Object.keys(PLAN_VALUES).map((column) => [column, "null"])
      ),
      question: "'x'",
      hypothesis: "'x'",
      subject: "'x'",
      variation: "'{}'",
      data: "'{}'",
      fingerprint: "'x'",
      created_ts: TS.replace("28", "27"),
      registered_by: "'x'",
    }
    for (const [column, value] of Object.entries(fixed))
      expect(await run(plan(column, value)), column).toEqual({
        code: REFUSED,
        rule: "experiments_plan_is_fixed",
      })
    // How it stands is no part of the plan.
    const open: Record<string, string> = {
      title: "'x'",
      status: "'running'",
      verdict: "'unclear'",
      result: "'x'",
      luck: "'x'",
      percent_a_day: "0.1",
      followed: `'{"kind": "nothing"}'`,
      links: `'{"issue": "x"}'`,
      repeats: "'[]'",
      updated_ts: "now()",
    }
    for (const [column, value] of Object.entries(open))
      expect(await run(plan(column, value)), column).toBeNull()
    // The import of the old record marks it once, with the day of that record.
    const mark = (line: number, day: string) =>
      run(
        plan("imported", `'{"line": ${String(line)}}', created_ts = '${day}'`)
      )
    expect(await mark(1, "2026-12-20")).toBeNull()
    for (const [line, day] of [
      [2, "2026-12-20"],
      [1, "2026-12-21"],
    ] as const)
      expect(await mark(line, day)).toEqual({
        code: REFUSED,
        rule: "experiments_plan_is_fixed",
      })
    // A new column belongs in one of the two lists, and in `guard_experiment` when it is fixed.
    const { rows } = await test.postgres.query<{ name: string }>(
      "select attname as name from pg_attribute where attrelid = 'ktrader.experiments'::regclass and attnum > 0 and not attisdropped order by 1"
    )
    expect(rows.map(({ name }) => name)).toEqual(
      [
        ...["account_id", "imported"],
        ...Object.keys(fixed),
        ...Object.keys(open),
      ].sort()
    )
  })

  it("a second judge reading has to name the first, and each is corrected once", async () => {
    expect(await run(judge(2, true, null))).toBeNull()
    expect(await run(judge(3, true, null))).toEqual({
      code: "23505",
      rule: "experiment_readings_first_judge",
    })
    // The first one is no judge reading, and there is no ninth.
    for (const corrects of [1, 9])
      expect(await run(judge(3, true, corrects))).toEqual({
        code: REFUSED,
        rule: "experiment_readings_corrects",
      })
    expect(await run(judge(3, true, 2))).toBeNull()
    expect(await run(judge(4, true, 2))).toEqual({
      code: "23505",
      rule: "experiment_readings_corrected_once",
    })
    expect(
      await run(judge(1, true, null).replace("sample-exit-65", "none"))
    ).toEqual({ code: "23503", rule: "experiment_readings_experiment" })
  })

  it("a judge reading ends within the days of its experiment, and any other one need not", async () => {
    for (const day of ["'2026-12-01'", "'infinity'", "null"]) {
      const late = judge(4, true, 3).replace("'2026-11-30'", day)
      expect(await run(late)).toEqual({
        code: REFUSED,
        rule: "experiment_readings_within_data",
      })
      // Past this rule: what stops it is that a live reading corrects no judge.
      expect(await run(late.replace("'judge'", "'live'"))).toEqual({
        code: REFUSED,
        rule: "experiment_readings_corrects",
      })
    }
  })

  it("an experiment is not done against its judge reading, from either side", async () => {
    const contradicts = {
      code: REFUSED,
      rule: "experiments_verdict_fits_judge",
    }
    expect(await run(standing("done", "fails"))).toEqual(contradicts)
    expect(await run(standing("done", "passes"))).toBeNull()
    expect(await run(judge(4, false, 3))).toEqual(contradicts)
    expect(await run(standing("running", "passes"))).toBeNull()
    expect(await run(judge(4, false, 3))).toBeNull()
    expect(await run(standing("done", "passes"))).toEqual(contradicts)
    expect(await run(standing("done", "unclear"))).toBeNull()
    expect(await run(standing("done", "fails"))).toBeNull()
  })

  it("a reading never changes and never goes", async () => {
    for (const statement of [
      "update ktrader.experiment_readings set value = 1",
      "update ktrader.experiment_readings set note = 'x' where n = 1",
      "delete from ktrader.experiment_readings where n = 1",
      "truncate ktrader.experiment_readings",
    ])
      expectRefused(await run(statement), null)
  })

  it("a version never changes but for its two dates, each set once", async () => {
    const rule = "strategy_versions_never_change"
    const everythingElse = async () => {
      for (const set of [
        `body = body || '{"cooldown": 9}'`,
        "content_hash = repeat('0', 64)",
        "name = 'x'",
        "note = 'x'",
        "by = 'x'",
        "min_engine_version = 9",
      ])
        expectRefused(await run(version(set)), rule)
      expectRefused(await run("delete from ktrader.strategy_versions"), rule)
      expectRefused(
        await run("truncate ktrader.strategy_versions cascade"),
        null
      )
    }
    await everythingElse()
    for (const column of ["published_ts", "withdrawn_ts"]) {
      expect(await run(version(`${column} = ${TS}`))).toBeNull()
      for (const value of ["now()", "null"])
        expect(await run(version(`${column} = ${value}`))).toEqual({
          code: REFUSED,
          rule,
        })
    }
    await everythingElse()
  })

  it("a link never changes and never goes", async () => {
    for (const statement of [
      "update ktrader.experiment_strategies set role = 'produced'",
      "delete from ktrader.experiment_strategies",
      "truncate ktrader.experiment_strategies",
    ])
      expectRefused(await run(statement), null)
  })

  it("a strategy never goes, and is retired once", async () => {
    const rule = "strategies_only_retired"
    const set = (what: string) => `update ktrader.strategies set ${what}`
    expectRefused(await run("delete from ktrader.strategies"), rule)
    expectRefused(await run("truncate ktrader.strategies cascade"), null)
    expectRefused(await run(set("thesis = 'x'")), rule)
    expect(await run(set(`retired_ts = ${TS}, retired_why = 'x'`))).toBeNull()
    for (const again of [
      "retired_ts = now()",
      "retired_why = 'y'",
      "retired_ts = null, retired_why = null",
    ])
      expect(await run(set(again))).toEqual({ code: REFUSED, rule })
    expectRefused(await run("delete from ktrader.strategies"), rule)
  })
})

it("ktrader_runtime has no right to remove a row that stays, when it was there first", async () => {
  const test = await openTestDatabase()
  try {
    await signInAsOwner(test)
    await deployAndSignIn(test, "ktrader_runtime, made before accounts")
    const { rows } = await test.postgres.query<{ name: string }>(
      `select relname as name from pg_class
       where relnamespace = 'ktrader'::regnamespace and relkind = 'r'
         and relname in ('experiment_readings', 'experiment_steps', 'experiment_strategies', 'strategies', 'strategy_versions')
         and (has_table_privilege(oid, 'DELETE') or has_table_privilege(oid, 'UPDATE'))`
    )
    expect(rows).toEqual([{ name: "experiment_steps" }])
  } finally {
    await test.close()
  }
})

describe("for the two roles of the app", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
    await ensureSchema(test.db)
    await fillIn(test.db)
    await addReading(test.db, owner, readingWish(), NOW)
  })
  afterAll(() => test.close())

  const ROLES = {
    ktrader_app: (statement: string) =>
      withAccount(
        { accountId: "owner", userId: "owner", role: "owner" },
        ({ db }) => db.execute(sql.raw(statement)),
        test.db
      ),
    ktrader_operator: (statement: string) =>
      withOperator(
        OPERATOR,
        "test",
        ({ db }) => db.execute(sql.raw(statement)),
        test.db
      ),
  }
  const rows = async () =>
    (
      await test.postgres.exec(
        "select * from ktrader.experiments order by id; select * from ktrader.experiment_readings; select * from ktrader.strategy_versions;"
      )
    ).map((result) => result.rows)

  it.each(Object.keys(ROLES) as (keyof typeof ROLES)[])(
    "%s changes neither a reading, nor a fixed plan, nor a body",
    async (role) => {
      const before = await rows()
      for (const [statement, code] of [
        ["update ktrader.experiment_readings set value = 1", NO_RIGHT],
        ["delete from ktrader.experiment_readings", NO_RIGHT],
        [version("body = '{}'"), NO_RIGHT],
        ["delete from ktrader.strategy_versions", NO_RIGHT],
        [plan("kill_if", "'x'"), REFUSED],
        [standing("done", "fails"), REFUSED],
      ] as const)
        expect(await outcome(ROLES[role](statement)), statement).toMatchObject({
          code,
        })
      expect(await rows()).toEqual(before)
    }
  )
})
