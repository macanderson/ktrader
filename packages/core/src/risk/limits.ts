/**
 * The gate every order passes before it leaves.
 *
 * Limits exist to stop new risk. An order that can only close what is already
 * held is refused when something about it is wrong, but not because a limit is
 * used up: a stop has to get out. Everything else has to fit even if the worst
 * happens to all positions and orders at once, so a loss limit can be reached
 * but not passed.
 *
 * There is one exception. While another order to close is in the book, that one would
 * open a new position as soon as this one has closed the old. Then both have to fit.
 *
 * The owner sets the limits, and one that is null does not apply. Whatever is missing or
 * makes no sense counts as a no.
 */
import { isEnding } from "../market"
import type { FeeSchedule, MarketSpec, PriceBand } from "../market"
import type {
  BookSide,
  OrderRequest,
  OrderStatus,
  Position,
  RiskLimits,
  StopReason,
} from "../orders"
import { contractsText } from "../orders"
import { coinOf, UNKNOWN_PRICE } from "../pricing/volatility-coins"
import { isValidPrice } from "../ticks"
import { DOLLAR, PRICE_ONE, qtyFromContracts } from "../units"
import type { Micros, Qty } from "../units"
import {
  flatPosition,
  freeCash,
  marketRisk,
  openPositions,
  pnlOnDay,
  totalPnl,
  totalRisk,
} from "./account"
import type {
  Account,
  FeesOf,
  MarketTrades,
  OpenOrder,
  SettledMarket,
} from "./account"
import { bookedLosses } from "./loss-base"
import type { LostSoFar } from "./loss-base"

/** A waiting order expires this soon unless it is renewed, so it does not outlive the bot for long. */
export const MAX_ORDER_LIFE_MS = 10_000
/** Exchange clocks and ours differ a little. A price from further in the future is a mistake. */
const CLOCK_SLACK_MS = 1_000

export type OrderCheck =
  | { ok: true }
  | {
      ok: false
      reason: string
      /**
       * True when money alone stood in the way: a loss limit, the largest order
       * or the cash. The order was sound and its price was there, so what the
       * signal would have made can still be measured.
       */
      forMoney: boolean
    }

/** Why an order may not leave. */
type Problem = Pick<Extract<OrderCheck, { ok: false }>, "reason" | "forMoney">

const problemOf = (reason: string | null, forMoney: boolean): Problem | null =>
  reason === null ? null : { reason, forMoney }

/** Everything the decision depends on. */
export interface OrderContext {
  now: number
  spec: MarketSpec
  /** Age of the price this order was decided on. Null when there is none. */
  quoteAgeMs: number | null
  account: Account
  /** Every own order on any market that may still trade: pending, resting and unknown. `openOrders` of the order machine lists them. */
  orders: readonly OpenOrder[]
  /** What the markets of those orders charge. This order's own market says it in `spec`. Left out, the other markets count with the usual fees. */
  feesOf?: FeesOf
  /** When orders were sent, at least for the last minute. Renewals do not count. */
  sentTimes: readonly number[]
  /** Null when no limits could be read. */
  limits: RiskLimits | null
  /** What was lost so far, the way each loss limit counts it (`lossesCounted`). Left out: every cent as it was booked. */
  lost?: LostSoFar
}

const LIMIT_NAMES: Record<keyof RiskLimits, string> = {
  maxOrderContracts: "contracts per order",
  maxMarketLoss: "loss on one market",
  maxOpenLoss: "loss across everything open",
  maxDailyLoss: "loss per day",
  maxTotalLoss: "total loss",
  maxDrawdown: "fall from the best point",
  maxOrdersPerMinute: "orders per minute",
  maxOpenOrders: "open orders",
  maxQuoteAgeMs: "age of a price",
  minSecondsToClose: "time to the close",
}

export function checkOrder(
  request: OrderRequest,
  context: OrderContext
): OrderCheck {
  let problem: Problem | null
  try {
    problem = problemWith(request, context)
  } catch {
    // Broken input can fail in a way that no check has thought of. That is a no as well.
    problem = { reason: UNREADABLE, forMoney: false }
  }
  return problem === null ? { ok: true } : { ok: false, ...problem }
}

const UNREADABLE = "The order or the account could not be read."

function problemWith(
  request: OrderRequest,
  context: OrderContext
): Problem | null {
  if (!isRecord(request) || !isRecord(context))
    return problemOf(UNREADABLE, false)
  const { limits } = context
  if (limits == null) return problemOf("No limits are set.", false)
  return (
    problemOf(
      limitsProblem(limits) ??
        booksProblem(context) ??
        specProblem(context) ??
        requestProblem(request, context) ??
        marketProblem(request, context),
      false
    ) ?? limitProblem(request, context, limits)
  )
}

