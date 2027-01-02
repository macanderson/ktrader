/**
 * What the bot saves for studies of how orders fill. Of the app only the capture ledger reads it
 * (`readStudyTurns`):
 * `bot/<owner>/study/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl`, in UTC. One line of JSON for each
 * `StudyLine` of `packages/core/src/records/study-log.ts`, which says what every field is, its
 * unit and whose clock it is on.
 *
 * A file is written once and never changed or removed. Its name is when it was saved: a line
 * is up to five minutes older, and an order as old as the time it was out. So readers of a day
 * look into the next one too, as `readStudyLog` does.
 *
 * A bot from before this has no such folder. Then nobody knows, which is not "nothing happened".
 */
import type { StudyLine, TurnNote } from "@ktrader/core/records/study-log"

import type { DocumentStore } from "./blob"
import { botFolder } from "./bot-owner"
import { lineFile, lineFiles, readLines, type Span } from "./bot-line-files"
import type { BotOwner } from "./bot-owner"
import { isNumber, isText, listOf, shape } from "./check"

const studyOf = (owner: BotOwner): string => `${botFolder(owner)}study/`

/** The file that is saved at this moment. */
export const studyFileOf = (owner: BotOwner, savedTs: number): string =>
  lineFile(studyOf(owner), savedTs)

/** Every kind has these two. What a newer bot adds stays in the line. */
const isLine = (line: unknown): line is StudyLine =>
  typeof line === "object" &&
  line !== null &&
  "kind" in line &&
  "ts" in line &&
  typeof line.ts === "number"

/** The lines of a span in the order they were saved, each as `of` makes it. What `of` gives null for is left out, and so is a damaged line. */
const linesOf = <T>(
  store: DocumentStore,
  names: readonly string[],
  { fromTs, toTs }: Span,
  of: (line: StudyLine) => T | null
): Promise<T[]> =>
  readLines(store, names, (line) =>
    isLine(line) && line.ts >= fromTs && line.ts < toTs ? of(line) : null
  )

const filesOf = (
  store: DocumentStore,
  owner: BotOwner,
  span: Span
): Promise<string[]> => lineFiles(store, studyOf(owner), span)

/** The lines whose `ts` is from `fromTs` until just before `toTs`, in the order they were saved. A damaged line is left out. */
export const readStudyLog = async (
  store: DocumentStore,
  owner: BotOwner,
  span: Span
): Promise<StudyLine[]> =>
  linesOf(store, await filesOf(store, owner, span), span, (line) => line)

/** The parts of a note that its readers go into. A damaged one would throw there. */
const isTurn = shape({
  runId: isText,
  ticker: isText,
  reading: shape({ sides: listOf(shape({})) }),
  input: shape({ entries: isNumber, heldQty: isNumber, openOrders: isNumber }),
})

/** A note of a turn waits this long at most for its file, but while the store does not answer. */
const LATE_MS = 3_600_000

/**
 * What `of` makes of each note of a turn in the span, and how many lines the bot dropped
 * meanwhile. A day has hundreds of files and can fill many megabytes, so no note is kept, and
 * files that were saved too early or too late to hold one are not read.
 */
export async function readStudyTurns<T>(
  store: DocumentStore,
  owner: BotOwner,
  span: Span,
  of: (note: TurnNote) => T | null
): Promise<{ turns: T[]; lost: number }> {
  const { fromTs } = span
  const until = { fromTs, toTs: span.toTs + LATE_MS }
  const [from, to] = [fromTs, until.toTs].map((ts) => studyFileOf(owner, ts))
  const names = (await filesOf(store, owner, until)).filter(
    (name) => name >= (from ?? "") && name <= (to ?? "")
  )
  let lost = 0
  const turns = await linesOf(store, names, until, (line) => {
    if (line.kind === "lost") lost += line.lines
    return line.kind === "turn" && line.ts < span.toTs && isTurn(line)
      ? of(line)
      : null
  })
  return { turns, lost }
}
