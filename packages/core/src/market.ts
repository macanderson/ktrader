/** The market model every package shares. Prices are always YES prices unless a name says otherwise. */
import { PRICE_ONE } from "./units"
import type { Price, Qty } from "./units"

export type Side = "yes" | "no"

/**
 * How a market ended: the side that won, or what one YES contract paid when the
 * exchange settled it at a value in between, from 1 to 9,999. Kalshi calls such a
 * result "scalar". The books keep this, so a side is never written as a number.
 */
export type Ending = Side | Price

/**
 * - `updown`: the 15-minute contract. YES when Bitcoin ends at or above where the window opened.
 * - `above`: one rung of the hourly ladder. YES when Bitcoin ends above the strike.
 * - `range`: one hourly bucket. YES when Bitcoin ends inside it.
 * - `other`: any other Kalshi market (the backtester can still use it).
 */
export type MarketKind = "updown" | "above" | "range" | "other"

/** Valid prices inside [from, to] are from, from + step, ... */
export interface PriceBand {
  from: Price
  to: Price
  step: Price
}

export interface FeeSchedule {
  /** Kalshi's own names, as returned by `GET /series/{ticker}`. */
  kind:
    | "quadratic"
    | "quadratic_with_maker_fees"
    | "quadratic_with_combo_maker_fees"
    | "flat"
  multiplier: number
}

export type MarketStatus =
  "unopened" | "open" | "paused" | "closed" | "determined" | "settled"

/**
 * `MarketSpec.shard` of a market when Kalshi did not say where it is. Kalshi's own
 * -1 means "find it by the ticker". A number and not null: the reader of the saved
 * books in every bot wants one, and a bot does not trade on books it cannot read.
 */
export const UNKNOWN_SHARD = -1

export interface MarketSpec {
  ticker: string
  eventTicker: string
  seriesTicker: string
  kind: MarketKind
  /** Full question, for headings. */
  title: string
  /** Short name for tables: "Up", "$50,000 or above", "$50,000 to 50,099.99". */
  label: string
  /** Epoch milliseconds. */
  openTs: number
  closeTs: number
  /** Lower edge of the YES region in index dollars. Null while unknown (a 15-minute window before it opens) or absent. */
  floorStrike: number | null
  /** Upper edge of the YES region in index dollars. */
  capStrike: number | null
  /** True when landing exactly on the floor still pays YES. */
  floorInclusive: boolean
  /**
   * How many decimals of a dollar the exchange rounds the settlement average to before
   * it compares it with the strikes. Left out it is 2, as for Bitcoin and Ether. Solana
   * and XRP have 4: at such prices a whole cent is more than a usual move.
   */
  decimals?: number
  /**
   * The coin the market is about, by its symbol: "ETH". Left out it is Bitcoin, or
   * nobody knows it when the kind is "other". Read it with `coinOf`
   * (pricing/volatility-coins.ts). The price model has numbers of its own for every coin.
   */
  coin?: string
  bands: PriceBand[]
  fees: FeeSchedule
  /** Which of Kalshi's exchanges lists it: Kalshi's `exchange_index`. A bot has to be on that one to trade it. `UNKNOWN_SHARD` when Kalshi did not say. */
  shard: number
  status: MarketStatus
  /** The side that won. Null while there is no result, and also for a market that was settled at a value in between: see `payout`. */
  result: Side | null
  /**
   * What one YES contract paid, for a market that was settled at a value between yes
   * and no. Left out for every other one. `endingOf` reads both fields, so whoever
   * counts money asks that. Whoever learns from right and wrong reads `result` alone.
   */
  payout?: Price
  /** The index average the market settled on. */
  settledAt: number | null
}

/** How the market ended. Null while nobody knows. */
export const endingOf = ({
  result,
  payout,
}: Pick<MarketSpec, "result" | "payout">): Ending | null =>
  result ?? (payout === undefined ? null : endingAt(payout))

/** The ending in which one YES contract paid this much. */
export const endingAt = (payout: Price): Ending =>
  payout >= PRICE_ONE ? "yes" : payout <= 0 ? "no" : payout

/** What one YES contract paid: $1 for yes, nothing for no. A NO contract got $1 less it. */
export const payoutOf = (ending: Ending): Price =>
  ending === "yes" ? PRICE_ONE : ending === "no" ? 0 : ending

/** What one contract of that side paid. */
export const paidFor = (side: Side, ending: Ending): Price =>
  side === "yes" ? payoutOf(ending) : PRICE_ONE - payoutOf(ending)

/** True for an ending as `endingAt` writes it. For books that were read from a file. */
export const isEnding = (value: unknown): value is Ending =>
  value === "yes" ||
  value === "no" ||
  (Number.isInteger(value) && Number(value) > 0 && Number(value) < PRICE_ONE)

/**
 * Why nobody can say what a finished market paid, in one sentence. Null when it is
 * known, and while the market is not decided. Without this, a value that is missing
 * or makes no sense would look like a result that is still to come.
 */
export function endingProblem(
  spec: Pick<MarketSpec, "ticker" | "status" | "result" | "payout">
): string | null {
  const isDecided = spec.status === "determined" || spec.status === "settled"
  return isDecided && endingOf(spec) === null
    ? `Kalshi has decided ${spec.ticker} and does not say what a contract pays, or names a value that is not between $0 and $1.`
    : null
}

