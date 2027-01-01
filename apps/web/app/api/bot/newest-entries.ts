/**
 * Reads a log that keeps one document for every month, `<folder><year>-<month>.json`: the
 * commands of a bot (`audit.ts`) and the changes of the list of bots (`../bots/list-log.ts`).
 */
import type { DocumentStore, JsonDocument } from "@ktrader/db"

export type NewestEntries<T> =
  | { state: "ready"; entries: T[] }
  /** A document of the log cannot be read. It is never taken for an empty one. */
  | { state: "damaged"; name: string }

export interface EntriesAsked<T> {
  /** The latest moment that counts, this one included. Months after it are not read. */
  until?: number
  /** Whether an entry counts. */
  keep?(entry: T): boolean
}

/** Whether an entry is one of those asked for. */
export const isAsked =
  <T extends { ts: number }>({
    until = Infinity,
    keep,
  }: EntriesAsked<T> = {}) =>
  (entry: T): boolean =>
    entry.ts <= until && (keep === undefined || keep(entry))

/**
 * The newest entries, newest first, `most` at the most. Reads the newest month, and older
 * ones only while there is room left. Rejects when file storage does not answer.
 * @param documentOf A month by the name of its document. Its entries are oldest first.
 * @param only Which entries count. The others take no room. Left out, all.
 */
export async function newestEntries<T extends { ts: number }>(
  store: DocumentStore,
  folder: string,
  documentOf: (name: string) => JsonDocument<{ entries: T[] }>,
  most: number,
  only: EntriesAsked<T> = {}
): Promise<NewestEntries<T>> {
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(folder, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  const { until = Infinity } = only
  const asked = isAsked(only)
  const lastMonth =
    until === Infinity ? "9999-12" : new Date(until).toISOString().slice(0, 7)
  const months = names
    .filter((name) => /^\d{4}-\d{2}\.json$/.test(name.slice(folder.length)))
    .filter((name) => name.slice(folder.length) <= `${lastMonth}.json`)
    .sort()
    .reverse()
  const entries: T[] = []
  for (const name of months) {
    if (entries.length >= most) break
    const { value, etag } = await documentOf(name).load(store)
    if (value === null && etag !== null) return { state: "damaged", name }
    entries.push(...(value?.entries ?? []).filter(asked).reverse())
  }
  return { state: "ready", entries: entries.slice(0, most) }
}
