/**
 * One bot, several strategies side by side: the small, pure steps that the
 * trader takes for each of them. A strategy of a run is a leg, and `plan-legs.ts`
 * in `@ktrader/core` says what that is.
 *
 * All legs trade one account, and the exchange keeps one position for each
 * market. So the trader keeps what each leg bought there by itself, as a part: a
 * rule may only see, and sell, what it bought.
 */
import { PRICE_ONE } from "@ktrader/core"
import type {
  Ending,
  Fill,
  Micros,
  Order,
  OrderRequest,
  Position,
  Rule,
  Side,
} from "@ktrader/core"
import { legIdOf, legsOf, orderPrefix } from "@ktrader/core/plan-legs"
import type { DefaultSeries, TradedLeg } from "@ktrader/core/plan-legs"
import { flatPosition } from "@ktrader/core/risk/account"
import type { OwnChange } from "@ktrader/core/risk/loss-base"
import type { SavedRun } from "@ktrader/db"

import { shareFill, shareResult } from "./books"
import type { RunGain, Shares } from "./books"

/** A run, as far as its strategies go. Without `legs` it trades one rule. */
export interface LegRun {
  id: string
  legs?: readonly { id: string }[]
}

/** What a run trades: its strategies, or its one rule on the series that are named for it. */
export const legsOfRun = (
  { rule, counted, legs }: Pick<SavedRun, "rule" | "counted" | "legs">,
  defaults: DefaultSeries
): readonly TradedLeg[] =>
  legs ?? legsOf({ kind: "rule", rule, counted, checksum: null }, defaults)

/** True for a sale of everything on a market that this run made after a stop. */
const isAfterStop = (runId: string, clientId: string): boolean =>
  clientId.startsWith(`${runId}x-`)

/** True for an order of this run: one of its rule or of a leg, or a sale that the run made after a stop. */
export const isOrderOf = (runId: string, clientId: string): boolean =>
  clientId.startsWith(`${runId}-`) || isAfterStop(runId, clientId)

/** The leg of a run that sent an order. Null for a run of one rule, and for an order that no leg of the run sent. */
export function legOfOrder(
  { id, legs }: LegRun,
  { clientId, ticker }: Pick<Order, "clientId" | "ticker">
): string | null {
  if (legs === undefined) return null
  const leg = legIdOf(clientId, id, ticker)
  return leg !== null && legs.some((one) => one.id === leg) ? leg : null
}

/**
 * What each leg of a run holds on each market, by market and then by
 * `orderPrefix(run, leg)`: a position made of the fills of its own orders alone,
 * the way `Shares` are kept for each run. Only runs of several strategies have
 * parts. A market is taken out once its result is counted.
 */
export type Parts = Shares

/** What a leg made, after fees, and the fees in that. By the leg's id. */
export type LegGains = Readonly<Record<string, { pnl: Micros; fees: Micros }>>

/** What one leg of one run holds on a market. */
export const partOf = (
  parts: Parts,
  runId: string,
  leg: string,
  ticker: string
): Position => parts[ticker]?.[orderPrefix(runId, leg)] ?? flatPosition(ticker)

/** The leg in a key of the parts. A run's id has no dash, and neither has a leg's. */
const legOfKey = (key: string): string => key.slice(key.lastIndexOf("-") + 1)

/** What `part` of the contracts of a position cost, rounded down. In two steps, so that no number gets too large to be exact. */
function costOf(part: number, { qty, cost }: Position): Micros {
  const held = Math.abs(qty)
  if (part === held) return cost
  const each = Math.floor(cost / held)
  return each * part + Math.floor(((cost - each * held) * part) / held)
}

/**
 * Two positions on one market as the one that the exchange makes of them: a
 * contract of YES and one of NO together pay a dollar, whatever the result. For
 * what a rule sees and what a stake counts. Nothing is booked from it.
 */
export function together(a: Position, b: Position): Position {
  const { ticker } = a
  const realized = a.realized + b.realized
  const fees = a.fees + b.fees
  const qty = a.qty + b.qty
  if (a.qty === 0 || b.qty === 0 || a.qty > 0 === b.qty > 0)
    return { ticker, qty, cost: a.cost + b.cost, realized, fees }
  const pairs = Math.min(Math.abs(a.qty), Math.abs(b.qty))
  const paid = costOf(pairs, a) + costOf(pairs, b)
  return {
    ticker,
    qty,
    cost: a.cost + b.cost - paid,
    realized: realized + pairs * PRICE_ONE - paid,
    fees,
  }
}

