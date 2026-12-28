/**
 * A paper exchange behind a bad line, for tests. Nothing in the app imports this.
 *
 * The exchange itself is honest: a paper exchange that hears the true market. What
 * goes wrong is everything between it and whoever trades:
 *
 * - An order, a cancel or a renewal can get lost on the way there.
 * - The exchange can turn an order down for no reason of ours.
 * - News about an order or a trade can come late, twice, out of order or never.
 * - The lists of orders and trades can fail, and they can be a moment old.
 *
 * All of it is decided by the random source that is passed in, so one seed always
 * gives the same bad day.
 */
import type { Fill, Order, OrderRequest } from "../orders"
import type { LiveEvent } from "../stream"
import type { Random } from "../testing/random"
import type { PaperEvent, PaperExchange } from "./paper-exchange"

/** How often each thing goes wrong, as a chance between 0 and 1. */
export interface Faults {
  /** The exchange turns an order down. */
  reject: number
  /** An order, a cancel or a renewal never arrives. */
  loseRequest: number
  /** A piece of news never arrives. */
  loseNews: number
  /** A piece of news arrives twice. */
  repeatNews: number
  /** A piece of news takes seconds instead of a moment. */
  lateNews: number
  /** The lists cannot be read. */
  failLists: number
}

/** A line on which nothing goes wrong. */
export const NO_FAULTS: Faults = {
  reject: 0,
  loseRequest: 0,
  loseNews: 0,
  repeatNews: 0,
  lateNews: 0,
  failLists: 0,
}

/** News as it usually travels, in milliseconds, and when it is late. */
export const QUICK_NEWS_MS = 800
export const LATE_NEWS_MS = 8_000
/** The lists show the exchange as it was up to this long ago. */
export const STALE_LISTS_MS = 1_000

/** What the exchange tells about an order or a trade of ours. */
export type News = Extract<PaperEvent, { type: "order" | "fill" }>

/** The exchange's own record of our orders and trades at the moment `asOf`. */
export interface Lists {
  asOf: number
  /** Every order that the exchange took in, whatever became of it. One that it turned down is not among them. */
  orders: Order[]
  fills: Fill[]
}

export interface UnreliableExchange {
  /** The exchange behind the line, for whoever checks the test. Never talk to it directly. */
  readonly paper: PaperExchange
  /** Everything that really happened at the exchange, in the order it happened. */
  readonly happened: readonly PaperEvent[]
  /** Tells the exchange what the market does. It always hears that on time. */
  push(event: LiveEvent, now: number): void
  /** Lets time pass and returns the news that gets through by now, in the order it arrives. */
  advance(now: number): News[]
  place(request: OrderRequest, now: number): void
  cancel(clientId: string, now: number): void
  renew(clientId: string, expiresTs: number, now: number): void
  /** Null when the lists cannot be read right now. */
  lists(now: number): Lists | null
  /** The lists as they are now, with nothing going wrong. For the end of a test. */
  finalLists(now: number): Lists
}

export function createUnreliableExchange(
  paper: PaperExchange,
  faults: Faults,
  random: Random
): UnreliableExchange {
  const chance = (p: number): boolean => random.uniform() < p
  const happened: PaperEvent[] = []
  /** News on its way, with the moment it gets through. */
  let onTheWay: { at: number; news: News }[] = []
  let turnedDown = 0

  function post(news: News): void {
    if (chance(faults.loseNews)) return
    const copies = chance(faults.repeatNews) ? 2 : 1
    for (let copy = 0; copy < copies; copy++) {
      const most = chance(faults.lateNews) ? LATE_NEWS_MS : QUICK_NEWS_MS
      const at = news.ts + Math.floor(random.uniform() * most)
      onTheWay.push({ at, news })
    }
  }

  function note(events: readonly PaperEvent[]): void {
    for (const event of events) {
      happened.push(event)
      if (event.type !== "settled") post(event)
    }
  }

  function listsAt(asOf: number): Lists {
    const orders = new Map<string, Order>()
    const fills: Fill[] = []
    for (const event of happened) {
      if (event.ts > asOf) continue
      if (event.type === "order" && event.order.orderId !== null)
        orders.set(event.order.clientId, event.order)
      if (event.type === "fill") fills.push(event.fill)
    }
    return { asOf, orders: [...orders.values()], fills }
  }

  return {
    paper,
    happened,
    push: (event, now) => note(paper.push(event, now)),
    advance(now) {
      note(paper.advance(now))
      const due = onTheWay.filter(({ at }) => at <= now)
      onTheWay = onTheWay.filter(({ at }) => at > now)
      // Sorting keeps the order of two that are due at the same moment.
      return due.sort((a, b) => a.at - b.at).map(({ news }) => news)
    },
    place(request, now) {
      if (chance(faults.loseRequest)) return
      if (chance(faults.reject)) {
        const order: Order = {
          ...request,
          orderId: null,
          status: "rejected",
          filledQty: 0,
          avgPrice: null,
          fees: 0,
          createdTs: now,
          updatedTs: now,
          error: `The exchange turned it down (${++turnedDown}).`,
        }
        return post({ type: "order", ts: now, order })
      }
      paper.place(request, now)
    },
    cancel(clientId, now) {
      if (!chance(faults.loseRequest)) paper.cancel(clientId, now)
    },
    renew(clientId, expiresTs, now) {
      if (!chance(faults.loseRequest)) paper.renew(clientId, expiresTs, now)
    },
    lists(now) {
      if (chance(faults.failLists)) return null
      return listsAt(now - Math.floor(random.uniform() * STALE_LISTS_MS))
    },
    finalLists: listsAt,
  }
}
