/**
 * The bot's books and its signal log on the machine's own disk first, and in the
 * Blob store right after. Saving them in the Blob store takes a few hundred
 * milliseconds, and an order may only leave once they are saved.
 *
 * `journalStore` is a `DocumentStore` around another one. It treats two kinds of
 * documents of a bot differently: `state.json`, which holds the lease and the
 * books, and the small files of the signal log. Everything else, such as the
 * status, the history of the page and the owner's commands, goes straight to the
 * Blob store, because others read and write it.
 *
 * WHAT IS ON THE DISK. One file for each process that held the lease,
 * `books.<holder>.json`. It is the next version of `state.json`, as it will be
 * copied. Its outbox holds every line of the signal log that the Blob store is not
 * known to have, so one flush saves the books and the log together. The trader's
 * order of events stays: first the state with the new order and its signal line,
 * then the line in the log, then the order. A line whose state is saved is
 * already safe, so adding it to the log needs no second flush.
 *
 * WHAT IS COPIED, AND IN WHICH ORDER. The newest state first, then the lines of the
 * log that it names. States in between may be left out, a line never is. So the
 * Blob store always holds books that somebody could go on with: every line of the
 * log is one that the state there knows, and every line that the state knows is in
 * the log there or in the state's own outbox. Adding a line twice changes nothing.
 *
 * WHO MAY WRITE. The lease stays in the Blob store and is taken there, on the
 * condition that nobody has written since it was read. Every copy renews it, on
 * the same condition.
 *
 * - Held, and confirmed for at least `ROOM_MS` more: a save is done once the disk
 *   has it. The copy follows. Nobody else can take the lease in that time.
 * - Renewed late: with less than `ROOM_MS` left a save waits for the Blob store, as
 *   it does without a journal. When the Blob store does not answer, the save fails
 *   and nothing is sent. `ROOM_MS` is longer than an order can be on its way: Kalshi
 *   takes a request up to 30 seconds after its signature. So no order of this
 *   process arrives after the next one has read the books.
 * - First move: for `FIRST_MOVE_MS` after the books of a bot without a journal were
 *   taken over, every save waits too. The server may put that older version back,
 *   and it reads nothing but the Blob store.
 * - Taken by somebody else: the Blob store refuses the copy and shows another
 *   holder. From then on this process writes nothing there. Its next save answers
 *   as it does after any lost lease, and `mayOpen` is false at once.
 * - Refused, but the store shows this very process: an earlier copy arrived and its
 *   answer got lost. The copying goes on from that version.
 * - Gone from the Blob store: somebody removed the document. This process has the
 *   newest books and writes them back, on the condition that there still are none.
 *
 * A SAVE THAT WAITS counts only once the Blob store has it. Until then this process
 * reads the books as they were, and none of its new lines goes into the log. So a
 * save that failed can be made again, with other lines under the same numbers.
 *
 * A DISK THAT CANNOT BE WRITTEN TO costs speed only. Every save then waits for the
 * Blob store, and it is said once.
 *
 * A save also waits for the Blob store when the run or the order groups change, and
 * when the lease is given up. So whoever comes next knows the ids of every order
 * that can be at the exchange. None of this is between a price and an order: a new
 * run sends its first order one look later.
 *
 * AFTER A CRASH. `journal.seq` in the document goes up with every save, over all
 * processes, and the higher one is the newer one.
 *
 * - Before the disk has the save: the order was not sent. The version before counts.
 * - After it, whether the order left or not, copied or not: the next process on this
 *   disk finds the file of the last holder. That file goes on, under the new lease,
 *   and is written to the Blob store in the same step that takes the lease. The order
 *   is in it without an answer, so the exchange is asked what became of it, and
 *   its id is never used again.
 * - The disk is gone or broken, or its file is older than the copy: the books in the Blob
 *   store count. What was sent after them is not in them, so `recover` is asked to
 *   complete them before the lease is taken. When it cannot, the lease is not taken.
 * - The lease names a later end, but its holder was given up on: the same holds. The
 *   file on this disk counts if it is there, and `recover` is asked if it is not.
 * - The last holder gave the lease up: then the Blob store has everything.
 * - The last holder was a bot without a journal: it wrote to the Blob store only. Its
 *   name is not the one in `journal`, so no file on the disk counts.
 */
