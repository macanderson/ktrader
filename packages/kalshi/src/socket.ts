/**
 * Kalshi's live market data over one connection: exact order books, prices,
 * trades, news about markets and, when the key may read it, the official index
 * of one coin. Reconnects, skipped messages and refusals are dealt with here.
 * Whoever listens gets plain events and one answer to "can I trust this now?".
 * Server only.
 */
import type { Agent } from "node:http"

import { isSamePrice } from "@ktrader/core"
import type {
  Book,
  FeeSchedule,
  IndexTick,
  Price,
  Print,
  Quote,
} from "@ktrader/core"
import { LiveBook } from "@ktrader/core/flow/orderbook"
import type { MarketEvent } from "@ktrader/core/variables/events"

import { BITCOIN, upDownOf } from "./coins"
import { Connection, REAL_TIMERS } from "./connection"
import type { Channel, ClockMeasure, Dial, Timers, Timing } from "./connection"
import type { FactsEvent, FactsFeed } from "./facts-feed"
import { LIVE_HOSTS } from "./hosts"
import {
  eventFeesFrom,
  indexTickFrom,
  marketChangeFrom,
  printFrom,
  quoteFromTicker,
} from "./normalize"
import type { MarketChange } from "./normalize"
import type { KalshiCredentials } from "./sign"
import { BITCOIN_SERIES, parseMarket, windowMs } from "./tickers"
import {
  asRow,
  optional,
  readLevels,
  readNumber,
  readPrice,
  readQty,
  readSide,
  readText,
} from "./wire"
import type { Frame } from "./wire"

const SECOND = 1_000

/** Whole order books are handed out at most this often. The best prices never wait. */
const BOOK_EVERY = 100
/** How long Kalshi may take to send a book before we ask for it again. */
const BOOK_WAIT = 2 * SECOND
/** How long a book or Kalshi's word on a market may be missing before the feed no longer counts as live. */
const PATIENCE = 3 * SECOND
/** How long nothing may arrive about any order book before we ask whether the channel is still there. */
const BOOK_QUIET = 10 * SECOND
/** Prices whose time is older than this are checked with a ping. */
const PING_AFTER = SECOND / 2
/** The clocks are compared again before their drift adds more than this to the age of an index reading. */
const MOST_SLACK = SECOND / 10
/** Kalshi pings after 10 quiet seconds. */
const QUIET = 12 * SECOND
/** Messages that are this much later than they were sent make the feed call itself late. */
export const LATE_MESSAGE_MS = 1.5 * SECOND
/** The index comes once a second. */
const INDEX_QUIET = 5 * SECOND
/** The clock of the index may be this far ahead of the one that dates Kalshi's messages. A reading from further ahead has a wrong date. */
const INDEX_AHEAD = 5 * SECOND
/** A trade can be published a moment after it was made. */
const TRADE_OVERLAP = 2 * SECOND

const BOOKS = "orderbook_delta"
const PRICES = "ticker"
const TRADES = "trade"
const NEWS = "market_lifecycle_v2"
const INDEX = "cfbenchmarks_value"

export type SocketEvent =
  /**
   * Prices that changed, at once. All the others come again as soon as Kalshi
   * has sent anything newer, ten times a second at most, because their time says
   * until when they are known to be right.
   */
  | { type: "quotes"; quotes: Quote[] }
  /** A whole order book, a few times a second while it changes. */
  | { type: "book"; book: Book }
  | { type: "prints"; prints: Print[] }
  /**
   * Trades between these moments may have been missed. Everything after `toTs`
   * arrives here, so read the rest over REST. `fromTs` is null when nothing
   * before `toTs` is known. Comes for every market when its trades start.
   */
  | { type: "gap"; ticker: string; fromTs: number | null; toTs: number }
  | { type: "index"; tick: IndexTick }
  /** News about a market of the series this connection is for, followed or not. */
  | ({ type: "market" } & MarketChange)
  /** An event got fees of its own, or with null those of its series again. */
  | { type: "fees"; eventTicker: string; fees: FeeSchedule | null }
  /** News may have been missed. Read the markets again. */
  | { type: "missed" }

