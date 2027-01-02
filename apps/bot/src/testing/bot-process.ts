/**
 * The bot's whole process on made-up time, for tests: `runBot` with stand-ins for
 * everything outside it. Every series that it follows has a stream of its own, with
 * one market, one price, and, for a coin other than Bitcoin, the official index. A series
 * of `PACKAGE_SERIES` has no index here, as at Kalshi.
 */
import { EventEmitter } from "node:events"

import type {
  BotControl,
  FeedHealth,
  LiveEvent,
  MarketSpec,
  Rule,
} from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import type { MarketEvent } from "@ktrader/core/variables/events"
import type { DocumentStore } from "@ktrader/db"
import { changeBotControl, memoryStore, readBotState } from "@ktrader/db"
import { coinOfTicker, heardOf } from "@ktrader/kalshi/coins"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import type { OpenHubOptions } from "@ktrader/live/open-hub"

import type { Env } from "../config"
import type { FiveTimes } from "../order-times"
import { runBot } from "../start"
import type { BotClients } from "../start"
import { LIMITS, market, OPEN, OWNER, ruleWith } from "./bench"

export const START = OPEN + 60_000
export const TICKER = "TEST-1"
/** Fresh prices come this often. */
export const LOOK_MS = 250
/** The strike of every coin but Bitcoin, and what its index says at first. */
const OTHER_PRICE = 3_000
/** The strike of a series of `PACKAGE_SERIES`: just below every price that `fakeCharts` draws. */
const RATE_STRIKE = 99
export const [BITCOIN, ETHER] = ["KXBTC15M", "KXETH15M"] as const
/** The one market that the made-up hub of a series lists. */
export const tickerOf = (series: string): string =>
  series === BITCOIN ? TICKER : `${series}-1`

/** The market of a series as the stream lists it. Bitcoin's names no coin, as at Kalshi. */
export function marketOf(series: string): MarketSpec {
  const named = { ticker: tickerOf(series), seriesTicker: series }
  const followed = coinOfTicker(series)
  const coin = followed ?? heardOf(series)?.coin
  const floorStrike = followed ? OTHER_PRICE : RATE_STRIKE
  return market(
    series === BITCOIN ? named : { ...named, coin: coin?.id, floorStrike }
  )
}

/** Bids next to the best bid and waits there. */
export const WAITS = ruleWith({
  order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
})

/** A stream of prices that a test fills. */
interface FakeHub {
  isRunning: boolean
  listeners: Set<(event: LiveEvent) => void>
}

interface Line {
  level: string
  event: string
  botId: string | null
  message: string
  times?: FiveTimes
}

/** What a test may set wrong about the computer that the bot runs on. */
interface Computer {
  /** How far its clock is ahead of the true time, which is Kalshi's and the test's `now`. */
  aheadMs: number
  /** Whether a connection to Kalshi compares the two clocks as soon as it opens. */
  isCompared: boolean
  /** Whether the answers over REST say the time as well. */
  isWitnessed: boolean
}

/** The shared store. The bot refuses one that forgets, so this one stands in for the real one. */
export const sharedStore = (): DocumentStore => ({
  ...memoryStore(),
  kind: "blob",
})

/** Whether work on this computer's own disk is under way, by the names that Node gives it. */
const isDiskBusy = (): boolean =>
  process
    .getActiveResourcesInfo()
    .some((kind) => kind.startsWith("FSReq") || kind === "CloseReq")

/**
 * Lets everything run that needs no time to pass. A bot with a journal writes to the real
 * disk, and this waits for that too, however slow it is. Made-up time that went on meanwhile
 * would run out a lease on a slow computer, and a folder that is deleted meanwhile is not empty.
 */
export async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 5;) {
    await new Promise((done) => setImmediate(done))
    quiet = isDiskBusy() ? 0 : quiet + 1
  }
}

