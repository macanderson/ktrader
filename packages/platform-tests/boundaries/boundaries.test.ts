import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { APPS, MAY_IMPORT as LINTED } from "@ktrader/eslint-config/boundaries"
import { Linter } from "eslint"
import { describe, expect, it } from "vitest"

import config from "./eslint.config.js"
import { MAY_IMPORT, OUTSIDE, PRIVATE_SCOPE, TOOLS } from "./table.js"

const ROOT = fileURLToPath(new URL("../../..", import.meta.url))
const linter = new Linter({ cwd: ROOT })

/** What the rule says about a file with this code, one message for each import. */
const problems = (file: string, code: string): string[] =>
  linter
    .verify(code, config, {
      filename: join(ROOT, file),
      // Like `--no-inline-config` in the script.
      allowInlineConfig: false,
    })
    .map(({ message }) => message)

describe("which part may import which", () => {
  it.each([
    ["packages/core/src/a.ts", 'import { a } from "@ktrader/kalshi"'],
    ["packages/contracts/src/a.ts", 'import { a } from "@ktrader/db"'],
    ["packages/billing/src/a.ts", 'import { a } from "@ktrader/vault/store"'],
    ["packages/vault/src/a.ts", 'import { a } from "@ktrader/billing"'],
    ["apps/stream/src/a.ts", 'import { a } from "@ktrader/contracts"'],
    ["apps/stream/src/a.ts", 'import { a } from "@ktrader/kalshi/rest"'],
    ["apps/web/lib/a.ts", 'import { a } from "@ktrader/contracts/load"'],
    ["apps/web/lib/a.tsx", 'import type { A } from "@ktrader/contracts"'],
    ["apps/engine/src/a.ts", 'import { a } from "@ktrader/vault/store"'],
    ["apps/engine/src/a.test.ts", 'import { a } from "@ktrader/billing"'],
    ["apps/bot/src/a.ts", 'import { a } from "@ktrader/billing"'],
  ])("%s: %s is refused", (file, code) => {
    expect(problems(file, code)).toEqual([
      expect.stringContaining("may not import"),
    ])
  })

  it.each([
    ["apps/engine/src/a.ts", 'import { a } from "@ktrader/contracts/load"'],
    ["apps/bot/src/a.ts", 'import { a } from "@ktrader/contracts/load"'],
    ["apps/stream/src/a.ts", 'import { a } from "@ktrader/core/platform/sale"'],
    ["apps/web/lib/a.ts", 'import { a } from "@ktrader/vault/store"'],
    ["apps/web/lib/a.ts", 'import { a } from "recorder/health"'],
    ["apps/web/lib/a.ts", 'import { a } from "@/lib/b"'],
    ["packages/core/src/a.ts", 'import { a } from "@ktrader/core/units"'],
    ["packages/core/src/a.ts", 'import { a } from "./b"'],
    ["packages/core/a.js", 'import { a } from "@ktrader/eslint-config/base"'],
    ["packages/core/src/a.ts", 'import { z } from "zod"'],
  ])("%s: %s is allowed", (file, code) => {
    expect(problems(file, code)).toEqual([])
  })

  it.each([
    'export { a } from "@ktrader/db"',
    'export * from "@ktrader/db"',
    'const a = await import("@ktrader/db")',
    "const a = await import(`@ktrader/db`)",
    'type A = import("@ktrader/db").A',
    'import a = require("@ktrader/db")',
    'const a = require("@ktrader/db")',
    'const a = require.resolve("@ktrader/db")',
    'const a = import.meta.resolve("@ktrader/db")',
  ])("sees through %s", (code) => {
    expect(problems("packages/core/src/a.ts", code)).toHaveLength(1)
  })

  it("cannot be switched off by a comment", () => {
    const code = '/* eslint-disable */\nimport { a } from "@ktrader/db"'
    expect(problems("packages/core/src/a.ts", code)).toHaveLength(1)
  })

  it("refuses a path into another workspace", () => {
    expect(
      problems("apps/web/lib/a.ts", 'import { a } from "../../bot/src/trader"')
    ).toEqual([expect.stringContaining("This path leaves apps/web.")])
    expect(
      problems("packages/core/src/a.ts", 'import { a } from "../../core/src/b"')
    ).toEqual([])
  })

  it("refuses a workspace that nobody has put on the list", () => {
    expect(problems("apps/new/src/a.ts", 'import { a } from "zod"')).toEqual([
      expect.stringContaining("apps/new is not in"),
    ])
  })
})