export interface SocketOptions {
  credentials: KalshiCredentials
  onEvent: (event: SocketEvent) => void
  /**
   * Every change of a book, every trade and every reading of the index as it arrives, for the
   * variables (`packages/core/src/variables`). `onEvent` gives a book ten times a second at most,
   * and what came and went in between cannot be seen there. Left out, nothing is made for it.
   * It runs in the socket's own turn, so it may not throw.
   */
  onMarketEvent?: (event: MarketEvent) => void
  /**
   * `createFactsFeed()`, when someone reads the `facts` of markets: those of the series of `series` then go to
   * `onMarketEvent` too, and without it nothing happens. Left out, there are none and they cost nothing.
   */
  factsFeed?: FactsFeed
  /** The id of the official index to receive, as `Coin.index` has it. Bitcoin's unless told otherwise. Null: none. */
  index?: string | null
  /** The series whose news to pass on. Bitcoin's three unless told otherwise. */
  series?: readonly string[]
  /** The real exchange unless told otherwise. */
  url?: string
  /** For networks that need a proxy. */
  agent?: Agent
  now?: () => number
  /** Moves the clock behind `now` to Kalshi's time. See `ConnectionOptions.measure`. */
  measure?: ClockMeasure
  /** From 0 up to 1, for the pauses between attempts. The real thing unless told otherwise. */
  random?: () => number
  /** Kalshi's socket at `url` unless told otherwise. */
  dial?: Dial
  timers?: Timers
  timing?: Partial<Timing>
}

export interface Followed {
  /** Markets whose whole order book to keep. Their prices are read from it. */
  books?: Iterable<string>
  /** Markets of which the best prices are enough. */
  quotes?: Iterable<string>
  trades?: Iterable<string>
}

export interface SocketStatus {
  /** Connected, and everything followed is complete and up to date. */
  isLive: boolean
  /** Kalshi turned the key down, so trying again will hardly help. */
  isRefused: boolean
  /** When anything last arrived. */
  lastTs: number | null
  /** How long messages take to get here. */
  delayMs: number | null
  /** When the last message came that says so. See `Connection.delayTs`. */
  delayTs?: number | null
  /** How far Kalshi's clock is ahead of ours, at least. See `Connection.clockGapMs`. */
  clockGapMs: number | null
  /** What is wrong, as one sentence. */
  problem: string | null
  /** The official index, which not every key may read. */
  index: Pick<SocketStatus, "lastTs" | "delayMs" | "problem"> & {
    /** Whether a reading made now would get here: Kalshi is heard on this line, and refused neither the key nor the index. */
    canArrive: boolean
  }
}

export class KalshiSocket {
  private readonly connection: Connection
  private readonly now: () => number
  private readonly emit: (event: SocketEvent) => void
  private readonly onMarketEvent: ((event: MarketEvent) => void) | undefined
  private readonly timers: Timers
  /** Empty: this connection asks for no index. */
  private readonly indexId: string
  private readonly series: ReadonlySet<string>
  /** Null unless facts were asked for and have somewhere to go. */
  private readonly factsFeed: FactsFeed | null
  private stopTicking: (() => void) | undefined
  private secondTs = 0

  private booked: ReadonlySet<string> = new Set()
  private quoted: ReadonlySet<string> = new Set()
  private taped: ReadonlySet<string> = new Set()

  /** Only books that are exact. After a gap they are dropped until Kalshi has sent them again. */
  private readonly books = new Map<string, LiveBook>()
  /** Books that should be here and are not: since when, and when to ask for them. */
  private readonly missing = new Map<string, { since: number; askAt: number }>()
  private readonly changedBooks = new Set<string>()
  /** Markets whose prices or trades Kalshi has yet to confirm, and since when. */
  private readonly unconfirmed = new Map<string, number>()
  /** When the last message about an order book arrived, or when we last asked for one because none did. */
  private booksTs = 0
  /** When the last message about an order book arrived. */
  private booksHeardTs = 0
  /** Kalshi's own summaries, for markets without a book. */
  private readonly summaries = new Map<string, Quote>()
  private readonly lastPrices = new Map<string, Price>()
  private readonly told = new Map<string, Quote>()
  /** Up to when all trades of a market are known. Infinity while they are coming in. */
  private readonly tradesUntil = new Map<string, number>()
  /** When Kalshi sent the last message about trades that followed on the one before. */
  private tradesTs = 0
  /** The last reading of the index, and how often our clock had been set back by then. */
  private index: { tick: IndexTick; setBacks: number } | null = null
  private indexDelayMs: number | null = null

