/**
 * CI runs lint, types, and tests in parts that work beside each other: the job `part` in
 * .github/workflows/ci.yml. What is in no part is never run, and nothing else would show it.
 * So this asks turbo what each part runs, and compares that with everything there is.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"

const ROOT = join(import.meta.dirname, "../..")
const CI = ".github/workflows/ci.yml"
const workflow = readFileSync(join(ROOT, CI), "utf8")

/** The lines of one job. @param {string} name @param {string} text */
const job = (name, text = workflow) =>
  (text.split(new RegExp(`^ {2}${name}:\\n`, "m"))[1] ?? "").split(
    /^ {2}\S/m
  )[0]

const asked = new Map()
/** What `turbo run` starts with these arguments, as "workspace#task". @param {string} args */
const planned = (args) => {
  if (!asked.has(args)) {
    const plan = JSON.parse(
      execFileSync(
        "pnpm",
        ["exec", "turbo", "run", ...args.split(" "), "--dry=json"],
        {
          ...{ cwd: ROOT, encoding: "utf8" },
          stdio: ["ignore", "pipe", "ignore"],
          // The plan names every file that goes into a task, and has outgrown Node's 1 MiB.
          maxBuffer: 64 * 1024 * 1024,
        }
      )
    )
    // Turbo also lists a workspace that has no script for the task.
    asked.set(
      args,
      plan.tasks
        .filter(({ command }) => command !== "<NONEXISTENT>")
        .map(({ taskId }) => taskId)
    )
  }
  return asked.get(args)
}

/** Every task that the parts leave out, run twice, or run without all of its shards. */
const problems = (text = workflow) => {
  const parts = [
    ...job("part", text).matchAll(
      /^ +- part: .+\n +run: (.+)\n(?: +files: --shard=(\d+)\/(\d+)\n)?/gm
    ),
  ]
  assert.equal(
    parts.length,
    job("part", text).match(/^ {10}- /gm)?.length,
    `Write each part in ${CI} as "part", "run", and, when it is a shard, "files: --shard=1/2".`
  )
  const shards = new Map(planned("lint typecheck test").map((id) => [id, []]))
  for (const [, run, shard = "1", of = "1"] of parts)
    for (const id of planned(run)) shards.get(id).push(`${shard}/${of}`)
  return [...shards]
    .filter(([, found]) => {
      const count = Number(found[0]?.split("/")[1] ?? 1)
      const wanted = Array.from(
        { length: count },
        (_, i) => `${i + 1}/${count}`
      )
      return found.toSorted().join() !== wanted.toSorted().join()
    })
    .map(([id, found]) => `${id}: ${found.join(", ") || "in no part"}`)
}

