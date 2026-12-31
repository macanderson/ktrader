/**
 * What the bot makes of Kalshi's two lists: the cash of the account on each of its
 * exchanges, and the transfers between them. `cash-moves.ts` asks for them and acts.
 *
 * Everything here is pure. Nothing reads a clock.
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

/** Cash that somebody else than the bot moved to an exchange, as far as it is still there. */
export interface LeftCash {
  shard: number
  amount: Micros
  /** When it was moved there. A day later it is cash like any other. */
  ts: number
}

/** What the bot's saved books hold about it. */
export interface CashBooks {
  open: OpenMove | null
  /** The newest transfer that `left` has counted. Null before the first one. */
  seen: string | null
  /** The bot leaves this where it is. The oldest first. */
  left: readonly LeftCash[]
}

/** Kalshi's two lists. The balances are asked for first, so the transfers behind them are in the other one. */
export interface CashLists {
  places: readonly CashPlace[]
  /** The newest first. */
  transfers: readonly CashTransfer[]
  askedAt: number
}

export const NO_MOVES: CashBooks = { open: null, seen: null, left: [] }

/** Less than a cent is not worth a request. */
export const LEAST: Micros = DOLLAR / 100
/** Kalshi takes hundredths of a cent. */
const STEP: Micros = 100
/** Kalshi's lists trail its exchanges a little. Nothing is decided on something this new. */
export const SETTLE_MS = 5_000
/** After this long a list that is still behind is not going to catch up. */
export const LONGEST_LAG_MS = 60_000
/**
 * How long the bot leaves cash where somebody else moved it: time enough to pay it out or
 * to trade with it by hand. Not for good, because Kalshi also moves cash by itself, for
 * each order that is placed in its app or on its page and does not find enough there:
 * https://docs.kalshi.com/getting_started/exchange_sharding. What such an order does not
 * use stays there, and Kalshi's list does not say who asked for a transfer.
 */
const LEAVE_MS = 24 * 3_600_000
/** The wait after a move that failed or was refused. It doubles each time, up to the longest one. */
const RETRY_MS = 30_000
export const LONGEST_RETRY_MS = 3_600_000
/** How the name of each of the bot's moves begins, so that Kalshi's list tells them from everybody else's: "ktrd" in hexadecimal. */
const MARK = "6b747264-"

/** The name of a new move. `uuid` is a random one. */
export const moveName = (uuid: string): string => MARK + uuid.slice(MARK.length)

const isByBot = ({ clientId }: CashTransfer): boolean =>
  clientId?.startsWith(MARK) ?? false

export const retryWait = (failures: number): number =>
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

/** The same with no more than `most` on `shard`. What came there first is gone first. */
function atMost(
  left: readonly LeftCash[],
  shard: number,
  most: Micros
): LeftCash[] {
  let room = Math.max(0, most)
  return left
    .toReversed()
    .flatMap((one) => {
      if (one.shard !== shard) return [one]
      const amount = Math.min(one.amount, room)
      room -= amount
      return amount > 0 ? [{ ...one, amount }] : []
    })
    .toReversed()
}

const leftOn = (left: CashBooks["left"], shard: number): Micros =>
  left.reduce((sum, one) => (one.shard === shard ? sum + one.amount : sum), 0)

/** The cash on an exchange that the bot may bring to its own. */
export const freeOn = (
  { shard, cash }: Pick<CashPlace, "shard" | "cash">,
  left: CashBooks["left"]
): Micros => Math.max(0, cash - leftOn(left, shard))

/** What somebody else than the bot has moved to an exchange other than `here` within a day, and what is still there of it, after these lists. The same lists again change nothing. */
export function leftAfter(
  { seen, left }: CashBooks,
  { places, transfers, askedAt }: CashLists,
  here: number
): CashBooks["left"] {
  const known = transfers.findIndex(({ id }) => id === seen)
  const news =
    known === -1
      ? transfers.filter(({ createdTs }) => askedAt - createdTs < LEAVE_MS)
      : transfers.slice(0, known)
  let still: readonly LeftCash[] = left
  for (const one of news.toReversed()) {
    if (isByBot(one) || one.status !== "complete") continue
    const { from, to, amount, createdTs } = one
    still = [
      ...atMost(still, from, leftOn(still, from) - amount),
      { shard: to, amount, ts: createdTs },
    ]
  }
  still = still.filter(
    ({ shard, ts }) => shard !== here && askedAt - ts < LEAVE_MS
  )
  for (const { shard, cash } of places) still = atMost(still, shard, cash)
  return still.filter(({ shard }) => places.some((one) => one.shard === shard))
}

/** A transfer that Kalshi has had on its way for so long that something is wrong with it. Nothing else can be moved before it is over. */
export const slowTransfer = ({
  transfers,
  askedAt,
}: CashLists): CashTransfer | null =>
  transfers.find(
    ({ status, createdTs }) =>
      status === "pending" && askedAt - createdTs >= LONGEST_LAG_MS
  ) ?? null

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
  return last && failures > 0 ? last.createdTs + retryWait(failures) : -Infinity
}

/**
 * The next move on lists that are clear: everything that nobody left on one of the other
 * exchanges, the largest sum first. A move that is still open and that no list knows
 * goes out again as it is. It ends as `gone` when its cash is not there any more, or is
 * wanted somewhere else, and the list has had the time to know it. It ends as `no end`
 * when nothing came of it for an hour.
 *
 * @param waits Until when nothing is moved from an exchange, beside what the list says.
 */
export function nextMove(
  { open, left }: CashBooks,
  { places, transfers, askedAt }: CashLists,
  here: number,
  waits: (from: number) => number = () => -Infinity
): Pick<OpenMove, "from" | "amount"> | "again" | "gone" | "no end" | null {
  const free = places
    .filter(({ shard }) => shard !== here)
    .map((place) => {
      const amount = freeOn(place, left)
      const { shard: from, changedTs } = place
      return { from, amount: amount - (amount % STEP), changedTs }
    })
  if (open !== null) {
    const age = askedAt - open.decidedTs
    const isThere = free.some(
      ({ from, amount }) => from === open.from && amount >= open.amount
    )
    if (open.to === here && isThere)
      return age < LONGEST_RETRY_MS ? "again" : "no end"
    return age < LONGEST_LAG_MS ? null : "gone"
  }
  const [next] = free
    .filter(
      ({ from, amount, changedTs }) =>
        amount >= LEAST &&
        // Cash that has only just come may be what somebody else moved there, and the list does not say so yet.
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
      ? "Kalshi's exchange for crypto predictions"
      : `Kalshi's exchange number ${shard}`

export const cashWords = (micros: Micros): string =>
  `$${(micros / DOLLAR).toFixed(2)}`
