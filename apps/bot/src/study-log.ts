/**
 * Saves the lines for studies, `packages/core/src/records/study-log.ts`, each batch to a file of
 * its own: `packages/db/src/bot-study-log.ts`. `line-log.ts` says what it costs when that fails.
 */
import type { StudyLine } from "@ktrader/core/records/study-log"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { studyFileOf } from "@ktrader/db"

import { LineLog, LONGEST_WAIT_MS } from "./line-log"

export { MOST_LINES } from "./line-log"

/** How long a line about a turn waits for others to go along with. */
export const TURNS_WAIT_MS = LONGEST_WAIT_MS
/** The same for a line about an order, which is rarer and worth more. */
export const ORDERS_WAIT_MS = 60_000

export class StudyLog extends LineLog<StudyLine> {
  constructor({
    store,
    viewer,
    now,
  }: {
    store: DocumentStore
    viewer: BotOwner
    now: () => number
  }) {
    super({
      ...{ store, now },
      fileOf: (savedTs) => studyFileOf(viewer, savedTs),
      waitOf: ({ kind }) => (kind === "turn" ? TURNS_WAIT_MS : ORDERS_WAIT_MS),
      lost: (ts, lines) => ({ kind: "lost", ts, lines }),
    })
  }
}

/** Writes a note. One that fails costs the note and nothing else: it is never worth an order. */
export function quietly(note: () => void): void {
  try {
    note()
  } catch {
    // What was noted until then stays.
  }
}
