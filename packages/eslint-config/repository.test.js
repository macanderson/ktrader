/**
 * The import rules over the whole repository at once. The lint of a workspace can be switched
 * off by a comment or by its own config, and does not reach a folder without a package.json
 * (apps/lake). This run does both. It also holds each package.json to the table.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Linter } from "eslint"
import tseslint from "typescript-eslint"

import {
  APPS,
  boundaries,
  EXCEPTIONS,
  MAY_IMPORT,
  PRIVATE_SCOPE,
  TOOLS,
} from "./boundaries.js"

const ROOT = join(import.meta.dirname, "../..")

const manifestOf = (/** @type {string} */ folder) =>
  JSON.parse(readFileSync(join(ROOT, folder, "package.json"), "utf8"))

const folders = ["apps", "packages"].flatMap((group) =>
  readdirSync(join(ROOT, group), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${group}/${entry.name}`)
)
const workspaces = folders.filter((folder) =>
  existsSync(join(ROOT, folder, "package.json"))
)

/**
 * The name that a folder has in the table. A folder without a package.json has no row,
 * so it may import nothing of ours.
 *
 * @param {string} folder
 */
const nameOf = (folder) =>
  workspaces.includes(folder)
    ? manifestOf(folder).name.replace("@ktrader/", "")
    : folder

/** The files with code in a folder, from that folder. Git's ignored files are left out. */
const codeIn = (/** @type {string} */ folder) =>
  execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: join(ROOT, folder), encoding: "utf8", maxBuffer: 1 << 26 }
  )
    .split("\0")
    .filter(
      (file) =>
        /\.[cm]?[jt]sx?$/.test(file) && existsSync(join(ROOT, folder, file))
    )

/**
 * What breaks the import rules in the code of one file of a folder. No comment in the code
 * counts: the run of the whole repository and its test both go through here.
 *
 * @param {string} folder
 * @param {string} file
 * @param {string} code
 */
const problemsOf = (folder, file, code) =>
  new Linter({ cwd: join(ROOT, folder) })
    .verify(
      code,
      [
        {
          files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
          languageOptions: { parser: tseslint.parser },
          // The files' own comments are about rules that are not loaded here.
          linterOptions: { reportUnusedDisableDirectives: "off" },
        },
        ...boundaries(nameOf(folder)),
      ],
      { filename: file, allowInlineConfig: false }
    )
    .filter((one) => one.fatal || one.ruleId === "ktrader/boundaries")
    .map((one) => `${folder}/${file}:${one.line} ${one.message}`)

describe("every file keeps the import rules, whatever its comments say", () => {
  for (const folder of folders)
    it(folder, () => {
      const wrong = codeIn(folder).flatMap((file) =>
        problemsOf(folder, file, readFileSync(join(ROOT, folder, file), "utf8"))
      )
      assert.deepEqual(wrong, [])
    })

  for (const comment of [
    "/* eslint-disable */",
    "// eslint-disable-next-line ktrader/boundaries",
    '/* eslint ktrader/boundaries: "off" */',
  ])
    it(`is not switched off by ${comment}`, () => {
      const code = `${comment}\nimport { a } from "@ktrader/db"`
      assert.equal(problemsOf("packages/core", "src/a.ts", code).length, 1)
    })

  it("fails a file that it cannot read", () => {
    const wrong = problemsOf("packages/core", "src/a.ts", "import {")
    assert.equal(wrong.length, 1)
  })

  it("reads the files", () => {
    assert.ok(codeIn("packages/core").includes("src/units.ts"))
  })
})

describe("every package.json", () => {
  it("has a row in MAY_IMPORT of boundaries.js, and the rows have no others", () => {
    // The private package lints with these rules too. It is no workspace of this repository.
    const rows = Object.keys(MAY_IMPORT).filter(
      (name) => !name.startsWith(PRIVATE_SCOPE)
    )
    assert.deepEqual(
      rows.sort(),
      workspaces.map(nameOf).sort(),
      "Give a new workspace a row in packages/eslint-config/boundaries.js, and take out the row of one that is gone."
    )
  })

  for (const folder of workspaces)
    it(`${folder} depends only on what it may import`, () => {
      const manifest = manifestOf(folder)
      const name = nameOf(folder)
      // An app is named only while a file of this workspace is excepted to import from it.
      const apps = EXCEPTIONS.filter((one) => one.workspace === name)
        .flatMap((one) => one.imports)
        .map((specifier) => specifier.split("/")[0])
      const allowed = [...(MAY_IMPORT[name] ?? []), ...TOOLS, ...apps]
      const wrong = Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
        ...manifest.optionalDependencies,
      }).filter(
        (one) =>
          one.startsWith(PRIVATE_SCOPE) ||
          ((one.startsWith("@ktrader/") || APPS.includes(one)) &&
            !allowed.includes(one.replace("@ktrader/", "")))
      )
      assert.deepEqual(
        wrong,
        [],
        `Take these out of ${folder}/package.json, or allow them in packages/eslint-config/boundaries.js.`
      )
    })

  it("keeps the private packages out of the lockfile", () => {
    const lockfile = readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8")
    assert.ok(!lockfile.includes(PRIVATE_SCOPE))
  })
})
