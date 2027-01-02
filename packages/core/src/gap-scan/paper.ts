/**
 * The tries to fill a gap on paper. Each goes for the whole group with orders that arrive later
 * than the gap was seen, one leg after another, and every leg is judged by the book as it stood
 * when its order got there. What was on offer then is no proof of a fill: others want it too.
 *
 * A try never touches a bot: it has purses of its own, and no order exists in this folder.
 */
import type { BookLevel, FeeSchedule } from "../market"
import { DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import { bestSize, trade } from "./cost"
import type { Relation } from "./line"
import type { Certainty, Side } from "./payout"
import {
  DELAYS,
  type Pace,
  PACES,
  PURSES,
  type PurseSize,
  type Try,
  type TryEnd,
  type TryLeg,
} from "./record"

/** Money is tied up no longer than this, or the purses fill with bets that pay next year. Gaps that pay later are counted and not tried. */
export const LONGEST_MS = 7 * 24 * 60 * 60_000

/** One leg of a gap as it stood when it was seen. */
export interface SeenLeg {
  ticker: string
  side: Side
  offers: readonly BookLevel[]
  fees: FeeSchedule
}

export interface SeenGap {
  id: string
  relation: Relation
  certainty: Certainty
  floor: number
  payTs: number
  legs: readonly SeenLeg[]
}

/** An account on paper. Only what is not tied up can be spent. */
export interface Purse {
  size: PurseSize
  /** What each try that is not paid out yet ties up, by its id. */
  tied: Record<string, Micros>
  /** What was already taken of an offer that still stands there: nobody can buy it twice. */
  taken: Record<string, Qty>
}

export const emptyPurse = (size: PurseSize): Purse => ({
  size,
  tied: {},
  taken: {},
})

const free = ({ size, tied }: Purse): Micros =>
  size * DOLLAR - Object.values(tied).reduce((sum, cash) => sum + cash, 0)

const offerKey = (ticker: string, side: Side, price: Price): string =>
  `${ticker}|${side}|${String(price)}`

/** The offers without what this purse has taken of them. An offer that has gone down to less gives back the rest. */
function left(
  purse: Purse,
  ticker: string,
  side: Side,
  offers: readonly BookLevel[]
): BookLevel[] {
  const start = `${ticker}|${side}|`
  const now = new Map(
    offers.map(({ price, qty }) => [offerKey(ticker, side, price), qty])
  )
  for (const [key, qty] of Object.entries(purse.taken)) {
    if (!key.startsWith(start)) continue
    const stands = now.get(key) ?? 0
    if (stands === 0) delete purse.taken[key]
    else if (stands < qty) purse.taken[key] = stands
  }
  return offers
    .map(({ price, qty }) => ({
      price,
      qty: qty - (purse.taken[offerKey(ticker, side, price)] ?? 0),
    }))
    .filter(({ qty }) => qty > 0)
}

/** An order on its way. */
interface Order {
  leg: SeenLeg
  limit: Price
  arrivesTs: number
  done: { filled: Qty; paid: Micros } | null
}

/** The sale of what was filled beyond the other legs. */
interface Sale {
  arrivesTs: number
  qty: Qty
  soldFor: Micros | null
}

interface Running {
  id: string
  gap: SeenGap
  pace: Pace
  purse: Purse
  seenTs: number
  wanted: Qty
  orders: Order[]
  sales: (Sale | null)[] | null
}

/** A try that is waiting for the results of its legs. */
export interface Waiting {
  one: Try
  /** What YES of each contract paid, once known. */
  results: Record<string, Price>
}

/** What is kept over a restart. */
export interface PaperState {
  purses: Record<string, Purse>
  waiting: Waiting[]
}

const purseKey = (certainty: Certainty, pace: Pace, size: PurseSize): string =>
  `${certainty}/${pace}/${String(size)}`

export interface PaperEvents {
  onTry: (one: Try) => void
  onPaid: (one: Try) => void
}

/** The offers and the bids of one side as they stood at one moment, the best first. */
export interface Shelf {
  offers: readonly BookLevel[]
  bids: readonly BookLevel[]
}

export class Paper {
  private readonly running = new Set<Running>()
  private readonly purses: Record<string, Purse>
  private waiting: Waiting[]

  constructor(
    private readonly events: PaperEvents,
    saved: PaperState = { purses: {}, waiting: [] }
  ) {
    this.waiting = [...saved.waiting]
    // A try that was under way when the program ended is lost. Its money is free again.
    const ids = new Set(this.waiting.map(({ one }) => one.id))
    this.purses = Object.fromEntries(
      Object.entries(saved.purses).map(([key, purse]) => [
        key,
        {
          ...purse,
          tied: Object.fromEntries(
            Object.entries(purse.tied).filter(([id]) => ids.has(id))
          ),
        },
      ])
    )
  }

  state(): PaperState {
    return { purses: this.purses, waiting: this.waiting }
  }

  /** The contracts whose results a try waits for. */
  awaited(): { ticker: string; payTs: number }[] {
    return this.waiting.flatMap(({ one, results }) =>
      one.legs
        .filter(({ ticker }) => results[ticker] === undefined)
        .map(({ ticker }) => ({ ticker, payTs: one.payTs }))
    )
  }

  /** The contracts on whose book a try waits, and from which moment on the book counts. */
  arrivals(): { ticker: string; ts: number }[] {
    return [...this.running].flatMap((run) =>
      run.sales === null
        ? run.orders
            .filter(({ done }) => done === null)
            .map(({ leg, arrivesTs }) => ({
              ticker: leg.ticker,
              ts: arrivesTs,
            }))
        : run.sales.flatMap((sale, i) => {
            const ticker = run.orders[i]?.leg.ticker
            return sale?.soldFor === null && ticker !== undefined
              ? [{ ticker, ts: sale.arrivesTs }]
              : []
          })
    )
  }

  /** Every purse goes for a gap that was just seen, at every pace. */
  attempt(gap: SeenGap, now: number): void {
    if (gap.certainty === "unconfirmed" || gap.payTs - now > LONGEST_MS) return
    for (const pace of PACES)
      for (const size of PURSES) {
        const purse = (this.purses[purseKey(gap.certainty, pace, size)] ??=
          emptyPurse(size))
        const legs = gap.legs.map((leg) => ({
          ...leg,
          offers: left(purse, leg.ticker, leg.side, leg.offers),
        }))
        const plan = bestSize(legs, gap.floor, free(purse))
        if (plan === null) continue
        const id = `${gap.id}/${pace}/${String(size)}`
        const { firstMs, nextMs } = DELAYS[pace]
        // The leg with the least to spare goes first: it is the one that is missed most.
        const spare = (at: number): number =>
          (legs[at]?.offers ?? []).reduce(
            (sum, { price, qty }) =>
              price <= (plan.limits[at] ?? 0) ? sum + qty : sum,
            0
          )
        const order = legs
          .map((_, at) => at)
          .sort((a, b) => spare(a) - spare(b))
        purse.tied[id] = plan.cost
        this.running.add({
          id,
          gap,
          pace,
          purse,
          seenTs: now,
          wanted: plan.qty,
          orders: gap.legs.map((leg, at) => ({
            leg,
            limit: plan.limits[at] ?? 0,
            arrivesTs: now + firstMs + nextMs * order.indexOf(at),
            done: null,
          })),
          sales: null,
        })
      }
  }

  /**
   * How the book of `ticker` stood at `ts` and until now: it settles every order that arrived up
   * to then. `shelf` gives one side of it. Null when the book is not known, and then an order
   * finds nothing.
   */
  stood(ticker: string, ts: number, shelf: (side: Side) => Shelf | null): void {
    for (const run of [...this.running]) {
      if (run.sales === null) this.fill(run, ticker, ts, shelf)
      else this.sell(run, ticker, ts, shelf)
    }
  }

  /**
   * Less stands at `price` than before. What is put there later is a new offer, so what was taken
   * must not count against it. Without `price` it looks at the whole side, after a fresh book.
   */
  shrank(
    ticker: string,
    side: Side,
    offers: () => readonly BookLevel[],
    price?: Price
  ): void {
    const key = price === undefined ? null : offerKey(ticker, side, price)
    for (const purse of Object.values(this.purses))
      if (key === null || purse.taken[key] !== undefined)
        left(purse, ticker, side, offers())
  }

  /** What YES of a contract paid, from nothing to a dollar. */
  paid(ticker: string, yes: Price): void {
    const done: Waiting[] = []
    let isOurs = false
    for (const waiting of this.waiting)
      if (waiting.one.legs.some((leg) => leg.ticker === ticker)) {
        isOurs = true
        waiting.results[ticker] = yes
        if (
          waiting.one.legs.every(
            (leg) => waiting.results[leg.ticker] !== undefined
          )
        )
          done.push(waiting)
      }
    // Nothing of it is on offer ever again.
    if (isOurs)
      for (const { taken } of Object.values(this.purses))
        for (const key of Object.keys(taken))
          if (key.startsWith(`${ticker}|`)) delete taken[key]
    if (done.length === 0) return
    this.waiting = this.waiting.filter((one) => !done.includes(one))
    for (const { one, results } of done) {
      for (const purse of Object.values(this.purses)) delete purse.tied[one.id]
      const worth = (leg: TryLeg, qty: Qty): Micros => {
        const price = results[leg.ticker] ?? 0
        return (leg.side === "yes" ? price : PRICE_ONE - price) * qty
      }
      const sum = (of: (leg: TryLeg) => Micros): Micros =>
        one.legs.reduce((all, leg) => all + of(leg), 0)
      const loneCost = sum(loneCostOf)
      this.events.onPaid({
        ...one,
        setsPaid:
          sum((leg) => worth(leg, one.sets)) -
          (sum(({ paid }) => paid) - loneCost),
        loneIfHeld: sum((leg) => worth(leg, leg.lone)) - loneCost,
      })
    }
  }

  private fill(
    run: Running,
    ticker: string,
    ts: number,
    shelf: (side: Side) => Shelf | null
  ): void {
    for (const order of run.orders) {
      const { leg, limit, arrivesTs } = order
      if (order.done || leg.ticker !== ticker || arrivesTs > ts) continue
      const stands = shelf(leg.side)
      // A book that nobody knows says nothing of what was taken of it before.
      const offers =
        stands === null ? [] : left(run.purse, ticker, leg.side, stands.offers)
      const got = trade(offers, run.wanted, leg.fees, "buy", limit)
      order.done = { filled: got.qty, paid: got.cash }
      this.take(run.purse, leg, offers, got.qty)
    }
    if (run.orders.every(({ done }) => done !== null)) this.match(run)
  }

  private take(
    purse: Purse,
    { ticker, side }: SeenLeg,
    offers: readonly BookLevel[],
    qty: Qty
  ): void {
    let open = qty
    for (const level of offers) {
      const part = Math.min(open, level.qty)
      if (part <= 0) break
      const key = offerKey(ticker, side, level.price)
      purse.taken[key] = (purse.taken[key] ?? 0) + part
      open -= part
    }
  }

  /** Every order got there. What one leg has more than the others is sold again. */
  private match(run: Running): void {
    const filled = run.orders.map(({ done }) => done?.filled ?? 0)
    const sets = Math.min(...filled)
    const lastTs = Math.max(...run.orders.map(({ arrivesTs }) => arrivesTs))
    run.sales = filled.map((qty) =>
      qty > sets
        ? {
            arrivesTs: lastTs + DELAYS[run.pace].firstMs,
            qty: qty - sets,
            soldFor: null,
          }
        : null
    )
    if (run.sales.every((sale) => sale === null)) this.finish(run)
  }

  private sell(
    run: Running,
    ticker: string,
    ts: number,
    shelf: (side: Side) => Shelf | null
  ): void {
    for (const [at, sale] of (run.sales ?? []).entries()) {
      const leg = run.orders[at]?.leg
      if (!sale || sale.soldFor !== null || leg?.ticker !== ticker) continue
      if (sale.arrivesTs > ts) continue
      // What nobody bids for is worth nothing now.
      sale.soldFor = trade(
        shelf(leg.side)?.bids ?? [],
        sale.qty,
        leg.fees,
        "sell"
      ).cash
    }
    if (run.sales?.every((sale) => sale === null || sale.soldFor !== null))
      this.finish(run)
  }

  private finish(run: Running): void {
    this.running.delete(run)
    const { gap, pace, purse, seenTs, wanted } = run
    const filled = run.orders.map(({ done }) => done?.filled ?? 0)
    const sets = Math.min(...filled)
    const legs = run.orders.map(({ leg, limit, done }, at): TryLeg => ({
      ticker: leg.ticker,
      side: leg.side,
      limit,
      filled: done?.filled ?? 0,
      paid: done?.paid ?? 0,
      lone: run.sales?.[at]?.qty ?? 0,
      soldFor: run.sales?.[at]?.soldFor ?? 0,
    }))
    const paid = legs.reduce((sum, leg) => sum + leg.paid, 0)
    const loneCost = legs.reduce((sum, leg) => sum + loneCostOf(leg), 0)
    const one: Try = {
      id: run.id,
      gap: gap.id,
      relation: gap.relation,
      certainty: gap.certainty,
      pace,
      purse: purse.size,
      seenTs,
      doneTs: Math.max(
        ...run.orders.map(({ arrivesTs }) => arrivesTs),
        ...(run.sales ?? []).map((sale) => sale?.arrivesTs ?? 0)
      ),
      wanted,
      sets,
      floor: gap.floor,
      end: endOf(sets, filled, wanted),
      legs,
      setsProfit: gap.floor * PRICE_ONE * sets - (paid - loneCost),
      loneIfSold: legs.reduce((sum, leg) => sum + leg.soldFor, 0) - loneCost,
      loneIfHeld: null,
      setsPaid: null,
      payTs: gap.payTs,
    }
    delete purse.tied[run.id]
    // Lone legs are sold at once, so only the whole groups tie money up.
    if (sets > 0) purse.tied[run.id] = paid - loneCost
    if (paid > 0) this.waiting.push({ one, results: {} })
    this.events.onTry(one)
  }
}

/** The share of what a leg cost that went to the part without the others. */
const loneCostOf = ({ lone, filled, paid }: TryLeg): Micros =>
  lone === 0 ? 0 : Math.round((paid * lone) / filled)

const endOf = (sets: Qty, filled: readonly Qty[], wanted: Qty): TryEnd =>
  filled.every((qty) => qty === wanted)
    ? "full"
    : sets > 0
      ? "part"
      : filled.some((qty) => qty > 0)
        ? "lone"
        : "none"