import { setTimeout as sleep } from "node:timers/promises"

import type { SignalEntry } from "@ktrader/core"

import type { DocumentStore, StoredDocument } from "./blob"
import { type BotOwner, botFolder } from "./bot-owner"
import {
  appendSignals,
  isSignalEntry,
  type LogTail,
  SignalConflict,
} from "./bot-signals"
import { firstOf, linesOf, SEGMENT } from "./bot-signals-files"
import {
  isAmount,
  isCount,
  isId,
  isMoment,
  listOf,
  orMissing,
  orNull,
  shape,
} from "./check"
import { type JournalFiles, journalFiles } from "./journal-files"

/** How much of the confirmed lease has to be left for a save that does not wait. Kalshi's 30 seconds, and some for clocks that differ. */
export const ROOM_MS = 35_000

/** How long the server may put the version from before back after a move: longer than the 10 minutes that a click lasts. */
export const FIRST_MOVE_MS = 600_000

/** What `recover` may need to know about books that may be incomplete. */
export interface LostJournal {
  owner: BotOwner
  /** When the books were saved. Orders that are not in them were made after this. */
  savedTs: number
  /** Until when the last holder could trade. */
  leaseUntil: number
}

export interface JournalOptions {
  /** The store that everybody shares. */
  remote: DocumentStore
  /** A folder on the machine's own disk. Processes that follow each other share it. */
  folder: string
  now: () => number
  /** A clock that only runs forward, in ms. `performance.now` when left out. */
  monotonic?: () => number
  /**
   * Completes the books of a holder whose disk is not here: takes the text of
   * `state.json` and gives it back with what was sent after it. When it throws,
   * nobody takes the lease, and the next try asks again.
   */
  recover?: (text: string, lost: LostJournal) => Promise<string>
  /** Hears why the books of a bot cannot be copied, and null once they are again. */
  tell?: (owner: BotOwner, problem: string | null) => void
  /** Hears why the disk cannot be written to, and null once it can. */
  tellDisk?: (owner: BotOwner, problem: string | null) => void
  roomMs?: number
  /** Between two tries to copy. */
  retryMs?: number
  /** For tests. */
  files?: JournalFiles
}

export interface JournalStore extends DocumentStore {
  /** Whether the store has confirmed a lease that holds for long enough to send an order that opens a position. */
  mayOpen(owner: BotOwner): boolean
  /** Whether that lease still holds at all. An order that only closes a position needs no more. */
  mayClose(owner: BotOwner): boolean
}

/** Who wrote a version of the books, and which one it is. */
interface Mark {
  holder: string
  seq: number
  savedTs: number
  /** When a journal took over from a bot without one. Missing for books that never had such a bot. */
  since?: number
}

/** The parts of `state.json` that matter here. All others are passed on as they are. */
interface StateText {
  lease: { holder: string; leaseUntil: number }
  run: { id: string } | null
  mode: string
  groups?: string[]
  signalBreak?: object | null
  signals: { head: { seq: number }; outbox: SignalEntry[] }
  journal?: Mark
}

const isStateText = shape<StateText>({
  lease: shape({ holder: isId, leaseUntil: isMoment }),
  run: orNull(shape({ id: isId })),
  mode: isId,
  groups: orMissing(listOf(isId)),
  signalBreak: orMissing(orNull(shape<object>({}))),
  signals: shape({
    head: shape({ seq: isCount }),
    outbox: listOf(isSignalEntry),
  }),
  journal: orMissing(
    shape<Mark>({
      holder: isId,
      seq: isAmount,
      savedTs: isMoment,
      since: orMissing(isMoment),
    })
  ),
})

const toText = (body: string | Uint8Array): string =>
  typeof body === "string" ? body : new TextDecoder().decode(body)
const toBytes = (text: string): Uint8Array => new TextEncoder().encode(text)