/** The part that depends on how much is left of each limit. */
function limitProblem(
  request: OrderRequest,
  context: OrderContext,
  limits: RiskLimits
): Problem | null {
  if (addedContracts(request, context) > 0)
    return (
      problemOf(sizeProblem(request, limits), true) ??
      problemOf(
        paceProblem(request, context, limits) ??
          feesProblem(context) ??
          priceProblem(context),
        false
      ) ??
      problemOf(lossProblem(request, context, limits), true)
    )
  const hasTwin = context.orders.some(
    ({ ticker, book, reduceOnly }) =>
      ticker === request.ticker && book === request.book && !reduceOnly
  )
  return request.reduceOnly && hasTwin
    ? (problemOf(feesProblem(context), false) ??
        problemOf(lossProblem(request, context, limits), true))
    : null
}

/**
 * Why the run has to end, going by the losses booked so far. Null while it may go on.
 *
 * @param lost As in `OrderContext`.
 */
export function lossStop(
  account: Account,
  limits: RiskLimits,
  now: number,
  lost?: LostSoFar
): Extract<StopReason, "daily_loss" | "total_loss" | "drawdown"> | null {
  try {
    return reasonToStop(account, limits, now, lost)
  } catch {
    // Books that cannot be read cannot show that a limit still holds.
    return "total_loss"
  }
}

function reasonToStop(
  account: Account,
  limits: RiskLimits,
  now: number,
  lost: LostSoFar | undefined
): ReturnType<typeof lossStop> {
  // Asked this way round, a number that is missing or broken ends the run as well.
  const isBelow = (loss: number, limit: number | null): boolean =>
    isWhole(loss) && (limit === null || (isAmount(limit) && loss < limit))
  const total = Object.values(account.days).every(isWhole)
    ? totalPnl(account)
    : NaN
  if (!isWhole(total) || !isBelow(lost?.total ?? -total, limits.maxTotalLoss))
    return "total_loss"
  const { peak } = account
  // The best point is never below the start, and the books are never above it.
  const isBest = isWhole(peak) && peak >= Math.max(0, total)
  if (!isBest || !isBelow(lost?.best ?? peak - total, limits.maxDrawdown))
    return "drawdown"
  // Without a clock nobody can say which day it is.
  if (!Number.isFinite(now)) return "daily_loss"
  return isBelow(lost?.day ?? -pnlOnDay(account, now), limits.maxDailyLoss)
    ? null
    : "daily_loss"
}

/** A value as it arrives. Its type is only a claim until every field has been looked at. */
type Unchecked<T> = { readonly [K in keyof T]?: unknown }

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A whole number that is small enough to be exact. */
const isWhole = (value: unknown): value is number => Number.isSafeInteger(value)

/** Zero or more, and not without end. */
const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0

const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== ""

/** One of a fixed set of words. The compiler keeps each list complete. */
const isOneOf =
  <T extends string>(words: Record<T, true>) =>
  (value: unknown): value is T =>
    typeof value === "string" && Object.hasOwn(words, value)

const isBookSide = isOneOf<BookSide>({ bid: true, ask: true })
const isTimeInForce = isOneOf<OrderRequest["tif"]>({ ioc: true, gtc: true })
const isOrderStatus = isOneOf<OrderStatus>({
  pending: true,
  resting: true,
  filled: true,
  canceled: true,
  rejected: true,
  unknown: true,
})
const isFeeKind = isOneOf<FeeSchedule["kind"]>({
  quadratic: true,
  quadratic_with_maker_fees: true,
  quadratic_with_combo_maker_fees: true,
  flat: true,
})

function limitsProblem(limits: RiskLimits): string | null {
  for (const [key, name] of Object.entries(LIMIT_NAMES)) {
    const limit = limits[key as keyof RiskLimits]
    if (limit !== null && !isAmount(limit))
      return `The limit for ${name} is missing or not a number.`
  }
  return null
}

/** One broken entry is enough to make every sum below meaningless. */
function booksProblem({
  account,
  orders,
  sentTimes,
}: OrderContext): string | null {
  if (!isRecord(account) || !isSoundAccount(account))
    return "The account contains a number that makes no sense."
  const paid = openPositions(account).reduce((sum, { cost }) => sum + cost, 0)
  if (account.cash !== account.start + totalPnl(account) - paid)
    return "The cash, the profit and the positions of the account do not add up."
  if (!Array.isArray(orders) || !orders.every(isSoundOrder))
    return "An open order contains something that makes no sense."
  if (!Array.isArray(sentTimes) || !sentTimes.every(Number.isFinite))
    return "The times of the last orders make no sense."
  return null
}

