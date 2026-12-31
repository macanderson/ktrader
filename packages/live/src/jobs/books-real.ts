/** The bots with real money: their days against the accounts at Kalshi. Their cash: `books-cash.ts`. See `books.ts`. */
import type { Qty } from "@ktrader/core"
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
import type { AccountFill } from "@ktrader/kalshi/account-record"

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
  /** Everything on markets on which the bots may have bought earlier than that. */
  const lookBack = async (tickers: readonly string[]): Promise<Traded> => {
    if (tickers.length === 0) return { orders: [], fills: [], left: new Map() }
    const [all, older] = await Promise.all([
      readFillsOn(rest, { signal }, tickers),
      listBookedOrders(db, viewer, "live", range.fromTs - OPEN_MARKETS_MS),
    ])
    const its = older.filter(({ ticker }) => tickers.includes(ticker))
    const known = new Set([...ours, ...its.map(({ orderId }) => orderId)])
    return {
      orders: its,
      fills: all.filter(({ orderId }) => known.has(orderId)),
      left: leftByAccount(all, known),
    }
  }
  const rows = await readSettlementsIn(rest, accounts, range)
  const paidFor = new Set(rows.map(({ ticker }) => ticker))
  const traded = await withEarlier(
    {
      orders,
      fills: fills.filter(({ orderId }) => ours.has(orderId)),
      left: leftByAccount(fills, ours),
    },
    // Where all is in one account, nobody has to know what is where.
    accounts.length > 1 ? books.markets : [],
    ({ ticker, closeTs }) =>
      paidFor.has(ticker) ||
      (closeTs !== null && closeTs >= oldest.from && closeTs < now),
    lookBack
  )
  // A person can hold a market in another account than the bots, and what Kalshi paid there says nothing about them.
  const settlements = rows.filter(({ ticker, subaccount }) => {
    const left = traded.left.get(ticker)
    return !left || left.has(null) || left.has(subaccount)
  })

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
      booked: { orders: traded.orders, markets: books.markets },
      kalshi: {
        orders: ordersOf(traded.fills),
        settlements: [
          ...settlements,
          ...(await soldByHand(
            [
              ...open.flatMap((ticker) => {
                const one = published.known.get(ticker)
                return one && one.closeTs >= oldest.from ? [one] : []
              }),
              ...paidInPart(paid, settlements, traded.left),
            ],
            settlements,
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

/** What the bots traded: their orders as ktrader booked them, their fills at Kalshi, and what is left in which account. */
interface Traded {
  orders: readonly OrderBooks[]
  fills: readonly AccountFill[]
  left: ReadonlyMap<string, LeftIn>
}
type LookBack = (tickers: readonly string[]) => Promise<Traded>

/**
 * Adds what the bots traded earlier than `recent` goes back, for the markets of which it does
 * not have every contract. Kalshi pays each account on its own, so the check has to know
 * what is where. What the bots hold together does not tell: with as much of both sides in two
 * accounts that is nothing, and one of them is paid.
 *
 * @param isDue Whether the market ends, or was paid, on a day that is compared.
 */
async function withEarlier(
  recent: Traded,
  markets: readonly MarketBooks[],
  isDue: (market: MarketBooks) => boolean,
  lookBack: LookBack
): Promise<Traded> {
  const known = new Map<string, Qty>()
  for (const { ticker, qty } of recent.orders)
    known.set(ticker, (known.get(ticker) ?? 0) + Math.abs(qty))
  const tickers = markets
    .filter((one) => one.traded !== (known.get(one.ticker) ?? 0) && isDue(one))
    .map(({ ticker }) => ticker)
  if (tickers.length === 0) return recent
  const all = await lookBack(tickers)
  const isOther = ({ ticker }: { ticker: string }) => !tickers.includes(ticker)
  return {
    orders: [...recent.orders.filter(isOther), ...all.orders],
    fills: [...recent.fills.filter(isOther), ...all.fills],
    left: new Map([...recent.left, ...all.left]),
  }
}

type SettledIn = Settlement & { subaccount: number | null }

/** The markets that Kalshi paid in one account of the bots and not in another one in which they hold it, too. */
const paidInPart = (
  results: readonly PublishedResult[],
  settlements: readonly SettledIn[],
  left: ReadonlyMap<string, LeftIn>
): PublishedResult[] =>
  [...new Map(results.map((one) => [one.ticker, one])).values()].filter(
    ({ ticker }) =>
      [...(left.get(ticker) ?? [])].some(
        ([account, { own }]) =>
          account !== null &&
          own !== 0 &&
          !settlements.some(
            (row) => row.ticker === ticker && row.subaccount === account
          )
      )
  )

/**
 * The accounts in which Kalshi settled nothing because nothing was left there, although the bot
 * had not sold: a person did. No payout is missing there, and the bot still goes by the
 * result. It takes every fill on these markets to tell, however long before the close it had bought.
 */
async function soldByHand(
  unpaid: readonly PublishedResult[],
  settlements: readonly SettledIn[],
  lookBack: LookBack
): Promise<SettledIn[]> {
  const ended = unpaid.filter(({ result }) => result !== null)
  const { left } = await lookBack(ended.map(({ ticker }) => ticker))
  return ended.flatMap(({ ticker, closeTs, result }) =>
    [...(left.get(ticker) ?? [])].flatMap(([subaccount, { all }]) =>
      all === 0 &&
      !settlements.some(
        (row) => row.ticker === ticker && row.subaccount === subaccount
      )
        ? [{ ticker, subaccount, ts: closeTs, result, held: null, paid: null }]
        : []
    )
  )
}

/** Kalshi's fills added up for each order. */
function ordersOf(fills: readonly AccountFill[]): OrderBooks[] {
  const orders = new Map<string, OrderBooks>()
  for (const fill of fills) {
    const { orderId, ticker, ts, book, qty, price, fee, subaccount } = fill
    const known = orders.get(orderId)
    orders.set(orderId, {
      orderId,
      ticker,
      ts: Math.min(ts, known?.ts ?? ts),
      qty: (known?.qty ?? 0) + (book === "bid" ? qty : -qty),
      value: (known?.value ?? 0) + price * qty,
      fees: (known?.fees ?? 0) + fee,
      subaccount,
    })
  }
  return [...orders.values()]
}
