import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const SRC = fileURLToPath(new URL(".", import.meta.url))

interface Manifest {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

const manifest = JSON.parse(
  readFileSync(join(SRC, "../package.json"), "utf8")
) as Manifest

/** Every module of the package by its import path, without the tests. */
const modules = new Map(
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => [
      name.slice(0, -".ts".length),
      readFileSync(join(SRC, name), "utf8"),
    ])
)

/** What a module loads when it runs. An `import type` is gone by then. */
const loads = (code: string): string[] =>
  [...code.matchAll(/^(?:import|export) (?!type )[^"]*?"([^"]+)"/gm)].map(
    ([, from = ""]) => from
  )

/** Whether a module needs Node, itself or through another module of the package. */
function needsNode(name: string, seen = new Set<string>()): boolean {
  if (seen.has(name)) return false
  seen.add(name)
  return loads(modules.get(name) ?? "").some((from) =>
    from.startsWith(".")
      ? needsNode(normalize(join(dirname(name), from)), seen)
      : from === "ws" || from.startsWith("node:")
  )
}

/** The modules that this kind of program is allowed to load, as Node itself reads `package.json`. */
function open(...conditions: string[]): string[] {
  const script = `
    const names = ${JSON.stringify([...modules.keys()])}
    const open = names.filter((name) => {
      try {
        return import.meta.resolve("@ktrader/kalshi/" + name)
      } catch (error) {
        if (error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return false
        throw error
      }
    })
    process.stdout.write(JSON.stringify(open))`
  const answer = execFileSync(
    process.execPath,
    [
      ...conditions.map((condition) => `--conditions=${condition}`),
      "--input-type=module",
      "--eval",
      script,
    ],
    { cwd: join(SRC, ".."), encoding: "utf8" }
  )
  return JSON.parse(answer) as string[]
}

describe("the modules that need a server", () => {
  const names = [...modules.keys()]

  it("are closed to a browser, and no others are", () => {
    const server = names.filter((name) => needsNode(name))
    expect(server).toEqual(
      expect.arrayContaining([
        "check",
        "connection",
        "gateway",
        "sign",
        "socket",
      ])
    )
    expect(open("browser")).toEqual(
      names.filter((name) => !server.includes(name))
    )
  })

  it("are open to the web server, the bot and the recorder", () => {
    expect(open()).toEqual(names)
  })
})

it("lists no library that nothing loads", () => {
  const code = [...modules.values()].flatMap(loads)
  expect(
    Object.keys(manifest.dependencies).filter(
      (name) =>
        !code.some((from) => from === name || from.startsWith(`${name}/`))
    )
  ).toEqual([])
  // What the tools need and no module loads. Anything else here is left over.
  expect(Object.keys(manifest.devDependencies).sort()).toEqual([
    "@ktrader/eslint-config",
    "@ktrader/typescript-config",
    "@types/node",
    "@types/ws",
    "eslint",
    "typescript",
    "vitest",
  ])
})
