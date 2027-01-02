/**
 * Saves the predictions that a bot on paper decided by, `packages/core/src/records/prediction-row.ts`, each batch to a
 * file of its own: `packages/db/src/bot-predictions.ts`. `line-log.ts` says what it costs when that fails.
 *
 * It never makes an order late. The trader only hands over what it saw, once the orders of that look are on their way
 * (`Trader.tellPredictions`). The rows, with their hash and text, are made in `flush`, after the look and
 * at most `ROWS_AT_ONCE` of them, so that the other bots of the thread do not wait either.
 *
 * It never makes a look fail. A prediction that cannot be written down is counted, and a line says how many there were.
 */
import type { ListedBot } from "@ktrader/core/bots/list"
import {
  predictionRow,
  type PredictionRow,
  type PredictionSeen,
  type PredictionsLost,
} from "@ktrader/core/records/prediction-row"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { predictionFileOf } from "@ktrader/db"

import { LineLog, LONGEST_WAIT_MS } from "./line-log"

/** Rows that one look makes. Each takes well below a tenth of a millisecond. */
export const ROWS_AT_ONCE = 10
/** Predictions that wait to become a row. A bot with a hundred strategies has this many in a few minutes of turns. */
export const MOST_WAITING = 2_000
/** A row is in the store this long before its market closes, so that the name of its file shows that nobody knew the result. */
export const BEFORE_CLOSE_MS = 15_000
/** A row that was made after that waits this long for others. */
export const SHORTEST_WAIT_MS = 3_000
/** Between two lines about predictions that could not be written down. */
const FAULTS_EVERY_MS = 60_000

export class PredictionLog {
  private readonly waiting: PredictionSeen[] = []
  private readonly log: LineLog<PredictionRow | PredictionsLost>
  /** Since the last line that says so. */
  private missing = { lines: 0, faults: 0 }
  private toldTs = -Infinity

  constructor(
    private readonly options: {
      store: DocumentStore
      viewer: BotOwner
      now: () => number
    }
  ) {
    const { store, viewer, now } = options
    this.log = new LineLog({
      ...{ store, now },
      fileOf: (savedTs) => predictionFileOf(viewer, savedTs),
      waitOf: (line, now) =>
        line.kind === "prediction"
          ? Math.min(
              LONGEST_WAIT_MS,
              Math.max(SHORTEST_WAIT_MS, line.closeTs - BEFORE_CLOSE_MS - now)
            )
          : LONGEST_WAIT_MS,
      lost: (ts, lines) => lostLine(ts, { lines, faults: 0 }),
    })
  }

  add(seen: PredictionSeen): void {
    this.waiting.push(seen)
    if (this.waiting.length <= MOST_WAITING) return
    this.waiting.shift()
    this.missing.lines++
  }

  /** Makes some of the rows that wait, and saves when it is time to. Never rejects. */
  flush(now: number): Promise<void> {
    this.makeRows(ROWS_AT_ONCE)
    this.tellMissing(now)
    return this.log.flush(now)
  }

  /** Saves what is left, whatever the time. For the end of the process. */
  close(): Promise<void> {
    this.makeRows(Infinity)
    this.toldTs = -Infinity
    this.tellMissing(this.options.now())
    return this.log.close()
  }

  private makeRows(most: number): void {
    for (const seen of this.waiting.splice(0, most))
      try {
        this.log.add(predictionRow(seen))
      } catch {
        this.missing.faults++
      }
  }

  private tellMissing(now: number): void {
    const { lines, faults } = this.missing
    if (lines + faults === 0 || now - this.toldTs < FAULTS_EVERY_MS) return
    this.toldTs = now
    this.missing = { lines: 0, faults: 0 }
    this.log.add(lostLine(now, { lines, faults }))
  }
}

/** None for a bot with real money, as long as nobody has shown over weeks on paper that it costs an order no time. */
export const predictionLogOf = (
  { side }: Pick<ListedBot, "side">,
  options: ConstructorParameters<typeof PredictionLog>[0]
): PredictionLog | null =>
  side === "paper" ? new PredictionLog(options) : null

const lostLine = (
  ts: number,
  missing: Pick<PredictionsLost, "lines" | "faults">
): PredictionsLost => ({ kind: "predictions_lost", ts, ...missing })
