/** A workbench for tests of the trader: a store, a clock that only moves when told, and a made-up market. Nothing in the app imports this. */
import type {
  BotControl,
  Book,
  LiveEvent,
  MarketSpec,
  MarketView,
  RiskLimits,
  Rule,
  RunMode,
  SignalEntry,
} from "@ktrader/core"
import {
  CONTRACT,
  DEFAULT_LIMITS,
  DOLLAR,
  quoteAge,
  ruleChecksum,
} from "@ktrader/core"
import type { Engine, LiveView } from "@ktrader/core/live/engine"
import type { Tails } from "@ktrader/core/pricing/fair-value"
import type { Account } from "@ktrader/core/risk/account"
import { market, OPEN, ruleWith } from "@ktrader/core/sim/testing"
import type { DocumentStore, Viewer } from "@ktrader/db"
import {
  changeBotControl,
  checkSignalLog,
  memoryStore,
  readBotStatus,
  readSignals,
} from "@ktrader/db"

import { createPaperGateway } from "../paper-gateway"
import type { PaperGateway } from "../paper-gateway"
import { Trader } from "../trader"
import type { TraderOptions, Venue } from "../trader"
import type { TradeKey } from "../venues"

export { market, OPEN, ruleWith }

export const OWNER: Viewer = { userId: "owner", role: "owner" }
export const CASH = 1_000 * DOLLAR
export const TICK_MS = 500

/** Wide enough not to be in the way, unless a test narrows them. */
export const LIMITS: RiskLimits = {
  ...DEFAULT_LIMITS,
  maxQuoteAgeMs: 5_000,
  minSecondsToClose: 5,
}

type Lateness = Pick<
  MarketView,
  "indexDelayMs" | "indexTs" | "minuteAgeMs" | "minuteTs"
>

/** The odds of YES by the numbers of a night, for the rules that ask for them (`entry.numbers`). */
export interface NightOdds {
  nightTs: number
  model: number
  /** The tails that a rule has to ask for to see these odds (`tailsOf` in `rules/ladder.ts` of the core). Left out: it may ask for none. */
  tails?: Tails
}

/**
 * Stands in for the live engine: it shows a rule the prices it was told, as old
 * as they are, and the odds a test has set. The real engine needs a day of
 * Bitcoin prices before it has odds of its own.
 */
export function plainEngine() {
  let specs = new Map<string, MarketSpec>()
  const quotes = new Map<
    string,
    Extract<LiveEvent, { type: "quotes" }>["quotes"][number]
  >()
  const middles = new Map<string, { ts: number; mid: number }[]>()
  const indexes: { ts: number; value: number }[] = []
  const odds = new Map<string, { model: number; blended: number }>()
  const nights = new Map<string, NightOdds>()
  let late: Lateness = {}
  const engine: Pick<Engine, "push" | "view"> = {
    push(event) {
      if (event.type === "hello") quotes.clear()
      if (event.type === "markets")
        specs = new Map(event.markets.map((spec) => [spec.ticker, spec]))
      if (event.type === "index")
        indexes.push({ ts: event.tick.ts, value: event.tick.value })
      if (event.type === "quotes")
        for (const quote of event.quotes) {
          quotes.set(quote.ticker, quote)
          if (quote.bid === null || quote.ask === null) continue
          const history = middles.get(quote.ticker) ?? []
          history.push({ ts: quote.ts, mid: (quote.bid + quote.ask) / 2 })
          middles.set(quote.ticker, history)
        }
    },
    view(ticker, now, numbers, tails): LiveView | null {
      const spec = specs.get(ticker)
      if (!spec) return null
      const quote = quotes.get(ticker)
      const tonight = numbers === "nightly" ? nights.get(ticker) : undefined
      const night = tonight?.tails === tails ? tonight : undefined
      // The usual odds stand in where there is no night, as in the real engine.
      const known = night
        ? { model: night.model, blended: night.model }
        : odds.get(ticker)
      const before = <T extends { ts: number }>(all: T[], ts: number) =>
        all.findLast((one) => one.ts <= ts)
      return {
        ts: now,
        spec,
        bid: quote?.bid ?? null,
        ask: quote?.ask ?? null,
        bidQty: quote?.bidQty ?? 0,
        askQty: quote?.askQty ?? 0,
        quoteAgeMs: quote ? quoteAge(quote, now) : Infinity,
        model: known?.model ?? null,
        blended: known?.blended ?? null,
        nightTs: night?.nightTs ?? null,
        lastWindowSd: null,
        newsWindow: false,
        ...late,
        past: {
          mid: (ago) =>
            before(middles.get(ticker) ?? [], now - ago * 1_000)?.mid ?? null,
          index: (ago) => before(indexes, now - ago * 1_000)?.value ?? null,
          bigNet: () => 0,
        },
      }
    },
  }
  return {
    engine,
    /** Sets the odds of YES that a rule sees on one market. */
    setOdds: (ticker: string, model: number, blended = model): void => {
      odds.set(ticker, { model, blended })
    },
    /** Sets what a rule sees that asks for the nightly numbers. Null for a market without a night. */
    setNight: (ticker: string, night: NightOdds | null): void => {
      if (night) nights.set(ticker, night)
      else nights.delete(ticker)
    },
    /** Sets how late the numbers are that a rule sees from now on. */
    setLate: (numbers: Lateness): void => {
      late = numbers
    },
  }
}