function parse(body: string | Uint8Array): StateText | null {
  try {
    const value: unknown = JSON.parse(toText(body))
    return isStateText(value) ? value : null
  } catch {
    return null
  }
}

/** The document as the bot saved it. */
const withoutMark = (state: StateText): string => {
  const { journal: _, ...rest } = state
  return JSON.stringify(rest)
}

/** What a new holder has to know to find every order of this one at the exchange. */
const reachOf = ({ run, mode, groups }: StateText): string =>
  JSON.stringify([run?.id ?? null, mode, groups ?? []])

/** Versions that only this process knows. No store makes such an ETag. */
const LOCAL = "journal:"
const isLocal = (etag: string | null): boolean =>
  etag?.startsWith(LOCAL) === true

const localTag = (seq: number): string => `${LOCAL}${seq}`

const LOST = "Another process has taken the lease."

/** A file of the log as the trader sees it. */
interface Segment {
  first: number
  text: Promise<string>
}

/** A version that counts only once the Blob store has it. */
interface Pending {
  seq: number
  next: string
  until: number
  reach: string
  /** What holds once it counts. */
  apply: () => void
}

/** The lines of the log could not be copied. The state could. */
class LinesNotCopied extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
  }
}

/** Somebody who waits for a copy. */
interface Waiter {
  /** Whether it waits for the state only, so that lines that fail are not its business. */
  isForState: boolean
  isDone: () => boolean
  resolve: (isOurs: boolean) => void
  reject: (error: unknown) => void
}

/** What is known while this process holds the lease of one bot. */
interface Held {
  readonly holder: string
  seq: number
  /** The newest state as the trader wrote it, and as it is on the disk. */
  own: string
  next: string
  until: number
  reach: string
  isBroken: boolean
  /** Lines that the Blob store is not known to have, in order. */
  lines: SignalEntry[]
  /** The newest lines, copied or not. */
  recent: SignalEntry[]
  /** A file of the log that begins after this line is new, so nobody has to ask for it. */
  lastBefore: number
  segment: Segment | null
  /** What the Blob store has. Null when its document vanished: then the next copy makes it again. */
  etag: string | null
  copiedSeq: number
  copiedReach: string
  /** A save that waits for the Blob store. */
  pending: Pending | null
  confirmedUntil: number
  /** The same end on the steady clock. Setting the computer's clock back does not move it. */
  confirmedBy: number
  readonly tail: LogTail
  /** The mark's `since`. */
  readonly since: number | undefined
  /** The Blob store's log holds another line where one of ours should go. */
  conflict: SignalConflict | null
  isCopying: boolean
  isLost: boolean
  waiters: Waiter[]
}

const isBehind = (held: Held): boolean =>
  held.pending !== null ||
  held.seq > held.copiedSeq ||
  (held.conflict === null && held.lines.length > 0)

const DOCUMENT =
  /^(bot\/([^/]+)\/(?:(real)\/|bots\/([^/]+)\/)?)(?:state\.json|signals\/(\d{10})\.jsonl)$/

/** The books of one bot. */
class BotJournal {
  held: Held | null = null
  /** True from a lost lease until the next one. */
  private isLost = false
  /** The highest number seen so far. */
  private seq = 0
  /** The names under which this process has asked for the lease. */
  private readonly names = new Set<string>()
  /** Books that were completed for one version in the Blob store, so that they are not completed twice. */
  private completed: { etag: string; text: string } | null = null
  /** The version in the Blob store that was read last. */
  private seen: { etag: string; state: StateText } | null = null
  private isDiskFailing = false
  private readonly stateName: string
  private readonly logFolder: string
  private readonly files: JournalFiles
  private readonly roomMs: number
  private readonly retryMs: number

  constructor(
    private readonly options: JournalOptions,
    private readonly owner: BotOwner,
    private readonly folder: string
  ) {
    this.stateName = `${folder}state.json`
    this.logFolder = `${folder}signals/`
    this.files = options.files ?? journalFiles(options.folder)
    this.roomMs = options.roomMs ?? ROOM_MS
    this.retryMs = options.retryMs ?? 1_000
  }

