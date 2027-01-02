/**
 * Scores rules over `Looks`: the trades of a rule, added up by New York day, as the
 * backtest adds them up (`sim/stats.ts`). Everything that two rules share is worked out
 * once: the rows of a condition (`columns.ts`) and what a buy at a row comes to
 * (`outcomes.ts`). What is left for one rule is an "and" and a walk over the rows that hold.
 *
 * `score` gives back arrays that the next call writes over. Copy what has to stay.
 */
import { MIN_LOSSES } from "../sim/stats"
import type { DayTally } from "../sim/stats"
import { CONTRACT, PRICE_ONE, priceFromCents } from "../units"
import type { Qty } from "../units"
import { paidFor } from "../market"
import { feeOnFill } from "../risk/account"
import { bitsFor, dropBothSides, forEachRow, intersect, setBit } from "./bits"
import type { Bits } from "./bits"
import { conditionSets, offeredRows } from "./columns"
import type { ConditionSets } from "./columns"
import { bidAt, offerAt } from "./looks"
import type { Looks, RowSide } from "./looks"
import { outcomesOf } from "./outcomes"
import type { OutcomeColumn } from "./outcomes"
import type { Condition, SearchExit, SearchOrder, SearchRule } from "./rule"

/** One trade of a rule: from nothing held to nothing held. */
export interface SearchTrade {
  /** The row of the first buy: it names the market, the look and the side. */
  row: number
  qty: Qty
  /** For all contracts, in millionths of a dollar. */
  paid: number
  fees: number
  pnl: number
}

/** What a rule did, in the numbers that a bar asks for. Days are places in `Looks.days`. */
export interface Score {
  trades: number
  wins: number
  losses: number
  /** Days with a trade. */
  days: number
  qty: Qty
  /** The sum of each trade's size squared, and what one contract lost at worst: `DayTally`. */
  squares: number
  worstLoss: number
  paid: number
  pnl: number
  /** By day: the profit and the contracts. */
  pnlOf: Float64Array
  qtyOf: Float64Array
}

/** Days from and to (exclusive), as places in `Looks.days`. */
export interface DaySpan {
  from: number
  to: number
}

export interface Scorer {
  score(rule: SearchRule, span?: DaySpan): Score
  /** The trades of a rule in order, for whoever has to compare them. */
  trades(rule: SearchRule, span?: DaySpan): SearchTrade[]
  /** The rows at which the conditions of a rule hold and a side is offered. The next call writes over it. */
  rowsOf(when: readonly Condition[]): Bits
  sets: ConditionSets
}

const wayKey = (order: SearchOrder, exit: SearchExit): string =>
  JSON.stringify([
    order.kind,
    exit.target,
    exit.stop,
    exit.stopLine,
    exit.after,
    exit.beforeClose,
  ])