/** What `venueOpener` gets where nobody has a key for real money. */
export const NO_TRADE_KEY: TradeKey = {
  credentials: null,
  why: "There is no key for real money.",
}

/** A trader whose engine hears every event right before it does. In the bot's process `start.ts` sees to that. */
export function fedWith(
  engine: Pick<Engine, "push" | "view">,
  options: Omit<TraderOptions, "engine">
): Trader {
  const trader = new Trader({ engine, ...options })
  const hear = trader.hear.bind(trader)
  trader.hear = (event, now) => {
    engine.push(event)
    hear(event, now)
  }
  return trader
}

export interface Bench {
  store: DocumentStore
  readonly now: number
  /** The paper gateways that traders opened, oldest first. */
  gateways: PaperGateway[]
  /** What happened, in order: every save of the state, every line added to the log and every order that left. */
  trail: string[]
  /** Every order that left, with what the store held at that moment: the order in the saved books, its signal in the log, and a lease of the process that sent it. */
  sends: {
    clientId: string
    reduceOnly: boolean
    saved: boolean
    logged: boolean
    leased: boolean
  }[]
  setOdds(ticker: string, model: number, blended?: number): void
  /** The stand-in that every trader asks, so that a test can see what it is asked. */
  engine: Pick<Engine, "push" | "view">
  /** What a rule sees that asks for the nightly numbers. Null for a market without a night. */
  setNight(ticker: string, night: NightOdds | null): void
  /** How late the numbers are that a rule sees from now on. Without `minuteTs` the odds say nothing about their newest minute, and no rule waits for one. */
  setLate(numbers: Lateness): void
  /** A trader on this store. Everything a test does not set is as a paper bot has it. */
  trader(holder: string, options?: Partial<TraderOptions>): Trader
  /** The process of this trader is gone without a word: it hears nothing and looks at nothing from now on. */
  kill(trader: Trader): void
  /** Sends one event to every trader. */
  feed(event: LiveEvent): void
  /** The list of markets, as the stream sends it. */
  list(...specs: MarketSpec[]): void
  /** Best prices in cents with `contracts` on each, as a book and as a quote. */
  quote(ticker: string, bid: number, ask: number, contracts?: number): void
  /** Lets `ms` pass in steps of half a second. Every trader looks at each step: one after the other, or all at the same time as processes do. */
  run(ms: number, looks?: "in turn" | "at once"): Promise<void>
  /** Sets the clock of this computer back by `ms`, as a correction of a clock that ran ahead does. */
  setBack(ms: number): void
  control(
    change: Partial<Omit<BotControl, "revision" | "updatedTs">>
  ): Promise<void>
  /** Switches the bot on with a rule, on paper unless said otherwise. */
  arm(rule: Rule, changes?: Partial<BotControl>): Promise<void>
  status(): ReturnType<typeof readBotStatus>
  signals(): Promise<SignalEntry[]>
  checkLog(trader: Trader): ReturnType<typeof checkSignalLog>
}