  constructor({
    onEvent,
    onMarketEvent,
    factsFeed,
    url,
    now,
    index,
    series,
    ...options
  }: SocketOptions) {
    this.now = now ?? Date.now
    this.emit = onEvent
    this.onMarketEvent = onMarketEvent
    this.factsFeed = onMarketEvent ? (factsFeed ?? null) : null
    this.timers = options.timers ?? REAL_TIMERS
    this.indexId = index === null ? "" : (index ?? BITCOIN.index)
    this.series = new Set(series ?? BITCOIN_SERIES)
    this.connection = new Connection({
      ...options,
      url: url ?? LIVE_HOSTS.socket,
      now: this.now,
      channels: this.channels(),
      onPong: () => {
        this.repeatBooks()
        this.confirmPrices()
      },
    })
  }

  start(): void {
    this.connection.start()
    this.stopTicking ??= this.timers.every(BOOK_EVERY, () => {
      this.tick()
    })
  }

  stop(): void {
    this.stopTicking?.()
    this.stopTicking = undefined
    this.connection.stop()
  }

  /**
   * What to receive from now on. Call it as often as you like. New markets are
   * added before the old ones are dropped, so moving on to the next contract
   * leaves no hole.
   */
  follow({ books = [], quotes = [], trades = [] }: Followed): void {
    const before = [...this.booked, ...this.taped]
    this.booked = new Set(books)
    this.quoted = new Set(quotes)
    this.taped = new Set(trades)
    keepOnly(this.books, this.booked)
    keepOnly(this.missing, this.booked)
    keepOnly(this.summaries, this.quoted)
    keepOnly(this.tradesUntil, this.taped)
    for (const ticker of new Set(before))
      if (!this.booked.has(ticker) && !this.taped.has(ticker))
        this.onMarketEvent?.({ type: "end", ticker, seenTs: this.now() })
    const priced = new Set([...this.booked, ...this.quoted])
    keepOnly(this.lastPrices, priced)
    keepOnly(this.told, priced)
    this.connection.want(BOOKS, this.booked)
    this.connection.want(PRICES, this.quoted)
    this.connection.want(TRADES, this.taped)
  }

  /** The order book as it is now. Null while it is not known exactly: do not trade on what it was. */
  book(ticker: string): Book | null {
    return this.exact(ticker)?.read(this.asOf()) ?? null
  }

  status(): SocketStatus {
    const { isRefused, heardTs, delayMs, delayTs, clockGapMs } = this.connection
    const now = this.now()
    const problem = this.problem(now)
    return {
      isLive: problem === null,
      isRefused,
      lastTs: heardTs,
      delayMs,
      delayTs,
      clockGapMs,
      problem,
      index: {
        canArrive:
          this.indexId !== "" &&
          !isRefused &&
          this.connection.refusal(INDEX) === null &&
          heardTs !== null &&
          now - heardTs <= QUIET,
        lastTs: this.indexSeenTs,
        delayMs: this.indexDelayMs,
        problem: this.indexProblem(now),
      },
    }
  }

