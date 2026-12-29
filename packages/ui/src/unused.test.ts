/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"

const SRC = fileURLToPath(new URL(".", import.meta.url))
const WEB = join(SRC, "../../../apps/web")

/** The code in a folder by its path, without the tests. */
const codeIn = (folder: string): Map<string, string> =>
  new Map(
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(tsx?|css)$/.test(name) && !name.includes(".test."))
      .map((name) => [name, readFileSync(join(folder, name), "utf8")])
  )

const own = codeIn(SRC)
const primitives = codeIn(join(SRC, "components"))

/** The primitives that a piece of code imports. */
const importsOf = (code: string): string[] =>
  [...code.matchAll(/"@ktrader\/ui\/components\/([a-z-]+)"/g)].map(
    ([, name = ""]) => name
  )

it("keeps only primitives that a page or the kit uses", () => {
  const users = [
    ...[...own].filter(([name]) => !name.startsWith("components")),
    ...["app", "components", "lib", "worker"].flatMap((folder) => [
      ...codeIn(join(WEB, folder)),
    ]),
  ]
  const used = new Set(users.flatMap(([, code]) => importsOf(code)))
  // A set also visits what is added to it on the way: the primitives that primitives use.
  for (const name of used)
    for (const next of importsOf(primitives.get(`${name}.tsx`) ?? ""))
      used.add(next)
  expect([...primitives.keys()].sort()).toEqual(
    [...used].map((name) => `${name}.tsx`).sort()
  )
})

it("lists no library that nothing imports", () => {
  const { dependencies } = JSON.parse(
    readFileSync(join(SRC, "../package.json"), "utf8")
  ) as { dependencies: Record<string, string> }
  const code = [...own.values()].join("\n")
  const unused = Object.keys(dependencies).filter(
    (name) => !code.includes(`"${name}"`) && !code.includes(`"${name}/`)
  )
  // React's own partner. The primitives need it, and only the tests import it.
  expect(unused).toEqual(["react-dom"])
})
