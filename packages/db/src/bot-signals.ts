/**
 * The signal log: what the bot decided, written down before it could know how
 * the window ended.
 *
 * Every line carries the hash of the line before it, so the lines form a chain.
 * Change one, take one out or swap two, and the chain no longer adds up. The
 * end of the chain (how many lines, and the hash of the last) is also kept in
 * the bot's state and shown in its status, so that cutting lines off the end is
 * found as well.
 *
 * The hash is SHA-256. It proves that the log was not changed by accident or by
 * a careless hand. It is not a signature: whoever can write to the store and
 * rewrites every line after the one they changed, and the bot's state with it,
 * leaves a chain that adds up. To guard against that, keep the end of the chain
 * somewhere else from time to time. `docs/bot.md` says how.
 *
 * The lines are kept in files of `SEGMENT` lines each,
 * `bot/<owner>/signals/<number of the first line>.jsonl`, one line of JSON per
 * signal line. The bot only ever adds lines at the end.
 */
import { createHash } from "node:crypto"

import {
  type BotRule,
  type SeenBook,
  type SeenQuote,
  SIGNAL_GENESIS,
  type SignalEntry,
  type SignalHead,
  type SignalLine,
  signalText,
} from "@ktrader/core"
import { isLegId } from "@ktrader/core/plan-legs"