  private channels(): Channel[] {
    const all: Channel[] = [
      {
        name: BOOKS,
        byMarket: true,
        // Both sides on the YES scale. Kalshi will make this the default.
        params: { use_yes_price: true },
        onMessage: (frame) => {
          this.onBook(frame)
        },
        onBreak: () => {
          this.tellGap("book", [...this.booked])
          for (const ticker of this.booked) this.dropBook(ticker)
          this.askForBooks()
        },
      },
      {
        name: PRICES,
        byMarket: true,
        params: { send_initial_snapshot: true },
        addParams: { send_initial_snapshot: true },
        onMessage: ({ msg }) => {
          const summary = quoteFromTicker(asRow(msg, PRICES))
          const { ticker, last } = summary
          if (!this.quoted.has(ticker)) return
          this.summaries.set(ticker, summary)
          // Trades say it sooner.
          if (last !== null && this.tradesUntil.get(ticker) !== Infinity)
            this.lastPrices.set(ticker, last)
          this.requote(ticker)
        },
        onBreak: () => {
          this.summaries.clear()
        },
      },
      {
        name: TRADES,
        byMarket: true,
        onMessage: ({ msg }) => {
          const print = printFrom(msg)
          this.tradesTs = this.asOf()
          if (!this.taped.has(print.ticker)) return
          this.onMarketEvent?.({ type: "print", print, seenTs: this.now() })
          this.emit({ type: "prints", prints: [print] })
          // Block trades are agreed on privately, at a price of their own.
          if (print.block) return
          this.lastPrices.set(print.ticker, print.price)
          this.requote(print.ticker)
        },
        onOpen: (tickers) => {
          this.tradesTs = this.asOf()
          this.tellComplete(tickers)
          this.reportGaps(tickers)
        },
        onBreak: () => {
          const running = [...this.tradesUntil].filter(
            ([, ts]) => ts === Infinity
          )
          for (const [ticker] of running)
            this.tradesUntil.set(ticker, this.tradesTs - TRADE_OVERLAP)
          const still = running
            .map(([ticker]) => ticker)
            .filter((ticker) => this.connection.has(TRADES, ticker))
          this.tellGap(
            "trades",
            running.map(([ticker]) => ticker)
          )
          this.tellComplete(still)
          this.reportGaps(still)
        },
      },
      {
        name: NEWS,
        onMessage: (frame) => {
          this.onNews(frame)
        },
        onOpen: () => {
          this.loseFacts()
          this.emit({ type: "missed" })
        },
        onBreak: (why) => {
          // The feed was given one that cannot be read, and doubts only what that one spoke of.
          if (why === "missing") this.loseFacts()
          // After a disconnect `onOpen` says so, once the news is coming in again.
          if (this.connection.has(NEWS)) this.emit({ type: "missed" })
        },
      },
      {
        name: INDEX,
        params: { index_ids: [this.indexId] },
        onMessage: ({ msg, sentTs }) => {
          // Every reading names its index. One of another coin must never pass for ours.
          const id = optional(readText, asRow(msg, INDEX), "index_id")
          if (id !== null && id !== this.indexId) return
          const reading = indexTickFrom(msg)
          this.onMarketEvent?.({
            type: "index",
            index: this.indexId,
            ts: reading.ts,
            value: reading.value,
            seenTs: this.now(),
          })
          // No reading is newer than the message that brought it, whatever it says itself.
          // At its word, one from the future would stop all the later ones until its date has passed.
          const mostTs = sentTs ?? Infinity
          const ts =
            reading.ts > mostTs + INDEX_AHEAD
              ? Math.floor(mostTs / SECOND) * SECOND
              : reading.ts
          // The same reading once more, as after a new start of the channel.
          if (this.index && ts <= this.index.tick.ts) return
          const provenTs = this.connection.dated(Math.min(ts, mostTs)) ?? 0
          const tick = { ...reading, ts, provenTs }
          this.index = { tick, setBacks: this.connection.setBacks }
          this.indexDelayMs =
            provenTs === 0 ? null : Math.max(0, this.now() - provenTs)
          this.emit({ type: "index", tick })
        },
      },
    ]
    return all.filter(({ name }) => name !== INDEX || this.indexId !== "")
  }

  /** Up to when we know all there is to know, by Kalshi's clock where it says the time. */
  private asOf(): number {
    // Never simply the current time: a price would look fresh although nothing arrives any more.
    return this.connection.asOfTs ?? this.now()
  }

  /** Always by name: a bot has a socket for each series, and one listener for all of them. */
  private tellGap(stream: "book" | "trades", tickers: readonly string[]): void {
    this.onMarketEvent?.({ type: "gap", stream, tickers, seenTs: this.now() })
  }

