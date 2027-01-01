/**
 * A rule of the catalog as an outside program, so that the judge reads it in the way it reads any other:
 *
 *   node rule-main.mjs learned-odds@5
 *
 * A candidate is frozen with all its code, so it is bundled into one file first, with esbuild of `apps/bot`:
 *
 *   pnpm --filter @ktrader/bot exec esbuild ../../packages/live/src/factory/rule-main.ts --bundle --platform=node --format=esm --outfile=rule-main.mjs
 *
 * Who freezes one gives the freeze the rule's `numbersOf`, `entriesOf` and markets.
 */
import { createInterface } from "node:readline"

import type { Look, News } from "@ktrader/core/factory/program"
import { ruleProgram } from "@ktrader/core/factory/rule-program"
import { BOT_REACTION } from "@ktrader/core/rule"
import { findVersion } from "@ktrader/core/strategy/catalog"

const id = process.argv[2] ?? ""
const version = findVersion(id)
if (!version) throw new Error(`There is no version ${id}.`)
const program = ruleProgram(version.rule, { delayMs: BOT_REACTION.delayMs })
for await (const line of createInterface({ input: process.stdin })) {
  const told = JSON.parse(line) as { see?: News; decide?: Look }
  if (told.see) program.see(told.see)
  if (told.decide)
    process.stdout.write(`${JSON.stringify(program.decide(told.decide))}\n`)
}
