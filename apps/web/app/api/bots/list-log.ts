/**
 * Who changed the list of bots, when, and what came of it: a record that only grows
 * (`server/record/record.ts`), `list-record/` beside the list. A line is written before the
 * change is made, and its outcome is another one after it, like a command of a bot
 * (`api/bot/audit.ts`).
 *
 * WHY NOT AMONG THE COMMANDS. A version of the web app from before the list takes a kind of
 * command that it does not know for damage, and then gives that bot no command at all. This
 * record it never reads.
 *
 * Until January 2027 a month was one document that each change wrote again,
 * `list-changes/<year>-<month>.json`. Those are read as they are and never written any more.
 */
import { type DocumentStore, jsonDocument, type Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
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
import { isGivenBy } from "../../../server/record/giver"
import {
  append,
  type Line,
  newestLines,
  noteHead,
  withOutcomes,
} from "../../../server/record/record"
import type { CommandEntry } from "../../bot/api"
import {
  type EntriesAsked,
  isAsked,
  newestEntries,
  type NewestEntries,
} from "../bot/newest-entries"

export interface ListLogEntry extends Pick<CommandEntry, "by" | "caller"> {
  id: string
  /** By the server's clock. */
  ts: number
  userId: string
  /** What was asked for, as a sentence. */
  what: string
  /** `Done.`, or why not. Null when it was never written down: the change may or may not have been made. */
  outcome: string | null
}

const isEntry = shape<ListLogEntry>({
  id: isId,
  ts: isMoment,
  userId: isId,
  by: orMissing(isId),
  caller: orMissing(isGivenBy),
  what: isText,
  outcome: orNull(isText),
})
const isLog = shape<{ entries: ListLogEntry[] }>({ entries: listOf(isEntry) })

/** The documents of a month from before the record. */
const monthsOf = (viewer: Viewer): string =>
  `${tenantFolder("bot", viewer)}list-changes/`
const monthOf = (name: string) =>
  jsonDocument(name, (saved) => (isLog(saved) ? saved : null))

/** Where the record of the list is. */
export const listRecord = (viewer: Viewer): string =>
  `${tenantFolder("bot", viewer)}list-record/`

/** Writes a change down before it is made. Throws when it cannot: then nobody may make it. */
export async function recordListChange(
  store: DocumentStore,
  viewer: Viewer,
  { outcome: _, ...entry }: ListLogEntry
): Promise<void> {
  const written = await append(store, listRecord(viewer), {
    kind: "change",
    ...entry,
  })
  if (written.state === "damaged")
    throw new Error(`${written.name} cannot be read.`)
}

/** Adds what came of a change. Throws when it cannot be written down. */
export async function recordListOutcome(
  store: DocumentStore,
  viewer: Viewer,
  said: { id: string; ts: number; outcome: string }
): Promise<void> {
  const folder = listRecord(viewer)
  const written = await append(store, folder, { kind: "outcome", ...said })
  if (written.state === "damaged")
    throw new Error(`${written.name} cannot be read.`)
  await noteHead(store, folder)
}

export type ListChanges = NewestEntries<ListLogEntry> | { state: "unreachable" }

/** The newest changes, newest first, `most` at the most. */
export async function readListChanges(
  store: DocumentStore,
  viewer: Viewer,
  most: number,
  only?: EntriesAsked<ListLogEntry>
): Promise<ListChanges> {
  const folder = listRecord(viewer)
  try {
    const asked = isAsked(only)
    // What was not asked for takes no room, in the record as in the months before it.
    const counting = (lines: readonly Line[]) =>
      withOutcomes(lines, "change").filter(
        (entry) => isEntry(entry) && asked(entry)
      )
    const [record, before] = await Promise.all([
      newestLines(store, folder, (lines) => counting(lines).length >= most),
      newestEntries(store, monthsOf(viewer), monthOf, most, only),
    ])
    if (record.state === "damaged") return record
    if (before.state === "damaged") return before
    const entries = withOutcomes(record.lines, "change")
    if (!listOf(isEntry)(entries)) return { state: "damaged", name: folder }
    // While a new version of the web app takes over, both can be written to for a moment.
    return {
      state: "ready",
      entries: [...entries.filter(asked), ...before.entries]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, most),
    }
  } catch (error) {
    logError("reading the changes of the list of bots", error)
    return { state: "unreachable" }
  }
}