  private tellComplete(tickers: readonly string[]): void {
    this.onMarketEvent?.({ type: "complete", tickers, seenTs: this.now() })
  }

  private onBook({ type, msg, sentTs, seq }: Frame): void {
    this.booksTs = this.booksHeardTs = this.now()
    const row = asRow(msg, type)
    const ticker = readText(row, "market_ticker")
    if (!this.booked.has(ticker)) return
    if (type === "orderbook_snapshot") {
      const bids = readLevels(row, "yes_dollars_fp")
      const asks = readLevels(row, "no_dollars_fp")
      const book = new LiveBook(ticker, bids, asks, this.asOf())
      book.seq = seq
      this.books.set(ticker, book)
      this.onMarketEvent?.({
        type: "book",
        ticker,
        ts: sentTs,
        bids,
        asks,
        seenTs: this.now(),
      })
      this.missing.delete(ticker)
    } else {
      const book = this.books.get(ticker)
      // Its snapshot is on the way and includes this change.
      if (!book) return
      const side = readSide(row, "side") === "yes" ? "bid" : "ask"
      const price = readPrice(row, "price_dollars")
      const delta = readQty(row, "delta_fp")
      const ts = optional(readNumber, row, "ts_ms") ?? this.asOf()
      this.onMarketEvent?.({
        type: "change",
        ticker,
        ts,
        side,
        price,
        delta,
        seenTs: this.now(),
      })
      if (!book.change(side, price, delta, ts)) {
        this.dropBook(ticker)
        this.askForBooks()
        return
      }
      book.seq = seq
    }
    this.changedBooks.add(ticker)
    this.requote(ticker)
  }

  private onNews({ type, msg, sentTs }: Frame): void {
    const row = asRow(msg, type)
    // Everything that happens on Kalshi passes through here.
    const ticker = row.market_ticker ?? row.event_ticker
    const series = typeof ticker === "string" ? ticker.split("-")[0] : null
    if (series === undefined || series === null || !this.series.has(series))
      return
    try {
      if (type === "event_fee_update") {
        const eventTicker = readText(row, "event_ticker")
        this.emit({ type: "fees", eventTicker, fees: eventFeesFrom(row) })
      } else if (type === NEWS) {
        const news = marketChangeFrom(row)
        if (news) this.emit({ type: "market", ...news })
      }
    } finally {
      // Also when the above cannot read it: the feed has to learn of fees that nobody knows.
      this.tellFacts({ type, msg, sentTs })
    }
  }

  /** After what `onEvent` hears, which the facts must never stand in the way of. */
  private tellFacts(message: Pick<Frame, "type" | "msg" | "sentTs">): void {
    if (!this.factsFeed) return
    let events: FactsEvent[]
    try {
      events = this.factsFeed.hear(message, this.now())
    } catch {
      // A fault of the feed. Facts are missing then, and all else of the connection goes on.
      return
    }
    for (const event of events) this.onMarketEvent?.(event)
  }

  private loseFacts(): void {
    try {
      this.factsFeed?.lose(this.series)
    } catch {
      // As in `tellFacts`.
    }
  }

  private reportGaps(tickers: string[]): void {
    const toTs = this.asOf()
    for (const ticker of tickers) {
      if (!this.taped.has(ticker)) continue
      const fromTs = this.tradesUntil.get(ticker) ?? null
      this.tradesUntil.set(ticker, Infinity)
      this.emit({ type: "gap", ticker, fromTs, toTs })
    }
  }

  private tick(): void {
    const now = this.now()
    this.doubtIndex()
    // Otherwise a second would take that much longer.
    const isSetBack = now < this.secondTs
    if (isSetBack) this.clockSetBack(this.secondTs - now)
    if (isSetBack || now - this.secondTs >= SECOND) {
      this.secondTs = now
      this.askForBooks()
      this.checkBooks()
      this.noteUnconfirmed()
      this.repeatBooks()
      this.checkLine()
    }
    this.confirmPrices()
    for (const ticker of this.changedBooks) {
      const book = this.book(ticker)
      if (book) this.emit({ type: "book", book })
    }
    this.changedBooks.clear()
  }

