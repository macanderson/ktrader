import { createHash } from "node:crypto"

import type * as Pg from "pg"
import { expect, it, vi } from "vitest"

import { getDb, SchemaError } from "./client"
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

  // The version before the newest migrations: none of them is one the app has to wait for.
  const [first] = MIGRATIONS
  if (!first) throw new Error("There is no migration.")
  log.push([createHash("sha256").update(first.sql).digest("hex"), first.when])
  expect(await getDb()).not.toBe(null)

  expect(asked).toHaveLength(3)
  for (const question of asked)
    expect(question).toMatch(
      /^select "hash", "created_at" from "drizzle"\."ktrader_migrations"$/
    )
})
