/**
 * The engine's answer: one picture of the market at one moment.
 *
 * The browser worker sends a `Desk` to the page a few times a second, the
 * scheduled jobs turn one into predictions, and the bot reads it before every
 * decision. Pages only draw it. A number that is not in here does not get shown.
 */
import type { FlowStats, ParentOrder } from "./flow"
import type { Book, Ending, IndexTick, MarketSpec, Quote, Side } from "./market"
import type { CalendarEvent, NewsItem } from "./news"
import type { FairValue, Score, Verdict } from "./score"
import type { FeedHealth, FeedMode } from "./stream"
import type { Price, Qty } from "./units"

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

/**
 * How far a plan's odds can be relied on.
 *
 * - `against`: ktrader's own odds have done worse than Kalshi's price.
 * - `unproven`: past results give ktrader's own odds no weight.
 * - `unknown`: Kalshi has no price to compare with, or the odds are too old to say.
 * - `margin`: Kalshi's odds are inside the margin of error, so the difference may be luck.
 * - `backed`: ktrader differs from Kalshi by more than the margin of error.
 */
export type Confidence =
  "against" | "unproven" | "unknown" | "margin" | "backed"

/** What a plan's odds are made of. All of them are chances of `finish`. */
export interface Basis {
  /** ktrader's own odds. */
  ktrader: number | null
  /** Kalshi's price, read as odds. */
  kalshi: number | null
  /** The share of the gap between the two that past results give to ktrader. Below 0 they speak against it. */
  weight: number
  /** Two standard errors around `finishOdds`, as a call needs. Null while they are unproven or not known. */
  low: number | null
  high: number | null
  confidence: Confidence
}

/**
 * Which way ktrader thinks a contract ends, the side to buy, and at which prices
 * to get in and out. It is there while the verdict is "wait" too, so it is never
 * a call by itself. Prices are those of `side`, not YES prices.
 */
export interface Plan {
  /** The result ktrader thinks is more likely, and how likely it is. */
  finish: Side
  finishOdds: number
  /**
   * The side to buy: the one that is cheap now, or else the more likely one. It
   * holds until the odds or the price have clearly moved, so near 50% it can differ
   * from `finish` without being cheap.
   */
  side: Side
  /** Chance that `side` pays. */
  odds: number
  /** Expected profit per contract after the fee when buying `side` now. Null when nobody sells it. */
  edge: number | null
  /**
   * The most still worth paying. While the odds are not proven, it has to be worth it
   * by Kalshi's odds too. Null when no price is, while the odds or the quote
   * cannot be relied on, or when past results speak against the odds.
   */
  buyUpTo: Price | null
  /** Sold at this price or higher, it brings in more than it is worth. Null when holding to the result is better at any price. */
  sellFrom: Price | null
  /** False while results have not backed ktrader's odds here. The numbers then come from its own odds alone, and nothing is a call. */
  proven: boolean
  basis: Basis
}

/** One contract with both sets of odds. */
export interface ContractView {
  spec: MarketSpec
  quote: Quote | null
  /** Null while something it needs is missing: the strike, the Bitcoin price or enough history. */
  fair: FairValue | null
  score: Score
  /** Null while ktrader has no odds. */
  plan: Plan | null
  /** Why there are no odds, in words for the owner and without a full stop. Only a model of a contract type says it: the bot passes it on. */
  why?: string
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
  /** Guaranteed profit per set after fees, in price units, when all that is on offer is bought at once. */
  profit: number
  /** Sets on offer at these prices. A set is one contract of each leg, and it is counted like contracts: 100 is one set. In words: `setsOnOffer` in `apps/web/lib/live/set-words.ts`. */
  qty: Qty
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
  | { kind: "settled"; spec: MarketSpec; result: Ending; call: Side | null }
  | { kind: "event"; event: CalendarEvent }
  | { kind: "news"; item: NewsItem }
)
