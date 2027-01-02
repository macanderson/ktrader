/**
 * Prints a hash of what the recorder runs. build.sh writes it on the image as the label
 * "code", and the server restarts the recorder only for an image with another one.
 *
 * A list of folders would not do. Most changes to `packages/core` or to the lock file are
 * about the bot or the web app, and each restart leaves a gap in the recordings. So this
 * joins the recorder and everything that it loads into one program, as a bundler does, and
 * hashes that. Tests, docs, comments and code that nobody calls are not in it.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import process from "node:process"

/** How it is started on the server. Everything that `setup` in ktrader-recorder.sh installs is here. */
const FILES = [
  "deploy/Dockerfile",
  "deploy/aws/ktrader-recorder.sh",
  "deploy/aws/ktrader-recorder.service",
  "deploy/aws/ktrader-recorder-releases.service",
  "deploy/aws/ktrader-recorder-releases.timer",
]

const require = createRequire(import.meta.url)
// tsx runs the recorder's TypeScript with esbuild, so both are in the image already.
const { build, version } = createRequire(require.resolve("tsx"))("esbuild")

/** The recorder, and the process that it starts for the fast feeds. */
const ENTRIES = ["src/main.ts", "src/fast/main.ts"]

/** @param {{ dir?: string, entries?: string[], files?: string[] }} [program] */
export async function codeOf({
  dir = join(import.meta.dirname, ".."),
  entries = ENTRIES,
  files = FILES,
} = {}) {
  const { outputFiles } = await build({
    absWorkingDir: dir,
    entryPoints: entries,
    // Nothing is written. Two programs need a name for where they would go.
    outdir: "out",
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    // The files that Node itself takes from a package, and not those for bundlers.
    conditions: [],
    minifyWhitespace: true,
    legalComments: "none",
    logLevel: "error",
  })
  const hash = createHash("sha256")
  hash.update(
    `tsx ${require("tsx/package.json").version}, esbuild ${version}\n`
  )
  for (const { contents } of outputFiles) hash.update(contents)
  for (const file of files)
    hash.update(
      readFileSync(join(dir, file), "utf8").replace(/^\s*#(?: .*)?\n/gm, "")
    )
  return hash.digest("hex").slice(0, 16)
}

if (process.argv[1] === import.meta.filename)
  process.stdout.write(`${await codeOf()}\n`)
