/**
 * The files of the signal log, and how to read its lines in order.
 *
 * All of them are in `bot/<owner>/signals/`:
 *
 * - `<number of the first line>.jsonl` is a small file with `SEGMENT` lines. The
 *   bot writes these.
 * - `months/<yyyy-mm>-<first line>-<last line>.jsonl.gz` holds the small files of
 *   one past month, joined byte for byte and compressed. The names say which lines
 *   a file holds, so a list of names is enough to find a line.
 * - `checkpoints.json` says how far the log was checked. See `bot-signals.ts`.
 *
 * While a month's file is being made, a line can be in both kinds of files. A
 * reader takes the small file where there is one, and the month's file where the
 * small one is gone. `bot-signals-keep.ts` removes a small file only once the
 * month's file was read back and holds the same bytes, so a reader is right at
 * every step.
 */
import { Readable } from "node:stream"
import { setImmediate as nextTurn } from "node:timers/promises"
import { createGunzip } from "node:zlib"

import type { DocumentStore } from "./blob"
import { type BotOwner, botFolder } from "./bot-owner"

/** Lines in one small file. */
export const SEGMENT = 200

/** Files of the log that are read side by side. One after another, a log of some years would take many minutes. */
export const FILES_AT_ONCE = 20
/** The same where the end of the log is not known: some of these reads find nothing. */
const FILES_AHEAD = 4
/** How often the log is listed again when a file that was listed is gone, before the line counts as missing. */
const LOOKS = 2

export const signalsOf = (owner: BotOwner): string =>
  `${botFolder(owner)}signals/`

/** The number of the first line in the file that holds line `seq`. */
export const firstOf = (seq: number): number =>
  Math.floor((seq - 1) / SEGMENT) * SEGMENT + 1

const padded = (seq: number): string => String(seq).padStart(10, "0")

export const nameOf = (owner: BotOwner, first: number): string =>
  `${signalsOf(owner)}${padded(first)}.jsonl`

/** One file with the lines of a past month. */
export interface MonthFile {
  name: string
  /** The month in UTC, as in `2026-12`. */
  month: string
  /** The number of its first line and of its last one. */
  from: number
  to: number
}

export const monthFile = (
  owner: BotOwner,
  { month, from, to }: Omit<MonthFile, "name">
): MonthFile => ({
  name: `${signalsOf(owner)}months/${month}-${padded(from)}-${padded(to)}.jsonl.gz`,
  month,
  from,
  to,
})

/** What the store lists. */
export interface LogFiles {
  /** The first lines of the small files, in order. */
  small: number[]
  /** In order of their lines. */
  months: MonthFile[]
}

export async function listLog(
  store: DocumentStore,
  owner: BotOwner
): Promise<LogFiles> {
  const folder = signalsOf(owner)
  const files: LogFiles = { small: [], months: [] }
  let next: string | null = null
  do {
    const page = await store.list(folder, next)
    for (const { name } of page.documents) {
      const rest = name.slice(folder.length)
      const small = /^(\d+)\.jsonl$/.exec(rest)
      const month = /^months\/(\d{4}-\d{2})-(\d{10})-(\d{10})\.jsonl\.gz$/.exec(
        rest
      )
      const from = Number(small?.[1] ?? month?.[2])
      const to = Number(month?.[3])
      if (small && nameOf(owner, firstOf(from)) === name) files.small.push(from)
      else if (
        month?.[1] !== undefined &&
        from === firstOf(from) &&
        to > from &&
        to % SEGMENT === 0
      )
        files.months.push({ name, month: month[1], from, to })
    }
    next = page.next
  } while (next !== null)
  files.small.sort((a, b) => a - b)
  files.months.sort((a, b) => a.from - b.from)
  return files
}

/** One small file by the number of its first line, or null when it is not there. */
export interface SmallFile {
  first: number
  body: Uint8Array | null
}

export const readFiles = (
  store: DocumentStore,
  owner: BotOwner,
  firsts: readonly number[]
): Promise<SmallFile[]> =>
  Promise.all(
    firsts.map(async (first) => ({
      first,
      body: (await store.read(nameOf(owner, first)))?.body ?? null,
    }))
  )

/** Lets everything else that waits in the process go first. The bot trades while it reads its log, and 20 files at a stretch would hold it up for a tenth of a second. */
export const breathe = (): Promise<void> => nextTurn()

/** The lines of one file as they are. A damaged one is null. */
export function linesOf(body: Uint8Array): unknown[] {
  const text = new TextDecoder().decode(body)
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line): unknown => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    })
}

const NEW_LINE = 10

/**
 * Takes a month's file apart again: the bytes of one small file after the other.
 * It does so while it unpacks, because a month is large. What is left after the
 * last full one comes last. Throws when the file is cut off or damaged.
 */