function isSoundAccount(account: Unchecked<Account>): boolean {
  const { start, cash, fees, peak, positions, days, fillIds } = account
  const { results, settled, trades } = account
  if (!isWhole(start) || !isWhole(cash) || !isWhole(fees) || !isWhole(peak))
    return false
  if (!isRecord(positions) || !isRecord(days)) return false
  if (!isRecord(results) || !isRecord(settled)) return false
  let booked = 0
  for (const profit of Object.values(days)) {
    if (!isWhole(profit)) return false
    booked += profit
  }
  return (
    // The best point is never below the start, and the books are never above it.
    peak >= Math.max(0, booked) &&
    Object.entries(positions).every(isSoundPosition) &&
    // Every result was booked at some moment, and nothing was booked without one.
    Object.keys(settled).length === Object.keys(results).length &&
    Object.entries(results).every(
      ([ticker, ending]) => isEnding(ending) && isSoundSettled(settled[ticker])
    ) &&
    // Books that were saved before the fills were kept do not have them.
    (trades === undefined ||
      (isRecord(trades) && Object.values(trades).every(isSoundTrades))) &&
    Array.isArray(fillIds)
  )
}

function isSoundTrades(market: unknown): boolean {
  if (!isRecord(market)) return false
  const { base, fills }: Unchecked<MarketTrades> = market
  return isRecord(base) && Array.isArray(fills)
}

function isSoundSettled(market: unknown): boolean {
  if (!isRecord(market)) return false
  const { ts, qty, cost }: Unchecked<SettledMarket> = market
  return isWhole(ts) && isWhole(qty) && isHeldCost(cost, qty)
}

/** What is held was paid for, and nobody pays more than a dollar for a contract. */
const isHeldCost = (cost: unknown, qty: number): boolean =>
  isWhole(cost) && cost >= 0 && cost <= Math.abs(qty) * PRICE_ONE

function isSoundPosition([key, position]: [string, unknown]): boolean {
  if (!isRecord(position)) return false
  const { ticker, qty, cost, realized, fees }: Unchecked<Position> = position
  return (
    ticker === key &&
    isWhole(qty) &&
    isHeldCost(cost, qty) &&
    isWhole(realized) &&
    isWhole(fees)
  )
}

function isSoundOrder(order: unknown): boolean {
  if (!isRecord(order)) return false
  const {
    clientId,
    ticker,
    book,
    price,
    qty,
    filledQty,
    status,
    reduceOnly,
    mayHaveClosed,
  }: Unchecked<OpenOrder> = order
  return (
    (mayHaveClosed === undefined ||
      (isWhole(mayHaveClosed) && mayHaveClosed >= 0)) &&
    isText(clientId) &&
    isText(ticker) &&
    isBookSide(book) &&
    isOrderStatus(status) &&
    typeof reduceOnly === "boolean" &&
    isWhole(price) &&
    price > 0 &&
    price < PRICE_ONE &&
    isWhole(qty) &&
    qty > 0 &&
    isWhole(filledQty) &&
    filledQty >= 0 &&
    filledQty <= qty
  )
}

/** What is known about the market has to be whole before anything is measured against it. */
function specProblem({ spec }: OrderContext): string | null {
  return isRecord(spec) && isSoundSpec(spec)
    ? null
    : "What is known about the market makes no sense."
}

function isSoundSpec(spec: Unchecked<MarketSpec>): boolean {
  const { ticker, openTs, closeTs, bands, fees } = spec
  if (!isText(ticker) || !isWhole(openTs) || !isWhole(closeTs)) return false
  if (!Array.isArray(bands) || !bands.every(isSoundBand)) return false
  if (!isRecord(fees)) return false
  const { kind, multiplier }: Unchecked<FeeSchedule> = fees
  return isFeeKind(kind) && isAmount(multiplier)
}

function isSoundBand(band: unknown): boolean {
  if (!isRecord(band)) return false
  const { from, to, step }: Unchecked<PriceBand> = band
  return isWhole(from) && isWhole(to) && isWhole(step) && step > 0 && from <= to
}

const NO_EXPIRY = "An order that fills at once can neither wait nor expire."

