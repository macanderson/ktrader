/**
 * Runs the experiment own-bid-in-front-in-wide-5-pm-books on paper: judges every
 * minute, moves the bids of `PaperBids` and takes them out when something is not known.
 * It has no way to send an order. `docs/paper-bid.md` has the whole picture.
 */
import type { Book, MarketSpec, Price } from "@ktrader/core"
import { CENT } from "@ktrader/core"
import { LiveBook } from "@ktrader/core/flow/orderbook"
import type { MarketEvent } from "@ktrader/core/variables/events"
import type { SocketEvent, SocketStatus } from "@ktrader/kalshi/socket"
import { formatEvent } from "@ktrader/kalshi/tickers"
import type { Clock } from "@ktrader/live/clock"

import type { PaperBids } from "./bids"
import { chanceAbove, MINUTE, swingAt } from "./forecast"
import type { Model } from "./forecast"
import type { PricesAt } from "./prices"
import type { BidLine } from "./records"
import { Results } from "./results"
import { bidFor, isBidTime, nextClose } from "./rule"

const SECOND = 1_000
const TICK = SECOND / 4
/** Books that are read later than this after a minute's end are not those of its end. */
const LATE_LOOK = 2 * SECOND
/** How long after a minute's end its price may come. Then the bids of the minute before are taken out. */
const PATIENCE = 20 * SECOND
/** New levels can be listed during the day. Results are asked for as often. */
const LEVELS_EVERY = 5 * MINUTE
/** At a start, the results that so many earlier closes still lack are asked for. */
const EARLIER = 7
/** From one close this far back, the next one is the close before it. */
const ONE_BACK = 28 * 60 * MINUTE

export interface PaperCoin {
  /** The series of the coin's price levels. */
  series: string
  model: Model
  prices: { at(minuteTs: number): Promise<PricesAt | null> }
}

export interface RunnerOptions {
  coins: readonly PaperCoin[]
  clock: Clock
  socket: {
    follow(of: { books: string[]; trades: string[] }): void
    book(ticker: string): Book | null
    status(): Pick<SocketStatus, "isLive" | "clockGapMs" | "problem">
  }
  levelsOf: (eventTicker: string) => Promise<MarketSpec[]>
  bids: (write: (line: BidLine) => void) => PaperBids
  /** The lines of the event that closes at `closeTs`, oldest first. */
  store: {
    read(closeTs: number): BidLine[]
    write(closeTs: number, line: BidLine): void
  }
  say: (message: string) => void
}

interface Followed extends PaperCoin {
  levels: Map<string, MarketSpec>
  levelsTs: number
  /** The last minute whose bids stand. */
  judgedTs: number
}

interface Look {
  spec: MarketSpec
  bid: Price | null
  ask: Price | null
}

/** One strike, paid above it, in whole cents: the only kind the study looked at. */
const isLevel = (spec: MarketSpec): boolean =>
  spec.floorStrike !== null &&
  spec.capStrike === null &&
  !spec.floorInclusive &&
  spec.bands.every(({ step }) => step === CENT)

export class PaperBidRunner {
  private readonly coins: Followed[]
  private readonly taped = new Set<string>()
  /** Of our own, because the socket hands its books out only a few times a second. */
  private readonly books = new Map<string, LiveBook>()
  private bids: PaperBids
  private readonly results: Results
  private resultsTs = -Infinity
  private closeTs = 0
  private minuteTs = 0
  /** What was last said about the line to Kalshi. */
  private told: string | null = null
  private stopTicking: (() => void) | undefined

  constructor(private readonly options: RunnerOptions) {
    this.coins = options.coins.map((coin) => ({
      ...coin,
      levels: new Map(),
      levelsTs: -Infinity,
      judgedTs: 0,
    }))
    this.bids = options.bids(() => undefined)
    this.results = new Results({
      ...options,
      series: options.coins.map(({ series }) => series),
      now: () => this.now(),
    })
  }

