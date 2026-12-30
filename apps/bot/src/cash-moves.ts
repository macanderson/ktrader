/**
 * Brings the cash of the account at Kalshi to the exchange of the bot's markets.
 *
 * Kalshi keeps the cash of an account apart for each of its exchanges, and an order
 * spends only what lies on the exchange of its market. So while a run with real money
 * is under way, the bot asks for the cash on the others and moves it. Money never
 * leaves the account by this: `CashMover` has no way to say so.
 *
 * What somebody else moved to another exchange stays there for a day (`LEAVE_MS`): to
 * pay it out, or for a trade by hand. `left` counts that. It grows with each transfer to
 * there that is not the bot's, and shrinks with those away and whenever less is there.
 *
 * Never twice: a move is saved with its name before it is sent, and until Kalshi's
 * list says how it ended nothing else is moved. When its answer got lost, or the
 * process ended, the same move goes out again under the same name, and Kalshi takes a
 * name once.
 *
 * Never in silence: a move that was refused, that failed or that has no end yet is told
 * once in the live log, and stands on the page for as long as it lasts (`stuckWords`).
 *
 * `cash-lists.ts` reads the two lists. Nothing here reads a clock.
 */
import type { CashSplit, CashTransfer, Micros } from "@ktrader/core"

import {
  cashWords,
  exchangeName,
  freeOn,
  hearLists,
  LEAST,
  leftAfter,
  LONGEST_LAG_MS,
  moveName,
  nextMove,
  retryWait,
  SETTLE_MS,
  slowTransfer,
} from "./cash-lists"
import type { CashBooks, CashLists, OpenMove } from "./cash-lists"

/** Between two looks, while nothing is on its way and while something is. */
const LOOK_MS = 15_000
const QUICK_LOOK_MS = 2_000
/** How long the page waits before it says that a move has no end or that a question has no answer. The next try is there by then. */
const PATIENCE_MS = 60_000

/** What a look makes of Kalshi's newest answers. Nothing of it has happened before `done`. */
export interface CashStep {
  books: CashBooks
  /** The move to ask Kalshi for, once the books are saved. */
  send: OpenMove | null
  /** A move that Kalshi has carried out: the bot's exchange has more cash now. */
  arrived: CashTransfer | null
  /** A move that did not happen, and why. */
  failed: { from: number; why: string } | null
  /** What went wrong, for the live log. Null for what it was told before. */
  problem: string | null
  /** The name of the trouble that `problem` tells of. Null when it is about `failed`. */
  told: string | null
  lists: CashLists | null
  refusal: Refusal | null
  mayMove: boolean
}

interface Refusal {
  move: OpenMove
  why: string
}

/** Something that keeps the cash from coming although no move failed. */
interface Trouble {
  /** The same for as long as it lasts. */
  name: string
  words: string
}

/** What one process knows of it beside the books. A new place to trade begins with a new one. */
export class CashMoves {
  /** All cash of the account, as Kalshi told it last. Null until it has. */
  private split: CashSplit | null = null
  /** Kalshi's newest lists. */
  private newest: CashLists | null = null
  /** The same while no saved look has taken them in. */
  private lists: CashLists | null = null
  private refusal: Refusal | null = null
  /** The last request: the name of its move, how often that one was sent, and when. */
  private sent: { id: string; times: number; at: number } | null = null
  /** The name of the last move that Kalshi said it took in. */
  private taken: string | null = null
  /** The last move that Kalshi gave no usable answer to, and what came instead. */
  private unanswered: { id: string; why: string } | null = null
  private askedAt = -Infinity
  private isAsking = false
  /** Whether the next question does not wait for its time. */
  private isWanted = false
  private hasRunShort = false
  /** Whether the last look might move cash. */
  private couldMove = false
  /** Since when no question for the lists was answered, and why the last one was not. Null when it was. */
  private unread: { since: number; why: string } | null = null
  /** By exchange: how often in a row no cash could be moved from there, and why the last time. */
  private readonly failures = new Map<
    number,
    { times: number; at: number; why: string }
  >()
  /** The troubles that the live log has been told of, by name. */
  private readonly told = new Set<string>()

