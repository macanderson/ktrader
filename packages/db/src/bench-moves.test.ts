/** The log of moves of the bench in Postgres: what comes back, two jobs at once, whose rows they are, and that none is changed. */
import type { BenchMove } from "@ktrader/core/bench/moves"
import { sql } from "drizzle-orm"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import {
  addBenchMoves,
  type BenchMovesAsked,
  listBenchMoves,
  logBenchMoves,
  newestBenchMoves,
  NO_BENCH_LOG,
} from "./bench-moves"
import { type Db, ensureSchema, sqlState } from "./client"
import { MIGRATIONS } from "./migrations"
import { withAccount, withOperator } from "./tenancy"
import {
  customer,
  fillAccount,
  fillCatalog,
  OPERATOR,
} from "./testing/accounts"
import {
  deployAndSignIn,
  openTestDatabase,
  SETUP_NAMES,
  signInAsOwner,
  startOver,
  type TestDatabase,
} from "./testing/database"
import { benchMove, NOW } from "./testing/samples"
import { getViewer, type Viewer } from "./viewer"

const HOUR = 3_600_000
const ALL: BenchMovesAsked = { state: null, series: null, kept: [], most: 10 }

const open: TestDatabase[] = []
const start = async (): Promise<TestDatabase> => {
  const test = await openTestDatabase()
  open.push(test)
  return test
}
afterAll(() => Promise.all(open.map((test) => test.close())))

/** One leg: it goes to each of these states, an hour apart. */
const history = (
  states: readonly BenchMove["to"][],
  leg: Partial<BenchMove> = {}
): BenchMove[] =>
  states.map((to, at) =>
    benchMove({
      ...leg,
      ...{ n: at + 1, from: states[at - 1] ?? null, to, at: NOW + at * HOUR },
    })
  )