  get mayOpen(): boolean {
    return this.held !== null && this.hasRoom(this.held)
  }

  get mayClose(): boolean {
    const { held } = this
    return held !== null && !held.isLost && this.leftOf(held) > 0
  }

  private hasRoom(held: Held): boolean {
    return !held.isLost && this.leftOf(held) >= this.roomMs
  }

  /**
   * How long the confirmed lease still holds, by the clock that says less. The
   * computer's clock can be set back, and the steady one stands still while the
   * computer sleeps.
   */
  private leftOf({ confirmedUntil, confirmedBy }: Held): number {
    const { now, monotonic = () => performance.now() } = this.options
    return Math.min(confirmedUntil - now(), confirmedBy - monotonic())
  }

  /** Both ends of a lease that was asked for at this moment. */
  private endsOf(until: number): Pick<Held, "confirmedUntil" | "confirmedBy"> {
    const { now, monotonic = () => performance.now() } = this.options
    return { confirmedUntil: until, confirmedBy: monotonic() + until - now() }
  }

  /* The state */

  async readState(): Promise<StoredDocument | null> {
    const { held } = this
    if (held) return { body: toBytes(held.own), etag: localTag(held.seq) }
    const found = await this.options.remote.read(this.stateName)
    const state = found && parse(found.body)
    // With no books there is nothing left to have lost, and a new chain begins where the log ends.
    if (!found) this.isLost = false
    // Whoever reads it says what is wrong with it.
    this.seen = found && state ? { etag: found.etag, state } : null
    if (!found || !state) return found
    const text = await this.newest(found.etag, state)
    return { body: toBytes(text), etag: found.etag }
  }

  /** The newest books there are, under the lease as the Blob store has it. */
  private async newest(etag: string, state: StateText): Promise<string> {
    const { journal, lease } = state
    const text = withoutMark(state)
    if (!journal) return text
    this.seq = Math.max(this.seq, journal.seq)
    // A bot without a journal has written since, or everything was copied before the lease was given up.
    if (journal.holder !== lease.holder || lease.leaseUntil === 0) return text
    if (this.completed?.etag === etag) return this.completed.text
    // Not kept: a holder that still runs writes on.
    const local = await this.readFile(lease.holder)
    if (local?.journal && local.journal.seq >= journal.seq) {
      this.seq = Math.max(this.seq, local.journal.seq)
      return withoutMark({ ...local, lease })
    }
    // Its holder may still trade. Whoever gives up on it completes the books then.
    const isOver = lease.leaseUntil <= this.options.now()
    if (!isOver && !this.names.has(lease.holder)) return text
    return this.complete(etag, state)
  }

  /** The books with what was sent after them, as far as `recover` can tell. */
  private async complete(etag: string, state: StateText): Promise<string> {
    const text = withoutMark(state)
    const { recover, now } = this.options
    const { journal, lease } = state
    const whole =
      recover && journal
        ? await recover(text, {
            owner: this.owner,
            savedTs: journal.savedTs,
            // A holder that was given up on sends nothing any more.
            leaseUntil: Math.min(lease.leaseUntil, now()),
          })
        : text
    this.completed = { etag, text: whole }
    return whole
  }

  /**
   * A lease that is taken although it names a later end: its holder was given up
   * on. True when the books had to be completed first, so that the caller reads
   * them again and takes the lease after that.
   */
  private async completedNow(
    holder: string,
    expected: string | null
  ): Promise<boolean> {
    const { seen } = this
    if (!seen || seen.etag !== expected || this.completed?.etag === expected)
      return false
    const { journal, lease } = seen.state
    if (
      !journal ||
      journal.holder !== lease.holder ||
      lease.holder === holder ||
      this.names.has(lease.holder) ||
      lease.leaseUntil <= this.options.now()
    )
      return false
    const local = await this.readFile(lease.holder)
    if (local?.journal && local.journal.seq >= journal.seq) return false
    await this.complete(seen.etag, seen.state)
    return true
  }