/** Best prices. Buying NO costs `10,000 - bid`. */
export interface Quote {
  ticker: string
  /**
   * When these prices were last known to be right, by Kalshi's clock where it
   * says the time. A price that stays the same is not old. Compare this with
   * other times of Kalshi. For the age of a price use `quoteAge`.
   */
  ts: number
  /**
   * The same moment by the clock of the computer that received them, and never
   * later than what is proven. 0 while nothing is proven. Left out where `ts`
   * already is by the clock that ages are measured with.
   */
  provenTs?: number
  /** The most anyone will pay for YES. Null when nobody is bidding. */
  bid: Price | null
  bidQty: Qty
  /** The least YES can be bought for. Null when nobody is offering. */
  ask: Price | null
  askQty: Qty
  last: Price | null
}

export interface BookLevel {
  price: Price
  qty: Qty
}

/** What a shortened book leaves out on one side. */
export interface BookRest {
  /** Prices that are not listed. All of them are worse than the listed ones. */
  levels: number
  /** What waits at those prices, added up. */
  qty: Qty
}

/** Resting orders, best price first, on the YES price scale. */
export interface Book {
  ticker: string
  ts: number
  bids: BookLevel[]
  asks: BookLevel[]
  /**
   * The exchange's number of the last message in it, for the notes of studies alone. It
   * counts up within one subscription of one connection, so the same number on another
   * connection, such as the recorder's, is another message. Left out where nobody knows it.
   */
  seq?: number
  /**
   * Only on a book that was cut to its best prices: what each side holds beyond
   * them. Without it every price is listed, and where the list ends nobody waits.
   */
  rest?: { bids: BookRest; asks: BookRest }
}

/** One row of the public trade tape. */
export interface Print {
  id: string
  ticker: string
  ts: number
  price: Price
  qty: Qty
  /** The side bought by whoever crossed the spread. A taker buying NO at 40¢ prints at a YES price of 60¢. */
  taker: Side
  block: boolean
}

/** One reading of the Bitcoin index that settles these contracts. */
export interface IndexTick {
  /** The moment it describes, by the clock of the index where it is the official one. */
  ts: number
  /**
   * The same moment by the clock of the computer that received it, and never
   * later than what is proven. 0 while nothing is proven. Left out where `ts`
   * already is by the clock that ages are measured with.
   */
  provenTs?: number
  value: number
  /** `official` is the licensed index from Kalshi's feed; `estimate` is ours, built from public exchange prices. */
  source: "official" | "estimate"
  /** How many exchanges the estimate used. */
  venues?: number
}

/** Whether two quotes of one market say the same, whenever each was known to be right. */
export const isSamePrice = (a: Quote, b: Quote): boolean =>
  a.bid === b.bid &&
  a.bidQty === b.bidQty &&
  a.ask === b.ask &&
  a.askQty === b.askQty &&
  a.last === b.last

/** When a price or a reading was last known to be right, by the clock that ages are measured with. */
export const confirmedTs = ({
  ts,
  provenTs = ts,
}: Pick<Quote, "ts" | "provenTs">): number => provenTs

/** How old a price is at most. Infinity while nothing proves that it was ever right. */
export function quoteAge(
  quote: Pick<Quote, "ts" | "provenTs">,
  now: number
): number {
  return quote.provenTs === 0 ? Infinity : now - confirmedTs(quote)
}

/** The age of the oldest of these prices. Null when there is none. */
export const oldestQuoteAge = (
  quotes: readonly Pick<Quote, "ts" | "provenTs">[],
  now: number
): number | null =>
  quotes.length === 0
    ? null
    : Math.max(...quotes.map((quote) => quoteAge(quote, now)))

/**
 * Whether `quote` is from before `last`, a price of the same market. When only
 * one of them carries Kalshi's time, our own clock decides, or a difference
 * between the two clocks would pass for a difference in age.
 */
export const isOlder = (quote: Quote, last: Quote): boolean =>
  (quote.provenTs === undefined) === (last.provenTs === undefined)
    ? quote.ts < last.ts
    : confirmedTs(quote) < confirmedTs(last)

/** A wrong date that is less than this ahead is let stand. It has passed as soon. */
const MISDATED_MS = 5_000

/**
 * Whether `last` has a wrong date: `next` was known to be right later, by our own clock,
 * and yet its time is far earlier. Kalshi can date a message in the future, and at its word
 * nothing after it would count as newer until then.
 */
export const isMisdated = (
  last: Pick<Quote, "ts" | "provenTs">,
  next: Pick<Quote, "ts" | "provenTs">
): boolean =>
  last.ts - next.ts > MISDATED_MS && confirmedTs(next) >= confirmedTs(last)

/** Best prices further apart than this, 10¢, belong to an almost empty book. Their middle is not a price. */
const WIDEST_SPREAD: Price = 1_000

/** The middle of the spread, as Kalshi's implied odds of YES. Null when one side is missing or far away. */
export function impliedOdds(quote: Pick<Quote, "bid" | "ask">): number | null {
  const { bid, ask } = quote
  if (bid === null || ask === null || ask - bid > WIDEST_SPREAD) return null
  return (bid + ask) / 20_000
}
