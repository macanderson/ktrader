/** What only goes wrong in the image, where the bot is a few files in `bundle/` and not many in `src/`. */
import { execFile } from "node:child_process"
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"
import { promisify } from "node:util"

import { build } from "esbuild"
import { afterEach, beforeEach, expect, it } from "vitest"

import { BUNDLE, PACKAGE_BUNDLE } from "./bundle.mjs"

/** Next to `src`, as `bundle` is. The real files would hide the source from everybody who starts the bot meanwhile. */
const outdir = fileURLToPath(
  new URL(`../bundle-test-${process.pid}`, import.meta.url)
)
const outfile = join(outdir, "process.mjs")

/** @type {string} */
let folder
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "bundle-"))
  // A process that starts in here takes it for the repository, and keeps its documents there.
  await writeFile(join(folder, "pnpm-workspace.yaml"), "")
})
afterEach(async () => {
  await rm(outdir, { recursive: true, force: true })
  await rm(folder, { recursive: true, force: true })
})

it("is files that Node can read, with the client for S3 apart from the bot", async () => {
  await build({ ...BUNDLE, outdir })
  const parts = await readdir(outdir)
  expect(parts).toContain("process.mjs")
  const isWithS3 = await Promise.all(
    parts.map(async (part) => {
      const file = join(outdir, part)
      await promisify(execFile)(process.execPath, ["--check", file])
      return (await readFile(file, "utf8")).includes("DeleteObjectsCommand")
    })
  )
  expect(parts.filter((_, index) => isWithS3[index])).toEqual([
    expect.stringMatching(/^part-s3-documents-/),
  ])
})

it("finds the process that learns in place of the web app", async () => {
  // A program of its own, as the bot is one in the image.
  const contents = `
    import { selfLearningStarter } from "../src/self-learning-process"
    const { ended } = selfLearningStarter(process.env)(JSON.parse(process.argv[2]))
    console.log(JSON.stringify(await ended))
  `
  const program = join(outdir, "program.ts")
  await mkdir(outdir)
  await writeFile(program, contents)
  await build({ ...BUNDLE, entryPoints: { process: program }, outdir })
  const now = Date.UTC(2026, 11, 29, 5)
  const nothing = { usual: [], nightly: [], nights: [] }
  const order = JSON.stringify({ now, until: now + 60_000, ...nothing })
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [outfile, order],
    { env: { PATH: "/usr/bin:/bin", TMPDIR: folder } }
  )
  expect(JSON.parse(stdout)).toMatchObject({ report: { state: "up_to_date" } })
})

/**
 * A stand-in for the bot's image: the processes of the packages in `bundle/`, packages in
 * `node_modules`, and a program that asks them as a thread that trades does.
 */
