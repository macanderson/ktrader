import type { Alert, Desk, ParentOrder } from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import { createEngine } from "@ktrader/core/live/engine"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ToWorker, Update } from "./messages"
import { createSettingsStore, DEFAULT_SETTINGS } from "./settings"
import { createLiveStore, createReader } from "./store"
import type { WorkerLike } from "./store"

const SECOND = 1_000

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** What crosses over to another thread is always a copy. */
const copy = <T>(value: T): T => structuredClone(value)

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null
  onerror: WorkerLike["onerror"] = null
  readonly told: ToWorker[] = []
  isRunning = true
  postMessage(message: ToWorker): void {
    this.told.push(copy(message))
  }
  terminate(): void {
    this.isRunning = false
  }
  post(update: Update): void {
    this.onmessage?.call(null as never, { data: copy(update) } as MessageEvent)
  }
  crash(): void {
    this.onerror?.call(null as never, {} as ErrorEvent)
  }
}

function setup(search = "") {
  const workers: FakeWorker[] = []
  const settings = createSettingsStore(null)
  const heard: string[][] = []
  const location = { origin: "https://ktrader.test", search }
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
  })
  const store = createLiveStore({
    settings,
    page: () => ({ location, document }),
    createWorker() {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
    onAlerts: (alerts) => heard.push(alerts.map(({ id }) => id)),
  })
  const look = (state: DocumentVisibilityState) => {
    document.visibilityState = state
    document.dispatchEvent(new Event("visibilitychange"))
  }
  const worker = () => {
    const last = workers.at(-1)
    if (!last) throw new Error("no worker was started")
    return last
  }
  return { store, settings, workers, worker, look, location, heard }
}

/** A real desk, of a market nobody knows anything about. */
const engine = createEngine({
  closes: [],
  learned: {},
  events: [],
  settings: DEFAULT_SETTINGS,
})
engine.push({ type: "markets", markets: [market()] })
const deskAt = (seconds: number, over: Partial<Desk> = {}): Desk => ({
  ...engine.read(market().openTs + seconds * SECOND).desk,
  ...over,
})
const nobody = () => undefined

describe("the worker", () => {
  it("starts with the first reader and learns where it is and what was chosen", () => {
    const { store, settings, workers, worker } = setup("?a=1")
    settings.change({ risk: "careful" })
    expect(workers).toHaveLength(0)
    store.subscribe(nobody)
    store.subscribe(nobody)
    expect(workers).toHaveLength(1)
    expect(worker().told).toEqual([
      {
        type: "start",
        origin: "https://ktrader.test",
        practice: false,
        settings: { ...DEFAULT_SETTINGS, risk: "careful" },
        visible: true,
      },
    ])
  })

  it("hears about new settings and about the page being out of sight", () => {
    const { store, settings, worker, look } = setup()
    store.subscribe(nobody)
    settings.change({ backgroundAlerts: true })
    look("hidden")
    look("visible")
    expect(worker().told.slice(1)).toEqual([
      {
        type: "settings",
        settings: { ...DEFAULT_SETTINGS, backgroundAlerts: true },
      },
      { type: "visible", visible: false },
      { type: "visible", visible: true },
    ])
  })

  it("survives a change of page and stops when nobody reads any more", () => {
    const { store, settings, workers, worker, look } = setup()
    const leave = store.subscribe(nobody)
    worker().post({ desk: deskAt(1) })
    leave()
    vi.advanceTimersByTime(4 * SECOND)
    const leaveAgain = store.subscribe(nobody)
    vi.advanceTimersByTime(60 * SECOND)
    expect(workers).toHaveLength(1)
    expect(worker().isRunning).toBe(true)
    expect(store.get().desk).not.toBeNull()

    leaveAgain()
    vi.advanceTimersByTime(5 * SECOND)
    expect(worker().isRunning).toBe(false)
    // Whoever comes next must not take old prices for new ones.
    expect(store.get().desk).toBeNull()
    const { length } = worker().told
    settings.change({ sound: true })
    look("hidden")
    expect(worker().told).toHaveLength(length)
    expect(vi.getTimerCount()).toBe(0)

    store.subscribe(nobody)
    expect(workers).toHaveLength(2)
    expect(worker().told[0]).toMatchObject({ type: "start", visible: false })
  })

  it("is replaced after it broke", () => {
    const { store, workers, worker } = setup()
    let told = 0
    const leave = store.subscribe(() => told++)
    worker().post({ desk: deskAt(1) })
    worker().crash()
    expect(workers[0]?.isRunning).toBe(false)
    expect(store.get().desk).toBeNull()
    expect(told).toBe(2)
    vi.advanceTimersByTime(4_999)
    expect(workers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(workers).toHaveLength(2)
    // Nobody waits for the next one.
    worker().crash()
    leave()
    vi.advanceTimersByTime(60 * SECOND)
    expect(workers).toHaveLength(2)
  })

  it("stays with made-up prices, or with real ones, until the page is loaded again", () => {
    for (const [first, then] of [
      ["?practice", ""],
      ["", "?practice"],
    ] as const) {
      const { store, worker, location } = setup(first)
      const practice = first !== ""
      store.subscribe(nobody)
      expect(worker().told[0]).toMatchObject({ practice })
      location.search = then
      worker().crash()
      vi.advanceTimersByTime(5 * SECOND)
      expect(worker().told[0]).toMatchObject({ practice })
    }
  })
})

describe("reading", () => {
  it("draws a component again only when its own part has changed", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    const read = createReader(store, ({ current }) => current)
    const spec = createReader(store, ({ current }) => current?.spec)
    const closes = createReader(store, ({ hours, feeds }) => [
      hours.length,
      feeds.length,
    ])
    expect(read()).toBeNull()

    worker().post({ desk: deskAt(1) })
    const [current, first, second] = [read(), spec(), closes()]
    expect(first).toEqual(market())
    worker().post({ desk: deskAt(1) })
    expect(read()).toBe(current)

    // The verdict changes as the window gets older. The contract does not.
    worker().post({ desk: deskAt(300) })
    expect(read()).not.toBe(current)
    expect(read()?.score.verdict).not.toEqual(current?.score.verdict)
    expect(spec()).toBe(first)
    expect(closes()).toBe(second)
    expect(closes()).toEqual([0, 0])

    worker().crash()
    expect(read()).toBeNull()
  })

  it("keeps the desk while only alerts arrive", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    worker().post({ desk: deskAt(1) })
    const { desk, orders } = store.get()
    worker().post({ alerts: [opened("a", 1)] })
    expect(store.get().desk).toBe(desk)
    expect(store.get().orders).toBe(orders)
  })
})

