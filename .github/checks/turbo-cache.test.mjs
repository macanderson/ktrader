/**
 * CI keeps turbo's results between runs: the steps "turbo-cache" in .github/workflows/ci.yml.
 * Turbo runs a test again only when a file that it counts for the test has changed. It counts the
 * package's own files, the files of the packages that package.json depends on, the "inputs" of the
 * task in turbo.json, and "globalDependencies" there. A test that reads any other file would be
 * called unchanged when it is not.
 *
 * So this looks in every package for a path that leads out of it, and asks turbo whether it counts
 * what is there. It reads paths as they are written, which makes it a net and not a proof:
 * - a path is a string that begins with "." and holds "..", or `"..", "..", "a"` as arguments.
 *   It is read from the file's own folder. When it leads out of the package from there and
 *   nothing is at that place, it is read from the folder of the package;
 * - where such a path is a folder and the file also names what is below it ("apps/web/app" below
 *   the repository), only those names count;
 * - in a file that imports "node:fs", a string such as "apps/cli" is a path too, read from the
 *   repository. So it does not matter in how many steps the code gets there;
 * - a file that a test reaches by following imports, or that a program it starts reads, is not
 *   seen. Name the folder that holds them all, as "web#test" does.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, normalize } from "node:path"
import { describe, it } from "node:test"

import { copyResults } from "../ci/plan.mjs"

const ROOT = join(import.meta.dirname, "../..")
/** @param {string} command @param {string[]} args */
const said = (command, args) =>
  execFileSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 2 ** 28,
  })

const tracked = said("git", ["ls-files", "-z"]).split("\0").filter(Boolean)
/** Every file and folder of the repository. "." is the repository itself. */
const there = new Set(["."])
for (const file of tracked)
  for (let path = file; path !== "."; path = dirname(path)) there.add(path)

/** @param {string} path @param {string} folder */
const isIn = (path, folder) =>
  folder === "." || path === folder || path.startsWith(`${folder}/`)
/** @param {string[]} parts */
const pathOf = (...parts) => normalize(join(...parts)).replace(/\/$/, "")

/**
 * The paths outside its package that a file names.
 * @param {string} file @param {string} code @param {string} folder The package.
 * @param {Set<string>} [paths] What the repository has.
 */