import type { DocumentStore } from "./blob"
import {
  isChecksum,
  isHash,
  isLimits,
  isMode,
  isOrderStatus,
  isPlanMarket,
  isStopReason,
} from "./bot"
import {
  byKind,
  type Check,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isOdds,
  isPrice,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "./check"
import { type BotOwner, botFolder } from "./bot-owner"
import { chunks } from "./rows"

/** Lines in one file. */
export const SEGMENT = 200

export const hashOfSignal = (
  seq: number,
  prev: string,
  line: SignalLine
): string =>
  createHash("sha256")
    .update(signalText(seq, prev, line))
    .digest("hex")

/** The line that comes after `head`, with its place in the chain. */
export function chainSignal(head: SignalHead, line: SignalLine): SignalEntry {
  const seq = head.seq + 1
  return {
    seq,
    prev: head.hash,
    hash: hashOfSignal(seq, head.hash, line),
    line,
  }
}

export const NO_SIGNALS: SignalHead = { seq: 0, hash: SIGNAL_GENESIS }

/* Checks of what comes back from the store */

const isQuote = shape<SeenQuote>({
  ts: isMoment,
  bid: orNull(isPrice),
  bidQty: isInteger,
  ask: orNull(isPrice),
  askQty: isInteger,
})

const isLevels: Check<[number, number][]> = (
  value
): value is [number, number][] =>
  Array.isArray(value) &&
  value.every(
    (level) =>
      Array.isArray(level) &&
      level.length === 2 &&
      isPrice(level[0]) &&
      isInteger(level[1])
  )

const isBook = shape<SeenBook>({ ts: isMoment, bids: isLevels, asks: isLevels })

const isSent = shape<
  NonNullable<Extract<SignalLine, { kind: "signal" }>["order"]>
>({
  clientId: isId,
  book: oneOf({ bid: true, ask: true }),
  price: isPrice,
  qty: isCount,
  expiresTs: orNull(isMoment),
})

export const isSignalLine = byKind<SignalLine>({
  run: {
    ts: isMoment,
    runId: isId,
    mode: isMode,
    rule: shape<BotRule>({ checksum: isChecksum, counted: isBoolean }),
    limits: isLimits,
    legs: orMissing(
      listOf(
        shape({
          id: isLegId,
          checksum: isChecksum,
          markets: listOf(isPlanMarket),
        })
      )
    ),
  },
  limits: { ts: isMoment, runId: isId, limits: isLimits },
  signal: {
    ts: isMoment,
    runId: isId,
    leg: orMissing(isLegId),
    ticker: isId,
    closeTs: isMoment,
    side: oneOf({ yes: true, no: true }),
    reason: isText,
    quote: isQuote,
    book: orNull(isBook),
    model: orNull(isOdds),
    blended: orNull(isOdds),
    index: orNull(isNumber),
    order: orNull(isSent),
    refused: orNull(isText),
  },
  fill: {
    ts: isMoment,
    signal: isCount,
    clientId: isId,
    price: isPrice,
    qty: isCount,
    fee: isInteger,
    maker: isBoolean,
    fillTs: isMoment,
  },
  order: {
    ts: isMoment,
    signal: isCount,
    clientId: isId,
    status: isOrderStatus,
    filledQty: isCount,
    error: orNull(isText),
  },
  quote: {
    ts: isMoment,
    signal: isCount,
    ticker: isId,
    afterMs: (value): value is 60_000 | 180_000 | 300_000 =>
      value === 60_000 || value === 180_000 || value === 300_000,
    quote: orNull(isQuote),
    why: orNull(isText),
  },
  stop: {
    ts: isMoment,
    runId: isId,
    reason: isStopReason,
    note: isText,
  },
})

export const isSignalEntry = shape<SignalEntry>({
  seq: isCount,
  prev: isHash,
  hash: isHash,
  line: isSignalLine,
})

/* The check of the chain */

export interface SignalCheck {
  ok: boolean
  /** Lines that were looked at. */
  count: number
  /** The end of the chain as the lines give it. */
  head: SignalHead
  /** The number of the first line that is wrong. Null when all is well, or when lines are missing at the end. */
  at: number | null
  /** One sentence that says what is wrong. Null when all is well. */
  problem: string | null
}

/**
 * Proves the chain: the lines are numbered from 1 without a gap, each names the
 * hash of the one before, each hash is the hash of its line, and no signal is
 * dated at or after the close of its window. With `expected` the chain also has
 * to end where the bot says it ends.
 *
 * `lines` are the lines as they were read: anything that is not a line counts
 * as a damaged one.
 */
export function checkSignals(
  lines: readonly unknown[],
  expected: SignalHead | null = null
): SignalCheck {
  let head = NO_SIGNALS
  /** The hash of the line that the bot calls its last one, once that line has gone by. */
  let atExpected: string | null = expected?.seq === 0 ? SIGNAL_GENESIS : null
  const failed = (at: number | null, problem: string): SignalCheck => ({
    ok: false,
    count: lines.length,
    head,
    at,
    problem,
  })
  for (const entry of lines) {
    const seq = head.seq + 1
    if (!isSignalEntry(entry))
      return failed(seq, `Line ${seq} is damaged: it is not a signal line.`)
    if (entry.seq !== seq)
      return failed(
        seq,
        entry.seq > seq
          ? `Line ${seq} is missing: line ${entry.seq} comes in its place.`
          : `Line ${entry.seq} comes where line ${seq} should be: the lines are out of order.`
      )
    if (entry.prev !== head.hash)
      return failed(
        seq,
        `Line ${seq} does not follow the line before it: that line was changed, removed or moved.`
      )
    if (entry.hash !== hashOfSignal(seq, entry.prev, entry.line))
      return failed(seq, `Line ${seq} was changed after it was written.`)
    const { line } = entry
    if (line.kind === "signal" && line.ts >= line.closeTs)
      return failed(
        seq,
        `Line ${seq} is a signal dated after its window closed.`
      )
    head = { seq, hash: entry.hash }
    if (seq === expected?.seq) atExpected = entry.hash
  }
  if (expected && expected.seq > head.seq)
    return failed(
      null,
      `The log ends at line ${head.seq}, but the bot has written ${expected.seq}: lines are missing at the end.`
    )
  if (expected && expected.hash !== atExpected)
    return failed(
      expected.seq,
      `Line ${expected.seq} is not the one the bot wrote last: the log was rewritten.`
    )
  return { ok: true, count: lines.length, head, at: null, problem: null }
}

/* Reading and writing */

const signalsOf = (owner: BotOwner): string => `${botFolder(owner)}signals/`

const firstOf = (seq: number): number =>
  Math.floor((seq - 1) / SEGMENT) * SEGMENT + 1

const nameOf = (owner: BotOwner, first: number): string =>
  `${signalsOf(owner)}${String(first).padStart(10, "0")}.jsonl`

/** The lines of one file as they are, damaged ones included. */
function linesOf(body: Uint8Array): unknown[] {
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

const textOf = (entries: readonly SignalEntry[]): string =>
  entries.map((entry) => `${JSON.stringify(entry)}\n`).join("")

/** One file of the log. What is there has to be the chain so far, or nothing may be added to it. */
async function readSegment(
  store: DocumentStore,
  name: string,
  first: number
): Promise<{ etag: string | null; kept: SignalEntry[] }> {
  const found = await store.read(name)
  const kept = (found ? linesOf(found.body) : []).map((line, index) => {
    if (!isSignalEntry(line) || line.seq !== first + index)
      throw new SignalConflict(first + index)
    return line
  })
  return { etag: found ? found.etag : null, kept }
}

/** Thrown when the log holds something else where a line should go: another process wrote, or the log was changed. */
export class SignalConflict extends Error {
  constructor(seq: number) {
    super(
      `The signal log already has another line ${seq}. Another process wrote to it, or it was changed. The bot stops: check the log before you start it again.`
    )
    this.name = "SignalConflict"
  }
}

/** The last file of the log as its only writer left it. Hand the same one in each time: it saves reading the file before every line. */
export interface LogTail {
  last: { name: string; etag: string; kept: readonly SignalEntry[] } | null
}

/**
 * Adds lines at the end of the log. `entries` follow each other without a gap.
 * Safe to repeat: a line that is there already is left alone, so after a crash
 * the same lines can be handed in again. A different line under the same number
 * throws `SignalConflict`, and so does a gap before the first one.
 *
 * What `tail` remembers is only used for a write on the condition that the file
 * is still that version. When it is not, the file is read again and checked.
 */
export async function appendSignals(
  store: DocumentStore,
  owner: BotOwner,
  entries: readonly SignalEntry[],
  tail: LogTail = { last: null }
): Promise<void> {
  const firsts = [...new Set(entries.map(({ seq }) => firstOf(seq)))]
  for (const first of firsts) {
    const mine = entries.filter(({ seq }) => firstOf(seq) === first)
    const name = nameOf(owner, first)
    for (let attempt = 1; ; attempt++) {
      const known = tail.last?.name === name ? tail.last : null
      // Whatever goes wrong from here on, the next try reads the file.
      tail.last = null
      const { etag, kept } = known ?? (await readSegment(store, name, first))
      const added: SignalEntry[] = []
      for (const entry of mine) {
        const same = kept[entry.seq - first]
        if (same) {
          if (same.hash !== entry.hash) throw new SignalConflict(entry.seq)
          continue
        }
        const before = [...kept, ...added].at(-1)
        const follows = before
          ? before.seq + 1 === entry.seq && before.hash === entry.prev
          : entry.seq === first
        if (!follows) throw new SignalConflict(entry.seq)
        added.push(entry)
      }
      if (added.length === 0) break
      const lines = [...kept, ...added]
      const saved = await store.compareAndSwap(name, textOf(lines), etag)
      if (saved !== null) {
        tail.last = { name, etag: saved, kept: lines }
        break
      }
      // Somebody wrote in between. That can be this very write, after a lost answer: look again.
      if (attempt >= 5) throw new SignalConflict(mine[0]?.seq ?? first)
    }
  }
}

/** Files of the log that are read side by side. One after another, a log of some years would take many minutes. */
const FILES_AT_ONCE = 20
/** The same where the end of the log is not known: some of these reads find nothing. */
const FILES_AHEAD = 4

/** One file of the log by the number of its first line, or null when it is not there. */
interface SignalFile {
  first: number
  body: Uint8Array | null
}

/** Every file from the one with line `from` to the one with line `to`. Stops at the first one that is missing. */
async function readFrom(
  store: DocumentStore,
  owner: BotOwner,
  from: number,
  to: number
): Promise<SignalFile[]> {
  const files: SignalFile[] = []
  for (let first = firstOf(from); first <= to;) {
    const some: number[] = []
    for (; some.length < FILES_AHEAD && first <= to; first += SEGMENT)
      some.push(first)
    const found = await readFiles(store, owner, some)
    files.push(...found)
    if (found.some(({ body }) => body === null)) break
  }
  const end = files.findIndex(({ body }) => body === null)
  return end < 0 ? files : files.slice(0, end)
}

const readFiles = (
  store: DocumentStore,
  owner: BotOwner,
  firsts: readonly number[]
): Promise<SignalFile[]> =>
  Promise.all(
    firsts.map(async (first) => ({
      first,
      body: (await store.read(nameOf(owner, first)))?.body ?? null,
    }))
  )

/** Every file there is, also behind a hole. */
async function readAll(
  store: DocumentStore,
  owner: BotOwner
): Promise<SignalFile[]> {
  const firsts: number[] = []
  let next: string | null = null
  do {
    const page = await store.list(signalsOf(owner), next)
    for (const { name } of page.documents) {
      const first = Number(
        name.slice(signalsOf(owner).length, -".jsonl".length)
      )
      if (Number.isInteger(first)) firsts.push(first)
    }
    next = page.next
  } while (next !== null)
  firsts.sort((a, b) => a - b)
  const files: SignalFile[] = []
  for (const some of chunks(firsts, FILES_AT_ONCE))
    files.push(...(await readFiles(store, owner, some)))
  return files
}

/**
 * The lines from number `from` to number `to`, both included, as they are in
 * the store. Damaged lines come back as they are, for `checkSignals` to find.
 *
 * All of them are looked up in the store's list, so that a missing file does not
 * hide the ones after it. A part is read by the names of its files: the list grows
 * with every day, and the Bot page asks for the newest lines each time.
 */
export async function readSignalLines(
  store: DocumentStore,
  owner: BotOwner,
  from = 1,
  to = Number.MAX_SAFE_INTEGER
): Promise<unknown[]> {
  const isWhole = from <= 1 && to === Number.MAX_SAFE_INTEGER
  const files = isWhole
    ? await readAll(store, owner)
    : await readFrom(store, owner, Math.max(1, from), to)
  return files.flatMap(({ first, body }) =>
    // A line is where its number says, whatever the line itself claims.
    body === null
      ? []
      : linesOf(body).filter(
          (_, index) => first + index >= from && first + index <= to
        )
  )
}

/** The lines that are sound, for showing them. Use `checkSignalLog` to know whether they are all there. */
export async function readSignals(
  store: DocumentStore,
  owner: BotOwner,
  from = 1,
  to = Number.MAX_SAFE_INTEGER
): Promise<SignalEntry[]> {
  const lines = await readSignalLines(store, owner, from, to)
  return lines.filter(isSignalEntry)
}

/**
 * Reads the whole log and proves its chain. Pass the end of the chain from the
 * bot's status (`signals`), so that lines cut off the end are found too.
 */
export async function checkSignalLog(
  store: DocumentStore,
  owner: BotOwner,
  expected: SignalHead | null = null
): Promise<SignalCheck> {
  return checkSignals(await readSignalLines(store, owner), expected)
}