  /**
   * Whether Kalshi is asked for its lists now. Then they count as asked for.
   *
   * @param isAhead Whether the cash here is asked for now: before a turn, and after everything that changed it. Then a stake is about to be worked out from all of it.
   */
  isDue(now: number, { open }: CashBooks, isAhead: boolean): boolean {
    const isMoving = open !== null && now - open.decidedTs < LONGEST_LAG_MS
    const everyMs =
      isAhead || isMoving || this.isYoung ? QUICK_LOOK_MS : LOOK_MS
    const isDue = this.isWanted || now - this.askedAt >= everyMs
    if (this.isAsking || !isDue) return false
    this.askedAt = now
    this.isAsking = true
    this.isWanted = false
    return true
  }

  /** The cash is not where the last answer said: Kalshi is asked again at once. */
  want(): void {
    this.isWanted = true
  }

  /** Kalshi refused an order for lack of money. Somebody may have moved it to another exchange. */
  ranShort(): void {
    this.hasRunShort = true
    this.want()
  }

  /** True from such a refusal until a question that was asked after it is over. A stake worked out before that would leave out what is elsewhere. */
  get isShort(): boolean {
    return this.hasRunShort && (this.isWanted || this.isAsking)
  }

  /** The question is over. `split` is from right before `transfers`. A place where nothing can be moved has no `transfers`. */
  answered(
    split: CashSplit | null,
    transfers: readonly CashTransfer[] | null
  ): void {
    const { askedAt } = this
    this.isOver()
    this.unread = null
    this.split = split
    if (transfers && split)
      this.newest = this.lists = { places: split.elsewhere, transfers, askedAt }
  }

  /** The question is over, and not all of it was answered. The last numbers stay. */
  missed(split: CashSplit | null, why: string, now: number): void {
    this.isOver()
    this.split = split ?? this.split
    this.unread = { since: this.unread?.since ?? now, why }
  }

  private isOver(): void {
    this.isAsking = false
    this.hasRunShort &&= this.isWanted
  }

  /** Kalshi has answered a request: null when it took the move in, or why it did not. */
  heard(move: OpenMove, why: string | null): void {
    if (why !== null) this.refusal = { move, why }
    else {
      this.taken = move.id
      if (this.unanswered?.id === move.id) this.unanswered = null
      // The list tells how it ended.
      this.want()
    }
  }

  /** Nobody knows whether a request arrived. The list says so, or the same move goes out again. */
  unheard({ id }: OpenMove, why: string): void {
    this.unanswered = { id, why }
  }

  /**
   * What is to be done after Kalshi's newest answers.
   *
   * @param here The exchange of the bot's markets.
   * @param mayMove Whether a run is under way that may move cash.
   * @param uuid A random one, for the name of a new move.
   * @param kept Exchanges where another bot of the account trades. The cash there is that one's.
   */
  decide(
    before: CashBooks,
    here: number,
    now: number,
    mayMove: boolean,
    uuid: string,
    kept: readonly number[] = []
  ): CashStep {
    const { lists, refusal } = this
    const { open } = before
    // Decided in the future: the clock has been set back since. Left so, the move would keep its hour until the old time came round again.
    const isAhead = open !== null && open.decidedTs > now
    const step: CashStep = {
      books: isAhead
        ? { ...before, open: { ...open, decidedTs: now } }
        : before,
      send: null,
      arrived: null,
      failed: null,
      problem: null,
      told: null,
      lists,
      refusal,
      mayMove,
    }
    if (refusal !== null && refusal.move.id === open?.id) {
      step.books = { ...before, open: null }
      this.fail(step, refusal.move, refusal.why)
    }
    if (lists !== null) this.takeLists(step, lists, here, now, uuid, kept)
    const trouble = mayMove ? this.trouble(step.books, now, 0) : null
    if (trouble && step.problem === null && !this.told.has(trouble.name)) {
      step.problem = trouble.words
      step.told = trouble.name
    }
    return step
  }

