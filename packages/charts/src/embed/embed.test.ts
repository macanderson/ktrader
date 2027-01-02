import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, it } from "vitest"

import { bundle, fileOf } from "./build.mjs"

it("holds the script that the sources make: if not, pnpm --filter @ktrader/charts embed", async () => {
  expect(readFileSync(join(import.meta.dirname, "script.ts"), "utf8")).toBe(
    fileOf(await bundle())
  )
})