/** What is wrong with the order itself, whatever the market does. */
function requestProblem(
  request: Unchecked<OrderRequest>,
  { now, spec, orders }: OrderContext
): string | null {
  const { clientId, ticker, book, price, qty } = request
  const { tif, postOnly, reduceOnly, expiresTs, reason } = request
  if (!Number.isFinite(now)) return "The current time is not known."
  if (typeof clientId !== "string" || !/^[\w\-:+=/]{1,64}$/.test(clientId))
    return "The order has no usable id."
  if (orders.some((order) => order.clientId === clientId))
    return "This order was already sent."
  if (ticker !== spec.ticker) return "The order and the market do not match."
  if (!isBookSide(book)) return "The order has no valid side."
  if (!isWhole(qty) || qty <= 0) return "The order has no valid size."
  if (!isWhole(price) || !isValidPrice(price, spec.bands))
    return "This market does not accept that price."
  if (!isTimeInForce(tif)) return "The order does not say how long it may wait."
  if (typeof postOnly !== "boolean")
    return "The order does not say whether it may trade at once."
  if (typeof reduceOnly !== "boolean")
    return "The order does not say whether it may open a position."
  if (expiresTs !== null && !isWhole(expiresTs))
    return tif === "ioc"
      ? NO_EXPIRY
      : "A waiting order needs an expiry in whole seconds."
  if (!isText(reason)) return "The order does not say why it exists."

  if (tif === "ioc") {
    if (postOnly || expiresTs !== null) return NO_EXPIRY
    // If its answer got lost, nothing would ever prove that it did not arrive.
    if (!reduceOnly) return "An order that can open a position needs an expiry."
    return null
  }
  if (reduceOnly)
    return "Only an order that fills at once can be limited to closing."
  if (expiresTs === null || !Number.isInteger(expiresTs / 1_000))
    return "A waiting order needs an expiry in whole seconds."
  if (expiresTs <= now) return "The order has already expired."
  // Whole seconds are rounded up, which can add almost one.
  if (expiresTs >= now + MAX_ORDER_LIFE_MS + 1_000)
    return `An order may wait ${MAX_ORDER_LIFE_MS / 1_000} seconds before it has to be renewed.`
  return null
}

/** Why nothing, or not this, can be sent to the market right now. */
function marketProblem(
  request: OrderRequest,
  { now, spec, quoteAgeMs, account, orders }: OrderContext
): string | null {
  const isOpen = spec.status === "open" && spec.result === null
  if (!isOpen || !(now >= spec.openTs && now < spec.closeTs))
    return "The market is not open."
  if (Object.hasOwn(account.results, spec.ticker))
    return "This market already has a result."
  if (request.expiresTs !== null && request.expiresTs > spec.closeTs)
    return "The order would outlive the market."
  if (quoteAgeMs === null || !Number.isFinite(quoteAgeMs))
    return "There is no live price."
  if (quoteAgeMs < -CLOCK_SLACK_MS)
    return "The last price carries a time in the future."

  const held = account.positions[spec.ticker]?.qty ?? 0
  if (request.reduceOnly) {
    if (held === 0 || (request.book === "ask") !== held > 0)
      return "There is nothing for this order to close."
    if (request.qty > Math.abs(held))
      return "This would sell more than is held."
  }
  // The exchange caps a closing order at the position. Closing all of it is therefore safe
  // even when a lost order turns up later. Anything else could end up trading twice.
  const closesAll = request.reduceOnly && request.qty === Math.abs(held)
  const lost = orders.some(
    (order) => order.ticker === spec.ticker && order.status === "unknown"
  )
  return lost && !closesAll
    ? "It is not known yet what became of an earlier order on this market."
    : null
}

/** How many contracts of this order would open a position or add to one. Other orders come first. */
function addedContracts(
  request: OrderRequest,
  { account, orders }: OrderContext
): Qty {
  if (request.reduceOnly) return 0
  const held = account.positions[request.ticker]?.qty ?? 0
  if (held === 0 || (request.book === "ask") !== held > 0) return request.qty
  const alreadyClosing = orders
    .filter(
      (order) => order.ticker === request.ticker && order.book === request.book
    )
    .reduce((sum, order) => sum + order.qty - order.filledQty, 0)
  const toClose = Math.max(0, Math.abs(held) - alreadyClosing)
  return Math.max(0, request.qty - toClose)
}

/** More contracts than the owner allows in one order. */
function sizeProblem(
  request: OrderRequest,
  { maxOrderContracts }: RiskLimits
): string | null {
  if (maxOrderContracts === null) return null
  const most = qtyFromContracts(maxOrderContracts)
  return request.qty > most
    ? `The order is for ${contractsText(request.qty)} contracts. The limit is ${contractsText(most)}.`
    : null
}

/**
 * Why nothing is bought at a price of this age, by the owner's limit. Null when it is
 * fresh enough. `checkOrder` asks this only of an order that adds contracts. A buy of
 * the other side can set off what is held and add none, and the check cannot tell it
 * from a sale. Whoever sends a buy that may do that asks here too.
 */