  private takeLists(
    step: CashStep,
    lists: CashLists,
    here: number,
    now: number,
    uuid: string,
    kept: readonly number[]
  ): void {
    const { books, ended, isClear } = hearLists(step.books, lists, here)
    step.books = books
    if (ended?.status === "complete") step.arrived = ended
    else if (ended) this.fail(step, ended, "Kalshi did not carry the move out.")
    if (!isClear || !step.mayMove) return
    const { open } = books
    const places = lists.places.filter(({ shard }) => !kept.includes(shard))
    const next = nextMove(books, { ...lists, places }, here, (from) =>
      // `failures` learns of this one when the books are saved, and its wait begins then.
      step.failed?.from === from ? Infinity : this.waits(from)
    )
    if (next === null) return
    if (next === "again") {
      if (open && this.maySend(open, now)) step.send = open
    } else if (next === "gone" || next === "no end") {
      step.books = { ...books, open: null }
      if (open?.to === here && next === "gone")
        step.problem = `${cashWords(open.amount)} is no longer on ${exchangeName(open.from)}, and Kalshi's list shows no move of it. The bot stops asking for it.`
      else if (open && next === "no end")
        this.fail(
          step,
          open,
          this.whyUnanswered(open) ??
            "Kalshi's list did not show the move within an hour."
        )
    } else {
      step.send = { id: moveName(uuid), ...next, to: here, decidedTs: now }
      step.books = { ...books, open: step.send }
    }
  }

  private fail(
    step: CashStep,
    { from, amount }: Pick<OpenMove, "from" | "amount">,
    why: string
  ): void {
    step.failed = { from, why }
    if (this.failures.get(from)?.why !== why)
      step.problem = `${cashWords(amount)} could not be moved from ${exchangeName(from)}. ${why} The bot goes on and tries again later.`
  }

  /** The books of a step are saved. */
  done(step: CashStep, now: number): void {
    const { lists, refusal, send, arrived, failed, told, mayMove } = step
    // The answers from before a start, or from before the setting was switched on, are used up. So it asks at once.
    if (mayMove && !this.couldMove) this.want()
    this.couldMove = mayMove
    // What came in while they were being saved is for the next look.
    if (this.lists === lists) this.lists = null
    if (this.refusal === refusal) this.refusal = null
    if (failed) {
      const times = (this.failures.get(failed.from)?.times ?? 0) + 1
      this.failures.set(failed.from, { times, at: now, why: failed.why })
    }
    if (arrived) {
      this.failures.delete(arrived.from)
      // The cash was asked for before the list, so it can still show the old place.
      this.want()
    }
    if (told !== null) this.told.add(told)
    if (send) {
      const times = this.sent?.id === send.id ? this.sent.times : 0
      this.sent = { id: send.id, times: times + 1, at: now }
    }
  }

  /** The cash of the account that no order can use where it is: on the other exchanges, and what the bot has on its way from there. */
  elsewhere(books: CashBooks, here: number): Micros {
    return (this.split?.elsewhere ?? []).reduce(
      (sum, { cash }) => sum + cash,
      this.onItsWay(books, here)
    )
  }

  /**
   * How much of that the bot is bringing. A stake is worked out from it too, although an
   * order can only spend what is here.
   *
   * @param booked The cash here by the books. What they have more than Kalshi's one answer about all cash may have come from there since. So it is not counted twice. In the second between the end of a move and the next balance it is counted nowhere: too little is safe, twice is not.
   */
  coming(books: CashBooks, here: number, booked: Micros): Micros {
    const { split } = this
    // Before the first list nobody knows what of it stays where it is.
    if (split === null || this.newest === null) return 0
    const left = this.leftNow(books, here)
    const sum = split.elsewhere.reduce(
      (total, place) => total + freeOn(place, left),
      this.onItsWay(books, here) - Math.max(0, booked - split.here)
    )
    return sum < LEAST ? 0 : sum
  }

