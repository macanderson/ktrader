import type { Alert, Desk, ParentOrder } from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import { createEngine } from "@ktrader/core/live/engine"
import { SUGGESTED_BY } from "@ktrader/core/live/risk-profile"
import { EVERY_MINUTE as rule } from "@ktrader/core/rules/learned-odds"
import { emptyTurn } from "@ktrader/core/sim/turn-reading"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ToWorker, Update } from "./messages"
import { createSettingsStore, DEFAULT_SETTINGS } from "./settings"
import { fixedSource, sourceOf } from "./live"
import type { Live } from "./live"
import { createHeld, createLiveStore, createReader } from "./store"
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

function setup(search = "", { hasWorkers = true } = {}) {
  const workers: FakeWorker[] = []
  let asked = 0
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
      asked += 1
      // What a browser without workers does.
      if (!hasWorkers) throw new ReferenceError("Worker is not defined")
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
  return {
    store,
    settings,
    workers,
    worker,
    look,
    location,
    heard,
    asked: () => asked,
  }
}

/** A real desk, of a market nobody knows anything about. */
const engine = createEngine({
  closes: [],
  learned: {},
  events: [],
  settings: SUGGESTED_BY,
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
    settings.change({ botAlerts: true })
    expect(workers).toHaveLength(0)
    store.subscribe(nobody)
    store.subscribe(nobody)
    expect(workers).toHaveLength(1)
    expect(worker().told).toEqual([
      {
        type: "start",
        origin: "https://ktrader.test",
        practice: false,
        settings: { ...DEFAULT_SETTINGS, botAlerts: true },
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

describe("the rule that is followed", () => {
  const { openTs } = market()
  const call = emptyTurn(market(), openTs, openTs, "missed")

  it("reaches the worker that runs, and one that replaces it", () => {
    const { store, worker } = setup()
    store.follow(rule)
    store.subscribe(nobody)
    expect(worker().told.slice(1)).toEqual([{ type: "follow", rule }])
    worker().crash()
    vi.advanceTimersByTime(5 * SECOND)
    expect(worker().told.slice(1)).toEqual([{ type: "follow", rule }])
    store.follow(null)
    expect(worker().told.at(-1)).toEqual({ type: "follow", rule: null })
  })

  it("has its newest answer kept until nobody asks any more or the prices are gone", () => {
    const { store, worker } = setup()
    const source = sourceOf(store)
    store.subscribe(nobody)
    // Nobody asked yet.
    worker().post({ desk: deskAt(1), call })
    expect(store.get().call).toBeNull()
    store.follow(rule)
    worker().post({ desk: deskAt(2), call })
    expect(source.get()).toMatchObject({ state: "ready", call })
    // An update without prices says nothing about the call.
    worker().post({ alerts: [] })
    expect(store.get().call).toEqual(call)
    worker().post({ desk: deskAt(3), call: null })
    expect(source.get()).toMatchObject({ state: "ready", call: null })

    worker().post({ desk: deskAt(4), call })
    store.follow(null)
    expect(store.get().call).toBeNull()
    store.follow(rule)
    worker().post({ desk: deskAt(5), call })
    worker().crash()
    expect(store.get().call).toBeNull()
  })
})

describe("when prices cannot come", () => {
  it("says that this browser cannot start a worker, and does not ask again", () => {
    const { store, asked } = setup("", { hasWorkers: false })
    let told = 0
    store.subscribe(() => told++)
    expect(store.get()).toMatchObject({ desk: null, problem: "unsupported" })
    expect(told).toBe(1)
    store.subscribe(nobody)
    vi.advanceTimersByTime(60 * SECOND)
    expect(asked()).toBe(1)
    expect(told).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("says so once the replacement broke too, and not before", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    worker().post({ desk: deskAt(1) })
    worker().crash()
    // One broken worker can be bad luck. The page shows that it is waiting.
    expect(store.get()).toMatchObject({ desk: null, problem: null })
    vi.advanceTimersByTime(5 * SECOND)
    worker().crash()
    expect(store.get()).toMatchObject({ desk: null, problem: "broken" })
  })

  it("keeps trying, a little less often each time", () => {
    const { store, workers, worker } = setup()
    store.subscribe(nobody)
    const pauses: number[] = []
    for (let i = 0; i < 7; i++) {
      worker().crash()
      const { length } = workers
      let waited = 0
      while (workers.length === length) {
        vi.advanceTimersByTime(SECOND)
        waited += 1
      }
      pauses.push(waited)
    }
    expect(pauses).toEqual([5, 10, 20, 40, 60, 60, 60])
    expect(workers.every((old) => old === worker() || !old.isRunning)).toBe(
      true
    )
  })

  it("is over with the first desk, and the next pause is short again", () => {
    const { store, workers, worker } = setup()
    store.subscribe(nobody)
    worker().crash()
    vi.advanceTimersByTime(5 * SECOND)
    worker().crash()
    vi.advanceTimersByTime(10 * SECOND)
    expect(store.get().problem).toBe("broken")

    worker().post({ desk: deskAt(1) })
    expect(store.get().problem).toBeNull()
    expect(store.get().desk).not.toBeNull()
    worker().crash()
    expect(store.get().problem).toBeNull()
    vi.advanceTimersByTime(5 * SECOND)
    expect(workers).toHaveLength(4)
  })

  it("does not start a worker early because one more component reads", () => {
    const { store, workers, worker } = setup()
    store.subscribe(nobody)
    worker().crash()
    const leave = store.subscribe(() => undefined)
    store.subscribe(() => undefined)
    leave()
    vi.advanceTimersByTime(4_999)
    expect(workers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(workers).toHaveLength(2)
  })

  it("starts from the beginning for whoever comes after everybody has left", () => {
    const { store, workers, worker } = setup()
    const leave = store.subscribe(nobody)
    worker().crash()
    vi.advanceTimersByTime(5 * SECOND)
    worker().crash()
    expect(store.get().problem).toBe("broken")
    leave()
    vi.advanceTimersByTime(5 * SECOND)
    expect(store.get().problem).toBeNull()
    expect(vi.getTimerCount()).toBe(0)

    store.subscribe(nobody)
    expect(workers).toHaveLength(3)
    worker().crash()
    expect(store.get().problem).toBeNull()
  })
})

describe("what the pages see", () => {
  const CONNECTING: Live = { state: "connecting" }

  it("is on its way until the first desk, and then has everything", () => {
    const { store, worker } = setup()
    const source = sourceOf(store)
    expect(source.get()).toEqual(CONNECTING)
    source.subscribe(nobody)
    expect(source.get()).toEqual(CONNECTING)

    worker().post({ desk: deskAt(1), alerts: [opened("a", 1)] })
    const live = source.get()
    expect(live).toEqual({
      state: "ready",
      desk: store.get().desk,
      alerts: [opened("a", 1)],
      orders: [],
      call: null,
    })
    // Asked again, it is the very same object: nothing has to be drawn again.
    expect(source.get()).toBe(live)
    worker().post({})
    expect(source.get()).toBe(live)
    worker().post({ alerts: [opened("b", 2)] })
    expect(source.get()).not.toBe(live)
    expect(source.get()).toMatchObject({
      state: "ready",
      desk: store.get().desk,
    })
  })

  it("is on its way again after one broken worker, and off after two", () => {
    const { store, worker } = setup()
    const source = sourceOf(store)
    source.subscribe(nobody)
    worker().post({ desk: deskAt(1) })
    worker().crash()
    expect(source.get()).toEqual(CONNECTING)
    vi.advanceTimersByTime(5 * SECOND)
    worker().crash()
    const off = source.get()
    expect(off).toEqual({ state: "off", problem: "broken" })
    // Alerts that still arrive change nothing about being off.
    worker().post({ alerts: [opened("a", 1)] })
    expect(source.get()).toBe(off)

    vi.advanceTimersByTime(10 * SECOND)
    worker().post({ desk: deskAt(2) })
    expect(source.get().state).toBe("ready")
  })

  it("is off where no worker can start", () => {
    const { store } = setup("", { hasWorkers: false })
    const source = sourceOf(store)
    source.subscribe(nobody)
    expect(source.get()).toEqual({ state: "off", problem: "unsupported" })
  })

  it("is on its way on the server, whatever the browser knows by then", () => {
    const { store, worker } = setup()
    const source = sourceOf(store)
    source.subscribe(nobody)
    worker().post({ desk: deskAt(1) })
    expect(source.getServer()).toEqual(CONNECTING)
  })

  it("can be one fixed picture, for a sample", () => {
    const live: Live = {
      state: "ready",
      desk: deskAt(1),
      alerts: [],
      orders: [],
    }
    const source = fixedSource(live)
    const leave = source.subscribe(() => {
      throw new Error("A sample never changes.")
    })
    expect(source.get()).toBe(live)
    expect(source.getServer()).toBe(live)
    leave()
  })
})

describe("reading", () => {
  it("draws a component again only when its own part has changed", () => {
    const { store, worker } = setup()
    store.subscribe(nobody)
    const read = createReader(
      () => store.get().desk,
      ({ current }) => current
    )
    const spec = createReader(
      () => store.get().desk,
      ({ current }) => current?.spec
    )
    const closes = createReader(
      () => store.get().desk,
      ({ hours, feeds }) => [hours.length, feeds.length]
    )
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

describe("a session that has ended", () => {
  function watched() {
    const workers: FakeWorker[] = []
    const onSignedOut = vi.fn<() => void>()
    const document = Object.assign(new EventTarget(), {
      visibilityState: "visible" as DocumentVisibilityState,
    })
    const store = createLiveStore({
      settings: createSettingsStore(null),
      page: () => ({
        location: { origin: "https://ktrader.test", search: "" },
        document,
      }),
      createWorker() {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
      onSignedOut,
    })
    return { store, workers, onSignedOut }
  }

  it("stops the worker, takes the prices away and tells the page", () => {
    const { store, workers, onSignedOut } = watched()
    store.subscribe(nobody)
    workers[0]?.post({ desk: deskAt(1) })
    expect(store.get().desk).not.toBeNull()
    workers[0]?.post({ signedOut: true })
    expect(onSignedOut).toHaveBeenCalledTimes(1)
    expect(workers[0]?.isRunning).toBe(false)
    // Prices that nobody keeps up to date must not look like today's.
    expect(store.get().desk).toBeNull()
  })

  it("does not start another worker to ask again", () => {
    const { store, workers } = watched()
    store.subscribe(nobody)
    workers[0]?.post({ signedOut: true })
    vi.advanceTimersByTime(10 * 60 * SECOND)
    expect(workers).toHaveLength(1)
    // It is no failure of the worker either.
    expect(store.get().problem).toBeNull()
  })

  it("is not announced for an ordinary update", () => {
    const { store, workers, onSignedOut } = watched()
    store.subscribe(nobody)
    workers[0]?.post({ desk: deskAt(1) })
    workers[0]?.post({ alerts: [] })
    expect(onSignedOut).not.toHaveBeenCalled()
    expect(workers[0]?.isRunning).toBe(true)
  })
})

describe("a desk that is held", () => {
  const window = (ticker: string) =>
    ({ spec: { ticker } }) as unknown as Desk["current"]
  const deskWith = (ts: number, current: Desk["current"] = window("A")) =>
    ({ ts, current }) as Desk

  function bench() {
    let desk: Desk | null = null
    const read = createHeld(() => desk, 3 * SECOND)
    return {
      show(next: Desk | null) {
        desk = next
        return read()
      },
      read,
    }
  }

  it("changes every three seconds, however often a new one arrives", () => {
    const { show, read } = bench()
    expect(read()).toBeNull()
    // Nobody waits for the first one.
    expect(show(deskWith(0))?.ts).toBe(0)
    const shown: (number | undefined)[] = []
    for (let quarter = 1; quarter <= 28; quarter++) {
      vi.advanceTimersByTime(250)
      shown.push(show(deskWith(quarter))?.ts)
    }
    expect([...new Set(shown)]).toEqual([0, 12, 24])
    // Asked again without anything new, it is the very same object.
    expect(read()).toBe(read())
  })

  it("does not wait with another contract, or with the end of one", () => {
    const { show } = bench()
    show(deskWith(0))
    vi.advanceTimersByTime(250)
    expect(show(deskWith(1, window("B")))?.ts).toBe(1)
    vi.advanceTimersByTime(250)
    expect(show(deskWith(2, null))?.ts).toBe(2)
    vi.advanceTimersByTime(250)
    expect(show(null)).toBeNull()
  })
})
