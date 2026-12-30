import { BOOK_LEVELS_SENT } from "@ktrader/core"
import type { Alert, Book, Desk, LiveEvent } from "@ktrader/core"
import { contractUrl } from "@ktrader/kalshi/links"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Update } from "../lib/live/messages"
import { DEFAULT_SETTINGS } from "../lib/live/settings"
import { asSent, createPracticeSource } from "./practice-source"
import { startSession } from "./session"

const SECOND = 1_000
const MINUTE = 60 * SECOND

// Making up a quarter of an hour takes a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  // Most of a window is over.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 19, 44, 12, 345) })
  // Nothing in here may need a network.
  for (const name of ["fetch", "EventSource", "WebSocket"])
    vi.stubGlobal(name, () => {
      throw new Error(`${name} was used`)
    })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function start() {
  const updates: Update[] = []
  const session = startSession({
    settings: DEFAULT_SETTINGS,
    visible: true,
    createSource: createPracticeSource,
    post: (update) => updates.push(update),
  })
  const desk = (): Desk => {
    const last = updates.at(-1)?.desk
    if (!last) throw new Error("no desk has arrived")
    return last
  }
  return { updates, desk, session }
}

it("shows a complete market at once and says that it is made up", () => {
  const { updates, desk, session } = start()
  expect(updates).toHaveLength(1)
  const { ts, index, current, next, hours, feeds, nextEvent } = desk()
  expect(ts).toBe(Date.now())
  expect(index?.value).toBeGreaterThan(0)
  expect(index?.sd15m).toBeGreaterThan(0)
  // The whole window so far, as if the page had been open all along.
  expect(current?.path.length).toBeGreaterThan(850)
  expect(current?.flowFrom).toBeNull()
  expect(current?.score.blended).not.toBeNull()
  expect(next).not.toBeNull()
  expect(hours[0]?.above.length).toBeGreaterThan(5)
  expect(nextEvent?.ts).toBeGreaterThan(Date.now() + 30 * MINUTE)
  expect(updates[0]?.orders?.length).toBeGreaterThan(100)
  expect(feeds).toEqual([
    expect.objectContaining({
      state: "live",
      note: expect.stringMatching(/made-up/i) as string,
    }),
  ])
  session.stop()
})

it("says that the price it makes up is Bitcoin's", () => {
  const heard: LiveEvent[] = []
  createPracticeSource({
    push: (event) => heard.push(event),
    update: () => undefined,
  }).advance(null)
  const coins = heard.flatMap((event) =>
    event.type === "index" ? [event.coin] : []
  )
  expect(coins.length).toBeGreaterThan(850)
  expect(new Set(coins)).toEqual(new Set(["BTC"]))
})

it("names no real contract, so that no button can lead to one", () => {
  const { updates, desk, session } = start()
  const { current, next, hours } = desk()
  const contracts = [
    current,
    next,
    ...hours.flatMap(({ above, ranges }) => [...above, ...ranges]),
  ].flatMap((view) => view ?? [])
  expect(contracts.length).toBeGreaterThan(40)
  for (const { spec, quote } of contracts) {
    expect(parseMarket(spec.ticker)).toBeNull()
    // Kalshi looks up a name that no contract has.
    for (const url of [contractUrl(spec), contractUrl({ ticker: spec.ticker })])
      expect(url).toContain("/markets_by_ticker/practice-")
    expect(quote?.ticker).toBe(spec.ticker)
  }
  const names = new Set(contracts.map(({ spec }) => spec.ticker))
  const orders = updates[0]?.orders?.filter(
    ({ ts }) => ts > Date.now() - 60_000
  )
  expect(orders?.length).toBeGreaterThan(10)
  expect(orders?.every(({ ticker }) => names.has(ticker))).toBe(true)
  expect(current?.book?.ticker).toBe(current?.spec.ticker)
  // Without what practice mode has learned under these names, there would never be a call.
  const open = hours[0]?.above.find(
    ({ score }) => Math.abs((score.market ?? 0) - 0.5) < 0.3
  )
  expect(open?.score.modelWeight).toBeCloseTo(0.5, 3)
  session.stop()
})

it("renames what is said about a contract's trades along with the trades", () => {
  expect(
    asSent({
      type: "prints",
      prints: [],
      completeFrom: { "KXBTC15M-A": 5 },
      readAt: { "KXBTC15M-A": 9, "KXBTCD-B": 7 },
    })
  ).toEqual({
    type: "prints",
    prints: [],
    completeFrom: { "PRACTICE-KXBTC15M-A": 5 },
    readAt: { "PRACTICE-KXBTC15M-A": 9, "PRACTICE-KXBTCD-B": 7 },
  })
})

it("cuts a book to the prices a browser gets from the real server", () => {
  const side = (from: number, step: number) =>
    Array.from({ length: 40 }, (_, i) => ({ price: from + i * step, qty: 100 }))
  const book: Book = {
    ticker: "KXBTC15M-A",
    ts: 1,
    bids: side(5_000, -100),
    asks: side(5_100, 100),
  }
  const sent = asSent({ type: "book", book })
  if (sent.type !== "book") throw new Error("a book stays a book")
  expect(sent.book.ticker).toBe("PRACTICE-KXBTC15M-A")
  expect(sent.book.bids).toEqual(book.bids.slice(0, BOOK_LEVELS_SENT))
  expect(sent.book.asks).toEqual(book.asks.slice(0, BOOK_LEVELS_SENT))
  const rest = { levels: 15, qty: 1_500 }
  expect(sent.book.rest).toEqual({ bids: rest, asks: rest })
})

it("says what is known about the running window's trades", () => {
  const { desk, session } = start()
  expect(desk().current?.flowState).toBe("some")
  expect(desk().next?.flowState).toBe("not_open")
  session.stop()
})

it("goes on in real time, into the next window", () => {
  const { updates, desk, session } = start()
  const before = desk()
  vi.advanceTimersByTime(10 * SECOND)
  expect(Date.now() - desk().ts).toBeLessThan(SECOND)
  expect(desk().index?.ts).toBeGreaterThan(before.index?.ts ?? 0)

  vi.advanceTimersByTime(MINUTE)
  expect(desk().current?.spec).toMatchObject({
    openTs: Date.UTC(2026, 11, 28, 19, 45),
    floorStrike: expect.any(Number) as number,
  })
  const alerts = updates.flatMap((update): Alert[] => update.alerts ?? [])
  const kinds = new Set(alerts.map(({ kind }) => kind))
  expect(kinds).toContain("settled")
  expect(kinds).toContain("opened")
  session.stop()
})

it("catches up after the page was out of sight", () => {
  const { updates, desk, session } = start()
  session.receive({ type: "visible", visible: false })
  vi.advanceTimersByTime(4 * MINUTE)
  updates.length = 0
  session.receive({ type: "visible", visible: true })
  expect(updates).toHaveLength(1)
  expect(desk().ts).toBe(Date.now())
  expect(desk().index?.ts).toBeGreaterThan(Date.now() - 2 * SECOND)
  session.stop()
})
