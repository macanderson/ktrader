/**
 * The record: who changed what, when, and what came of it. Each bot has one for its
 * commands (`app/api/bot/audit.ts`), the list of bots has one (`app/api/bots/list-log.ts`),
 * and the account has one for everything else (`account.ts`).
 *
 * IT ONLY GROWS. `append` is the one way to write, and it adds a line at the end. What came
 * of a change is a line of its own, never a change of the line before. Nothing here
 * changes or removes a line, and `record.test.ts` holds every writer to that.
 *
 * Each line carries the SHA-256 of the line before it, so `checkRecord` finds a line that
 * was changed, taken out or put in between. `head.json` says where the record ended after
 * the last outcome, so that lines cut off the end are found too. It is no signature:
 * whoever can write to the store and rewrites all of it leaves a record that adds up.
 *
 * `<folder><number of its first line>.json` is a page of `LINES_ON_A_PAGE` lines. A full page
 * is never written again. That is why the pages go by number and not by month: two writers
 * at the end of a month could go on from two different lines.
 */
import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import { type DocumentStore, jsonDocument, updateDocument } from "@ktrader/db"
import {
  type Check,
  isCount,
  isId,
  isMoment,
  listOf,
  shape,
} from "@ktrader/db/check"

/** What a writer says. `id` joins the line of a change with the line of its outcome. */
export type Said = { kind: string; id: string; ts: number } & Readonly<
  Record<string, unknown>
>
/** A line as it is stored. Only the fields that the chain needs are checked here: a kind that only a newer app knows must not close the record. */
export type Line = Said & {
  /** Counts from 1. */
  seq: number
  /** The checksum of the line before. */
  prev: string
}

interface Page {
  lines: Line[]
}
interface Head {
  seq: number
  hash: string
}

export const LINES_ON_A_PAGE = 100
/** What stands for the line before the first. */
export const GENESIS = "0".repeat(64)

const isLine = shape<Pick<Line, "seq" | "prev" | "kind" | "id" | "ts">>({
  seq: isCount,
  prev: isId,
  kind: isId,
  id: isId,
  ts: isMoment,
}) as Check<Line>
const isPage = shape<Page>({
  lines: (value): value is Line[] => listOf(isLine)(value) && value.length > 0,
})
const isHead = shape<Head>({ seq: isCount, hash: isId })

const pageOf = (name: string) =>
  jsonDocument<Page>(name, (saved) => (isPage(saved) ? saved : null))
const headOf = (folder: string) =>
  jsonDocument<Head>(`${folder}head.json`, (saved) =>
    isHead(saved) ? saved : null
  )

const nameOf = (folder: string, seq: number): string =>
  `${folder}${String(seq).padStart(9, "0")}.json`

/** The checksum of a line as it came from the store. */
const hashOf = (line: Line): string =>
  createHash("sha256").update(JSON.stringify(line)).digest("hex")

/** The names of all pages, oldest first. */
async function pagesIn(
  store: DocumentStore,
  folder: string
): Promise<string[]> {
  const names: string[] = []
  let next: string | null = null
  do {
    const found = await store.list(folder, next)
    names.push(...found.documents.map(({ name }) => name))
    next = found.next
  } while (next !== null)
  return names
    .filter((name) => /^\d{9}\.json$/.test(name.slice(folder.length)))
    .sort()
}

export type Written =
  | { state: "saved" }
  /** This document cannot be read, so nothing was written. */
  | { state: "damaged"; name: string }

const SAVED: Written = { state: "saved" }
const ATTEMPTS = 20

