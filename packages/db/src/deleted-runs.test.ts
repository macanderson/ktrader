import type { SignalEntry, SignalLine } from "@ktrader/core"
import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { type Db, ensureSchema, sqlState } from "./client"
import { deleteWholeRun, listDeletedRuns, withoutRuns } from "./deleted-runs"
import { MIGRATIONS } from "./migrations"
import {
  getRun,
  listEquity,
  listFills,
  listOrders,
  listRuns,
  saveBotHistory,
} from "./personal"
import { botFills, botRuns } from "./schema"
import { addTenant } from "./testing/accounts"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "./testing/database"
import { fill, NOW, order, run } from "./testing/samples"
import type { Viewer } from "./viewer"

const ME: Viewer = { userId: "owner", role: "owner" }
const OTHER: Viewer = {
  userId: "other",
  role: "member",
  accountId: "other",
}

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  await startOver(test)
  await addTenant(db, OTHER)
})

const historyOf = (id: string, changes: Parameters<typeof run>[0] = {}) => ({
  run: run({ id, ...changes }),
  orders: [order()],
  fills: [fill()],
  equity: [{ ts: NOW, pnl: 5 }],
})
const save = (id: string, changes?: Parameters<typeof run>[0], who = ME) =>
  saveBotHistory(db, who, historyOf(id, changes))

/** How many rows the four tables have of a run. */
async function rowsOf(id: string, who = ME): Promise<number[]> {
  const cursor = { cursor: null, limit: 10 }
  return [
    (await getRun(db, who, id)) === null ? 0 : 1,
    (await listOrders(db, who, id, cursor)).rows.length,
    (await listFills(db, who, id, cursor)).rows.length,
    (await listEquity(db, who, id)).length,
  ]
}

const codeOf = (work: PromiseLike<unknown>) =>
  Promise.resolve(work).then(
    () => null,
    (error: unknown) => sqlState(error)
  )

describe("deleting a run", () => {
  it("takes everything of this run and nothing of another", async () => {
    await save("gone", { endedTs: NOW + 1 })
    await save("stays")
    await save("gone", {}, OTHER)
    expect(await deleteWholeRun(db, ME, "gone")).toBe(true)
    expect(await rowsOf("gone")).toEqual([0, 0, 0, 0])
    expect(await rowsOf("stays")).toEqual([1, 1, 1, 1])
    expect(await rowsOf("gone", OTHER)).toEqual([1, 1, 1, 1])
    expect(await listDeletedRuns(db, ME)).toEqual([
      {
        runId: "gone",
        startedTs: NOW,
        endedTs: NOW + 1,
        deletedTs: expect.any(Number) as number,
      },
    ])
    expect(await listDeletedRuns(db, OTHER)).toEqual([])
  })

  it("answers false for a run that is not there, a second time too", async () => {
    expect(await deleteWholeRun(db, ME, "none")).toBe(false)
    await save("gone")
    await deleteWholeRun(db, ME, "gone")
    expect(await deleteWholeRun(db, ME, "gone")).toBe(false)
  })

  it("answers false to the slower of two that delete the same run at once", async () => {
    await save("gone")
    const both = [
      deleteWholeRun(db, ME, "gone"),
      deleteWholeRun(db, ME, "gone"),
    ]
    expect(await Promise.all(both)).toEqual([true, false])
    expect(await rowsOf("gone")).toEqual([0, 0, 0, 0])
    expect(await listDeletedRuns(db, ME)).toHaveLength(1)
  })

  it("lets a bot that runs send rows of it on, and keeps none of them", async () => {
    await save("gone")
    await deleteWholeRun(db, ME, "gone")
    await save("gone", { updatedTs: NOW + 1, pnl: 7 })
    expect(await rowsOf("gone")).toEqual([0, 0, 0, 0])
    // What comes with it for the next run is kept.
    await save("next")
    expect(await rowsOf("next")).toEqual([1, 1, 1, 1])
  })
})