/** @param qty What each buy takes, in hundredths of a contract. */
export function scorerOf(looks: Looks, qty: Qty = CONTRACT): Scorer {
  const { rows, each, markets, dayOf, days } = looks
  const a = { market: each * 2, day: dayOf }
  const offered = offeredRows(looks)
  const sets = conditionSets(looks)
  const ways = new Map<string, OutcomeColumn>()
  const found = bitsFor(rows)
  const score: Score = {
    ...{ trades: 0, wins: 0, losses: 0, days: 0, qty: 0, squares: 0 },
    ...{ worstLoss: 0, paid: 0, pnl: 0 },
    pnlOf: new Float64Array(days.length),
    qtyOf: new Float64Array(days.length),
  }

  const outcomes = (order: SearchOrder, exit: SearchExit): OutcomeColumn => {
    const key = wayKey(order, exit)
    const known = ways.get(key)
    if (known) return known
    const made = outcomesOf(looks, order, exit, qty)
    ways.set(key, made)
    return made
  }

  const rowsOf = (when: readonly Condition[]): Bits =>
    dropBothSides(
      intersect(found, [offered, ...when.map((one) => sets.of(one))])
    )

  /** Calls `take` with every trade. A rule that buys once in a market needs nothing but its column. */
  function walk(
    rule: SearchRule,
    span: DaySpan,
    take: (
      row: number,
      day: number,
      size: Qty,
      paid: number,
      fees: number,
      pnl: number
    ) => void
  ): void {
    const bits = rowsOf(rule.when)
    if (rule.most > 1) {
      walkTurns(rule, bits, span, take)
      return
    }
    const { pnl, paid, fees } = outcomes(rule.order, rule.exit)
    const waits = rule.order.kind === "wait"
    let done = -1
    /** An order that waited a minute for nothing is still listed at the next look, and after the one that misses it the rule pauses. */
    let readyFrom = 0
    for (let word = 0; word < bits.length; word++) {
      let left = bits[word] ?? 0
      while (left !== 0) {
        const low = left & -left
        left ^= low
        const row = word * 32 + (31 - Math.clz32(low))
        const market = Math.floor(row / a.market)
        if (market === done || (waits && row < readyFrom)) continue
        const won = pnl[row] ?? NaN
        if (Number.isNaN(won)) {
          readyFrom = Math.min((row | 1) + 5, (market + 1) * a.market)
          continue
        }
        done = market
        const day = a.day[row >>> 1] ?? 0
        if (day >= span.from && day < span.to)
          take(row, day, qty, (paid[row] ?? 0) * qty, fees[row] ?? 0, won)
      }
    }
  }

  /**
   * A rule that buys in turns. What it holds of one side grows, and a buy of the other side
   * sets the two off: the trade is over once nothing is left. At its stop line it sells
   * everything and is done with the market.
   */
  function walkTurns(
    { exit: { stopLine }, most }: SearchRule,
    bits: Bits,
    span: DaySpan,
    take: (
      row: number,
      day: number,
      size: Qty,
      paid: number,
      fees: number,
      pnl: number
    ) => void
  ): void {
    const line = stopLine === null ? null : priceFromCents(stopLine)
    const byMarket = new Map<number, number[]>()
    forEachRow(bits, (row) => {
      const market = Math.floor(row / a.market)
      const same = byMarket.get(market)
      if (same) same.push(row)
      else byMarket.set(market, [row])
    })
    for (const [at, wanted] of byMarket) {
      const bars = markets[at]
      if (!bars) continue
      const wantedAt = new Map(
        wanted.map((row) => [(row >>> 1) - at * each, row])
      )
      let [buys, held, isLeaving] = [0, 0, false]
      let side: RowSide = 0
      let open = { row: 0, size: 0, paid: 0, fees: 0, pnl: 0 }
      const close = (): void => {
        const day = a.day[open.row >>> 1] ?? 0
        if (day >= span.from && day < span.to)
          take(
            open.row,
            day,
            open.size,
            open.paid,
            open.fees,
            open.pnl - open.fees
          )
      }
      const first = ((wanted[0] ?? 0) >>> 1) - at * each
      for (let look = first; look < each; look++) {
        if (held > 0 && line !== null) {
          const bid = bidAt(bars, look, side)
          isLeaving ||= bid > 0 && bid <= line
          if (isLeaving) {
            if (bid === 0) continue
            open.pnl += bid * held
            open.fees += feeOf(side, bid, held, false)
            held = 0
            close()
            break
          }
        }
        const row = wantedAt.get(look)
        if (row === undefined || buys >= most) continue
        buys++
        const mine = (row & 1) as RowSide
        const price = offerAt(bars, look, mine)
        if (held === 0) {
          side = mine
          open = { row, size: 0, paid: 0, fees: 0, pnl: 0 }
        }
        open.fees += feeOf(mine, price, qty, true)
        if (mine === side) {
          held += qty
          open.size += qty
          open.paid += price * qty
          open.pnl -= price * qty
        } else {
          // One of each side is worth a dollar, whatever comes.
          held -= qty
          open.pnl += (PRICE_ONE - price) * qty
          if (held === 0) close()
        }
      }
      if (held > 0) {
        open.pnl += paidFor(side === 0 ? "yes" : "no", bars.result) * held
        close()
      }
    }
  }

  const feeOf = (
    side: RowSide,
    price: number,
    size: Qty,
    isBuy: boolean
  ): number =>
    feeOnFill(
      isBuy === (side === 0) ? "bid" : "ask",
      side === 0 ? price : PRICE_ONE - price,
      size,
      looks.fees,
      "taker"
    )

  const all: DaySpan = { from: 0, to: days.length }
  return {
    sets,
    rowsOf,
    score(rule, span = all) {
      const { pnlOf, qtyOf } = score
      pnlOf.fill(0)
      qtyOf.fill(0)
      score.trades = score.wins = score.losses = score.days = 0
      score.qty = score.squares = score.worstLoss = score.paid = score.pnl = 0
      walk(rule, span, (_row, day, size, paid, _fees, pnl) => {
        score.trades++
        if (pnl > 0) score.wins++
        else if (pnl < 0) score.losses++
        if (qtyOf[day] === 0) score.days++
        score.qty += size
        score.squares += size * size
        score.paid += paid
        score.pnl += pnl
        const loss = -pnl / size
        if (loss > score.worstLoss) score.worstLoss = loss
        pnlOf[day] = (pnlOf[day] ?? 0) + pnl
        qtyOf[day] = (qtyOf[day] ?? 0) + size
      })
      return score
    },
    trades(rule, span = all) {
      const list: SearchTrade[] = []
      walk(rule, span, (row, _day, size, paid, fees, pnl) => {
        list.push({ row, qty: size, paid, fees, pnl })
      })
      return list
    },
  }
}

