/**
 * Reads from the logs of finished runs of CI how long everything takes, and writes it to the
 * files that CI shares its work out by:
 *
 *   node .github/ci/measure.mjs <id of a run> [more ids]
 *
 * Do this when the parts of a run no longer end at about the same time (the runs on GitHub
 * say so). It needs `gh`, and runs in which the tests really ran: a push to main that changes
 * packages/core runs them all. What did not run keeps the number it had. Read the diff.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dirname, "../..")
const FILES = {
  /** By turbo's name of a task: what it adds to the time of a machine that has several. */
  tasks: ".github/ci/seconds.json",
  /** By file, from the folder of the bot. */
  bot: "apps/bot/test-seconds.json",
  /** By the name of the test. */
  loader: "apps/lake/test-seconds.json",
  /** By file, and by its whole name for a test that is much slower than the others there. */
  browser: "apps/web/e2e/seconds.json",
}
/** A test with so many seconds more than half of the others in its file is written down by its name. */
const MUCH_SLOWER = 4

/** @param {number[]} numbers */
const mean = (numbers) =>
  numbers.reduce((sum, one) => sum + one, 0) / numbers.length
/** @param {number[]} numbers */
const median = (numbers) =>
  numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? 0

/** @param {Map<string, number[]>} map @param {string} name @param {number} seconds */
const add = (map, name, seconds) =>
  map.set(name, [...(map.get(name) ?? []), seconds])

/** What the logs of some jobs say. @param {readonly string[]} logs */
export function readLogs(logs) {
  const [tasks, bot, loader, tests] = Array.from({ length: 4 }, () => new Map())
  /** How many parts of the browser tests there were, and which of them the logs have. */
  const parts = new Map()
  for (const raw of logs) {
    const log = raw.replace(/\x1b\[[0-9;]*m/g, "")
    // From task-seconds.sh. The tasks of one run of turbo go on beside each other, so each gets
    // its share of the time that this run took.
    const ran = [
      ...log.matchAll(/ task-seconds (\S+) ([\d.]+) of ([\d.]+) in (\S+)$/gm),
    ]
    /** @type {Map<string, number>} */
    const sums = new Map()
    for (const [, , seconds, , run = ""] of ran)
      sums.set(run, (sums.get(run) ?? 0) + Number(seconds))
    for (const [, name = "", seconds, whole, run = ""] of ran)
      add(tasks, name, (Number(seconds) / (sums.get(run) || 1)) * Number(whole))
    if (/vitest run .*--shard=/.test(log))
      for (const [, file, ms] of log.matchAll(
        / ✓ (\S+\.test\.\w+) \(\d+ tests?[^)]*\) (\d+)ms$/gm
      ))
        add(bot, file, Number(ms) / 1_000)
    // `go test -v` of .github/checks/lake.sh. The other programs in Go do not name their tests.
    for (const [, name, seconds] of log.matchAll(
      / --- PASS: (Test\w+) \(([\d.]+)s\)$/gm
    ))
      add(loader, name, Number(seconds))
    // From apps/web/e2e/part.mjs.
    for (const [, index, count] of log.matchAll(
      / Part (\d+) of (\d+): \d+ tests, about /g
    ))
      parts.set(count, new Set(parts.get(count)).add(index))
    for (const [, file, title, time, unit] of log.matchAll(
      / ✓ +\d+ \[\w+\] › (?:e2e\/)?([^:]+):\d+:\d+ › (.+) \(([\d.]+)(ms|s|m)\)$/gm
    ))
      add(
        tests,
        `${file} › ${title}`,
        Number(time) * ({ ms: 0.001, s: 1, m: 60 }[unit ?? "s"] ?? 1)
      )
  }
  /** @param {Map<string, number[]>} map */
  const means = (map) =>
    new Map([...map].map(([name, all]) => [name, mean(all)]))
  return {
    tasks: means(tasks),
    bot: means(bot),
    loader: means(loader),
    tests: means(tests),
    /** Whether every browser test was measured. */
    isWhole: [...parts].some(([count, seen]) => seen.size === Number(count)),
  }
}

/**
 * The numbers of the browser tests, from those that there were and what was measured now. The
 * tests of one file are in many parts, so a run often has only some of them. One that was not
 * measured keeps its number, unless all were: then it is no longer there.
 * @param {Record<string, number>} old @param {Map<string, number>} tests By the whole name.
 * @param {boolean} isWhole
 */
export function browserSeconds(old, tests, isWhole) {
  const before = isWhole ? {} : old
  const found = new Map(
    Object.entries(before).filter(([name]) => !tests.has(name))
  )
  /** @type {Map<string, number[]>} */
  const files = new Map()
  for (const [name, seconds] of tests)
    add(files, name.split(" › ")[0] ?? "", seconds)
  for (const [file, all] of files) {
    // Of a file that is only here in part, the few slow tests may be all that there is.
    const most = (before[file] ?? median(all)) + MUCH_SLOWER
    const usual = all.filter((seconds) => seconds <= most)
    if (usual.length > 0) found.set(file, mean(usual))
    for (const [name, seconds] of tests)
      if (name.startsWith(`${file} › `) && seconds > most)
        found.set(name, seconds)
  }
  return found
}

/** @param {string} path */
const read = (path) =>
  existsSync(join(ROOT, path))
    ? JSON.parse(readFileSync(join(ROOT, path), "utf8"))
    : {}

/** @param {string[]} args */
const api = (...args) =>
  execFileSync("gh", ["api", ...args], {
    encoding: "utf8",
    maxBuffer: 2 ** 30,
  })

function main() {
  const runs = process.argv.slice(2)
  if (runs.length === 0) throw new Error("Give the id of a run of CI.")
  const at = "repos/macanderson/ktrader/actions"
  const logs = runs.flatMap((run) =>
    JSON.parse(api(`${at}/runs/${run}/jobs?per_page=100`))
      .jobs.filter(({ conclusion }) => conclusion === "success")
      .map(({ id }) => api(`${at}/jobs/${id}/logs`))
  )
  const { tasks, bot, loader, tests, isWhole } = readLogs(logs)
  if (!isWhole)
    console.log("Not every part of the browser tests is in these runs.")
  /** @param {string} path @param {(old: Record<string, number>) => Iterable<[string, number]>} change */
  const write = (path, change) => {
    const all = [...change(read(path))].map(
      ([name, seconds]) =>
        /** @type {const} */ ([
          name,
          Math.max(0.1, Math.round(seconds * 10) / 10),
        ])
    )
    all.sort(([a], [b]) => (a < b ? -1 : 1))
    writeFileSync(
      join(ROOT, path),
      `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`
    )
  }
  write(FILES.tasks, (old) => new Map([...Object.entries(old), ...tasks]))
  write(FILES.bot, (old) => new Map([...Object.entries(old), ...bot]))
  write(FILES.loader, (old) => new Map([...Object.entries(old), ...loader]))
  write(FILES.browser, (old) => browserSeconds(old, tests, isWhole))
  console.log(
    `Measured: ${tasks.size} tasks, ${bot.size} files of the bot, ${loader.size} tests of the loader, ${tests.size} browser tests.`
  )
}

if (process.argv[1] === import.meta.filename) main()