export function bench(start = OPEN + 60_000): Bench {
  const store = memoryStore()
  const { engine, setOdds, setNight, setLate } = plainEngine()
  const traders: Trader[] = []
  const gateways: PaperGateway[] = []
  const trail: string[] = []
  const sends: Bench["sends"] = []
  const inStore = {
    saved: new Set<string>(),
    logged: new Set<string>(),
    lease: { holder: "", leaseUntil: 0 },
  }
  let now = start
  let opened = 0

  // The trail: what reached the store, in the order it did.
  const swap = store.compareAndSwap.bind(store)
  store.compareAndSwap = async (name, body, expected) => {
    const etag = await swap(name, body, expected)
    if (etag === null) return null
    const text =
      typeof body === "string" ? body : new TextDecoder().decode(body)
    if (name.endsWith("/state.json")) {
      trail.push("save")
      const { ledger, lease } = JSON.parse(text) as {
        ledger: Record<string, unknown>
        lease: { holder: string; leaseUntil: number }
      }
      inStore.saved = new Set(Object.keys(ledger))
      inStore.lease = lease
    }
    if (name.includes("/signals/")) {
      trail.push("log")
      for (const row of text.split("\n")) {
        if (row === "") continue
        const { line } = JSON.parse(row) as {
          line: { kind: string; order?: { clientId: string } | null }
        }
        if (line.kind === "signal" && line.order)
          inStore.logged.add(line.order.clientId)
      }
    }
    return etag
  }

  const paper = (holder: string, account: Account, at: number): Venue => {
    const gateway = createPaperGateway({
      account,
      id: `${holder}-${++opened}`,
      now: at,
    })
    const place = gateway.place.bind(gateway)
    gateway.place = (request) => {
      const { clientId, reduceOnly } = request
      const { lease } = inStore
      trail.push(`place ${clientId}`)
      sends.push({
        clientId,
        reduceOnly,
        saved: inStore.saved.has(clientId),
        logged: inStore.logged.has(clientId),
        leased: lease.holder === holder && lease.leaseUntil > now,
      })
      return place(request)
    }
    gateways.push(gateway)
    return {
      gateway,
      quietSinceTs: () => gateway.quietSinceTs,
      left: (book) => gateway.left(book),
      hear: (event, ts) => {
        gateway.hear(event, ts)
      },
      advance: (ts) => {
        gateway.advance(ts)
      },
      setBack: (ms) => {
        gateway.setBack(ms)
      },
      settle: (ticker, result, ts) => {
        gateway.settle(ticker, result, ts)
      },
    }
  }

  const feed = (event: LiveEvent): void => {
    for (const trader of traders) trader.hear(event, now)
  }

  return {
    store,
    get now() {
      return now
    },
    gateways,
    trail,
    sends,
    engine,
    setOdds,
    setNight,
    setLate,
    trader(holder, options = {}) {
      const trader = fedWith(engine, {
        store,
        viewer: OWNER,
        holder,
        switches: { allowDemo: false },
        paperCash: CASH,
        shiftEndsTs: null,
        open(mode: RunMode, account, at) {
          if (mode !== "paper")
            throw new Error(`This bench trades on paper only, not on ${mode}.`)
          return paper(holder, account, at)
        },
        ...options,
      })
      traders.push(trader)
      return trader
    },
    kill(trader) {
      traders.splice(traders.indexOf(trader), 1)
    },
    feed,
    list(...specs) {
      feed({ type: "markets", markets: specs })
    },
    quote(ticker, bid, ask, contracts = 100) {
      const qty = contracts * CONTRACT
      const book: Book = {
        ticker,
        ts: now,
        bids: [{ price: bid * 100, qty }],
        asks: [{ price: ask * 100, qty }],
      }
      feed({
        type: "quotes",
        quotes: [
          {
            ticker,
            ts: now,
            bid: bid * 100,
            bidQty: qty,
            ask: ask * 100,
            askQty: qty,
            last: null,
          },
        ],
      })
      feed({ type: "book", book })
    },
    async run(ms, looks = "in turn") {
      for (let passed = 0; passed < ms; passed += TICK_MS) {
        now += TICK_MS
        if (looks === "at once")
          await Promise.all(traders.map((trader) => trader.look(now)))
        else for (const trader of [...traders]) await trader.look(now)
        // Answers of the gateway arrive between two looks.
        await new Promise((done) => setImmediate(done))
      }
    },
    setBack(ms) {
      now -= ms
    },
    control: (change) => changeBotControl(store, OWNER, now, () => change),
    arm: (rule, changes = {}) =>
      changeBotControl(store, OWNER, now, () => ({
        enabled: true,
        mode: "paper",
        plan: { kind: "rule", rule, counted: false, checksum: null },
        limits: LIMITS,
        money: null,
        armedTs: now,
        armedUntil: now + 3_600_000,
        flattenOnStop: false,
        ...changes,
      })),
    status: () => readBotStatus(store, OWNER),
    signals: () => readSignals(store, OWNER),
    checkLog: (trader) =>
      checkSignalLog(store, OWNER, trader.status?.signals ?? null),
  }
}

/** A plan that counts, with the checksum of its rule. */
export const frozen = (rule: Rule): BotControl["plan"] => ({
  kind: "rule",
  rule,
  counted: true,
  checksum: ruleChecksum(rule),
})
