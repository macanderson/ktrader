/**
 * What a run of CI has to do, and on how many machines. The job `plan` of
 * .github/workflows/ci.yml runs this first, and the other jobs do what it says.
 *
 *   node .github/ci/plan.mjs            says it, for example on your own branch
 *
 * Everything that CI checks with the files of the repository is a task of turbo, so turbo
 * knows by the files whether it is due: a task whose result main has kept is not. What turbo
 * does not know about is due, and so is everything when the kept results are not there. A new
 * workspace or task needs no change here.
 *
 * The account may have only so many machines at once (.github/required-checks.md), and a
 * machine is busy for half a minute before it does anything. So small tasks share one, and only
 * what is long has more than one.
 */
import { execFile } from "node:child_process"
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

import { shareOut } from "../../packages/share-out/share-out.mjs"

const ROOT = join(import.meta.dirname, "../..")

/** The tasks of turbo that share machines. Turbo finds out who has them. */
export const TASKS =
  "lint typecheck test migrations tape aws-templates research lake lake-loader lake-past lake-reference lake-server database-restore widgets"
/** The machine that the others run on. */
const USUAL = "ubuntu-latest"
/** What needs another machine, by its name at GitHub. The servers in AWS have arm processors. */
const ELSEWHERE = {
  "ubuntu-24.04-arm": ["//#database-restore", "//#lake-server"],
  "macos-26": ["//#widgets"],
}
/** The bot's tests, each part on a machine of its own. */
const BOT = { task: "bot#test", parts: 3 }
/**
 * The browser tests, the same. They decide how long a run takes. Each part spends a minute on
 * getting ready, so one more would end only some 25 seconds sooner. A run that does everything
 * then takes 15 of the machines that the account has, and ci-parts.test.mjs allows 16.
 */
const BROWSER = { task: "web#e2e:part", parts: 7 }
/** They share one machine, in this order: the scripts of the bot and of the recorder both install themselves in /opt/ktrader. */
const IMAGES = ["bot", "recorder", "engine", "stream", "web"].map(
  (app) => `${app}#image`
)
/** Not beside the others: `build` and `typecheck` both write to apps/web/.next. */
const BUILD = "web#build"

/**
 * Seconds of work that one machine should get, so that it ends with the browser tests: a part of
 * those has 210 seconds of tests and gets ready for 45 seconds longer than the other jobs.
 */
const TARGET = 265
/** What the job `rules` does in any case. */
const RULES = 110
/** Seconds of a task that nobody has measured. */
const DEFAULT = 6

/** @typedef {{ taskId: string, task: string, hash: string, command: string, cache: { status: string } }} Task */

/**
 * What `turbo run` would do with these arguments, without the tasks that have nothing to run.
 * @param {string} args @returns {Promise<Task[]>}
 */
export async function planned(args) {
  const { stdout } = await promisify(execFile)(
    join(ROOT, "node_modules/.bin/turbo"),
    // Turbo hands on what comes after "--" in `args`, so its own option goes first.
    ["run", "--dry=json", ...args.split(" ")],
    { cwd: ROOT, maxBuffer: 2 ** 28 }
  )
  return JSON.parse(stdout).tasks.filter(
    ({ command }) => command !== "<NONEXISTENT>"
  )
}

/** @param {number} index @param {number} count */
export const botPart = (index, count = BOT.parts) =>
  `${BOT.task} -- --shard=${index}/${count}`
/** @param {number} index @param {number} count */
export const browserPart = (index, count = BROWSER.parts) =>
  `${BROWSER.task} -- ${index}/${count}`

/** Everything there is, as turbo sees it: one list for the machines that are shared, and one for each part. */
export async function everything(ask = planned) {
  const parts = (count) => Array.from({ length: count }, (_, i) => i + 1)
  const [shared, build, images, bot, browser] = await Promise.all([
    ask(TASKS),
    ask("build"),
    ask("image"),
    Promise.all(parts(BOT.parts).map((i) => ask(botPart(i)))),
    Promise.all(parts(BROWSER.parts).map((i) => ask(browserPart(i)))),
  ])
  return { shared, build, images, bot, browser }
}

/** @param {Task} task */
const isDue = ({ cache }) => cache.status !== "HIT"

/**
 * Which machines there are and what each of them runs.
 * @param {Awaited<ReturnType<typeof everything>>} all
 * @param {{ isMain: boolean, secondsOf: (taskId: string) => number }} options
 */