  /** Writes the file of the holder. False when the disk does not take it. */
  private async keep(holder: string, text: string): Promise<boolean> {
    const name = this.fileOf(holder)
    try {
      await this.files.write(name, text)
    } catch (error) {
      this.isDiskFailing = true
      const why = error instanceof Error ? error.message : String(error)
      this.options.tellDisk?.(this.owner, why)
      return false
    }
    if (this.isDiskFailing) this.options.tellDisk?.(this.owner, null)
    this.isDiskFailing = false
    return true
  }

  async saveState(
    text: string,
    expected: string | null
  ): Promise<string | null> {
    const { held } = this
    if (held) return this.save(held, text, expected)
    if (isLocal(expected)) return null
    return this.take(text, expected)
  }

  /** Takes the lease, in the Blob store. The file is there first, so a lease that names a journal always has one. */
  private async take(
    text: string,
    expected: string | null
  ): Promise<string | null> {
    const { remote } = this.options
    const state = parse(text)
    if (!state || state.lease.leaseUntil === 0)
      return remote.compareAndSwap(this.stateName, text, expected)
    const { holder, leaseUntil } = state.lease
    const { head, outbox } = state.signals
    if (await this.completedNow(holder, expected)) return null
    this.names.add(holder)
    const seq = ++this.seq
    const since = this.takenFromPlain(expected)
    const next = this.version(state, seq, outbox, since)
    // Without the file the Blob store has these books all the same.
    await this.keep(holder, next)
    // Measured from before the asking, so that a slow answer adds nothing.
    const ends = this.endsOf(leaseUntil)
    const etag = await remote.compareAndSwap(this.stateName, next, expected)
    if (etag === null) return null
    const isBroken = Boolean(state.signalBreak)
    const held: Held = {
      holder,
      seq,
      own: text,
      next,
      until: leaseUntil,
      reach: reachOf(state),
      isBroken,
      lines: isBroken ? [] : [...outbox],
      recent: [...outbox],
      lastBefore: head.seq,
      segment: null,
      etag,
      copiedSeq: seq,
      copiedReach: reachOf(state),
      pending: null,
      ...ends,
      tail: { last: null },
      since,
      conflict: null,
      isCopying: false,
      isLost: false,
      waiters: [],
    }
    this.held = held
    this.isLost = false
    this.completed = null
    // So that the first line of this process does not wait for it.
    if (!isBroken && head.seq > 0)
      void this.segmentOf(held, firstOf(head.seq + 1)).catch(() => undefined)
    this.wake(held)
    await this.forgetOthers(holder)
    return localTag(seq)
  }

  private async save(
    held: Held,
    text: string,
    expected: string | null
  ): Promise<string | null> {
    if (expected !== localTag(held.seq)) return null
    const state = parse(text)
    if (!state) throw new Error("The books to save are not the bot's.")
    if (state.lease.holder !== held.holder) return null
    const { leaseUntil } = state.lease
    const changes = this.linesAfter(held, state)
    // A number of its own for every try, so that the newer file always wins.
    const seq = ++this.seq
    const next = this.version(
      state,
      seq,
      state.signalBreak ? state.signals.outbox : changes.lines,
      held.since
    )
    const isKept = await this.keep(held.holder, next)
    if (held.isLost) return null
    const reach = reachOf(state)
    const isReleased = leaseUntil === 0
    /** From here on it counts. */
    const apply = (): void => {
      // The copying may have taken lines off in the meantime. They may stay: a line can be added twice.
      Object.assign(held, changes, {
        seq,
        own: text,
        next,
        until: leaseUntil,
        reach,
      })
    }
    if (
      !isKept ||
      isReleased ||
      reach !== held.copiedReach ||
      this.isFirstMove(held) ||
      // Looked at after the flush: that can take long, too.
      !this.hasRoom(held)
    ) {
      held.pending = { seq, next, until: leaseUntil, reach, apply }
      this.wake(held)
      const isOurs = await this.until(held, () => held.copiedSeq >= seq, true)
      if (!isOurs) return null
    } else {
      apply()
      this.wake(held)
    }
    // The lines are in the outbox of what was copied, so whoever comes next adds them if this process does not.
    if (isReleased && this.held === held) this.held = null
    return localTag(seq)
  }

