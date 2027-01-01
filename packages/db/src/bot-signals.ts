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
 * signal line. The bot only ever adds lines at the end. The files of a past month
 * are joined into one later: `bot-signals-files.ts` knows all files and reads the
 * lines in order, and `bot-signals-keep.ts` joins them.
 *
 * A check of the whole log takes longer every day. So a check that passed leaves
 * checkpoints behind, and the next one begins at the newest of them.
 */
import { createHash } from "node:crypto"

import {
  type BotRule,
  type OrderLineTimes,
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
import type { BotOwner } from "./bot-owner"
import {
  breathe,
  firstOf,
  linesOf,
  nameOf,
  type Reading,
  readPieces,
  SEGMENT,
  signalsOf,
} from "./bot-signals-files"

export { SEGMENT }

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

/**
 * Hundredths of a contract, as far as counting is exact, like the order itself: the bot
 * saves the line before it sends the order, and what cannot be saved is never sent.
 *
 * Before engine 4 this ended at 21,474,836 contracts, so no older bot has written a line
 * with more. A web app or a bot from then calls one damaged. It can meet one only when
 * somebody goes back to it after such an order.
 */
const isQty: Check<number> = (value): value is number =>
  isInteger(value) && value >= 0

const isSent = shape<
  NonNullable<Extract<SignalLine, { kind: "signal" }>["order"]>
>({
  clientId: isId,
  book: oneOf({ bid: true, ask: true }),
  price: isPrice,
  qty: isQty,
  expiresTs: orNull(isMoment),
})

const isOrderTimes = shape<OrderLineTimes>({
  indexTs: orMissing(isMoment),
  indexHeardTs: orMissing(isMoment),
  lookTs: orMissing(isMoment),
  sentTs: isMoment,
  exchangeTs: orMissing(isMoment),
  answeredTs: orMissing(isMoment),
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
    indexDelayMs: orMissing(isInteger),
    minuteAgeMs: orMissing(isInteger),
    nightTs: orMissing(isMoment),
    worth: orMissing(isInteger),
    through: orMissing(isMoment),
    order: orNull(isSent),
    refused: orNull(isText),
  },
  fill: {
    ts: isMoment,
    signal: isCount,
    clientId: isId,
    price: isPrice,
    qty: isQty,
    fee: isInteger,
    maker: isBoolean,
    fillTs: isMoment,
  },
  order: {
    ts: isMoment,
    signal: isCount,
    clientId: isId,
    status: isOrderStatus,
    filledQty: isQty,
    error: orNull(isText),
    times: orMissing(isOrderTimes),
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

/** Proves a chain piece by piece, so that a long log never has to be in memory at once. */
export interface ChainProof {
  /** The end of what was proven so far. */
  readonly head: SignalHead
  /** Takes the next lines. Says what is wrong with them, or null. After a mistake nothing more may be added. */
  add(lines: readonly unknown[]): SignalCheck | null
  /** For lines that cannot be read at all: says so about the next one. */
  fail(problem: string): SignalCheck
  /** There are no more lines. */
  end(): SignalCheck
}

/**
 * The rules of the chain: the lines are numbered without a gap, each names the
 * hash of the one before, each hash is the hash of its line, and no signal is
 * dated at or after the close of its window. With `expected` the chain also has
 * to end where the bot says it ends. It begins after `after`: at line 1 when that
 * is left out.
 *
 * The lines are taken as they were read: anything that is not a line counts as a
 * damaged one.
 */
export function proveChain(
  expected: SignalHead | null = null,
  after: SignalHead = NO_SIGNALS
): ChainProof {
  let head = after
  let count = 0
  /** The hash of the line that the bot calls its last one, once that line has gone by. */
  let atExpected = expected?.seq === after.seq ? after.hash : null
  const failed = (at: number | null, problem: string): SignalCheck => ({
    ok: false,
    count,
    head,
    at,
    problem,
  })
  return {
    get head() {
      return head
    },
    fail: (problem) => failed(head.seq + 1, problem),
    add(lines) {
      count += lines.length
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
      return null
    },
    end() {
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
      return { ok: true, count, head, at: null, problem: null }
    },
  }
}

/** Proves a chain whose lines are all at hand. `proveChain` has the rules. */
export function checkSignals(
  lines: readonly unknown[],
  expected: SignalHead | null = null
): SignalCheck {
  const proof = proveChain(expected)
  return proof.add(lines) ?? proof.end()
}

/* Reading and writing */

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
  const found: unknown[] = []
  for await (const { first, lines } of readPieces(store, owner, {
    from,
    to,
    by: isWhole ? "list" : "name",
  }))
    // A line is where its number says, whatever the line itself claims.
    for (const [index, line] of lines.entries())
      if (first + index >= from && first + index <= to) found.push(line)
  return found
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

/* The check of the log in the store */

/**
 * Lines from one checkpoint to the next: ten files. So a checkpoint is always the
 * last line of a small file.
 */
export const CHECKPOINT_LINES = 10 * SEGMENT
/** The newest ones are kept. */
const CHECKPOINTS_KEPT = 20

/** A line up to which the log was checked. */
export interface Checkpoint extends SignalHead {
  /** The check that wrote it read every line after this one. 0: it began at line 1. Otherwise it began at a checkpoint. */
  since: number
}

interface Checkpoints {
  version: 1
  /** In order. */
  checkpoints: Checkpoint[]
}

const isCheckpoints = shape<Checkpoints>({
  version: (value): value is 1 => value === 1,
  checkpoints: listOf(
    shape<Checkpoint>({
      seq: (value): value is number =>
        isCount(value) && value > 0 && value % CHECKPOINT_LINES === 0,
      hash: isHash,
      since: isCount,
    })
  ),
})

export const checkpointsOf = (owner: BotOwner): string =>
  `${signalsOf(owner)}checkpoints.json`

/** What a check of the log in the store found. */
export interface SignalLogCheck extends SignalCheck {
  /** The number of the checkpoint that the check began at. Every line after it was read. Null when it began at line 1. */
  checkpoint: number | null
  /** What else was not as it should be, one sentence each. The check knew what to do about it. */
  notes: string[]
}

export interface CheckOptions {
  /** Read every line from the first one on, whatever the checkpoints say. */
  all?: boolean
  /** Asked before each file. False ends the work with `SignalWorkStopped`. */
  goesOn?: () => boolean
}

/** Thrown when `goesOn` said no. Nothing is half done. */
export class SignalWorkStopped extends Error {
  constructor() {
    super("The work on the signal log was stopped before its end.")
    this.name = "SignalWorkStopped"
  }
}

/**
 * Reads the log and proves its chain. Pass the end of the chain from the bot's
 * status (`signals`), so that lines cut off the end are found too.
 *
 * It begins at the newest checkpoint, which a check before it has left behind, and
 * reads every line after it. A line that was changed before the checkpoint is
 * found only by a check of everything: `all`. A checkpoint that does not fit the
 * lines around it proves nothing. Then everything is read, and `notes` says so.
 *
 * A check that passed leaves new checkpoints.
 */
export async function checkSignalLog(
  store: DocumentStore,
  owner: BotOwner,
  expected: SignalHead | null = null,
  { all = false, goesOn = () => true }: CheckOptions = {}
): Promise<SignalLogCheck> {
  const notes: string[] = []
  const { etag, known } = await readCheckpoints(store, owner, notes)
  // The bot's status can be a moment older than the newest checkpoint.
  const start = all
    ? undefined
    : known.findLast(({ seq }) => expected === null || seq <= expected.seq)
  const run: CheckRun = { store, owner, expected, goesOn }
  let result = start ? await checkFrom(run, start) : null
  if (start && result === null)
    notes.push(
      `The checkpoint at line ${start.seq} does not fit the log, so the check read every line from the first one on.`
    )
  const checkpoint = result && start ? start.seq : null
  result ??= await checkFrom(run, null)
  // Without a checkpoint there is nothing that could not fit.
  if (result === null) throw new Error("The signal log could not be checked.")
  const { check, passed } = result
  if (check.ok) {
    const hashes = new Map(passed.map(({ seq, hash }) => [seq, hash]))
    for (const { seq, hash } of known)
      if (seq !== start?.seq && (hashes.get(seq) ?? hash) !== hash)
        notes.push(
          `The checkpoint at line ${seq} does not fit the log. A new one takes its place.`
        )
    const newest = known.at(-1)?.seq ?? 0
    if (checkpoint === null && newest > check.head.seq)
      notes.push(
        `There is a checkpoint at line ${newest}, but the log ends at line ${check.head.seq}. Lines are missing at the end, or the checkpoint is from another log. It is removed.`
      )
    const kept =
      checkpoint === null ? [] : known.filter(({ seq }) => !hashes.has(seq))
    const next = [...kept, ...passed]
      .sort((a, b) => a.seq - b.seq)
      .slice(-CHECKPOINTS_KEPT)
    const text = JSON.stringify({ version: 1, checkpoints: next })
    if (text !== JSON.stringify({ version: 1, checkpoints: known }))
      // Null when another check was first: its checkpoints are as good. An error costs only the time of the next check.
      await store.compareAndSwap(checkpointsOf(owner), text, etag).catch(() => {
        notes.push(
          "The new checkpoints could not be saved, so the next check has more lines to read."
        )
      })
  }
  return { ...check, checkpoint, notes }
}

async function readCheckpoints(
  store: DocumentStore,
  owner: BotOwner,
  notes: string[]
): Promise<{ etag: string | null; known: Checkpoint[] }> {
  const found = await store.read(checkpointsOf(owner))
  if (found === null) return { etag: null, known: [] }
  const [saved] = linesOf(found.body)
  if (isCheckpoints(saved)) {
    const known = saved.checkpoints
      .map(({ seq, hash, since }) => ({ seq, hash, since }))
      .sort((a, b) => a.seq - b.seq)
    return { etag: found.etag, known }
  }
  notes.push(
    `The checkpoints in ${checkpointsOf(owner)} cannot be read, so the check read every line from the first one on.`
  )
  return { etag: found.etag, known: [] }
}

interface CheckRun {
  store: DocumentStore
  owner: BotOwner
  expected: SignalHead | null
  goesOn: () => boolean
}

/**
 * Reads and proves the lines after a checkpoint, or all of them. Null when the
 * checkpoint does not fit: the file that ends with its line is read as well, and
 * has to add up to its hash.
 */
async function checkFrom(
  { store, owner, expected, goesOn }: CheckRun,
  start: Checkpoint | null
): Promise<{ check: SignalCheck; passed: Checkpoint[] } | null> {
  const reading: Reading = {
    from: start?.seq ?? 1,
    // Without the bot's word for the end, only the list tells of lines behind a hole.
    by: start && expected ? "name" : "list",
    end: expected?.seq,
  }
  let proof = start ? null : proveChain(expected)
  const passed: Checkpoint[] = []
  for await (const { first, lines, problem } of readPieces(
    store,
    owner,
    reading
  )) {
    if (!goesOn()) throw new SignalWorkStopped()
    await breathe()
    if (start && proof === null) {
      const [line] = lines
      if (first !== firstOf(start.seq) || !isSignalEntry(line)) return null
      proof = proveChain(expected, { seq: first - 1, hash: line.prev })
      if (proof.add(lines) !== null) return null
      if (proof.head.seq !== start.seq || proof.head.hash !== start.hash)
        return null
      continue
    }
    if (proof === null) return null
    const wrong = problem === null ? proof.add(lines) : proof.fail(problem)
    if (wrong) return { check: wrong, passed: [] }
    const { seq, hash } = proof.head
    if (lines.length > 0 && seq % CHECKPOINT_LINES === 0) {
      passed.push({ seq, hash, since: start?.seq ?? 0 })
      if (passed.length > CHECKPOINTS_KEPT) passed.shift()
    }
  }
  return proof && { check: proof.end(), passed }
}
