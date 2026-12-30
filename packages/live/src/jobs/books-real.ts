/** The bot with real money: its days and its cash against the account at Kalshi. See `books.ts`. */
import type { Qty } from "@ktrader/core"
import {
  compareAccount,
  endedDays,
  isCashOff,
} from "@ktrader/core/records/books-check"
import type {
  OrderBooks,
  PublishedResult,
  Settlement,
} from "@ktrader/core/records/books-check"
import type { BotOwner, Db } from "@ktrader/db"
import { readBotStatus } from "@ktrader/db"
import {
  listBookedOrders,
  listRunStarts,
  readBooksCheck,
  saveBooksCheck,
} from "@ktrader/db/books-check"
import { isOrderOf } from "@ktrader/db/deleted-runs"
import {
  readFills,
  readOrderNames,
  readSettlements,
} from "@ktrader/kalshi/account-record"
import type { FillReport } from "@ktrader/kalshi/order-wire"

import { compareCash } from "./books-cash"
import { AFTER_MS, daysDue, didWith, NEVER, readBooks } from "./books-days"
import type { BooksRequest, SideDid } from "./books-days"
import type { PublishedResults } from "./books-published"

const DAY = 24 * 60 * 60_000

export async function compareReal(
  request: BooksRequest,
  db: Db,
  owner: BotOwner,
  published: PublishedResults
): Promise<SideDid> {
  const { store, clock, viewer, account, signal } = request
  const now = clock.now()
  const runs = await listRunStarts(db, viewer, "live")
  const [first] = runs
  if (!first) return NEVER
  const saved = await readBooksCheck(store, owner)
  const due = daysDue(saved, first.startedTs, now)
  const [oldest] = due
  if (!oldest) {
    if (saved?.problem) await saveBooksCheck(store, owner, {})
    return didWith([])
  }
  if ("problem" in account) throw new Error(account.problem)
  const { rest, subaccount } = account

  // A day more, so that no order is cut in two at midnight.
  const range = { subaccount, fromTs: oldest.from - DAY, signal }
  const [orders, books, fills, settlements] = await Promise.all([
    listBookedOrders(db, viewer, "live", range.fromTs),
    readBooks(request, db, "live", oldest.from),
    readFills(rest, range),
    readSettlements(rest, range),
  ])
  const booked = new Set(orders.map(({ orderId }) => orderId))
  const strange = fills.filter(({ orderId }) => !booked.has(orderId))
  // An order that ktrader has no fill of was either placed by a person or is missing in the books. Its other name tells.
  const names =
    strange.length === 0
      ? []
      : await readOrderNames(rest, { ...range, fromTs: range.fromTs - DAY })
  // The run that is on may not be in the database yet, when that did not answer.
  const running = (await readBotStatus(store, owner))?.runId ?? null
  const runIds = [...runs.map(({ id }) => id), ...(running ? [running] : [])]
  const lost = new Set(
    names
      .filter(
        ({ clientId }) =>
          clientId !== null && runIds.some((id) => isOrderOf(clientId, id))
      )
      .map(({ orderId }) => orderId)
  )

  // Without a gap, because a result that came late shows on a later day.
  const days = endedDays(oldest.from, now - AFTER_MS)
  const closes = new Map(
    books.markets.map(({ ticker, closeTs }) => [ticker, closeTs])
  )
  const paid = settlements.flatMap(
    ({ ticker, ts, result }): PublishedResult[] =>
      result === null
        ? []
        : [{ ticker, closeTs: closes.get(ticker) ?? ts, settledTs: ts, result }]
  )
  const settled = new Set(paid.map(({ ticker }) => ticker))
  // Kalshi settles nothing where a person had closed what the bot held. The bot goes by the result all the same.
  await published.ask(
    books.heldBefore(now).filter((ticker) => !settled.has(ticker))
  )
  const found = compareAccount(
    due.map(({ day }) => day),
    {
      booked: { orders, markets: books.markets },
      kalshi: {
        orders: ordersOf(
          fills.filter(
            ({ orderId }) => booked.has(orderId) || lost.has(orderId)
          )
        ),
        settlements: [
          ...settlements,
          ...soldByHand(
            fills,
            [...published.known.values()].filter(
              ({ ticker }) => !settled.has(ticker)
            )
          ),
        ],
      },
    },
    clock.now(),
    books.profits(
      days,
      new Map([
        ...published.known,
        ...paid.map((one) => [one.ticker, one] as const),
      ])
    )
  )
  await saveBooksCheck(store, owner, { days: found })
  return didWith(found)
}

/**
 * The markets that Kalshi settled with nothing left in the account, although the bot had
 * not sold: a person did. No payout is missing there, and the bot still goes by the result.
 */
function soldByHand(
  fills: readonly FillReport[],
  published: readonly PublishedResult[]
): Settlement[] {
  const left = new Map<string, Qty>()
  for (const { ticker, book, qty } of fills)
    left.set(ticker, (left.get(ticker) ?? 0) + (book === "bid" ? qty : -qty))
  return published.flatMap(({ ticker, closeTs, result }) =>
    result !== null && left.get(ticker) === 0
      ? [{ ticker, ts: closeTs, result, held: null, paid: null }]
      : []
  )
}

/** Kalshi's fills added up for each order. */
function ordersOf(fills: readonly FillReport[]): OrderBooks[] {
  const orders = new Map<string, OrderBooks>()
  for (const { orderId, ticker, ts, book, qty, price, fee } of fills) {
    const known = orders.get(orderId)
    orders.set(orderId, {
      orderId,
      ticker,
      ts: Math.min(ts, known?.ts ?? ts),
      qty: (known?.qty ?? 0) + (book === "bid" ? qty : -qty),
      value: (known?.value ?? 0) + price * qty,
      fees: (known?.fees ?? 0) + fee,
    })
  }
  return [...orders.values()]
}

/** Once a day, and every hour while it differs, so that the page says when that is over. */
export async function compareRealCash(
  request: BooksRequest,
  owner: BotOwner
): Promise<void> {
  const { store, clock, account } = request
  const now = clock.now()
  const known = (await readBooksCheck(store, owner))?.cash ?? null
  const newestEnd = endedDays(now - 2 * DAY, now - AFTER_MS).at(-1)?.to ?? now
  if (known && known.ts >= newestEnd && !isCashOff(known)) return
  if ("problem" in account) throw new Error(account.problem)
  const cash = await compareCash(request, account, owner, known)
  if (cash) await saveBooksCheck(store, owner, { cash })
}
