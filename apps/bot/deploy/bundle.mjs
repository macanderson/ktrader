/**
 * Writes the bot and all that it uses into one file, `bundle/process.mjs`, which
 * `src/main.ts` runs when it is there. Only the image builds it (`Dockerfile`): anywhere
 * else it would hide what changes in the source.
 *
 * A path that is made from `import.meta.url` starts from `bundle/` then, and not from `src/`.
 */
import { realpathSync } from "node:fs"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"

import { build } from "esbuild"

/** @satisfies {import("esbuild").BuildOptions} */
export const ONE_FILE = {
  absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
  entryPoints: ["src/process.ts"],
  outfile: "bundle/process.mjs",
  bundle: true,
  platform: "node",
  target: "node22",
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

// A test takes the settings alone.
const started = process.argv[1] && realpathSync(process.argv[1])
if (started === fileURLToPath(import.meta.url)) await build(ONE_FILE)
