/**
 * Writes the bot and all that it uses into `bundle/process.mjs`, which `src/main.ts` runs
 * when it is there, and into parts next to it. Only the image builds it (`Dockerfile`):
 * anywhere else it would hide what changes in the source.
 */
import { fileURLToPath, URL } from "node:url"

import { build } from "esbuild"

await build({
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
  target: "node22",
  format: "esm",
  // Some packages are still CommonJS and ask for Node's own modules with `require`.
  banner: {
    js: `import { createRequire } from "node:module"; const require = createRequire(import.meta.url);`,
  },
  // An optional part of `pg` that nobody installs.
  external: ["pg-native"],
  logLevel: "warning",
})
