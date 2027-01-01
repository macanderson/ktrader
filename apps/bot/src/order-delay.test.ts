/**
 * The way from a reading of the index to the order that it caused: in the signal log, in
 * the counts, and without a change to anything that the bot does.
 */
import type { SignalLine } from "@ktrader/core"
import { delayDays } from "@ktrader/core/records/order-delay"
import { afterEach, expect, it } from "vitest"

import { OrderTimes } from "./order-times"
import { createPaperGateway } from "./paper-gateway"
import { bench, market, OPEN, ruleWith } from "./testing/bench"
import { A, setUp, stopAll, TAKE } from "./testing/exchange-desk"

afterEach(stopAll)

const TICKER = "TEST-1"
const RULE = ruleWith({
  every: 60,
  maxEntries: 13,
  filters: { secondsLeft: { min: 120, max: 840 } },
})

/** Two turns of a paper bot, whose store takes 30 ms for the books and whose exchange answers in the next look. */
async function traded(isTimed: boolean) {
  const desk = bench(OPEN + 30_000)
  // Runs on between two steps of the bench, which stand still during a look.
  let extra = 0
  const now = (): number => desk.now + extra
  const clock = new OrderTimes(now, () => undefined)
  const store = clock.watch({
    ...desk.store,
    compareAndSwap: async (...about) => {
      const etag = await desk.store.compareAndSwap(...about)
      if (about[0].endsWith("/state.json")) extra += 30
      return etag
    },
  })
  const trader = desk.trader("a", {
    ...(isTimed && {
      store,
      orderClock: clock,
      open: (_mode, account, at) => {
        const gateway = createPaperGateway({ account, id: "paper", now: at })
        clock.follow(gateway)
        return {
          gateway,
          hear: (event, ts) => {
            gateway.hear(event, ts)
          },
          advance: (ts) => {
            // A look begins.
            extra = 0
            gateway.advance(ts)
          },
        }
      },
    }),
  })
  desk.list(market())
  await desk.arm(RULE)
  for (let second = 0; second < 100; second += 1) {
    // Dated 700 ms before it comes in, as the official index is.
    const indexTs = desk.now - 700
    const tick = { ts: indexTs, value: 60_000, source: "official" } as const
    clock.hear({ type: "index", tick }, desk.now)
    desk.setLate({ indexDelayMs: 700, minuteAgeMs: 0, indexTs })
    desk.quote(TICKER, 48, 50)
    await desk.run(1_000)
  }
  const lines = (await desk.signals()).map(({ line }) => line)
  return { desk, trader, lines }
}
type OrderLine = Extract<SignalLine, { kind: "order" }>
const ordersOf = (lines: readonly SignalLine[]): OrderLine[] =>
  lines.filter((line): line is OrderLine => line.kind === "order")

it("is written down for each order, and can be read by the day", async () => {
  const { desk, trader, lines } = await traded(true)
  const orders = ordersOf(lines)
  expect(orders).toHaveLength(2)
  for (const { times } of orders) {
    if (times?.indexTs === undefined || times.indexHeardTs === undefined)
      throw new Error("The order names no index reading.")
    // The turn begins at the look one second after the reading came, and the save took 30 ms more.
    expect(times.indexHeardTs - times.indexTs).toBe(700)
    expect(times.sentTs - times.indexHeardTs).toBe(1_030)
    expect((times.answeredTs ?? 0) - times.sentTs).toBe(470)
  }
  expect(delayDays(await desk.signals())).toMatchObject([
    {
      timed: 2,
      tickToOrder: { orders: 2, middleMs: 1_730, slowMs: 1_730 },
      heardToOrder: { orders: 2, middleMs: 1_030, slowMs: 1_030 },
      orderToAnswer: { orders: 2, middleMs: 470, slowMs: 470 },
    },
  ])
  // The status has the middle and the slowest tenth of the last 24 hours.
  expect((await desk.status())?.speed?.day).toMatchObject({
    tick: { count: 2, middleMs: 1_700, slowMs: 1_700 },
    heard: { count: 2, middleMs: 1_000, slowMs: 1_000 },
    saved: { count: 2 },
    answered: { count: 2 },
  })
  expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
})

it("changes no decision and no order", async () => {
  const [without, withTimes] = [await traded(false), await traded(true)]
  expect(ordersOf(without.lines).every((line) => !("times" in line))).toBe(true)
  const bare = (lines: readonly SignalLine[]) =>
    lines.map((line) => {
      if (line.kind !== "order") return { ...line, runId: "", clientId: "" }
      const { times: _, ...rest } = line
      return { ...rest, clientId: "" }
    })
  expect(bare(withTimes.lines)).toEqual(bare(without.lines))
})

it("has the exchange's own time of an order with real money, between when it left and when it was answered", async () => {
  // The exchange is the stand-in on this computer.
  const desk = await setUp("real")
  const clock = new OrderTimes(desk.clock.now, () => undefined)
  const open = desk.openFor("a")
  desk.show(A, 45, 47)
  desk.trader("a", {
    orderClock: clock,
    open: (...about) => {
      const venue = open(...about)
      clock.follow(venue.gateway)
      return venue
    },
  })
  await desk.arm(TAKE)
  await desk.until(async () => {
    const [order] = ordersOf(await desk.signals())
    if (!order?.times) throw new Error("No order is over yet.")
    const { lookTs, sentTs, exchangeTs, answeredTs } = order.times
    const way = [lookTs, sentTs, exchangeTs, answeredTs]
    expect(way).not.toContain(undefined)
    expect([...way].sort((a, b) => a! - b!)).toEqual(way)
  })
})
