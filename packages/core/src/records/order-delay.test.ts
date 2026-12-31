/** The seconds from the index to each order, by the day in New York. */
import { expect, it } from "vitest"

import type { OrderLineTimes, SignalEntry } from "../bot"

import { delayDays, delayOf } from "./order-delay"

/** Noon in New York on 30 December 2026. */
const NOON = Date.UTC(2026, 11, 30, 17)
const HOUR = 3_600_000

const over = (times?: OrderLineTimes): SignalEntry => ({
  ...{ seq: 1, prev: "", hash: "" },
  line: {
    ...{ kind: "order", ts: NOON, signal: 1, clientId: "r-1" },
    ...{ status: "filled", filledQty: 100, error: null },
    ...(times && { times }),
  },
})
const sent = (sentTs: number, tickMs: number, heardMs: number): SignalEntry =>
  over({
    indexTs: sentTs - tickMs,
    indexHeardTs: sentTs - heardMs,
    sentTs,
    answeredTs: sentTs + 80,
  })

it("tells the middle and the slowest tenth of each day, newest first", () => {
  const ticks = [900, 1_300, 1_000, 1_100, 4_000, 1_200, 950, 1_250, 1_050, 980]
  expect(
    delayDays([
      // 23:59 in New York is still the day before.
      sent(NOON - 12 * HOUR - 60_000, 2_000, 700),
      ...ticks.map((tick, n) => sent(NOON + n, tick, tick - 400)),
    ])
  ).toEqual([
    {
      day: "2026-12-30",
      timed: 10,
      tickToOrder: { orders: 10, middleMs: 1_050, slowMs: 4_000 },
      heardToOrder: { orders: 10, middleMs: 650, slowMs: 3_600 },
      orderToAnswer: { orders: 10, middleMs: 80, slowMs: 80 },
    },
    {
      day: "2026-12-29",
      timed: 1,
      tickToOrder: { orders: 1, middleMs: 2_000, slowMs: 2_000 },
      heardToOrder: { orders: 1, middleMs: 700, slowMs: 700 },
      orderToAnswer: { orders: 1, middleMs: 80, slowMs: 80 },
    },
  ])
})

it("counts an order without an index or an answer for the parts that are known, and one without times not at all", () => {
  expect(delayDays([over({ sentTs: NOON }), over()])).toEqual([
    {
      ...{ day: "2026-12-30", timed: 1 },
      ...{ tickToOrder: null, heardToOrder: null, orderToAnswer: null },
    },
  ])
  expect(delayDays([over()])).toEqual([])
})

it("says nothing about a way on which the clock was set back", () => {
  expect(
    delayOf({ indexTs: 5_000, indexHeardTs: 4_000, sentTs: 4_500 })
  ).toEqual({ tickToOrderMs: null, heardToOrderMs: 500, orderToAnswerMs: null })
})
