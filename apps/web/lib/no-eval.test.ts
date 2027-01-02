import { globSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"

const WEB = `${import.meta.dirname}/..`

/** What a file brings in when it runs, in order. Types are gone by then. */
const loadedBy = (file: string): string[] =>
  [
    ...readFileSync(`${WEB}/${file}`, "utf8").matchAll(
      /^import (?!type )(?:[^"]*? from )?"([^"]+)"/gm
    ),
  ].map(([, from]) => from ?? "")

it("comes before everything else in each bundle of the browser that loads something", () => {
  const workers = globSync("{app,components,lib,worker}/**/*.worker.ts", {
    cwd: WEB,
  })
  expect(workers).toContain("worker/live.worker.ts")
  for (const file of ["instrumentation-client.ts", ...workers]) {
    const [first] = loadedBy(file)
    if (first !== undefined) expect(first, file).toMatch(/\/no-eval$/)
  }
})
