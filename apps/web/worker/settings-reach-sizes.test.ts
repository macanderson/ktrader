/** The way of a bankroll from the settings page to a suggested size: store, message, session, engine. */
import type { Desk, LiveEvent } from "@ktrader/core"
import { market, OPEN } from "@ktrader/core/flow/testing"
import { score } from "@ktrader/core/decide"
import { sizesOf } from "@ktrader/core/live/risk-profile"
import { learnedWith } from "@ktrader/core/learning/testing"
import { CONTRACT, DOLLAR, qtyFromContracts } from "@ktrader/core/units"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createSettingsStore } from "../lib/live/settings"
import { createAccountSettings } from "../lib/settings/account"
import { startSession } from "./session"
import type { Intake } from "./source"

const MINUTE = 60_000
const NOW = OPEN + 200_000

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

/** Bitcoin is $300 above the strike and "yes" costs 61¢: cheap, by odds that have proven themselves. */
function cheapWindow(engine: Intake): void {
  const window = market()
  engine.update({
    closes: Array.from({ length: 2_880 }, (_, i) => ({
      ts: OPEN - (2_879 - i) * MINUTE,
      close: i % 2 === 0 ? 50_030 : 50_000,
    })),
    learned: { KXBTC15M: learnedWith(0.5, 0.02, OPEN) },
  })
  const events: LiveEvent[] = [
    { type: "hello", mode: "socket", now: NOW, lifetimeMs: 290_000 },
    { type: "markets", markets: [window] },
    { type: "index", tick: { ts: NOW, value: 50_300, source: "official" } },
    {
      type: "quotes",
      quotes: [
        {
          ticker: window.ticker,
          ts: NOW,
          bid: 6_000,
          bidQty: 1_000_000,
          ask: 6_100,
          askQty: 1_000_000,
          last: null,
        },
      ],
    },
  ]
  events.forEach((event) => engine.push(event))
}

it("the settings somebody starts with have room for a trade at the smallest edge", () => {
  const { bankroll, risk } = createSettingsStore(null).get()
  const { bankroll: money, kellyShare, maxTrade } = sizesOf({ bankroll, risk })
  expect([money, kellyShare, maxTrade]).toEqual([100 * DOLLAR, 0.5, null])
  const now = OPEN + 5 * MINUTE
  for (const price of [1_000, 2_500, 5_000, 7_500, 9_000]) {
    const spec = market()
    const { ticker } = spec
    const fee = (0.07 * price * (10_000 - price)) / 10_000
    const { verdict } = score({
      now,
      spec,
      quote: {
        ticker,
        ts: now,
        bid: price - 100,
        bidQty: 100_000,
        ask: price,
        askQty: 100_000,
        last: null,
      },
      fair: { ticker, ts: now, yes: 0.5, expected: 0, sd: 1, z: 0 },
      // Worth one cent more than it costs with its fee, and a hair.
      blended: (price + fee + 101) / 10_000,
      modelWeight: 1,
      oddsError: 0,
      newsWindow: false,
      atRisk: 0,
      bankroll: money,
      kellyShare,
      maxTrade,
    })
    expect(verdict.kind, `at ${price / 100}¢`).toBe("trade")
  }
})

it("a changed bankroll changes the suggested number of contracts at once", () => {
  const settings = createSettingsStore(null)
  const { change } = createAccountSettings({
    settings,
    storage: null,
    send: () => Promise.reject(new Error("no server in this test")),
    practice: true,
    now: () => NOW,
  })
  let desk: Desk | undefined
  const session = startSession({
    settings: settings.get(),
    visible: true,
    createSource(engine) {
      cheapWindow(engine)
      return {
        open: () => undefined,
        close: () => undefined,
        advance: () => NOW,
      }
    },
    post: (update) => {
      desk = update.desk ?? desk
    },
  })
  // What the page's store does with every change: see `lib/live/store.ts`.
  settings.subscribe(() =>
    session.receive({ type: "settings", settings: settings.get() })
  )
  /** In hundredths of a contract. */
  const size = () => {
    const verdict = desk?.current?.score.verdict
    return verdict?.kind === "trade" ? qtyFromContracts(verdict.contracts) : 0
  }

  change({ bankroll: 1_000 * DOLLAR, risk: 1_000 })
  const tenth = size()
  expect(tenth).toBeGreaterThan(50 * CONTRACT)
  change({ bankroll: 2_000 * DOLLAR })
  expect(Math.floor(size() / 2)).toBe(tenth)
  change({ bankroll: 1_000 * DOLLAR, risk: 2_000 })
  expect(Math.floor(size() / 2)).toBe(tenth)
  // $20 at 61¢ and a fee of 1.6653¢: $20 / $0.626653 = 31.91 contracts.
  change({ maxTrade: 20 * DOLLAR })
  expect(size()).toBe(3_191)
  change({ maxTrade: 0 })
  expect(Math.floor(size() / 2)).toBe(tenth)
  session.stop()
})
