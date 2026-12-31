/** The deploy step as the build on Vercel starts it. What it does to the tables is tested in migrations.test.ts. */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { expect, it } from "vitest"

const inPackage = (path: string): string =>
  fileURLToPath(new URL(`../${path}`, import.meta.url))

/** Nothing listens at these ports. */
const at = (port: number) =>
  `postgres://somebody:made-up-word@127.0.0.1:${port}/nothing`

const run = (env: Record<string, string>) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/migrate-live.ts"],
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

it("is what Vercel runs, before the build and outside its cache", () => {
  const { buildCommand } = JSON.parse(
    readFileSync(inPackage("../../apps/web/vercel.json"), "utf8")
  ) as { buildCommand: string }
  expect(buildCommand).toMatch(
    /^pnpm --filter @ktrader\/db migrate-live && .*turbo run build/
  )
  const { scripts } = JSON.parse(
    readFileSync(inPackage("package.json"), "utf8")
  ) as { scripts: Record<string, string> }
  expect(scripts["migrate-live"]).toBe("tsx scripts/migrate-live.ts")
})
