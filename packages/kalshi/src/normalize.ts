/**
 * Turns Kalshi's payloads into the types the rest of ktrader uses: integer
 * units, YES prices, epoch milliseconds. Safe in the browser.
 */
import { DOLLAR, PRICE_ONE, UNKNOWN_SHARD, WHOLE_CENTS } from "@ktrader/core"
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

import {
  BITCOIN,
  coinOfTicker,
  heardOf,
  PACKAGE_SERIES,
  UPDOWN_SERIES,
} from "./coins"
import type { Coin } from "./coins"
import {
  asRow,
  optional,
  parseJson,
  readLevels,
  readMoney,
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
  fees: FeeSchedule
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
    fees: feesFrom(
      readText(row, "fee_type"),
      readNumber(row, "fee_multiplier")
    ),
  }
}

/** The fees an event sets for itself, which replace those of its series. Null when it has none. */
export function eventFeesFrom(event: Row): FeeSchedule | null {
  const kind = optional(readText, event, "fee_type_override")
  return kind === null
    ? null
    : feesFrom(kind, readNumber(event, "fee_multiplier_override"))
}

/**
 * What the contracts of a series are. Up or down for every coin and every length of window.
 * A series that is not here is of the kind "other": nobody here knows which price decides
 * it, and `coinOf` in core says so.
 */
const KINDS: Record<string, MarketKind> = {
  ...Object.fromEntries(
    [...UPDOWN_SERIES, ...PACKAGE_SERIES].map(
      ({ series }): [string, MarketKind] => [series, "updown"]
    )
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

/** What a series is about: also an underlying that only a package prices (`PACKAGE_SERIES`). */
const underlyingOf = (series: string): Coin | null =>
  heardOf(series)?.coin ?? coinOfTicker(series)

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
  const coin = underlyingOf(series)
  const decimals = decimalsFrom(row, series)
  const label = optional(readText, row, "yes_sub_title") ?? ticker
  const ending = endingFrom(row, "settlement_value_dollars")
  // Nobody says what this number means for a market that was settled at a value of its own. It must not pass for an index.
  const settledAt =
    row.result === "scalar"
      ? NaN
      : Number(optional(readText, row, "expiration_value") ?? NaN)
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
    capStrike: capFrom(row, kind, decimals),
    floorInclusive: strikeTypeOf(row) !== "greater",
    bands: bandsFrom(row),
    fees: context.fees,
    shard: optional(readNumber, row, "exchange_index") ?? UNKNOWN_SHARD,
    // A status Kalshi has not told us about is not one to trade in.
    status: STATUSES[readText(row, "status")] ?? "paused",
    ...ending,
    settledAt: Number.isFinite(settledAt) ? settledAt : null,
    // Left out for a result in whole cents, which is what a market without it means.
    ...(decimals !== CENTS && { decimals }),
    // Left out for Bitcoin, which is what a market without it means, unless its kind is "other".
    ...(coin && coin !== BITCOIN && { coin: coin.id }),
  }
}

/**
 * What a market's facts take from its own fields, read as `specFrom` reads them, for `facts-feed.ts`: the
 * lifecycle messages name these fields as REST does, and say them piece by piece.
 */
export function termsFrom(
  row: Row,
  series: string
): Pick<
  MarketSpec,
  "kind" | "floorStrike" | "capStrike" | "floorInclusive" | "bands"
> & { decimals: number } {
  const kind = KINDS[series] ?? "other"
  const decimals = decimalsFrom(row, series)
  return {
    kind,
    decimals,
    floorStrike: floorFrom(row, kind, decimals),
    capStrike: capFrom(row, kind, decimals),
    floorInclusive: strikeTypeOf(row) !== "greater",
    bands: bandsFrom(row),
  }
}

/**
 * Of fields that the lifecycle messages said at different times, those that still count: one that a newer one
 * overtook is left out. Null while the prices that the market can trade at are not known, or of a strike only
 * the number that is cut short (`NUMBER_DECIMALS`).
 */
