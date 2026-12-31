/**
 * A trader against the stand-in exchange on this computer, through the real
 * gateway. Nothing here reaches Kalshi: the gateway refuses every address that is
 * neither Kalshi's nor this computer's, and it always gets this computer's.
 */
import type {
  BotControl,
  BotMoney,
  Ending,
  LiveEvent,
  MarketSpec,
  Rule,
} from "@ktrader/core"
import { CONTRACT, DEFAULT_LIMITS, DOLLAR } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import {
  changeBotControl,
  memoryStore,
  readBotStatus,
  readSignals,
} from "@ktrader/db"
import { NOON, testClock, windowSpec } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import type { Trouble } from "@ktrader/kalshi/testing/mock-exchange"

import type { VenueSwitches } from "../config"
import type { Trader, TraderOptions } from "../trader"
import { venueOpener } from "../venues"
import { fedWith, NO_TRADE_KEY, OWNER, plainEngine } from "./bench"
import type { NightOdds } from "./bench"

export const first = windowSpec(NOON)
/** A second contract that trades at the same time and closes a minute earlier. */
export const second = windowSpec(NOON, {
  ticker: "KXBTC15M-27JAN051214-14",
  closeTs: NOON + 14 * 60_000,
})
export const A = first.ticker
export const B = second.ticker
export const CREATE = "POST /portfolio/events/orders"

/** Quick enough for tests. They move the clock ahead, which must not look like silence. */
export const GATEWAY_TIMING = {
  silenceMs: 1e9,
  retryMs: 10,
  longestRetryMs: 40,
  spacingMs: 5,
  tickMs: 5,
  answerMs: 1_500,
  graceMs: 150,
  unclearMs: 20,
  routineMs: 200,
  stopMs: 2_000,
}
export const TIMING: TraderOptions["timing"] = {
  controlMs: 20,
  heartbeatMs: 300,
  leaseMs: 1_200,
  leaseRetryMs: 30,
  answerMs: 2_500,
  fillWaitMs: 4_000,
  // Longer than any jump of the clock below: the gateway gets its chance to find out first.
  doubtMs: 120_000,
  positionsMs: 200,
  recheckMs: 100,
  leaveMs: 1_500,
  venueRetryMs: 50,
  comebackMs: 50,
  comebackMaxMs: 400,
}
export const LIMITS = {
  ...DEFAULT_LIMITS,
  maxQuoteAgeMs: 60_000,
  minSecondsToClose: 5,
}

/**
 * The size that a test of real money trades with, unless it sets its own: ten
 * contracts an order. The first settings of a new account size by the edge, and
 * the stand-in engine has no odds until a test sets them.
 */
export const TEN_CONTRACTS: BotMoney = {
  bankroll: 0,
  openedTs: 0,
  sizing: { kind: "contracts", contracts: 10 },
  minTrade: 0,
  maxTrade: null,
}

/** Buys two YES contracts at the price on offer. */
export const TAKE = ruleWith({ size: { kind: "contracts", contracts: 2 } })
/** Bids for two contracts one cent above the best bid, and waits. */
export const WAIT = ruleWith({
  size: { kind: "contracts", contracts: 2 },
  order: { kind: "wait", offset: 1, cancelAfter: 600, cancelOnMove: null },
  filters: { maxSpread: 20 },
})

const running: { stop: () => unknown }[] = []
/** Ends every stand-in exchange that a test started. For `afterEach`. */
export async function stopAll(): Promise<void> {
  for (const item of running.splice(0).reverse()) await item.stop()
}

export const later = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms))

