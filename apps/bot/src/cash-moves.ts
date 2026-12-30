/**
 * Brings the cash of the account at Kalshi to the exchange of the bot's markets.
 *
 * Kalshi keeps the cash of an account apart for each of its exchanges, and an order
 * spends only what lies on the exchange of its market. So while a run with real money
 * is under way, the bot asks for the cash on the others and moves it. Money never
 * leaves the account by this: `CashMover` has no way to say so.
 *
 * What a person put on another exchange by hand stays there: to pay it out, or for a
 * trade of their own. `left` counts that. It grows with each of their transfers to
 * there, and shrinks with their transfers away and whenever less than that is there.
 *
 * Never twice: a move is saved with its name before it is sent, and until Kalshi's
 * list says how it ended nothing else is moved. When its answer got lost, or the
 * process ended, the same move goes out again under the same name, and Kalshi takes a
 * name once.
 *
 * `cash-lists.ts` reads the two lists. Nothing here reads a clock.
 */
import type { CashPlace, CashTransfer } from "@ktrader/core"

import {
  cashWords,
  exchangeName,
  hearLists,
  LEAST,
  LONGEST_LAG_MS,
  moveName,
  nextMove,
  retryWait,
  SETTLE_MS,
} from "./cash-lists"
import type { CashBooks, CashLists, OpenMove } from "./cash-lists"

/** Between two looks, while nothing is on its way and while something is. */
const LOOK_MS = 15_000
const QUICK_LOOK_MS = 2_000

/** What a look makes of Kalshi's newest answers. Nothing of it has happened before `done`. */
export interface CashStep {
  books: CashBooks
  /** The move to ask Kalshi for, once the books are saved. */
  send: OpenMove | null
  /** A move that Kalshi has carried out: the bot's exchange has more cash now. */
  arrived: CashTransfer | null
  /** A move that did not happen, and why. */
  failed: { from: number; why: string } | null
  /** The same for the live log. Null when that was the reason the last time too. */
  problem: string | null
  lists: CashLists | null
  refusal: Refusal | null
  mayMove: boolean
}

interface Refusal {
  move: OpenMove
  why: string
}

/** What one process knows of it beside the books. A new place to trade begins with a new one. */
export class CashMoves {
  /** The cash on the other exchanges, as Kalshi told it last. Null until it has. */
  places: readonly CashPlace[] | null = null
  /** Answers that no saved look has taken in yet. */
  private lists: CashLists | null = null
  private refusal: Refusal | null = null
  /** The last request: the name of its move, how often that one was sent, and when. */
  private sent: { id: string; times: number; at: number } | null = null
  private askedAt = -Infinity
  private isAsking = false
  /** Whether the last look might move cash. */
  private couldMove = false
  /** Why the last question brought no answer. Null when it did. */
  private unread: string | null = null
  /** By exchange: how often in a row no cash could be moved from there, and why the last time. */
  private readonly failures = new Map<
    number,
    { times: number; at: number; why: string }
  >()

  /** Whether Kalshi is asked for its lists now. Then they count as asked for. */
  isDue(now: number, { open }: CashBooks): boolean {
    const isMoving = open !== null && now - open.decidedTs < LONGEST_LAG_MS
    const everyMs = isMoving || this.isYoung ? QUICK_LOOK_MS : LOOK_MS
    if (this.isAsking || now - this.askedAt < everyMs) return false
    this.askedAt = now
    this.isAsking = true
    return true
  }

  /** The question is over: with what was moved, or with why nobody could say it. The cash in `places` is from right before. */
  answered(
    transfers: readonly CashTransfer[] | null,
    why: string | null = null
  ): void {
    const { places, askedAt } = this
    this.isAsking = false
    this.unread = why
    if (transfers && places) this.lists = { places, transfers, askedAt }
  }