/**
 * What a leg holds on a market: what its own orders bought there, in this run
 * and in the runs before it. So a new run goes on with what the leg of the same
 * name holds, the way a new run of one rule goes on with what the account holds.
 */
export const heldByLeg = (
  parts: Parts,
  leg: string,
  ticker: string
): Position =>
  Object.entries(parts[ticker] ?? {})
    .filter(([key]) => legOfKey(key) === leg)
    .reduce((sum, [, part]) => together(sum, part), flatPosition(ticker))

/**
 * What the bot's own orders hold on a market, in this run and in the runs before
 * it: bought less sold. What a person traded there by hand is not in it, so it
 * can be more or less than what the account holds.
 */
export const heldByBot = (shares: Shares, ticker: string): Position =>
  Object.values(shares[ticker] ?? {}).reduce(together, flatPosition(ticker))

/** What a trade or a result did to them. */
export const ownChange = (
  before: Shares,
  after: Shares,
  ticker: string
): OwnChange => ({
  ticker,
  before: heldByBot(before, ticker),
  after: heldByBot(after, ticker),
})

/**
 * What the account holds on a market that no leg bought: a trade that a person
 * made by hand, or what a run of one rule left there. It is in no leg's record,
 * and it counts as already bought for every leg that sizes an order there.
 *
 * While all of it is on one side, its cost is what the account paid less what
 * the legs paid. Where the legs hold the other side, the exchange has netted them
 * away, and what is left is the account's position at the account's own price.
 * When the account is flat there or holds the other side, the price is in
 * nobody's books, and it counts at nothing.
 *
 * @param held The account's position on the market.
 */
export function unowned(
  held: Position | undefined,
  parts: Parts,
  ticker: string
): Position {
  const flat = flatPosition(ticker)
  const legs = Object.values(parts[ticker] ?? {}).reduce(together, flat)
  const qty = (held?.qty ?? 0) - legs.qty
  if (held === undefined || held.qty === 0 || held.qty > 0 !== qty > 0)
    return { ...flat, qty }
  const isSum = legs.qty === 0 || legs.qty > 0 === qty > 0
  const cost = isSum
    ? Math.max(0, held.cost - legs.cost)
    : costOf(Math.abs(qty), held)
  return { ...flat, qty, cost }
}

/** The gains with one more. */
export function withGain(
  gains: LegGains | undefined,
  leg: string,
  { pnl, fees }: Pick<RunGain, "pnl" | "fees">
): LegGains {
  const before = gains?.[leg] ?? { pnl: 0, fees: 0 }
  return {
    ...gains,
    [leg]: { pnl: before.pnl + pnl, fees: before.fees + fees },
  }
}

/** What a leg gained, in the run whose orders bought what the gain is of. */
export interface LegGain {
  runId: string
  leg: string
  pnl: Micros
  fees: Micros
}

/** What the trader books for the legs: the parts as they are now, and what each leg gained. */
export interface PartsBooked {
  parts: Parts
  gains: LegGain[]
}

/** The gain of one part, named by its run and its leg. */
function gainOfKey(
  key: string,
  { pnl, fees }: Pick<RunGain, "pnl" | "fees">
): LegGain {
  const leg = legOfKey(key)
  return { runId: key.slice(0, -leg.length - 1), leg, pnl, fees }
}

/**
 * The parts that a sale of a whole run is taken from, in order: the legs of the
 * run in the order of its plan, each with what this run bought before what the
 * runs before it bought, and then what legs hold that the run no longer has.
 */
function holdersOf(parts: Parts, run: LegRun, fill: Fill): string[] {
  const legs = run.legs ?? []
  const place = (key: string): [number, number] => {
    const leg = legOfKey(key)
    const at = legs.findIndex(({ id }) => id === leg)
    return [
      at === -1 ? legs.length : at,
      key === orderPrefix(run.id, leg) ? 0 : 1,
    ]
  }
  return Object.entries(parts[fill.ticker] ?? {})
    .filter(([, { qty }]) => (fill.book === "ask" ? qty > 0 : qty < 0))
    .map(([key]) => ({ key, place: place(key) }))
    .sort(
      (a, b) =>
        a.place[0] - b.place[0] ||
        a.place[1] - b.place[1] ||
        (a.key < b.key ? -1 : 1)
    )
    .map(({ key }) => key)
}

/** The fee of a part of a fill. */
const feeOf = (part: number, { fee, qty }: Pick<Fill, "fee" | "qty">): Micros =>
  Math.round((fee * part) / qty)

/**
 * Takes a sale of a whole run from the parts that hold that side, one after the
 * other, each with its part of the fee.
 *
 * @param sold How much of the fill the parts are asked for. What they do not hold of it was nobody's: a trade that a person made by hand.
 */
