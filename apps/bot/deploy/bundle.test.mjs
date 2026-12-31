/** What only goes wrong in the image, where the bot is one file in `bundle/` and not many in `src/`. */
import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"
import { promisify } from "node:util"

import { build } from "esbuild"
import { afterEach, beforeEach, expect, it } from "vitest"

import { ONE_FILE } from "./bundle.mjs"

/** Next to `src`, as `bundle` is. The real file would hide the source from everybody who starts the bot meanwhile. */
const outfile = fileURLToPath(
  new URL(`../node_modules/bundle-test-${process.pid}.mjs`, import.meta.url)
)

/** @type {string} */
let folder
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "bundle-"))
  // A process that starts in here takes it for the repository, and keeps its documents there.
  await writeFile(join(folder, "pnpm-workspace.yaml"), "")
})
afterEach(async () => {
  await rm(outfile, { force: true })
  await rm(folder, { recursive: true, force: true })
})

it("is a file that Node can read", async () => {
  await build({ ...ONE_FILE, outfile })
  await promisify(execFile)(process.execPath, ["--check", outfile])
})

it("finds the process that learns in place of the web app", async () => {
  // A program of its own, as the bot is one in the image.
  const contents = `
    import { selfLearningStarter } from "./src/self-learning-process"
    const { ended } = selfLearningStarter(process.env)(JSON.parse(process.argv[2]))
    console.log(JSON.stringify(await ended))
  `
  const stdin = { contents, resolveDir: ONE_FILE.absWorkingDir }
  await build({ ...ONE_FILE, entryPoints: [], stdin, outfile })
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
