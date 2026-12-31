/** The bots with real money: their days against the account at Kalshi. Their cash: `books-cash.ts`. See `books.ts`. */
import type { Qty } from "@ktrader/core"
import { compareAccount, endedDays } from "@ktrader/core/records/books-check"
import type {
  OrderBooks,
  PublishedResult,
  Settlement,
} from "@ktrader/core/records/books-check"
import type { BotOwner, Db } from "@ktrader/db"
import { ownerOfBot, readBotStatus } from "@ktrader/db"
import {
  listBookedOrders,
  listRunStarts,
  readBooksCheck,
  saveBooksCheck,
} from "@ktrader/db/books-check"
import { isOrderOf } from "@ktrader/db/deleted-runs"
import {
  readFills,
  readFillsOn,
  readOrderNames,
  readSettlements,
} from "@ktrader/kalshi/account-record"
import type { FillReport } from "@ktrader/kalshi/order-wire"

import type { AccountToRead } from "./books-account"
import {
  AFTER_MS,
  daysDue,
  didWith,
  NEVER,
  OVERDUE_MS,
  readBooks,
  realBots,
} from "./books-days"
import type { BooksRequest, SideDid } from "./books-days"
import type { PublishedResults } from "./books-published"

const DAY = 24 * 60 * 60_000

/** @param owner With whom the days are kept. They are about all bots with real money together, as they trade one account. */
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
    if (saved?.problem) await saveBooksCheck(store, owner, { problem: null })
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
  // A run that is on may not be in the database yet, when that did not answer.
  const running = await Promise.all(
    (await realBots(request)).map((bot) =>
      readBotStatus(store, ownerOfBot(viewer, bot))
    )
  )
  const runIds = [
    ...runs.map(({ id }) => id),
    ...running.flatMap((status) => status?.runId ?? []),
  ]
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
  const open = books.heldBefore(now).filter((ticker) => !settled.has(ticker))
  const isAsked = await published.ask(open)
  const unasked = isAsked
    ? []
    : open.filter((ticker) => !published.known.has(ticker))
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
          ...(await soldByHand(
            account,
            open.flatMap((ticker) => {
              const one = published.known.get(ticker)
              return one && one.closeTs >= oldest.from ? [one] : []
            }),
            signal
          )),
        ],
        unasked: new Set(unasked),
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
  if (isAsked) {
    await saveBooksCheck(store, owner, { days: found, problem: null })
    return didWith(found)
  }
  /** Which days nobody can judge without those results: the profit of a run needs all that ended before. */
  const unsureFrom = Math.min(
    ...unasked.map((ticker) => closes.get(ticker) ?? 0)
  )
  const unsure = due.filter(({ to }) => unsureFrom < to + AFTER_MS)
  const before = new Map((saved?.days ?? []).map((one) => [one.day, one]))
  // An earlier look at such a day knew at least as much, and what it found must not get lost.
  const kept = new Set(
    unsure.flatMap(({ day }) => (before.has(day) ? [day] : []))
  )
  const fresh = found.filter(({ day }) => !kept.has(day))
  await saveBooksCheck(store, owner, { days: fresh, problem: null })
  const overdue = unsure.find(
    ({ day, to }) => before.get(day)?.waiting !== 0 && now - to > OVERDUE_MS
  )
  return {
    ...didWith(fresh),
    state: "busy",
    ...(overdue && { overdue: overdue.day }),
  }
}

/**
 * The markets that Kalshi settled with nothing left in the account, although the bot had
 * not sold: a person did. No payout is missing there, and the bot still goes by the result.
 * It takes every fill on them to tell, however long before the close the bot had bought.
 */
async function soldByHand(
  { rest, subaccount }: AccountToRead,
  unpaid: readonly PublishedResult[],
  signal?: AbortSignal
): Promise<Settlement[]> {
  const ended = unpaid.filter(({ result }) => result !== null)
  const left = new Map<string, Qty>()
  for (const { ticker, book, qty } of await readFillsOn(
    rest,
    { subaccount, signal },
    ended.map(({ ticker }) => ticker)
  ))
    left.set(ticker, (left.get(ticker) ?? 0) + (book === "bid" ? qty : -qty))
  return ended.flatMap(({ ticker, closeTs, result }) =>
    left.get(ticker) === 0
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