  start(): void {
    this.stopTicking ??= this.options.clock.every(TICK, () => {
      this.tick()
    })
  }

  stop(): void {
    this.stopTicking?.()
    this.stopTicking = undefined
    this.bids.close(this.now())
  }

  /** For `onEvent` of the socket. */
  onEvent(event: SocketEvent): void {
    if (event.type !== "market") return
    const spec = this.coins
      .map(({ levels }) => levels.get(event.ticker))
      .find((found) => found !== undefined)
    if (!spec) return
    Object.assign(spec, event.change)
    if (!this.isTrading(spec))
      this.bids.pull("not_trading", this.now(), (one) => one === event.ticker)
  }

  /** For `onMarketEvent` of the socket: every change of a book, every trade, and every hole. */
  onMarketEvent(event: MarketEvent): void {
    if (event.type === "print") this.bids.hearTrade(event.print)
    else if (event.type === "book") {
      const { ticker, bids, asks, ts, seenTs } = event
      const book = new LiveBook(ticker, bids, asks, ts ?? seenTs)
      this.books.set(ticker, book)
      this.bids.hearBook(book.read(), true)
    } else if (event.type === "change") {
      const { ticker, side, price, delta, ts } = event
      const book = this.books.get(ticker)
      if (!book) return
      if (book.change(side, price, delta, ts)) this.bids.hearBook(book.read())
      else this.books.delete(ticker)
    } else if (event.type === "end") this.books.delete(event.ticker)
    else if (event.type === "complete")
      for (const ticker of event.tickers ?? this.tickers())
        this.taped.add(ticker)
    else if (event.type === "gap") {
      const missed = new Set(event.tickers ?? this.tickers())
      for (const ticker of missed)
        if (event.stream === "trades") this.taped.delete(ticker)
        else this.books.delete(ticker)
      this.bids.pull("missed_messages", this.now(), (one) => missed.has(one))
    }
  }

  private tickers(): string[] {
    return this.coins.flatMap(({ levels }) => [...levels.keys()])
  }

  private isTrading(spec: MarketSpec | undefined): boolean {
    return spec?.status === "open" && spec.closeTs === this.closeTs
  }

  /** Kalshi's time: trades carry it, and bids are compared with them. */
  private now(): number {
    return (
      this.options.clock.now() + (this.options.socket.status().clockGapMs ?? 0)
    )
  }

  private tick(): void {
    const { socket } = this.options
    const now = this.now()
    if (!isBidTime(now, this.closeTs)) this.bids.pull("closing", now)
    const { isLive, problem } = socket.status()
    if (!isLive) this.bids.pull("stale_data", now)
    const news = isLive ? "Kalshi's data is live." : `No bids. ${problem ?? ""}`
    if (news !== this.told) this.options.say(news)
    this.told = news
    for (const coin of this.coins)
      if (now > coin.judgedTs + MINUTE + PATIENCE)
        this.bids.pull("stale_data", now, (one) => coin.levels.has(one))
    this.bids.tick(now, (ticker) => socket.book(ticker))
    const minuteTs = Math.floor(now / MINUTE) * MINUTE
    if (minuteTs > this.minuteTs) this.startMinute(minuteTs, now)
  }

  private startMinute(minuteTs: number, now: number): void {
    this.minuteTs = minuteTs
    // A minute later, so that the trades until the last cancel arrived are still counted.
    const closeTs = nextClose(minuteTs - MINUTE)
    if (closeTs !== this.closeTs) this.startEvent(closeTs, now)
    if (now - this.resultsTs >= LEVELS_EVERY) {
      this.resultsTs = now
      void this.results.read()
    }
    for (const coin of this.coins) {
      if (now - coin.levelsTs >= LEVELS_EVERY) void this.readLevels(coin, now)
      if (!isBidTime(minuteTs, closeTs) || now - minuteTs > LATE_LOOK) continue
      const looks = [...coin.levels.values()].map((spec): Look => {
        const book = this.taped.has(spec.ticker)
          ? this.options.socket.book(spec.ticker)
          : null
        return {
          spec,
          bid: book?.bids[0]?.price ?? null,
          ask: book?.asks[0]?.price ?? null,
        }
      })
      void this.judge(coin, minuteTs, looks)
    }
  }

