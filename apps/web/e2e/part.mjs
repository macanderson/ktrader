/**
 * One share of the browser tests, for a machine of CI:
 *
 *   pnpm --filter web e2e:part 2/7           runs it
 *   node apps/web/e2e/part.mjs 2/7 --list    says which tests it has, and runs none
 *
 * Playwright's own `--shard` gives each part the same number of tests, and the slowest part
 * then takes twice as long as the fastest. This goes by seconds.json next to it: how long a
 * test takes, by the name of its file, or by its whole name when it is much slower than the
 * others there. A test without a number counts as DEFAULT. How to measure them again:
 * .github/ci/measure.mjs.
 */
import { execFile, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { partOf, shareOut } from "@ktrader/share-out"

const HERE = import.meta.dirname
const APP = join(HERE, "..")
const PLAYWRIGHT = fileURLToPath(import.meta.resolve("@playwright/test/cli"))
/** Seconds of a test that nobody has measured. */
const DEFAULT = 4
/** Its two servers need a build of their own, so one part has all of its tests, and only that one builds it. */
const FRONTEND = { file: "frontend.e2e.ts", secondsToBuild: 30 }
const SECONDS = JSON.parse(readFileSync(join(HERE, "seconds.json"), "utf8"))

/**
 * Every test that Playwright finds, or those of a list, by its name in such a list:
 * "[phone] › bot.e2e.ts › Bot › says ...".
 * @param {...string} args
 */
export async function testsFound(...args) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [PLAYWRIGHT, "test", "--list", "--reporter=json", ...args],
    { cwd: APP, maxBuffer: 2 ** 28 }
  )
  /** @type {string[]} */
  const names = []
  /** @param {{ title: string, suites?: any[], specs?: any[] }} suite @param {string[]} path */
  const read = ({ title, suites = [], specs = [] }, path) => {
    const here = [...path, title]
    for (const one of suites) read(one, here)
    for (const spec of specs)
      for (const { projectName } of spec.tests)
        names.push([`[${projectName}]`, ...here, spec.title].join(" › "))
  }
  for (const file of JSON.parse(stdout).suites) read(file, [])
  return names
}

/** @param {string} name */
const fileOf = (name) => name.split(" › ")[1] ?? ""

/** @param {string} name @param {Record<string, number>} [seconds] */
export const secondsOf = (name, seconds = SECONDS) =>
  seconds[name.split(" › ").slice(1).join(" › ")] ??
  seconds[fileOf(name)] ??
  DEFAULT

/**
 * The tests of each part. A file that sets a mode of its own (`test.describe.configure`) wants
 * its tests one after the other, or shares a server between them, so it stays whole.
 * @param {readonly string[]} names @param {number} count
 * @param {(file: string) => boolean} isWhole
 */
export function partsOf(names, count, isWhole) {
  /** @type {Map<string, string[]>} */
  const groups = new Map()
  for (const name of names) {
    const [project] = name.split(" › ")
    const file = fileOf(name)
    const group =
      file === FRONTEND.file
        ? file
        : isWhole(file)
          ? `${project} ${file}`
          : name
    groups.set(group, [...(groups.get(group) ?? []), name])
  }
  return shareOut(
    [...groups],
    ([name, tests]) => ({
      name,
      seconds: tests.reduce(
        (sum, test) => sum + secondsOf(test),
        name === FRONTEND.file ? FRONTEND.secondsToBuild : 0
      ),
    }),
    count
  ).map((share) => share.flatMap(([, tests]) => tests))
}

/** @param {string} file */
const setsItsMode = (file) =>
  /describe\.configure\(\{[^}]*\bmode:/.test(
    readFileSync(join(HERE, file), "utf8")
  )

async function main() {
  const [, , part, option] = process.argv
  const { index, count } = partOf(part)
  const mine = partsOf(await testsFound(), count, setsItsMode)[index - 1] ?? []
  if (mine.length === 0) throw new Error("This part has no test.")
  const folder = mkdtempSync(join(tmpdir(), "e2e-part-"))
  const list = join(folder, "tests.txt")
  writeFileSync(list, mine.join("\n"))
  try {
    // A name that Playwright does not read as it was written would leave its test out in silence.
    const read = await testsFound(`--test-list=${list}`)
    if (read.toSorted().join("\n") !== mine.toSorted().join("\n")) {
      const lost = mine.filter((name) => !read.includes(name))
      throw new Error(
        `Playwright found ${read.length} of the ${mine.length} tests of this part. Not found:\n${lost.join("\n")}`
      )
    }
    // .github/checks/ci-parts.test.mjs compares the lists of all parts with everything there is.
    if (option === "--list") return console.log(read.join("\n"))
    const seconds = mine.reduce((sum, name) => sum + secondsOf(name), 0)
    // measure.mjs learns from this line whether it has seen every part.
    console.log(
      `Part ${index} of ${count}: ${mine.length} tests, about ${Math.round(seconds)} s.`
    )
    // One test at a time. Four servers run next to the browser, and the tests that look for a
    // jump in the layout need a machine that is not busy with a second browser.
    const args = ["--forbid-only", "--workers=1", `--test-list=${list}`]
    process.exitCode = await new Promise((resolve, reject) =>
      spawn(process.execPath, [PLAYWRIGHT, "test", ...args], {
        cwd: APP,
        stdio: "inherit",
        env: mine.some((name) => fileOf(name) === FRONTEND.file)
          ? process.env
          : { ...process.env, E2E_NO_FRONTEND: "1" },
      })
        .on("error", reject)
        .on("close", (code) => resolve(code ?? 1))
    )
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

if (process.argv[1] === import.meta.filename) await main()
