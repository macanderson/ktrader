/**
 * Turns Kalshi's payloads into the types the rest of ktrader uses: integer
 * units, YES prices, epoch milliseconds. Safe in the browser.
 */
import { PRICE_ONE, WHOLE_CENTS } from "@ktrader/core"
import type {
  Book,
  FeeSchedule,
  IndexTick,
  MarketKind,
  MarketSpec,
  MarketStatus,
  Price,
  PriceBand,
  Print,
  Qty,
  Quote,
} from "@ktrader/core"

import { BITCOIN, coinOfTicker, UPDOWN_SERIES } from "./coins"
import {
  asRow,
  optional,
  parseJson,
  readLevels,
  readNumber,
  readPrice,
  readQty,
  readRows,
  readSeconds,
  readSide,
  readText,
  readTime,
  WireError,
} from "./wire"
import type { Row } from "./wire"

export interface SeriesInfo {
  ticker: string
  /** Kalshi builds its web address from this: pass it to `contractUrl`. */
  title: string
  fees: FeeSchedule
  shard: number
}

const FEE_KINDS: readonly FeeSchedule["kind"][] = [
  "quadratic",
  "quadratic_with_maker_fees",
  "quadratic_with_combo_maker_fees",
  "flat",
]

function feesFrom(name: string, multiplier: number): FeeSchedule {
  const kind = FEE_KINDS.find((known) => known === name)
  // A guess here could make a losing trade look like a winning one.
  if (!kind || multiplier < 0)
    throw new WireError(`Kalshi charges by a rule we do not know: ${name}`)
  return { kind, multiplier }
}

export function seriesFrom(value: unknown): SeriesInfo {
  const row = asRow(value, "series")
  return {
    ticker: readText(row, "ticker"),
    title: readText(row, "title"),
    fees: feesFrom(
      readText(row, "fee_type"),
      readNumber(row, "fee_multiplier")
    ),
    shard: optional(readNumber, row, "exchange_index") ?? 0,
  }
}

/** The fees an event sets for itself, which replace those of its series. Null when it has none. */
export function eventFeesFrom(event: Row): FeeSchedule | null {
  const kind = optional(readText, event, "fee_type_override")
  return kind === null
    ? null
    : feesFrom(kind, readNumber(event, "fee_multiplier_override"))
}

/** What the contracts of a series are. Up or down for every coin and every length of window. */
const KINDS: Record<string, MarketKind> = {
  ...Object.fromEntries(
    UPDOWN_SERIES.map(({ series }): [string, MarketKind] => [series, "updown"])
  ),
  KXBTCD: "above",
  KXBTC: "range",
}

const STATUSES: Record<string, MarketStatus> = {
  initialized: "unopened",
  active: "open",
  inactive: "paused",
  closed: "closed",
  determined: "determined",
  disputed: "determined",
  amended: "determined",
  finalized: "settled",
}

/** What a market's own payload does not say, or no longer reliably says. */
export interface MarketContext {
  fees: FeeSchedule
  /** Without it, the part of the ticker before the first hyphen is a good guess. */
  seriesTicker?: string
  eventTitle?: string
}

export function specFrom(value: unknown, context: MarketContext): MarketSpec {
  const row = asRow(value, "market")
  const ticker = readText(row, "ticker")
  const eventTicker = readText(row, "event_ticker")
  const series = context.seriesTicker ?? eventTicker.replace(/-.*$/, "")
  const kind = KINDS[series] ?? "other"
  const coin = coinOfTicker(series)
  const decimals = coin?.decimals ?? CENTS
  const label = optional(readText, row, "yes_sub_title") ?? ticker
  const result = row.result
  const settledAt = Number(optional(readText, row, "expiration_value") ?? NaN)
  return {
    ticker,
    eventTicker,
    seriesTicker: series,
    kind,
    title: optional(readText, row, "title") ?? context.eventTitle ?? label,
    label: kind === "updown" ? "Up" : label,
    openTs: readTime(row, "open_time"),
    closeTs: readTime(row, "close_time"),
    floorStrike: floorFrom(row, kind, decimals),
    capStrike: capFrom(row, kind),
    floorInclusive: row.strike_type !== "greater",
    bands: bandsFrom(row),
    fees: context.fees,
    shard: optional(readNumber, row, "exchange_index") ?? 0,
    // A status Kalshi has not told us about is not one to trade in.
    status: STATUSES[readText(row, "status")] ?? "paused",
    result: result === "yes" || result === "no" ? result : null,
    settledAt: Number.isFinite(settledAt) ? settledAt : null,
    // Left out for a result in whole cents, which is what a market without it means.
    ...(decimals !== CENTS && { decimals }),
    // Left out for Bitcoin, which is what a market without it means.
    ...(coin && coin !== BITCOIN && { coin: coin.id }),
  }
}

