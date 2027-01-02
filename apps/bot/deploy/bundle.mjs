/**
 * Writes the bot and all that it uses into `bundle/process.mjs`, which `src/main.ts` runs
 * when it is there, and into parts next to it. Only the image builds it (`Dockerfile`):
 * anywhere else it would hide what changes in the source.
 *
 * What the processes of the packages of contract types run (`src/package-odds-main.ts` and
 * `src/package-memory-main.ts`) are files of their own and share no part with the others: what
 * a thread that trades holds is the same with them and without them.
 *
 * A path that is made from `import.meta.url` starts from `bundle/` then, and not from `src/`.
 */
import { realpathSync } from "node:fs"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"

import { build } from "esbuild"

/** @satisfies {import("esbuild").BuildOptions} */
export const BUNDLE = {
  absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
  entryPoints: { process: "src/process.ts" },
  outdir: "bundle",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  // What the code loads with `import()` stays in files of its own, so that a thread that
  // never needs it does not hold it in memory: the client for S3 is a third of all.
  splitting: true,
  chunkNames: "part-[name]-[hash]",
  platform: "node",
  // The image builds the bundle with the Node that runs it.
  target: `node${process.versions.node.split(".")[0]}`,
  format: "esm",
  // Some packages are still CommonJS and ask for Node's own modules with `require`. The
  // name of the import is one that no source has: a file that had it twice would not start.
  banner: {
    js: `import { createRequire as requireOfBundle } from "node:module"; const require = requireOfBundle(import.meta.url);`,
  },
  // An optional part of `pg` that nobody installs.
  external: ["pg-native"],
  logLevel: "warning",
}

/** @satisfies {import("esbuild").BuildOptions} */
export const PACKAGE_BUNDLE = {
  ...BUNDLE,
  entryPoints: {
    "package-odds-main": "src/package-odds-main.ts",
    "package-memory-main": "src/package-memory-main.ts",
  },
  splitting: false,
}

// A test takes the settings alone.
const started = process.argv[1] && realpathSync(process.argv[1])
if (started === fileURLToPath(import.meta.url))
  await Promise.all([build(BUNDLE), build(PACKAGE_BUNDLE)])
