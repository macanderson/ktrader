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
 * Whatever is missing or makes no sense counts as a no.
 */
import type { MarketSpec } from "../market"
import type { Order, OrderRequest, RiskLimits, StopReason } from "../orders"
import { isValidPrice } from "../ticks"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"
import {
  flatPosition,
  marketRisk,
  openPositions,
  pnlOnDay,
  totalPnl,
  totalRisk,
} from "./account"
import type { Account } from "./account"

/** A waiting order expires this soon unless it is renewed, so it does not outlive the bot for long. */
export const MAX_ORDER_LIFE_MS = 10_000
/** Exchange clocks and ours differ a little. A price from further in the future is a mistake. */
const CLOCK_SLACK_MS = 1_000

export type OrderCheck = { ok: true } | { ok: false; reason: string }

/** Everything the decision depends on. */
export interface OrderContext {
  now: number
  spec: MarketSpec
  /** Age of the price this order was decided on. Null when there is none. */
  quoteAgeMs: number | null
  account: Account
  /** Every own order on any market that may still trade: pending, resting and unknown. */
  orders: readonly Order[]
  /** When orders were sent, at least for the last minute. Renewals do not count. */
  sentTimes: readonly number[]
  /** Null when no limits could be read. */
  limits: RiskLimits | null
}

const LIMIT_NAMES: Record<keyof RiskLimits, string> = {
  maxOrderContracts: "contracts per order",
  maxMarketLoss: "loss on one market",
  maxOpenLoss: "loss across everything open",
  maxDailyLoss: "loss per day",
  maxTotalLoss: "total loss",
  maxOrdersPerMinute: "orders per minute",
  maxOpenOrders: "open orders",
  maxQuoteAgeMs: "age of a price",
  minSecondsToClose: "time to the close",
}

/** Two sets of limits as one: the stricter of each pair. That is the lower number, except for the time to stay away from the close. */
export function combineLimits(a: RiskLimits, b: RiskLimits): RiskLimits {
  return {
    maxOrderContracts: Math.min(a.maxOrderContracts, b.maxOrderContracts),
    maxMarketLoss: Math.min(a.maxMarketLoss, b.maxMarketLoss),
    maxOpenLoss: Math.min(a.maxOpenLoss, b.maxOpenLoss),
    maxDailyLoss: Math.min(a.maxDailyLoss, b.maxDailyLoss),
    maxTotalLoss: Math.min(a.maxTotalLoss, b.maxTotalLoss),
    maxOrdersPerMinute: Math.min(a.maxOrdersPerMinute, b.maxOrdersPerMinute),
    maxOpenOrders: Math.min(a.maxOpenOrders, b.maxOpenOrders),
    maxQuoteAgeMs: Math.min(a.maxQuoteAgeMs, b.maxQuoteAgeMs),
    minSecondsToClose: Math.max(a.minSecondsToClose, b.minSecondsToClose),
  }
}

export function checkOrder(
  request: OrderRequest,
  context: OrderContext
): OrderCheck {
  const { limits } = context
  if (limits === null) return { ok: false, reason: "No limits are set." }
  const reason =
    limitsProblem(limits) ??
    booksProblem(context) ??
    requestProblem(request, context) ??
    marketProblem(request, context) ??
    limitProblem(request, context, limits)
  return reason === null ? { ok: true } : { ok: false, reason }
}

/** The part that depends on how much is left of each limit. */
function limitProblem(
  request: OrderRequest,
  context: OrderContext,
  limits: RiskLimits
): string | null {
  if (addedContracts(request, context) > 0)
    return (
      paceProblem(request, context, limits) ??
      lossProblem(request, context, limits)
    )
  const hasTwin = context.orders.some(
    ({ ticker, book, reduceOnly }) =>
      ticker === request.ticker && book === request.book && !reduceOnly
  )
  return request.reduceOnly && hasTwin
    ? lossProblem(request, context, limits)
    : null
}

/** Why the run has to end, going by the losses booked so far. Null while it may go on. */
export function lossStop(
  account: Account,
  limits: RiskLimits,
  now: number
): Extract<StopReason, "daily_loss" | "total_loss"> | null {
  // Asked this way round, a number that is missing or broken ends the run as well.
  if (!(-totalPnl(account) < limits.maxTotalLoss)) return "total_loss"
  if (!(-pnlOnDay(account, now) < limits.maxDailyLoss)) return "daily_loss"
  return null
}

function limitsProblem(limits: RiskLimits): string | null {
  for (const [key, name] of Object.entries(LIMIT_NAMES)) {
    const value = limits[key as keyof RiskLimits]
    if (!(Number.isFinite(value) && value >= 0))
      return `The limit for ${name} is missing or not a number.`
  }
  return null
}

