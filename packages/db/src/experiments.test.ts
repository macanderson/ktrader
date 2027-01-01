/**
 * The experiment registry. That each function reaches its owner's rows only is in
 * `personal.test.ts`, with every other personal table.
 */
import {
  experimentFingerprint,
  NO_EXPERIMENT_PLAN,
} from "@ktrader/core/experiments"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { checkSchema, type Db, ensureSchema, sqlState } from "./client"
import {
  findExperimentClash,
  listExperiments,
  NO_EXPERIMENT_REGISTRY,
  noteExperimentRepeat,
  readExperiment,
  recordExperimentResult,
  registerExperiment,
} from "./experiments"
import { MIGRATIONS } from "./migrations"
import type { Page } from "./paging"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { experimentWish, NOW } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(() => test.postgres.exec("delete from ktrader.experiments"))

const everyRow = async (): Promise<unknown[]> =>
  (await test.postgres.query("select * from ktrader.experiments order by id"))
    .rows

/** The rows of a page. A test that gets no page stops here. */
const rowsOf = <T>(page: Page<T> | typeof NO_EXPERIMENT_REGISTRY): T[] => {
  if (page === NO_EXPERIMENT_REGISTRY) throw new Error("no registry")
  return page.rows
}
const idsOf = async (
  query: Parameters<typeof listExperiments>[2]
): Promise<string[]> =>
  rowsOf(await listExperiments(db, owner, query)).map(({ id }) => id)

describe("registerExperiment", () => {
  it("adds an experiment as planned, and it is read back whole", async () => {
    const wish = experimentWish({ links: { issue: "issue-1" } })
    const { seen: _, ...told } = wish
    const experiment = {
      ...told,
      ...NO_EXPERIMENT_PLAN,
      fingerprint: experimentFingerprint(wish),
      status: "planned",
      verdict: null,
      result: null,
      luck: null,
      percentADay: null,
      followed: null,
      imported: null,
      repeats: null,
      createdTs: NOW,
      updatedTs: NOW,
    }
    expect(await registerExperiment(db, owner, wish, NOW)).toEqual({
      registered: true,
      experiment,
    })
    expect(await readExperiment(db, owner, wish.id)).toEqual(experiment)
    expect(await readExperiment(db, owner, "none")).toBeNull()
  })

  it("refuses what was tested already, under whatever id and in whatever order or capitals", async () => {
    await registerExperiment(db, owner, experimentWish(), NOW)
    const before = await everyRow()
    const again = experimentWish({
      id: "another-name",
      title: "The same once more",
      subject: "sample-rule",
      variation: { DelaySeconds: 1, exit: " BID<=65" },
      // Having seen it does not make it another experiment.
      seen: [experimentWish().id],
    })
    const clash = {
      kind: "tested_already",
      experiment: { id: experimentWish().id, status: "planned" },
    }
    expect(await findExperimentClash(db, owner, again)).toMatchObject(clash)
    expect(await registerExperiment(db, owner, again, NOW + 1)).toMatchObject({
      registered: false,
      clash,
    })
    expect(await everyRow()).toEqual(before)
  })

  it("refuses an id that another experiment has", async () => {
    await registerExperiment(db, owner, experimentWish(), NOW)
    const before = await everyRow()
    const other = experimentWish({
      subject: "other-rule",
      title: "Something else",
    })
    expect(await registerExperiment(db, owner, other, NOW + 1)).toMatchObject({
      registered: false,
      clash: { kind: "id_taken", experiment: { title: "A sample exit" } },
    })
    expect(await everyRow()).toEqual(before)
  })

  it("refuses one on a subject whose experiments were not all seen, and names those", async () => {
    const variant = (n: number, seen: string[] = []) =>
      experimentWish({ id: `exit-${n}`, variation: { exit: n }, seen })
    await registerExperiment(db, owner, variant(1), NOW)
    await registerExperiment(db, owner, variant(2, ["exit-1"]), NOW + 1)
    await registerExperiment(
      db,
      owner,
      experimentWish({ id: "elsewhere", subject: "other-rule" }),
      NOW + 2
    )
    const before = await everyRow()

    const unseen = async (seen: string[]) => {
      const answer = await registerExperiment(db, owner, variant(3, seen), NOW)
      if (answer === NO_EXPERIMENT_REGISTRY || answer.registered)
        return "registered"
      return answer.clash.kind === "unseen"
        ? answer.clash.experiments.map(({ id }) => id)
        : answer.clash.kind
    }
    // The oldest first, and none of another subject.
    expect(await unseen([])).toEqual(["exit-1", "exit-2"])
    expect(await unseen(["exit-2"])).toEqual(["exit-1"])
    // An id that does not exist counts for nothing.
    expect(await unseen(["exit-1", "exit-9"])).toEqual(["exit-2"])
    expect(await everyRow()).toEqual(before)
    expect(
      await findExperimentClash(db, owner, variant(3, ["exit-1", "exit-2"]))
    ).toBeNull()
    expect(await unseen(["exit-2", "exit-9", "exit-1"])).toBe("registered")
  })

  it("refuses one that another request registered after it had looked", async () => {
    // Stands in for the other request: its row arrives between the look and the insert.
    await test.postgres.exec(`
      create function ktrader.come_first() returns trigger language plpgsql as $$
      begin
        if pg_trigger_depth() = 1 then
          insert into ktrader.experiments
          select (jsonb_populate_record(NEW, '{"id": "came-first"}')).*;
        end if;
        return NEW;
      end $$;
      create trigger come_first before insert on ktrader.experiments
        for each row execute function ktrader.come_first();`)
    try {
      expect(
        await registerExperiment(db, owner, experimentWish(), NOW)
      ).toMatchObject({
        registered: false,
        clash: { kind: "tested_already", experiment: { id: "came-first" } },
      })
      expect(await everyRow()).toHaveLength(1)
    } finally {
      await test.postgres.exec("drop function ktrader.come_first() cascade")
    }
  })
})