export function countingFields(
  row: Row,
  series: string,
  saidAt: (field: string) => number
): Row | null {
  const current = { ...row }
  const full = row.custom_strike
  const custom =
    typeof full === "object" && full !== null ? { ...(full as Row) } : null
  for (const edge of ["floor_strike", "cap_strike"]) {
    if (row[edge] === undefined) continue
    const number = optional(readNumber, row, edge)
    /** An older strike that is the same one with more decimals was not overtaken. */
    const isOvertaken = (older: number | null): boolean =>
      number === null ||
      older === null ||
      cutNumber(older) !== cutNumber(number)
    // The words say the floor of an up-or-down contract, and no cap.
    if (
      edge === "floor_strike" &&
      saidAt("yes_sub_title") < saidAt(edge) &&
      isOvertaken(amountIn(optional(readText, row, "yes_sub_title") ?? ""))
    )
      delete current.yes_sub_title
    if (
      custom &&
      saidAt("custom_strike") < saidAt(edge) &&
      isOvertaken(customAmount(row, edge))
    ) {
      delete custom[edge]
      current.custom_strike = custom
    }
  }
  const isCutShort =
    KINDS[series] === "updown" &&
    row.floor_strike !== undefined &&
    decimalsFrom(row, series) > NUMBER_DECIMALS &&
    customAmount(current, "floor_strike") === null &&
    amountIn(optional(readText, current, "yes_sub_title") ?? "") === null
  if (isCutShort) return null
  const ranges = row.price_ranges
  const isRanged =
    Array.isArray(ranges) &&
    ranges.length > 0 &&
    saidAt("price_ranges") >= saidAt("price_level_structure")
  if (!isRanged) {
    // Whole cents, by Kalshi's documentation. Every other name says nothing of the steps that can be relied on.
    if (row.price_level_structure !== "linear_cent") return null
    delete current.price_ranges
  }
  return current
}

/**
 * How Kalshi says a market ended. `scalar` means that it was settled at a value
 * between yes and no: `field` then holds what one YES contract pays, in dollars,
 * with up to six decimals. It is rounded to the 1/10,000 dollar that prices are
 * counted in. A value that is missing or not between $0 and $1 is left out, and
 * `endingProblem` says so for a market that is decided.
 */
function endingFrom(
  row: Row,
  field: string
): Pick<MarketSpec, "result" | "payout"> {
  if (row.result === "yes" || row.result === "no") return { result: row.result }
  if (row.result !== "scalar") return { result: null }
  const value = row[field]
  const money =
    typeof value === "string" && /^\d+(\.\d{1,6})?$/.test(value)
      ? readMoney(row, field)
      : NaN
  return money >= 0 && money <= DOLLAR
    ? { result: null, payout: Math.round((money * PRICE_ONE) / DOLLAR) }
    : { result: null }
}

/** The decimals of a result in whole cents. */
const CENTS = 2

/**
 * What a market says about its strike under `custom_strike`: the strike in
 * full, and how many decimals a result has. Kalshi describes it as free in
 * form and sends its values as text, so what cannot be read counts as missing.
 */
function customOf(row: Row): Row {
  const custom = row.custom_strike
  return typeof custom === "object" && custom !== null && !Array.isArray(custom)
    ? (custom as Row)
    : {}
}

/** A positive amount from `custom_strike`, as text or as a number. Null when there is none. */
function customAmount(row: Row, field: string): number | null {
  const value = customOf(row)[field]
  const amount =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN
  return Number.isFinite(amount) && amount > 0 ? amount : null
}

/** The most decimals a result is taken to have. More than any coin has. */
const MOST_DECIMALS = 12

/**
 * How many decimals of a dollar the result of a market has. The market says so
 * itself under `custom_strike.round_digits`. A market that does not has the
 * decimals of its coin, and whole cents when its coin is not known.
 */
