/**
 * Reads a log that keeps one document for every month, `<folder><year>-<month>.json`: the
 * commands of a bot (`audit.ts`) and the changes of the list of bots (`../bots/list-log.ts`).
 */
import type { DocumentStore, JsonDocument } from "@ktrader/db"

export type NewestEntries<T> =
  | { state: "ready"; entries: T[] }
  /** A document of the log cannot be read. It is never taken for an empty one. */
  | { state: "damaged"; name: string }

/**
 * The newest entries, newest first, `most` at the most. Reads the newest month, and older
 * ones only while there is room left. Rejects when file storage does not answer.
 * @param documentOf A month by the name of its document. Its entries are oldest first.
 */
export async function newestEntries<T>(
  store: DocumentStore,
  folder: string,
  documentOf: (name: string) => JsonDocument<{ entries: T[] }>,
  most: number
): Promise<NewestEntries<T>> {
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(folder, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  const months = names
    .filter((name) => /^\d{4}-\d{2}\.json$/.test(name.slice(folder.length)))
    .sort()
    .reverse()
  const entries: T[] = []
  for (const name of months) {
    if (entries.length >= most) break
    const { value, etag } = await documentOf(name).load(store)
    if (value === null && etag !== null) return { state: "damaged", name }
    entries.push(...[...(value?.entries ?? [])].reverse())
  }
  return { state: "ready", entries: entries.slice(0, most) }
}
