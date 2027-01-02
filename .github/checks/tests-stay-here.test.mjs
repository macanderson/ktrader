// No unit test may see a live key: a cloud session has them all in its environment.
// scripts/tests-stay-here.mjs takes them away. This finds a package or a name that it misses.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { it } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const GUARD = "scripts/tests-stay-here.mjs"
const files = execFileSync(
  "git",
  [
    "ls-files",
    "apps/*.ts",
    "apps/*.tsx",
    "apps/*.mjs",
    "packages/*.ts",
    "packages/*.mjs",
  ],
  { cwd: ROOT, encoding: "utf8", maxBuffer: 1e8 }
)
  .split("\n")
  .filter((file) => /^(apps|packages)\//.test(file) && existsSync(ROOT + file))
  .filter((file) => !/\.(test|e2e)\.m?tsx?$|\.test\.mjs$|\/e2e\//.test(file))
const reads = files
  .map((file) => ({ file, text: readFileSync(ROOT + file, "utf8") }))
  .filter(({ text }) => text.includes("process.env"))

it("guards the tests of every package that reads the environment", () => {
  const folders = new Set(
    reads.map(({ file }) => file.split("/").slice(0, 2).join("/"))
  )
  const open = [...folders].filter((folder) => {
    if (!existsSync(`${ROOT}${folder}/package.json`)) return false
    const { scripts } = JSON.parse(
      readFileSync(`${ROOT}${folder}/package.json`, "utf8")
    )
    if (!scripts?.test?.includes("vitest")) return false
    return !["mjs", "ts", "mts"].some((end) => {
      const config = `${ROOT}${folder}/vitest.config.${end}`
      return existsSync(config) && readFileSync(config, "utf8").includes(GUARD)
    })
  })
  assert.deepEqual(
    open,
    [],
    `Their tests see the live keys of a cloud session. Name ${GUARD} in "setupFiles" of their vitest.config.mjs, as packages/db does.`
  )
})

it("takes away every key that the code reads", () => {
  const names = new Set(
    files.flatMap((file) =>
      [
        ...readFileSync(ROOT + file, "utf8").matchAll(
          /\benv\.([A-Z][A-Z0-9_]*(?:TOKEN|KEY|KEY_ID|SECRET|BUCKET)|DATABASE_[A-Z_]+)\b/g
        ),
      ].map(([, name]) => name)
    )
  )
  assert.ok(names.has("DATABASE_URL") && names.has("KALSHI_PRIVATE_KEY"))
  const left = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(new URL(`../../${GUARD}`, import.meta.url).href)})
       console.log(Object.keys(process.env).join("\\n"))`,
    ],
    {
      encoding: "utf8",
      env: Object.fromEntries([...names].map((name) => [name, "made-up"])),
    }
  )
    .split("\n")
    .filter((name) => names.has(name))
  assert.deepEqual(left, [], `Add them to LIVE in ${GUARD}.`)
})