function readsOutside(file, code, folder, paths = there) {
  // Without the lines that are only a comment: a path in one is for the reader.
  const text = code.replace(/^\s*(\/\/|\/?\*).*$/gm, "")
  const outside = (/** @type {string} */ path) =>
    !path.startsWith("..") && !isIn(path, folder) && paths.has(path)
  // A template counts up to its first value: `../${name}` is "../".
  const strings = [...text.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*?)\1/g)]
    .map(([, , string = ""]) => string.split("${")[0] ?? "")
    .concat(
      [...text.matchAll(/(["'])\.\.\1(?:\s*,\s*(["'])[^"'\\\n]*\2)+/g)].map(
        ([run]) =>
          run.replace(/["'](\s*,\s*)?/g, (_, comma) => (comma ? "/" : ""))
      )
    )
  // A folder's own name may begin with a dot (".github"). "./a" and "../a" are no names.
  const names = strings.filter((string) => /^(?:[^./]|\.[^./])/.test(string))
  const found = new Set()
  for (const string of strings) {
    if (!string.startsWith(".") || !string.split("/").includes("..")) continue
    const fromFile = pathOf(dirname(file), string)
    if (isIn(fromFile, folder)) continue
    const target = [fromFile, pathOf(folder, string)].find(outside)
    if (target === undefined) continue
    const below = names
      .map((name) => pathOf(target, name))
      .filter((path) => path !== target && outside(path))
    for (const path of below.length > 0 ? below : [target]) found.add(path)
  }
  if (/["']node:fs(\/promises)?["']/.test(text))
    for (const name of names)
      if (name.includes("/") && outside(pathOf(name))) found.add(pathOf(name))
  return [...found].sort()
}

/** What turbo would run for the tests, and the files that it counts: for each task, and for all. */
/** A picture of a browser test, as a run of them leaves it. Git ignores it, so turbo may not count it either. */
const PICTURE = join(ROOT, "apps/web/test-results/turbo-cache-check.png")
mkdirSync(dirname(PICTURE), { recursive: true })
writeFileSync(PICTURE, "")
let plan
try {
  plan = said("pnpm", ["exec", "turbo", "run", "test", "--dry=json"])
} finally {
  rmSync(PICTURE)
}
const { tasks, globalCacheInputs } = JSON.parse(plan)
const forAll = Object.keys(globalCacheInputs.files)

/**
 * Every path that a test reads and turbo does not count for it.
 * @param {{ taskId: string, task: string, command: string, directory: string, dependencies: string[],
 *   inputs: Record<string, string>, resolvedTaskDefinition: { cache: boolean } }[]} plan
 */
function problems(plan) {
  const byId = new Map(plan.map((task) => [task.taskId, task]))
  /** The files of a task and of everything it waits for. @param {string} id */
  const counted = (id, files = new Set(), seen = new Set()) => {
    const task = byId.get(id)
    if (task === undefined || seen.has(id)) return files
    seen.add(id)
    for (const name of Object.keys(task.inputs))
      files.add(pathOf(task.directory, name))
    for (const next of task.dependencies) counted(next, files, seen)
    return files
  }
  return plan
    .filter(
      ({ task, command, resolvedTaskDefinition }) =>
        task === "test" &&
        command !== "<NONEXISTENT>" &&
        resolvedTaskDefinition.cache
    )
    .flatMap(({ taskId, directory }) => {
      const files = counted(taskId, new Set(forAll))
      return tracked
        .filter((file) => isIn(file, directory) && /\.[cm]?[jt]sx?$/.test(file))
        .flatMap((file) =>
          readsOutside(file, readFileSync(join(ROOT, file), "utf8"), directory)
            .filter((path) =>
              tracked.some((one) => isIn(one, path) && !files.has(one))
            )
            .map((path) => ({ taskId, file, path }))
        )
    })
}

/** Where no test that turbo keeps may read. The tests of apps/bot ran again for every change of ci.yml. */
const WORKFLOWS = ".github"
/** @param {{ taskId: string, file: string, path: string }} problem */
const told = ({ taskId, file, path }) =>
  isIn(path, WORKFLOWS)
    ? `${file} reads ${path}. Move that check to .github/checks, which CI runs for every commit. Counted here, all of "${taskId}" would run again after every change there.`
    : path === "."
      ? `${file} reads all of the repository. Give "${taskId}" "cache": false.`
      : `${file} reads ${path}. Add "$TURBO_ROOT$/${path}${tracked.includes(path) ? "" : "/**"}" to the "inputs" of "${taskId}".`

const HOW =
  'Turbo keeps the result of a test until a file that it counts for the test changes, and it does not count these. Do what each line says. A task gets "inputs" in turbo.json: copy "test" to "<package>#test" and add "inputs": ["$TURBO_DEFAULT$", ...].'

describe("a test that reads outside its package", () => {
  it("names in turbo.json what it reads", () => {
    assert.deepEqual(problems(tasks).map(told), [], HOW)
  })

  it("is found when turbo.json does not name it", () => {
    // The same plan, as it would be without the names in turbo.json.
    const without = tasks.map((task) => ({
      ...task,
      inputs: Object.fromEntries(
        Object.entries(task.inputs).filter(([name]) => !name.startsWith("../"))
      ),
    }))
    const all = problems(without)
    // Each package with a store or an account has the same config (tests-stay-here.test.mjs).
    const guard = "scripts/tests-stay-here.mjs"
    const guarded = [
      "apps/bot/vitest.config.mjs",
      "apps/cli/vitest.config.mjs",
      "apps/engine/vitest.config.mjs",
      "apps/gap-scan/vitest.config.mjs",
      "apps/recorder/vitest.config.mjs",
      "apps/stella/vitest.config.mjs",
      "apps/stream/vitest.config.mjs",
      "apps/web/vitest.config.ts",
      "packages/db/vitest.config.mjs",
      "packages/live/vitest.config.mjs",
    ]
    assert.deepEqual(
      all
        .filter(({ path }) => path === guard)
        .map(({ file }) => file)
        .sort(),
      guarded
    )
    const found = all.filter(({ path }) => path !== guard)
    assert.deepEqual([...new Set(found.map(({ file }) => file))].sort(), [
      "apps/bot/deploy/aws/memory.test.mjs",
      "apps/web/app/api/bots/summary/summary.test.ts",
      "apps/web/deploy/deploy.test.ts",
      "apps/web/server/capabilities/boundary.test.ts",
      "apps/web/server/secrets.test.ts",
      "packages/db/src/restore-documents.test.ts",
      "packages/live/src/factory-loop/worker-cli.ts",
      "packages/live/src/variables/ask-lake.ts",
      "packages/ui/src/unused.test.ts",
    ])
    assert.deepEqual(found.map(told), [
      'packages/db/src/restore-documents.test.ts reads terraform/live/data/buckets.tf. Add "$TURBO_ROOT$/terraform/live/data/buckets.tf" to the "inputs" of "@ktrader/db#test".',
      'packages/live/src/factory-loop/worker-cli.ts reads apps/cli/bin/ktrader.mjs. Add "$TURBO_ROOT$/apps/cli/bin/ktrader.mjs" to the "inputs" of "@ktrader/live#test".',
      'packages/live/src/variables/ask-lake.ts reads apps/lake/ask/lake. Add "$TURBO_ROOT$/apps/lake/ask/lake" to the "inputs" of "@ktrader/live#test".',
      ...["app", "components", "lib", "worker"].map(
        (name) =>
          `packages/ui/src/unused.test.ts reads apps/web/${name}. Add "$TURBO_ROOT$/apps/web/${name}/**" to the "inputs" of "@ktrader/ui#test".`
      ),
      'apps/bot/deploy/aws/memory.test.mjs reads apps/recorder/deploy/aws/ktrader-recorder.service. Add "$TURBO_ROOT$/apps/recorder/deploy/aws/ktrader-recorder.service" to the "inputs" of "bot#test".',
      'apps/bot/deploy/aws/memory.test.mjs reads apps/recorder/deploy/aws/stack.yaml. Add "$TURBO_ROOT$/apps/recorder/deploy/aws/stack.yaml" to the "inputs" of "bot#test".',
      'apps/web/app/api/bots/summary/summary.test.ts reads apps/widget/Tests/summary.json. Add "$TURBO_ROOT$/apps/widget/Tests/summary.json" to the "inputs" of "web#test".',
      'apps/web/deploy/deploy.test.ts reads terraform/live/backend/door.tf. Add "$TURBO_ROOT$/terraform/live/backend/door.tf" to the "inputs" of "web#test".',
      'apps/web/deploy/deploy.test.ts reads terraform/live/backend/main.tf. Add "$TURBO_ROOT$/terraform/live/backend/main.tf" to the "inputs" of "web#test".',
      'apps/web/server/capabilities/boundary.test.ts reads apps/cli. Add "$TURBO_ROOT$/apps/cli/**" to the "inputs" of "web#test".',
      'apps/web/server/secrets.test.ts reads packages. Add "$TURBO_ROOT$/packages/**" to the "inputs" of "web#test".',
    ])
  })

  it("counts nothing below .github", () => {
    assert.deepEqual(
      tasks
        .filter(({ resolvedTaskDefinition }) => resolvedTaskDefinition.cache)
        .flatMap(({ taskId, directory, inputs }) =>
          Object.keys(inputs)
            .map((name) => pathOf(directory, name))
            .filter((path) => isIn(path, WORKFLOWS))
            .map((path) => `${taskId} counts ${path}`)
        ),
      [],
      `Take these out of turbo.json, and move the check that reads them to .github/checks.`
    )
  })

  it("does not count what git ignores there", () => {
    // Turbo leaves such files out below the package itself, and "inputs" bring them back for a
    // folder outside of it. A run writes them (.turbo, node_modules/.vite), so the same test would
    // have another hash after the run than before it, and CI would drop its result as not used.
    const counted = tasks.flatMap(({ taskId, directory, inputs }) =>
      Object.keys(inputs)
        .filter((name) => name.startsWith("../"))
        .map((name) => ({ taskId, path: pathOf(directory, name) }))
    )
    const { stdout } = spawnSync("git", ["check-ignore", "-z", "--stdin"], {
      cwd: ROOT,
      encoding: "utf8",
      input: counted.map(({ path }) => path).join("\0"),
      maxBuffer: 2 ** 28,
    })
    const ignored = new Set(stdout.split("\0").filter(Boolean))
    assert.deepEqual(
      counted
        .filter(({ path }) => ignored.has(path))
        .map(({ taskId, path }) => `${taskId} counts ${path}`),
      [],
      'Leave them out in turbo.json: "!$TURBO_ROOT$/<folder>/.turbo/**" in the "inputs" of the task.'
    )
  })

  it("may read what counts for every task", () => {
    // The lint rule "turbo/no-undeclared-env-vars" reads turbo.json, and tsx the root tsconfig.json.
    // .nvmrc is the Node that all of it runs on: what passed on another one has to run again.
    assert.deepEqual(forAll.toSorted(), [
      ".nvmrc",
      "tsconfig.json",
      "turbo.json",
    ])
  })

  it("keeps what every test has: what it waits for, and its settings", () => {
    const all = JSON.parse(readFileSync(join(ROOT, "turbo.json"), "utf8")).tasks
    const { dependsOn, env } = all.test
    for (const [name, own] of Object.entries(all)) {
      if (!name.endsWith("#test") || own.cache === false) continue
      const where = `"${name}" in turbo.json replaces "test", so it has to repeat it.`
      assert.deepEqual(
        { dependsOn: own.dependsOn, env: own.env },
        { dependsOn, env },
        where
      )
      assert.ok(
        own.inputs?.includes("$TURBO_DEFAULT$"),
        `${where} Without "$TURBO_DEFAULT$" its own files do not count.`
      )
    }
  })
})

describe("the paths that lead out of a package", () => {
  const has = new Set([
    ".",
    "apps",
    "apps/a",
    "apps/a/x.json",
    "apps/b",
    "apps/b/src",
    "apps/b/lib",
    "apps/b/lib/y.ts",
    "scripts",
    "scripts/z.mjs",
    ".github",
    ".github/workflows",
    ".github/workflows/ci.yml",
  ])
  /** @param {string} text */
  const read = (text) =>
    readsOutside("apps/a/src/deep/one.test.ts", text, "apps/a", has)

  it("are read from the folder of the file", () => {
    assert.deepEqual(read('join(HERE, "../../../b/lib/y.ts")'), [
      "apps/b/lib/y.ts",
    ])
    assert.deepEqual(read("new URL('../../../b', import.meta.url)"), ["apps/b"])
  })

  it("are read from the folder of the package when the file's own has no such path", () => {
    const text = 'inPackage("../../apps/b/lib")'
    assert.deepEqual(
      readsOutside("apps/a/src/one.test.ts", text, "apps/a", has),
      ["apps/b/lib"]
    )
  })

  it("may be written as one argument for each folder", () => {
    assert.deepEqual(
      read('resolve(import.meta.dirname, "..", "..", "..", "b", "lib")'),
      ["apps/b/lib"]
    )
  })

  it("are only the folders below that the file names, when it names some", () => {
    const text =
      'const ROOT = join(HERE, "../../../..")\nfilesIn("apps/b/src", "apps/a/x.json", "utf8")'
    assert.deepEqual(read(text), ["apps/b/src"])
    assert.deepEqual(
      read('const B = `../../../b/${"name"}`\n["lib", "nothing"]'),
      ["apps/b/lib"]
    )
    assert.deepEqual(read('join(HERE, "../../../..")'), ["."])
  })

  it("are the repository's own paths in code that reads files, however it gets there", () => {
    const text =
      'const ROOT = resolve(A, "..")\nreadFileSync(join(ROOT, "apps/b/lib"))'
    assert.deepEqual(read(text), [])
    assert.deepEqual(read(`import { readFileSync } from "node:fs"\n${text}`), [
      "apps/b/lib",
    ])
  })

  it("may lie in a folder whose name begins with a dot, however the code gets there", () => {
    const CI = ".github/workflows/ci.yml"
    const text = `const ROOT = join(HERE, "../../../..")\njoin(ROOT, "${CI}")`
    assert.deepEqual(read(text), [CI])
    assert.deepEqual(read(`join(HERE, "../../../../${CI}")`), [CI])
    assert.deepEqual(
      read(`import "node:fs"\nconst ROOT = up(A, "..")\njoin(ROOT, "${CI}")`),
      [CI]
    )
    assert.deepEqual(
      read('join(HERE, "../../../..", ".github", "workflows", "ci.yml")'),
      [".github"]
    )
    // Beside another path of the repository it is not passed over.
    assert.deepEqual(read(`${text}\njoin(ROOT, "scripts/z.mjs")`), [
      CI,
      "scripts/z.mjs",
    ])
    for (const path of read(text))
      assert.equal(
        told({ taskId: "a#test", file: "apps/a/src/deep/one.test.ts", path }),
        `apps/a/src/deep/one.test.ts reads ${CI}. Move that check to .github/checks, which CI runs for every commit. Counted here, all of "a#test" would run again after every change there.`
      )
  })

  it("are not the paths in a comment", () => {
    const text =
      '/**\n * See `../../../b/lib/y.ts`.\n */\n  // "../../../b/lib"\n'
    assert.deepEqual(read(`import "node:fs"\n${text}`), [])
  })

  it("are not the paths that stay inside, or that the repository does not have", () => {
    assert.deepEqual(
      read('join(HERE, "../..", "x.json") + read("../other")'),
      []
    )
    assert.deepEqual(read('import { b } from "../../../../../elsewhere/b"'), [])
    // A line of code that a test hands to a rule, not a path that it opens.
    assert.deepEqual(read(`'const b = await import("../../../b/lib/y")'`), [])
  })
})

describe("the steps that keep turbo's results", () => {
  const CI = ".github/workflows/ci.yml"
  const steps = readFileSync(join(ROOT, CI), "utf8").split(/^ {6}- /m)
  /** @param {string} name */
  const step = (name) => {
    const [found, ...more] = steps.filter((text) =>
      text.startsWith(`name: turbo-cache, ${name}\n`)
    )
    assert.ok(
      found && more.length === 0,
      `${CI} needs one step "turbo-cache, ${name}".`
    )
    return found
  }

  it("write on main only, so that no branch hands its results to another", () => {
    // The job "keep" writes, and only what other jobs of the same run handed on.
    const [keep = ""] = steps.filter((text) => /^ {2}keep:$/m.test(text))
    assert.match(
      keep,
      /^ {4}if: github\.event_name == 'push' && needs\.plan\.result == 'success' && !cancelled\(\)$/m
    )
    assert.ok(steps[steps.indexOf(step("write")) - 1]?.includes("turbo-*"))
    assert.equal(steps.indexOf(step("write")), steps.indexOf(keep) + 2)
    const handing = steps.filter((text) => text.includes("/actions/hand-on\n"))
    assert.ok(handing.length > 1)
    for (const text of handing)
      assert.match(
        text,
        /^ {8}if: github\.event_name == 'push'( && !cancelled\(\))?$/m
      )
    assert.doesNotMatch(step("read"), /^ {8}if:/m)
    // `actions/cache` itself writes at the end of every job, also on a branch.
    for (const file of tracked.filter((path) =>
      /^\.github\/(workflows|actions)\/.*\.yml$/.test(path)
    ))
      assert.doesNotMatch(
        readFileSync(join(ROOT, file), "utf8"),
        /actions\/cache@/,
        file
      )
  })

  it("read only what the same machine and the same Node made", () => {
    assert.match(
      step("the name of what is kept"),
      /name=turbo-\$RUNNER_OS-\$RUNNER_ARCH-node-\$\(node --version\)-/
    )
    const name = "${{ steps.kept.outputs.name }}"
    assert.ok(step("read").includes(`restore-keys: ${name}\n`))
    assert.ok(step("read").includes(`key: ${name}\${{ github.sha }}\n`))
    assert.ok(
      step("write").includes(
        // With the attempt: a key cannot be written twice, and a part that passes only when it
        // is run again would be lost.
        "key: ${{ needs.plan.outputs.kept }}${{ github.sha }}-${{ github.run_attempt }}\n"
      )
    )
  })

  /** @param {(cache: string, kept: string) => void} use */
  const inFolders = (use) => {
    const folder = mkdtempSync(join(tmpdir(), "turbo-cache-"))
    try {
      use(join(folder, "cache"), join(folder, "kept"))
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }

  it("hand on what the run used, and nothing else", () => {
    inFolders((cache, kept) => {
      copyResults(cache, kept, [])
      assert.deepEqual(readdirSync(kept), [], "There is no cache yet.")
      mkdirSync(cache)
      for (const hash of ["aaaa", "bbbb", "cccc"])
        for (const end of ["-meta.json", ".tar.zst"])
          writeFileSync(join(cache, hash + end), hash)
      copyResults(cache, kept, [])
      assert.deepEqual(readdirSync(kept), [])
      copyResults(cache, kept, ["aaaa", "cccc", "dddd"])
      assert.equal(
        readdirSync(kept).sort().join(" "),
        "aaaa-meta.json aaaa.tar.zst cccc-meta.json cccc.tar.zst"
      )
      assert.equal(readFileSync(join(kept, "cccc.tar.zst"), "utf8"), "cccc")
    })
  })

  it("hand it on in a way that this version of turbo finds it again", () => {
    inFolders((cache, kept) => {
      /** @param {string} from @param {string[]} more */
      const share = (from, ...more) =>
        said("pnpm", [
          ...["exec", "turbo", "run", "@ktrader/share-out#test"],
          ...[`--cache-dir=${from}`, ...more],
        ])
      /** @param {string} from */
      const asked = (from) =>
        JSON.parse(share(from, "--dry=json")).tasks.find(
          ({ taskId }) => taskId === "@ktrader/share-out#test"
        )
      assert.equal(asked(cache).cache.status, "MISS")
      share(cache)
      copyResults(cache, kept, [asked(cache).hash])
      assert.equal(asked(kept).cache.status, "HIT")
    })
  })
})
