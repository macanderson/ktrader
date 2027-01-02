import type { LiveEvent, MarketSpec, Print } from "@ktrader/core"
import { market, OPEN, print } from "@ktrader/core/flow/testing"
import { learnedWith } from "@ktrader/core/learning/testing"
import type { EngineInputs } from "@ktrader/core/live/engine"
import { BITCOIN_MODEL } from "@ktrader/core/pricing/volatility-coins"
import { EVERY_MINUTE as rule } from "@ktrader/core/rules/learned-odds"
import { CLOSES_AT_NIGHT } from "@ktrader/core/testing/trading-hours"
import { isTradingMinute } from "@ktrader/core/trading-hours"
import { BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Update } from "../lib/live/messages"
import { DEFAULT_SETTINGS } from "../lib/live/settings"
import type { Settings } from "../lib/live/settings"
import { startSession } from "./session"
import type { Session } from "./session"
import type { Intake } from "./source"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const DAY = 1_440 * MINUTE
const window = market()
let session: Session | null = null

beforeEach(() => {
  vi.useFakeTimers({ now: OPEN + 5 * MINUTE })
})
afterEach(() => {
  session?.stop()
  vi.useRealTimers()
})

/** A session on a source that says only what the test tells it to. */
function start(
  visible = true,
  settings: Settings = DEFAULT_SETTINGS,
  of = BITCOIN_15M
) {
  const updates: Update[] = []
  const calls: string[] = []
  let intake: Intake | null = null
  const running = startSession({
    of,
    settings,
    visible,
    createSource(engine, asked) {
      // The engine and its source are about the same coin.
      expect(asked).toBe(of)
      intake = engine
      return {
        open: () => void calls.push("open"),
        close: () => void calls.push("close"),
        advance: () => Date.now(),
      }
    },
    post: (update) => updates.push(update),
  })
  session = running
  const push = (event: LiveEvent) => intake?.push(event)
  const update = (inputs: Partial<EngineInputs>) => intake?.update(inputs)
  return { updates, calls, push, update, running }
}

const markets = (...specs: MarketSpec[]): LiveEvent => ({
  type: "markets",
  markets: specs,
})
const prints = (...some: Print[]): LiveEvent => ({
  type: "prints",
  prints: some,
})
const tick = (value: number, coin?: string): LiveEvent => ({
  type: "index",
  tick: { ts: Date.now(), value, source: "official" },
  ...(coin !== undefined && { coin }),
})
const settled = { ...window, status: "settled", result: "yes" } as const
const show = (visible: boolean) => ({ type: "visible", visible }) as const

describe("posting", () => {
  it("sends a first desk at once, before anything is known", () => {
    const { updates, calls } = start()
    expect(calls).toEqual(["open"])
    expect(updates).toHaveLength(1)
    expect(updates[0]?.desk).toMatchObject({ mode: null, current: null })
  })

  it("sends four desks a second while things happen, and one when nothing does", () => {
    const { updates, push } = start()
    updates.length = 0
    for (let i = 0; i < 100; i++) {
      push(tick(50_000 + i))
      vi.advanceTimersByTime(50)
    }
    expect(updates).toHaveLength(20)
    expect(updates.at(-1)?.desk?.index?.value).toBeGreaterThan(50_090)
    updates.length = 0
    vi.advanceTimersByTime(10 * SECOND)
    expect(updates.length).toBeGreaterThanOrEqual(9)
    expect(updates.length).toBeLessThanOrEqual(10)
  })

  it("sends every order and every alert once", () => {
    const { updates, push } = start()
    push(markets(window))
    push(
      prints(
        print(Date.now(), "yes", 50, 60_000),
        print(Date.now(), "no", 50, 1)
      )
    )
    vi.advanceTimersByTime(3 * SECOND)
    push(markets(settled))
    vi.advanceTimersByTime(3 * SECOND)
    const orders = updates.flatMap((update) => update.orders ?? [])
    expect(orders.map(({ tier }) => tier).sort()).toEqual(["mega", "retail"])
    const alerts = updates.flatMap((update) => update.alerts ?? [])
    expect(alerts.map(({ kind }) => kind)).toEqual(["big_order", "settled"])
  })
})

it("shows the price of the coin that the page is about, and of no other", () => {
  const ether = upDownOf("KXETH15M")
  if (ether === null) throw new Error("nobody follows Ethereum")
  for (const [of, value] of [
    [BITCOIN_15M, 50_000],
    [ether, 3_000],
  ] as const) {
    const { updates, push, running } = start(true, DEFAULT_SETTINGS, of)
    // A reading without a name is Bitcoin's.
    push(tick(50_000))
    push(tick(3_000, "ETH"))
    vi.advanceTimersByTime(SECOND)
    expect(updates.at(-1)?.desk?.index?.value, of.series).toBe(value)
    running.stop()
  }
})

