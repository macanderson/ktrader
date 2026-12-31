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
  orNull,
  shape,
} from "@ktrader/db/check"

export interface ListLogEntry {
  id: string
  /** By the server's clock. */
  ts: number
  userId: string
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
      what: isText,
      outcome: orNull(isText),
    })
  ),
})

/** The document with the changes of the month of `ts`. */
export const listLogName = ({ userId }: Viewer, ts: number): string =>
  `bot/${userId}/list-changes/${new Date(ts).toISOString().slice(0, 7)}.json`

/** Writes a line, or the same line again with its outcome. A damaged document is left as it is, and then this throws. */
export const writeListLog = (
  store: DocumentStore,
  viewer: Viewer,
  entry: ListLogEntry
): Promise<void> => {
  const name = listLogName(viewer, entry.ts)
  const document = jsonDocument(name, (saved) => (isLog(saved) ? saved : null))
  return updateDocument(store, document, (saved, isDamaged) => {
    if (isDamaged) throw new Error(`${name} cannot be read.`)
    const others = (saved?.entries ?? []).filter(({ id }) => id !== entry.id)
    return { entries: [...others, entry] }
  })
}