  private isFirstMove({ since }: Held): boolean {
    return since !== undefined && this.options.now() - since < FIRST_MOVE_MS
  }

  /** The mark's `since` for a lease taken over the version `expected` in the Blob store. */
  private takenFromPlain(expected: string | null): number | undefined {
    if (expected === null || this.seen?.etag !== expected) return undefined
    const { journal, lease } = this.seen.state
    return journal?.holder === lease.holder ? journal.since : this.options.now()
  }

  /** The lines that wait once `state` is saved. */
  private linesAfter(
    held: Held,
    { signals: { outbox }, signalBreak }: StateText
  ): Partial<Held> & Pick<Held, "lines"> {
    // The log is put aside. What the store refused is not tried again.
    if (signalBreak)
      return { isBroken: true, lines: [], conflict: null, segment: null }
    if (held.isBroken)
      return {
        isBroken: false,
        lines: [...outbox],
        recent: [...outbox],
        lastBefore: Infinity,
        segment: null,
      }
    const last = held.recent.at(-1)?.seq ?? 0
    const added = outbox.filter(({ seq }) => seq > last)
    if (added.length === 0) return { lines: held.lines }
    return {
      lines: [...held.lines, ...added],
      recent: [...held.recent, ...added].slice(-2 * SEGMENT),
    }
  }

  private version(
    state: StateText,
    seq: number,
    outbox: readonly SignalEntry[],
    since: number | undefined
  ): string {
    const { holder } = state.lease
    const journal: Mark = { holder, seq, savedTs: this.options.now(), since }
    const signals = { ...state.signals, outbox }
    return JSON.stringify({ ...state, signals, journal })
  }

  /* The files */

  private fileOf(holder: string): string {
    if (!/^[\w-]{1,100}$/.test(holder))
      throw new Error("The name of this process cannot be the name of a file.")
    return `${this.folder}books.${holder}.json`
  }

  /** A file that is damaged, or that a broken disk does not give back, is as good as none. */
  private async readFile(holder: string): Promise<StateText | null> {
    if (!/^[\w-]{1,100}$/.test(holder)) return null
    const text = await this.files.read(this.fileOf(holder)).catch(() => null)
    const state = text === null ? null : parse(text)
    return state?.journal?.holder === holder ? state : null
  }

  /** What the others left is in the books of this process now. */
  private async forgetOthers(holder: string): Promise<void> {
    const own = `books.${holder}.json`
    try {
      for (const name of await this.files.list(this.folder))
        if (/^books\.[\w-]+\.json(\.tmp)?$/.test(name) && !name.startsWith(own))
          await this.files.remove(this.folder + name)
    } catch {
      // They only take up space. The next process tries again.
    }
  }

  /* The copies */

  private wake(held: Held): void {
    if (!held.isCopying) void this.copy(held)
  }

  /** Copies until the Blob store has everything. Never rejects. */
  private async copy(held: Held): Promise<void> {
    held.isCopying = true
    while (!held.isLost && isBehind(held)) {
      try {
        await this.copyOnce(held)
        this.options.tell?.(this.owner, null)
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        this.options.tell?.(this.owner, why)
        const isOfLines = error instanceof LinesNotCopied
        // A save that waited has failed. It is made again, or not at all.
        if (!isOfLines) held.pending = null
        held.waiters = held.waiters.filter(({ isForState, reject }) => {
          if (isOfLines && isForState) return true
          reject(error)
          return false
        })
        // The lease is given up, and the lines are in the outbox of the last state. The process may end.
        if (held.copiedSeq === held.seq && held.confirmedUntil === 0) break
        // A save that came meanwhile does not wait for the next try.
        if (held.pending === null) await sleep(this.retryMs)
      }
      this.answer(held)
    }
    held.isCopying = false
  }

  private answer(held: Held): void {
    held.waiters = held.waiters.filter(({ isDone, resolve }) => {
      if (!held.isLost && !isDone()) return true
      resolve(!held.isLost)
      return false
    })
  }

