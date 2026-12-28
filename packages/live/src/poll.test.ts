import type { Book, MarketSpec, Print } from "@ktrader/core"
import type { CompleteFrom } from "@ktrader/core/live/trades"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { systemClock } from "./clock"
import { explain } from "./health"
import { POLL_EVERY, startPolling } from "./poll"
import { createTape } from "./tape"
import { fakeKalshi, REFUSAL } from "./testing/fake-kalshi"
import { hourSpecs, windowSpec } from "./testing/specs"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const NOON = Date.UTC(2026, 11, 28, 17)

function setup(markets: MarketSpec[], tradesPerSecond = 5) {
  const kalshi = fakeKalshi({ tradesPerSecond })
  const tape = createTape()
  const books: Book[] = []
  const prints: Print[] = []
  const complete: CompleteFrom[] = []
  const problems: string[] = []
  const poller = startPolling({
    rest: kalshi.rest,
    clock: systemClock,
    every: POLL_EVERY,
    markets: () => markets,
    knownUntil: (ticker) => tape.knownUntil(ticker),
    onBooks: (some) => books.push(...some),
    onTrades: (history) => {
      const event = tape.add(history.prints, history.completeFrom)
      prints.push(...(event?.prints ?? []))
      if (event?.completeFrom) complete.push(event.completeFrom)
    },
    onProblem: (what, error) => problems.push(`${what}: ${explain(error)}`),
  })
  return { kalshi, poller, books, prints, complete, problems }
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const [window, later] = [windowSpec(NOON), windowSpec(NOON + 15 * MINUTE)]

beforeEach(() => vi.useFakeTimers({ now: NOON + MINUTE }))
afterEach(() => vi.useRealTimers())

it("reads trades by time without missing or repeating one", async () => {
  const { kalshi, prints, complete } = setup([window])
  await pass(MINUTE)
  // The last read was four seconds ago at most.
  const last = prints.at(-1)?.ts ?? 0
  expect(last).toBeGreaterThan(NOON + 2 * MINUTE - 5 * SECOND)
  expect(prints).toEqual(kalshi.tradesBetween(window.ticker, NOON, last + 1))
  expect(complete).toEqual([{ [window.ticker]: NOON }])
})

it("says how far back it got when a window is already busy", async () => {
  const { prints, complete } = setup([window], 200)
  await pass(0)
  // A minute at 200 a second is 12,000 trades. Five pages reach back 25 seconds.
  expect(prints).toHaveLength(5_000)
  expect(complete).toEqual([{ [window.ticker]: (prints[0]?.ts ?? 0) + 1 }])
})

it("reads the prices of all open contracts in one request, every second", async () => {
  const hourly = hourSpecs({ closeTs: NOON + 60 * MINUTE, count: 10 })
  const { kalshi, books } = setup([window, later, ...hourly])
  await pass(0)
  const open = [window.ticker, ...hourly.map(({ ticker }) => ticker)]
  expect(books.map(({ ticker }) => ticker)).toEqual(open)
  await pass(10 * SECOND)
  const reads = kalshi.requests.filter(({ kind }) => kind === "books")
  expect(reads).toHaveLength(11)
  expect(books).toHaveLength(11 * open.length)
})

it("collects the last trades of a window after it has closed", async () => {
  vi.setSystemTime(NOON + 15 * MINUTE - SECOND)
  const { kalshi, prints } = setup([window, later])
  await pass(20 * SECOND)
  const close = NOON + 15 * MINUTE
  const mine = prints.filter(({ ticker }) => ticker === window.ticker)
  expect(mine.filter(({ ts }) => ts < close)).toEqual(
    kalshi.tradesBetween(window.ticker, NOON, close)
  )
  expect(prints.some(({ ticker }) => ticker === later.ticker)).toBe(true)
})

it("says what failed, asks less and less often, and recovers", async () => {
  const { kalshi, books, problems } = setup([window])
  await pass(SECOND - 1)
  const read = books.length
  kalshi.refused.add("books")
  const failed = () =>
    problems.filter((problem) => problem === `books: ${REFUSAL}`).length
  // After 1, 2, 4 and 8 seconds, and from then on every 15.
  const counts = []
  for (const seconds of [1, 2, 4, 8, 15, 15]) {
    await pass(seconds * SECOND)
    counts.push(failed())
  }
  expect(counts).toEqual([1, 2, 3, 4, 5, 6])
  expect(books).toHaveLength(read)
  // Trades have a rhythm of their own.
  expect(problems).toHaveLength(6)
  kalshi.refused.clear()
  await pass(15 * SECOND)
  const recovered = books.length
  expect(recovered).toBeGreaterThan(read)
  await pass(3 * SECOND)
  expect(books).toHaveLength(recovered + 3)
})

it("reads the running window first when the last one still has trades to come", async () => {
  vi.setSystemTime(NOON + 15 * MINUTE + 5 * SECOND)
  const { prints } = setup([window, later])
  await pass(0)
  expect(prints[0]?.ticker).toBe(later.ticker)
  expect(prints.at(-1)?.ticker).toBe(window.ticker)
})

it("reads at once when told to, but never twice at the same time", async () => {
  const { kalshi, poller } = setup([window])
  poller.readNow()
  await pass(0)
  expect(kalshi.requests).toHaveLength(2)
  await pass(SECOND / 2)
  poller.readNow()
  await pass(0)
  expect(kalshi.requests).toHaveLength(4)
  // From here on the usual rhythm, counted from now.
  await pass(SECOND - 1)
  expect(kalshi.requests).toHaveLength(4)
  await pass(1)
  expect(kalshi.requests).toHaveLength(5)
})

it("leaves nothing running when it stops", async () => {
  const { kalshi, poller } = setup([window])
  await pass(SECOND)
  poller.stop()
  expect(vi.getTimerCount()).toBe(0)
  const asked = kalshi.requests.length
  poller.readNow()
  await pass(MINUTE)
  expect(kalshi.requests).toHaveLength(asked)
})
