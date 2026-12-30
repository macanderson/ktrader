/**
 * What the bot keeps so that it can say how much of the edge that a rule expected
 * really arrived: `@ktrader/core/edge-track` has the measure and what it does to
 * the stakes. These are the steps on the books, kept apart from the trader so that
 * each can be tested with plain numbers.
 *
 * An order that opens is noted with the edge the rule expected of one contract when
 * it was sent. Its fills add up, by market and run, to what the rule expected of
 * everything the run bought there. When the market has its result, what the run
 * made there is known, and the two go into the tally of the run's strategy. A sale
 * before the close is no order that opens: what it brought is part of what the run
 * made.
 *
 * A market is measured whole or not at all. Where the rule had no odds for one of
 * the run's buys, or the run had bought there before anything was noted, nobody
 * can tell which contracts made what, so that market is left out.
 */
import type { EdgeTally, Micros, Position, Qty, Side } from "@ktrader/core"
import { addTrade, CONTRACT, NO_TALLY } from "@ktrader/core"
import { settlePosition } from "@ktrader/core/risk/account"

/** What one run has bought on one market so far. */
export interface OpenEdge {
  /** The tally that it will count in. */
  key: string
  /** The orders that bought, each named once. */
  ids: string[]
  qty: Qty
  /** What the rule expected of all of it. */
  expected: Micros
  /** True when the run also bought there without a known edge. Then the market is not measured. */
  mixed: boolean
}

export interface EdgeBooks {
  /** By strategy and kind of money: the tally of its settled trades. */
  tallies: Record<string, EdgeTally>
  /** By our own order id, for every order that opens: its tally, and the edge the rule expected of one contract when it was sent. Null when the rule had no odds for it. Kept as long as the order. */
  orders: Record<string, { key: string; edge: Micros | null }>
  /** By market and then by run, until the market has its result. */
  open: Record<string, Record<string, OpenEdge>>
}

export const NO_EDGE: EdgeBooks = { tallies: {}, orders: {}, open: {} }

/** Notes an order that opens a position, with the edge the rule expected of one contract. */
export const noteOpening = (
  books: EdgeBooks,
  clientId: string,
  key: string,
  edge: Micros | null
): EdgeBooks => ({
  ...books,
  orders: { ...books.orders, [clientId]: { key, edge } },
})

/**
 * Counts a fill of an order that opens. A fill of any other order changes nothing here.
 *
 * @param tradedBefore Whether the run had traded that market before this fill.
 */
export function noteBought(
  books: EdgeBooks,
  fill: { ticker: string; runId: string; clientId: string; qty: Qty },
  tradedBefore: boolean
): EdgeBooks {
  const { ticker, runId, clientId, qty } = fill
  const noted = books.orders[clientId]
  if (noted === undefined) return books
  const runs = books.open[ticker] ?? {}
  const from: OpenEdge = runs[runId] ?? {
    key: noted.key,
    ids: [],
    qty: 0,
    expected: 0,
    // What the run bought there before anything was noted cannot be told apart from this at the result.
    mixed: tradedBefore,
  }
  const next: OpenEdge =
    from.mixed || noted.edge === null
      ? { ...from, mixed: true }
      : {
          ...from,
          ids: from.ids.includes(clientId) ? from.ids : [...from.ids, clientId],
          qty: from.qty + qty,
          expected: from.expected + Math.round((noted.edge * qty) / CONTRACT),
        }
  return {
    ...books,
    open: { ...books.open, [ticker]: { ...runs, [runId]: next } },
  }
}

/**
 * Books the result of a market into the tallies.
 *
 * @param positions What each run held on the market before the result: the fills of its own orders alone.
 * @param halfLifeDays After how many days a settled order counts half.
 */
export function settleEdge(
  books: EdgeBooks,
  ticker: string,
  positions: Readonly<Record<string, Position>>,
  result: Side,
  now: number,
  halfLifeDays: number
): EdgeBooks {
  const { [ticker]: runs, ...open } = books.open
  if (runs === undefined) return books
  const tallies = { ...books.tallies }
  for (const [runId, bought] of Object.entries(runs)) {
    const position = positions[runId]
    if (bought.mixed || position === undefined) continue
    const { realized, fees } = settlePosition(position, result)
    tallies[bought.key] = addTrade(
      tallies[bought.key] ?? NO_TALLY,
      {
        ts: now,
        orders: bought.ids.length,
        qty: bought.qty,
        expected: bought.expected,
        made: realized - fees,
      },
      halfLifeDays
    )
  }
  return { ...books, tallies, open }
}

/** The books without the orders that are over and without the markets that nobody waits for. */
export function forgetEdge(
  books: EdgeBooks,
  orders: ReadonlySet<string>,
  markets: ReadonlySet<string>
): EdgeBooks {
  const kept = <T>(by: Record<string, T>, live: ReadonlySet<string>) =>
    Object.fromEntries(Object.entries(by).filter(([name]) => live.has(name)))
  const isSame =
    Object.keys(books.orders).every((id) => orders.has(id)) &&
    Object.keys(books.open).every((ticker) => markets.has(ticker))
  return isSame
    ? books
    : {
        ...books,
        orders: kept(books.orders, orders),
        open: kept(books.open, markets),
      }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value)

const isTally = (value: unknown): value is EdgeTally =>
  isRecord(value) &&
  Object.keys(NO_TALLY).every((name) => isNumber(value[name]))

const isNoted = (value: unknown): value is EdgeBooks["orders"][string] =>
  isRecord(value) &&
  typeof value.key === "string" &&
  (value.edge === null || isNumber(value.edge))

const isOpen = (value: unknown): value is OpenEdge =>
  isRecord(value) &&
  typeof value.key === "string" &&
  Array.isArray(value.ids) &&
  value.ids.every((id) => typeof id === "string") &&
  isNumber(value.qty) &&
  isNumber(value.expected) &&
  typeof value.mixed === "boolean"

const only = <T>(
  value: unknown,
  is: (one: unknown) => one is T
): Record<string, T> =>
  Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).filter(
      (entry): entry is [string, T] => is(entry[1])
    )
  )

/**
 * The edge books as they were saved, as far as they can be read. A bot from
 * before there were any saved none, and then the measuring starts now.
 */
export function edgeBooksOf(value: unknown): EdgeBooks {
  if (!isRecord(value)) return NO_EDGE
  const runs = (one: unknown): one is Record<string, OpenEdge> =>
    isRecord(one) && Object.values(one).every(isOpen)
  return {
    tallies: only(value.tallies, isTally),
    orders: only(value.orders, isNoted),
    open: only(value.open, runs),
  }
}
