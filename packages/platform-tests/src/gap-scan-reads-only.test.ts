/**
 * The gap scanner has no way to a real order. Its imports are followed from `main.ts` through the
 * packages to every file that runs. It is here because turbo keeps no result of this package.
 */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const START = join(ROOT, "apps/gap-scan/src/main.ts")

/** Without types: what is only a type is gone when it runs. */
const importsOf = (code: string): string[] =>
  [
    ...code.matchAll(
      /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?from\s+)?"([^"]+)"|import\("([^"]+)"\)/g
    ),
  ].map((match) => match[1] ?? match[2] ?? "")

type Target = string | { default: string }
const exportsOf = (folder: string): Record<string, Target> =>
  (
    JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
      exports: Record<string, Target>
    }
  ).exports

/** The file of an import. Null for a package that is not ours. */
function fileOf(from: string, name: string): string | null {
  if (name.startsWith(".")) {
    const base = join(dirname(from), name)
    // The last is for data, such as a .json file.
    const found = [".ts", ".tsx", "/index.ts", ""]
      .map((end) => base + end)
      .find(existsSync)
    if (found === undefined) throw new Error(`${from} imports ${name}.`)
    return found
  }
  const [, workspace, path] = /^@ktrader\/([^/]+)(?:\/(.+))?$/.exec(name) ?? []
  if (workspace === undefined) return null
  const folder = join(ROOT, "packages", workspace)
  const entries = exportsOf(folder)
  const key = path === undefined ? "." : `./${path}`
  const target = entries[key] ?? entries["./*"]
  if (target === undefined) throw new Error(`${from} imports ${name}.`)
  const file = typeof target === "string" ? target : target.default
  return join(folder, file.replace("*", path ?? ""))
}

function closure(): { files: Map<string, string>; packages: Set<string> } {
  const files = new Map<string, string>()
  const packages = new Set<string>()
  const waiting = [START]
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
    if (files.has(path)) continue
    const code = readFileSync(path, "utf8")
    files.set(path, code)
    for (const name of importsOf(code)) {
      const file = fileOf(path, name)
      if (file === null) packages.add(name)
      else waiting.push(file)
    }
  }
  return { files, packages }
}

describe("the gap scanner", () => {
  const { files } = closure()
  const names = [...files.keys()].map((file) => relative(ROOT, file))

  it("is followed to the end", () => {
    expect(names).toEqual(
      expect.arrayContaining([
        "apps/gap-scan/src/scan.ts",
        "apps/gap-scan/src/feed.ts",
        "packages/core/src/gap-scan/paper.ts",
        "packages/kalshi/src/connection.ts",
        "packages/kalshi/src/rest.ts",
        "packages/db/src/gap-scan.ts",
      ])
    )
  })

  it("reaches no code that places, changes or cancels an order", () => {
    // `packages/core` is sums alone: lint keeps the network out of it.
    expect(
      names.filter(
        (name) =>
          !name.startsWith("packages/core/") &&
          /gateway|orders?\.ts|\/vault\//.test(name)
      )
    ).toEqual([])
    // One client reads and writes. Without `allowLive` it refuses every request but a GET.
    const main = files.get(START) ?? ""
    expect(main).toContain("new KalshiRest({")
    for (const [file, code] of files)
      if (file.includes("apps/gap-scan/")) {
        expect(code, file).not.toMatch(/allowLive|KALSHI_(TRADE|DEMO)_/)
        expect(code, file).not.toMatch(/["'`](POST|PUT|PATCH|DELETE)["'`]/)
      }
  })

  it("asks Kalshi for lists only", () => {
    const own = [...files].filter(([file]) => file.includes("apps/gap-scan/"))
    const asked = own.flatMap(([, code]) => [
      ...code.matchAll(/rest\.(\w+)\(\s*"([^"]+)"/g),
    ])
    expect([...new Set(asked.map((match) => match[1]))]).toEqual(["read"])
    expect([...new Set(asked.map((match) => match[2]))].sort()).toEqual([
      "/events",
      "/exchange/status",
      "/markets",
      "/series",
    ])
  })
})
