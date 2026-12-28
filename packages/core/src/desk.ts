/**
 * The engine's answer: one picture of the market at one moment.
 *
 * The browser worker sends a `Desk` to the page a few times a second, the
 * scheduled jobs turn one into predictions, and the bot reads it before every
 * decision. Pages only draw it. A number that is not in here does not get shown.
 */
import type { FlowStats, ParentOrder } from "./flow"
import type { Book, IndexTick, MarketSpec, Quote, Side } from "./market"
import type { CalendarEvent, NewsItem } from "./news"
import type { FairValue, Score, Verdict } from "./score"
import type { FeedHealth, FeedMode } from "./stream"
import type { Price } from "./units"

export interface IndexView {
  ts: number
  value: number
  source: IndexTick["source"]
  /** Move in dollars over the last minute and the last hour. Null until that much history is known. */
  change1m: number | null
  change1h: number | null
  /** Size of a normal 15-minute move right now, in dollars (one standard deviation). */
  sd15m: number | null
}

/** One contract with both sets of odds. */
export interface ContractView {
  spec: MarketSpec
  quote: Quote | null
  /** Null while something it needs is missing: the strike, the Bitcoin price or enough history. */
  fair: FairValue | null
  score: Score
}

/** One second of the chart. */
export interface PathPoint {
  ts: number
  index: number
  model: number | null
  market: number | null
}

/** The last minute, when part of the settlement average is already known. */
export interface Settling {
  /** Readings so far, out of 60, and their average. */
  readings: number
  average: number
  /** What the remaining readings must average for the result to land exactly on the strike. */
  needed: number | null
}

/**
 * What is known about a window's trades. "Nobody traded" and "we do not know"
 * look the same in a list of trades, so the desk says which one it is.
 *
 * - `not_open`: the window has not opened, so nothing can have traded.
 * - `waiting`: the trades were asked for and the answer has not come yet.
 * - `unknown`: Kalshi has gone quiet or its trades cannot be read. What was traded since is not known.
 * - `none`: the trades are known, and there was none.
 * - `some`: the trades are known, and `flow` adds them up.
 */
export type FlowState = "not_open" | "waiting" | "unknown" | "none" | "some"

/** A 15-minute window. */
export interface WindowView extends ContractView {
  /** Oldest first, from the open until now. */
  path: PathPoint[]
  settling: Settling | null
  /** A browser gets the best prices of each side only. `rest` on the book says what waits beyond them. */
  book: Book | null
  /**
   * Taker dollars by order size: the last minute, the last five minutes and since the open.
   * Null while the trades are not known. `flowState` says why.
   */
  flow: { minute: FlowStats; five: FlowStats; all: FlowStats } | null
  /** `flow` misses trades from before this moment: the page was opened after the window. Null when it has them all. */
  flowFrom: number | null
  flowState: FlowState
}

/** Chance that the hour ends between two neighbouring strikes. */
export interface Bucket {
  /** Null at the open ends. */
  from: number | null
  to: number | null
  model: number | null
  market: number | null
}

/** Quotes that contradict each other so much that buying all of them pays whatever happens. */
export interface Lock {
  legs: { ticker: string; side: Side; price: Price }[]
  /** Guaranteed profit per set after fees, in price units. */
  profit: number
  /** Sets available at these prices, in whole contracts. */
  sets: number
}

export interface HourView {
  eventTicker: string
  closeTs: number
  /** "Above" contracts around the price, highest strike first. */
  above: ContractView[]
  /** Range contracts around the price, highest first. */
  ranges: ContractView[]
  buckets: Bucket[]
  locks: Lock[]
}

export interface Desk {
  ts: number
  /** Null until the stream has said hello. */
  mode: FeedMode | null
  index: IndexView | null
  /** The window trading now, and the one after it once it is listed. */
  current: WindowView | null
  next: WindowView | null
  /** The hour trading now, and the one after it. */
  hours: HourView[]
  /** The next scheduled event that matters, and whether the quiet time around one is on. */
  nextEvent: CalendarEvent | null
  quiet: boolean
  feeds: FeedHealth[]
}

/** Something worth a line in the feed, a sound or a notification. */
export type Alert = { id: string; ts: number } & (
  | {
      kind: "edge"
      spec: MarketSpec
      verdict: Extract<Verdict, { kind: "trade" }>
      model: number
    }
  | { kind: "edge_gone"; spec: MarketSpec }
  | { kind: "big_order"; spec: MarketSpec; order: ParentOrder }
  | { kind: "opened"; spec: MarketSpec }
  /** `call` is the side of the last edge announced on this contract. Null when there was none. */
  | { kind: "settled"; spec: MarketSpec; result: Side; call: Side | null }
  | { kind: "event"; event: CalendarEvent }
  | { kind: "news"; item: NewsItem }
)

export type AlertKind = Alert["kind"]