function takeFromParts(
  parts: Parts,
  run: LegRun,
  fill: Fill,
  sold: number,
  result: Ending | undefined
): PartsBooked {
  let booked: PartsBooked = { parts, gains: [] }
  let left = sold
  let feeLeft = feeOf(sold, fill)
  for (const key of holdersOf(parts, run, fill)) {
    const held = Math.abs(booked.parts[fill.ticker]?.[key]?.qty ?? 0)
    const qty = Math.min(left, held)
    if (qty === 0) continue
    // Whoever takes the last of the sale takes what rounding left of the fee. No part pays more than is left of it.
    const fee = qty === left ? feeLeft : Math.min(feeLeft, feeOf(qty, fill))
    left -= qty
    feeLeft -= fee
    const { shares, gain } = shareFill(
      booked.parts,
      key,
      { ...fill, qty, fee },
      result
    )
    booked = { parts: shares, gains: [...booked.gains, gainOfKey(key, gain)] }
  }
  return booked
}

/**
 * Counts a fill of a run that trades several strategies to the leg that sent
 * its order. A sale that the run made of everything the account holds on a
 * market, after a stop, is shared out among all who hold that side: what a leg
 * holds counts whichever run bought it, so each part gets smaller by what was
 * sold of it, and a leg that holds nothing any more buys there again.
 * A fill of any other order is no leg's: one of another run, or a trade by hand.
 * It changes no part. For a run of one rule, see `partSale`.
 *
 * @param result The market's, when that is booked already.
 */
export function partFill(
  parts: Parts,
  run: LegRun,
  fill: Fill,
  result: Ending | undefined
): PartsBooked {
  if (run.legs === undefined || !isOrderOf(run.id, fill.clientId))
    return { parts, gains: [] }
  const own = legOfOrder(run, fill)
  if (own === null) return takeFromParts(parts, run, fill, fill.qty, result)
  const key = orderPrefix(run.id, own)
  const { shares, gain } = shareFill(parts, key, fill, result)
  return { parts: shares, gains: [gainOfKey(key, gain)] }
}

/**
 * Counts a fill of a run of one rule to the legs of the runs before it. Such a run
 * goes on with everything that the bot bought on a market, so its sale can take
 * what a leg bought there. The leg then holds nothing there any more, and buys
 * again when a plan with it comes back. What the run bought itself goes first.
 *
 * Only a sale counts. A rule that buys in turns never sells, except after a stop:
 * when it buys the other side of what a leg holds, both wait for the result, each
 * with what it bought.
 *
 * @param held What the bot held on the market before this fill, and what this run bought of that.
 * @param result The market's, when that is booked already.
 */
export function partSale(
  parts: Parts,
  { id, every }: { id: string } & Pick<Rule, "every">,
  fill: Fill,
  { byBot, byRun }: { byBot: Position; byRun: Position },
  result: Ending | undefined
): PartsBooked {
  const isSale = every === undefined || isAfterStop(id, fill.clientId)
  const onSide = ({ qty }: Position): number =>
    Math.max(0, fill.book === "ask" ? qty : -qty)
  const sold = isSale ? Math.min(fill.qty, onSide(byBot)) - onSide(byRun) : 0
  return sold > 0
    ? takeFromParts(parts, { id }, fill, sold, result)
    : { parts, gains: [] }
}

/** Counts the result of a market to every leg that traded there, of whichever run. */
export function partResult(
  parts: Parts,
  ticker: string,
  result: Ending
): PartsBooked {
  const { shares, gains } = shareResult(parts, ticker, result)
  return {
    parts: shares,
    gains: gains.map((gain) => gainOfKey(gain.runId, gain)),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isPosition = (value: unknown): value is Position =>
  isRecord(value) &&
  typeof value.ticker === "string" &&
  ["qty", "cost", "realized", "fees"].every((key) =>
    Number.isSafeInteger(value[key])
  )

/**
 * The parts as they were saved, on the markets that still wait for a result.
 * A bot from before sets does not keep them. What a part says is never sold
 * blindly: a sale is cut to what the account holds, so a part that an older bot
 * left behind can do no more than keep a leg from buying again.
 */
export function partsOf(shares: Shares, value: unknown): Parts {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([ticker, byLeg]) =>
      shares[ticker] !== undefined &&
      isRecord(byLeg) &&
      Object.values(byLeg).every(isPosition)
        ? [[ticker, byLeg as Record<string, Position>] as const]
        : []
    )
  )
}