/** The average profit of a contract in price units, and how many of its standard errors that is above zero. */
export interface Strength {
  net: number
  t: number
}

/** What could still be lost, as `lossesAhead` in `sim/stats.ts` counts it, for each millionth of a dollar won. */
export const lossAhead = (score: Score): number =>
  score.qty === 0
    ? 0
    : ((score.losses < MIN_LOSSES ? score.paid / score.qty : score.worstLoss) *
        score.squares) /
      score.qty

/** The same numbers that `summarizeDays` gives for these trades. */
export function strengthOf(score: Score): Strength {
  const { qty, pnl, days, pnlOf, qtyOf } = score
  if (qty === 0) return { net: 0, t: 0 }
  const net = pnl / qty
  if (days < 2) return { net, t: 0 }
  let spread = 0
  for (let day = 0; day < pnlOf.length; day++)
    spread += ((pnlOf[day] ?? 0) - net * (qtyOf[day] ?? 0)) ** 2
  const error =
    Math.sqrt(
      (spread * days) / (days - 1) + Math.max(0, pnl) * lossAhead(score)
    ) / qty
  return { net, t: error > 0 ? net / error : 0 }
}

/** The days of some trades as `sim/stats.ts` takes them. */
export function talliesOf(
  looks: Looks,
  trades: readonly SearchTrade[]
): DayTally[] {
  const byDay = new Map<number, DayTally>()
  for (const { row, qty, paid, fees, pnl } of trades) {
    const at = looks.dayOf[row >>> 1] ?? 0
    const one = byDay.get(at) ?? {
      day: looks.days[at] ?? "",
      ...{ trades: 0, markets: 0, wins: 0, losses: 0, qty: 0 },
      ...{ squares: 0, worstLoss: 0, paid: 0, fees: 0, pnl: 0 },
    }
    one.trades++
    one.markets++
    if (pnl > 0) one.wins++
    if (pnl < 0) one.losses++
    one.qty += qty
    one.squares += qty ** 2
    one.worstLoss = Math.max(one.worstLoss, -pnl / qty)
    one.paid += paid
    one.fees += fees
    one.pnl += pnl
    byDay.set(at, one)
  }
  return [...byDay.entries()].sort(([x], [y]) => x - y).map(([, day]) => day)
}

/** A set with a bit for each market and side that was bought: what two rules have in common. */
export function boughtBits(looks: Looks, trades: readonly SearchTrade[]): Bits {
  const bits = bitsFor(looks.markets.length * 2)
  for (const { row } of trades)
    setBit(bits, Math.floor(row / (looks.each * 2)) * 2 + (row & 1))
  return bits
}