/** The decimals of a result in whole cents. */
const CENTS = 2

/** How many decimals of a dollar the results of a series have. Whole cents for a series whose coin is not known. */
const decimalsOf = (series: string): number =>
  coinOfTicker(series)?.decimals ?? CENTS

/**
 * How far the strike in words may be from the number and still say the same: one
 * and a half steps of the last decimal of a result. The words are rounded to
 * that decimal, and until April 2026 they could be a step low.
 */
const wordsRounding = (decimals: number): number => 1.5 / 10 ** decimals

/**
 * Kalshi says the strike of a 15-minute contract twice: as a number, and in
 * words such as "Target Price: $50,053.56". The number is the exact one, so it
 * stands while the words only round it. A few times the number was wrong by a
 * factor of 10,000 and the words were right, so when the two say something
 * else the words win.
 *
 * Kalshi writes the number about half a second after the contract opens. Older
 * contracts, and possibly the live message that announces it, have the strike
 * only in words.
 *
 * The words of other markets name a range or a rung, not one strike. There the
 * number stands alone.
 */
function floorFrom(
  row: Row,
  kind: MarketKind,
  decimals: number
): number | null {
  const floor = optional(readNumber, row, "floor_strike")
  if (kind !== "updown") return floor
  const words = amountIn(optional(readText, row, "yes_sub_title") ?? "")
  if (floor === null || words === null) return floor ?? words
  return Math.abs(floor - words) > wordsRounding(decimals) ? words : floor
}

/** The one dollar amount in a text. Null when it names none, more than one, or zero. */
function amountIn(words: string): number | null {
  const amounts = [...words.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g)]
  if (amounts.length !== 1) return null
  const amount = Number(amounts[0]?.[1]?.replaceAll(",", ""))
  return amount > 0 ? amount : null
}

/**
 * Every Bitcoin bucket includes its upper edge except the lowest one, which pays
 * strictly below it. The index settles in whole cents, so taking one cent off
 * says the same thing and leaves a single rule.
 */
function capFrom(row: Row, kind: MarketKind): number | null {
  const cap = optional(readNumber, row, "cap_strike")
  return cap !== null && kind === "range" && row.strike_type === "less"
    ? cap - 0.01
    : cap
}

function bandsFrom(row: Row): PriceBand[] {
  const bands = readRows(row, "price_ranges").map((range) => {
    const step = readPrice(range, "step")
    if (step === 0) throw new WireError("Kalshi sent a price step of zero")
    // 0 and $1 are the ends of the scale, not prices to trade at.
    return {
      from: Math.max(readPrice(range, "start"), step),
      to: Math.min(readPrice(range, "end"), PRICE_ONE - step),
      step,
    }
  })
  // Whole cents are valid on every price ladder Kalshi has.
  return bands.length > 0 ? bands : WHOLE_CENTS
}

/** Kalshi sends nothing when a market opens or closes. The clock decides. */
export function statusAt(
  spec: Pick<MarketSpec, "status" | "openTs" | "closeTs">,
  now: number
): MarketStatus {
  const { status, openTs, closeTs } = spec
  if (status !== "unopened" && status !== "open" && status !== "paused")
    return status
  if (now >= closeTs) return "closed"
  return status === "unopened" && now >= openTs ? "open" : status
}

/** Kalshi shows an empty side as size 0, with 0 or $1 for the price. */
function offer(
  row: Row,
  priceField: string,
  sizeField: string
): { price: Price | null; qty: Qty } {
  const price = readPrice(row, priceField)
  const qty = readQty(row, sizeField)
  return qty > 0 && price > 0 && price < PRICE_ONE
    ? { price, qty }
    : { price: null, qty: 0 }
}

function quote(row: Row, ticker: string, ts: number, last: string): Quote {
  const bid = offer(row, "yes_bid_dollars", "yes_bid_size_fp")
  const ask = offer(row, "yes_ask_dollars", "yes_ask_size_fp")
  return {
    ticker,
    ts,
    bid: bid.price,
    bidQty: bid.qty,
    ask: ask.price,
    askQty: ask.qty,
    // 0 until the first trade.
    last: optional(readPrice, row, last) || null,
  }
}

/** The prices in a REST market. `ts` is when the answer was made: Kalshi serves these from a cache. */
export const quoteFromMarket = (row: Row, ts: number): Quote =>
  quote(row, readText(row, "ticker"), ts, "last_price_dollars")

export const quoteFromTicker = (row: Row): Quote =>
  quote(
    row,
    readText(row, "market_ticker"),
    readNumber(row, "ts_ms"),
    "price_dollars"
  )