describe("the log", () => {
  let test: TestDatabase
  let owner: Viewer
  beforeAll(async () => {
    test = await start()
    await ensureSchema(test.db)
    owner = await getViewer()
  })
  beforeEach(() => startOver(test))

  const add = (moves: readonly BenchMove[]) =>
    addBenchMoves(test.db, owner, moves)
  const list = async (asked: Partial<BenchMovesAsked> = {}) => {
    const rows = await listBenchMoves(test.db, owner, { ...ALL, ...asked })
    if (rows === NO_BENCH_LOG) throw new Error(rows)
    return rows
  }

  it("gives back what was added, the newest first", async () => {
    const moves = [
      ...history(["paper", "live", "resting"]),
      benchMove({
        ...{ series: "OTHERS", version: null, experiment: null },
        ...{ at: NOW - HOUR, candidate: null, numbers: {}, bots: [] },
      }),
    ]
    expect(await add(moves)).toBe(4)
    expect(await list()).toEqual([moves[2], moves[1], moves[0], moves[3]])
    expect(await list({ most: 2 })).toEqual([moves[2], moves[1]])
  })

  it("has the furthest first where one look saw several, whatever the order that they came in", async () => {
    const at = (to: BenchMove["to"], series: string) =>
      benchMove({ to, series })
    const seen = [
      ...[at("idle", "A"), at("live", "C"), at("paper", "A1"), at("live", "B")],
    ]
    await add(seen)
    expect((await list()).map(({ to, series }) => [to, series])).toEqual([
      ...[
        ["live", "B"],
        ["live", "C"],
        ["paper", "A1"],
        ["idle", "A"],
      ],
    ])
  })

  it("keeps one row where two jobs saw the same change, and what the slower one adds besides", async () => {
    const [first, second] = history(["paper", "live"]) as [BenchMove, BenchMove]
    await add([first])
    const slower = { ...second, at: second.at + 1, why: "Later." }
    const other = benchMove({ series: "OTHERS" })
    const added = await Promise.all([add([second]), add([slower, other])])
    expect(added).toEqual([1, 1])
    expect(await list({ series: "TESTS" })).toEqual([second, first])
    expect(await add([second, slower, other])).toBe(0)
  })

  it("says where every leg stands", async () => {
    const one = history(["paper", "live", "resting"])
    const other = history(["paper", "idle"], { series: "OTHERS" })
    const third = history(["candidate"], { hash: "b".repeat(64) })
    await add([...one, ...other, ...third])
    expect(await newestBenchMoves(test.db, owner)).toEqual([
      ...[other[1], one[2], third[0]],
    ])
  })

  it("finds the moves into a state and out of it, and those of one series", async () => {
    await add([
      ...history(["paper", "live", "resting"]),
      ...history(["paper"], { series: "OTHERS" }),
    ])
    const found = async (asked: Partial<BenchMovesAsked>) =>
      (await list(asked)).map(({ series, n }) => `${series} ${n.toString()}`)
    expect(await found({ state: "live" })).toEqual(["TESTS 3", "TESTS 2"])
    expect(await found({ series: "OTHERS" })).toEqual(["OTHERS 1"])
    expect(await found({ state: "live", series: "OTHERS" })).toEqual([])
  })

  it("leaves out what is kept before it counts, for that leg and from that moment on", async () => {
    const mine = history(["paper", "live", "resting"])
    const others = history(["paper", "live", "resting"], { series: "OTHERS" })
    await add([...mine, ...others])
    const kept = [{ hash: "a".repeat(64), series: "TESTS", from: NOW + HOUR }]
    expect(await list({ kept, most: 3 })).toEqual([
      ...[others[2], others[1], others[0]],
    ])
    expect(await list({ kept })).toHaveLength(4)
    expect(await list({ kept, series: "TESTS" })).toEqual([mine[0]])
  })

  describe("written by a job", () => {
    const legs = async () =>
      (await list({ most: 100 })).map(({ series }) => series).sort()
    /** Refuses the rows of this series, as a rule of the table would. */
    const refuse = async (series: string): Promise<void> => {
      await test.postgres.exec(
        `alter table ktrader.bench_moves add constraint made_up check (series <> '${series}')`
      )
    }
    afterEach(() =>
      test.postgres.exec(
        "alter table ktrader.bench_moves drop constraint if exists made_up"
      )
    )
    const moves = ["A", "B", "C"].map((series) => benchMove({ series }))

    it("has the rows, and nothing of the one that is tried first", async () => {
      expect(await logBenchMoves(test.db, owner, [])).toBe("logged")
      expect(await legs()).toEqual([])
      // The same rows twice. One after the other: this database has one connection.
      const two = [1, 2].map(() => logBenchMoves(test.db, owner, moves))
      expect(await Promise.all(two)).toEqual(["logged", "logged"])
      expect(await legs()).toEqual(["A", "B", "C"])
    })

    it("leaves out a row that is refused, says nothing of it, and has the others", async () => {
      await refuse("B")
      expect(await logBenchMoves(test.db, owner, moves)).toBe("logged")
      expect(await legs()).toEqual(["A", "C"])
    })

    it("fails with rows and without when the log takes none", async () => {
      const nobody: Viewer = { ...customer(1), accountId: "nobody" }
      for (const some of [[], moves])
        await expect(logBenchMoves(test.db, nobody, some)).rejects.toThrow(
          "Failed query"
        )
      expect(await legs()).toEqual([])
    })

    type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]
    /** The database, which calls `before` ahead of each part of a transaction: the try, all rows, or one. */
    const watched = (before: (tx: Tx) => Promise<unknown>): Db =>
      new Proxy(test.db, {
        get: (db, name) =>
          name !== "transaction"
            ? (Reflect.get(db, name) as unknown)
            : (work: (tx: Tx) => Promise<unknown>) =>
                db.transaction((tx) => {
                  const part = tx.transaction.bind(tx)
                  tx.transaction = (...asked) =>
                    before(tx).then(() => part(...asked))
                  return work(tx)
                }),
      })

    it("holds its lock before it tries or writes anything, with rows and without", async () => {
      for (const some of [[], moves]) {
        const held: unknown[] = []
        const db = watched(async (tx) => {
          const rows = await tx
            .select({ lock: sql<number>`objid::int` })
            .from(sql`pg_locks`)
            .where(sql`locktype = 'advisory' and granted`)
          held.push(rows)
        })
        expect(await logBenchMoves(db, owner, some)).toBe("logged")
        expect(held).toEqual([[{ lock: 5_842_919 }], [{ lock: 5_842_919 }]])
      }
    })

    it("has none of the rows when the connection is lost between two of them", async () => {
      await refuse("B")
      let parts = 0
      // The try, all rows, A, and then it is gone.
      const losing = watched(() =>
        ++parts > 3
          ? Promise.reject(new Error("The connection is gone."))
          : Promise.resolve()
      )
      await expect(logBenchMoves(losing, owner, moves)).rejects.toThrow(
        "The connection is gone."
      )
      expect(parts).toBe(4)
      expect(await legs()).toEqual([])
    })
  })

  it("takes many rows at once", async () => {
    const many = Array.from({ length: 2_500 }, (_, at) =>
      benchMove({ series: `S${at.toString()}` })
    )
    expect(await add(many)).toBe(2_500)
  })

  it("is each account's own", async () => {
    await fillCatalog(test.db)
    await fillAccount(test.db, 1)
    await add([benchMove({ name: "The owner's" })])
    const of = (rows: BenchMove[] | typeof NO_BENCH_LOG) =>
      rows === NO_BENCH_LOG ? rows : rows.map(({ name }) => name)
    expect(of(await list())).toEqual(["The owner's"])
    expect(of(await listBenchMoves(test.db, customer(1), ALL))).toEqual([
      "Move 1",
    ])
    expect(
      of(
        await withAccount(
          customer(2),
          ({ db }) => newestBenchMoves(db, customer(1)),
          test.db
        )
      )
    ).toEqual([])
  })
})