describe("what only the bot may import", () => {
  const gateway = 'import { KalshiGateway } from "@ktrader/kalshi/gateway"'
  const open = 'import { openKey } from "@ktrader/vault/open"'

  it("lets the bot place orders and read keys", () => {
    expect(problems("apps/bot/src/venues.ts", gateway)).toEqual([])
    expect(problems("apps/bot/src/keys.ts", open)).toEqual([])
  })

  it.each([
    "apps/web/lib/a.ts",
    "apps/web/lib/a.test.ts",
    "apps/engine/src/a.ts",
    "apps/recorder/src/a.ts",
    "packages/live/src/a.ts",
    "packages/platform-tests/src/a.test.ts",
  ])("keeps %s away from the gateway", (file) => {
    expect(problems(file, gateway)).toEqual([
      expect.stringContaining("Only apps/bot may import gateway"),
    ])
  })

  it("keeps the web app away from the keys, however it asks", () => {
    for (const specifier of [
      "@ktrader/vault/open",
      "@ktrader/vault/open/kms",
      "@ktrader/vault/open.ts",
    ])
      expect(
        problems("apps/web/lib/a.ts", `import { a } from "${specifier}"`)
      ).toEqual([expect.stringContaining("Only apps/bot may import open")])
  })

  it("does not let the packages themselves pass it on", () => {
    const again = 'export * from "./gateway"'
    expect(problems("packages/kalshi/src/index.ts", again)).toHaveLength(1)
    expect(problems("packages/kalshi/src/gateway.test.ts", again)).toEqual([])
    expect(
      problems("packages/vault/src/store.ts", 'import { a } from "./open"')
    ).toHaveLength(1)
    expect(
      problems("packages/vault/src/open/kms.ts", 'import { a } from "../open"')
    ).toEqual([])
  })
})

describe("private packages", () => {
  it("are never named in the code", () => {
    const code = 'await import("@macanderson/ktrader-contracts")'
    for (const file of ["apps/engine/src/a.ts", "packages/contracts/src/a.ts"])
      expect(problems(file, code)).toEqual([
        expect.stringContaining("CONTRACT_PACKAGES"),
      ])
  })

  it("are loaded in one place", () => {
    const code = "await import(name)"
    expect(problems("packages/contracts/src/load.ts", code)).toEqual([])
    expect(problems("apps/engine/src/a.ts", code)).toHaveLength(1)
  })

  it("are not in the lockfile", () => {
    const lockfile = readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8")
    expect(lockfile.includes(PRIVATE_SCOPE)).toBe(false)
  })
})

interface Manifest {
  name: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

describe("a folder with JavaScript that is no workspace", () => {
  it.each(OUTSIDE)(
    "%s has no package.json and no line among the workspaces",
    (path) => {
      expect(existsSync(join(ROOT, path, "package.json"))).toBe(false)
      expect(Object.keys(MAY_IMPORT)).not.toContain(path)
    }
  )

  it.each(OUTSIDE)("%s may use node and its own files", (path) => {
    const code = 'import { test } from "node:test"\nimport { a } from "./a.mjs"'
    expect(problems(`${path}/sql/a.test.mjs`, code)).toEqual([])
  })

  it.each(OUTSIDE)("%s imports nothing of ours", (path) => {
    expect(
      problems(`${path}/sql/a.test.mjs`, 'import { a } from "@ktrader/core"')
    ).toEqual([expect.stringContaining("may not import")])
    expect(
      problems(`${path}/sql/a.test.mjs`, 'import { a } from "../../tape/a.mjs"')
    ).toEqual([expect.stringContaining("leaves")])
  })

  it("is named, or the rule refuses its files", () => {
    expect(
      problems("apps/nowhere/a.mjs", 'import { test } from "node:test"')
    ).toEqual([expect.stringContaining("is not in")])
  })
})

describe("every package.json", () => {
  const workspaces = ["apps", "packages"].flatMap((folder) =>
    readdirSync(join(ROOT, folder))
      .map((name) => `${folder}/${name}`)
      .filter((path) => existsSync(join(ROOT, path, "package.json")))
  )

  it("has a line in the list, and the list has no others", () => {
    expect(Object.keys(MAY_IMPORT).sort()).toEqual(workspaces.sort())
  })

  it("is the same list that the lint of each workspace reads", () => {
    // The private package lints with these rules as well. It is no workspace of this repository.
    const here = Object.entries(LINTED).filter(
      ([name]) => !name.startsWith(PRIVATE_SCOPE)
    )
    const linted = here.map(([name, row]) =>
      APPS.includes(name)
        ? // The web app's files that import the recorder are in EXCEPTIONS there.
          [`apps/${name}`, name === "web" ? [...row, "recorder"] : row]
        : [`packages/${name}`, row]
    )
    const sorted = (rows: Iterable<readonly unknown[]>) =>
      Object.fromEntries(
        Array.from(rows, ([path, row]) => [
          path,
          [...(row as readonly string[])].sort(),
        ])
      )
    expect(sorted(linted)).toEqual(sorted(Object.entries(MAY_IMPORT)))
  })

  it("leaves the private package what a contract type needs, and no more", () => {
    const rows = Object.entries(LINTED).filter(([name]) =>
      name.startsWith(PRIVATE_SCOPE)
    )
    expect(rows).toEqual([
      [
        `${PRIVATE_SCOPE}ktrader-contracts`,
        ["core", "contracts", "kalshi", "feeds"],
      ],
    ])
  })

  it.each(workspaces)("%s depends only on what it may import", (path) => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, path, "package.json"), "utf8")
    ) as Manifest
    const names = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    })
    const allowed = [...(MAY_IMPORT[path] ?? []), ...TOOLS]
    const wrong = names.filter(
      (name) =>
        name.startsWith(PRIVATE_SCOPE) ||
        ((name.startsWith("@ktrader/") || name === "recorder") &&
          !allowed.includes(name.replace("@ktrader/", "")))
    )
    expect(wrong).toEqual([])
  })
})
