/**
 * Lines of JSON that a bot saves in batches: `<folder><yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl` in the store, in UTC.
 * A file is written once and never changed. Its name is when it was saved, which is later than its lines were made.
 * `bot-study-log.ts`, `bot-predictions.ts` and `bot-event-ages.ts` say what the lines are.
 */
import type { DocumentStore } from "./blob"

const DAY = 86_400_000
/** Files that are read at the same time. */
const AT_ONCE = 20

export interface Span {
  fromTs: number
  toTs: number
}

/** The file that is saved at this moment. */
export function lineFile(folder: string, savedTs: number): string {
  const [day = "", time = ""] = new Date(savedTs).toISOString().split("T")
  return `${folder}${day}/${time.slice(0, -1).replaceAll(":", "-")}.jsonl`
}

/** When a file was saved, by its name. Null for a name of another form. */
export function savedAt(name: string): number | null {
  const [, day, time] =
    /(\d{4}-\d\d-\d\d)\/(\d\d-\d\d-\d\d\.\d{3})\.jsonl$/.exec(name) ?? []
  return day === undefined || time === undefined
    ? null
    : Date.parse(`${day}T${time.replaceAll("-", ":")}Z`)
}

async function namesIn(
  store: DocumentStore,
  prefix: string
): Promise<string[]> {
  const names: string[] = []
  for (let next: string | null = null; ;) {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
    if (next === null) return names
  }
}

/** The files saved from the day of `fromTs` until the end of the day after `toTs`. */
export async function lineFiles(
  store: DocumentStore,
  folder: string,
  { fromTs, toTs }: Span
): Promise<string[]> {
  const names: string[] = []
  const first = Math.floor(fromTs / DAY) * DAY
  for (let day = first; day < toTs + DAY; day += DAY) {
    const name = new Date(day).toISOString().slice(0, 10)
    names.push(...(await namesIn(store, `${folder}${name}/`)))
  }
  return names
}

/** Every line of these files in the order they were saved, each as `of` makes it. What `of` gives null for is left out. */
export async function readLines<T>(
  store: DocumentStore,
  names: readonly string[],
  of: (line: unknown, file: string) => T | null
): Promise<T[]> {
  const found: T[] = []
  for (let at = 0; at < names.length; at += AT_ONCE) {
    const files = await Promise.all(
      names
        .slice(at, at + AT_ONCE)
        .map(async (name) => ({ name, body: (await store.read(name))?.body }))
    )
    for (const { name, body } of files)
      for (const text of new TextDecoder().decode(body).split("\n")) {
        const one = of(parsed(text), name)
        if (one !== null) found.push(one)
      }
  }
  return found
}

/** Null for a damaged line. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