it("has odds in the first seconds after a closed night, for a price that has some", () => {
  const ether = upDownOf("KXETH15M")
  if (ether === null) throw new Error("nobody follows Ethereum")
  const coin = { ...ether.coin, tradingHours: CLOSES_AT_NIGHT }
  // 9:30 AM in New York on the day after the last evening whose minutes are known.
  const openTs = Date.UTC(2026, 11, 29, 14, 30)
  const evening = Date.UTC(2026, 11, 28, 21)
  vi.setSystemTime(openTs + SECOND)
  const { updates, push, update } = start(true, DEFAULT_SETTINGS, {
    ...ether,
    coin,
  })
  update({
    closes: Array.from({ length: 14 * 1_440 }, (_, i) => evening - i * MINUTE)
      .filter((ts) => isTradingMinute(CLOSES_AT_NIGHT, ts))
      .toReversed()
      .map((ts, i) => ({ ts, close: i % 2 === 0 ? 3_000 : 3_001.8 })),
  })
  const ticker = "KXETH15M-26DEC290945-45"
  const closeTs = openTs + 15 * MINUTE
  const floorStrike = 3_000
  push(markets(market({ ticker, coin: "ETH", openTs, closeTs, floorStrike })))
  push(tick(3_002, "ETH"))
  vi.advanceTimersByTime(SECOND)
  expect(updates.at(-1)?.desk?.current?.fair?.yes).toBeGreaterThan(0.5)
})

describe("the rule that is followed", () => {
  const follow = (followed: typeof rule | null) =>
    ({ type: "follow", rule: followed }) as const

  it("is judged on the current contract with every desk, and with none while nobody asks", () => {
    const { updates, push, running } = start()
    push(markets(window))
    vi.advanceTimersByTime(SECOND)
    expect(updates.some((update) => "call" in update)).toBe(false)

    running.receive(follow(rule))
    // Without a price or a Bitcoin index there is nothing to buy, and the answer says so.
    expect(updates.at(-1)?.call).toMatchObject({
      ticker: window.ticker,
      closeTs: window.closeTs,
      ts: Date.now(),
      side: null,
      qty: null,
    })
    expect(updates.at(-1)?.call?.why).not.toBeNull()
    expect(updates.at(-1)?.call?.sides).toHaveLength(2)

    running.receive(follow(null))
    updates.length = 0
    vi.advanceTimersByTime(2 * SECOND)
    expect(updates.length).toBeGreaterThan(0)
    expect(updates.some((update) => "call" in update)).toBe(false)
  })

  it("says nothing without a contract, and nothing about one of another kind", () => {
    const { updates, push, running } = start()
    running.receive(follow(rule))
    expect(updates.at(-1)?.call).toBeNull()
    push(markets(window))
    running.receive(follow({ ...rule, market: "above" }))
    expect(updates.at(-1)?.desk?.current?.spec.ticker).toBe(window.ticker)
    expect(updates.at(-1)?.call).toBeNull()
  })
})