describe("recordExperimentResult", () => {
  const { id } = experimentWish()
  beforeEach(async () => {
    await registerExperiment(
      db,
      owner,
      experimentWish({ links: { issue: "issue-1", pullRequests: ["pr-1"] } }),
      NOW
    )
  })

  it("changes what is sent, keeps the rest, and adds the links to those that are there", async () => {
    expect(
      await recordExperimentResult(
        db,
        owner,
        id,
        { status: "running" },
        NOW + 1
      )
    ).toMatchObject({ recorded: true, experiment: { status: "running" } })
    const done = await recordExperimentResult(
      db,
      owner,
      id,
      {
        status: "done",
        verdict: "fails",
        result: "It lost 2 cents a contract.\nOn 40 made-up markets.",
        luck: "One in three.",
        links: { pullRequests: ["pr-1", "pr-2"], runs: ["run-1"] },
      },
      NOW + 2
    )
    const stored = await readExperiment(db, owner, id)
    expect(done).toEqual({ recorded: true, experiment: stored })
    expect(stored).toMatchObject({
      title: "A sample exit",
      status: "done",
      verdict: "fails",
      result: "It lost 2 cents a contract.\nOn 40 made-up markets.",
      luck: "One in three.",
      links: {
        issue: "issue-1",
        pullRequests: ["pr-1", "pr-2"],
        runs: ["run-1"],
      },
      createdTs: NOW,
      updatedTs: NOW + 2,
    })
  })

  it("refuses to call an experiment done without a verdict and a result", async () => {
    const before = await everyRow()
    expect(
      await recordExperimentResult(db, owner, id, { status: "done" }, NOW + 1)
    ).toEqual({
      recorded: false,
      problem: "not_whole",
      missing: ["verdict", "result"],
    })
    expect(
      await recordExperimentResult(
        db,
        owner,
        id,
        { status: "done", verdict: "unclear" },
        NOW + 1
      )
    ).toEqual({ recorded: false, problem: "not_whole", missing: ["result"] })
    expect(await everyRow()).toEqual(before)
  })

  it("says so when there is no such experiment", async () => {
    expect(
      await recordExperimentResult(
        db,
        owner,
        "none",
        { status: "running" },
        NOW
      )
    ).toEqual({ recorded: false, problem: "no_experiment" })
  })
})