/** Adds a line at the end. Safe to repeat: a record has one line of each kind for an id. */
export async function append(
  store: DocumentStore,
  folder: string,
  said: Said
): Promise<Written> {
  let tried: string | null = null
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const newest = (await pagesIn(store, folder)).at(-1)
    const { value, etag } =
      newest === undefined
        ? { value: null, etag: null }
        : await pageOf(newest).load(store)
    if (newest !== undefined && value === null && etag !== null)
      return { state: "damaged", name: newest }
    const lines = value?.lines ?? []
    // After an answer that got lost, this very line can be there already.
    const isSaid = ({ kind, id }: Line): boolean =>
      kind === said.kind && id === said.id
    if (lines.some(isSaid)) return SAVED
    // It can have filled the page before this one.
    if (tried !== null && tried !== newest) {
      const before = (await pageOf(tried).load(store)).value
      if (before?.lines.some(isSaid)) return SAVED
    }
    const last = lines.at(-1)
    const line: Line = {
      ...said,
      seq: (last?.seq ?? 0) + 1,
      prev: last ? hashOf(last) : GENESIS,
    }
    const isFull = lines.length >= LINES_ON_A_PAGE
    tried = newest === undefined || isFull ? nameOf(folder, line.seq) : newest
    const added = await pageOf(tried).replace(
      store,
      { lines: isFull ? [line] : [...lines, line] },
      isFull ? null : etag
    )
    if (added !== null) return SAVED
    await sleep(Math.random() * 20 * attempt)
  }
  throw new Error(`${folder} kept changing while a line was added.`)
}

/** Notes where the record ends now. It only moves forward. */
export async function noteHead(
  store: DocumentStore,
  folder: string
): Promise<void> {
  const newest = (await pagesIn(store, folder)).at(-1)
  const page = newest && (await pageOf(newest).load(store)).value
  const last = page ? page.lines.at(-1) : undefined
  if (!last) return
  const head: Head = { seq: last.seq, hash: hashOf(last) }
  await updateDocument(store, headOf(folder), (saved) =>
    saved && saved.seq >= head.seq ? null : head
  )
}

export type Lines =
  /** Newest first. */
  { state: "ready"; lines: Line[] } | { state: "damaged"; name: string }

/** The newest lines, newest first: whole pages, until `isEnough`. Rejects when the store does not answer. */
export async function newestLines(
  store: DocumentStore,
  folder: string,
  isEnough: (lines: readonly Line[]) => boolean
): Promise<Lines> {
  const lines: Line[] = []
  for (const name of (await pagesIn(store, folder)).reverse()) {
    if (isEnough(lines)) break
    const { value, etag } = await pageOf(name).load(store)
    if (value === null && etag !== null) return { state: "damaged", name }
    lines.push(...[...(value?.lines ?? [])].reverse())
  }
  return { state: "ready", lines }
}

/**
 * The lines of this kind, each with what came of it, newest first. Null stands for an outcome
 * that was never written down. The first word stands: a second one changes nothing.
 */
export function withOutcomes(
  lines: readonly Line[],
  ofKind: string
): Record<string, unknown>[] {
  const outcomes = new Map<string, unknown>()
  const entries: Record<string, unknown>[] = []
  for (const { kind, id, seq: _, prev: __, ...line } of lines) {
    // Newest first, so what was said first comes last and stands.
    if (kind === "outcome") outcomes.set(id, line.outcome)
    if (kind === ofKind)
      entries.push({ id, ...line, outcome: outcomes.get(id) ?? null })
  }
  return entries
}

export interface Checked {
  isWhole: boolean
  /** How many lines add up, from the first. */
  lines: number
  /** What does not add up, for a person. */
  problem: string | null
}

/** Reads the record from its first line and says whether it is whole. Rejects when the store does not answer. */
export async function checkRecord(
  store: DocumentStore,
  folder: string
): Promise<Checked> {
  // Before the pages: a line that is added meanwhile is then no gap.
  const head = await headOf(folder).load(store)
  let seq = 0
  let hash = GENESIS
  let atHead: string | null = null
  const broken = (problem: string): Checked => ({
    isWhole: false,
    lines: seq,
    problem,
  })
  for (const name of await pagesIn(store, folder)) {
    const { value } = await pageOf(name).load(store)
    if (value === null) return broken(`${name} cannot be read.`)
    for (const line of value.lines) {
      if (line.seq !== seq + 1 || line.prev !== hash)
        return broken(
          `Line ${seq + 1} does not follow from the one before it: a line near it was changed, taken out or put in (${name}).`
        )
      seq = line.seq
      hash = hashOf(line)
      if (seq === head.value?.seq) atHead = hash
    }
  }
  if (head.value === null && head.etag !== null)
    return broken(`${folder}head.json cannot be read.`)
  if (head.value !== null && atHead !== head.value.hash)
    return broken(
      `The record once ended at line ${head.value.seq} with another checksum: lines at its end were changed or taken out.`
    )
  return { isWhole: true, lines: seq, problem: null }
}