export async function* smallFilesIn(
  packed: Uint8Array
): AsyncGenerator<Uint8Array, void, undefined> {
  const unpacked = Readable.from([Buffer.from(packed)]).pipe(createGunzip())
  let parts: Uint8Array[] = []
  let lines = 0
  for await (const chunk of unpacked as AsyncIterable<Buffer>) {
    let start = 0
    for (
      let end = chunk.indexOf(NEW_LINE);
      end >= 0;
      end = chunk.indexOf(NEW_LINE, end + 1)
    ) {
      lines += 1
      if (lines < SEGMENT) continue
      yield Buffer.concat([...parts, chunk.subarray(start, end + 1)])
      parts = []
      lines = 0
      start = end + 1
    }
    if (start < chunk.length) parts.push(chunk.subarray(start))
  }
  if (parts.length > 0) yield Buffer.concat(parts)
}

/** Some lines that follow each other, as they are in the store. */
export interface Piece {
  /** The number that the first of them has by its place. */
  first: number
  lines: unknown[]
  /** Why the line `first` cannot be read, although there is a file for it. Then there are no lines. */
  problem: string | null
}

export interface Reading {
  /** The lines from here on. The first piece can begin earlier: pieces are whole files. */
  from: number
  /** No line after this one is asked for. */
  to?: number
  /**
   * `list` looks everything up in the store's list, so that a missing file does
   * not hide the ones after it. `name` asks for the files by their names and
   * lists only when one is missing where one should be: the list grows with
   * every day.
   */
  by: "list" | "name"
  /** The log goes on to this line at least. */
  end?: number
}

/**
 * The lines of the log in order. A line that no file holds is left out: the next
 * piece then begins later. Only a line that is missing after the log was listed
 * again is left out, because a small file can go while its month's file is made.
 */
export async function* readPieces(
  store: DocumentStore,
  owner: BotOwner,
  { from, to = Number.MAX_SAFE_INTEGER, by, end = 0 }: Reading
): AsyncGenerator<Piece, void, undefined> {
  let at = firstOf(Math.max(1, from))
  let files = by === "list" ? await listLog(store, owner) : null
  /** Month's files that cannot be read any further, and why. */
  const damaged = new Map<string, string>()
  let looks = 0
  /** Lists the log again. False when that was done already and changed nothing. */
  const looksAgain = async (): Promise<boolean> => {
    if (looks >= LOOKS) return false
    looks += 1
    files = await listLog(store, owner)
    return true
  }
  const pieceOf = (lines: unknown[]): Piece => {
    const piece = { first: at, lines, problem: null }
    at += SEGMENT
    looks = 0
    return piece
  }

  /** Whether the last file was a full one. The one that the bot writes in is not. */
  let wasFull = true
  while (files === null) {
    if (at > to) return
    const firsts: number[] = []
    for (let n = at; firsts.length < FILES_AHEAD && n <= to; n += SEGMENT)
      firsts.push(n)
    let isMissing = false
    for (const { body } of await readFiles(store, owner, firsts)) {
      if (body === null) {
        isMissing = true
        break
      }
      const lines = linesOf(body)
      wasFull = lines.length >= SEGMENT
      yield pieceOf(lines)
    }
    if (!isMissing) continue
    if (!wasFull && at > end) return
    files = await listLog(store, owner)
  }

  while (at <= to) {
    const { small, months }: LogFiles = files
    const here = new Set(small)
    const firsts: number[] = []
    for (
      let n = at;
      firsts.length < FILES_AT_ONCE && n <= to && here.has(n);
      n += SEGMENT
    )
      firsts.push(n)
    if (firsts.length > 0) {
      for (const { first, body } of await readFiles(store, owner, firsts)) {
        if (body !== null) {
          yield pieceOf(linesOf(body))
          continue
        }
        if (!(await looksAgain()))
          files = { ...files, small: small.filter((n) => n !== first) }
        break
      }
      continue
    }

    const month = months.find((one) => one.from <= at && at <= one.to)
    if (month && !damaged.has(month.name)) {
      const found = await store.read(month.name)
      if (found === null) {
        if (!(await looksAgain()))
          files = { ...files, months: months.filter((one) => one !== month) }
        continue
      }
      let first = month.from
      try {
        for await (const body of smallFilesIn(found.body)) {
          const lines = linesOf(body)
          if (first > month.to || lines.length !== SEGMENT)
            throw new Error("It holds other lines than its name says.")
          if (first === at) yield pieceOf(lines)
          first += SEGMENT
          if (at > to) return
        }
        if (first <= month.to) throw new Error("It ends too early.")
      } catch {
        // The small files stand in for it as far as they are there.
        damaged.set(
          month.name,
          `The file ${month.name} is cut off or damaged, so the log cannot be read from line ${at} on.`
        )
      }
      continue
    }

    const later = [
      ...small.filter((n) => n > at),
      ...months.map((one) => one.from).filter((n) => n > at),
    ]
    // The end of the log, as far as anybody knows.
    if (!month && later.length === 0 && at > end) return
    if (await looksAgain()) continue
    if (month) {
      yield {
        first: at,
        lines: [],
        problem: damaged.get(month.name) ?? null,
      }
      later.push(month.to + 1)
    }
    if (later.length === 0) return
    at = Math.min(...later)
  }
}
