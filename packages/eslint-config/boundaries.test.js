import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Linter } from "eslint"
import tseslint from "typescript-eslint"

import { APPS, boundaries, EXCEPTIONS, MAY_IMPORT } from "./boundaries.js"

const ROOT = join(import.meta.dirname, "../..")
const RULES = ["ktrader/boundaries", "no-restricted-syntax"]

/** ktrader-contracts lints itself with these rules, under its full name. */
const PRIVATE = "@macanderson/ktrader-contracts"

/** The folder of a workspace, from the root. @param {string} workspace */
const folderOf = (workspace) =>
  `${APPS.includes(workspace) ? "apps" : "packages"}/${workspace}`

/**
 * What the import rules say about one file, without the other rules.
 *
 * @param {string} workspace
 * @param {string} file
 * @param {string} code
 */
const problems = (workspace, file, code) =>
  new Linter()
    .verify(
      code,
      [
        {
          files: ["**/*.{js,mjs,ts,tsx}"],
          languageOptions: { parser: tseslint.parser },
        },
        ...boundaries(workspace),
      ],
      file
    )
    .filter(({ fatal, ruleId, message }) => {
      assert.ok(!fatal, message)
      return ruleId !== null && RULES.includes(ruleId)
    })
    .map(({ message }) => message)

describe("a forbidden import", () => {
  for (const [workspace, file, code] of [
    // Against the table.
    ["core", "src/units.ts", 'import { getDb } from "@ktrader/db"'],
    ["core", "src/units.test.ts", 'import { getDb } from "@ktrader/db"'],
    ["ui", "src/kit/price.tsx", 'export * from "@ktrader/live/hub"'],
    ["stream", "src/main.ts", 'import type { A } from "@ktrader/kalshi"'],
    ["web", "app/page.tsx", 'import { a } from "@ktrader/contracts"'],
    ["a-new-one", "src/a.ts", 'import { a } from "@ktrader/core"'],
    [PRIVATE, "src/index.ts", 'import { getDb } from "@ktrader/db"'],
    // An app.
    ["web", "app/page.tsx", 'import { recordShift } from "recorder/shift"'],
    ["web", "app/page.test.ts", 'import { Trader } from "bot/src/trader"'],
    ["bot", "src/main.ts", 'import { recordShift } from "recorder/shift"'],
    ["live", "src/hub.ts", 'import { recordShift } from "recorder/shift"'],
    ["web", "app/a/route.ts", 'const a = await import("recorder/shift")'],
    // Around the names, by path.
    ["web", "app/a.ts", 'import { T } from "../../bot/src/trader"'],
    ["web", "app/a.ts", 'import { T } from "../../../apps/bot/src/trader"'],
    ["bot", "src/a.ts", 'import { a } from "../../../packages/db/src/bot"'],
    ["bot", "src/a.ts", 'import { a } from "../../web/lib/feeds"'],
    // Orders.
    ["web", "app/a.ts", 'import { K } from "@ktrader/kalshi/gateway"'],
    ["web", "app/a.ts", 'const k = await import("@ktrader/kalshi/gateway")'],
    ["live", "src/a.test.ts", 'import { K } from "@ktrader/kalshi/gateway"'],
    ["recorder", "src/a.ts", 'import { K } from "@ktrader/kalshi/gateway"'],
    // All of that workspace is tests, and it still places no order.
    [
      "platform-tests",
      "src/a.test.ts",
      'import { K } from "@ktrader/kalshi/gateway"',
    ],
    ["web", "app/a.ts", 'import { K } from "@ktrader/kalshi/gateway/rest"'],
    // The packages themselves do not pass it on.
    ["kalshi", "src/index.ts", 'export * from "./gateway"'],
    // Customers' keys.
    ["web", "app/a.ts", 'import { o } from "@ktrader/vault/open"'],
    ["web", "app/a.ts", 'import { o } from "@ktrader/vault/open/kms"'],
    ["web", "app/a.test.ts", 'import { o } from "@ktrader/vault/open.ts"'],
    ["vault", "src/store.ts", 'import { o } from "./open"'],
    // Every other way to name a module.
    ["core", "src/a.ts", 'export { a } from "@ktrader/db"'],
    ["core", "src/a.ts", "const a = await import(`@ktrader/db`)"],
    ["core", "src/a.ts", 'type A = import("@ktrader/db").A'],
    ["core", "src/a.ts", 'import a = require("@ktrader/db")'],
    ["core", "src/a.js", 'const a = require("@ktrader/db")'],
    ["core", "src/a.js", 'const a = require.resolve("@ktrader/db")'],
    ["core", "src/a.ts", 'const a = import.meta.resolve("@ktrader/db")'],
    // A name that is known only when it runs, and a private package.
    ["engine", "src/a.ts", "await import(name)"],
    ["contracts", "src/a.ts", "await import(name)"],
    ["engine", "src/load.ts", "await import(name)"],
    ["contracts", "src/a.ts", `await import("${PRIVATE}")`],
    // Helpers of the tests.
    ["bot", "src/a.ts", 'import { r } from "@ktrader/core/testing/random"'],
    ["bot", "src/a.ts", 'import { r } from "@ktrader/core/sim/testing"'],
    ["bot", "src/a.ts", 'import { r } from "./testing/bench"'],
    ["bot", "src/a.ts", 'import { r } from "./testing"'],
    ["web", "app/a.ts", 'import { r } from "../e2e/bot-samples"'],
    ["web", "app/a.ts", 'const r = await import("../e2e/bot-samples")'],
    // An exception is for one import of one file.
    [
      "web",
      "app/api/bot/tools.ts",
      'const a = await import("../../../e2e/support")',
    ],
    [
      "web",
      "app/api/cron/pack/route.ts",
      'import { a } from "recorder/shift/testing/lines"',
    ],
  ])
    it(`fails in ${workspace}, ${file}: ${code}`, () => {
      assert.notDeepEqual(problems(workspace, file, code), [])
    })
})

