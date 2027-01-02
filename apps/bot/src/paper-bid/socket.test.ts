/** The runner behind the real socket client, with the stand-in for Kalshi on the other end. */
import { KalshiSocket } from "@ktrader/kalshi/socket"
import { testClock, windowSpec } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import { systemClock } from "@ktrader/live/clock"
import { afterEach, expect, it, vi } from "vitest"

import { PaperBids } from "./bids"
import { LOOK_BACK, MINUTE, QUARTER } from "./forecast"
import type { BidLine } from "./records"
import { PaperBidRunner } from "./runner"

const CLOSE = Date.parse("2027-01-05T22:00:00Z")
const ticker = "KXETHD-27JAN0517-T2999.99"

const running: { stop: () => unknown }[] = []
afterEach(async () => {
  for (const item of running.splice(0).reverse()) await item.stop()
})

it("places by Kalshi's book, is filled by its trades and ends with the line", async () => {
  const clock = testClock(CLOSE - 600 * MINUTE - 3_000)
  const exchange = await MockExchange.start({ now: clock.now })
  const spec = {
    ...windowSpec(CLOSE - 15 * MINUTE),
    ticker,
    eventTicker: "KXETHD-27JAN0517",
    seriesTicker: "KXETHD",
    kind: "above" as const,
    floorStrike: 2999.99,
    floorInclusive: false,
    bands: [{ from: 100, to: 9_900, step: 100 }],
  }
  exchange.floor.addMarket(spec)
  exchange.floor.setBook(ticker, { bid: [[3_000, 900]], ask: [[4_000, 900]] })
  const lines: BidLine[] = []
  const socket = new KalshiSocket({
    credentials: exchange.credentials,
    url: exchange.hosts.socket,
    now: clock.now,
    series: ["KXETHD"],
    onEvent: (event) => {
      runner.onEvent(event)
    },
    onMarketEvent: (event) => {
      runner.onMarketEvent(event)
    },
  })
  const runner: PaperBidRunner = new PaperBidRunner({
    coins: [
      {
        series: "KXETHD",
        model: {
          hours: Array.from({ length: 48 }, () => 1),
          looks: [1, 24].map((hours) => ({
            hours,
            weights: [0, 1, 0, 0, 0],
            nu: 5,
            size: 1,
          })),
        },
        prices: {
          at: (minuteTs) => {
            const last = Math.floor(minuteTs / QUARTER) * QUARTER
            const quarters = new Map<number, number>()
            for (let back = 0; back <= LOOK_BACK / QUARTER; back++)
              quarters.set(last - back * QUARTER, back % 2 ? 3000 : 3003)
            return Promise.resolve({ price: 3000, quarters })
          },
        },
      },
    ],
    clock: { ...systemClock, now: clock.now },
    socket,
    levelsOf: () => Promise.resolve([{ ...spec }]),
    bids: (write) => new PaperBids(write),
    store: { read: () => [], write: (_, line) => lines.push(line) },
    say: () => undefined,
  })
  running.push(exchange, socket, runner)
  socket.start()
  runner.start()
  const eventually = (check: () => void) =>
    vi.waitFor(check, { interval: 20, timeout: 20_000 })

  await eventually(() => {
    expect(lines).toEqual([
      expect.objectContaining({ type: "placed", price: 3_100, ahead: 0 }),
    ])
  })
  exchange.floor.trade(ticker, "no", 3_000, 400)
  await eventually(() => {
    expect(lines[1]).toMatchObject({ type: "fill", qty: 400, by: "through" })
  })
  exchange.disconnect()
  await eventually(() => {
    expect(lines[2]).toMatchObject({
      type: "ended",
      filled: 400,
      isIncomplete: true,
    })
  })
})