  private async copyOnce(held: Held): Promise<void> {
    const { remote } = this.options
    const { pending } = held
    const { seq, next, until, reach } = pending ?? held
    /** The lines that count so far. Those of a save that waits are not among them. */
    const lines = [...held.lines]
    if (seq > held.copiedSeq) {
      const ends = this.endsOf(until)
      const etag = await remote.compareAndSwap(this.stateName, next, held.etag)
      if (etag === null) return this.lookAgain(held)
      pending?.apply()
      if (held.pending === pending) held.pending = null
      Object.assign(held, {
        etag,
        copiedSeq: seq,
        copiedReach: reach,
        ...ends,
      })
      this.answer(held)
    }
    if (held.conflict !== null || lines.length === 0) return
    try {
      await appendSignals(remote, this.owner, lines, held.tail)
    } catch (error) {
      if (!(error instanceof SignalConflict)) throw new LinesNotCopied(error)
      // The trader hears of it with its next line, and begins a new log.
      if (!held.isBroken) held.conflict = error
      return
    }
    // Line by line: a save that waited may have brought a new list meanwhile.
    const copied = new Set(lines)
    if (!held.isBroken)
      held.lines = held.lines.filter((line) => !copied.has(line))
  }

  /** The Blob store holds another version than the last one copied. */
  private async lookAgain(held: Held): Promise<void> {
    const found = await this.options.remote.read(this.stateName)
    if (!found) {
      // Somebody removed the books, and nobody has the lease but this process. The next round
      // writes them back, unless another one has begun new books by then.
      held.etag = null
      return
    }
    if (parse(found.body)?.lease.holder === held.holder) {
      // A copy arrived and its answer did not. The next round writes over it.
      held.etag = found.etag
      return
    }
    held.isLost = true
    held.confirmedUntil = 0
    this.isLost = true
    if (this.held === held) this.held = null
  }

  /** Waits for a copy. False when the lease is lost. Rejects when a try fails. */
  private until(
    held: Held,
    isDone: () => boolean,
    isForState = false
  ): Promise<boolean> {
    if (held.isLost) return Promise.resolve(false)
    if (isDone()) return Promise.resolve(true)
    return new Promise((resolve, reject) => {
      held.waiters.push({ isForState, isDone, resolve, reject })
    })
  }

  /** For work on the files of the log in the Blob store: everything has to be there first. */
  async drain(): Promise<void> {
    const { held } = this
    if (!held) return
    if (!(await this.until(held, () => !isBehind(held)))) throw new Error(LOST)
  }

  /* The signal log */

  /** The text of a file of the log with every line that this process has added. */
  private segmentOf(held: Held, first: number): Promise<string> {
    if (held.segment?.first === first) return held.segment.text
    const { remote } = this.options
    const read = async (): Promise<string> => {
      const found =
        first > held.lastBefore ? null : await remote.read(this.logName(first))
      const text = found ? toText(found.body) : ""
      const last = first + linesOf(toBytes(text)).length - 1
      const more = held.recent.filter(
        ({ seq }) => seq > last && firstOf(seq) === first
      )
      return text + more.map((line) => `${JSON.stringify(line)}\n`).join("")
    }
    const segment = { first, text: read() }
    held.segment = segment
    segment.text.catch(() => {
      if (held.segment === segment) held.segment = null
    })
    return segment.text
  }

  private logName(first: number): string {
    return `${this.logFolder}${String(first).padStart(10, "0")}.jsonl`
  }

  private tagOf(first: number, text: string): string | null {
    return text === "" ? null : `${LOCAL}${first}:${text.length}`
  }

  async readLog(first: number): Promise<StoredDocument | null> {
    const { held } = this
    const { remote } = this.options
    // The Blob store may lack lines that this process saved on its disk only. Read
    // without them, its log would look damaged, and the trader would put it aside.
    if (!held && this.isLost) throw new Error(LOST)
    if (!held || held.isBroken) return remote.read(this.logName(first))
    // Only the file that is written to is kept here.
    if (first < firstOf(held.recent.at(-1)?.seq ?? 1)) {
      await this.drain()
      return remote.read(this.logName(first))
    }
    const text = await this.segmentOf(held, first)
    const etag = this.tagOf(first, text)
    return etag === null ? null : { body: toBytes(text), etag }
  }

