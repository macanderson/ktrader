/**
 * The predictions that a bot decided by, one line of JSON for each (`packages/core/src/records/prediction-row.ts`):
 * `bot/<owner>/predictions/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl`, in UTC. `bot-line-files.ts` has the form.
 *
 * Of a bot from before this there is no such folder, and none of a bot with real money.
 *
 * For readers: a row can be about a market under the test of January, and nobody reads those before it. So
 * `readPredictions` asks for `mayRead` and hands over nothing that it does not allow.
 */
import type {
  PredictionRow,
  PredictionsLost,
} from "@ktrader/core/records/prediction-row"

import type { DocumentStore } from "./blob"
import {
  lineFile,
  lineFiles,
  readLines,
  savedAt,
  type Span,
} from "./bot-line-files"
import { botFolder } from "./bot-owner"
import type { BotOwner } from "./bot-owner"
import { isNumber, isText, shape } from "./check"

const folderOf = (owner: BotOwner): string => `${botFolder(owner)}predictions/`

/** The file that is saved at this moment. */
export const predictionFileOf = (owner: BotOwner, savedTs: number): string =>
  lineFile(folderOf(owner), savedTs)

/** The parts that every reader goes into. */
const isRow = shape({
  ...{ id: isText, runId: isText, ticker: isText, event: isText },
  ...{ series: isText, closeTs: isNumber, madeAt: isNumber, modelId: isText },
  inputs: shape({}),
})
const isLost = shape({ ts: isNumber, lines: isNumber, faults: isNumber })
const kindOf = (line: unknown): unknown =>
  typeof line === "object" && line !== null && "kind" in line ? line.kind : null

/** A row with the moment its file was saved. Before the market closes, when all is well. */
export interface SavedPrediction {
  row: PredictionRow
  savedTs: number
}

export interface PredictionsRead {
  rows: SavedPrediction[]
  /** What is missing, as the bot counted it. */
  lost: Pick<PredictionsLost, "lines" | "faults">
  /** Whether `mayRead` held rows back. Not how many: that would say how often a rule was at work there. */
  isHeldBack: boolean
}

/** The rows that were made from `fromTs` until just before `toTs`. */
export async function readPredictions(
  store: DocumentStore,
  owner: BotOwner,
  span: Span & {
    /** Left out are the rows of markets that this says no to, and of runs that were deleted. */
    mayRead: (row: Pick<PredictionRow, "series" | "closeTs">) => boolean
    deletedRuns: ReadonlySet<string>
  }
): Promise<PredictionsRead> {
  const { fromTs, toTs, mayRead, deletedRuns } = span
  const lost = { lines: 0, faults: 0 }
  let isHeldBack = false
  const isIn = (ts: number): boolean => ts >= fromTs && ts < toTs
  const names = await lineFiles(store, folderOf(owner), span)
  const rows = await readLines(store, names, (line, name) => {
    if (kindOf(line) === "predictions_lost" && isLost(line)) {
      const { ts, lines, faults } = line as PredictionsLost
      if (isIn(ts)) {
        lost.lines += lines
        lost.faults += faults
      }
      return null
    }
    if (kindOf(line) !== "prediction" || !isRow(line)) return null
    const row = line as PredictionRow
    if (!isIn(row.madeAt) || deletedRuns.has(row.runId)) return null
    if (!mayRead(row)) {
      isHeldBack = true
      return null
    }
    return { row, savedTs: savedAt(name) ?? Infinity }
  })
  return { rows, lost, isHeldBack }
}