  /** Our clock was set back by about `ms`. What waits for a time, or counts from one, moves back with it. */
  private clockSetBack(ms: number): void {
    this.booksTs -= ms
    this.booksHeardTs -= ms
    for (const entry of this.missing.values()) {
      entry.since -= ms
      entry.askAt -= ms
    }
    for (const [ticker, since] of this.unconfirmed)
      this.unconfirmed.set(ticker, since - ms)
  }

  /** A book we can vouch for. One that is crossed for a moment comes right by itself. */
  private exact(ticker: string): LiveBook | null {
    const book = this.books.get(ticker)
    return book && !book.isCrossed ? book : null
  }

  private dropBook(ticker: string): void {
    const now = this.now()
    this.books.delete(ticker)
    this.missing.set(ticker, { since: now, askAt: now })
  }

  private askForBooks(): void {
    const now = this.now()
    const due: string[] = []
    for (const ticker of this.booked) {
      const entry = this.missing.get(ticker)
      if (this.exact(ticker)) this.missing.delete(ticker)
      // A market that was only just added may get its book without asking.
      else if (!entry)
        this.missing.set(ticker, { since: now, askAt: now + BOOK_WAIT })
      else if (now >= entry.askAt) {
        entry.askAt = now + BOOK_WAIT
        due.push(ticker)
      }
    }
    if (due.length > 0) this.connection.refresh(BOOKS, due)
  }

  /**
   * A channel that Kalshi closed without our hearing of it looks just like a
   * quiet market, and so does a last change that got lost. Asking for one book
   * again tells them apart: the answer shows a hole in the numbering, or says
   * that the channel is gone.
   */
  private checkBooks(): void {
    const now = this.now()
    const [ticker] = this.books.keys()
    if (ticker === undefined || now - this.booksTs < BOOK_QUIET) return
    this.booksTs = now
    this.connection.refresh(BOOKS, [ticker])
  }

  /**
   * In a quiet market nothing arrives for seconds, and the prices would seem to
   * grow old although they are right. The answer to a ping says that they are.
   * It speaks for the line only: while the order books have been silent for longer
   * than `checkBooks` allows, their channel may be gone, and nobody asks.
   */
  private checkLine(): void {
    const now = this.now()
    const silentMs = now - this.booksHeardTs
    if (this.books.size > 0 && silentMs > BOOK_QUIET + PATIENCE) return
    const isQuiet = now - (this.connection.provenTs ?? 0) >= PING_AFTER
    if (isQuiet || this.connection.slackMs > MOST_SLACK) this.connection.ping()
  }

  /** The time of the last reading of the index by our own clock, or its own time while nobody can tell. */
  private get indexSeenTs(): number | null {
    return this.index && (this.index.tick.provenTs || this.index.tick.ts)
  }

  /** Our clock was set back, so nobody knows any more how old the last reading of the index is. Says so once. */
  private doubtIndex(): void {
    const { index } = this
    const { setBacks } = this.connection
    if (!index || index.setBacks === setBacks) return
    const tick = { ...index.tick, provenTs: 0 }
    this.index = { tick, setBacks }
    this.emit({ type: "index", tick })
  }

  /** Whether Kalshi has yet to confirm a market for its prices or its trades. Until it does, nothing about it arrives. */
  private isUnconfirmed(ticker: string): boolean {
    const { connection } = this
    return (
      (this.quoted.has(ticker) && !connection.has(PRICES, ticker)) ||
      (this.taped.has(ticker) && !connection.has(TRADES, ticker))
    )
  }

  /** Notes since when each market waits for Kalshi's word. */
  private noteUnconfirmed(): void {
    const { unconfirmed } = this
    const now = this.now()
    for (const ticker of unconfirmed.keys())
      if (!this.isUnconfirmed(ticker)) unconfirmed.delete(ticker)
    for (const ticker of new Set([...this.quoted, ...this.taped]))
      if (this.isUnconfirmed(ticker) && !unconfirmed.has(ticker))
        unconfirmed.set(ticker, now)
  }

