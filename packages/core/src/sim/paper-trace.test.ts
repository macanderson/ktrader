/** The steps that the pretend exchange tells of an order, and that telling them changes nothing. */
import { expect, it } from "vitest"

import type { Print } from "../market"
import { openAccount } from "../risk/account"
import type { LiveEvent } from "../stream"
import { createRandom } from "../testing/random"
import { DOLLAR } from "../units"
import { createPaperExchange } from "./paper-exchange"
import type { PaperStep } from "./paper-exchange"
import { CLOSE, market, OPEN, requestWith } from "./testing"

const START = OPEN + 60_000
const DELAY = 250

const book = (
  ts: number,
  bid: readonly [price: number, qty: number],
  ask: readonly [price: number, qty: number],
  seq?: number
): LiveEvent => ({
  type: "book",
  book: {
    ...{ ticker: "TEST-1", ts },
    bids: [{ price: bid[0], qty: bid[1] }],
    asks: [{ price: ask[0], qty: ask[1] }],
    ...(seq !== undefined && { seq }),
  },
})
const trade = (change: Partial<Print>): LiveEvent => ({
  type: "prints",
  prints: [
    {
      ...{ id: "one", ticker: "TEST-1", ts: 0, price: 4_800, qty: 100 },
      ...{ taker: "no", block: false },
      ...change,
    },
  ],
})

it("tells when an order arrives, what waits ahead of it and what fills it, with the book and the trade it goes by", () => {
  const steps: PaperStep[] = []
  const paper = createPaperExchange({
    account: openAccount(100 * DOLLAR),
    delayMs: DELAY,
    trace: (step) => steps.push(step),
  })
  paper.push({ type: "markets", markets: [market()] }, START)
  paper.push(book(START - 40, [4_800, 900], [5_000, 500], 7), START)
  const { clientId } = requestWith()
  const wanted = { price: 4_800, qty: 200, postOnly: true, expiresTs: CLOSE }
  paper.place(requestWith(wanted), START)
  paper.advance(START + 300)
  paper.push(book(START + 400, [4_800, 1_200], [5_000, 500], 8), START + 440)
  paper.push(book(START + 500, [4_800, 600], [5_000, 500], 9), START + 540)
  const [first, second] = [
    { id: "a", ts: START + 600, qty: 400 },
    { id: "b", ts: START + 700, qty: 300 },
  ]
  paper.push(trade(first), START + 640)
  paper.push(trade(second), START + 740)

  const at = (ts: number, seq: number) => ({ picture: { ts, seq } })
  const arrival = { ts: START + DELAY, ...at(START - 40, 7) }
  expect(steps).toEqual([
    {
      ...{ kind: "sent", clientId, ts: START },
      ...{ arrivesTs: START + DELAY, delayMs: DELAY },
    },
    { kind: "arrived", clientId, ...arrival },
    { kind: "queue", clientId, ahead: 900, by: "arrival", ...arrival },
    // More contracts at the price came after the order, so the second book is no step.
    {
      ...{ kind: "queue", clientId, ahead: 600, by: "book" },
      ...{ ts: START + 540, ...at(START + 500, 9) },
    },
    {
      ...{ kind: "queue", clientId, ahead: 200, by: "trade" },
      ...{ ts: START + 640, ...at(START + 500, 9) },
      print: { price: 4_800, ...first },
    },
    {
      ...{ kind: "queue", clientId, ahead: 0, by: "trade" },
      ...{ ts: START + 740, ...at(START + 500, 9) },
      print: { price: 4_800, ...second },
    },
    {
      ...{ kind: "fill", clientId, price: 4_800, qty: 100, maker: true },
      ...{ ts: START + 740, ...at(START + 500, 9) },
      print: { price: 4_800, ...second },
    },
  ])
})

it("says that nobody knows who waits ahead behind the best price alone", () => {
  const steps: PaperStep[] = []
  const paper = createPaperExchange({
    account: openAccount(100 * DOLLAR),
    delayMs: DELAY,
    trace: (step) => steps.push(step),
  })
  paper.push({ type: "markets", markets: [market()] }, START)
  const quote = { ticker: "TEST-1", ts: START, last: null }
  const sizes = { bid: 4_800, bidQty: 900, ask: 5_000, askQty: 500 }
  paper.push({ type: "quotes", quotes: [{ ...quote, ...sizes }] }, START)
  paper.place(
    requestWith({ price: 4_700, postOnly: true, expiresTs: CLOSE }),
    START
  )
  paper.advance(START + DELAY)
  expect(steps.at(-1)).toMatchObject({
    ...{ kind: "queue", ahead: null, by: "arrival" },
    picture: { ts: START, seq: null },
  })
})

it("leaves every order, fill and balance as they are without it", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const played = [undefined, () => undefined].map((trace) => {
      const random = createRandom(seed)
      const below = (most: number): number =>
        Math.floor(random.uniform() * most)
      const paper = createPaperExchange({
        account: openAccount(100 * DOLLAR),
        delayMs: DELAY,
        trace,
      })
      const events = paper.push({ type: "markets", markets: [market()] }, START)
      let now = START
      for (let step = 0; step < 400; step++) {
        now += below(200)
        const middle = 48 + below(5)
        const kind = below(4)
        if (kind === 0)
          paper.place(
            requestWith({
              clientId: `order-${step}`,
              book: below(2) === 0 ? "bid" : "ask",
              ...{ price: middle * 100, qty: 100 + below(900) },
              ...{ postOnly: below(2) === 0, expiresTs: now + 5_000 },
            }),
            now
          )
        else
          events.push(
            ...paper.push(
              kind === 1
                ? trade({
                    ...{ id: `print-${step}`, ts: now - below(100) },
                    ...{ price: middle * 100, qty: 1 + below(900) },
                    taker: below(2) === 0 ? "yes" : "no",
                  })
                : book(
                    now - below(100),
                    [(middle - 1) * 100, below(900)],
                    [(middle + 1) * 100, below(900)],
                    step
                  ),
              now
            )
          )
      }
      return { events, account: paper.account(), open: paper.openOrders() }
    })
    expect(played[1]).toEqual(played[0])
    expect(
      played[0]?.events.filter(({ type }) => type === "fill").length
    ).toBeGreaterThan(5)
  }
})
