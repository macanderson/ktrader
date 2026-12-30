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
 * can tell which contracts made what, so that market is left out. So is a market
 * where the books took what the exchange holds: `leaveOut`.
 *
 * A signal whose order did not leave for want of money counts too: as one contract
 * at the price the rule saw, held to the result. So a strategy that cannot trade
 * goes on showing whether its edge arrives, and its stakes can come back.
 */
import type {
  EdgeTally,
  Ending,
  Micros,
  Position,
  Qty,
  Side,
  UnboughtContract,
} from "@ktrader/core"
import { addTrade, CONTRACT, NO_TALLY, unboughtMade } from "@ktrader/core"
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

/** A signal that no order went out for, as one contract. */
export interface UnboughtSignal extends UnboughtContract {
  /** The tally that it will count in. */
  key: string
  /**
   * Names the signal among those of its market, so that it counts once: the turn
   * it came in, or its side for a rule that does not buy in turns. Where a bot
   * trades several strategies at once, the strategy's name stands before it.
   */
  id: string
  /**
   * Whether its rule buys in turns. A rule that does not asks until its order
   * leaves, and the order that then buys is this same signal: so the signal gives
   * way to it.
   */
  inTurns: boolean
  side: Side
  /** When its market closes. The signal waits for the result from then on, however often the bot's program starts again. */
  closeTs: number
}

export interface EdgeBooks {
  /** By strategy and kind of money: the tally of its settled trades. */
  tallies: Record<string, EdgeTally>
  /** By our own order id, for every order that opens: its tally, and the edge the rule expected of one contract when it was sent. Null when the rule had no odds for it. Kept as long as the order. */
  orders: Record<string, { key: string; edge: Micros | null }>
  /** By market and then by run, until the market has its result. */
  open: Record<string, Record<string, OpenEdge>>
  /** By market, until it has its result: the signals that no order went out for. */
  signals: Record<string, UnboughtSignal[]>
}

export const NO_EDGE: EdgeBooks = {
  tallies: {},
  orders: {},
  open: {},
  signals: {},
}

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
 * Notes a signal that no order went out for. The same signal counts once, however
 * often the rule asks again.
 */
export function noteUnbought(
  books: EdgeBooks,
  ticker: string,
  signal: UnboughtSignal
): EdgeBooks {
  const known = books.signals[ticker] ?? []
  const isKnown = known.some(
    ({ key, id }) => key === signal.key && id === signal.id
  )
  return isKnown
    ? books
    : { ...books, signals: { ...books.signals, [ticker]: [...known, signal] } }
}

/**
 * Books the result of a market into the tallies.
 *
 * @param positions What each run held on the market before the result: the fills of its own orders alone.
 * @param result Null when the market went without one. Then every run got out before the close, so what it made is known all the same. A signal without an order made nothing that anybody knows, and is forgotten.
 * @param halfLifeDays After how many days a settled order counts half.
 */
export function settleEdge(
  books: EdgeBooks,
  ticker: string,
  positions: Readonly<Record<string, Position>>,
  result: Ending | null,
  now: number,
  halfLifeDays: number
): EdgeBooks {
  const { [ticker]: runs, ...open } = books.open
  const { [ticker]: unbought, ...signals } = books.signals
  if (runs === undefined && unbought === undefined) return books
  const tallies = { ...books.tallies }
  /** The strategies that bought there with a rule that does not buy in turns. */
  const bought = new Set<string>()
  for (const [runId, one] of Object.entries(runs ?? {})) {
    if (one.ids.length > 0 || one.mixed) bought.add(one.key)
    const position = positions[runId]
    if (one.mixed || position === undefined) continue
    // A run that is flat made what it made, whatever the result.
    const { realized, fees } = settlePosition(position, result ?? "yes")
    tallies[one.key] = addTrade(
      tallies[one.key] ?? NO_TALLY,
      {
        ts: now,
        orders: one.ids.length,
        qty: one.qty,
        expected: one.expected,
        made: realized - fees,
      },
      halfLifeDays
    )
  }
  for (const signal of unbought ?? []) {
    // Without a result nobody knows what the contract would have made.
    if (result === null) break
    // A rule that does not buy in turns asks until its order leaves. Once it has bought, the order is the signal.
    if (!signal.inTurns && bought.has(signal.key)) continue
    tallies[signal.key] = addTrade(
      tallies[signal.key] ?? NO_TALLY,
      {
        ts: now,
        orders: 1,
        qty: CONTRACT,
        expected: signal.expected,
        made: unboughtMade(signal, signal.side, result),
      },
      halfLifeDays
    )
  }
  return { ...books, tallies, open, signals }
}

const isSide = (value: unknown): value is Side =>
  value === "yes" || value === "no"

/**
 * Leaves a market out of the measure: the books forget what every run bought there.
 *
 * For a market where the bot's books took what the exchange holds. The trades in
 * between are not known, so what a run holds there is no longer what its noted
 * orders bought, and nobody can tell what those contracts were expected to make.
 * The position then counts for no tally. A later run that buys there is measured
 * by its own orders. The signals that no order went out for stay: they never were
 * about what is held.
 */
export function leaveOut(books: EdgeBooks, ticker: string): EdgeBooks {
  if (books.open[ticker] === undefined) return books
  const open = Object.entries(books.open).filter(([name]) => name !== ticker)
  return { ...books, open: Object.fromEntries(open) }
}

/**
 * The books without the signals of markets that no result can come for any more.
 *
 * @param isAwaited Whether a result of that market can still arrive. `closeTs` is when the market closes.
 */
export function forgetUnbought(
  books: EdgeBooks,
  isAwaited: (ticker: string, closeTs: number) => boolean
): EdgeBooks {
  const waits = ([ticker, signals]: [string, UnboughtSignal[]]): boolean =>
    isAwaited(ticker, Math.max(...signals.map(({ closeTs }) => closeTs)))
  const all = Object.entries(books.signals)
  if (all.every(waits)) return books
  return { ...books, signals: Object.fromEntries(all.filter(waits)) }
}

/** The books without the orders that are over and without the markets that nobody waits for. Signals without an order have their own time: `forgetUnbought`. */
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

const isUnbought = (value: unknown): value is UnboughtSignal =>
  isRecord(value) &&
  typeof value.key === "string" &&
  typeof value.id === "string" &&
  typeof value.inTurns === "boolean" &&
  isSide(value.side) &&
  isNumber(value.closeTs) &&
  isNumber(value.expected) &&
  isNumber(value.cost)

/**
 * A saved signal as it is read today. One from before signals said whether their
 * rule buys in turns says it by its name: the name ends in the side for a rule
 * that does not, and in the start of the turn for one that does.
 */
const withTurns = (value: unknown): unknown =>
  isRecord(value) && value.inTurns === undefined && typeof value.id === "string"
    ? {
        ...value,
        inTurns: !isSide(value.id.slice(value.id.lastIndexOf(" ") + 1)),
      }
    : value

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
  const unbought = (one: unknown): one is UnboughtSignal[] =>
    Array.isArray(one) && one.every(isUnbought)
  const signals = Object.fromEntries(
    Object.entries(isRecord(value.signals) ? value.signals : {}).map(
      ([ticker, saved]): [string, unknown] => [
        ticker,
        Array.isArray(saved) ? saved.map(withTurns) : saved,
      ]
    )
  )
  return {
    tallies: only(value.tallies, isTally),
    orders: only(value.orders, isNoted),
    open: only(value.open, runs),
    // A bot from before signals were counted saved none.
    signals: only(signals, unbought),
  }
}