describe("the database", () => {
  // What it refuses of a single row is in `migrations.test.ts`, with every other rule.
  const row = (id: string, status: string, verdict: string | null) =>
    test.postgres.query(
      `insert into ktrader.experiments
        (user_id, id, title, question, hypothesis, subject, variation, data, fingerprint, status, verdict, result, links, created_ts, updated_ts)
        values ('owner', $1, 't', 'q', 'h', 'sample-rule', '{}', '{}', 'f', $2, $3, $4, '{}', now(), now())`,
      [id, status, verdict, verdict && "It earned."]
    )
  const codeOf = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => sqlState(error)
    )

  it("refuses the same fingerprint twice", async () => {
    expect(await codeOf(row("by-hand", "planned", null))).toBeNull()
    expect(await codeOf(row("by-hand-again", "planned", null))).toBe("23505")
  })

  it("takes an experiment that is done with its verdict and its result, and not without", async () => {
    expect(await codeOf(row("whole", "done", "passes"))).toBeNull()
    expect(await codeOf(row("half", "done", null))).toBe("23514")
  })
})

describe("listExperiments", () => {
  beforeEach(async () => {
    const add = (
      n: number,
      changes: Parameters<typeof experimentWish>[0] = {}
    ) =>
      registerExperiment(
        db,
        owner,
        experimentWish({
          id: `exit-${n}`,
          question: "Does it pay?",
          variation: { exit: n },
          seen: ["exit-1", "exit-2", "exit-3"],
          ...changes,
        }),
        NOW + n
      )
    await add(1, { title: "Sells EARLY" })
    await add(2, { question: "Does waiting 100% of the time pay?" })
    await add(3, { hypothesis: "An early_exit earns 1 cent more." })
    await add(4, { subject: "other-rule", title: "Another rule" })
    await recordExperimentResult(
      db,
      owner,
      "exit-2",
      { status: "done", verdict: "fails", result: "Lost 3 cents. Early on." },
      NOW + 10
    )
    await recordExperimentResult(
      db,
      owner,
      "exit-3",
      { status: "abandoned", verdict: "unclear" },
      NOW + 11
    )
  })

  it("lists the one registered last first, whatever changed since", async () => {
    expect(await idsOf({})).toEqual(["exit-4", "exit-3", "exit-2", "exit-1"])
    expect(await idsOf(undefined)).toHaveLength(4)
  })

  it("finds a text in the title, the question, the hypothesis, the result and the id, whatever its capitals", async () => {
    expect(await idsOf({ text: "early" })).toEqual([
      "exit-3",
      "exit-2",
      "exit-1",
    ])
    expect(await idsOf({ text: "WAITING" })).toEqual(["exit-2"])
    expect(await idsOf({ text: "another" })).toEqual(["exit-4"])
    expect(await idsOf({ text: "EXIT-4" })).toEqual(["exit-4"])
    expect(await idsOf({ text: "nowhere" })).toEqual([])
  })

  it("takes a percent sign and an underscore as what they are", async () => {
    expect(await idsOf({ text: "100%" })).toEqual(["exit-2"])
    expect(await idsOf({ text: "%" })).toEqual(["exit-2"])
    expect(await idsOf({ text: "early_exit" })).toEqual(["exit-3"])
    expect(await idsOf({ text: "_" })).toEqual(["exit-3"])
  })

  it("filters by subject, status and verdict, and by all at once", async () => {
    expect(await idsOf({ subject: "other-rule" })).toEqual(["exit-4"])
    expect(await idsOf({ status: "planned" })).toEqual(["exit-4", "exit-1"])
    expect(await idsOf({ status: "done" })).toEqual(["exit-2"])
    expect(await idsOf({ verdict: "unclear" })).toEqual(["exit-3"])
    expect(
      await idsOf({ subject: "sample-rule", status: "planned", text: "sells" })
    ).toEqual(["exit-1"])
    expect(await idsOf({ subject: "sample-rule", verdict: "passes" })).toEqual(
      []
    )
  })

  it("goes through every page to the end, each experiment once", async () => {
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: Page<{ id: string }> | typeof NO_EXPERIMENT_REGISTRY =
        await listExperiments(db, owner, { cursor, limit: 3 })
      if (page === NO_EXPERIMENT_REGISTRY) throw new Error("no registry")
      expect(page.rows.length).toBeLessThanOrEqual(3)
      seen.push(...page.rows.map(({ id }) => id))
      cursor = page.next
    } while (cursor !== null && seen.length < 100)
    expect(seen).toEqual(["exit-4", "exit-3", "exit-2", "exit-1"])
  })
})