  /** The best prices as they are now. Null when we cannot vouch for them. */
  private quote(ticker: string): Quote | null {
    const last = this.lastPrices.get(ticker) ?? null
    const ts = this.asOf()
    const provenTs = this.connection.provenTs ?? 0
    const book = this.exact(ticker)
    if (!book) {
      const summary = this.summaries.get(ticker)
      return summary ? { ...summary, ts, provenTs, last } : null
    }
    const [bid, ask] = [book.top("bid"), book.top("ask")]
    return {
      ticker,
      ts,
      provenTs,
      bid: bid?.price ?? null,
      bidQty: bid?.qty ?? 0,
      ask: ask?.price ?? null,
      askQty: ask?.qty ?? 0,
      last,
    }
  }

  private requote(ticker: string): void {
    const quote = this.quote(ticker)
    const told = this.told.get(ticker)
    if (!quote || (told && isSamePrice(quote, told))) return
    this.told.set(ticker, quote)
    this.emit({ type: "quotes", quotes: [quote] })
  }

  /** Has every book sent again at the next look, with the time until when it is known to be right. */
  private repeatBooks(): void {
    if (!this.connection.isOpen) return
    for (const ticker of this.books.keys()) this.changedBooks.add(ticker)
  }

  /** Says again what still stands, once for every newer word from Kalshi. A price is then never taken for older than it is. */
  private confirmPrices(): void {
    if (!this.connection.isOpen) return
    const ts = this.asOf()
    const provenTs = this.connection.provenTs ?? 0
    const quotes: Quote[] = []
    for (const ticker of new Set([...this.booked, ...this.quoted])) {
      const told = this.told.get(ticker)
      if (told?.ts === ts && told.provenTs === provenTs) continue
      const quote = this.quote(ticker)
      if (!quote) continue
      this.told.set(ticker, quote)
      quotes.push(quote)
    }
    if (quotes.length > 0) this.emit({ type: "quotes", quotes })
  }

  private problem(now: number): string | null {
    const { connection } = this
    const { isOpen, heardTs, delayMs } = connection
    if (!isOpen) return connection.problem ?? "Connecting to Kalshi."
    if (heardTs !== null && now - heardTs > QUIET)
      return "Kalshi has gone quiet."
    if (delayMs !== null && delayMs > LATE_MESSAGE_MS)
      return `Kalshi's messages arrive ${(delayMs / SECOND).toFixed(1)} seconds late.`
    const isWaiting =
      (this.booked.size > 0 && !connection.has(BOOKS)) ||
      (this.quoted.size > 0 && !connection.has(PRICES)) ||
      (this.taped.size > 0 && !connection.has(TRADES))
    if (isWaiting) return "Kalshi has not started sending prices yet."
    for (const [ticker, { since }] of this.missing)
      if (now - since > PATIENCE && hasOpened(ticker, now))
        return "An order book is incomplete and is being read again."
    for (const [ticker, since] of this.unconfirmed)
      if (
        now - since > PATIENCE &&
        isTrading(ticker, now) &&
        this.isUnconfirmed(ticker)
      )
        return "Kalshi has not started sending one of the markets yet."
    return null
  }

  private indexProblem(now: number): string | null {
    if (this.indexId === "") return null
    if (this.connection.refusal(INDEX) !== null)
      return "This API key may not read the official index."
    const { indexSeenTs } = this
    return indexSeenTs !== null && now - indexSeenTs > INDEX_QUIET
      ? "The official index has stopped arriving."
      : null
  }
}

/** The next window is followed before it opens. Until then its book may not exist. */
function hasOpened(ticker: string, now: number): boolean {
  const market = parseMarket(ticker)
  const window = market && upDownOf(market.series)
  return !market || !window || now >= market.closeTs - windowMs(window)
}

/** Whether there can be news about a market. After its close Kalshi has nothing more to send. */
function isTrading(ticker: string, now: number): boolean {
  const closeTs = parseMarket(ticker)?.closeTs
  return hasOpened(ticker, now) && (closeTs === undefined || now < closeTs)
}

function keepOnly(
  map: Map<string, unknown>,
  tickers: ReadonlySet<string>
): void {
  for (const ticker of map.keys()) if (!tickers.has(ticker)) map.delete(ticker)
}
