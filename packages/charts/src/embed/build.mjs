/**
 * Writes `script.ts`: everything that a chart in an isolated report needs, as one script. It
 * is in the repository, so that the app needs no bundler to write a report.
 * `pnpm --filter @ktrader/charts embed` after a change. `embed.test.ts` says when it is due.
 */
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

export async function bundle() {
  const { outputFiles } = await build({
    entryPoints: [join(import.meta.dirname, "entry.ts")],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    charset: "ascii",
    write: false,
    legalComments: "none",
  })
  // Nothing in it may end the script element that it stands in.
  return outputFiles[0].text.trim().replaceAll("</script", "<\\/script")
}

export const fileOf = (/** @type {string} */ script) =>
  `/** Written by \`pnpm --filter @ktrader/charts embed\`. Do not change it by hand. */\nexport const CHART_SCRIPT: string = ${JSON.stringify(script)}\n`

if (process.argv[1] === fileURLToPath(import.meta.url))
  writeFileSync(join(import.meta.dirname, "script.ts"), fileOf(await bundle()))
