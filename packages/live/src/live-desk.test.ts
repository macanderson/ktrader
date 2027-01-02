import { DOLLAR } from "@ktrader/core"
import type { LiveEvent, LiveEventOf, MarketSpec } from "@ktrader/core"
import { learnedWith } from "@ktrader/core/learning/testing"
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { BITCOIN_MODEL, modelOf } from "@ktrader/core/pricing/volatility-coins"
import type { CoinModel } from "@ktrader/core/pricing/volatility-coins"
import { nearestStrikes, windowStrike } from "@ktrader/core/rules/ladder"
import type { WatchOptions } from "@ktrader/feeds/exchanges/watch"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import type { SocketStatus } from "@ktrader/kalshi/socket"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Sink } from "./feed"
import { createHub } from "./hub"
import type { Listener } from "./hub"
import { createDesk } from "./live-desk"
import type { Desk } from "./live-desk"
import { fakeKalshi } from "./testing/fake-kalshi"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday in winter, noon in New York. */
const NOON = Date.UTC(2026, 11, 28, 17)

const BITCOIN = ["KXBTC15M-26DEC281215-15", "KXBTC15M-26DEC281230-30"]
const ETHER = ["KXETH15M-26DEC281215-15", "KXETH15M-26DEC281230-30"]
const XRP = ["KXXRP15M-26DEC281215-15", "KXXRP15M-26DEC281230-30"]

/** What each coin costs here, and how far below that its window began. */
const PRICES: Record<string, [price: number, below: number]> = {
  KXBTC15M: [50_010, 10],
  KXETH15M: [3_001, 1],
  KXXRP15M: [0.7515, 0.0001],
}

const LIVE: SocketStatus = {
  isLive: true,
  isRefused: false,
  lastTs: null,
  delayMs: null,
  clockGapMs: 0,
  problem: null,
  index: { canArrive: true, lastTs: null, delayMs: null, problem: null },
}

