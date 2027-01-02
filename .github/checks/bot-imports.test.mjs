/**
 * The bot loads nothing of the watch, and nothing of the saved prices of the underlyings.
 *
 * The watch reads the app's own data for a lost edge. It tells, and stops nothing
 * (`docs/shepherd.md`, section 2): a job of the web app feeds it, and no bot runs its
 * code or reads its documents. This walks every import from the bot's files through
 * the packages, and fails when one arrives at a file of the watch or names one of its
 * documents. CI runs it with `node --test`, after `pnpm install`.
 *
 * It follows what TypeScript itself finds in a file, `import type` too: a type today
 * is one edit away from a call. An import that it cannot follow fails as well, so
 * that no path is passed over in silence.
 *
 * The prices of currencies, stock indices, yields, metals and oil are saved by a job
 * (`docs/jobs.md`, "The underlying-values job"). One process of the bot reads them, and it
 * trades nothing: the one that makes the memory of a package's model (`MAKES_MEMORIES`). It
 * exists only while a strategy goes by such a package. So what is saved there or missing can
 * change nothing that any other bot does. The same walk shows it.
 *
 * It also shows that no bot reads the nightly scores or the track that is written beside
 * them. After a change of the scoring all scores are made again, and for some hours there are
 * none: the stakes and the trust of a run stay as they are.
 *
 * Letting a bot read the watch is a decision of the owner. Record it first
 * (`node scripts/adr.mjs new "Title"`), then change `WATCH` here in the same pull
 * request. The same goes for `SAVED_PRICES` and `SCORES`.
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { describe, it } from "node:test"

import ts from "typescript"

const ROOT = join(import.meta.dirname, "../..")

/** The code of the watch, as paths from the top of the repository. */
const WATCH = [
  /^packages\/core\/src\/watch\//,
  /^packages\/live\/src\/candidate-door\.ts$/,
  /^packages\/live\/src\/candidate-gaps\.ts$/,
  /^packages\/live\/src\/candidate-standing\.ts$/,
  /^packages\/live\/src\/candidate-store\.ts$/,
  /^packages\/live\/src\/candidate-tests\.ts$/,
  /^packages\/live\/src\/fall-signs\.ts$/,
  /^packages\/live\/src\/gap-sign-lean\.ts$/,
  /^packages\/live\/src\/gap-sign-standing\.ts$/,
  /^packages\/live\/src\/gap-signs\.ts$/,
  /^packages\/live\/src\/jobs\/candidate-series-day\.ts$/,
  /^packages\/live\/src\/jobs\/candidates\.ts$/,
  /^packages\/live\/src\/jobs\/watch\.ts$/,
  /^packages\/live\/src\/jobs\/watch-results\.ts$/,
  /^packages\/live\/src\/jobs\/watch-signals\.ts$/,
  /^packages\/live\/src\/result-sign-standing\.ts$/,
  /^packages\/live\/src\/result-signs\.ts$/,
  /^packages\/live\/src\/sign-tests\.ts$/,
  /^packages\/live\/src\/signal-days\.ts$/,
  /^packages\/live\/src\/trial-sign-standing\.ts$/,
  /^packages\/live\/src\/watch-state\.ts$/,
]
/** A stored document of the watch, named in code. They all lie under "watch/". */
const WATCH_DOCUMENT = /["'`]watch\/[^"'`\n]*\.json/

/**
 * Where the web app runs the watch and where it reads it: the job that feeds the signs,
 * the job that judges the candidates, the readers of the capabilities, the two
 * capabilities of the list of candidates, the deletion of a run, the Bot page's signs and
 * the settings. They
 * show that this walk can find the watch.
 */
const USES_THE_WATCH = [
  "apps/web/app/api/bot/service.ts",
  "apps/web/app/api/bot/watch/route.ts",
  "apps/web/app/api/cron/candidates/route.ts",
  "apps/web/app/api/cron/watch/route.ts",
  "apps/web/app/api/settings/service.ts",
  "apps/web/server/capabilities/candidates.ts",
  "apps/web/server/capabilities/records.ts",
  "apps/web/server/capabilities/watch-judge.ts",
]

/** The code that saves and reads the prices of the underlyings. */
const SAVED_PRICES = [
  /^packages\/live\/src\/underlying-values\.ts$/,
  /^packages\/live\/src\/underlyings-kept\.ts$/,
  /^packages\/live\/src\/jobs\/underlying-values\.ts$/,
]
/** The one program of the bot that may load them. Nothing else may import it: it is started as a process. */
const MAKES_MEMORIES = "apps/bot/src/package-memory-main.ts"
/** The job that saves them. It shows that this walk can find them. */
const SAVES_THE_PRICES = ["apps/web/app/api/cron/underlying-values/route.ts"]

/** The code that makes, saves and reads the nightly scores and the track. */
const SCORES = [
  /^packages\/live\/src\/scores\.ts$/,
  /^packages\/live\/src\/track\.ts$/,
  /^packages\/live\/src\/jobs\/score-[a-z]+\.ts$/,
  /^packages\/live\/src\/jobs\/track\.ts$/,
]
/** The jobs that make them. They show that this walk can find them. */
const MAKES_THE_SCORES = [
  "apps/web/app/api/cron/scores/route.ts",
  "apps/web/app/api/cron/track/route.ts",
]

const CODE = /\.[cm]?[jt]sx?$/
/** Files that only tests load. No process of the bot starts from one. */
const ONLY_TESTS = /\.test\.[cm]?[jt]sx?$|(^|\/)testing(\/|\.)/

const read = (path) => readFileSync(join(ROOT, path), "utf8")
const isFile = (path) =>
  statSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile() ?? false

/** The file that an import without an ending means. */
const fileAt = (path) =>
  ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((ending) => path + ending)
    .find(isFile)

/** Where `@ktrader/<name>/<rest>` lies, by the `exports` of that package. */
const inPackage = (name, rest) => {
  const folder = join("packages", name)
  if (!isFile(join(folder, "package.json"))) return undefined
  const { exports = {} } = JSON.parse(read(join(folder, "package.json")))
  const wanted = rest === "" ? "." : `./${rest}`
  const fileOf = (to, part) => {
    const target = typeof to === "string" ? to : to?.default
    return typeof target === "string"
      ? fileAt(join(folder, target.replace("*", part)))
      : undefined
  }
  if (wanted in exports) return fileOf(exports[wanted], "")
  // As Node does it: of the patterns that fit, the one with the longest beginning.
  const fits = Object.keys(exports)
    .filter((key) => key.includes("*"))
    .map((key) => ({ key, cut: key.split("*") }))
    .filter(
      ({ key, cut: [before, after] }) =>
        wanted.length >= key.length &&
        wanted.startsWith(before) &&
        wanted.endsWith(after)
    )
    .toSorted((a, b) => b.cut[0].length - a.cut[0].length)
  const [fit] = fits
  if (fit === undefined) return undefined
  const [before, after] = fit.cut
  return fileOf(
    exports[fit.key],
    wanted.slice(before.length, wanted.length - after.length)
  )
}

/** Nothing of ours: a package from outside, or a part of Node. */
const OUTSIDE = null

/** Files that only a build writes, each with the source that it is made from: the walk goes on there. */
const BUILT_FROM = {
  "apps/bot/bundle/process.mjs": "apps/bot/src/process.ts",
}

/** The file that `spec` means in `from`. Undefined when this check cannot tell. */
const follow = (from, spec) => {
  if (spec.startsWith(".")) {
    const path = join(dirname(from), spec)
    return fileAt(BUILT_FROM[path] ?? path)
  }
  const [, name, rest = ""] = /^@ktrader\/([^/]+)(?:\/(.+))?$/.exec(spec) ?? []
  if (name !== undefined) return inPackage(name, rest)
  // An alias of a tsconfig or of a package.json would lead to our own files unseen.
  return /^(@\/|~|#)/.test(spec) ? undefined : OUTSIDE
}

/**
 * Every file that `starts` load, each with the file that led to it, and the imports
 * that could not be followed.
 */
const loadedBy = (starts) => {
  const cameFrom = new Map(starts.map((path) => [path, null]))
  const unfollowed = []
  const todo = [...starts]
  while (todo.length > 0) {
    const path = todo.pop()
    const { importedFiles } = ts.preProcessFile(read(path), true, true)
    for (const { fileName: spec } of importedFiles) {
      const target = follow(path, spec)
      if (target === undefined) unfollowed.push(`${path} imports "${spec}"`)
      else if (target !== OUTSIDE && !cameFrom.has(target)) {
        cameFrom.set(target, path)
        if (CODE.test(target)) todo.push(target)
      }
    }
  }
  return { cameFrom, unfollowed }
}

/** The imports that lead to `path`, from a file of `starts` on. */
const wayTo = (cameFrom, path) => {
  const steps = []
  for (let at = path; at !== null; at = cameFrom.get(at)) steps.unshift(at)
  return steps.join(" -> ")
}

const isWatch = (path) => WATCH.some((part) => part.test(path))

/** Every file below `folder` that a process could start from. */
const sources = (folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .filter((path) => CODE.test(path) && !ONLY_TESTS.test(path))
    .toSorted()

describe("what the bot loads", () => {
  const bot = loadedBy(sources("apps/bot/src"))
  const loaded = [...bot.cameFrom.keys()]

  it("is followed to the end, through the packages", () => {
    assert.deepEqual(
      bot.unfollowed,
      [],
      "Teach `follow` in .github/checks/bot-imports.test.mjs this kind of import."
    )
    for (const folder of ["packages/core/src/", "packages/live/src/"])
      assert.ok(
        loaded.some((path) => path.startsWith(folder)),
        `The walk from apps/bot/src found no file of ${folder}, so it proves nothing.`
      )
  })

  it("has no file of the watch in it", () => {
    assert.deepEqual(
      loaded.filter(isWatch).map((path) => wayTo(bot.cameFrom, path)),
      [],
      "The watch tells and stops nothing, and no bot runs it (docs/shepherd.md, section 2). Feed it from a job of the web app. The header of .github/checks/bot-imports.test.mjs says how the rule is changed."
    )
  })

  it("names no stored document of the watch", () => {
    assert.deepEqual(
      loaded.filter(
        (path) => CODE.test(path) && WATCH_DOCUMENT.test(read(path))
      ),
      [],
      "No bot reads a document of the watch (docs/shepherd.md, section 2)."
    )
  })

  it("has the saved prices of the underlyings only in the process that makes memories", () => {
    const others = loadedBy(
      sources("apps/bot/src").filter((path) => path !== MAKES_MEMORIES)
    )
    const way =
      "Only the process that makes the memory of a package's model reads the saved prices of the underlyings. The header of .github/checks/bot-imports.test.mjs says how the rule is changed."
    assert.ok(!others.cameFrom.has(MAKES_MEMORIES), way)
    assert.deepEqual(
      [...others.cameFrom.keys()]
        .filter((path) => SAVED_PRICES.some((part) => part.test(path)))
        .map((path) => wayTo(others.cameFrom, path)),
      [],
      way
    )
    assert.ok(
      [...loadedBy([MAKES_MEMORIES]).cameFrom.keys()].some((path) =>
        SAVED_PRICES.some((part) => part.test(path))
      ),
      `${MAKES_MEMORIES} does not read them any more. Bring MAKES_MEMORIES up to date.`
    )
  })

  it("has nothing of the nightly scores in it", () => {
    assert.deepEqual(
      loaded
        .filter((path) => SCORES.some((part) => part.test(path)))
        .map((path) => wayTo(bot.cameFrom, path)),
      [],
      "No bot goes by the nightly scores: they are missing for hours after a change of the scoring. The header of .github/checks/bot-imports.test.mjs says how the rule is changed."
    )
  })
})

describe("the walk of this check", () => {
  it("finds the saved prices of the underlyings from the job that saves them", () => {
    const reached = [...loadedBy(SAVES_THE_PRICES).cameFrom.keys()]
    for (const part of SAVED_PRICES)
      assert.ok(
        reached.some((path) => part.test(path)),
        `${SAVES_THE_PRICES.join(", ")} does not lead to ${part} any more. Bring SAVED_PRICES and SAVES_THE_PRICES in .github/checks/bot-imports.test.mjs up to date.`
      )
  })

  it("finds the nightly scores from the jobs that make them", () => {
    const reached = [...loadedBy(MAKES_THE_SCORES).cameFrom.keys()]
    for (const part of SCORES)
      assert.ok(
        reached.some((path) => part.test(path)),
        `${MAKES_THE_SCORES.join(", ")} do not lead to ${part} any more. Bring SCORES and MAKES_THE_SCORES in .github/checks/bot-imports.test.mjs up to date.`
      )
  })

  it("goes on where the bot's one file is made from", () => {
    const build = read("apps/bot/deploy/bundle.mjs")
    for (const [built, source] of Object.entries(BUILT_FROM)) {
      const [out, entry] = [built, source].map((path) =>
        relative("apps/bot", path)
      )
      const name = basename(out, ".mjs")
      assert.ok(
        build.includes(`entryPoints: { ${name}: "${entry}" }`) &&
          build.includes(`outdir: "${dirname(out)}"`) &&
          build.includes('outExtension: { ".js": ".mjs" }'),
        `apps/bot/deploy/bundle.mjs no longer makes ${out} from ${entry} alone. Bring BUILT_FROM in .github/checks/bot-imports.test.mjs up to date.`
      )
    }
  })

  it("finds the watch from the files of the web app that use it", () => {
    const { cameFrom } = loadedBy(USES_THE_WATCH)
    const reached = [...cameFrom.keys()]
    for (const part of WATCH)
      assert.ok(
        reached.some((path) => part.test(path)),
        `None of ${USES_THE_WATCH.join(", ")} leads to ${part} any more. When the watch has moved, bring WATCH and USES_THE_WATCH in .github/checks/bot-imports.test.mjs up to date.`
      )
    assert.ok(
      reached.some((path) => WATCH_DOCUMENT.test(read(path))),
      'No file of the watch names a document under "watch/". When its documents have moved, bring WATCH_DOCUMENT up to date.'
    )
  })
})
