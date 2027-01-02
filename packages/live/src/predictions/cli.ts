/**
 * What the log of predictions shows, at a terminal. It only reads.
 *
 *   DOCUMENTS_BUCKET=... AWS_REGION=... DATABASE_URL=... pnpm --silent --filter @ktrader/live predictions \
 *     check --blind blind.json --from 2030-01-01 --until 2030-01-08
 *
 * `check`: whether every decision has its row, saved before the result, and whether 1,000 rows of each bot give the same
 * odds again. `score`: how the odds did against Kalshi's price, by the 21 slices. `delays --moved 2030-01-08T12:00:00Z`:
 * whether orders leave later since that moment, when the bot got a version with the log, than in the days before.
 *
 * It takes all bots on paper, or those named with `--bot`. Days are whole ones in UTC, and `--until` is the first that is
 * left out. `--blind` names the file with the bots under a blind test (`read.ts`): nothing of them is read.
 *
 * One line of JSON for each bot, or for each model with `score`. It ends with 1 when something is wrong.
 */
import { readFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { getDb, getViewer, listDeletedRuns, openDocuments } from "@ktrader/db"

import { runPredictions } from "./run"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    blind: { type: "string" },
    from: { type: "string" },
    until: { type: "string" },
    moved: { type: "string" },
    bot: { type: "string", multiple: true },
  },
})

const store = openDocuments(process.env)
if (store.kind === "memory")
  throw new Error("Set DOCUMENTS_BUCKET and AWS_REGION.")
const db = await getDb()
// The deleted runs are written down there, and nothing of one may be counted.
if (!db) throw new Error("Set DATABASE_URL.")
const viewer = await getViewer()
const { blind: file } = values
const problems = await runPredictions({
  ...{ store, viewer, now: Date.now(), command: positionals[0], values },
  blind: file && (JSON.parse(readFileSync(file, "utf8")) as unknown),
  deletedRuns: (await listDeletedRuns(db, viewer)).map(({ runId }) => runId),
  say: (line) => process.stdout.write(`${JSON.stringify(line)}\n`),
})
for (const problem of problems) process.stderr.write(`${problem}\n`)
process.exit(problems.length > 0 ? 1 : 0)