/** The gains of the legs as they were saved. What cannot be read is left out. */
export function gainsOf(value: unknown): LegGains | undefined {
  if (!isRecord(value)) return undefined
  return Object.fromEntries(
    Object.entries(value).flatMap(([leg, gain]) =>
      isRecord(gain) &&
      Number.isSafeInteger(gain.pnl) &&
      Number.isSafeInteger(gain.fees)
        ? [[leg, { pnl: gain.pnl as number, fees: gain.fees as number }]]
        : []
    )
  )
}

/** The orders of a market that a leg sees: its own. A run of one rule sees every order there, as it always did. */
export const ordersOfLeg = (
  orders: readonly Order[],
  run: LegRun,
  leg: string | null,
  ticker: string
): Order[] =>
  orders.filter(
    (one) =>
      one.ticker === ticker && (leg === null || legOfOrder(run, one) === leg)
  )

/**
 * The most that one result can take on each side of a market, at cost: what the
 * account holds there, and what orders on their way can still buy, at their
 * limits. An order that first closes the other side counts with what is left of
 * it. Null for a side where nothing is held and nothing is bought. For the stake
 * of a strategy where others trade too (`held` of `StakeShares`).
 *
 * @param orders The open orders on this market that the asking strategy did not send. Its own are replaced by the one it asks for.
 */
export function atStake(
  held: Position,
  orders: readonly Order[]
): Record<Side, Micros | null> {
  const on = (side: Side): Micros | null => {
    const sign = side === "yes" ? 1 : -1
    const { qty, cost } = orders
      .filter(({ book }) => (book === "bid") === (side === "yes"))
      .map((order): Position => {
        const left = order.qty - order.filledQty
        const each = side === "yes" ? order.price : PRICE_ONE - order.price
        return {
          ...flatPosition(held.ticker),
          qty: sign * left,
          cost: each * left,
        }
      })
      .reduce(together, held)
    return qty * sign > 0 ? cost : null
  }
  return { yes: on("yes"), no: on("no") }
}

/** Whether an order can only make a position smaller. */
export const closes = (
  { book, qty }: Pick<OrderRequest, "book" | "qty">,
  { qty: held }: Pick<Position, "qty">
): boolean => (book === "ask" ? qty <= held : qty <= -held)

/** What an order of a rule is to the strategy that sends it, and to the account that all strategies trade. */
export interface OrderRole {
  /**
   * It sells what the strategy holds. In a run of several strategies such an
   * order is cut to what the account holds (`sellable`), and never opens a
   * position there.
   */
  isSale: boolean
  /**
   * It can only make smaller what the strategy holds and what the account holds.
   * That is no new trade: the limits on new trades are not asked, and a run that
   * may only close still sends it.
   */
  isClosing: boolean
}

/**
 * Says what an order of a rule is. A rule that buys in turns only ever buys, and
 * holds everything to the result. When it buys the other side, the exchange sets
 * that off against what the strategy holds, and it is a buy all the same: it is
 * never cut the way a sale is. Where another strategy holds that other side, the
 * buy opens a position for the account, so there it is a new trade, sized and
 * checked like one.
 *
 * @param part What the strategy holds on the market. For a run of one rule, what the account holds.
 * @param account What the account holds on the market.
 */
export function roleOf(
  request: Pick<OrderRequest, "book" | "qty" | "reduceOnly">,
  { every }: Pick<Rule, "every">,
  part: Pick<Position, "qty">,
  account: Pick<Position, "qty">
): OrderRole {
  const closesPart = closes(request, part)
  return {
    isSale: request.reduceOnly || (every === undefined && closesPart),
    isClosing: closesPart && closes(request, account),
  }
}

/**
 * How much of a leg's sale the account can make. The exchange keeps one position
 * for each market, so where another leg holds the other side there is less to
 * sell than the leg bought, or nothing. A sale never opens a position: what does
 * not go stays until the result, and the leg gets the result of what it bought.
 *
 * @param held What the account holds on the market, in contracts of YES.
 * @param orders Every open order of the account.
 */
export function sellable(
  { ticker, book, qty, reduceOnly, clientId }: OrderRequest,
  held: number,
  orders: readonly Order[]
): number {
  const onSide = book === "ask" ? held : -held
  // An order that can only close is cut by the exchange itself. One that waits could open what others already sell.
  const offered = reduceOnly
    ? 0
    : orders
        .filter(
          (one) =>
            one.ticker === ticker &&
            one.book === book &&
            one.clientId !== clientId
        )
        .reduce((sum, one) => sum + one.qty - one.filledQty, 0)
  return Math.max(0, Math.min(qty, onSide - offered))
}