const opened = (id: string, ts: number): Alert => ({
  id,
  ts,
  kind: "opened",
  spec: market(),
})

describe("alerts", () => {
  it("are listed newest first and announced once", () => {
    const { store, worker, heard } = setup()
    store.subscribe(nobody)
    worker().post({ alerts: [opened("a", 1), opened("b", 3)] })
    // A replaced worker can find the same thing again.
    worker().post({ alerts: [opened("b", 3), opened("c", 2)] })
    worker().post({ alerts: [opened("a", 1)] })
    expect(store.get().alerts.map(({ id }) => id)).toEqual(["b", "c", "a"])
    expect(heard).toEqual([["a", "b"], ["c"]])
  })

  it("make room for new ones", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    for (let i = 0; i < 250; i++) worker().post({ alerts: [opened(`${i}`, i)] })
    expect(store.get().alerts).toHaveLength(200)
    expect(store.get().alerts[0]?.id).toBe("249")
  })
})

describe("orders", () => {
  const order = (
    id: string,
    ts: number,
    over: Partial<ParentOrder> = {}
  ): ParentOrder => ({
    id,
    ts,
    ticker: market().ticker,
    taker: "yes",
    qty: 100,
    avgPrice: 5_000,
    worstPrice: 5_000,
    cost: 500_000,
    effective: 500_000,
    tier: "retail",
    prints: 1,
    levels: 1,
    sweep: false,
    tail: false,
    direction: 1,
    msToClose: 60_000,
    ...over,
  })

  it("are listed newest first, and one that grew takes its own place", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    worker().post({ orders: [order("a", 1), order("b", 2)] })
    worker().post({ orders: [order("a", 1, { prints: 2 }), order("c", 3)] })
    expect(
      store.get().orders.map(({ id, prints }) => `${id}${prints}`)
    ).toEqual(["c1", "b1", "a2"])
  })

  it("forgets small ones first", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    const orders = Array.from({ length: 5_000 }, (_, i) =>
      order(`${i}`, i, { tier: i % 10 === 0 ? "whale" : "retail" })
    )
    worker().post({ orders: orders.slice(0, 3_000) })
    worker().post({ orders: orders.slice(3_000) })
    const kept = store.get().orders
    const whales = kept.filter(({ tier }) => tier === "whale")
    expect(whales).toHaveLength(500)
    expect(kept).toHaveLength(2_300)
    expect(kept[1_999]?.id).toBe("3000")
  })
})