describe("the database itself", () => {
  it.each(["live", "demo"] as const)(
    "deletes a run in the mode %s once it has ended, and refuses it before",
    async (mode) => {
      await save("open", { mode })
      expect(await deleteWholeRun(db, ME, "open")).toBe(false)
      const at = sql`now()`
      expect(
        await codeOf(
          db.execute(
            sql`insert into ktrader.deleted_runs values ('owner', 'owner', 'open', ${at}, null, ${at})`
          )
        )
      ).toBe("23001")
      expect(await codeOf(db.update(botRuns).set({ mode: "paper" }))).toBe(
        "23001"
      )
      expect(await rowsOf("open")).toEqual([1, 1, 1, 1])

      await save("ended", { mode, endedTs: NOW + 1 })
      expect(await deleteWholeRun(db, ME, "ended")).toBe(true)
      expect(await rowsOf("ended")).toEqual([0, 0, 0, 0])
      expect(await rowsOf("open")).toEqual([1, 1, 1, 1])
      expect(await listDeletedRuns(db, ME)).toMatchObject([
        { runId: "ended", endedTs: NOW + 1 },
      ])
    }
  )

  it("still refuses an ended run on an exchange from before migration 0014", async () => {
    const old = await openTestDatabase()
    try {
      const at = MIGRATIONS.findIndex(
        ({ tag }) => tag === "0014_delete_ended_exchange_runs"
      )
      await ensureSchema(old.db, MIGRATIONS.slice(0, at))
      await saveBotHistory(
        old.db,
        ME,
        historyOf("kept", { mode: "live", endedTs: NOW + 1 })
      )
      expect(await codeOf(deleteWholeRun(old.db, ME, "kept"))).toBe("23001")
      await ensureSchema(old.db)
      expect(await deleteWholeRun(old.db, ME, "kept")).toBe(true)
    } finally {
      await old.close()
    }
  })

  it("refuses to take out or change a part of a run", async () => {
    await save("kept")
    for (const table of ["bot_runs", "bot_orders", "bot_fills", "bot_equity"])
      expect(
        await codeOf(db.execute(sql.raw(`delete from ktrader.${table}`))),
        table
      ).toBe("23001")
    expect(await codeOf(db.update(botFills).set({ price: 1 }))).toBe("23001")
    expect(
      await codeOf(db.execute(sql`update ktrader.bot_equity set pnl = 99`))
    ).toBe("23001")
    expect(await rowsOf("kept")).toEqual([1, 1, 1, 1])
  })

  it("keeps what was deleted deleted", async () => {
    await save("gone")
    await deleteWholeRun(db, ME, "gone")
    expect(
      await codeOf(db.execute(sql`delete from ktrader.deleted_runs`))
    ).toBe("23001")
  })

  it("goes on with the runs from before it knew this", async () => {
    const old = await openTestDatabase()
    try {
      const at = MIGRATIONS.findIndex(({ tag }) => tag === "0012_deleted_runs")
      await ensureSchema(old.db, MIGRATIONS.slice(0, at))
      await saveBotHistory(old.db, ME, historyOf("before"))
      expect(await listDeletedRuns(old.db, ME)).toEqual([])
      await ensureSchema(old.db)
      await saveBotHistory(
        old.db,
        ME,
        historyOf("before", { updatedTs: NOW + 1, endedTs: NOW + 1 })
      )
      const [row] = await old.db
        .select({ endedTs: botRuns.endedTs })
        .from(botRuns)
        .where(eq(botRuns.id, "before"))
      expect(row).toEqual({ endedTs: NOW + 1 })
      expect(await deleteWholeRun(old.db, ME, "before")).toBe(true)
      const { rows } = await listRuns(old.db, ME, { limit: 5 })
      expect(rows).toEqual([])
    } finally {
      await old.close()
    }
  })
})

describe("the lines of a deleted run in the signal log", () => {
  /** Only what tells a line's run. */
  const entries = (
    [
      { kind: "run", runId: "r1" },
      { kind: "signal", runId: "r1" },
      { kind: "run", runId: "r2" },
      { kind: "signal", runId: "r2" },
      { kind: "quote", signal: 2 },
      { kind: "fill", signal: 2, clientId: "r1-T-1" },
      { kind: "quote", signal: 4 },
      { kind: "order", signal: 4, clientId: "r2x-T-1" },
      { kind: "stop", runId: "r2" },
    ] as unknown as SignalLine[]
  ).map((line, index): SignalEntry => ({
    seq: index + 1,
    prev: "",
    hash: "",
    line,
  }))
  const left = (from: number, ...runs: string[]) =>
    withoutRuns(entries.slice(from), runs).map(({ seq }) => seq)

  it("are left out, with everything about their signals", () => {
    expect(left(0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(left(0, "r1")).toEqual([3, 4, 7, 8, 9])
    expect(left(0, "r2")).toEqual([1, 2, 5, 6])
    expect(left(0, "r1", "r2")).toEqual([])
  })

  it("are known by their orders when the signal came before", () => {
    expect(left(5, "r1")).toEqual([7, 8, 9])
    expect(left(7, "r2")).toEqual([])
  })
})