describe.each(SETUP_NAMES)("for %s", (setup) => {
  it("adds and reads, and changes nothing", async () => {
    const test = await start()
    await signInAsOwner(test)
    await deployAndSignIn(test, setup)
    const owner = await getViewer()
    const row = benchMove()
    expect(await logBenchMoves(test.db, owner, [row])).toBe("logged")

    const as = { accountId: "owner", userId: "owner", role: "owner" } as const
    const logins = [
      (statement: string) => test.db.execute(sql.raw(statement)),
      (statement: string) =>
        withAccount(as, ({ db }) => db.execute(sql.raw(statement)), test.db),
      (statement: string) =>
        withOperator(
          OPERATOR,
          "test",
          ({ db }) => db.execute(sql.raw(statement)),
          test.db
        ),
    ]
    for (const run of logins)
      for (const statement of [
        "update ktrader.bench_moves set to_state = 'idle'",
        "delete from ktrader.bench_moves",
        "truncate ktrader.bench_moves",
      ]) {
        const code = await run(statement).then(() => null, sqlState)
        // No right to it, or the trigger.
        expect(["42501", "23001"], statement).toContain(code)
      }
    expect(await listBenchMoves(test.db, owner, ALL)).toEqual([row])
  })
})

it("gives no login of the app a right to change or remove a row, beside the triggers", async () => {
  const test = await start()
  await signInAsOwner(test)
  // Its default rights on a new table are all of them (`scripts/logins.sql`).
  await deployAndSignIn(test, "ktrader_runtime, made before accounts")
  const { rows } = await test.postgres.query<{ login: string; may: string[] }>(
    `select login, array_agg(may order by may) as may
     from unnest(array['ktrader_app', 'ktrader_operator', 'ktrader_runtime']) login,
       unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) may
     where has_table_privilege(login, 'ktrader.bench_moves', may)
     group by login order by login`
  )
  const may = ["INSERT", "SELECT"]
  expect(rows).toEqual([
    { login: "ktrader_app", may },
    { login: "ktrader_operator", may },
    { login: "ktrader_runtime", may },
  ])
})

it("says that there is none in a database from before migration 0025", async () => {
  const test = await start()
  await ensureSchema(
    test.db,
    MIGRATIONS.slice(
      0,
      MIGRATIONS.findIndex(({ tag }) => tag === "0025_bench_moves")
    )
  )
  const owner = await getViewer()
  expect(await newestBenchMoves(test.db, owner)).toBe(NO_BENCH_LOG)
  expect(await listBenchMoves(test.db, owner, ALL)).toBe(NO_BENCH_LOG)
  expect(await addBenchMoves(test.db, owner, [benchMove()])).toBe(NO_BENCH_LOG)
  for (const moves of [[], [benchMove()]])
    expect(await logBenchMoves(test.db, owner, moves)).toBe(NO_BENCH_LOG)
})