describe("an allowed import", () => {
  for (const [workspace, file, code] of [
    ["bot", "src/venues.ts", 'import { K } from "@ktrader/kalshi/gateway"'],
    ["bot", "src/keys.ts", 'import { o } from "@ktrader/vault/open"'],
    ["kalshi", "src/gateway.test.ts", 'export * from "./gateway"'],
    ["vault", "src/open/kms.ts", 'import { o } from "../open"'],
    ["contracts", "src/load.ts", "await import(name)"],
    ["web", "app/a.ts", 'import { v } from "@ktrader/vault/store"'],
    ["core", "src/a.ts", 'import { a } from "@ktrader/core/units"'],
    ["core", "src/a.ts", 'import { z } from "zod"'],
    [PRIVATE, "src/index.test.ts", "await import(built)"],
    [PRIVATE, "src/index.ts", `import { a } from "${PRIVATE}"`],
    ["ui", "src/kit/a.tsx", 'import { cn } from "@ktrader/ui/lib/utils"'],
    ["ui", "eslint.config.js", 'import { c } from "@ktrader/eslint-config/a"'],
    [
      "bot",
      "src/a.test.ts",
      'import { r } from "@ktrader/core/testing/random"',
    ],
    [
      "bot",
      "src/testing/day.ts",
      'import { r } from "@ktrader/core/testing/a"',
    ],
    ["web", "e2e/bot-samples.ts", 'import { r } from "@ktrader/db/testing/a"'],
    ["web", "playwright.config.ts", 'import { r } from "./e2e/servers"'],
    // The Bot page has a folder of the same name as the app.
    ["web", "app/a/b.ts", 'import { r } from "../bot/reading"'],
    ["web", "app/a/b.ts", 'import { r } from "@/app/bot/reading"'],
    ["web", "app/a.ts", 'import { Readable } from "node:stream"'],
    [PRIVATE, "src/index.ts", 'import { p } from "@ktrader/contracts/package"'],
    [PRIVATE, "src/index.ts", 'import { u } from "@ktrader/core/units"'],
  ])
    it(`passes in ${workspace}, ${file}: ${code}`, () => {
      assert.deepEqual(problems(workspace, file, code), [])
    })
})

describe("a number of contracts that is turned into hundredths", () => {
  const file = "src/a.ts"
  for (const code of [
    "const most = maxOrderContracts * CONTRACT",
    "const most = Math.floor(settings.mostContracts * CONTRACT)",
    "const qty = contracts * CONTRACT * part",
    "const qty = CONTRACT * size.contracts",
  ])
    it(`is not multiplied by hand: ${code}`, () => {
      const [message] = problems("core", file, code)
      assert.match(message ?? "", /qtyFromContracts/)
    })

  for (const code of [
    "const qty = qtyFromContracts(maxOrderContracts)",
    "const qty = Math.round(contracts * CONTRACT)",
    "const each = paid * CONTRACT",
    "const contracts = qty / CONTRACT",
    "const qty = (1 + pick(50)) * CONTRACT",
  ])
    it(`passes: ${code}`, () => {
      assert.deepEqual(problems("core", file, code), [])
    })

  it("may be multiplied in a test, where the numbers are written out", () => {
    const code = "const qty = contracts * CONTRACT"
    assert.deepEqual(problems("core", "src/a.test.ts", code), [])
  })
})

