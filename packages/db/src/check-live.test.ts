/** What stops a production build: a database that the new version would refuse. */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { liveProblem } from "../scripts/check-live"
import { appliedMigrations, ensureSchema } from "./client"
import { MIGRATIONS } from "./migrations"
import { openTestDatabase, type TestDatabase } from "./testing/database"

const inPackage = (path: string): string =>
  fileURLToPath(new URL(`../${path}`, import.meta.url))

describe("liveProblem", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
  })
  afterAll(() => test.close())

  const upTo = (tag: string) =>
    MIGRATIONS.slice(0, MIGRATIONS.findIndex((one) => one.tag === tag) + 1)

  it("names a migration that is not applied, applies nothing, and is content once it is", async () => {
    await ensureSchema(test.db, upTo("0002_validate_allowed_values"))
    const problem = await liveProblem(test.db)
    expect(problem).toContain("does not go live")
    expect(problem).toContain("0003_saved_pick")
    expect(problem).toContain("redeploy")
    expect(await appliedMigrations(test.db)).toHaveLength(3)

    await ensureSchema(test.db)
    expect(await liveProblem(test.db)).toBe(null)
  })

  it("lets a version through that runs without the migration that is missing", async () => {
    await test.postgres.exec("drop schema ktrader, drizzle cascade")
    const waits = upTo("0004_validate_saved_pick")
    await ensureSchema(test.db, upTo("0003_saved_pick"))
    expect(await liveProblem(test.db, waits)).toBe(null)
  })

  it("does not let a version through when the database does not answer", async () => {
    const broken = await openTestDatabase(() =>
      Promise.reject(new Error("no answer"))
    )
    const problem = await liveProblem(broken.db)
    await broken.close()
    expect(problem).toContain("no answer")
    expect(problem).toContain("could not be read")
  })
})

describe("the command", () => {
  /** Nothing listens at this address. */
  const NOWHERE = "postgres://somebody:made-up-word@127.0.0.1:1/nothing"
  const run = (env: Record<string, string>) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/check-live.ts"],
      {
        cwd: inPackage("."),
        encoding: "utf8",
        env: { NODE_ENV: "test", ...env },
      }
    )
    return { status, said: stdout + stderr }
  }

  it("ends with 1 in a production build that cannot reach the database, and does not show the login", () => {
    const { status, said } = run({
      VERCEL_ENV: "production",
      DATABASE_URL: NOWHERE,
    })
    expect(said).toContain(
      "This version does not go live. connect ECONNREFUSED"
    )
    expect(said).not.toContain("made-up-word")
    expect(status).toBe(1)
  })

  it("leaves a preview and an app without a database alone", () => {
    expect(run({ VERCEL_ENV: "preview", DATABASE_URL: NOWHERE }).status).toBe(0)
    expect(run({ VERCEL_ENV: "production" }).status).toBe(0)
  })

  it("is what Vercel runs, before the build and outside its cache", () => {
    const { buildCommand } = JSON.parse(
      readFileSync(inPackage("../../apps/web/vercel.json"), "utf8")
    ) as { buildCommand: string }
    expect(buildCommand).toMatch(
      /^pnpm --filter @ktrader\/db check-live && .*turbo run build/
    )
    const { scripts } = JSON.parse(
      readFileSync(inPackage("package.json"), "utf8")
    ) as { scripts: Record<string, string> }
    expect(scripts["check-live"]).toBe("tsx scripts/check-live.ts")
  })
})