async function imageWithPackages() {
  const bundle = join(folder, "bundle")
  const packages = join(folder, "node_modules/@example")
  /** @param {string} name @param {string} code */
  const install = async (name, code) => {
    await mkdir(join(packages, name), { recursive: true })
    await writeFile(
      join(packages, name, "package.json"),
      JSON.stringify({
        name: `@example/${name}`,
        type: "module",
        main: "./index.js",
      })
    )
    await writeFile(join(packages, name, "index.js"), code)
  }
  // As ktrader's own package is: plain JavaScript with all that it uses inside.
  await install("sample", "")
  await build({
    ...{ bundle: true, format: "esm", platform: "node", target: BUNDLE.target },
    absWorkingDir: BUNDLE.absWorkingDir,
    entryPoints: ["../../packages/contracts/src/sample/index.ts"],
    outfile: join(packages, "sample/index.js"),
    allowOverwrite: true,
  })
  /** The sample with another model. @param {string} read */
  const sampleThat = (read) => `
    import { contracts as sample } from "@example/sample"
    export const contracts = {
      ...sample,
      strategies: [],
      contractTypes: sample.contractTypes.map((type) => ({
        ...type,
        createModel: () => ({ push() {}, update() {}, read() { ${read} } }),
      })),
    }
  `
  await install("hangs", sampleThat("for (;;);"))
  await install(
    "grows",
    sampleThat(
      "for (const all = []; ;) all.push(Array(1e5).fill(all.length + 0.5));"
    )
  )
  await install(
    "maps",
    sampleThat("for (let n = 0, all = new Map(); ; n++) all.set(n, n + 0.5);")
  )
  await install(
    "curious",
    sampleThat("throw new Error(Object.keys(process.env).sort().join(' '))")
  )
  // It has odds once it was given a memory, and says what it was given.
  await install(
    "remembers",
    `
    import { contracts as sample } from "@example/sample"
    export const contracts = {
      ...sample,
      strategies: [],
      contractTypes: sample.contractTypes.map((type) => ({
        ...type,
        createModel(...given) {
          const model = type.createModel(...given)
          let why = "it waits for its memory"
          return {
            push: (event) => model.push(event),
            update() {},
            remember: (memory) => (why = memory.words),
            read(now) {
              const seen = model.read(now)
              for (const one of seen.board.contracts) one.why = why
              return seen
            },
          }
        },
      })),
    }
  `
  )
  // The same, and it makes that memory itself. It says what it finds in its thread.
  await install(
    "makes",
    `
    import { contracts as other } from "@example/remembers"
    export const contracts = {
      ...other,
      contractTypes: other.contractTypes.map((type) => ({
        ...type,
        memory: {
          make: async (before, past, now) => ({
            memory: { words: Object.keys(process.env).sort().join(" ") },
            ...{ kept: null, sinceTs: now, nextTs: now + 60_000, problem: null },
          }),
        },
      })),
    }
  `
  )
  await install("broken", "throw new Error('It is broken')")
  await build({ ...PACKAGE_BUNDLE, outdir: bundle })
  const program = join(folder, "program.ts")
  const src = fileURLToPath(new URL("../src", import.meta.url))
  await writeFile(
    program,
    `
    import { keepMemoryProcess, memoryStarter, packageStarter, packageWire } from ${JSON.stringify(join(src, "package-process"))}
    import { MEMORY_WIRE } from ${JSON.stringify(join(src, "package-odds"))}
    import { market, OPEN } from ${JSON.stringify(fileURLToPath(new URL("../../../packages/core/src/sim/testing", import.meta.url)))}
    const channel = packageWire("ktrader-package-odds")
    const thread = packageStarter(process.env)()
    let starts = 0
    const memory = memoryStarter(process.env)
    const started = (wanted) => (starts++, memory(wanted))
    const later = (ms, run) => setTimeout(run, ms)
    keepMemoryProcess(channel, started, later, (_, message) => console.error(message))
    const now = OPEN + 300_000
    const spec = market({ ticker: "KXBTC15M-26DEC311215-15", seriesTicker: "KXBTC15M" })
    const quote = { ticker: spec.ticker, ts: now, bid: 4000, bidQty: 100, ask: 4200, askQty: 100, last: null }
    const tick = { ts: now, value: 50_100, source: "official" }
    const ask = { kind: "ask", from: "me", now, minuteTs: null, spec, quote, index: [{ type: "index", tick }] }
    let turns = 0
    const say = (what) => {
      console.log(JSON.stringify({ turns, starts, ...what }))
      process.exit(0)
    }
    const isLate = (says) => process.env.MEMORY && !says.why?.includes(process.env.MEMORY)
    channel.onNews((news) => news.kind === "answer" && !isLate(news.says) && say({ says: news.says }))
    const memories = packageWire(MEMORY_WIRE)
    memories.onNews(({ kind, ...about }) => {
      if (kind === "wants" && process.env.BRINGS)
        memories.post({ kind: "memory", ...about, memory: { words: process.env.BRINGS }, readings: [] })
    })
    void thread.ended.then((how) => say({ how }))
    // The thread that asks goes on meanwhile: each turn of this timer is a look of a bot.
    setInterval(() => {
      turns++
      channel.post(ask)
      if (process.env.END_AFTER && turns >= Number(process.env.END_AFTER)) thread.end()
    }, 10)
  `
  )
  await build({ ...BUNDLE, entryPoints: { process: program }, outdir: bundle })
  /** @param {string | undefined} name @param {Record<string, string>} more */
  return async (name, more = {}) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(bundle, "process.mjs")],
      {
        cwd: folder,
        env: { CONTRACT_PACKAGES: name, KALSHI_TRADE_KEY: "secret", ...more },
      }
    )
    return JSON.parse(stdout)
  }
}

it("has a process that gives the odds of a package, and the bot trades on whatever that package does", async () => {
  const ask = await imageWithPackages()
  const [
    good,
    hangs,
    grows,
    maps,
    curious,
    broken,
    missing,
    unset,
    remembers,
    makes,
    nothing,
  ] = await Promise.all([
    ask("@example/sample"),
    ask("@example/hangs", { END_AFTER: "200" }),
    ask("@example/grows"),
    ask("@example/maps"),
    ask("@example/curious"),
    ask("@example/broken"),
    ask("@example/missing"),
    ask(""),
    ask("@example/remembers", { MEMORY: "it was told", BRINGS: "it was told" }),
    ask("@example/makes", { MEMORY: "AWS_REGION", AWS_REGION: "us-east-2" }),
    ask(undefined),
  ])
  expect(good.says).toMatchObject({ modelVersion: "sample-1" })
  expect(good.says.model).toBeGreaterThan(0.5)
  // Its model remembers nothing, so nobody keeps a memory for it.
  expect(good.starts).toBe(0)
  // It never answered, every look came, and it could be ended.
  expect(hangs.how).toBe("It was ended.")
  expect(hangs.turns).toBeGreaterThanOrEqual(200)
  expect(grows.how).toContain("ran out of memory")
  // Here a thread with a limit of its own took the whole process with it.
  expect(maps.how).toContain("ran out of memory")
  expect(curious.says.problem).toContain("failed: CONTRACT_PACKAGES")
  expect(curious.says.problem).not.toContain("KALSHI")
  expect(broken.says.problem).toContain("could not be loaded. It is broken")
  expect(missing.says.problem).toContain(
    "@example/missing, which is not installed here"
  )
  expect(remembers.says.why).toBe("it was told")
  expect(makes.starts).toBe(1)
  // The process that made it has the names of the packages and of the store, and no key for Kalshi.
  expect(makes.says.why).toContain("CONTRACT_PACKAGES")
  expect(makes.says.why).not.toContain("KALSHI")
  // A setting that is not set stays away.
  expect(makes.says.why).not.toContain("BLOB")
  expect(nothing.says.problem).toContain("CONTRACT_PACKAGES is not set")
  const saved = await readdir(join(folder, "data/documents/memories"), {
    recursive: true,
  })
  expect(saved.join(" ")).toMatch(/sample-1\.json\.gz/)
  expect(unset.says.problem).toContain("CONTRACT_PACKAGES is not set")
}, 60_000)
