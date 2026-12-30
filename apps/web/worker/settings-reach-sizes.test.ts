/** The way of a bankroll from the settings page to a suggested size: store, message, session, engine. */
import type { Desk, LiveEvent } from "@ktrader/core"
import { market, OPEN } from "@ktrader/core/flow/testing"
import { learnedWith } from "@ktrader/core/learning/testing"
import { DOLLAR } from "@ktrader/core/units"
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
  const contracts = () => {
    const verdict = desk?.current?.score.verdict
    return verdict?.kind === "trade" ? verdict.contracts : null
  }

  change({ bankroll: 1_000 * DOLLAR, risk: 1_000 })
  const tenth = contracts() ?? 0
  expect(tenth).toBeGreaterThan(50)
  change({ bankroll: 2_000 * DOLLAR })
  expect(Math.floor((contracts() ?? 0) / 2)).toBe(tenth)
  change({ bankroll: 1_000 * DOLLAR, risk: 2_000 })
  expect(Math.floor((contracts() ?? 0) / 2)).toBe(tenth)
  // $20 at 61¢ and a fee of 1.67¢: $20 / $0.6267 = 31 contracts.
  change({ maxTrade: 20 * DOLLAR })
  expect(contracts()).toBe(31)
  change({ maxTrade: 0 })
  expect(Math.floor((contracts() ?? 0) / 2)).toBe(tenth)
  session.stop()
})