  /** Kalshi has answered a request: null when it took the move in, or why it did not. */
  told(move: OpenMove, why: string | null): void {
    if (why !== null) this.refusal = { move, why }
    // The list tells how it ended.
    else this.askedAt = -Infinity
  }

  /**
   * What is to be done after Kalshi's newest answers.
   *
   * @param here The exchange of the bot's markets.
   * @param mayMove Whether a run is under way that may move cash.
   * @param uuid A random one, for the name of a new move.
   */
  decide(
    before: CashBooks,
    here: number,
    now: number,
    mayMove: boolean,
    uuid: string
  ): CashStep {
    const { lists, refusal } = this
    const step: CashStep = {
      books: before,
      send: null,
      arrived: null,
      failed: null,
      problem: null,
      lists,
      refusal,
      mayMove,
    }
    const fail = (
      { from, amount }: Pick<OpenMove, "from" | "amount">,
      why: string
    ): void => {
      step.failed = { from, why }
      if (this.failures.get(from)?.why !== why)
        step.problem = `${cashWords(amount)} could not be moved from ${exchangeName(from)}. ${why} The bot goes on and tries again later.`
    }
    if (refusal !== null && refusal.move.id === before.open?.id) {
      step.books = { ...before, open: null }
      fail(refusal.move, refusal.why)
    }
    if (lists === null) return step
    const { books, ended, isClear } = hearLists(step.books, lists, here)
    step.books = books
    if (ended?.status === "complete") step.arrived = ended
    else if (ended) fail(ended, "Kalshi did not carry the move out.")
    if (!isClear || !mayMove) return step
    const next = nextMove(books, lists, here, (from) => this.waits(from))
    if (next === "again") {
      if (books.open && this.maySend(books.open, now)) step.send = books.open
    } else if (next === "give up") step.books = { ...books, open: null }
    else if (next) {
      step.send = { id: moveName(uuid), ...next, to: here, decidedTs: now }
      step.books = { ...books, open: step.send }
    }
    return step
  }

  /** The books of a step are saved. */
  done(step: CashStep, now: number): void {
    const { lists, refusal, send, arrived, failed, mayMove } = step
    // The answers from before a start, or from before the setting was switched on, are used up. So it asks at once.
    if (mayMove && !this.couldMove) this.askedAt = -Infinity
    this.couldMove = mayMove
    // What came in while they were being saved is for the next look.
    if (this.lists === lists) this.lists = null
    if (this.refusal === refusal) this.refusal = null
    if (failed) {
      const times = (this.failures.get(failed.from)?.times ?? 0) + 1
      this.failures.set(failed.from, { times, at: now, why: failed.why })
    }
    if (arrived) this.failures.delete(arrived.from)
    if (send) {
      const times = this.sent?.id === send.id ? this.sent.times : 0
      this.sent = { id: send.id, times: times + 1, at: now }
    }
  }

  /**
   * Why the cash on the other exchanges stays there, as one sentence for the page.
   * Null when nothing keeps the bot from bringing it.
   */
  stuckWords({ left }: CashBooks): string | null {
    if (this.unread !== null)
      return `Kalshi did not say what was moved there. ${this.unread}`
    const places = (this.places ?? []).filter(({ cash }) => cash >= LEAST)
    for (const { shard } of places) {
      const failure = this.failures.get(shard)
      if (failure)
        return `The last move did not go through. ${failure.why} The bot tries again later.`
    }
    const isLeft = places.every(
      ({ shard, cash }) => cash - (left[shard] ?? 0) < LEAST
    )
    return isLeft
      ? "Someone moved it there by hand, so the bot leaves it there."
      : null
  }

  /** The clock of this computer was set back by `ms`. */
  setBack(ms: number): void {
    this.askedAt -= ms
    if (this.sent) this.sent.at -= ms
    for (const failure of this.failures.values()) failure.at -= ms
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
    return (this.places ?? []).some(
      ({ cash, changedTs }) =>
        cash >= LEAST && this.askedAt - changedTs < SETTLE_MS
    )
  }
}
