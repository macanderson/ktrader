/** `fills.ts` against the pretend exchange of paper trading, in a made-up market. */
import { openAccount } from "@ktrader/core/risk/account"
import { createPaperExchange } from "@ktrader/core/sim/paper-exchange"
import type { PaperEvent } from "@ktrader/core/sim/paper-exchange"
import { market, OPEN, requestWith } from "@ktrader/core/sim/testing"
import { createRandom } from "@ktrader/core/testing/random"
import { printFrom } from "@ktrader/kalshi/normalize"
import { expect, it } from "vitest"

import { sumFills } from "./fills"
import type { FilledOrder } from "./fills"
import type { Line } from "./format"
import { book, change, check, order, trade } from "./testing/fills"
import type { Level } from "./testing/fills"

/** It and the recorder hear one made-up market at the same moment, so nothing that it fills may be without ground. */
function play(seed: number, tif: "ioc" | "gtc") {
  const random = createRandom(seed)
  const pick = (from: number, to: number) =>
    from + Math.floor(random.uniform() * (to - from + 1))
  const exchange = createPaperExchange({
    account: openAccount(1_000_000 * 1_000_000),
    delayMs: 100,
  })
  exchange.push({ type: "markets", markets: [market()] }, OPEN)
  const { ticker } = market()
  const bids = new Map([45, 46, 47, 48].map((cents) => [cents, 9]))
  const asks = new Map([50, 51, 52, 53].map((cents) => [cents, 9]))
  const lines: Line[] = []
  const sent = new Map<string, FilledOrder>()
  const hear = (events: PaperEvent[]) => {
    for (const event of events)
      if (event.type === "fill") {
        const { clientId, price, qty, maker, ts } = event.fill
        sent.get(clientId)?.fills.push({ price, qty, maker, ts })
      }
  }
  const dollars = (cents: number) => `0.${cents}00`
  const pairs = (side: Map<number, number>): Level[] =>
    [...side].map(([cents, qty]) => [dollars(cents), `${qty}.00`])
  const show = (ts: number) => {
    const levels = (side: Map<number, number>, sign: number) =>
      [...side]
        .sort(([a], [b]) => sign * (a - b))
        .map(([cents, qty]) => ({ price: cents * 100, qty: qty * 100 }))
    const book = { ticker, ts, bids: levels(bids, -1), asks: levels(asks, 1) }
    hear(exchange.push({ type: "book", book }, ts))
  }
  lines.push(book(OPEN, pairs(bids), pairs(asks), ticker))
  show(OPEN)
  const move = (ts: number, isBid: boolean, cents: number, by: number) => {
    const side = isBid ? bids : asks
    const qty = (side.get(cents) ?? 0) + by
    if (qty === 0) side.delete(cents)
    else side.set(cents, qty)
    const name = isBid ? "yes" : "no"
    lines.push(change(ts, name, dollars(cents), `${by}.00`, ticker))
    show(ts)
  }
  for (let n = 1; n <= 400; n++) {
    const ts = OPEN + n * 1_000
    const isBid = random.uniform() < 0.5
    const side = isBid ? bids : asks
    const best = Math[isBid ? "max" : "min"](...side.keys())
    const there = side.get(best) ?? 0
    const other = Math[isBid ? "min" : "max"](...(isBid ? asks : bids).keys())
    if (n % 3 === 0) {
      const clientId = `order-${n}`
      const limit = pick(46, 52) * 100
      const book = isBid ? "bid" : "ask"
      const qty = pick(1, 12) * 100
      const request = requestWith({
        ...{ clientId, ticker, book, price: limit, qty },
        ...{ postOnly: false, tif },
        expiresTs: tif === "gtc" ? ts + 60_000 : null,
      })
      exchange.place(request, ts)
      const arrivedTs = ts + 100
      const placed = { clientId, ticker, book, limit, arrivedTs } as const
      sent.set(clientId, order({ ...placed, fills: [] }))
    } else if (random.uniform() < 0.4 && side.size > 1) {
      // Somebody takes of the best price: the trade, and what is left there.
      const qty = pick(1, there)
      const taker = isBid ? "no" : "yes"
      const line = trade(ts, taker, dollars(best), `${qty}.00`, `p${n}`, ticker)
      lines.push(line)
      if (line.t === "trade")
        hear(
          exchange.push({ type: "prints", prints: [printFrom(line.msg)] }, ts)
        )
      move(ts + 1, isBid, best, -qty)
    } else {
      const cents = isBid
        ? pick(Math.max(44, other - 4), other - 1)
        : pick(other + 1, Math.min(54, other + 4))
      const now = side.get(cents) ?? 0
      const leaves = now > 0 && side.size > 1 && random.uniform() < 0.5
      move(ts, isBid, cents, leaves ? -pick(1, now) : pick(1, 9))
    }
  }
  const filled = [...sent.values()].filter(({ fills }) => fills.length > 0)
  return check(lines, filled)
}

const sums = (tif: "ioc" | "gtc") =>
  sumFills(Array.from({ length: 20 }, (_, seed) => play(seed, tif)).flat())

it("bears out every fill that was taken at once, at the price that was paid, when both hear the same", () => {
  const { orders, unknown, taken, waited } = sums("ioc")
  expect(orders).toBeGreaterThan(500)
  expect(unknown).toEqual({ no_book: 0, no_arrival: 0 })
  expect(taken.orders).toBe(orders)
  expect(taken.there).toBe(taken.qty)
  expect(taken.over?.average).toBeCloseTo(0, 6)
  expect(waited.sure.orders).toBe(0)
})

it("finds ground for every fill of an order that waited", () => {
  const { orders, unknown, taken, waited } = sums("gtc")
  expect(orders).toBeGreaterThan(500)
  expect(unknown).toEqual({ no_book: 0, no_arrival: 0 })
  expect(waited.never.orders).toBe(0)
  expect(waited.sure.orders).toBeGreaterThan(5 * waited.maybe.orders)
  expect(taken.there).toBe(taken.qty)
  expect(taken.over?.average).toBeCloseTo(0, 6)
})