/** One hub that the desk opened, and the handles a test needs on it. */
interface Opened {
  of: UpDownSeries
  /** Where this hub's live feed writes. Null for a hub that polls. */
  sink: Sink | null
  status: SocketStatus
  /** The contracts that this hub's live feed is asked for right now. */
  asked: readonly MarketSpec[]
  /** Where the prices of the exchanges go. */
  watched: WatchOptions | null
  isStopped: boolean
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const only = <T extends LiveEvent["type"]>(
  events: readonly LiveEvent[],
  type: T
) => events.filter((event): event is LiveEventOf<T> => event.type === type)
const listed = (events: readonly LiveEvent[]) =>
  only(events, "markets").at(-1)?.markets ?? []
/** The up-or-down contracts in the newest list. Bitcoin's hub lists its hourly ladders as well. */
const windows = (events: readonly LiveEvent[]) =>
  listed(events)
    .filter(({ kind }) => kind === "updown")
    .map(({ ticker }) => ticker)
const quoted = (events: readonly LiveEvent[]) =>
  only(events, "quotes").flatMap(({ quotes }) =>
    quotes.map(({ ticker }) => ticker)
  )

/** Two days in which a coin went up and down by 0.06% every minute, ending at `price`. */
const history = (price: number, until = Date.now(), minutes = 2_880) =>
  Array.from({ length: minutes }, (_, i) => ({
    ts: until - (minutes - 1 - i) * MINUTE,
    close: (minutes - 1 - i) % 2 === 0 ? price : price * 1.0006,
  }))

let running: Desk[] = []

/** A desk whose hubs read a made-up Kalshi. The series in `live` have a live feed, the others poll. */
function setup(startTs: number, live: readonly string[] = []) {
  vi.setSystemTime(startTs)
  const opened: Opened[] = []
  const readings: LiveEventOf<"index">[] = []
  /** How late Kalshi's messages are, as the hub of each series said it last. */
  const delays: Record<string, [ms?: number | null, ts?: number]> = {}
  const desk = createDesk({
    onIndex: (event) => readings.push(event),
    onHealth(series, feeds) {
      const kalshi = feeds.find(({ id }) => id === "kalshi")
      delays[series] = [kalshi?.delayMs, kalshi?.delayTs]
    },
    inputs: {
      learned: {},
      events: [],
      settings: { bankroll: 100 * DOLLAR, risk: "standard" },
    },
    openHub(of) {
      const one: Opened = {
        of,
        sink: null,
        status: LIVE,
        asked: [],
        watched: null,
        isStopped: false,
      }
      opened.push(one)
      const [price, below] = PRICES[of.series] ?? [1, 0]
      const hub = createHub({
        rest: fakeKalshi({ price, below }).rest,
        of,
        openFeed: live.includes(of.series)
          ? (sink) => {
              one.sink = sink
              return {
                follow: (markets) => {
                  one.asked = markets
                },
                status: () => one.status,
                book: (ticker) => ({
                  ...{ ticker, ts: Date.now() },
                  ...{ bids: [], asks: [] },
                }),
                stop: () => undefined,
              }
            }
          : null,
        watchExchanges(options) {
          one.watched = options
          return { health: () => [], stop: () => undefined }
        },
      })
      return {
        ...hub,
        stop() {
          one.isStopped = true
          hub.stop()
        },
      }
    },
  })
  running.push(desk)
  const events: LiveEvent[] = [...desk.snapshot()]
  desk.on((event) => events.push(event))
  desk.start()
  return { desk, events, opened, readings, delays }
}

/** A reading of the official index, as the live feed hands it over. */
const official = (one: Opened | undefined, value: number): void => {
  const now = Date.now()
  one?.sink?.index({ ts: now, provenTs: now, value, source: "official" })
}

/** Both exchanges quote a coin around `middle`, so the hub makes its own estimate of the index. */
function exchangesSay(one: Opened | undefined, middle: number): void {
  const now = Date.now()
  for (const venue of ["kraken", "bitstamp"])
    one?.watched?.onQuote({
      venue,
      ts: now,
      seenTs: now,
      bid: middle * 0.9999,
      ask: middle * 1.0001,
      last: null,
    })
}

beforeEach(() => {
  vi.useFakeTimers()
  running = []
})
afterEach(() => {
  for (const desk of running) desk.stop()
  vi.useRealTimers()
})

/** Minutes pass in these tests, and a busy machine needs its time for that. */
const SLOW = { timeout: 30_000 }

describe("what the desk follows", SLOW, () => {
  it("follows the home series alone until it is told more, and lists everything in one list", async () => {
    const { desk, events, opened } = setup(NOON + 5 * MINUTE)
    await pass(5 * SECOND)
    expect(opened.map(({ of }) => of.series)).toEqual(["KXBTC15M"])
    expect(windows(events)).toEqual(BITCOIN)

    // Bitcoin's hourly ladder comes with Bitcoin's hub. Nothing delivers Ether's.
    expect(desk.follow(["KXETH15M", "KXBTCD", "KXETHD"])).toEqual(["KXETHD"])
    await pass(5 * SECOND)
    expect(desk.followed().map(({ series }) => series)).toEqual([
      "KXBTC15M",
      "KXETH15M",
    ])
    expect(windows(events)).toEqual([...BITCOIN, ...ETHER])
    expect(listed(events).some(({ kind }) => kind === "above")).toBe(true)
    expect(listed(events).filter(({ coin }) => coin === "ETH")).toHaveLength(2)
    // The prices of both come through the one stream.
    expect(quoted(events)).toEqual(
      expect.arrayContaining([BITCOIN[0], ETHER[0]])
    )
    // A listener that joins now is told the same.
    expect(windows(desk.snapshot())).toEqual([...BITCOIN, ...ETHER])
    expect(desk.snapshot()[0]).toMatchObject({ type: "hello" })
    expect(only(desk.snapshot(), "hello")).toHaveLength(1)
  })

  it("changes nothing when it is told the same again, and stops what is no longer named", async () => {
    const { desk, events, opened } = setup(NOON + 5 * MINUTE)
    desk.follow(["KXETH15M", "KXXRP15M"])
    desk.follow(["KXXRP15M", "KXETH15M", "KXETH15M"])
    expect(opened.map(({ of }) => of.series)).toEqual([
      "KXBTC15M",
      "KXETH15M",
      "KXXRP15M",
    ])
    await pass(5 * SECOND)
    expect(windows(events)).toEqual([...BITCOIN, ...ETHER, ...XRP])

    desk.follow(["KXXRP15M"])
    expect(opened.map(({ isStopped }) => isStopped)).toEqual([
      false,
      true,
      false,
    ])
    // Ether's contracts leave the list at once, not when the next one is read.
    expect(windows(events)).toEqual([...BITCOIN, ...XRP])
    expect(desk.problem("KXETH15M", Date.now())).toBe(
      "The contracts of KXETH15M are not followed, so the bot opens nothing on them."
    )

    // The home series stays whatever the list says.
    desk.follow([])
    expect(desk.followed().map(({ series }) => series)).toEqual(["KXBTC15M"])
    expect(windows(events)).toEqual(BITCOIN)
    desk.stop()
    expect(opened.every(({ isStopped }) => isStopped)).toBe(true)
  })
})

it("tells of the index of every coin apart from the stream, which has the home coin's alone", async () => {
  const { desk, events, opened, readings } = setup(NOON + 5 * MINUTE, [
    "KXBTC15M",
    "KXETH15M",
  ])
  desk.follow(["KXETH15M"])
  await pass(SECOND)
  official(opened[0], 50_010)
  official(opened[1], 3_001)
  const valuesOf = (all: readonly LiveEventOf<"index">[], coin: string) =>
    all
      .filter((event) => (event.coin ?? "BTC") === coin)
      .map(({ tick }) => tick.value)
  expect(valuesOf(readings, "BTC")).toContain(50_010)
  expect(valuesOf(readings, "ETH")).toEqual([3_001])
  expect(valuesOf(only(events, "index"), "ETH")).toEqual([])
})

describe("a plan that names nothing but Bitcoin's hourly levels", SLOW, () => {
  it("gets the 15-minute window and the levels around its strike, and lets go of every hour that is over", async () => {
    const { desk, events, opened } = setup(NOON + 5 * MINUTE, ["KXBTC15M"])
    expect(desk.follow(["KXBTCD"])).toEqual([])
    expect(desk.problem("KXBTCD", Date.now())).toBeNull()
    await pass(SECOND)
    const [home, ...others] = opened
    expect(others).toEqual([])
    official(home, 50_010)

    // The event at 5 PM in New York, the last one here, opened a day before and has wider steps.
    const stepOf = (hour: number): number => (hour === 5 ? 250 : 100)
    const sizes: number[] = []
    for (let hour = 1; hour <= 5; hour++) {
      const closeTs = NOON + hour * HOUR
      // The last quarter of the hour has begun, and the next hour is not needed yet.
      await pass(closeTs - 12 * MINUTE - Date.now())
      const now = listed(events)
      const event = now.filter(
        (spec) => spec.seriesTicker === "KXBTCD" && spec.closeTs === closeTs
      )
      const strike = event[0] ? windowStrike(event[0], now) : null
      expect(strike).toBe(50_000)
      expect(
        nearestStrikes(event, strike ?? 0).map(({ floorStrike }) => floorStrike)
      ).toEqual([1, 0, -1, -2].map((n) => 49_999.99 - n * stepOf(hour)))
      // The feed is asked for the same contracts, and for none of an hour before.
      const asked = home?.asked ?? []
      expect(asked.map(({ ticker }) => ticker)).toEqual(
        now.map(({ ticker }) => ticker)
      )
      expect(asked.every((spec) => spec.closeTs >= closeTs - 15 * MINUTE)).toBe(
        true
      )
      sizes.push(asked.length)
    }
    expect(new Set(sizes).size).toBe(1)
  })
})

describe("the one stream", SLOW, () => {
  it("sends what the other hubs know again after one hub greets", async () => {
    const { desk, events, opened } = setup(NOON + 5 * MINUTE, ["KXETH15M"])
    desk.follow(["KXETH15M"])
    await pass(5 * SECOND)
    expect(only(events, "hello")).toHaveLength(1)

    // Ether's live feed goes away, so its hub starts to poll and greets everyone anew.
    const [, ether] = opened
    if (ether) ether.status = { ...LIVE, isLive: false }
    await pass(15 * SECOND)
    expect(only(events, "hello")).toHaveLength(2)
    const after = events.slice(
      events.findLastIndex(({ type }) => type === "hello") + 1
    )
    // First the list of everything.
    expect(windows(after.slice(0, 1))).toEqual([...BITCOIN, ...ETHER])
    // Then what Bitcoin's hub knows, before the hub that greeted says its own part, which begins with its list.
    const own = after.findIndex(({ type }, i) => i > 0 && type === "markets")
    const again = after.slice(1, own)
    expect(quoted(again)).toContain(BITCOIN[0])
    expect(again.map(({ type }) => type)).toContain("health")
    expect(quoted(again)).not.toContain(ETHER[0])
  })

  it("passes the index and the health of the home coin, and of no other", async () => {
    const { desk, events, opened } = setup(NOON + 5 * MINUTE, [
      "KXBTC15M",
      "KXETH15M",
    ])
    desk.follow(["KXETH15M"])
    await pass(2 * SECOND)
    official(opened[0], 50_000.5)
    official(opened[1], 3_000.25)
    await pass(SECOND)
    expect(only(events, "index").map(({ tick }) => tick.value)).toEqual([
      50_000.5,
    ])
    const notes = only(events, "health")
      .flatMap(({ feeds }) => feeds)
      .map(({ note }) => note ?? "")
      .join(" ")
    expect(notes).not.toContain("Ethereum")
  })

  it("tells its owner how the line of every coin is, not only the home coin's", async () => {
    const { desk, events, opened, delays } = setup(NOON + 5 * MINUTE, [
      "KXBTC15M",
      "KXETH15M",
    ])
    desk.follow(["KXETH15M"])
    const [, ether] = opened
    if (ether) ether.status = { ...LIVE, delayMs: 20_000, delayTs: NOON }
    await pass(10 * SECOND)
    expect(delays).toEqual({
      KXBTC15M: [null, undefined],
      KXETH15M: [20_000, NOON],
    })
    const heard = only(events, "health").flatMap(({ feeds }) => feeds)
    expect(heard.map(({ delayMs }) => delayMs)).not.toContain(20_000)
  })
})

describe("what a rule sees", SLOW, () => {
  it("has the whole book of a contract from the feed of its own series alone", async () => {
    const { desk } = setup(NOON + 5 * MINUTE, ["KXETH15M"])
    desk.follow(["KXETH15M"])
    await pass(2 * SECOND)
    expect(desk.book(ETHER[0] ?? "")).toMatchObject({ ticker: ETHER[0] })
    expect(desk.book(BITCOIN[0] ?? "")).toBeNull()
    expect(desk.book("KXNOBODY-1")).toBeNull()
  })

  it("asks the engine of the contract's own series", async () => {
    const { desk, opened } = setup(NOON + 5 * MINUTE, ["KXBTC15M", "KXETH15M"])
    desk.follow(["KXETH15M"])
    desk.addCloses("KXBTC15M", history(50_000))
    desk.addCloses("KXETH15M", history(3_000))
    await pass(2 * SECOND)
    official(opened[0], 49_996)
    official(opened[1], 2_999.6)
    const now = Date.now()
    const [bitcoin, ether] = [
      desk.view(BITCOIN[0] ?? "", now),
      desk.view(ETHER[0] ?? "", now),
    ]
    expect(bitcoin?.spec).toMatchObject({ seriesTicker: "KXBTC15M" })
    expect(ether?.spec).toMatchObject({ seriesTicker: "KXETH15M", coin: "ETH" })
    // Each coin's odds come from its own index: Bitcoin is $4 below its start, Ether 40 cents.
    expect(bitcoin?.model).toBeGreaterThan(0)
    expect(bitcoin?.model).toBeLessThan(0.5)
    expect(ether?.model).toBeGreaterThan(0)
    expect(ether?.model).toBeLessThan(0.5)
    expect(ether?.model).not.toBe(bitcoin?.model)
    expect(desk.features(ETHER[0] ?? "", now)).not.toBeNull()
    // A contract of a series that is not followed has no view.
    expect(desk.view(XRP[0] ?? "", now)).toBeNull()
    expect(desk.viewDespiteProblem(XRP[0] ?? "", now)).toBeNull()
  })

  it("hands on which numbers a rule asks for, and each coin has nights of its own", async () => {
    const { desk, opened } = setup(NOON + 5 * MINUTE, ["KXBTC15M", "KXETH15M"])
    desk.follow(["KXETH15M"])
    desk.addCloses("KXBTC15M", history(50_000))
    desk.addCloses("KXETH15M", history(3_000))
    /** The coin's own numbers, for a price that is a good deal livelier. */
    const nightOf = (ts: number, model: CoinModel): ModelNight => ({
      ts,
      hours: model.hours,
      minutes: model.minutes,
      horizons: model.horizons.map((horizon) => ({
        ...horizon,
        weights: horizon.weights.map((weight, i) => weight + (i ? 0 : 1)),
      })),
    })
    const midnight = Date.UTC(2026, 11, 28)
    const [bitcoinNight, etherNight] = [
      nightOf(midnight, BITCOIN_MODEL),
      nightOf(midnight - 24 * 60 * MINUTE, modelOf("ETH") ?? BITCOIN_MODEL),
    ]
    const lessons = learnedWith(0.5, 0.02, NOON)
    desk.update({
      nightly: {
        nights: { BTC: [bitcoinNight], ETH: [etherNight] },
        learned: { KXBTC15M: lessons, KXETH15M: lessons },
      },
    })
    await pass(2 * SECOND)
    official(opened[0], 49_996)
    official(opened[1], 2_999.6)
    const now = Date.now()
    for (const [ticker = "", night] of [
      [BITCOIN[0], bitcoinNight],
      [ETHER[0], etherNight],
    ] as const)
      for (const view of [desk.view, desk.viewDespiteProblem]) {
        const [usual, asked] = [view(ticker, now), view(ticker, now, "nightly")]
        expect(usual?.nightTs).toBeNull()
        expect(asked?.nightTs).toBe(night.ts)
        // The price is below the start, and a livelier one has a better chance to come back.
        expect(asked?.model).toBeGreaterThan(usual?.model ?? 1)
      }
  })

  it("gives what was learned about a series to that series alone", async () => {
    const { desk, opened } = setup(NOON + 5 * MINUTE, ["KXBTC15M", "KXETH15M"])
    desk.follow(["KXETH15M"])
    desk.addCloses("KXBTC15M", history(50_000))
    desk.addCloses("KXETH15M", history(3_000))
    // Results have backed Bitcoin's odds. Nothing is known about Ether's yet.
    desk.update({ learned: { KXBTC15M: learnedWith(0.5, 0.02, NOON) } })
    await pass(2 * SECOND)
    const quote = (ticker: string | undefined) => ({
      ticker: ticker ?? "",
      ts: Date.now(),
      bid: 5_900,
      bidQty: 10_000,
      ask: 6_100,
      askQty: 10_000,
      last: null,
    })
    opened[0]?.sink?.quotes([quote(BITCOIN[0])])
    opened[1]?.sink?.quotes([quote(ETHER[0])])
    official(opened[0], 49_996)
    official(opened[1], 2_999.6)
    const now = Date.now()
    const [bitcoin, ether] = [
      desk.view(BITCOIN[0] ?? "", now),
      desk.view(ETHER[0] ?? "", now),
    ]
    // Bitcoin's odds have a say. Ether's blend is Kalshi's price to the last digit: it borrows nothing.
    expect(bitcoin?.blended).not.toBe(0.6)
    expect(bitcoin?.blended).toBeLessThan(0.6)
    expect(ether?.model).toBeLessThan(0.5)
    expect(ether?.blended).toBe(0.6)

    // The day Ether has results of its own, they count for Ether.
    desk.update({
      learned: {
        KXBTC15M: learnedWith(0.5, 0.02, NOON),
        KXETH15M: learnedWith(0.5, 0.02, NOON),
      },
    })
    expect(desk.view(ETHER[0] ?? "", now)?.blended).toBeLessThan(0.6)
    // A series that is followed later starts with what is known by then.
    desk.follow(["KXETH15M", "KXXRP15M"])
    desk.follow(["KXXRP15M"])
    desk.follow(["KXETH15M"])
    desk.addCloses("KXETH15M", history(3_000))
    await pass(2 * SECOND)
    const [, , , again] = opened
    again?.sink?.quotes([quote(ETHER[0])])
    official(again, 2_999.6)
    expect(desk.view(ETHER[0] ?? "", Date.now())?.blended).toBeLessThan(0.6)
  })
})

describe("a coin whose official index is away", SLOW, () => {
  const AWAY =
    "Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp. The bot opens nothing on Ethereum's contracts until the index arrives."

  it("is not traded on the exchanges' prices unless they were checked against results", async () => {
    const { desk, opened } = setup(NOON + 5 * MINUTE, ["KXBTC15M", "KXETH15M"])
    desk.follow(["KXETH15M"])
    desk.addCloses("KXBTC15M", history(50_000))
    desk.addCloses("KXETH15M", history(3_000))
    await pass(2 * SECOND)
    // Neither index arrives. Kraken and Bitstamp quote both coins.
    for (let second = 0; second < 5; second++) {
      exchangesSay(opened[0], 50_004)
      exchangesSay(opened[1], 3_000.4)
      await pass(SECOND)
    }
    const now = Date.now()
    // Bitcoin's stand-in was checked on its settlements, so Bitcoin goes on as it always did.
    expect(desk.problem("KXBTC15M", now)).toBeNull()
    expect(desk.problem("KXBTCD", now)).toBeNull()
    expect(desk.view(BITCOIN[0] ?? "", now)?.model).toBeGreaterThan(0)
    // Ether's was not. Its engine never hears it, so there are no odds, and there is no view to trade on.
    expect(desk.problem("KXETH15M", now)).toBe(AWAY)
    expect(desk.problems(now)).toEqual([{ series: "KXETH15M", problem: AWAY }])
    expect(desk.view(ETHER[0] ?? "", now)).toBeNull()
    expect(desk.viewDespiteProblem(ETHER[0] ?? "", now)).toMatchObject({
      spec: { ticker: ETHER[0] },
      model: null,
    })
  })

  it("does not take a reading of another coin's index for its own", () => {
    vi.setSystemTime(NOON + 5 * MINUTE)
    /** Hubs that say only what this test tells them to. */
    const say = new Map<string, Listener>()
    const desk = createDesk({
      inputs: {
        learned: {},
        events: [],
        settings: { bankroll: 100 * DOLLAR, risk: "standard" },
      },
      openHub: (of) => ({
        of,
        start: () => undefined,
        stop: () => undefined,
        snapshot: () => [],
        on(listener) {
          say.set(of.series, listener)
          return () => undefined
        },
      }),
    })
    running.push(desk)
    desk.start()
    desk.follow(["KXETH15M"])
    const reading = (coin?: string): LiveEvent => {
      const now = Date.now()
      return {
        type: "index",
        tick: { ts: now, provenTs: now, value: 3_000, source: "official" },
        ...(coin !== undefined && { coin }),
      }
    }
    const NOT_YET =
      "Ethereum's official index has not arrived yet. The bot opens nothing on Ethereum's contracts until the index arrives."

    // One that names no coin is Bitcoin's.
    say.get("KXETH15M")?.(reading())
    say.get("KXETH15M")?.(reading("BTC"))
    expect(desk.problem("KXETH15M", Date.now())).toBe(NOT_YET)
    say.get("KXETH15M")?.(reading("ETH"))
    expect(desk.problem("KXETH15M", Date.now())).toBeNull()
  })

  it("is traded while the index arrives, and no longer five seconds after it stops", async () => {
    const { desk, opened } = setup(NOON + 5 * MINUTE, ["KXETH15M"])
    desk.follow(["KXETH15M"])
    desk.addCloses("KXETH15M", history(3_000))
    await pass(2 * SECOND)
    const [, ether] = opened
    expect(desk.problem("KXETH15M", Date.now())).toBe(AWAY)

    official(ether, 3_000.4)
    expect(desk.problem("KXETH15M", Date.now())).toBeNull()
    expect(desk.problems(Date.now())).toEqual([])
    expect(desk.view(ETHER[0] ?? "", Date.now())?.model).toBeGreaterThan(0)

    await pass(4 * SECOND)
    expect(desk.problem("KXETH15M", Date.now())).toBeNull()
    await pass(SECOND)
    expect(desk.problem("KXETH15M", Date.now())).toBe(AWAY)
    expect(desk.view(ETHER[0] ?? "", Date.now())).toBeNull()

    // A reading whose age nobody can prove is no reading.
    const now = Date.now()
    ether?.sink?.index({
      ts: now,
      provenTs: 0,
      value: 3_000.5,
      source: "official",
    })
    expect(desk.problem("KXETH15M", now)).toBe(AWAY)
    // The feed's own reason comes first when it has one.
    if (ether)
      ether.status = {
        ...LIVE,
        index: {
          canArrive: false,
          lastTs: null,
          delayMs: null,
          problem: "This API key may not read the official index.",
        },
      }
    await pass(2 * SECOND)
    expect(desk.problem("KXETH15M", Date.now())).toBe(
      `This API key may not read the official index. ${AWAY}`
    )
  })
})
