/** The bots with real money: their days against the accounts at Kalshi. Their cash: `books-cash.ts`. See `books.ts`. */
import { compareAccount, endedDays } from "@ktrader/core/records/books-check"
import type {
  MarketBooks,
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
  readAllCash,
  readFills,
  readFillsOn,
  readOrderNames,
} from "@ktrader/kalshi/account-record"
import type { FillReport } from "@ktrader/kalshi/order-wire"

import { checkKey, leftByAccount, readSettlementsIn } from "./books-account"
import type { LeftIn } from "./books-account"
import {
  AFTER_MS,
  daysDue,
  didWith,
  NEVER,
  OPEN_MARKETS_MS,
  OVERDUE_MS,
  readBooks,
  realBots,
} from "./books-days"
import type { BooksRequest, SideDid } from "./books-days"
import type { PublishedResults } from "./books-published"

const DAY = 24 * 60 * 60_000

/** @param owner With whom the days are kept. They are about all bots with real money together, in whichever accounts at Kalshi they traded. */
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
  const { rest } = account

  // A day more, so that no order is cut in two at midnight.
  const range = { fromTs: oldest.from - DAY, signal }
  const [orders, books, fills, accounts, bots] = await Promise.all([
    listBookedOrders(db, viewer, "live", range.fromTs),
    readBooks(request, db, "live", oldest.from),
    readFills(rest, range),
    readAllCash(rest, signal).then((all) => [
      ...new Set(all.map(({ subaccount }) => subaccount)),
    ]),
    // A run that is on may not be in the database yet, when that did not answer.
    realBots(request).then((bots) =>
      Promise.all(
        bots.map((bot) => readBotStatus(store, ownerOfBot(viewer, bot)))
      )
    ),
  ])
  const booked = new Set(orders.map(({ orderId }) => orderId))
  const filled = new Set(fills.map(({ orderId }) => orderId))
  const until = Math.max(...due.map(({ to }) => to))
  if (orders.some(({ orderId, ts }) => ts < until && !filled.has(orderId)))
    checkKey(accounts, bots)
  const strange = fills.filter(({ orderId }) => !booked.has(orderId))
  // An order that ktrader has no fill of was either placed by a person or is missing in the books. Its other name tells.
  const names =
    strange.length === 0
      ? []
      : await readOrderNames(rest, { ...range, fromTs: range.fromTs - DAY })
  const runIds = [
    ...runs.map(({ id }) => id),
    ...bots.flatMap((status) => status?.runId ?? []),
  ]
  const lost = new Set(
    names
      .filter(
        ({ clientId }) =>
          clientId !== null && runIds.some((id) => isOrderOf(clientId, id))
      )
      .map(({ orderId }) => orderId)
  )

  const ours = new Set([...booked, ...lost])
  const traded = leftByAccount(fills, ours)
  /** The same for markets on which the bots may have bought earlier than that. */
  const lookBack: LookBack = async (tickers) => {
    if (tickers.length === 0) return new Map<string, LeftIn>()
    const [all, older] = await Promise.all([
      readFillsOn(rest, { signal }, tickers),
      listBookedOrders(db, viewer, "live", range.fromTs - OPEN_MARKETS_MS),
    ])
    return leftByAccount(
      all,
      new Set([...ours, ...older.map(({ orderId }) => orderId)])
    )
  }
  const settlements = await settlementsOfBots(
    await readSettlementsIn(rest, accounts, range),
    books.markets,
    traded,
    lookBack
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
        orders: ordersOf(fills.filter(({ orderId }) => ours.has(orderId))),
        settlements: [
          ...settlements,
          ...(await soldByHand(
            open.flatMap((ticker) => {
              const one = published.known.get(ticker)
              return one && one.closeTs >= oldest.from ? [one] : []
            }),
            lookBack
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

type LookBack = (tickers: readonly string[]) => Promise<Map<string, LeftIn>>

/**
 * The settlements in the accounts in which the bots traded the market. A person can hold it
 * in another one, and what Kalshi paid there says nothing about the bots.
 */
async function settlementsOfBots<T extends Settlement & { subaccount: number }>(
  rows: readonly T[],
  markets: readonly MarketBooks[],
  traded: ReadonlyMap<string, LeftIn>,
  lookBack: LookBack
): Promise<T[]> {
  const elsewhere = new Set(
    rows
      .filter(({ ticker, subaccount }) => !traded.get(ticker)?.has(subaccount))
      .map(({ ticker }) => ticker)
  )
  const before = await lookBack(
    markets
      .filter(
        ({ ticker, held }) =>
          held !== 0 && elsewhere.has(ticker) && !traded.has(ticker)
      )
      .map(({ ticker }) => ticker)
  )
  return rows.filter(({ ticker, subaccount }) => {
    const left = traded.get(ticker) ?? before.get(ticker)
    return !left || left.has(null) || left.has(subaccount)
  })
}

/**
 * The markets that Kalshi settled with nothing left in the account of the bot, although it
 * had not sold: a person did. No payout is missing there, and the bot still goes by the
 * result. It takes every fill on them to tell, however long before the close it had bought.
 */
async function soldByHand(
  unpaid: readonly PublishedResult[],
  lookBack: LookBack
): Promise<Settlement[]> {
  const ended = unpaid.filter(({ result }) => result !== null)
  const left = await lookBack(ended.map(({ ticker }) => ticker))
  return ended.flatMap(({ ticker, closeTs, result }) => {
    const there = [...(left.get(ticker)?.values() ?? [])]
    return there.length > 0 && there.every((qty) => qty === 0)
      ? [{ ticker, ts: closeTs, result, held: null, paid: null }]
      : []
  })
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