/** A REST order book: bids for YES and bids for NO, each at its own price, worst first. */
export function bookFrom(value: unknown, ticker: string, ts: number): Book {
  const row = asRow(value, "orderbook_fp")
  const levels = (field: string, yesPrice: (price: Price) => Price) =>
    readLevels(row, field)
      .filter(([, qty]) => qty > 0)
      .map(([price, qty]) => ({ price: yesPrice(price), qty }))
  return {
    ticker,
    ts,
    bids: levels("yes_dollars", (price) => price).sort(
      (a, b) => b.price - a.price
    ),
    asks: levels("no_dollars", (price) => PRICE_ONE - price).sort(
      (a, b) => a.price - b.price
    ),
  }
}

/** A trade, from REST or from the socket. They differ only in how they name the market and the time. */
export function printFrom(value: unknown): Print {
  const row = asRow(value, "trade")
  return {
    id: readText(row, "trade_id"),
    ticker: optional(readText, row, "market_ticker") ?? readText(row, "ticker"),
    ts: optional(readNumber, row, "ts_ms") ?? readTime(row, "created_time"),
    price: readPrice(row, "yes_price_dollars"),
    qty: readQty(row, "count_fp"),
    taker: readSide(row, "taker_outcome_side"),
    block: row.is_block_trade === true,
  }
}

/** A reading of the official index. The reading itself is JSON inside a string. */
export function indexTickFrom(value: unknown): IndexTick {
  const data = parseJson(
    readText(asRow(value, "index reading"), "data"),
    "index reading"
  )
  const reading = Number(readText(data, "value"))
  if (!(reading > 0))
    throw new WireError("Kalshi sent an index without a value")
  return {
    ts: readNumber(data, "time"),
    value: reading,
    source: "official",
  }
}

/** What a lifecycle message changes about a market. */
export interface MarketChange {
  ticker: string
  change: Partial<MarketSpec>
}

/** Null for messages that change nothing we keep. */
export function marketChangeFrom(value: unknown): MarketChange | null {
  const row = asRow(value, "market_lifecycle_v2")
  const change = lifecycleChange(row)
  return change && { ticker: readText(row, "market_ticker"), change }
}

function lifecycleChange(row: Row): Partial<MarketSpec> | null {
  switch (row.event_type) {
    case "activated":
      return { status: "open" }
    case "deactivated":
      return { status: "paused" }
    case "close_date_updated":
      return { closeTs: readSeconds(row, "close_ts") }
    case "determined":
      return {
        status: "determined",
        result: row.result === "yes" || row.result === "no" ? row.result : null,
      }
    case "settled":
      return { status: "settled" }
    case "price_level_structure_updated":
      return { bands: bandsFrom(row) }
    case "metadata_updated":
      return strikeChange(row)
    default:
      return null
  }
}

/** Only what the message mentions. Everything else about the market stays as it was. */
function strikeChange(row: Row): Partial<MarketSpec> | null {
  const series = readText(row, "market_ticker").replace(/-.*$/, "")
  const kind = KINDS[series] ?? "other"
  const floor = floorFrom(row, kind, decimalsOf(series))
  const cap = capFrom(row, kind)
  const label = optional(readText, row, "yes_sub_title")
  const change: Partial<MarketSpec> = {
    ...(floor !== null && { floorStrike: floor }),
    ...(cap !== null && { capStrike: cap }),
    ...(row.strike_type !== undefined && {
      floorInclusive: row.strike_type !== "greater",
    }),
    ...(label !== null && kind !== "updown" && { label }),
  }
  return Object.keys(change).length > 0 ? change : null
}

export interface Ohlc {
  open: Price
  high: Price
  low: Price
  close: Price
}

/** What a market did in one minute, hour or day. */
export interface Candle {
  /** The last moment it covers. Nothing in it was known before then. */
  endTs: number
  /** Best bid and ask for YES. A bid of 0 or an ask of 10,000 means nobody was there. */
  bid: Ohlc | null
  ask: Ohlc | null
  /** Trades. Null when there were none. */
  price: Ohlc | null
  qty: Qty
}

/** The archive uses the same shape with shorter field names. */
export function candleFrom(value: unknown): Candle {
  const row = asRow(value, "candlestick")
  const ohlc = (field: string): Ohlc | null => {
    const values = asRow(row[field] ?? {}, field)
    const read = (name: string): Price | null =>
      optional(readPrice, values, `${name}_dollars`) ??
      optional(readPrice, values, name)
    const [open, high, low, close] = ["open", "high", "low", "close"].map(read)
    return open == null || high == null || low == null || close == null
      ? null
      : { open, high, low, close }
  }
  return {
    endTs: readSeconds(row, "end_period_ts"),
    bid: ohlc("yes_bid"),
    ask: ohlc("yes_ask"),
    price: ohlc("price"),
    qty:
      optional(readQty, row, "volume_fp") ??
      optional(readQty, row, "volume") ??
      0,
  }
}