function decimalsFrom(row: Row, series: string): number {
  const said = customOf(row).round_digits
  const digits =
    typeof said === "number"
      ? said
      : typeof said === "string"
        ? Number(said)
        : NaN
  return Number.isInteger(digits) && digits >= 0 && digits <= MOST_DECIMALS
    ? digits
    : (underlyingOf(series)?.decimals ?? CENTS)
}

/** Kalshi names the rule of a strike that it gives in full under `custom_strike` there as well. */
function strikeTypeOf(row: Row): unknown {
  return row.strike_type === "custom"
    ? (customOf(row).strike_type ?? row.strike_type)
    : row.strike_type
}

/**
 * The most that the strike in words was ever below the number: one cent, on
 * every coin, until April 2026. Half a cent more for the rounding of the words.
 */
const LOW_WORDS = 0.015

/** Kalshi writes a strike as a number with this many decimals at most. */
const NUMBER_DECIMALS = 6

/** An amount as Kalshi's number would hold it, in steps of its last decimal. The small part is for the computer's rounding. */
const cutNumber = (amount: number): number =>
  Math.floor(amount * 10 ** NUMBER_DECIMALS + 1e-3)

/**
 * Kalshi says the strike of an up-or-down contract up to three times: in full
 * under `custom_strike`, as a number, and in words such as
 * "Target Price: $50,053.56". The full one stands wherever it is given.
 *
 * Of the other two the number is the exact one, and the words only round it.
 * Until April 2026 the words were also low, by one cent or by one step of
 * their last decimal. So the number stands while the words are that near. On
 * 13 April 2026 the number of three windows of every coin had its digits moved
 * (61,234.50 would have come as 0.612345) and the words were right, so when the two are
 * further apart than low words explain, the words win.
 *
 * The number holds six decimals. For a coin whose results have more, it is cut
 * short and the words say the last decimal, so there the words stand.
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
  const full = customAmount(row, "floor_strike")
  if (full !== null) return full
  const floor = optional(readNumber, row, "floor_strike")
  if (kind !== "updown") return floor
  const words = amountIn(optional(readText, row, "yes_sub_title") ?? "")
  if (floor === null || words === null) return floor ?? words
  const gap = Math.abs(floor - words)
  // Half of the words covers a coin that costs less than a few cents, where a cent is no small step.
  if (gap > LOW_WORDS || gap > words / 2) return words
  return decimals > NUMBER_DECIMALS ? words : floor
}

/** The one dollar amount in a text. Null when it names none, more than one, or zero. */
function amountIn(words: string): number | null {
  const amounts = [...words.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g)]
  if (amounts.length !== 1) return null
  const amount = Number(amounts[0]?.[1]?.replaceAll(",", ""))
  return amount > 0 ? amount : null
}

/**
 * Every bucket includes its upper edge except the lowest one, which pays strictly
 * below it. A result has `decimals` decimals, so taking one step of the last one
 * off says the same thing and leaves a single rule.
 */
function capFrom(row: Row, kind: MarketKind, decimals: number): number | null {
  const cap =
    customAmount(row, "cap_strike") ?? optional(readNumber, row, "cap_strike")
  if (cap === null || kind !== "range" || strikeTypeOf(row) !== "less")
    return cap
  const steps = 10 ** decimals
  return Math.round(cap * steps - 1) / steps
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
        ...endingFrom(row, "settlement_value"),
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
  const decimals = decimalsFrom(row, series)
  const floor = floorFrom(row, kind, decimals)
  const cap = capFrom(row, kind, decimals)
  const label = optional(readText, row, "yes_sub_title")
  const change: Partial<MarketSpec> = {
    ...(floor !== null && { floorStrike: floor }),
    ...(cap !== null && { capStrike: cap }),
    ...(row.strike_type !== undefined && {
      floorInclusive: strikeTypeOf(row) !== "greater",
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