describe("the parts of CI", () => {
  it("run the lint, the types, and the tests of every workspace once", () => {
    assert.deepEqual(
      problems(),
      [],
      `Each of these has to run once, whole or in all of its shards. See the job "part" in ${CI}.`
    )
  })

  it("give turbo what each part says", () => {
    assert.match(
      job("part"),
      /- run: pnpm exec turbo run \$\{\{ matrix\.run \}\} .*-- \$\{\{ matrix\.files \}\}\n/
    )
  })

  /** @param {string} from @param {string} to */
  const changed = (from, to) => {
    assert.ok(workflow.includes(from), `${CI} no longer has "${from}".`)
    return problems(workflow.replace(from, to))
  }

  it("may not leave a workspace out", () => {
    assert.deepEqual(
      changed("--filter=recorder --filter=@ktrader/db", "--filter=recorder"),
      ["@ktrader/db#test: in no part"]
    )
  })

  it("may not leave a shard out, or run a workspace twice", () => {
    assert.deepEqual(changed("--shard=2/2", "--shard=2/3"), [
      "bot#test: 1/2, 2/3",
    ])
    assert.deepEqual(changed("--filter=!bot ", ""), ["bot#test: 1/2, 2/2, 1/1"])
  })

  /**
   * The folders whose test files nothing runs. A workspace needs a "test" script, which a part
   * then runs. A folder that is no workspace (a Go program with tests in JavaScript beside its
   * SQL, as apps/lake) needs a step that names the tests of each of its folders.
   * @param {string} text
   */
  const forgotten = (text = workflow) => {
    const files = execFileSync("git", ["ls-files", "apps", "packages"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => /\.test\.[cm]?[jt]sx?$/.test(file))
    const folders = new Set(files.map((file) => /^[^/]+\/[^/]+/.exec(file)[0]))
    assert.ok(folders.size > 10)
    const tested = planned("test").map((id) => id.split("#test")[0])
    return [...folders].filter((folder) => {
      const file = join(ROOT, folder, "package.json")
      if (existsSync(file))
        return !tested.includes(JSON.parse(readFileSync(file, "utf8")).name)
      return files
        .filter((test) => test.startsWith(`${folder}/`))
        .some(
          (test) =>
            !text.includes(
              `      - run: node --test "${dirname(test)}/*.test.mjs"\n`
            ) || !test.endsWith(".test.mjs")
        )
    })
  }

  it("leave no test file without a script that runs it", () => {
    assert.deepEqual(
      forgotten(),
      [],
      `These have tests that nothing runs. A workspace: give its package.json a "test" script. Any other folder: give ${CI} a step "- run: node --test "<folder of the tests>/*.test.mjs"".`
    )
  })

  it("may not leave out the tests of a folder that is no workspace", () => {
    const step = '      - run: node --test "apps/lake/sql/*.test.mjs"\n'
    assert.ok(workflow.includes(step), `${CI} no longer has "${step}".`)
    assert.deepEqual(forgotten(workflow.replace(step, "")), ["apps/lake"])
  })
})

// The Python in research/ is no workspace, so turbo and the parts know nothing of it.
describe("the research programs", () => {
  it("have every test file run by pytest, on every pull request", () => {
    const run = job("research")
    assert.match(run, /\spytest research$/m)
    assert.doesNotMatch(run, /^ {4}if:/m)
    const withTests = execFileSync(
      "git",
      ["grep", "-lE", "^\\s*(async )?def test_", "--", "research"],
      { cwd: ROOT, encoding: "utf8" }
    )
      .trim()
      .split("\n")
    assert.ok(withTests.length >= 3)
    assert.deepEqual(
      // `pytest research` finds them by these names alone.
      withTests.filter((file) => !/\/test_[^/]*\.py$|_test\.py$/.test(file)),
      [],
      "Name these test_*.py, or nothing runs their tests."
    )
  })
})

describe("the last job", () => {
  const last = job("check")

  it("waits for the parts, the build, the research tests and the migrations, under the name that main requires", () => {
    assert.match(last, /^ {4}name: Lint, type-check, test, build$/m)
    assert.match(
      last,
      /^ {4}needs: \[part, build, research, migrations\]\n {4}if: always\(\)$/m
    )
    // An image goes to its server only when this job is green.
    assert.match(job("release"), /^ {6}- check$/m)
  })

  it("and every other one that runs on main hold back the images of the servers", () => {
    const names = [
      ...workflow.split(/^jobs:\n/m)[1].matchAll(/^ {2}([\w-]+):\n/gm),
    ].map(([, name]) => name)
    const needsOf = (name) => {
      const [, inline, list = ""] =
        /^ {4}needs:(?: (.+))?\n((?: {6}- .+\n)*)/m.exec(job(name)) ?? []
      return (inline ?? list).match(/[\w-]+(?=[\],\s]|$)/g) ?? []
    }
    const held = new Set()
    const hold = (name) => {
      for (const one of needsOf(name))
        if (!held.has(one)) {
          held.add(one)
          hold(one)
        }
    }
    hold("release")
    const free = names.filter(
      (name) =>
        name !== "release" &&
        !held.has(name) &&
        !/^ {4}if: github\.event_name == 'pull_request'$/m.test(job(name))
    )
    assert.ok(held.has("part") && held.has("browser"))
    assert.deepEqual(
      free,
      [],
      `An image says that its commit passed every check. Add these to "needs" of the job "release" in ${CI}.`
    )
  })

  it("is green only when all of them are", () => {
    const [, command = ""] = /^ {6}- run: (.+)$/m.exec(last) ?? []
    const isGreen = (PARTS, BUILD, RESEARCH, MIGRATIONS) =>
      spawnSync("bash", ["-ec", command], {
        env: { PARTS, BUILD, RESEARCH, MIGRATIONS },
      }).status === 0
    const all = ["success", "success", "success", "success"]
    assert.ok(isGreen(...all))
    for (const result of ["failure", "cancelled", "skipped", ""])
      for (const at of all.keys())
        assert.equal(isGreen(...all.with(at, result)), false, result)
  })
})
