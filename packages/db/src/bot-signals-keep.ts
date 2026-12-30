/**
 * Keeps the signal log small enough to be checked for years. The bot does this
 * from time to time, next to its trading:
 *
 * 1. It checks the log from the newest checkpoint on, which leaves a new one.
 * 2. It joins the small files of each month that is over into one compressed file.
 *
 * A line is never lost or changed, wherever this stops:
 *
 * - The month's file is written first, and only where there is none.
 * - Then it is read back. Every line is proven again, and the bytes of each small
 *   file are compared with it.
 * - Only then the small files are removed.
 *
 * The next run looks for a month's file whose small files are still there, and
 * goes on from the second step. In between a reader finds each line in one file
 * at least, and the same line in both: see `bot-signals-files.ts`.
 *
 * Only one process may do this at a time: the one that holds the bot's lease.
 */
import { Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { pipeline } from "node:stream/promises"
import { createGzip } from "node:zlib"

import type { SignalHead } from "@ktrader/core"

import type { DocumentStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import {
  type ChainProof,
  type CheckOptions,
  checkSignalLog,
  isSignalEntry,
  proveChain,
  type SignalLogCheck,
  SignalWorkStopped,
} from "./bot-signals"
import {
  breathe,
  FILES_AT_ONCE,
  linesOf,
  listLog,
  type LogFiles,
  type MonthFile,
  monthFile,
  nameOf,
  readFiles,
  SEGMENT,
  smallFilesIn,
} from "./bot-signals-files"
import { chunks } from "./rows"

/** How much goes into a month's file, and what stays out of it. */
export interface Sizes {
  /**
   * The newest small files that are never joined. The Bot page shows their lines,
   * and the newest checkpoint is in one of them, so neither needs a month's file.
   */
  kept: number
  /**
   * Small files in one month's file. A month with more of them gets another file:
   * each has to fit into memory, and into the ten seconds that the store has for
   * one request.
   */
  most: number
}

const SIZES: Sizes = { kept: 40, most: 1_250 }

export interface LogKept {
  check: SignalLogCheck
  /** The month's files whose small files were removed. */
  joined: MonthFile[]
  /** What was left as it is, and why. One sentence each. */
  problems: string[]
}

/** `head` is the end of the log as the bot knows it. All of it has to be in the store. */
export async function keepSignalLog(
  store: DocumentStore,
  owner: BotOwner,
  head: SignalHead,
  now: number,
  goesOn: NonNullable<CheckOptions["goesOn"]> = () => true,
  sizes: Sizes = SIZES
): Promise<LogKept> {
  const check = await checkSignalLog(store, owner, head, { goesOn })
  return { check, ...(await joinMonths(store, owner, now, goesOn, sizes)) }
}

/** Joins the small files of every month that is over. */
export async function joinMonths(
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  goesOn: () => boolean = () => true,
  sizes: Sizes = SIZES
): Promise<Omit<LogKept, "check">> {
  const joined: MonthFile[] = []
  const problems = new Set<string>()
  /** Names of month's files that this run is done with, one way or the other. */
  const done = new Set<string>()
  const written = new Set<string>()
  /** First lines of small files that cannot be joined. */
  const left = new Set<number>()
  const goOn = (): void => {
    if (!goesOn()) throw new SignalWorkStopped()
  }
  for (;;) {
    goOn()
    // The list has to show a month's file before anything is removed: readers go by the list.
    const files = await listLog(store, owner)
    const open = files.months.find(
      (month) => !done.has(month.name) && smallOf(files, month).length > 0
    )
    if (open) {
      const small = smallOf(files, open)
      const problem = await compare(store, owner, open, small, goOn)
      if (problem === null) {
        goOn()
        await store.remove(small.map((first) => nameOf(owner, first)))
        joined.push(open)
        done.add(open.name)
        continue
      }
      const isWhole = small.length === (open.to - open.from + 1) / SEGMENT
      if (isWhole && !written.has(open.name)) {
        // Every line is still in the small files, so the month's file can be made again.
        const why = await join(store, owner, open, written, goOn)
        if (why === null) continue
        problems.add(why)
      } else problems.add(problem)
      done.add(open.name)
      continue
    }
    const next = await nextMonth(store, owner, files, now, left, sizes, goOn)
    for (const problem of next.problems) problems.add(problem)
    if (next.month === null || written.has(next.month.name))
      return { joined, problems: [...problems] }
    const why = await join(store, owner, next.month, written, goOn)
    if (why === null) continue
    problems.add(why)
    for (let n = next.month.from; n <= next.month.to; n += SEGMENT) left.add(n)
  }
}

const smallOf = ({ small }: LogFiles, { from, to }: MonthFile): number[] =>
  small.filter((first) => first >= from && first <= to)

/** A small file that is not the 200 sound lines it should be. */
class Unsound extends Error {}

/** Takes the small files one by one, in order. Throws `Unsound` for the first that is not whole or does not follow the one before. */
function soundness(from: number): (body: Uint8Array | null) => void {
  let first = from
  let proof: ChainProof | null = null
  return (body) => {
    const lines = body ? linesOf(body) : []
    const [line] = lines
    if (body === null || !isSignalEntry(line))
      throw new Unsound(`Line ${first} is missing or damaged.`)
    proof ??= proveChain(null, { seq: first - 1, hash: line.prev })
    const wrong = proof.add(lines)
    if (wrong) throw new Unsound(wrong.problem ?? `Line ${first} is wrong.`)
    // The joined file is taken apart by its line breaks, so there has to be one after every line and no other.
    const breaks = body.reduce((n, byte) => (byte === 10 ? n + 1 : n), 0)
    if (lines.length !== SEGMENT || breaks !== SEGMENT || body.at(-1) !== 10)
      throw new Unsound(
        `The file with line ${first} does not hold ${SEGMENT} lines.`
      )
    first += SEGMENT
  }
}

/**
 * Writes a month's file from its small files. Says why not, or null. It never
 * takes the place of another version than the one that is there now.
 */
async function join(
  store: DocumentStore,
  owner: BotOwner,
  month: MonthFile,
  written: Set<string>,
  goOn: () => void
): Promise<string | null> {
  const firsts: number[] = []
  for (let n = month.from; n <= month.to; n += SEGMENT) firsts.push(n)
  const bodies = async function* (): AsyncGenerator<Uint8Array> {
    const take = soundness(month.from)
    for (const some of chunks(firsts, FILES_AT_ONCE)) {
      goOn()
      for (const { body } of await readFiles(store, owner, some)) {
        await breathe()
        take(body)
        if (body) yield body
      }
    }
  }
  const before = await store.read(month.name)
  let packed: Uint8Array
  try {
    packed = await pipeline(
      Readable.from(bodies()),
      createGzip(),
      (source: AsyncIterable<Uint8Array>) => buffer(source)
    )
  } catch (error) {
    if (error instanceof Unsound) return notJoined(month, error.message)
    throw error
  }
  goOn()
  written.add(month.name)
  // Null when a write before this one arrived after all. What is there is read back in any case.
  await store.compareAndSwap(month.name, packed, before?.etag ?? null)
  return null
}

const notJoined = ({ from, to, month }: MonthFile, why: string): string =>
  `The files with the lines ${from} to ${to} of ${month} were not joined and stay as they are. ${why}`

/**
 * Reads a month's file back: every line has to be sound, all of them have to be
 * there, and the small files have to hold the same bytes. Says what is wrong, or
 * null.
 */
async function compare(
  store: DocumentStore,
  owner: BotOwner,
  month: MonthFile,
  small: readonly number[],
  goOn: () => void
): Promise<string | null> {
  const wrong = (why: string): string =>
    `The file ${month.name} is not right, so no small file was removed. ${why}`
  const found = await store.read(month.name)
  if (found === null) return wrong("It is not there.")
  const wanted = new Set(small)
  const take = soundness(month.from)
  let first = month.from
  let waiting: { first: number; body: Uint8Array }[] = []
  const isSame = async (): Promise<boolean> => {
    goOn()
    const files = await readFiles(
      store,
      owner,
      waiting.map((one) => one.first)
    )
    // One that is gone by now was removed by a run before this one, after it had compared it.
    const isEqual = files.every(
      ({ body }, index) =>
        body === null ||
        Buffer.compare(body, waiting[index]?.body ?? body) === 0
    )
    waiting = []
    return isEqual
  }
  const differs = "It holds other lines than the small files."
  const unpacked = smallFilesIn(found.body)
  for (;;) {
    let body: Uint8Array
    try {
      const next = await unpacked.next()
      if (next.done) break
      body = next.value
      await breathe()
      take(body)
    } catch (error) {
      return wrong(
        error instanceof Unsound ? error.message : "It is cut off or damaged."
      )
    }
    if (wanted.has(first)) waiting.push({ first, body })
    first += SEGMENT
    if (waiting.length === FILES_AT_ONCE && !(await isSame()))
      return wrong(differs)
  }
  if (!(await isSame())) return wrong(differs)
  return first === month.to + 1
    ? null
    : wrong("It holds another number of lines than its name says.")
}

/** The month in UTC in which the last line of a file was written, or null when that line is damaged. */
function monthOf(body: Uint8Array | null): string | null {
  const last = body ? linesOf(body).at(-1) : null
  return isSignalEntry(last) ? monthAt(last.line.ts) : null
}

const monthAt = (ts: number): string => new Date(ts).toISOString().slice(0, 7)

/**
 * The oldest small files of one month that can be joined now: the month is over,
 * and a file of another month follows, so that no more lines come to it.
 */
async function nextMonth(
  store: DocumentStore,
  owner: BotOwner,
  { small, months }: LogFiles,
  now: number,
  left: ReadonlySet<number>,
  { kept, most }: Sizes,
  goOn: () => void
): Promise<{ month: MonthFile | null; problems: string[] }> {
  const problems: string[] = []
  const none = { month: null, problems }
  const firstKept = small.at(-kept)
  if (small.length <= kept || firstKept === undefined) return none
  const isJoined = (seq: number): boolean =>
    months.some(({ from, to }) => from <= seq && seq <= to)
  const free = small.filter((first) => !isJoined(first) && !left.has(first))
  type Group = Omit<MonthFile, "name">
  let group: Group | null = null
  const ready = (month: Group) => ({ month: monthFile(owner, month), problems })
  for (const some of chunks(free, FILES_AT_ONCE)) {
    goOn()
    for (const { first, body } of await readFiles(store, owner, some)) {
      await breathe()
      const month = monthOf(body)
      if (group && first !== group.to + 1) {
        const next = group.to + 1
        if (isJoined(next) || left.has(next)) return ready(group)
        problems.push(
          notJoined(monthFile(owner, group), `Line ${next} is missing.`)
        )
        group = null
      }
      if (month === null) {
        problems.push(
          `The file with line ${first} was not joined and stays as it is. Its last line is damaged.`
        )
        if (group) return ready(group)
        continue
      }
      if (group && group.month !== month) return ready(group)
      if (first >= firstKept || month >= monthAt(now)) return none
      const from: number = group?.from ?? first
      group = { month, from, to: first + SEGMENT - 1 }
      if (group.to - from + 1 === most * SEGMENT) return ready(group)
    }
  }
  return none
}