export const oldPriceProblem = (
  quoteAgeMs: number | null,
  { maxQuoteAgeMs }: Pick<RiskLimits, "maxQuoteAgeMs">
): string | null =>
  quoteAgeMs !== null && maxQuoteAgeMs !== null && quoteAgeMs > maxQuoteAgeMs
    ? `The last price is ${(quoteAgeMs / 1_000).toFixed(1)} seconds old. The limit is ${maxQuoteAgeMs / 1_000}.`
    : null

/** Too late or too often. */
function paceProblem(
  request: OrderRequest,
  { now, spec, quoteAgeMs, orders, sentTimes }: OrderContext,
  limits: RiskLimits
): string | null {
  const { maxOpenOrders, maxOrdersPerMinute, minSecondsToClose } = limits
  const oldPrice = oldPriceProblem(quoteAgeMs, limits)
  if (oldPrice !== null) return oldPrice
  // It can fill until it expires, so its last moment has to keep the distance too.
  const lastFill = request.expiresTs ?? now
  if (
    minSecondsToClose !== null &&
    lastFill > spec.closeTs - minSecondsToClose * 1_000
  )
    return `It could fill with less than ${minSecondsToClose} seconds left.`
  if (maxOpenOrders !== null && orders.length >= maxOpenOrders)
    return `There ${orders.length === 1 ? "is already 1 open order" : `are already ${orders.length} open orders`}. The limit is ${maxOpenOrders}.`
  const recent = sentTimes.filter((ts) => !(ts <= now - 60_000)).length
  return maxOrdersPerMinute !== null && recent >= maxOrdersPerMinute
    ? `${recent} ${recent === 1 ? "order" : "orders"} went out in the last minute. The limit is ${maxOrdersPerMinute}.`
    : null
}

/**
 * A flat fee is set for each market alone, and what is read of a market does not say
 * how high it is. So neither the edge nor the worst case could be worked out. Every
 * other fee is counted as the market charges it, however high.
 */
const feesProblem = ({ spec }: OrderContext): string | null =>
  spec.fees.kind === "flat" ? "The fees of this market are not known." : null

/** Nobody knows which price decides the market, so nobody knows what a contract is worth. What is held there can be sold. */
const priceProblem = ({ spec }: OrderContext): string | null =>
  coinOf(spec) === null ? UNKNOWN_PRICE : null

/** What could be lost if this order and everything else went wrong. */
function lossProblem(
  request: OrderRequest,
  {
    now,
    spec,
    account,
    orders,
    feesOf,
    lost = bookedLosses(account, now),
  }: OrderContext,
  limits: RiskLimits
): string | null {
  const { ticker, fees } = spec
  const position = account.positions[ticker] ?? flatPosition(ticker)
  const here = orders.filter((order) => order.ticker === ticker)
  const before = marketRisk(position, here, fees)
  const after = marketRisk(
    position,
    [...here, { ...request, filledQty: 0 }],
    fees
  )
  if (after <= before) return null

  const open = openPositions(account)
  const charged: FeesOf = (one) => (one === ticker ? fees : feesOf?.(one))
  const everything = totalRisk(open, orders, charged) - before + after
  // Profit made earlier today does not count: this may settle after midnight, when that profit belongs to yesterday.
  const today = everything + Math.max(0, lost.day)
  const worst: [loss: Micros, limit: Micros | null, where: string][] = [
    [
      after + position.fees - position.realized,
      limits.maxMarketLoss,
      "on this market",
    ],
    [everything, limits.maxOpenLoss, "across everything open"],
    [today, limits.maxDailyLoss, "today"],
    [everything + lost.total, limits.maxTotalLoss, "in total"],
    [everything + lost.best, limits.maxDrawdown, "since the best point"],
  ]
  for (const [loss, limit, where] of worst)
    if (limit !== null && !(loss <= limit))
      return `This could bring the loss ${where} to ${dollarsText(loss)}. The limit is ${dollarsText(limit)}.`

  return freeCash(account, everything) >= 0
    ? null
    : `${dollarsText(wholeCents(account.cash))} in cash does not cover this order and the others that are open.`
}

/** One cent of cash. */
const A_CENT: Micros = DOLLAR / 100

/** Money that is there, rounded down: half a cent must not read as the cent that would have paid for the order. */
const wholeCents = (micros: Micros): Micros =>
  Math.floor(micros / A_CENT) * A_CENT

/** A sum in a reason, as the page writes one: "$0.53", "$1,026.99". */
export const dollarsText = (micros: Micros): string =>
  `$${(micros / DOLLAR).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ",")}`
