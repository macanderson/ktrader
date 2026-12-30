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
export const LEAST: Micros = DOLLAR / 100
/** Kalshi takes hundredths of a cent. */
const STEP: Micros = 100
/** Kalshi's lists trail its exchanges a little. Nothing is decided on something this new. */
export const SETTLE_MS = 5_000
/** After this long a list that is still behind is not going to catch up. */
export const LONGEST_LAG_MS = 60_000
/** How far back the first look goes for what a person moved by hand. */
const FIRST_LOOK_MS = 24 * 3_600_000
/** The wait after a move that failed or was refused. It doubles each time, up to the longest one. */
const RETRY_MS = 30_000
export const LONGEST_RETRY_MS = 3_600_000
/** How the name of each of the bot's moves begins, so that Kalshi's list tells them from a person's: "ktrd" in hexadecimal. */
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
  return last && failures > 0 ? last.createdTs + retryWait(failures) : -Infinity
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