describe("who asked again", () => {
  it("is noted once for each wish, and found by it", async () => {
    await registerExperiment(db, owner, experimentWish(), NOW)
    expect(await idsOf({ isRepeated: true })).toEqual([])
    const repeat = { ts: NOW + 1, by: "cli", id: "again", title: "Again" }
    await noteExperimentRepeat(db, owner, experimentWish().id, repeat)
    await noteExperimentRepeat(db, owner, experimentWish().id, {
      ...repeat,
      ts: NOW + 2,
    })
    await noteExperimentRepeat(db, owner, "nobody", repeat)
    expect(await readExperiment(db, owner, experimentWish().id)).toMatchObject({
      repeats: [repeat],
      updatedTs: NOW,
    })
    expect(await idsOf({ isRepeated: true })).toEqual([experimentWish().id])
  })
})

it("keeps the growth and what followed, and a later change of the status leaves them", async () => {
  await registerExperiment(db, owner, experimentWish(), NOW)
  const told = { percentADay: 0.4, followed: { kind: "nothing" } } as const
  const record = (standing: object) =>
    recordExperimentResult(
      db,
      owner,
      experimentWish().id,
      { status: "running", ...standing },
      NOW + 1
    )
  await record(told)
  await record({})
  expect(await readExperiment(db, owner, experimentWish().id)).toMatchObject(
    told
  )
})

describe.each([
  ["0015_experiments", "the table"],
  ["0016_experiment_origin", "its newer columns"],
])("in a database from before %s, without %s", (tagOfMigration) => {
  let old: TestDatabase
  beforeAll(async () => {
    old = await openTestDatabase()
    const at = MIGRATIONS.findIndex(({ tag }) => tag === tagOfMigration)
    expect(at).toBeGreaterThan(0)
    await ensureSchema(old.db, MIGRATIONS.slice(0, at))
  })
  afterAll(() => old.close())

  it("the app and the bot run on: the migration can wait", async () => {
    await expect(checkSchema(old.db)).resolves.toBeUndefined()
  })

  it("every function says that there is no registry, and none throws", async () => {
    const wish = experimentWish()
    expect([
      await findExperimentClash(old.db, owner, wish),
      await registerExperiment(old.db, owner, wish, NOW),
      await recordExperimentResult(
        old.db,
        owner,
        wish.id,
        { status: "running" },
        NOW
      ),
      await readExperiment(old.db, owner, wish.id),
      await listExperiments(old.db, owner),
    ]).toEqual(Array.from({ length: 5 }, () => NO_EXPERIMENT_REGISTRY))
    // The connection is sound afterwards: a transaction that failed left nothing open.
    expect(await readExperiment(old.db, owner, wish.id)).toBe(
      NO_EXPERIMENT_REGISTRY
    )
  })
})