/** One broken number is enough to make every sum below meaningless. */
function booksProblem({ account, orders }: OrderContext): string | null {
  const numbers = [
    account.cash,
    ...Object.values(account.days),
    ...Object.values(account.positions).flatMap((position) => [
      position.qty,
      position.cost,
      position.realized,
      position.fees,
    ]),
    ...orders.flatMap(({ price, qty, filledQty }) => [price, qty, filledQty]),
  ]
  return numbers.every(Number.isSafeInteger)
    ? null
    : "The account or an open order contains a number that makes no sense."
}

/** What is wrong with the order itself, whatever the market does. */
function requestProblem(
  request: OrderRequest,
  { now, spec, orders }: OrderContext
): string | null {
  if (!Number.isFinite(now)) return "The current time is not known."
  if (!/^[\w\-:+=/]{1,64}$/.test(request.clientId))
    return "The order has no usable id."
  if (orders.some((order) => order.clientId === request.clientId))
    return "This order was already sent."
  if (request.ticker !== spec.ticker)
    return "The order and the market do not match."
  if (!Number.isInteger(request.qty) || request.qty <= 0)
    return "The order has no valid size."
  if (
    !(request.price > 0 && request.price < PRICE_ONE) ||
    !isValidPrice(request.price, spec.bands)
  )
    return "This market does not accept that price."

  if (request.tif === "ioc") {
    if (request.postOnly || request.expiresTs !== null)
      return "An order that fills at once can neither wait nor expire."
    // If its answer got lost, nothing would ever prove that it did not arrive.
    if (!request.reduceOnly)
      return "An order that can open a position needs an expiry."
    return null
  }
  if (request.reduceOnly)
    return "Only an order that fills at once can be limited to closing."
  const { expiresTs } = request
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
  if (spec.status !== "open" || !(now >= spec.openTs && now < spec.closeTs))
    return "The market is not open."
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

/** Too much, too late or too often. */
function paceProblem(
  request: OrderRequest,
  { now, spec, quoteAgeMs, orders, sentTimes }: OrderContext,
  limits: RiskLimits
): string | null {
  if (request.qty > limits.maxOrderContracts * CONTRACT)
    return `The order is for ${request.qty / CONTRACT} contracts. The limit is ${limits.maxOrderContracts}.`
  if (quoteAgeMs !== null && quoteAgeMs > limits.maxQuoteAgeMs)
    return `The last price is ${(quoteAgeMs / 1_000).toFixed(1)} seconds old. The limit is ${limits.maxQuoteAgeMs / 1_000}.`
  // It can fill until it expires, so its last moment has to keep the distance too.
  const lastFill = request.expiresTs ?? now
  if (lastFill > spec.closeTs - limits.minSecondsToClose * 1_000)
    return `It could fill with less than ${limits.minSecondsToClose} seconds left.`
  if (orders.length >= limits.maxOpenOrders)
    return `There are already ${orders.length} open orders. The limit is ${limits.maxOpenOrders}.`
  const recent = sentTimes.filter((ts) => !(ts <= now - 60_000)).length
  return recent >= limits.maxOrdersPerMinute
    ? `${recent} orders went out in the last minute. The limit is ${limits.maxOrdersPerMinute}.`
    : null
}

/** What could be lost if this order and everything else went wrong. */
function lossProblem(
  request: OrderRequest,
  { now, spec, account, orders }: OrderContext,
  limits: RiskLimits
): string | null {
  // With fees higher than the ones it assumes, the worst case below would be too low.
  if (spec.fees.kind === "flat" || !(spec.fees.multiplier <= 1))
    return "The fees of this market are not known."

  const position = account.positions[spec.ticker] ?? flatPosition(spec.ticker)
  const here = orders.filter((order) => order.ticker === spec.ticker)
  const before = marketRisk(position, here)
  const after = marketRisk(position, [...here, { ...request, filledQty: 0 }])
  if (after <= before) return null

  const open = openPositions(account)
  const everything = totalRisk(open, orders) - before + after
  // Profit made earlier today does not count: this may settle after midnight, when that profit belongs to yesterday.
  const today = everything + Math.max(0, -pnlOnDay(account, now))
  const worst: [loss: Micros, limit: Micros, where: string][] = [
    [
      after + position.fees - position.realized,
      limits.maxMarketLoss,
      "on this market",
    ],
    [everything, limits.maxOpenLoss, "across everything open"],
    [today, limits.maxDailyLoss, "today"],
    [everything - totalPnl(account), limits.maxTotalLoss, "in total"],
  ]
  for (const [loss, limit, where] of worst)
    if (!(loss <= limit))
      return `This could bring the loss ${where} to ${dollars(loss)}. The limit is ${dollars(limit)}.`

  // Whatever can be lost has to be there: as cash, or already paid for what is held.
  const paid = open.reduce((sum, { cost }) => sum + cost, 0)
  return everything <= account.cash + paid
    ? null
    : `${dollars(account.cash)} in cash does not cover this order and the others that are open.`
}

const dollars = (micros: Micros): string => `$${(micros / DOLLAR).toFixed(2)}`
