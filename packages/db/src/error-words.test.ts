/** An error of the real database, and what is left of it. Every value is made up. */
import { afterAll, beforeAll, expect, it } from "vitest"

import { ensureSchema } from "./client"
import { errorWords } from "./error-words"
import { benchMoves } from "./schema"
import { openTestDatabase, type TestDatabase } from "./testing/database"

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
  await test.postgres.exec("drop table ktrader.bench_moves")
})
afterAll(() => test.close())

const row = {
  ...{ accountId: "owner", hash: "a-secret-hash", series: "A-SECRET", n: 1 },
  ...{ name: "a secret name", from: null, to: "paper", at: 1, by: "a test" },
  ...{ condition: "paper_bot_has_it", numbers: {}, why: "why", bots: [] },
} as const satisfies typeof benchMoves.$inferInsert

/** What is left of the error of a write of these rows, which has no table to go to. */
const refused = (rows: readonly (typeof row)[]): Promise<string> =>
  test.db
    .insert(benchMoves)
    .values(rows.map((one) => ({ ...one, bots: [] })))
    .then(
      () => "written",
      (error: unknown) => {
        expect(String(error)).toContain("a-secret-hash")
        return errorWords(error as Error)
      }
    )

it("keeps what was asked, and none of the values or how many rows there were", async () => {
  const one = await refused([row])
  expect(one).toMatch(/^Failed query: insert into "ktrader"\."bench_moves" /)
  expect(one).not.toMatch(/secret|params/)
  expect(await refused([row, { ...row, hash: "another" }])).toBe(one)
})

it("leaves a query with single values as it is", () => {
  const asked = "Failed query: select 1 where a = $1 and b = $2"
  expect(errorWords(new Error(`${asked}\nparams: x,y`))).toBe(asked)
})

it("leaves out the value that Postgres could not use", () => {
  const error = Object.assign(new Error('bad integer: "somebody "x" else"'), {
    code: "22P02",
  })
  expect(errorWords(error)).toBe('bad integer: "[value]"')
})

it("has no words for an error whose message is no text", () => {
  for (const message of [undefined, null, 7])
    expect(errorWords(Object.assign(new Error("x"), { message }))).toBe("")
})

it("leaves every other message alone", () => {
  for (const said of ["No answer.", 'relation "x" is missing', "params: 3"])
    expect(errorWords(new Error(said))).toBe(said)
})