/** A process on made-up time. Nothing it does leaves this computer. Two processes with one `store` follow each other or run side by side. */
export function processWith(
  env: Env,
  changes: Partial<BotClients> = {},
  {
    store = sharedStore(),
    runProcess = runBot,
    ...made
  }: Partial<Computer> & {
    store?: DocumentStore
    /** `runBot` in one thread, unless a test wants the threads around it. */
    runProcess?: (env: Env, clients: BotClients) => Promise<number>
  } = {}
) {
  const step = new StepClock(START)
  const computer: Computer = {
    aheadMs: 0,
    isCompared: true,
    isWitnessed: true,
    ...made,
  }
  const signals = new EventEmitter()
  const lines: Line[] = []
  const hubs: OpenHubOptions[] = []
  /** One for each series that was ever followed. */
  const bySeries = new Map<string, FakeHub>()
  const hubFor = (series: string): FakeHub => {
    const hub = bySeries.get(series) ?? {
      isRunning: false,
      listeners: new Set(),
    }
    bySeries.set(series, hub)
    return hub
  }
  const hub = hubFor(BITCOIN)
  const seen = { databases: 0, minutes: 0 }
  const shown = { bid: 4_800, ask: 5_000, isBookWhole: true }
  /** The official index of the other coins: whether it arrives, and what it says. */
  const index = { isAway: false, price: OTHER_PRICE }

  /** What a hub dates by its own clock. */
  const hubNow = (): number => hubs[0]?.clock?.now() ?? step.now()
  const compare = ({ measure }: OpenHubOptions): void => {
    if (!measure) return
    const ms = step.now() - measure.base()
    if (computer.isWitnessed) measure.witness?.(ms - 1_000, ms + 1_000)
    measure.set(ms)
  }

  /** The latest time that a hub told a price with. */
  let toldTs = -Infinity

  const bookOf = (ts: number) => ({
    ts,
    bids: [{ price: shown.bid, qty: 100 * CONTRACT }],
    asks: [{ price: shown.ask, qty: 100 * CONTRACT }],
  })
  const prices = (series: string): LiveEvent[] => {
    const ts = step.now()
    toldTs = hubNow()
    const ticker = tickerOf(series)
    const { bids, asks } = bookOf(ts)
    const [bid, ask] = [bids[0]!, asks[0]!]
    const quote = {
      ticker,
      ts: hubNow(),
      bid: bid.price,
      bidQty: bid.qty,
      ask: ask.price,
      askQty: ask.qty,
      last: null,
    }
    return [
      { type: "quotes", quotes: [quote] },
      { type: "book", book: { ticker, ts, bids, asks } },
      // A coin other than Bitcoin is traded on its official index only.
      ...(series === BITCOIN || index.isAway || !coinOfTicker(series)
        ? []
        : [
            {
              type: "index",
              coin: coinOfTicker(series)?.id,
              tick: {
                ts,
                provenTs: hubNow(),
                value: index.price,
                source: "official",
              },
            } as const,
          ]),
    ]
  }

  /** How things stand, for a listener that joins late or has to start over. */
  const standing = (series: string): LiveEvent[] => [
    { type: "hello", mode: "socket", now: hubNow(), lifetimeMs: 3_600_000 },
    { type: "markets", markets: [marketOf(series)] },
    ...prices(series),
  ]

  const clients: BotClients = {
    openDocuments: () => store,
    getDb() {
      seen.databases++
      return Promise.resolve(null)
    },
    openHub(options) {
      hubs.push(options)
      const series = options.of?.series ?? BITCOIN
      const one = hubFor(series)
      const markets: LiveEvent = {
        type: "markets",
        markets: [marketOf(series)],
      }
      return {
        start() {
          one.isRunning = true
          if (computer.isCompared) compare(options)
          // A hub that has read its contracts says so.
          for (const listener of [...one.listeners]) listener(markets)
        },
        stop() {
          one.isRunning = false
        },
        on(listener) {
          one.listeners.add(listener)
          return () => one.listeners.delete(listener)
        },
        snapshot: () => standing(series),
        book: (ticker) =>
          shown.isBookWhole ? { ticker, ...bookOf(step.now()) } : null,
      }
    },
    rest: {
      event: () => Promise.reject(new Error("Nobody should ask.")),
      markets: () => Promise.reject(new Error("Nobody should ask.")),
    },
    readMinutes() {
      seen.minutes++
      return Promise.resolve({ closes: [], statuses: [] })
    },
    askIndexList: () => Promise.reject(new Error("Nobody should ask.")),
    clock: { now: () => step.now() + computer.aheadMs, ...step.timers },
    passed: step.now,
    signals,
    write(line) {
      lines.push(JSON.parse(line) as Line)
    },
    ...changes,
  }

  /** What every hub says about its line to Kalshi, or the hub of one series. */
  function tellHealth(
    feed: Pick<FeedHealth, "state" | "delayMs">,
    only?: string
  ): void {
    const kalshi: FeedHealth = {
      id: "kalshi",
      label: "Kalshi",
      lastTs: null,
      delayTs: hubNow(),
      clockGapMs: 0,
      note: null,
      ...feed,
    }
    for (const [series, { listeners }] of bySeries)
      if (only === undefined || series === only)
        for (const listener of [...listeners])
          listener({ type: "health", feeds: [kalshi] })
  }

  let code: number | null = null
  const ended = runProcess(env, clients).then((answer) => (code = answer))
  return {
    store,
    signals,
    lines,
    hubs,
    hub,
    index,
    seen,
    ended,
    settle,
    get code() {
      return code
    },
    now: step.now,
    after: step.timers.after,
    computer,
    /** The connections compare the clocks, and the hubs say how they are. */
    compareClocks(): void {
      hubs.forEach(compare)
      tellHealth({ state: "live", delayMs: null })
    },
    /** The hubs say that the messages of Kalshi come this late, or the hub of one series does. */
    tellDelay(delayMs: number, series?: string): void {
      tellHealth({ state: "connecting", delayMs }, series)
    },
    /** The thread stands still: time passes, and no timer runs until the next step. */
    stall(ms: number): void {
      step.stall(ms)
    },
    shown,
    /** The prices come in now, and no time passes. */
    tellPrices(series: string = BITCOIN): void {
      for (const event of prices(series))
        for (const listener of hubFor(series).listeners) listener(event)
    },
    /** The book of a series changed just now, as the connection tells it before any hub does. */
    tellChange(series: string = BITCOIN): void {
      const event: MarketEvent = {
        ...{ type: "change", ticker: tickerOf(series), side: "ask" },
        ...{ price: shown.ask, delta: CONTRACT },
        ...{ ts: step.now(), seenTs: step.now() },
      }
      for (const { of, onMarketEvent } of hubs)
        if ((of?.series ?? BITCOIN) === series) onMarketEvent?.(event)
    },
    /** Lets time pass without a word from the exchange. */
    async wait(ms: number): Promise<void> {
      step.runUntil(step.now() + ms)
      await settle()
    },
    events: () => lines.map(({ event }) => event),
    /** Lets time pass, with fresh prices at every step. */
    async run(ms: number): Promise<void> {
      await settle()
      for (let passed = 0; passed < ms; passed += LOOK_MS) {
        // A hub whose clock went back starts over, like the real one.
        const tell = hubNow() < toldTs ? standing : prices
        for (const [series, { listeners }] of bySeries)
          for (const event of tell(series))
            for (const listener of [...listeners]) listener(event)
        step.runUntil(step.now() + LOOK_MS)
        await settle()
      }
    },
    arm: (changes: Partial<BotControl> = {}) =>
      changeBotControl(store, OWNER, step.now(), (): Partial<BotControl> => ({
        enabled: true,
        mode: "paper",
        plan: { kind: "rule", rule: WAITS, counted: false, checksum: null },
        limits: LIMITS,
        armedTs: step.now(),
        armedUntil: step.now() + 3_600_000,
        flattenOnStop: false,
        ...changes,
      })),
    /** The series whose prices the process hears right now. */
    followed: () =>
      [...bySeries].flatMap(([series, { isRunning }]) =>
        isRunning ? [series] : []
      ),
    state: async () => (await readBotState(store, OWNER)).saved,
  }
}
export type Started = ReturnType<typeof processWith>

/** A plan with one strategy on Ether's 15-minute contracts. */
export const onEther = (rule: Rule): BotControl["plan"] => ({
  kind: "set",
  legs: [{ id: "eth", rule, markets: [{ series: ETHER, share: 1 }] }],
})
