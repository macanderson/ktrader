/**
 * CI does only what is due, on as few machines as that needs: .github/ci/plan.mjs says what, and
 * the jobs of .github/workflows/ci.yml do it. What the plan forgets is never run, and nothing else
 * would show it. So this asks turbo what each machine runs, and compares that with everything
 * there is. It also starts the commands that decide whether a run is green.
 */
import assert from "node:assert/strict"
import { execFile, execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { describe, it } from "node:test"
import { promisify } from "node:util"

import { loaderTests } from "./loader-part.mjs"
import { testsFound } from "../../apps/web/e2e/part.mjs"
import { FIRST } from "../../apps/web/e2e/servers.ts"
import { browserSeconds, readLogs } from "../ci/measure.mjs"
import { everything, keptHashes, planned, planOf, TASKS } from "../ci/plan.mjs"

const ROOT = join(import.meta.dirname, "../..")
const CI = ".github/workflows/ci.yml"
const PLAN = ".github/ci/plan.mjs"
const workflow = readFileSync(join(ROOT, CI), "utf8")
/** @param {string} path */
const json = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"))
const tracked = execFileSync("git", ["ls-files"], {
  cwd: ROOT,
  encoding: "utf8",
  maxBuffer: 2 ** 26,
}).split("\n")

/** The lines of one job. @param {string} name */
const job = (name) =>
  (workflow.split(new RegExp(`^ {2}${name}:\\n`, "m"))[1] ?? "").split(
    /^ {2}\S/m
  )[0] ?? ""
/** The names of all jobs. */
const jobs = [
  ...(workflow.split(/^jobs:\n/m)[1] ?? "").matchAll(/^ {2}([\w-]+):\n/gm),
].map(([, name = ""]) => name)

const real = await everything()
/** The same tasks, with these due and no others. @param {(taskId: string) => boolean} due */
const withDue = (due) => {
  /** @param {import("../ci/plan.mjs").Task[]} tasks */
  const marked = (tasks) =>
    tasks.map((task) => ({
      ...task,
      cache: { status: due(task.taskId) ? "MISS" : "HIT" },
    }))
  return {
    shared: marked(real.shared),
    build: marked(real.build),
    images: marked(real.images),
    split: real.split.map((one) => ({ ...one, tasks: marked(one.tasks) })),
    browser: real.browser.map((one) => ({ ...one, tasks: marked(one.tasks) })),
  }
}
const seconds = json(".github/ci/seconds.json")
/** @param {(taskId: string) => boolean} due */
const plan = (due, isMain = false) =>
  planOf(withDue(due), {
    isMain,
    secondsOf: (taskId) => seconds[taskId] ?? 6,
  })
/** What every machine of a plan is told to run. @param {ReturnType<typeof planOf>} plan */
const runs = ({ rules, build, parts, browser, images }) =>
  [
    rules,
    build,
    images,
    ...[...parts, ...browser].map(({ run }) => run),
  ].filter(Boolean)

describe("the plan of a run", () => {
  it("has every task of every workspace once, when all of them are due", async () => {
    /** @type {string[]} */
    const found = []
    for (const run of runs(plan(() => true))) {
      const [, shard = ""] = run.split(" -- ")
      for (const { taskId } of await planned(run))
        found.push(`${taskId} ${shard}`.trim())
    }
    const shards = [
      ...real.split.map(({ run }) => run.replace(" -- ", " ")),
      ...real.browser.map(({ run }) => run.replace(" -- ", " ")),
    ]
    const whole = (await planned(`${TASKS} build image e2e:part`))
      .map(({ taskId }) => taskId)
      .filter((id) => !shards.some((shard) => shard.startsWith(`${id} `)))
    assert.deepEqual(
      found.toSorted(),
      [...whole, ...shards].toSorted(),
      `Each of these has to run once, whole or in all of its shards. See ${PLAN}.`
    )
  })

  it("leaves no kind of task out that turbo.json has", () => {
    // Started by hand, or by one of the others.
    const byHand = ["dev", "transit"]
    const { tasks } = json("turbo.json")
    const kinds = new Set(
      Object.keys(tasks).map((name) => name.split("#").at(-1))
    )
    assert.deepEqual(
      [...kinds].filter((kind) => !byHand.includes(kind)).sort(),
      [...TASKS.split(" "), "build", "e2e:part", "image"].sort(),
      `CI runs what ${PLAN} asks turbo for. Add a new kind of task to TASKS there.`
    )
  })

  it("starts no machine when nothing is due, and builds the images on main all the same", () => {
    const nothing = { rules: "", build: "", parts: [], browser: [] }
    assert.deepEqual(
      plan(() => false),
      { ...nothing, images: "" }
    )
    assert.deepEqual(
      plan(() => false, true),
      {
        ...nothing,
        images: "bot#image recorder#image engine#image stream#image web#image",
      }
    )
  })

  it("gives a small change to the machine that is there in any case", () => {
    const small = plan((id) => id === "cli#test" || id === "cli#lint")
    assert.deepEqual(small.rules.split(" ").sort(), ["cli#lint", "cli#test"])
    assert.deepEqual([small.parts, small.browser, small.images], [[], [], ""])
  })

  it("gives what needs another machine to one of that kind, and nothing else", () => {
    const { rules, parts } = plan(() => true)
    assert.ok(rules.length > 0)
    assert.deepEqual(
      parts.filter(({ os }) => os !== "ubuntu-latest"),
      [
        {
          name: "//#lake-server and 1 more",
          run: "//#lake-server //#database-restore",
          os: "ubuntu-24.04-arm",
          only: "ktrader",
        },
        {
          name: "//#widgets",
          run: "//#widgets",
          os: "macos-26",
          only: "ktrader",
        },
      ]
    )
    for (const { run, only } of parts)
      assert.equal(
        only === "",
        run.split(" ").some((id) => /^[@\w]+.*#/.test(id)),
        run
      )
  })

  it("leaves machines for another run, also when everything is due", () => {
    const [, limit] =
      /at most \*\*(\d+)\*\* at the same moment/.exec(
        readFileSync(join(ROOT, ".github/required-checks.md"), "utf8")
      ) ?? []
    assert.equal(limit, "16")
    for (const isMain of [false, true]) {
      const { parts, browser } = plan(() => true, isMain)
      // Beside them: the rules and the images. The plan comes before, the two summaries after.
      const atOnce = parts.length + browser.length + 2
      assert.ok(
        atOnce <= 16,
        `${atOnce} machines at once. Give a machine more in ${PLAN} (SPLIT), or make fewer parts.`
      )
      // As many as every pull request started when there was no plan.
      assert.ok(1 + atOnce + 2 < 21)
    }
  })

  it("gives the shared tasks the machines that the rest leaves", () => {
    const shared = (/** @type {(id: string) => boolean} */ isDue) =>
      plan(isDue).parts.filter(
        ({ os, run }) => os === "ubuntu-latest" && !run.includes(" -- ")
      ).length
    const whole = shared(() => true)
    assert.ok(shared((id) => id !== "//#lake-loader") > whole)
  })

  it("does not go on with a task that it has no place for", () => {
    const all = withDue(() => true)
    const [task] = all.build
    assert.ok(task)
    for (const extra of [
      { build: [task, { ...task, taskId: "cli#build" }] },
      { images: [{ ...task, taskId: "cli#image" }] },
    ])
      assert.throws(
        () =>
          planOf({ ...all, ...extra }, { isMain: false, secondsOf: () => 1 }),
        /cli#(build|image)/
      )
  })

  it("hands on the results that still hold, and no others", () => {
    const [first] = real.shared
    assert.deepEqual(keptHashes(withDue((id) => id !== first?.taskId)), [
      first?.hash,
    ])
  })
})

/** Runs a program without waiting for it, so that several can run at once. */
const start = promisify(execFile)

describe("the parts of the long tests", () => {
  /** What a script of a workspace prints, line by line. @param {string} folder @param {string[]} args */
  const lines = async (folder, ...args) => {
    const { stdout } = await start(process.execPath, args, {
      cwd: join(ROOT, folder),
      maxBuffer: 2 ** 28,
    })
    return stdout.split("\n").filter(Boolean)
  }
  /**
   * What the plan has the parts of a task do, by what it hands to the program after "--".
   * @param {string} task @param {(argument: string) => Promise<string[]>} list
   */
  const listed = (task, list) => {
    const { parts, browser } = plan(() => true)
    return Promise.all(
      [...parts, ...browser]
        .map(({ run }) => run.split(" -- "))
        .filter(([name]) => name === task)
        .map(([, argument = ""]) => list(argument))
    )
  }
  /** @param {string[][]} parts @param {string[]} all */
  const holdAll = (parts, all) => {
    assert.ok(parts.length > 0, "No machine runs them.")
    for (const part of parts) assert.ok(part.length > 0, "A part is empty.")
    assert.deepEqual(parts.flat().toSorted(), all.toSorted())
  }

  it("have every browser test once", async () => {
    const all = await testsFound()
    assert.ok(all.length > 300)
    const parts = await listed("web#e2e:part", (part) =>
      lines("apps/web", "e2e/part.mjs", part, "--list")
    )
    holdAll(parts, all)
    // Its servers have a build of their own, and only a part with such a test starts them.
    const withFrontend = parts.filter((part) =>
      part.some((name) => name.includes(" › frontend.e2e.ts › "))
    )
    assert.equal(withFrontend.length, 1)
  })

  it("have every test of the lake's loader once", async () => {
    const all = loaderTests()
    assert.ok(all.length > 50)
    holdAll(
      await listed("//#lake-loader", (part) =>
        lines(".github/checks", "loader-part.mjs", part, "--list")
      ),
      all
    )
  })

  it("take a test of the loader wherever Go finds one", () => {
    const folder = mkdtempSync(join(tmpdir(), "loader-"))
    try {
      /** @param {string} path @param {string} text */
      const write = (path, text) => {
        mkdirSync(dirname(join(folder, path)), { recursive: true })
        writeFileSync(join(folder, path), text)
      }
      write(
        "a_test.go",
        "func TestMain(m *testing.M) {}\nfunc TestA(t *testing.T) {}\nfunc FuzzB(f *testing.F) {}\nfunc ExampleC() {}\nfunc helper(t *testing.T) {}\n"
      )
      write("a.go", "func TestNot(t *testing.T) {}\n")
      // The same name in another package: one pattern runs both.
      write(
        "extra/deep/b_test.go",
        "func TestA(t *testing.T) {}\nfunc TestD(t *testing.T) {}\n"
      )
      write("own/go.mod", "module own\n")
      write("own/c_test.go", "func TestOwn(t *testing.T) {}\n")
      assert.deepEqual(loaderTests(folder).toSorted(), [
        "ExampleC",
        "FuzzB",
        "TestA",
        "TestD",
      ])
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it("have every test file of the bot once", async () => {
    const VITEST = "node_modules/vitest/vitest.mjs"
    /** @param {string[]} args */
    const files = (...args) =>
      lines("apps/bot", VITEST, "list", "--filesOnly", ...args)
    const all = await files()
    assert.deepEqual(
      all.toSorted(),
      tracked
        .filter((file) => /^apps\/bot\/.*\.test\.[cm]?[jt]sx?$/.test(file))
        .map((file) => file.slice("apps/bot/".length))
        .sort()
    )
    holdAll(await listed("bot#test", files), all)
  })
})

/** @type {Map<string, Set<string>>} */
const asked = new Map()
/** The files that turbo counts for a task and for all that it waits for. @param {string} task */
const countedFor = (task) => {
  const known = asked.get(task)
  if (known) return known
  const { tasks } = JSON.parse(
    execFileSync("pnpm", ["exec", "turbo", "run", task, "--dry=json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 2 ** 28,
    })
  )
  const files = new Set(
    tasks.flatMap(({ directory, inputs }) =>
      Object.keys(inputs).map((name) => join(directory, name))
    )
  )
  asked.set(task, files)
  return files
}
/**
 * How many of the files below a folder count, as "all", "none" or a number.
 * @param {Set<string>} counted @param {string} folder
 */
const count = (counted, folder) => {
  const files = tracked.filter((file) => file.startsWith(folder))
  assert.ok(files.length > 0, `There is nothing in ${folder}.`)
  const found = files.filter((file) => counted.has(file)).length
  return found === files.length ? "all" : found === 0 ? "none" : found
}

/** The folders of Go modules, and the task of turbo that tests each. */
const GO_TASKS = {
  "apps/lake": "//#lake-loader",
  "apps/lake/past": "//#lake-past",
  "apps/lake/reference": "//#lake-reference",
  "apps/tape": "//#tape",
}
/** The folder of the module that a file in Go belongs to. @param {string} file @returns {string} */
const moduleOf = (file) => {
  const folder = dirname(file)
  return folder === "." || tracked.includes(`${folder}/go.mod`)
    ? folder
    : moduleOf(folder)
}

/** The files that say what the jobs do. */
const JOBS = /^\.github\/(workflows|actions|ci)\//
/** The scripts that the job of the browser tests runs beside them. */
const BROWSER_SCRIPTS = [
  ...new Set(job("browser").match(/\.github\/ci\/[\w-]+\.sh/g)),
].sort()

describe("what makes a check due", () => {
  /** @param {string} task @param {string[]} due @param {string[]} not */
  const holds = (task, due, not) => {
    const counted = countedFor(task)
    assert.deepEqual(
      tracked.filter((file) => JOBS.test(file) && counted.has(file)),
      /#(image|e2e:part)$/.test(task)
        ? [
            ".github/actions/setup/action.yml",
            ...(task.endsWith("#e2e:part") ? BROWSER_SCRIPTS : []),
            CI,
          ]
        : [],
      `${task}: what it counts of the jobs themselves. Its "inputs" are in turbo.json.`
    )
    for (const folder of due)
      assert.equal(count(counted, folder), "all", `${task}: ${folder}`)
    for (const folder of not)
      assert.equal(count(counted, folder), "none", `${task}: ${folder}`)
  }

  it("the browser tests: the web app, its tests and all that it is made from", () => {
    holds(
      "web#e2e:part",
      [
        "apps/web/",
        "apps/web/e2e/",
        "packages/ui/",
        "packages/core/",
        "packages/capabilities/",
        // Its bot is started by the tests of the Bot page.
        "apps/bot/",
        // The job /api/cron/record of the web app is the recorder's `recorder/shift`.
        "apps/recorder/",
      ],
      [
        "docs/",
        "research/",
        "terraform/",
        "infra/",
        ".github/checks/",
        "apps/tape/",
        "apps/engine/",
        "apps/stream/",
        "apps/cli/",
        "packages/platform-tests/",
      ]
    )
  })

  // Their jobs have steps of their own: a browser, fonts, a build with other settings, other
  // processors. A change that breaks one has to be red in its own pull request.
  it("the browser tests and the images: also the jobs that run them", () => {
    for (const task of ["web#e2e:part", ...real.images.map((t) => t.taskId)])
      holds(task, [CI, ".github/actions/setup/"], [])
  })

  it("the unit tests: not the jobs that run them", () => {
    for (const task of ["bot#test", "web#test", "@ktrader/core#test"])
      holds(task, [], [".github/workflows/", ".github/actions/", ".github/ci/"])
  })

  it("the recorder of every market and Terraform: their folders and what those read", () => {
    holds(
      "//#tape",
      [
        "apps/tape/",
        "terraform/",
        "apps/stella/deploy/",
        "apps/lake/ask/",
        ".github/checks/tape",
      ],
      ["docs/", "apps/web/", "apps/bot/", "packages/"]
    )
  })

  it("the templates of the servers, and the scripts that they are compared with", () => {
    holds(
      "//#aws-templates",
      [
        "apps/bot/deploy/aws/",
        "apps/recorder/deploy/aws/",
        ".github/checks/stacks.py",
      ],
      ["docs/", "apps/web/", "apps/bot/src/", "packages/"]
    )
  })

  it("each part of the lake: its own folder and the SQL", () => {
    const ELSE = ["docs/", "apps/web/", "packages/core/", "apps/tape/"]
    holds(
      "//#lake",
      [
        "apps/lake/sql/",
        "apps/lake/door/",
        "apps/lake/ask/",
        "packages/live/src/variables/lake/made-up/",
      ],
      [...ELSE, "apps/lake/past/", "apps/lake/reference/", "apps/lake/main.go"]
    )
    holds(
      "//#lake-loader",
      [
        "apps/lake/main.go",
        "apps/lake/sql/",
        "apps/lake/testdata/",
        "packages/live/src/variables/lake/market-rows.sql",
      ],
      [...ELSE, "apps/lake/past/", "apps/lake/reference/", "terraform/"]
    )
    for (const part of ["past", "reference"])
      holds(
        `//#lake-${part}`,
        [`apps/lake/${part}/`, "apps/lake/sql/"],
        [...ELSE, "apps/lake/main.go", "apps/lake/ask/", "terraform/"]
      )
    holds(
      "//#lake-server",
      ["apps/lake/", "terraform/live/lake/"],
      [...ELSE, "terraform/live/data/"]
    )
  })

  it("the tests in Go: all code of their module, and every file that one opens by its name", () => {
    let found = 0
    for (const [folder, task] of Object.entries(GO_TASKS)) {
      const counted = countedFor(task)
      for (const file of tracked.filter(
        (file) => file.endsWith(".go") && moduleOf(file) === folder
      )) {
        assert.ok(
          counted.has(file),
          `Add ${file} to the "inputs" of "${task}" in turbo.json.`
        )
        if (!file.endsWith("_test.go")) continue
        for (const [, name = ""] of readFileSync(
          join(ROOT, file),
          "utf8"
        ).matchAll(/os\.ReadFile\("([^"]+)"/g)) {
          found++
          assert.equal(
            count(counted, join(dirname(file), name)),
            "all",
            `${file} reads ${name}. Add it to the "inputs" of "${task}" in turbo.json.`
          )
        }
      }
    }
    assert.ok(found > 5)
  })

  it("the database: its package for the migrations, its server for the restore", () => {
    holds(
      "@ktrader/db#migrations",
      ["packages/db/", "packages/core/", ".github/checks/migrations.sh"],
      ["docs/", "apps/", "terraform/"]
    )
    holds(
      "//#database-restore",
      ["terraform/live/data/", ".github/checks/database-commit.sh"],
      ["docs/", "apps/", "packages/", "terraform/live/lake/"]
    )
  })

  it("the research programs and the widgets: their folders", () => {
    holds("//#research", ["research/"], ["docs/", "apps/", "packages/"])
    holds("//#widgets", ["apps/widget/"], ["docs/", "apps/web/", "packages/"])
  })

  it("an image: its program, its packages, and the script that tests it", () => {
    // The gap scanner runs from the web app's image, which does not name it as a package.
    assert.equal(count(countedFor("web#image"), "apps/gap-scan/"), "all")
    for (const app of ["bot", "recorder", "engine", "stream", "web"])
      holds(
        `${app}#image`,
        [
          `apps/${app}/`,
          "packages/core/",
          "pnpm-lock.yaml",
          "pnpm-workspace.yaml",
          "package.json",
          ...tracked.filter((file) =>
            new RegExp(`^\\.github/checks/${app}-[a-z]+\\.sh$`).test(file)
          ),
        ],
        [
          "docs/",
          "research/",
          "apps/tape/",
          ...(app === "web" ? ["apps/cli/src/"] : ["apps/web/app/"]),
        ]
      )
  })
})

describe("the seconds that the work is shared out by", () => {
  it("name tasks and files that are there", () => {
    const known = [
      real.shared,
      real.build,
      real.images,
      ...[...real.split, ...real.browser].map(({ tasks }) => tasks),
    ]
      .flat()
      .map(({ taskId }) => taskId)
    const HOW = "Take these out, or rename them with their file."
    assert.deepEqual(
      Object.keys(seconds).filter((name) => !known.includes(name)),
      [],
      HOW
    )
    for (const [folder, file] of [
      ["apps/bot", "apps/bot/test-seconds.json"],
      ["apps/web/e2e", "apps/web/e2e/seconds.json"],
    ])
      assert.deepEqual(
        Object.keys(json(file)).filter(
          (name) => !existsSync(join(ROOT, folder, name.split(" › ")[0] ?? ""))
        ),
        [],
        `${file}: ${HOW}`
      )
  })

  it("name tests of the loader that are there", () => {
    const all = loaderTests()
    assert.deepEqual(
      Object.keys(json("apps/lake/test-seconds.json")).filter(
        (name) => !all.includes(name)
      ),
      []
    )
  })

  const at = "2026-12-30T10:00:00.0000000Z "
  /** A log as GitHub writes it. @param {string[]} lines */
  const log = (...lines) => lines.map((line) => at + line).join("\n")
  /** What Playwright says of a test that passed. @param {string} title @param {string} time */
  const passed = (title, time) =>
    `web:e2e:part:   ✓  1 [phone] › e2e/x.e2e.ts:1:2 › Page › ${title} (${time})`

  it("are read from the logs of a run", () => {
    const { tasks, bot, loader, tests, isWhole } = readLogs([
      log(
        "task-seconds web#test 60 of 90 in a",
        "task-seconds cli#test 30 of 90 in a"
      ),
      log(
        "bot:test: $ vitest run --testTimeout 60000 --shard=1/3",
        "bot:test:  \x1b[32m✓\x1b[39m src/a.test.ts (3 tests) 1500ms"
      ),
      log("//:lake-loader: --- PASS: TestA (61.25s)"),
      log(
        "web:e2e:part: Part 2 of 2: 2 tests, about 3 s.",
        passed("a", "900ms"),
        passed("b", "1.1m")
      ),
    ])
    assert.deepEqual(Object.fromEntries(tasks), {
      "web#test": 60,
      "cli#test": 30,
    })
    assert.deepEqual(Object.fromEntries(bot), { "src/a.test.ts": 1.5 })
    assert.deepEqual(Object.fromEntries(loader), { TestA: 61.25 })
    assert.deepEqual(Object.fromEntries(tests), {
      "x.e2e.ts › Page › a": 0.9,
      "x.e2e.ts › Page › b": 66,
    })
    assert.equal(isWhole, false)
  })

  it("know when every part of the browser tests was there", () => {
    /** @param {string[]} parts */
    const isWhole = (...parts) =>
      readLogs(
        parts.map((part) =>
          log(`web:e2e:part: Part ${part}: 9 tests, about 9 s.`)
        )
      ).isWhole
    assert.equal(isWhole("1 of 2", "2 of 2"), true)
    assert.equal(isWhole("1 of 2", "1 of 2"), false)
    assert.equal(isWhole("1 of 2", "2 of 3", "3 of 3"), false)
    assert.equal(isWhole(), false)
  })

  it("count each run of turbo by itself, when a job has more than one", () => {
    const folder = mkdtempSync(join(tmpdir(), "task-seconds-"))
    try {
      const script = ".github/ci/task-seconds.sh"
      mkdirSync(join(folder, dirname(script)), { recursive: true })
      copyFileSync(join(ROOT, script), join(folder, script))
      mkdirSync(join(folder, ".turbo/runs"), { recursive: true })
      /** @param {string} id @param {number} whole @param {Record<string, number>} tasks */
      const summary = (id, whole, tasks) =>
        writeFileSync(
          join(folder, `.turbo/runs/${id}.json`),
          JSON.stringify({
            id,
            execution: { startTime: 1_000, endTime: 1_000 + whole * 1_000 },
            tasks: [
              { taskId: "web#transit", execution: null },
              ...Object.entries(tasks).map(([taskId, seconds]) => ({
                taskId,
                execution: {
                  startTime: 5_000,
                  endTime: 5_000 + seconds * 1_000,
                },
              })),
            ],
          })
        )
      // The job `rules`: first what is small, then the build.
      summary("a", 20, { "web#lint": 20, "web#typecheck": 20 })
      summary("b", 40, { "web#build": 40 })
      const printed = execFileSync("bash", [join(folder, script)], {
        encoding: "utf8",
      })
      const { tasks } = readLogs([log(...printed.trim().split("\n"))])
      assert.deepEqual(Object.fromEntries(tasks), {
        "web#lint": 10,
        "web#typecheck": 10,
        "web#build": 40,
      })
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it("keep the number of a browser test that was not measured", () => {
    const SLOW = "x.e2e.ts › Page › slow"
    const old = { "x.e2e.ts": 2, [SLOW]: 30, "y.e2e.ts": 5 }
    /** @param {Record<string, number>} tests @param {boolean} [isWhole] */
    const after = (tests, isWhole = false) =>
      Object.fromEntries(
        browserSeconds(
          old,
          new Map(
            Object.entries(tests).map(([name, s]) => [
              `x.e2e.ts › Page › ${name}`,
              s,
            ])
          ),
          isWhole
        )
      )
    // The part with the slow one failed.
    assert.deepEqual(after({ a: 3, b: 5 }), { ...old, "x.e2e.ts": 4 })
    // Only its part ran. The others of the file are no slower for that.
    assert.deepEqual(after({ slow: 40 }), { ...old, [SLOW]: 40 })
    assert.deepEqual(after({ slow: 2 }), { "x.e2e.ts": 2, "y.e2e.ts": 5 })
    // All parts ran, so what has no number now is no longer there.
    assert.deepEqual(after({ a: 1, b: 1, other: 20 }, true), {
      "x.e2e.ts": 1,
      "x.e2e.ts › Page › other": 20,
    })
  })
})

describe("the check of apps/tape and terraform", () => {
  /** Whether tape.sh is green when its tools answer like this. @param {Record<string, string>} tools */
  const tape = (tools) => {
    const folder = mkdtempSync(join(tmpdir(), "tape-"))
    try {
      for (const path of [".github/checks", "apps/tape", "terraform", "bin"])
        mkdirSync(join(folder, path), { recursive: true })
      const script = join(folder, ".github/checks/tape.sh")
      copyFileSync(join(ROOT, ".github/checks/tape.sh"), script)
      const GO = ".github/checks/go.sh"
      copyFileSync(join(ROOT, GO), join(folder, GO))
      for (const other of [
        ".github/checks/tape-alarm.sh",
        ".github/checks/tape-coins-commit.sh",
        "terraform/live/past/tests/scripts.sh",
        "terraform/live/platform/tests/up.test.mjs",
      ]) {
        mkdirSync(join(folder, dirname(other)), { recursive: true })
        writeFileSync(join(folder, other), "")
      }
      const all = { go: "", gofmt: "", docker: "", shellcheck: "", ...tools }
      for (const [name, code] of Object.entries(all)) {
        writeFileSync(join(folder, "bin", name), `#!/bin/bash\n${code}\n`)
        chmodSync(join(folder, "bin", name), 0o755)
      }
      const { status, stdout } = spawnSync("bash", [script], {
        encoding: "utf8",
        env: { PATH: `${join(folder, "bin")}:${process.env.PATH}` },
      })
      return { isGreen: status === 0, stdout }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }

  it("is red when one of its tools is", () => {
    assert.equal(tape({}).isGreen, true)
    for (const [name, code] of [
      ["go", "[[ $1 != vet ]]"],
      ["go", "[[ $1 != test ]]"],
      ["docker", '[[ "$*" != *fmt* ]]'],
      ["docker", '[[ "$*" != *validate* ]]'],
      ["shellcheck", "exit 1"],
    ])
      assert.equal(tape({ [name]: code }).isGreen, false, `${name}: ${code}`)
  })

  it("is red when a file is not formatted, whatever gofmt ends with", () => {
    for (const code of [0, 1]) {
      const { isGreen, stdout } = tape({
        gofmt: `[[ $1 == -l ]] && echo a.go && exit\necho the difference\nexit ${code}`,
      })
      assert.equal(isGreen, false, `gofmt -d ends with ${code}`)
      assert.match(stdout, /the difference/)
    }
  })
})

/** The scripts that a machine of a plan starts for what is no workspace. */
const SCRIPTS = tracked
  .filter((file) => /^\.github\/checks\/[\w-]+\.sh$/.test(file))
  .map((file) => readFileSync(join(ROOT, file), "utf8"))
  .join("\n")

describe("the build of the browser tests", () => {
  it("has the settings of the first server, which Playwright gives to a build of its own", () => {
    const [, step = ""] = job("browser").split("- name: Build the app")
    const [, env = ""] = step.split(/\n {8}(?:env|run):/)
    const given = Object.fromEntries(
      [...env.matchAll(/^ {10}(\w+): "?([^"\n]*)"?$/gm)].map(
        ([, name, value]) => [name, value]
      )
    )
    assert.deepEqual(given, {
      E2E_NO_TYPES: "1",
      ...Object.fromEntries(Object.entries(FIRST).filter(([, value]) => value)),
    })
  })
})

describe("no test file", () => {
  /**
   * The folders whose test files nothing runs. A workspace needs a "test" script, which the plan
   * then knows. A folder that is no workspace (a Go program with tests in JavaScript beside its
   * SQL, as apps/lake) needs a line in a script that names the tests of each of its folders.
   * @param {string} scripts
   */
  const forgotten = (scripts = SCRIPTS) => {
    const files = tracked.filter((file) =>
      /^(apps|packages)\/.*\.test\.[cm]?[jt]sx?$/.test(file)
    )
    const folders = new Set(
      files.map((file) => /^[^/]+\/[^/]+/.exec(file)?.[0])
    )
    assert.ok(folders.size > 10)
    const tested = [real.shared, ...real.split.map(({ tasks }) => tasks)]
      .flat()
      .filter(({ taskId }) => taskId.endsWith("#test"))
      .map(({ taskId }) => taskId.split("#test")[0])
    return [...folders].filter((folder) =>
      existsSync(join(ROOT, `${folder}/package.json`))
        ? !tested.includes(json(`${folder}/package.json`).name)
        : files
            .filter((test) => test.startsWith(`${folder}/`))
            .some(
              (test) =>
                !scripts.includes(
                  `  node --test "${dirname(test)}/*.test.mjs"\n`
                ) || !test.endsWith(".test.mjs")
            )
    )
  }

  it("is without a script that runs it", () => {
    assert.deepEqual(
      forgotten(),
      [],
      `These have tests that nothing runs. A workspace: give its package.json a "test" script. Any other folder: give a script of .github/checks that a task of turbo runs the line: node --test "<folder of the tests>/*.test.mjs"`
    )
  })

  it("is left out when its folder is no workspace", () => {
    const line = '  node --test "apps/lake/sql/*.test.mjs"\n'
    assert.ok(SCRIPTS.includes(line))
    assert.deepEqual(forgotten(SCRIPTS.replace(line, "")), ["apps/lake"])
  })

  it("in shell is left without a script that runs it", () => {
    const tests = tracked.filter((file) =>
      /^terraform\/.*\/tests\/[^/]+\.sh$/.test(file)
    )
    assert.ok(tests.length > 1)
    const beside = (/** @type {string} */ test) =>
      tests
        .filter((one) => one !== test && dirname(one) === dirname(test))
        .map((one) => readFileSync(join(ROOT, one), "utf8"))
    assert.deepEqual(
      tests.filter(
        (test) =>
          !SCRIPTS.includes(test) &&
          !beside(test).some((text) => text.includes(basename(test)))
      ),
      [],
      "Nothing runs these. Name them in a script of .github/checks, such as tape.sh."
    )
  })

  it("in Go is in a module that no script tests", () => {
    const modules = tracked.filter((file) => basename(file) === "go.mod")
    assert.deepEqual(modules.map(dirname).sort(), Object.keys(GO_TASKS).sort())
    for (const folder of Object.keys(GO_TASKS))
      assert.ok(
        SCRIPTS.includes(`bash .github/checks/go.sh ${folder} `),
        `Nothing tests ${folder}. Give a script of .github/checks that a task of turbo runs the line: bash .github/checks/go.sh ${folder} <package of its main>`
      )
  })

  it("of the research programs has a name that pytest does not find", () => {
    assert.match(SCRIPTS, /^ {2}pytest research$/m)
    const withTests = execFileSync(
      "git",
      ["grep", "-lE", "^\\s*(async )?def test_", "--", "research"],
      { cwd: ROOT, encoding: "utf8" }
    )
      .trim()
      .split("\n")
    assert.ok(withTests.length >= 3)
    assert.deepEqual(
      withTests.filter((file) => !/\/test_[^/]*\.py$|_test\.py$/.test(file)),
      [],
      "Name these test_*.py, or nothing runs their tests."
    )
  })
})

describe("the jobs of a run", () => {
  it("do what the plan says", () => {
    for (const [name, run] of [
      ["rules", "${{ needs.plan.outputs.rules }}"],
      ["rules", "${{ needs.plan.outputs.build }}"],
      ["part", "${{ matrix.part.run }}"],
      ["browser", "${{ matrix.part.run }}"],
    ])
      assert.ok(
        job(name).includes(`RUN: ${run}\n`) &&
          /^ +run: pnpm exec turbo run .*\$RUN$/m.test(job(name)),
        `The job "${name}" in ${CI} has to give ${run} to turbo.`
      )
    assert.match(
      job("images"),
      /IMAGES: \$\{\{ needs\.plan\.outputs\.images \}\}\n/
    )
    assert.ok(job("part").includes("runs-on: ${{ matrix.part.os }}\n"))
    assert.ok(job("part").includes("only: ${{ matrix.part.only }}\n"))
    for (const [name, list] of [
      ["part", "parts"],
      ["browser", "browser"],
    ]) {
      assert.ok(job(name).includes(`fromJSON(needs.plan.outputs.${list})`))
      assert.ok(job(name).includes(`if: needs.plan.outputs.${list} != '[]'\n`))
    }
    for (const output of ["rules", "build", "parts", "browser", "images"])
      assert.ok(
        job("plan").includes(
          `${output}: \${{ steps.plan.outputs.${output} }}\n`
        )
      )
  })

  it("start turbo in a way that it understands", async () => {
    const { rules, parts, browser, images } = plan(() => true)
    /** @param {string} command @param {string} run */
    const understood = async (command, run) => {
      const dry = command
        // Without the summary: the next step of a real job reads every one that is there.
        .replace("--summarize=true ", "")
        .replace("turbo run", "turbo run --dry=json")
      const { stdout } = await start("bash", ["-ec", dry], {
        cwd: ROOT,
        env: { ...process.env, RUN: run, image: run },
        maxBuffer: 2 ** 28,
      })
      const started = JSON.parse(stdout).tasks.map(({ taskId }) => taskId)
      const [tasks = ""] = run.split(" -- ")
      for (const id of tasks.split(" ")) assert.ok(started.includes(id), id)
    }
    for (const [name, runs] of [
      ["rules", [rules, "web#build"]],
      ["part", parts.map(({ run }) => run)],
      ["browser", browser.map(({ run }) => run)],
      ["images", images.split(" ")],
    ]) {
      const commands = [...job(name).matchAll(/pnpm exec turbo run [^|\n]*/g)]
      assert.ok(commands.length > 0, name)
      for (const [command] of commands)
        await Promise.all(runs.map((run) => understood(command, run)))
    }
  })

  it("take the results of earlier runs only in the plan", () => {
    // A machine with old results would say of a task that is due that nothing has changed.
    const reading = jobs.filter((name) =>
      job(name).includes("turbo-cache, read")
    )
    assert.deepEqual(reading, ["plan"])
  })

  /** The answer of a summary. @param {string} name @param {Record<string, string>} env */
  const isGreen = (name, env) => {
    const [, command = ""] = /^ {6}- run: (.+)$/m.exec(job(name)) ?? []
    return spawnSync("bash", ["-ec", command], { env }).status === 0
  }
  const BAD = ["failure", "cancelled", "skipped", ""]

  it("are summed up under the names that main requires", () => {
    const { check, "browser-tests": browser } = {
      check: job("check"),
      "browser-tests": job("browser-tests"),
    }
    assert.match(check, /^ {4}name: Lint, type-check, test, build$/m)
    assert.match(
      check,
      /^ {4}needs: \[plan, rules, part, images\]\n {4}if: always\(\)$/m
    )
    assert.match(browser, /^ {4}name: Browser tests$/m)
    assert.match(browser, /^ {4}needs: \[plan, browser\]\n {4}if: always\(\)$/m)
  })

  it("are green only when all of them are, or had nothing to do", () => {
    const good = {
      PLAN: "success",
      RULES: "success",
      PART: "success",
      PARTS: '[{"name":"a b","run":"a#b"}]',
      IMAGE: "success",
      IMAGES: "bot#image recorder#image",
    }
    assert.ok(isGreen("check", good))
    for (const name of ["PLAN", "RULES", "PART", "IMAGE"])
      for (const result of BAD)
        assert.equal(
          isGreen("check", { ...good, [name]: result }),
          false,
          `${name}: ${result}`
        )
    const idle = { ...good, PART: "skipped", PARTS: "[]" }
    assert.ok(isGreen("check", idle))
    assert.ok(isGreen("check", { ...idle, IMAGE: "skipped", IMAGES: "" }))
    // A plan that did not come to an end says nothing about what is due.
    assert.equal(
      isGreen("check", { ...good, PART: "skipped", PARTS: "" }),
      false
    )
    assert.equal(isGreen("check", { ...idle, PLAN: "failure" }), false)
    for (const result of ["failure", "cancelled", ""])
      assert.equal(isGreen("check", { ...idle, PART: result }), false)
  })

  it("say of the browser tests the same", () => {
    const good = { PLAN: "success", PART: "success", PARTS: "[{}]" }
    assert.ok(isGreen("browser-tests", good))
    assert.ok(
      isGreen("browser-tests", { ...good, PART: "skipped", PARTS: "[]" })
    )
    for (const name of ["PLAN", "PART"])
      for (const result of BAD)
        assert.equal(
          isGreen("browser-tests", { ...good, [name]: result }),
          false
        )
    assert.equal(
      isGreen("browser-tests", { PLAN: "failure", PART: "skipped", PARTS: "" }),
      false
    )
  })

  it("hold back the images of the servers until every one has passed", () => {
    /** @param {string} name */
    const needsOf = (name) =>
      (/^ {4}needs: (.+)$/m.exec(job(name))?.[1] ?? "").match(/[\w-]+/g) ?? []
    const held = new Set()
    /** @param {string} name */
    const hold = (name) => {
      for (const one of needsOf(name))
        if (!held.has(one)) {
          held.add(one)
          hold(one)
        }
    }
    hold("release")
    // `keep` checks nothing: it saves what the others worked out.
    assert.deepEqual(
      jobs.filter(
        (name) => !held.has(name) && !["release", "keep"].includes(name)
      ),
      [],
      `An image says that its commit passed every check. Add these to "needs" of the job "check" in ${CI}.`
    )
    // Without a result of its own to go by, GitHub skips it after any job that was skipped.
    for (const text of [
      "!cancelled() && github.event_name == 'push' && github.ref == 'refs/heads/main'",
      "&& needs.check.result == 'success' && needs.browser-tests.result == 'success'",
    ])
      assert.ok(job("release").includes(text), `"if" of "release" in ${CI}`)
  })
})