describe("the exceptions", () => {
  for (const { workspace, file, imports, lane } of EXCEPTIONS)
    it(`are still needed: ${workspace}, ${file} (lane ${lane})`, () => {
      const path = join(ROOT, folderOf(workspace), file)
      assert.ok(
        existsSync(path),
        "The file is gone. Take its line out of EXCEPTIONS."
      )
      const code = readFileSync(path, "utf8")
      for (const one of imports)
        assert.ok(
          code.includes(`"${one}"`),
          `It no longer imports ${one}. Take that out of EXCEPTIONS.`
        )
      assert.deepEqual(problems(workspace, file, code), [])
    })
})

describe("the table", () => {
  // No document lists this row and no workspace here has its name: only this holds it.
  it("leaves the private package what a contract type needs, and no more", () => {
    assert.deepEqual(MAY_IMPORT[PRIVATE], [
      "core",
      "contracts",
      "kalshi",
      "feeds",
    ])
  })

  it("says the same as the documents", () => {
    // Rows like: | `packages/live` | What it is | core, kalshi, feeds, db |
    // Only in the tables with this heading: other tables name the same folders.
    const rows = ["docs/architecture.md", "docs/platform.md"].flatMap((path) =>
      readFileSync(join(ROOT, path), "utf8")
        .split(/\n\s*\n/)
        .filter((part) => /^\|.*\| May import *\|/.test(part.trimStart()))
        .flatMap((part) => [
          ...part.matchAll(
            /^\| *`(?:apps|packages)\/([\w-]+)` *\|[^|]*\|([^|]*)\|/gm
          ),
        ])
        .map(([, name, says]) => ({ name, says }))
    )
    assert.ok(rows.length > 10, "The tables were not found.")

    /** @type {Map<string, Set<string>>} */
    const documented = new Map()
    const packages = Object.keys(MAY_IMPORT).filter(
      (name) => !APPS.includes(name) && !name.endsWith("-config")
    )
    for (const [index, { name, says }] of rows.entries()) {
      if (says.includes("anything")) continue
      // Some rows have a sentence of their own behind the list.
      const words = says.match(/[\w-]+/g) ?? []
      const names = [
        ...packages.filter((one) => words.includes(one)),
        ...(says.includes("everything above")
          ? rows.slice(0, index).map((row) => row.name)
          : []),
      ].filter((one) => packages.includes(one))
      documented.set(name, new Set([...(documented.get(name) ?? []), ...names]))
    }

    // Decided in docs/platform.md outside its table, or not written down yet.
    const more = { web: ["billing", "vault"] }
    for (const [name, names] of documented)
      assert.deepEqual(
        [...names, ...(more[name] ?? [])].sort(),
        [...(MAY_IMPORT[name] ?? [])].sort(),
        `${name}: the documents and packages/eslint-config/boundaries.js differ.`
      )
  })
})

describe("ESLint as `pnpm lint` runs it", () => {
  // One real file of each workspace, with a forbidden import put in its place.
  for (const [workspace, file, target] of [
    ["core", "src/units.ts", "@ktrader/db"],
    ["kalshi", "src/tickers.ts", "@ktrader/db"],
    ["feeds", "eslint.config.js", "@ktrader/db"],
    ["db", "src/viewer.ts", "@ktrader/kalshi"],
    ["live", "eslint.config.js", "recorder/shift"],
    ["ui", "eslint.config.js", "@ktrader/live"],
    ["web", "app/layout.tsx", "@ktrader/kalshi/gateway"],
    ["bot", "src/log.ts", "@ktrader/ui/kit/price"],
    ["recorder", "src/main.ts", "@ktrader/kalshi/gateway"],
  ])
    it(`refuses ${target} in ${folderOf(workspace)}`, () => {
      const cwd = join(ROOT, folderOf(workspace))
      const run = spawnSync(
        process.execPath,
        [
          join(cwd, "node_modules/eslint/bin/eslint.js"),
          "--stdin",
          "--stdin-filename",
          file,
          "--format",
          "json",
        ],
        { cwd, input: `import "${target}"\n`, encoding: "utf8" }
      )
      assert.equal(run.status, 1, run.stderr + run.stdout)
      const [{ messages }] = JSON.parse(run.stdout)
      assert.ok(
        messages.some(({ ruleId }) => ruleId === "ktrader/boundaries"),
        run.stdout
      )
    })
})