/** A trader of the demo exchange, or with `side: "real"` one that trades real money. Both reach the stand-in only. */
export async function setUp(
  side: "demo" | "real" = "demo",
  {
    store = memoryStore(),
    startTs = NOON + 60_000,
  }: { store?: DocumentStore; startTs?: number } = {}
) {
  const isReal = side === "real"
  const owner: BotOwner = isReal ? { ...OWNER, side } : OWNER
  const clock = testClock(startTs)
  const exchange = await MockExchange.start({ now: clock.now })
  running.push(exchange)
  const traders: Trader[] = []
  let specs: MarketSpec[] = [first, second]
  const shown = new Map<string, [bid: number, ask: number, qty: number]>()
  /** The odds of YES that a test has set, by market. Every trader's engine shows them. */
  const odds = new Map<string, number>()
  /** The same for a rule that goes by the nightly numbers. */
  const nights = new Map<string, NightOdds>()
  const engines: ReturnType<typeof plainEngine>[] = []
  for (const spec of specs) exchange.floor.addMarket(spec)

  const eventsOf = (ticker: string): LiveEvent[] => {
    const [bid, ask, qty] = shown.get(ticker) ?? [0, 0, 0]
    const ts = clock.now()
    const quotes: LiveEvent = {
      type: "quotes",
      quotes: [{ ticker, ts, bid, bidQty: qty, ask, askQty: qty, last: null }],
    }
    // The stream has no order book of an hourly contract: `withBook` in `packages/live/src/follow.ts`.
    const isHourly = specs.some(
      (spec) => spec.ticker === ticker && spec.kind !== "updown"
    )
    if (isHourly) return [quotes]
    return [
      quotes,
      {
        type: "book",
        book: {
          ticker,
          ts,
          bids: [{ price: bid, qty }],
          asks: [{ price: ask, qty }],
        },
      },
    ]
  }
  const tell = (events: LiveEvent[]): void => {
    for (const trader of traders)
      for (const event of events) trader.hear(event, clock.now())
  }

  const setting = {
    clock,
    exchange,
    owner,
    store,
    traders,
    /** Sets the prices of everyone else on the exchange, in cents, and tells the traders. */
    show(ticker: string, bid: number, ask: number, contracts = 5): void {
      const qty = contracts * CONTRACT
      exchange.floor.setBook(ticker, {
        bid: [[bid * 100, qty]],
        ask: [[ask * 100, qty]],
      })
      shown.set(ticker, [bid * 100, ask * 100, qty])
      tell(eventsOf(ticker))
    },
    /** Sets the odds of YES that a rule sees on one market. Until then a rule has none, and its orders are sent without an edge to measure. */
    setOdds(ticker: string, model: number): void {
      odds.set(ticker, model)
      for (const one of engines) one.setOdds(ticker, model)
    },
    /** Sets the odds that a rule sees that asks for the nightly numbers. */
    setNight(ticker: string, night: NightOdds): void {
      nights.set(ticker, night)
      for (const one of engines) one.setNight(ticker, night)
    },
    /** The exchange opens another market, and the stream says so. */
    list(spec: MarketSpec): void {
      exchange.floor.addMarket(spec)
      specs = [...specs, spec]
      tell([{ type: "markets", markets: specs }])
    },
    /** The exchange decides a market, and the stream says so. */
    settle(ticker: string, result: Ending): void {
      exchange.settle(ticker, result)
      specs = specs.map((spec) =>
        spec.ticker === ticker
          ? {
              ...spec,
              status: "determined",
              ...(typeof result === "number" ? { payout: result } : { result }),
            }
          : spec
      )
      tell([{ type: "markets", markets: specs }])
    },
    /** Opens the stand-in exchange for a process, for a test that puts something in between. */
    openFor: (
      holder: string,
      switches: VenueSwitches = { allowDemo: !isReal }
    ): TraderOptions["open"] =>
      venueOpener({
        switches,
        holder,
        demoKey: exchange.credentials,
        tradeKey: isReal ? { credentials: exchange.credentials } : NO_TRADE_KEY,
        gateway: {
          hosts: exchange.hosts,
          timing: GATEWAY_TIMING,
          now: clock.now,
        },
      }),
    /** A process with a trader in it. Its gateway talks to the stand-in exchange only. */
    trader(holder: string, options: Partial<TraderOptions> = {}): Trader {
      const { switches = { allowDemo: !isReal } } = options
      const made = plainEngine()
      const { engine } = made
      engines.push(made)
      for (const [ticker, model] of odds) made.setOdds(ticker, model)
      for (const [ticker, night] of nights) made.setNight(ticker, night)
      const trader = fedWith(engine, {
        store,
        viewer: owner,
        holder,
        switches,
        paperCash: 1_000 * DOLLAR,
        shiftEndsTs: null,
        timing: TIMING,
        open: setting.openFor(holder, switches),
        ...options,
      })
      traders.push(trader)
      running.push({ stop: () => trader.state && undefined })
      trader.hear({ type: "markets", markets: specs }, clock.now())
      for (const ticker of shown.keys())
        for (const event of eventsOf(ticker)) trader.hear(event, clock.now())
      return trader
    },
    /** The process dies: nobody looks any more, and its connection is gone. */
    kill(trader: Trader): void {
      traders.splice(traders.indexOf(trader), 1)
      exchange.disconnect()
    },
    arm: (rule: Rule, changes: Partial<BotControl> = {}) =>
      changeBotControl(store, owner, clock.now(), () => ({
        enabled: true,
        mode: isReal ? "live" : "demo",
        plan: { kind: "rule", rule, counted: false, checksum: null },
        limits: LIMITS,
        armedTs: clock.now(),
        armedUntil: clock.now() + 3_600_000,
        flattenOnStop: false,
        ...(isReal && { money: TEN_CONTRACTS }),
        ...changes,
      })),
    control: (change: Partial<BotControl>) =>
      changeBotControl(store, owner, clock.now(), () => change),
    /** Every trader looks, again and again, until `check` holds. */
    async until(check: () => unknown, timeoutMs = 8_000): Promise<void> {
      const end = performance.now() + timeoutMs
      for (;;) {
        for (const trader of [...traders]) await trader.look(clock.now())
        try {
          await check()
          return
        } catch (error) {
          if (performance.now() > end) throw error
        }
        await later(10)
      }
    },
    /** Lets `ms` pass with every trader looking. */
    async pass(ms: number): Promise<void> {
      const end = performance.now() + ms
      while (performance.now() < end) {
        for (const trader of [...traders]) await trader.look(clock.now())
        await later(10)
      }
    },
    status: () => readBotStatus(store, owner),
    signals: async () =>
      (await readSignals(store, owner)).map(({ line }) => line),
    /** Orders that reached the exchange, by our own id. */
    created(): string[] {
      return exchange.floor.account(0).orders.map(({ clientId }) => clientId)
    },
    /** What the exchange says we hold. */
    held(ticker: string): number {
      const { positions } = exchange.floor.account(0)
      return positions.find((one) => one.ticker === ticker)?.qty ?? 0
    },
    trouble(trouble: Trouble, times = 1): void {
      exchange.trouble(CREATE, trouble, times)
    },
  }
  return setting
}

export const positionOf = (trader: Trader, ticker: string): number =>
  trader.state?.account.positions[ticker]?.qty ?? 0
