/**
 * Writes the bot and all that it uses into one file, `bundle/process.mjs`, which
 * `src/main.ts` runs when it is there. Only the image builds it (`Dockerfile`): anywhere
 * else it would hide what changes in the source.
 */
import { fileURLToPath, URL } from "node:url"

import { build } from "esbuild"

await build({
  absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
  entryPoints: ["src/process.ts"],
  outfile: "bundle/process.mjs",
  bundle: true,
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
