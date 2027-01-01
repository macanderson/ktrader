/**
 * Who changed the list of bots, when, and what came of it: one document for every month,
 * `list-changes/<year>-<month>.json` beside the list. A line is written before the change is
 * made and its outcome after it, like a command of a bot (`api/bot/audit.ts`).
 *
 * WHY NOT AMONG THE COMMANDS. A version of the web app from before the list takes a kind of
 * command that it does not know for damage, and then gives that bot no command at all. This
 * document it never reads.
 */
import {
  type DocumentStore,
  jsonDocument,
  updateDocument,
  type Viewer,
} from "@ktrader/db"
import {
  isId,
  isMoment,
  isText,
  listOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

import { logError } from "../../../server/log"
import {
  type EntriesAsked,
  newestEntries,
  type NewestEntries,
} from "../bot/newest-entries"

export interface ListLogEntry {
  id: string
  /** By the server's clock. */
  ts: number
  userId: string
  /** Who changed it, as in `CommandEntry`. */
  by?: string
  /** What was asked for, as a sentence. */
  what: string
  /** `Done.`, or why not. Null when it was never written down: the change may or may not have been made. */
  outcome: string | null
}

const isLog = shape<{ entries: ListLogEntry[] }>({
  entries: listOf(
    shape<ListLogEntry>({
      id: isId,
      ts: isMoment,
      userId: isId,
      by: orMissing(isId),
      what: isText,
      outcome: orNull(isText),
    })
  ),
})

const folderOf = ({ userId }: Viewer): string => `bot/${userId}/list-changes/`

/** The document with the changes of the month of `ts`. */
export const listLogName = (viewer: Viewer, ts: number): string =>
  `${folderOf(viewer)}${new Date(ts).toISOString().slice(0, 7)}.json`

const documentOf = (name: string) =>
  jsonDocument(name, (saved) => (isLog(saved) ? saved : null))

/** Writes a line, or the same line again with its outcome. A damaged document is left as it is, and then this throws. */
export const writeListLog = (
  store: DocumentStore,
  viewer: Viewer,
  entry: ListLogEntry
): Promise<void> => {
  const name = listLogName(viewer, entry.ts)
  return updateDocument(store, documentOf(name), (saved, isDamaged) => {
    if (isDamaged) throw new Error(`${name} cannot be read.`)
    const others = (saved?.entries ?? []).filter(({ id }) => id !== entry.id)
    return { entries: [...others, entry] }
  })
}

export type ListChanges = NewestEntries<ListLogEntry> | { state: "unreachable" }

/** The newest changes, newest first, `most` at the most. */
export async function readListChanges(
  store: DocumentStore,
  viewer: Viewer,
  most: number,
  only?: EntriesAsked<ListLogEntry>
): Promise<ListChanges> {
  try {
    return await newestEntries(store, folderOf(viewer), documentOf, most, only)
  } catch (error) {
    logError("reading the changes of the list of bots", error)
    return { state: "unreachable" }
  }
}