export function planOf(all, { isMain, secondsOf }) {
  for (const [{ taskId }, name] of [
    ...all.build.map((task) => [task, BUILD]),
    ...all.bot.flat().map((task) => [task, BOT.task]),
    ...all.browser.flat().map((task) => [task, BROWSER.task]),
  ])
    if (taskId !== name)
      throw new Error(`.github/ci/plan.mjs has no place for ${taskId}.`)
  const unknown = all.images.filter(({ taskId }) => !IMAGES.includes(taskId))
  if (unknown.length > 0)
    throw new Error(
      `Add ${unknown.map(({ taskId }) => taskId).join(", ")} to IMAGES in .github/ci/plan.mjs.`
    )

  const isBuildDue = all.build.some(isDue)
  const due = all.shared.filter(
    (task) => task.taskId !== BOT.task && isDue(task)
  )
  const ids = due.map(({ taskId }) => taskId)
  /** @param {string} name */
  const pieceOf = (name) => ({ name, seconds: secondsOf(name) })
  const elsewhere = Object.entries(ELSEWHERE).map(([os, names]) => ({
    os,
    tasks: shareOut(
      ids.filter((id) => names.includes(id)),
      pieceOf,
      1
    ).flat(),
  }))
  const here = ids.filter(
    (id) => !elsewhere.some(({ tasks }) => tasks.includes(id))
  )
  const before = RULES + (isBuildDue ? secondsOf(BUILD) : 0)
  const work = here.reduce((sum, id) => sum + secondsOf(id), before)
  // The run takes as long as its longest task, so the other machines may take as long as that.
  const each = Math.max(TARGET, ...here.map(secondsOf))
  const [rules = [], ...machines] = shareOut(
    here,
    pieceOf,
    Math.max(1, Math.ceil(work / each)),
    before
  )
  /** @param {readonly string[]} tasks The longest first. */
  const nameOf = ([longest = "", ...more]) =>
    more.length === 0 ? longest : `${longest} and ${more.length} more`
  /** @param {readonly string[]} tasks */
  const part = (tasks, os = USUAL) => ({
    name: nameOf(tasks),
    run: tasks.join(" "),
    os,
    // The tasks of the repository itself need no package of a workspace.
    only: tasks.every((id) => id.startsWith("//#")) ? "ktrader" : "",
  })
  return {
    /** Tasks for the job `rules`, which has a machine in any case. */
    rules: rules.join(" "),
    build: isBuildDue ? BUILD : "",
    parts: [
      ...machines
        .filter((tasks) => tasks.length > 0)
        .map((tasks) => part(tasks)),
      ...elsewhere
        .filter(({ tasks }) => tasks.length > 0)
        .map(({ os, tasks }) => part(tasks, os)),
      ...all.bot.flatMap((tasks, i) =>
        tasks.some(isDue)
          ? {
              ...part([BOT.task]),
              name: `Tests of the bot, ${i + 1} of ${BOT.parts}`,
              run: botPart(i + 1),
            }
          : []
      ),
    ],
    browser: all.browser.flatMap((tasks, i) =>
      tasks.some(isDue)
        ? {
            name: `Browser tests, part ${i + 1} of ${BROWSER.parts}`,
            run: browserPart(i + 1),
          }
        : []
    ),
    // On main they are always built: `release` hands them to the servers.
    images: IMAGES.filter((name) =>
      all.images.some((task) => task.taskId === name && (isMain || isDue(task)))
    ).join(" "),
  }
}

/** The results that this run did not have to work out again. They are handed on, and older ones are not. */
export const keptHashes = (
  /** @type {Awaited<ReturnType<typeof everything>>} */ all
) => [
  ...new Set(
    [all.shared, all.build, all.images, ...all.bot, ...all.browser]
      .flat()
      .filter((task) => !isDue(task))
      .map(({ hash }) => hash)
  ),
]

/**
 * Copies the results with these hashes from one folder of turbo to another, and no others.
 * @param {string} from @param {string} to @param {readonly string[]} hashes
 */
export function copyResults(from, to, hashes) {
  mkdirSync(to, { recursive: true })
  // Without a kept result the folder may not be there.
  if (hashes.length === 0) return
  for (const file of readdirSync(from))
    if (hashes.some((hash) => file.startsWith(hash)))
      copyFileSync(join(from, file), join(to, file))
}

async function main() {
  const seconds = JSON.parse(
    readFileSync(join(import.meta.dirname, "seconds.json"), "utf8")
  )
  const all = await everything()
  const plan = planOf(all, {
    isMain: process.env.GITHUB_EVENT_NAME === "push",
    secondsOf: (taskId) => seconds[taskId] ?? DEFAULT,
  })
  console.log(JSON.stringify(plan, null, 2))
  if (process.env.GITHUB_OUTPUT)
    for (const [name, value] of Object.entries(plan))
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `${name}=${typeof value === "string" ? value : JSON.stringify(value)}\n`
      )
  // For the next run: the job `keep` puts them together with the results of this one.
  const [, , folder] = process.argv
  if (folder) copyResults(join(ROOT, ".turbo/cache"), folder, keptHashes(all))
}

if (process.argv[1] === import.meta.filename) await main()
