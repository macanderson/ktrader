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
 * Everything up to `CashMoves` is pure. Nothing here reads a clock.
 */
import { DOLLAR } from "@ktrader/core"
import type { CashPlace, CashTransfer, Micros } from "@ktrader/core"

/** A move that was decided, and whose end Kalshi has not told yet. */
export interface OpenMove {
  /** Its `client_transfer_id` at Kalshi. */
  id: string
  from: number
  to: number
  amount: Micros
  decidedTs: number
}

/** What the bot's saved books hold about it. */
export interface CashBooks {
  open: OpenMove | null
  /** The newest transfer that `left` has counted. Null before the first one. */
  seen: string | null
  /** By exchange: the cash that a person put there by hand and that is still there. */
  left: Readonly<Record<string, Micros>>
}

/** Kalshi's two lists. The balances are asked for first, so the transfers behind them are in the other one. */
export interface CashLists {
  places: readonly CashPlace[]
  /** The newest first. */
  transfers: readonly CashTransfer[]
  askedAt: number
}

export const NO_MOVES: CashBooks = { open: null, seen: null, left: {} }

/** Less than a cent is not worth a request. */
const LEAST: Micros = DOLLAR / 100
/** Kalshi takes hundredths of a cent. */
const STEP: Micros = 100
/** Kalshi's lists trail its exchanges a little. Nothing is decided on something this new. */
const SETTLE_MS = 5_000
/** After this long a list that is still behind is not going to catch up. */
const LONGEST_LAG_MS = 60_000
/** How far back the first look goes for what a person moved by hand. */
const FIRST_LOOK_MS = 24 * 3_600_000
/** The wait after a move that failed or was refused. It doubles each time, up to the longest one. */
const RETRY_MS = 30_000
const LONGEST_RETRY_MS = 3_600_000
/** Between two looks, while nothing is on its way and while something is. */
const LOOK_MS = 15_000
const QUICK_LOOK_MS = 2_000

/** How the name of each of the bot's moves begins, so that Kalshi's list tells them from a person's: "ktrd" in hexadecimal. */
const MARK = "6b747264-"

/** The name of a new move. `uuid` is a random one. */
const moveName = (uuid: string): string => MARK + uuid.slice(MARK.length)

const isByBot = ({ clientId }: CashTransfer): boolean =>
  clientId?.startsWith(MARK) ?? false

const retryWait = (failures: number): number =>
  Math.min(RETRY_MS * 2 ** (failures - 1), LONGEST_RETRY_MS)

/**
 * Whether the two lists can be held against each other: nothing is on its way, nothing
 * is so new that one of them may lack it, and each balance is from after the last
 * transfer that changed it.
 */
function areSettled({ places, transfers, askedAt }: CashLists): boolean {
  const isBehind = ({ from, to, createdTs }: CashTransfer): boolean =>
    askedAt - createdTs < LONGEST_LAG_MS &&
    places.some(
      ({ shard, changedTs }) =>
        (shard === from || shard === to) && changedTs < createdTs
    )
  return transfers.every(
    (one) =>
      one.status !== "pending" &&
      askedAt - one.createdTs >= SETTLE_MS &&
      (one.status === "failed" || !isBehind(one))
  )
}

/** What a person has put on each exchange other than `here` and what is still there of it, after these lists. */
function leftAfter(
  { seen, left }: CashBooks,
  { places, transfers, askedAt }: CashLists,
  here: number
): CashBooks["left"] {
  const known = transfers.findIndex(({ id }) => id === seen)
  const news =
    known === -1
      ? transfers.filter(({ createdTs }) => askedAt - createdTs < FIRST_LOOK_MS)
      : transfers.slice(0, known)
  const byHand = new Map(Object.entries(left))
  for (const one of news.toReversed()) {
    if (isByBot(one) || one.status !== "complete") continue
    const { from, to, amount } = one
    byHand.set(`${to}`, (byHand.get(`${to}`) ?? 0) + amount)
    byHand.set(`${from}`, Math.max(0, (byHand.get(`${from}`) ?? 0) - amount))
  }
  return Object.fromEntries(
    places.flatMap(({ shard, cash }) => {
      const still = Math.min(byHand.get(`${shard}`) ?? 0, cash)
      return shard === here || still <= 0 ? [] : [[shard, still]]
    })
  )
}

/** Takes in Kalshi's lists. `ended` is the move that was open and that the list knows the end of. `isClear` says whether the next move may be decided on them. */
export function hearLists(
  before: CashBooks,
  lists: CashLists,
  here: number
): { books: CashBooks; ended: CashTransfer | null; isClear: boolean } {
  const { transfers } = lists
  const ended =
    transfers.find(
      ({ clientId, status }) =>
        clientId !== null &&
        clientId === before.open?.id &&
        status !== "pending"
    ) ?? null
  const books = ended === null ? before : { ...before, open: null }
  if (!areSettled(lists)) return { books, ended, isClear: false }
  return {
    books: {
      ...books,
      seen: transfers[0]?.id ?? books.seen,
      left: leftAfter(books, lists, here),
    },
    ended,
    isClear: true,
  }
}

/** Until when nothing is moved from an exchange, because the last moves from there failed at Kalshi. */
function waitsUntil(transfers: readonly CashTransfer[], from: number): number {
  const mine = transfers.filter((one) => isByBot(one) && one.from === from)
  const worked = mine.findIndex(({ status }) => status !== "failed")
  const failures = worked === -1 ? mine.length : worked
  const [last] = mine
  return last && failures > 0
    ? last.createdTs + retryWait(failures)
    : -Infinity
}

/**
 * The next move on lists that are clear: everything that nobody left on one of the other
 * exchanges, the largest sum first. A move that is still open and that no list knows
 * goes out again as it is. It is given up when the cash for it is not there any more,
 * and the list has had the time to know it, or when nothing came of it for an hour.
 *
 * @param waits Until when nothing is moved from an exchange, beside what the list says.
 */
export function nextMove(
  { open, left }: CashBooks,
  { places, transfers, askedAt }: CashLists,
  here: number,
  waits: (from: number) => number = () => -Infinity
): Pick<OpenMove, "from" | "amount"> | "again" | "give up" | null {
  const free = places
    .filter(({ shard }) => shard !== here)
    .map(({ shard, cash, changedTs }) => {
      const amount = cash - (left[shard] ?? 0)
      return { from: shard, amount: amount - (amount % STEP), changedTs }
    })
  if (open !== null) {
    const age = askedAt - open.decidedTs
    const isThere = free.some(
      ({ from, amount }) => from === open.from && amount >= open.amount
    )
    if (open.to === here && isThere && age < LONGEST_RETRY_MS) return "again"
    return age < LONGEST_LAG_MS ? null : "give up"
  }
  const [next] = free
    .filter(
      ({ from, amount, changedTs }) =>
        amount >= LEAST &&
        // Cash that has only just come may be what a person moved there, and the list does not say so yet.
        askedAt - changedTs >= SETTLE_MS &&
        askedAt >= Math.max(waitsUntil(transfers, from), waits(from))
    )
    .sort((a, b) => b.amount - a.amount)
  return next ? { from: next.from, amount: next.amount } : null
}

/** Kalshi's exchanges as the live log calls them. */
export const exchangeName = (shard: number): string =>
  shard === 0
    ? "Kalshi's main exchange"
    : shard === 2
      ? "Kalshi's crypto exchange"
      : `Kalshi's exchange number ${shard}`

export const cashWords = (micros: Micros): string =>
  `$${(micros / DOLLAR).toFixed(2)}`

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
