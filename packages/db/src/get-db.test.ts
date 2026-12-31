import { createHash } from "node:crypto"

import type * as Pg from "pg"
import { describe, expect, it, vi } from "vitest"

import { getDb, poolLimits, SchemaError } from "./client"
import { MIGRATIONS } from "./migrations"

const { asked, log } = vi.hoisted(() => ({
  asked: [] as string[],
  log: [] as [hash: string, when: number][],
}))

// The app's own pool, but its questions end here instead of at a server.
vi.mock("pg", async (importOriginal) => {
  const original = await importOriginal<typeof Pg>()
  class Pool extends original.Pool {
    constructor(config?: Pg.PoolConfig) {
      super(config)
      Object.assign(this, {
        query: ({ text }: { text: string }) => {
          asked.push(text)
          return Promise.resolve({ rows: log })
        },
        connect: () => Promise.reject(new Error("no transaction here")),
      })
    }
  }
  return { ...original, Pool }
})

it("only looks at which migrations there are, and refuses a database without them", async () => {
  vi.stubEnv("DATABASE_URL", "postgres://nobody@127.0.0.1:1/nothing")
  await expect(getDb()).rejects.toThrow(SchemaError)
  await expect(getDb()).rejects.toThrow("0000_init")

  // The version from before picks were saved. The app writes them, so it waits for their columns.
  const apply = (upTo: string) => {
    const end = MIGRATIONS.findIndex(({ tag }) => tag === upTo)
    if (end < 0) throw new Error(`There is no migration ${upTo}.`)
    log.splice(
      0,
      log.length,
      ...MIGRATIONS.slice(0, end + 1).map(({ sql, when }): [string, number] => [
        createHash("sha256").update(sql).digest("hex"),
        when,
      ])
    )
  }
  apply("0002_validate_allowed_values")
  await expect(getDb()).rejects.toThrow("0003_saved_pick")

  // The app does not wait for the one after it, which only checks older rows. It
  // waits for the next three, because it needs the tables for accounts.
  apply("0003_saved_pick")
  await expect(getDb()).rejects.toThrow("0005_platform_roles")
  apply("0006_platform_tables")
  await expect(getDb()).rejects.toThrow("0007_platform_guards")
  apply("0007_platform_guards")
  // The bot writes how the limits of a run changed, and the page shows it.
  await expect(getDb()).rejects.toThrow("0008_limit_changes")
  // It does not wait for the four after it. The first two let the journal take a
  // reason to wait that no prediction is written with, so a bot that is updated before
  // the deploy step has run goes on working. The third makes the table of payouts, and
  // those wait in the document store until it is there. The fourth lets a run on paper
  // be deleted, and until it is there nothing was deleted.
  apply("0008_limit_changes")
  expect(await getDb()).not.toBe(null)
  apply("0010_validate_predictions_no_model")
  expect(await getDb()).not.toBe(null)

  expect(asked).toHaveLength(7)
  for (const question of asked)
    expect(question).toMatch(
      /^select "hash", "created_at" from "drizzle"\."ktrader_migrations"$/
    )
})

describe("the size of the pool", () => {
  it("is the one for Neon and for functions unless a server asks for more", () => {
    expect(poolLimits(undefined)).toEqual({ max: 3, idleTimeoutMillis: 5_000 })
  })

  it("is what a server of our own sets, and its connections outlive a quiet minute", () => {
    const limits = poolLimits("10")
    expect(limits).toMatchObject({ max: 10, keepAlive: true })
    expect(limits.idleTimeoutMillis).toBeGreaterThan(60_000)
  })

  it("is refused when it is no number that makes sense", () => {
    for (const size of ["", "0", "-1", "2.5", "many", "51"])
      expect(() => poolLimits(size), size).toThrow("DATABASE_POOL_SIZE")
  })
})
