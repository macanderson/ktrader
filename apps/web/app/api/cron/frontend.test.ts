import { readFileSync } from "node:fs"

import { expect, it } from "vitest"

const read = (name: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../../${name}`, import.meta.url), "utf8")
  ) as Record<string, unknown>

/** Handed to the CLI with `--local-config` for a deployment with `BACKEND_URL`. */
it("a frontend's settings for Vercel start no job and touch no database", () => {
  const { crons, buildCommand } = read("vercel.frontend.json")
  expect(crons).toEqual([])
  expect(buildCommand).not.toContain("migrate")
  // The rest of the build is the same as that of the single deployment.
  expect(String(read("vercel.json").buildCommand)).toContain(
    String(buildCommand).replace("pnpm --workspace-root exec ", "")
  )
})