  /**
   * Why the cash on the other exchanges stays there, in a sentence or two for the page.
   * Null when nothing keeps the bot from bringing it.
   */
  stuckWords(
    books: CashBooks,
    here: number,
    now: number,
    kept: readonly number[] = []
  ): string | null {
    const trouble = this.trouble(books, now, PATIENCE_MS)
    if (trouble) return trouble.words
    const left = this.leftNow(books, here)
    const all = (this.split?.elsewhere ?? []).filter(
      ({ cash }) => cash >= LEAST
    )
    const places = all.filter(({ shard }) => !kept.includes(shard))
    if (all.length > 0 && places.length === 0)
      return "Another of your bots trades with it there."
    for (const { shard } of places) {
      const failure = this.failures.get(shard)
      if (failure)
        return `The last move did not go through. ${failure.why} The bot tries again later.`
    }
    const isLeft =
      places.length > 0 &&
      this.onItsWay(books, here) === 0 &&
      places.every((place) => freeOn(place, left) < LEAST)
    return isLeft
      ? "Somebody else moved it there, by hand or with an order in Kalshi's app. The bot leaves it there for a day."
      : null
  }

  /** The clock of this computer was set back by `ms`. */
  setBack(ms: number): void {
    this.askedAt -= ms
    if (this.sent) this.sent.at -= ms
    if (this.unread) this.unread.since -= ms
    for (const failure of this.failures.values()) failure.at -= ms
  }

  /** @param afterMs How long a move has been without a usable answer before that is a trouble. */
  private trouble(
    { open }: CashBooks,
    now: number,
    afterMs: number
  ): Trouble | null {
    const { unread, newest } = this
    if (unread !== null && now - unread.since >= PATIENCE_MS)
      return {
        name: `unread ${unread.since}`,
        words: `Kalshi does not say what was moved between the parts of the account, so the bot moves nothing. ${unread.why}`,
      }
    const slow = newest && slowTransfer(newest)
    if (slow)
      return {
        name: `slow ${slow.id}`,
        words: `Kalshi has had ${cashWords(slow.amount)} on its way from ${exchangeName(slow.from)} to ${exchangeName(slow.to)} for more than a minute. The bot moves nothing else until that is over.`,
      }
    // What the list shows has arrived at Kalshi, and is taken in or slow.
    if (open === null || this.rowOf(open)) return null
    const why = this.whyUnanswered(open)
    if (now - open.decidedTs < (why === null ? PATIENCE_MS : afterMs))
      return null
    return {
      name: `open ${open.id}`,
      words: `The bot asked Kalshi to move ${cashWords(open.amount)} from ${exchangeName(open.from)} and does not know what came of it. ${why ?? "Kalshi's list does not show the move."} The bot asks again.`,
    }
  }

  private whyUnanswered({ id }: OpenMove): string | null {
    return this.unanswered?.id === id ? this.unanswered.why : null
  }

  private rowOf({ id }: OpenMove): CashTransfer | undefined {
    return this.newest?.transfers.find(({ clientId }) => clientId === id)
  }

  /** What stays where somebody else moved it, by the newest lists. The books wait until the two lists fit together. */
  private leftNow(books: CashBooks, here: number): CashBooks["left"] {
    return this.newest ? leftAfter(books, this.newest, here) : books.left
  }

  /** What Kalshi has taken in to bring here, has not brought yet and does not show where it was any more. */
  private onItsWay(books: CashBooks, here: number): Micros {
    const { open } = books
    if (open === null) return 0
    const row = this.rowOf(open)
    const isTaken = row ? row.status === "pending" : this.taken === open.id
    if (!isTaken) return 0
    const left = this.leftNow(books, here)
    const isStillThere = this.split?.elsewhere.some(
      (place) => place.shard === open.from && freeOn(place, left) >= open.amount
    )
    return isStillThere ? 0 : open.amount
  }

  /** At once the first time, and then after a wait that doubles. A process that has just started has sent nothing. */
  private maySend({ id }: OpenMove, now: number): boolean {
    const { sent } = this
    return sent?.id !== id || now - sent.at >= retryWait(sent.times)
  }

  /** Until when nothing is moved from an exchange after a failure that this process saw. A refusal is in no list. */
  private waits(from: number): number {
    const failure = this.failures.get(from)
    return failure ? failure.at + retryWait(failure.times) : -Infinity
  }

  /** Whether there was cash on another exchange that was too new to be moved. */
  private get isYoung(): boolean {
    return (this.split?.elsewhere ?? []).some(
      ({ cash, changedTs }) =>
        cash >= LEAST && this.askedAt - changedTs < SETTLE_MS
    )
  }
}
