/** The deploy step as the build on Vercel starts it, and as our own server does. What it does to the tables is tested in migrations.test.ts. */
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

import { describe, expect, it, vi } from "vitest"

import type * as Migrate from "../scripts/migrate"
import { onServer } from "../scripts/migrate-live"
import { appliedMigrations, ensureSchema } from "./client"
import { MIGRATIONS } from "./migrations"
import { openTestDatabase } from "./testing/database"

// Only for `onServer` in this process. The programs that `run` starts have the real one.
vi.mock("../scripts/migrate", async (original) => ({
  ...(await original<typeof Migrate>()),
  runDeploy: vi.fn(),
}))

const inPackage = (path: string): string =>
  fileURLToPath(new URL(`../${path}`, import.meta.url))

/** Nothing listens at these ports. */
const at = (port: number) =>
  `postgres://somebody:made-up-word@127.0.0.1:${port}/nothing`

const run = (env: Record<string, string>, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/migrate-live.ts", ...args],
    {
      cwd: inPackage("."),
      encoding: "utf8",
      env: { NODE_ENV: "test", ...env },
    }
  )
  return { status, said: stdout + stderr }
}

it("stops a production build whose migrations cannot be applied, and does not show the login", () => {
  const { status, said } = run({
    VERCEL_ENV: "production",
    DATABASE_URL: at(1),
  })
  expect(said).toContain("does not go live")
  expect(said).toContain("127.0.0.1:1")
  expect(said).not.toContain("made-up-word")
  expect(status).toBe(1)
})

it("signs in as the owner of the tables when it has that login", () => {
  const { said } = run({
    VERCEL_ENV: "production",
    DATABASE_URL: at(1),
    DATABASE_OWNER_URL: at(2),
  })
  expect(said).toContain("127.0.0.1:2")
})

it("never touches a database from a preview, and passes without one", () => {
  expect(run({ VERCEL_ENV: "preview", DATABASE_URL: at(1) }).status).toBe(0)
  expect(run({ VERCEL_ENV: "production" }).status).toBe(0)
})

it("never touches a database from a frontend, also when it has a login", () => {
  const { status, said } = run({
    VERCEL_ENV: "production",
    BACKEND_URL: "https://backend.example.com",
    DATABASE_URL: at(1),
  })
  expect(said).toContain("its backend applies the migrations")
  expect(status).toBe(0)
})

it("has its scripts inside the type check", () => {
  const tsc = (flag: string) =>
    spawnSync(
      process.execPath,
      [createRequire(import.meta.url).resolve("typescript/bin/tsc"), flag],
      { cwd: inPackage("."), encoding: "utf8" }
    ).stdout
  // `allowJs` alone lists a .mjs script and reports no type error in it.
  const { compilerOptions } = JSON.parse(tsc("--showConfig")) as {
    compilerOptions: { checkJs?: boolean }
  }
  expect(compilerOptions.checkJs).toBe(true)
  const listed = tsc("--listFilesOnly")
  for (const script of readdirSync(inPackage("scripts")))
    if (/\.[cm]?[jt]s$/.test(script))
      expect(listed).toContain(`/packages/db/scripts/${script}`)
})

it("is nothing that Vercel runs: the backend's server applies the migrations", () => {
  const { buildCommand } = JSON.parse(
    readFileSync(inPackage("../../apps/web/vercel.json"), "utf8")
  ) as { buildCommand: string }
  expect(buildCommand).not.toContain("migrate")
  const { scripts } = JSON.parse(
    readFileSync(inPackage("package.json"), "utf8")
  ) as { scripts: Record<string, string> }
  expect(scripts["migrate-live"]).toBe("tsx scripts/migrate-live.ts")
})

describe("on our own server", () => {
  const MAIN = { KTRADER_BRANCH: "main" }
  const NEW = ["--server", "--new-database"]

  it("stops when the migrations cannot be applied, and does not show the login", () => {
    const { status, said } = run(
      { ...MAIN, DATABASE_URL: at(1), DATABASE_OWNER_URL: at(2) },
      "--server"
    )
    expect(said).toContain("does not go live")
    expect(said).toContain("127.0.0.1:2")
    expect(said).not.toContain("made-up-word")
    expect(status).toBe(1)
  })

  it("stops without a database, unlike a build on Vercel", () => {
    const { status, said } = run(MAIN, "--server")
    expect(said).toContain("Set DATABASE_OWNER_URL")
    expect(status).toBe(1)
  })

  it("is started by the word alone, and by no setting", () => {
    const { status, said } = run({ ...MAIN, DATABASE_URL: at(1) })
    expect(said).toContain("no migration is applied")
    expect(status).toBe(0)
  })

  it.each([
    ["main", { KTRADER_BRANCH: "main" }, false],
    ["another branch", { KTRADER_BRANCH: "try-this" }, true],
    ["an image that does not say", {}, true],
    // Vercel's word does not count here.
    ["Vercel's main", { VERCEL_GIT_COMMIT_REF: "main" }, true],
  ])("changes the tables only from main: %s", async (_, env, onlyLook) => {
    const { runDeploy } = await import("../scripts/migrate")
    vi.mocked(runDeploy)
      .mockReset()
      .mockResolvedValue(onlyLook ? 1 : 0)
    const work = onServer({ DATABASE_URL: at(1), ...env })
    if (onlyLook) await expect(work).rejects.toThrow("merge this branch")
    else await work
    expect(runDeploy).toHaveBeenCalledExactlyOnceWith(at(1), {
      onlyLook,
      newDatabase: false,
    })
  })

  it("refuses a database that is not ktrader's, unless it is said to be new", async () => {
    const { deploy, runDeploy } = await import("../scripts/migrate")
    const test = await openTestDatabase()
    const { db } = test
    try {
      // The real step, in the test's database instead of the one behind the address.
      vi.mocked(runDeploy).mockImplementation((_, options) =>
        deploy(db, { ...options, say: () => undefined })
      )
      // All that the server gives it: the address, and the branch of the image.
      const env = { ...MAIN, DATABASE_URL: at(1) }
      await expect(onServer(env)).rejects.toThrow(
        "none of ktrader's migrations"
      )
      expect(await appliedMigrations(db)).toEqual([])

      // Another branch does not make the tables, whatever it is told.
      await expect(
        onServer({ ...env, KTRADER_BRANCH: "try-this" }, NEW)
      ).rejects.toThrow("merge this branch")
      expect(await appliedMigrations(db)).toEqual([])

      await onServer(env, NEW)
      expect(await appliedMigrations(db)).toHaveLength(MIGRATIONS.length)
      // From now on it is ktrader's own, and needs no word.
      await onServer(env)
    } finally {
      await test.close()
    }
  })

  it("brings ktrader's own database up to date without the word", async () => {
    const { deploy, runDeploy } = await import("../scripts/migrate")
    const test = await openTestDatabase()
    const { db } = test
    try {
      vi.mocked(runDeploy).mockImplementation((_, options) =>
        deploy(db, { ...options, say: () => undefined })
      )
      await ensureSchema(db, MIGRATIONS.slice(0, -1))
      await onServer({ ...MAIN, DATABASE_URL: at(1) })
      expect(await appliedMigrations(db)).toHaveLength(MIGRATIONS.length)
    } finally {
      await test.close()
    }
  })
})
