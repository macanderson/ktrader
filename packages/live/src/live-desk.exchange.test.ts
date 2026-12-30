/** The desk against the made-up exchange: real sockets, two coins, one stream. */
import type { LiveEvent } from "@ktrader/core"
import { upDownOf } from "@ktrader/kalshi/coins"
import { NOON, testClock } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import { afterEach, expect, it, vi } from "vitest"

import { systemClock } from "./clock"
import { createDesk } from "./live-desk"
import { hubBudget, openHub } from "./open-hub"
import { hourSpecs, windowSpec } from "./testing/specs"

const MINUTE = 60_000

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const eventually = (check: () => void) =>
  vi.waitFor(check, { timeout: 20_000, interval: 20 })

it("follows two coins at one exchange, each on its own index", async () => {
  const ether = upDownOf("KXETH15M")
  if (!ether) throw new Error("Ether's series is not listed")
  const { now } = testClock(NOON + 5 * MINUTE)
  const exchange = await MockExchange.start({ now })
  cleanups.push(() => exchange.stop())
  const windows = [
    windowSpec(NOON, { floorStrike: 60_000 }),
    windowSpec(NOON + 15 * MINUTE),
    windowSpec(NOON, { floorStrike: 2_999 }, ether),
    windowSpec(NOON + 15 * MINUTE, {}, ether),
  ]
  for (const spec of [
    ...windows,
    ...hourSpecs({ closeTs: NOON + 60 * MINUTE, count: 10 }),
  ])
    exchange.floor.addMarket(spec)
  const [, , etherNow] = windows

  // Every hub spends from the one allowance of requests that the key has.
  const budget = hubBudget(now)
  const desk = createDesk({
    clock: { now },
    inputs: {
      learned: {},
      events: [],
      settings: { bankroll: 0, risk: "standard" },
    },
    openHub: (of) =>
      openHub({
        credentials: exchange.credentials,
        hosts: exchange.hosts,
        clock: { ...systemClock, now },
        of,
        budget,
      }),
  })
  cleanups.push(() => desk.stop())
  const events: LiveEvent[] = []
  desk.on((event) => events.push(event))
  desk.start()
  expect(desk.follow(["KXETH15M"])).toEqual([])

  const listed = () =>
    events
      .findLast((event) => event.type === "markets")
      ?.markets.filter(({ kind }) => kind === "updown")
      .map(({ ticker }) => ticker)
  await eventually(() =>
    expect(listed()).toEqual(windows.map(({ ticker }) => ticker))
  )
  await eventually(() => expect(exchange.connections).toBe(2))

  // Nothing of Ether's index has come yet, so nothing of Ether's is traded.
  expect(desk.problem("KXETH15M", now())).toContain(
    "The bot opens nothing on Ethereum's contracts until the index arrives."
  )
  expect(desk.view(etherNow?.ticker ?? "", now())).toBeNull()

  // Kalshi sends each index to the connection that asked for it.
  const send = setInterval(() => {
    exchange.index(60_000.5)
    exchange.index(3_000.25, now(), "ETHUSD_RTI")
  }, 100)
  cleanups.push(() => clearInterval(send))
  await eventually(() => expect(desk.problem("KXETH15M", now())).toBeNull())
  expect(desk.problems(now())).toEqual([])
  expect(desk.view(etherNow?.ticker ?? "", now())?.spec).toMatchObject({
    ticker: etherNow?.ticker,
    coin: "ETH",
  })
  // The one stream carries the home coin's index, and Ether's never passes for it.
  const official = () =>
    new Set(
      events.flatMap((event) =>
        event.type === "index" && event.tick.source === "official"
          ? [event.tick.value]
          : []
      )
    )
  await eventually(() => expect([...official()]).toEqual([60_000.5]))

  // Ether's index stops. Five seconds later its contracts are not traded any more, and Bitcoin's still are.
  clearInterval(send)
  const keep = setInterval(() => exchange.index(60_000.5), 100)
  cleanups.push(() => clearInterval(keep))
  await eventually(() =>
    expect(desk.problem("KXETH15M", now())).toContain(
      "The bot opens nothing on Ethereum's contracts until the index arrives."
    )
  )
  expect(desk.problem("KXBTC15M", now())).toBeNull()
  expect(desk.view(windows[0]?.ticker ?? "", now())).not.toBeNull()
}, 60_000)