  async saveLog(
    first: number,
    text: string,
    expected: string | null
  ): Promise<string | null> {
    const { held } = this
    const { remote } = this.options
    if (!held) {
      // Never into a log that is another process's by now.
      if (this.isLost) throw new Error(LOST)
      if (isLocal(expected)) return null
      return remote.compareAndSwap(this.logName(first), text, expected)
    }
    if (held.conflict) throw held.conflict
    const before = await this.segmentOf(held, first)
    if (expected !== this.tagOf(first, before)) return null
    const added = text.startsWith(before)
      ? linesOf(toBytes(text.slice(before.length)))
      : [null]
    const saved = new Set(held.recent.map(({ hash }) => hash))
    if (!added.every((line) => isSignalEntry(line) && saved.has(line.hash)))
      throw new Error("A line of the signal log is not in the saved books.")
    held.segment = { first, text: Promise.resolve(text) }
    return this.tagOf(first, text)
  }

  /** These files of the log were removed from the Blob store. */
  forgetLog(firsts: readonly number[]): void {
    const { held } = this
    if (!held) return
    held.tail.last = null
    if (held.segment && firsts.includes(held.segment.first)) held.segment = null
  }

  /** Whether documents that begin with `prefix` can be files of the log. */
  isLog(prefix: string): boolean {
    return (
      prefix.startsWith(this.logFolder) || this.logFolder.startsWith(prefix)
    )
  }
}

/** A `DocumentStore` that keeps the books and the signal log of the bots of this process on the disk first. The top of this file says what holds. */
export function journalStore(options: JournalOptions): JournalStore {
  const { remote } = options
  const journals = new Map<string, BotJournal>()
  const ownerOf = (
    userId: string,
    isReal: boolean,
    botId: string | undefined
  ): BotOwner => ({
    userId,
    role: "owner",
    ...(isReal && { side: "real" as const }),
    ...(botId !== undefined && { botId }),
  })
  const find = (
    name: string
  ): { journal: BotJournal; first: number | null } | null => {
    const [, folder, userId, real, botId, first] = DOCUMENT.exec(name) ?? []
    if (folder === undefined || userId === undefined) return null
    const journal =
      journals.get(folder) ??
      new BotJournal(
        options,
        ownerOf(userId, real !== undefined, botId),
        folder
      )
    journals.set(folder, journal)
    return { journal, first: first === undefined ? null : Number(first) }
  }
  const of = (owner: BotOwner): BotJournal | undefined =>
    journals.get(botFolder(owner))
  return {
    kind: remote.kind,
    mayOpen: (owner) => of(owner)?.mayOpen ?? false,
    mayClose: (owner) => of(owner)?.mayClose ?? false,
    read(name) {
      const found = find(name)
      if (!found) return remote.read(name)
      const { journal, first } = found
      return first === null ? journal.readState() : journal.readLog(first)
    },
    write: (name, body) => remote.write(name, body),
    compareAndSwap(name, body, expected) {
      const found = find(name)
      if (!found) return remote.compareAndSwap(name, body, expected)
      const { journal, first } = found
      return first === null
        ? journal.saveState(toText(body), expected)
        : journal.saveLog(first, toText(body), expected)
    },
    async list(prefix, next) {
      for (const journal of journals.values())
        if (journal.isLog(prefix)) await journal.drain()
      return remote.list(prefix, next)
    },
    async remove(names) {
      const touched = new Map<BotJournal, number[]>()
      for (const name of names) {
        const found = find(name)
        if (!found || found.first === null) continue
        const firsts = touched.get(found.journal) ?? []
        touched.set(found.journal, [...firsts, found.first])
      }
      for (const journal of touched.keys()) await journal.drain()
      await remote.remove(names)
      for (const [journal, firsts] of touched) journal.forgetLog(firsts)
    },
  }
}