  private startEvent(closeTs: number, now: number): void {
    const { store, bids } = this.options
    this.bids.close(now)
    const isFirst = this.closeTs === 0
    this.closeTs = closeTs
    this.bids = bids((line) => {
      store.write(closeTs, line)
      this.results.owe(closeTs, [line])
    })
    const lines = store.read(closeTs)
    this.results.owe(closeTs, lines)
    this.bids.restore(lines, now)
    let earlier = closeTs
    for (let i = 0; isFirst && i < EARLIER; i++) {
      earlier = nextClose(earlier - ONE_BACK)
      this.results.owe(earlier, store.read(earlier))
    }
    for (const coin of this.coins) {
      coin.levels = new Map()
      coin.levelsTs = -Infinity
    }
  }

  private async readLevels(coin: Followed, now: number): Promise<void> {
    const { closeTs } = this
    coin.levelsTs = now
    try {
      const specs = await this.options.levelsOf(
        formatEvent(coin.series, closeTs)
      )
      if (closeTs !== this.closeTs) return
      coin.levels = new Map(
        specs
          .filter((spec) => isLevel(spec) && spec.closeTs === closeTs)
          .map((spec) => [spec.ticker, spec])
      )
      const tickers = this.tickers()
      const known = new Set(tickers)
      this.bids.pull("not_trading", this.now(), (one) => !known.has(one))
      this.options.socket.follow({ books: tickers, trades: tickers })
    } catch (error) {
      coin.levelsTs = -Infinity
      this.complain(`The levels of ${coin.series} could not be read.`, error)
    }
  }

  private async judge(
    coin: Followed,
    minuteTs: number,
    looks: readonly Look[]
  ): Promise<void> {
    const at = await this.priceOf(coin, minuteTs)
    if (!at || this.minuteTs !== minuteTs || !this.stopTicking) return
    if (!this.options.socket.status().isLive) return
    const swing = swingAt(coin.model, at.quarters, minuteTs, this.closeTs)
    if (!swing) return
    coin.judgedTs = minuteTs
    const now = this.now()
    for (const { spec, bid, ask } of looks) {
      const { ticker, floorStrike } = spec
      if (floorStrike === null) continue
      const chance = chanceAbove(at.price, floorStrike, swing)
      for (const side of ["yes", "no"] as const) {
        const bidNow = !this.isTrading(coin.levels.get(ticker))
          ? "not_trading"
          : !this.taped.has(ticker)
            ? "missed_messages"
            : bidFor(side, { bid, ask }, chance)
        this.bids.want(
          { ticker, side },
          typeof bidNow === "string"
            ? bidNow
            : {
                ticker,
                side,
                ...bidNow,
                minuteTs,
                minuteBid: bid,
                minuteAsk: ask,
              },
          now
        )
      }
    }
  }

  /** Asks until the candle of this minute is there, or until it is too late for it. */
  private async priceOf(
    coin: Followed,
    minuteTs: number
  ): Promise<PricesAt | null> {
    let problem: unknown = "Its candle did not come in time."
    while (this.now() < minuteTs + PATIENCE) {
      try {
        const at = await coin.prices.at(minuteTs)
        if (at) return this.now() < minuteTs + PATIENCE ? at : null
      } catch (error) {
        problem = error
      }
      await new Promise<void>((resolve) => {
        this.options.clock.after(SECOND, resolve)
      })
    }
    this.complain(`${coin.series} has no price for this minute.`, problem)
    return null
  }

  private complain(what: string, why: unknown): void {
    this.options.say(
      `${what} ${why instanceof Error ? why.message : String(why)}`
    )
  }
}
