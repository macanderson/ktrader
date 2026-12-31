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

import { BUNDLE } from "./bundle.mjs"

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
