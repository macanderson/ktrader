import type { ContractView, Desk } from "@ktrader/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPracticeSource } from "../../worker/practice-source"
import { startSession } from "../../worker/session"
import type { Session } from "../../worker/session"
import type { ToWorker } from "./messages"
import {
  bitcoinPrice,
  buysBySeries,
  flowWindow,
  hourAt,
  hourCloses,
  oldestPrice,
  priceAgeWords,
  windowSpecs,
} from "./parts"
import { createSettingsStore } from "./settings"
import { createLiveStore, createReader } from "./store"
import type { WorkerLike } from "./store"

const SECOND = 1_000

// Making up a quarter of an hour takes a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  // Half of a window is over.
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 19, 37, 30, 120) })
})
afterEach(() => {
  vi.useRealTimers()
})

/** The page's store with the real worker code behind it, on the made-up market. Everything that crosses is a copy, as between threads. */
function practicePage() {
  let session: Session | null = null
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => session?.stop(),
    postMessage(message: ToWorker) {
      if (message.type !== "start") return session?.receive(message)
      session = startSession({
        settings: message.settings,
        visible: message.visible,
        createSource: createPracticeSource,
        post: (update) =>
          worker.onmessage?.call(
            null as never,
            {
              data: structuredClone(update),
            } as MessageEvent
          ),
      })
    },
  }
  const store = createLiveStore({
    createWorker: () => worker,
    settings: createSettingsStore(null),
    page: () => ({
      location: { origin: "https://ktrader.test", search: "?practice" },
      document: Object.assign(new EventTarget(), {
        visibilityState: "visible" as DocumentVisibilityState,
      }),
    }),
  })
  store.subscribe(() => undefined)
  const desk = (): Desk => {
    const { desk } = store.get()
    if (!desk) throw new Error("no desk has arrived")
    return desk
  }
  return { store, desk }
}

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

describe("the parts of the desk the pages read", () => {
  it("count what is worth buying, series by series", () => {
    const desk = practicePage().desk()
    const isBuy = ({ score }: ContractView) => score.verdict.kind === "trade"
    const [hour] = desk.hours
    expect(desk.hours).toHaveLength(1)
    expect(buysBySeries(desk)).toEqual({
      KXBTC15M: [desk.current, desk.next].filter((one) => one && isBuy(one))
        .length,
      KXBTCD: hour?.above.filter(isBuy).length,
      KXBTC: hour?.ranges.filter(isBuy).length,
    })
    expect(
      buysBySeries({ ...desk, current: null, next: null, hours: [] })
    ).toEqual({ KXBTC15M: 0, KXBTCD: 0, KXBTC: 0 })
  })

  it("say how old the oldest price of an hour is", () => {
    const desk = practicePage().desk()
    const above = desk.hours[0]?.above ?? []
    const later = desk.ts + 7 * SECOND
    const age = oldestPrice(above, later) ?? 0
    expect(age).toBeGreaterThanOrEqual(7)
    expect(age).toBeGreaterThanOrEqual(
      oldestPrice(above.slice(0, 1), later) ?? 0
    )
    expect(oldestPrice([], later)).toBeNull()
    expect(priceAgeWords(1)).toBe(
      "Every price was confirmed in the last second."
    )
    expect(priceAgeWords(7)).toBe(
      "Every price was confirmed in the last 7 seconds."
    )
  })

  it("find the chosen hour, or the one trading now when that is gone", () => {
    const desk = practicePage().desk()
    const [first] = desk.hours
    expect(hourCloses(desk)).toEqual(desk.hours.map(({ closeTs }) => closeTs))
    expect(hourAt(desk, null)).toBe(first)
    expect(hourAt(desk, first?.closeTs ?? 0)).toBe(first)
    expect(hourAt(desk, 1)).toBe(first)
    expect(hourAt({ ...desk, hours: [] }, null)).toBeNull()
  })

  it("hold the money of the running window for Flow, or why nobody can tell", () => {
    const desk = practicePage().desk()
    const { current } = desk
    const window = {
      ticker: current?.spec.ticker,
      openTs: current?.spec.openTs,
      closeTs: current?.spec.closeTs,
      flowFrom: null,
    }
    expect(current?.flow).not.toBeNull()
    expect(flowWindow(desk)).toEqual({
      ...window,
      flow: current?.flow,
      flowState: "some",
    })
    expect(flowWindow({ ...desk, current: null })).toBeNull()
    // The window stays, with the reason: trades that are not known are not the same as no window.
    expect(
      flowWindow({
        ...desk,
        current: current && { ...current, flow: null, flowState: "unknown" },
      })
    ).toEqual({ ...window, flow: null, flowState: "unknown" })
  })

  it("name the 15-minute contracts that are listed", () => {
    const desk = practicePage().desk()
    expect(windowSpecs(desk)).toEqual([desk.current?.spec, desk.next?.spec])
    expect(windowSpecs({ ...desk, current: null, next: null })).toEqual([])
  })

  it("are the very same objects for as long as what they show has not changed", () => {
    const { store, desk } = practicePage()
    const latest = () => store.get().desk
    const parts = {
      price: createReader(latest, bitcoinPrice),
      closes: createReader(latest, hourCloses),
      hour: createReader(latest, (now) => hourAt(now, null)),
      windows: createReader(latest, windowSpecs),
      flow: createReader(latest, flowWindow),
      buys: createReader(latest, buysBySeries),
    }
    type Name = keyof typeof parts
    const names = Object.keys(parts) as Name[]
    const read = () =>
      Object.fromEntries(names.map((name) => [name, parts[name]()])) as Record<
        Name,
        unknown
      >

    const changes = Object.fromEntries(names.map((name) => [name, 0]))
    let before = read()
    let deskBefore = desk()
    for (let second = 0; second < 40; second++) {
      vi.advanceTimersByTime(SECOND)
      const now = read()
      // The whole desk is new every time: the clock is part of it.
      expect(desk()).not.toBe(deskBefore)
      for (const name of names) {
        // Equal means identical. That is what lets a page stay as it is.
        expect(now[name] === before[name], name).toBe(
          same(now[name], before[name])
        )
        if (now[name] !== before[name]) changes[name] = (changes[name] ?? 0) + 1
      }
      before = now
      deskBefore = desk()
    }

    // Bitcoin moves every second, and so does the money in the window.
    expect(changes.price).toBeGreaterThan(30)
    expect(changes.flow).toBeGreaterThan(30)
    // Which hours and windows are listed does not change inside a window.
    expect(changes.closes).toBe(0)
    expect(changes.windows).toBe(0)
    // How many are worth buying changes now and then, and not with every price.
    expect(changes.buys).toBeLessThan(40)
    // Every contract carries the time it was scored at, so the table is new with every desk.
    expect(changes.hour).toBe(40)
  })
})