describe("a followed rule that goes by the nightly numbers", () => {
  const { entry } = rule
  if (entry.kind !== "edge") throw new Error("the rule reads no odds")
  const nightlyRule = {
    ...rule,
    entry: { ...entry, numbers: "nightly" },
  } as const
  const learned = { KXBTC15M: learnedWith(0.5, 0.02, OPEN) }
  /** A night after which the coin moves more than by its fixed numbers. */
  const night = {
    ts: Math.floor(OPEN / DAY) * DAY,
    hours: BITCOIN_MODEL.hours,
    minutes: BITCOIN_MODEL.minutes,
    horizons: BITCOIN_MODEL.horizons.map(({ minutes, weights }) => ({
      minutes,
      weights: weights.map((weight, i) => weight + (i === 0 ? 0.8 : 0)),
    })),
  }

  /** What the page says about the rule, on a price that both sides have odds for. */
  function callOf(followed: typeof rule, inputs: Partial<EngineInputs>) {
    const { updates, push, update, running } = start()
    const until = Math.floor(Date.now() / MINUTE) * MINUTE
    update({
      learned,
      closes: Array.from({ length: 2_880 }, (_, i) => ({
        ts: until - (2_879 - i) * MINUTE,
        close: i % 2 === 0 ? 50_000 : 50_030,
      })),
      ...inputs,
    })
    push({
      type: "hello",
      mode: "poll",
      now: Date.now(),
      lifetimeMs: 290_000,
    })
    push(markets(window))
    push(tick(50_060))
    push({
      type: "quotes",
      quotes: [
        {
          ts: Date.now(),
          ticker: window.ticker,
          bid: 5_800,
          ask: 5_900,
          bidQty: 10_000,
          askQty: 10_000,
          last: null,
        },
      ],
    })
    running.receive({ type: "follow", rule: followed })
    const call = updates.at(-1)?.call
    running.stop()
    return { side: call?.side, odds: call?.sides[0]?.odds }
  }

  it("says nothing of a rule with odds that only the bot works out", () => {
    const scored = {
      ...rule,
      entry: {
        ...entry,
        numbers: "variables",
        modelVersion: "a".repeat(64),
      },
    } as const
    const none = { side: undefined, odds: undefined }
    expect(callOf(scored, {})).toEqual(none)
  })

  it("has no odds while there is no night, as in the bot", () => {
    expect(callOf(rule, {}).odds).toEqual(expect.any(Number))
    expect(callOf(nightlyRule, {})).toEqual({ side: null, odds: null })
  })

  it("has the odds of the night, and leaves another rule on the fixed numbers", () => {
    const nightly = { nights: { BTC: [night] }, learned }
    const [fixed, own] = [rule, nightlyRule].map((one) =>
      callOf(one, { nightly })
    )
    expect(fixed?.odds).toBe(callOf(rule, {}).odds)
    expect(own?.odds).toEqual(expect.any(Number))
    expect(own?.odds).not.toBe(fixed?.odds)
  })
})

describe("a hidden page", () => {
  it("gets the alerts at once and the rest when it is looked at again", () => {
    const { updates, push, running } = start()
    push(markets(window))
    vi.advanceTimersByTime(SECOND)
    running.receive(show(false))
    updates.length = 0
    push(
      prints(
        print(Date.now(), "yes", 50, 60_000),
        print(Date.now(), "no", 50, 1)
      )
    )
    vi.advanceTimersByTime(30 * SECOND)
    expect(updates).toEqual([
      { alerts: [expect.objectContaining({ kind: "big_order" })] },
    ])
    push(tick(50_123))
    running.receive(show(true))
    expect(updates).toHaveLength(2)
    expect(updates[1]?.desk?.index?.value).toBe(50_123)
    expect(updates[1]?.orders).toHaveLength(2)
    expect(updates[1]?.alerts).toEqual([])
  })

  it("lets go of its connections after two minutes and takes them up again", () => {
    const { updates, calls, running } = start()
    running.receive(show(false))
    vi.advanceTimersByTime(119 * SECOND)
    expect(calls).toEqual(["open"])
    // Being told twice does not start the two minutes again.
    running.receive(show(false))
    vi.advanceTimersByTime(2 * SECOND)
    expect(calls).toEqual(["open", "close"])
    vi.advanceTimersByTime(60 * MINUTE)
    expect(vi.getTimerCount()).toBe(0)

    updates.length = 0
    running.receive(show(true))
    expect(calls).toEqual(["open", "close", "open"])
    expect(updates).toHaveLength(1)
    expect(updates[0]?.desk?.ts).toBe(Date.now())
    vi.advanceTimersByTime(10 * MINUTE)
    expect(calls).toEqual(["open", "close", "open"])
  })

  it("keeps watching when alerts in the background are on", () => {
    const always = { ...DEFAULT_SETTINGS, backgroundAlerts: true }
    const { updates, calls, push, running } = start(false, always)
    push(markets(window))
    vi.advanceTimersByTime(60 * MINUTE)
    expect(calls).toEqual(["open"])
    push(markets(settled))
    vi.advanceTimersByTime(SECOND)
    expect(updates).toEqual([
      { alerts: [expect.objectContaining({ kind: "settled" })] },
    ])

    // Switched off and on again in another tab.
    running.receive({ type: "settings", settings: DEFAULT_SETTINGS })
    expect(calls).toEqual(["open", "close"])
    running.receive({ type: "settings", settings: always })
    expect(calls).toEqual(["open", "close", "open"])
  })
})

it("applies new settings at once", () => {
  const { updates, running } = start()
  updates.length = 0
  running.receive({
    type: "settings",
    settings: { ...DEFAULT_SETTINGS, sound: true },
  })
  expect(updates).toHaveLength(1)
  running.stop()
  vi.advanceTimersByTime(MINUTE)
  expect(updates).toHaveLength(1)
})
