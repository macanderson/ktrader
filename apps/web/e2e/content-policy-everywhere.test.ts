import { readdirSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"

const sources = readdirSync(import.meta.dirname)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .map((name) => ({
    name,
    text: readFileSync(`${import.meta.dirname}/${name}`, "utf8"),
  }))

/** The names that a file takes from Playwright itself, as it calls them there. */
const takenFromPlaywright = (text: string): string[] =>
  [...text.matchAll(/import\s*\{([^}]*)\}\s*from "@playwright\/test"/g)]
    .flatMap(([, names]) => (names ?? "").split(","))
    .map((name) => name.trim().split(" ")[0] ?? "")

it("every browser test fails with what the content policy stops: it takes `test` or `watched` from support.ts", () => {
  expect(sources.length).toBeGreaterThan(20)
  expect(
    sources
      .filter(({ text }) => takenFromPlaywright(text).includes("test"))
      .map(({ name }) => name)
  ).toEqual(["support.ts"])
})

it("no browser test opens a context of its own, which `watched` would not see", () => {
  expect(
    sources
      .filter(({ text }) => /\.(newContext|launch\w*)\(/.test(text))
      .map(({ name }) => name)
  ).toEqual([])
})
