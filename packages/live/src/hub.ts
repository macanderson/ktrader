/**
 * Joins Kalshi, and where there is no browser also the exchanges, into one
 * stream of events. It remembers how things stand, so that a listener can join
 * at any moment and be caught up at once.
 *
 * A hub is about one series of up-or-down contracts and its coin: that series'
 * contracts, that coin's index. Bitcoin's 15-minute series comes with Bitcoin's
 * hourly ladders. For several series, see `live-desk.ts`.
 */
import { confirmedTs, isMisdated, isOlder, quoteAge } from "@ktrader/core"
import type {
  Book,
  CompleteFrom,
  FeedHealth,
  FeedMode,
  IndexTick,
  LiveEvent,
  LiveEventOf,
  Quote,
} from "@ktrader/core"
import { THRESHOLDS } from "@ktrader/core/decide"
import { exchangesFor } from "@ktrader/feeds/exchanges/watch"
import type {
  ExchangeWatch,
  watchExchanges,
} from "@ktrader/feeds/exchanges/watch"
import { createIndexEstimator } from "@ktrader/feeds/index-estimate"
import { BITCOIN, BITCOIN_15M, upDownOf } from "@ktrader/kalshi/coins"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import type { KalshiRest } from "@ktrader/kalshi/rest"

import { systemClock } from "./clock"
import type { Clock } from "./clock"
import type { Feed, OpenFeed, Sink } from "./feed"
import { follow, FOLLOWING_NOTHING } from "./follow"
import { explain, indexHealth, liveHealth, pollHealth } from "./health"
import type { PollStatus } from "./health"
import { createListing } from "./listing"
import { POLL_EVERY, startPolling } from "./poll"
import type { Poller } from "./poll"
import { createTape } from "./tape"
import type { TradeHistory } from "./tape"

const SECOND = 1_000
const MINUTE = 60 * SECOND

const PULSE = 100
const HEALTH_EVERY = 5 * SECOND
/** Enough to draw the window that is running. */
const INDEX_KEPT = 20 * MINUTE
/** An older reading no longer says where on the ladders the price is. */
const PRICE_FRESH = 2 * MINUTE
/** How long the live feed may be gone before the public endpoints take over. */
const PATIENCE = 10 * SECOND
/** The live feed announces a pause or a new strike. Without it we have to go and look. */
const REFRESH_EVERY = {
  socket: { window: 5 * MINUTE, hourly: 5 * MINUTE },
  poll: { window: 15 * SECOND, hourly: MINUTE },
}

export type Listener = (event: LiveEvent) => void

export interface Hub {
  /**
   * The series this hub is about. Whoever builds an engine for a hub takes the
   * coin from here. A stand-in may leave it out: Bitcoin's 15-minute contracts.
   */
  readonly of?: UpDownSeries
  start(): void
  /** For good: to start again, create a new hub. */
  stop(): void
  /** Calls the listener with every event from now on. Returns the way out. */
  on(listener: Listener): () => void
  /** How things stand, for a listener that joins late. Begins with `hello`. */
  snapshot(): LiveEvent[]
  /**
   * The whole order book of a contract at this moment, and not at the last `book` event, which
   * comes a tenth of a second apart. Null while it is not known exactly: after a gap in the
   * messages, and without a live feed. A stand-in without a feed may leave it out.
   */
  book?(ticker: string): Book | null
}

export type HubRest = Pick<KalshiRest, "event" | "books" | "list">

export interface HubOptions {
  rest: HubRest
  /**
   * The series this hub is about. Bitcoin's 15-minute contracts, with its hourly
   * ladders, unless given. A live feed has to be opened for the same series.
   */
  of?: UpDownSeries
  /** Kalshi's live feed. Null reads the public endpoints every few seconds. */
  openFeed: OpenFeed | null
  /** Why there is no live feed, as one sentence for the page. */
  whyPolling?: string
  /** Also listens to the exchanges and estimates the index. For the bot and for scheduled jobs: a browser does this itself. */
  watchExchanges?: typeof watchExchanges
  clock?: Clock
  pollEvery?: typeof POLL_EVERY
}

export function createHub(options: HubOptions): Hub {
  const { rest, clock = systemClock, pollEvery = POLL_EVERY } = options
  const of = options.of ?? BITCOIN_15M
  /** A reading as an event. Another coin's than Bitcoin's names its coin, so that no engine takes it for its own. */
  const indexEvent = (tick: IndexTick): LiveEventOf<"index"> =>
    of.coin.id === BITCOIN.id
      ? { type: "index", tick }
      : { type: "index", tick, coin: of.coin.id }
  const listeners = new Set<Listener>()
  let cancelPulse: (() => void) | null = null

  let mode: FeedMode = options.openFeed ? "socket" : "poll"
  let feed: Feed | null = null
  /** When the live feed last worked. */
  let feedTs = 0
  let poller: Poller | null = null
  const polled: PollStatus = {
    okTs: null,
    problem: null,
    trades: { okTs: null, problem: null },
  }
  let exchanges: ExchangeWatch | null = null
  const estimator = createIndexEstimator({ decimals: of.coin.indexDecimals })

  let following = FOLLOWING_NOTHING
  let followed: ReadonlySet<string> = new Set()
  const quotes = new Map<string, Quote>()
  const books = new Map<string, Book>()
  const tape = createTape()
  /**
   * When each contract's trades were last read, while they have to be asked for.
   * Listeners are told after every read. When the reads stop, they can tell
   * that the trades since then are not known.
   */
  const readAt = new Map<string, number>()
  let index: IndexTick[] = []
  /** Prices that came with the list of contracts, for as long as there are no better ones. */
  const listed = new Map<string, Quote>()
  let told = { ts: 0, summary: "" }

  const emit = (event: LiveEvent): void => {
    for (const listener of listeners) listener(event)
  }

  const listing = createListing({
    rest,
    clock,
    of,
    refreshEvery: (series) =>
      REFRESH_EVERY[mode][upDownOf(series) ? "window" : "hourly"],
    onRead(rows) {
      answered()
      for (const { spec, quote } of rows) listed.set(spec.ticker, quote)
      refollow()
    },
    onProblem: (problem) => (polled.problem = problem),
  })

  /** Whether a price is newer than the last one and from before the close. After that nobody can trade at it. */
  const isNews = <T extends Quote | Book>(
    news: T,
    last: T | undefined,
    isLate: (news: T, last: T) => boolean
  ): boolean =>
    followed.has(news.ticker) &&
    !(last && isLate(news, last)) &&
    news.ts < (listing.specs.get(news.ticker)?.closeTs ?? 0)

  const hasWrongDate = (next: Quote): boolean => {
    const last = quotes.get(next.ticker)
    return last !== undefined && isMisdated(last, next)
  }

  const sink: Sink = {
    quotes(some) {
      // The date came from Kalshi's side, so the other prices and the books have it too.
      if (some.some(hasWrongDate)) startOver()
      const news = some.filter((quote) =>
        isNews(quote, quotes.get(quote.ticker), isOlder)
      )
      if (news.length === 0) return
      for (const quote of news) quotes.set(quote.ticker, quote)
      emit({ type: "quotes", quotes: news })
    },
    book(book) {
      const isLate = (one: Book, last: Book): boolean => one.ts < last.ts
      if (!isNews(book, books.get(book.ticker), isLate)) return
      books.set(book.ticker, book)
      emit({ type: "book", book })
    },
    trades: (history) => tell(history),
    knownUntil: (ticker) => tape.knownUntil(ticker),
    index(tick) {
      const at = index.findLastIndex(({ source }) => source === tick.source)
      const last = index[at]
      if (last?.ts === tick.ts && last.provenTs && tick.provenTs === 0) {
        // The same reading, but nobody knows any more how old it is.
        index[at] = tick
        emit(indexEvent(tick))
        return
      }
      // Our own estimates are dated by our own clock, so that one says which is newer.
      const isEstimate = tick.source === "estimate"
      const time = isEstimate ? confirmedTs : ({ ts }: IndexTick) => ts
      if (last && time(last) >= time(tick)) return
      // They were put on Kalshi's clock while its messages had wrong dates.
      if (isEstimate && last && isMisdated(last, tick)) {
        dropEstimates()
        takeBack(last)
      }
      if (tick.source === "official") estimator.addOfficial(tick, clock.now())
      index.push(tick)
      while (index[0] && index[0].ts < tick.ts - INDEX_KEPT) index.shift()
      emit(indexEvent(tick))
    },
    change(ticker, change) {
      if (listing.change(ticker, change)) refollow()
    },
    reread: () => listing.reread(),
  }

  /** Passes on the trades that are new. `read` is the contract they were just asked for, if they were. */
  function tell({ prints, completeFrom }: TradeHistory, read?: string): void {
    const news = tape.add(prints, completeFrom)
    if (read === undefined || !followed.has(read)) {
      if (news) emit(news)
      return
    }
    const now = clock.now()
    readAt.set(read, now)
    // No news is worth an event here: it says that somebody looked and found nothing.
    const event = news ?? { type: "prints", prints: [] }
    emit({ ...event, readAt: { [read]: now } })
  }

  function answered(): void {
    polled.okTs = clock.now()
    polled.problem = null
  }

  /** Where the coin is, roughly. A window's strike is the index at its open, so the newest one will do. */
  function price(now: number): number | null {
    const last = index.at(-1)
    if (last && now - confirmedTs(last) < PRICE_FRESH) return last.value
    const windows = [...listing.specs.values()]
      .filter((spec) => spec.kind === "updown" && spec.floorStrike !== null)
      .sort((a, b) => b.openTs - a.openTs)
    return windows[0]?.floorStrike ?? null
  }

  /** Works out which contracts matter now, and tells everyone when that has changed. */
  function refollow(): void {
    const now = clock.now()
    const before = following
    following = follow(listing.specs.values(), price(now), now, before)
    const { markets } = following
    feed?.follow(markets, now)
    const isSame =
      markets.length === before.markets.length &&
      markets.every((spec, i) => spec === before.markets[i])
    if (isSame) return

    followed = new Set(markets.map(({ ticker }) => ticker))
    tape.keep(followed)
    keepOnly(readAt, followed)
    keepOnly(quotes, followed)
    keepOnly(books, followed)
    keepOnly(listed, listing.specs)
    emit({ type: "markets", markets })
    const unpriced = markets.filter(({ ticker }) => !quotes.has(ticker))
    sink.quotes(unpriced.flatMap(({ ticker }) => listed.get(ticker) ?? []))
    // Only what this hub's own series settled on teaches it where its coin's index was.
    for (const { seriesTicker, closeTs, settledAt } of markets)
      if (seriesTicker === of.series && settledAt !== null)
        estimator.addSettlement(closeTs, settledAt)
    if (!poller) return
    emit({ type: "prints", prints: [], completeFrom: unreadTrades() })
    poller.readNow()
  }

  /**
   * Fifty hourly contracts are too many to read their trades every few seconds.
   * This says that all of them are missing, or no news would pass for a quiet market.
   */
  function unreadTrades(): CompleteFrom {
    const hourly = following.markets.filter(({ kind }) => kind !== "updown")
    return Object.fromEntries(
      mode === "poll" ? hourly.map((spec) => [spec.ticker, spec.closeTs]) : []
    )
  }

  function bestPrices({ ticker, ts, bids, asks }: Book): Quote {
    const [[bid], [ask]] = [bids, asks]
    return {
      ticker,
      ts,
      bid: bid?.price ?? null,
      bidQty: bid?.qty ?? 0,
      ask: ask?.price ?? null,
      askQty: ask?.qty ?? 0,
      last: tape.lastPrice(ticker) ?? listed.get(ticker)?.last ?? null,
    }
  }

  const startPoller = (): Poller =>
    startPolling({
      rest,
      clock,
      every: pollEvery,
      markets: () => following.markets,
      knownUntil: (ticker) => tape.knownUntil(ticker),
      onBooks(some) {
        answered()
        sink.quotes(some.map(bestPrices))
        // Of the hourly contracts only the best prices are shown.
        for (const book of some)
          if (listing.specs.get(book.ticker)?.kind === "updown") sink.book(book)
      },
      onTrades(history) {
        answered()
        polled.trades = { okTs: clock.now(), problem: null }
        tell(history, history.ticker)
      },
      onProblem(what, error) {
        polled.problem = explain(error)
        if (what === "trades") polled.trades.problem = polled.problem
      },
    })

  /** Reads the public endpoints while the live feed is gone, and stops once it is back. */
  function chooseMode(now: number): void {
    if (!feed) return
    const { isLive, isRefused } = feed.status()
    if (isLive) feedTs = now
    const isGone = isRefused || now - feedTs >= PATIENCE
    const next = isLive ? "socket" : isGone ? "poll" : mode
    if (next === mode) return
    mode = next
    poller?.stop()
    poller = next === "poll" ? startPoller() : null
    // The live feed hears of every trade, and the public endpoints have not been read yet.
    readAt.clear()
    // Everyone starts over from how things stand now.
    snapshot().forEach(emit)
  }

  /**
   * Makes our own estimate while the official index has no reading that is young
   * enough for odds: it says nothing, or what it says arrives too late.
   */
  function estimateIndex(now: number): void {
    let reading = exchanges && estimator.read(now)
    if (reading?.source === "official") {
      // The estimator goes by when a reading arrived. Odds go by how old it is.
      const last = index.findLast(({ source }) => source === "official")
      if (last && quoteAge(last, now) > THRESHOLDS.maxIndexAgeMs)
        reading = estimator.estimate(now)
    }
    if (reading?.source !== "estimate") return
    const { ts, value, source, venues } = reading
    // On one line with the official readings, which carry the time of Kalshi's side.
    const gapMs = feed?.status().clockGapMs ?? null
    // Dated before the clocks were compared, it could stand in the future and block what comes after it.
    if (gapMs === null && mode === "socket") return
    const aheadMs = gapMs ?? 0
    const time = aheadMs === 0 ? { ts } : { ts: ts + aheadMs, provenTs: ts }
    sink.index({ ...time, value, source, venues })
  }

  function health(now: number): FeedHealth[] {
    const status = feed?.status() ?? null
    const why = status
      ? `${status.problem ?? "The live feed is down."} Until it works, prices are read every few seconds.`
      : (options.whyPolling ?? "Prices are read every few seconds.")
    return [
      status && mode === "socket"
        ? liveHealth(status, now, of)
        : pollHealth(polled, why, now, of),
      indexHealth(status?.index ?? null, now, of.coin),
      ...(exchanges?.health() ?? []),
    ]
  }

  function reportHealth(now: number): void {
    const feeds = health(now)
    const summary = feeds.map(({ state, note }) => state + note).join()
    if (summary === told.summary && now - told.ts < HEALTH_EVERY) return
    told = { ts: now, summary }
    emit({ type: "health", feeds })
  }

  function snapshot(): LiveEvent[] {
    const now = clock.now()
    const { markets } = following
    const taped = tape.snapshot()
    const trades: LiveEventOf<"prints"> = {
      ...taped,
      completeFrom: { ...taped.completeFrom, ...unreadTrades() },
    }
    if (readAt.size > 0) trades.readAt = Object.fromEntries(readAt)
    return [
      { type: "hello", mode, now, lifetimeMs: Number.MAX_SAFE_INTEGER },
      ...(markets.length > 0 ? [{ type: "markets", markets } as const] : []),
      ...index.map(indexEvent),
      { type: "quotes", quotes: [...quotes.values()] },
      ...Array.from(
        books.values(),
        (book) => ({ type: "book", book }) as const
      ),
      trades,
      { type: "health", feeds: health(now) },
    ]
  }

  /** The times on our prices are wrong, so everyone starts over without them. What still stands comes again. */
  function startOver(): void {
    quotes.clear()
    books.clear()
    snapshot().forEach(emit)
  }

  function dropEstimates(): void {
    index = index.filter(({ source }) => source !== "estimate")
  }

  /** Listeners keep readings of their own, and this tells them to forget our estimates. */
  const takeBack = (estimate: IndexTick): void =>
    emit(indexEvent({ ...estimate, provenTs: 0 }))

  /** The clock was set back, so the times on what we have say nothing about its age any more. */
  function clockSetBack(now: number): void {
    feedTs = now
    estimator.clockSetBack()
    const estimate = index.findLast(({ source }) => source === "estimate")
    dropEstimates()
    startOver()
    if (estimate) takeBack(estimate)
  }

  function everySecond(): void {
    const now = clock.now()
    listing.check()
    refollow()
    chooseMode(now)
    estimateIndex(now)
    reportHealth(now)
  }

  return {
    of,
    start() {
      let second = 0
      let lastNow = -Infinity
      // Contracts open and close on the second, so the second has to be noticed in time.
      const pulse = (): void => {
        const now = clock.now()
        if (now < lastNow) clockSetBack(now)
        lastNow = now
        const thisSecond = Math.floor(now / SECOND)
        if (thisSecond === second) return
        second = thisSecond
        everySecond()
      }
      cancelPulse = clock.every(PULSE, pulse)
      exchanges =
        options.watchExchanges?.({
          onQuote: (quote) => estimator.addQuote(quote),
          exchanges: exchangesFor(of.coin.pair, of.coin.exchanges),
          now: () => clock.now(),
        }) ?? null
      feedTs = clock.now()
      if (options.openFeed) feed = options.openFeed(sink)
      else poller = startPoller()
      pulse()
    },
    stop() {
      cancelPulse?.()
      listeners.clear()
      for (const source of [listing, poller, feed, exchanges]) source?.stop()
    },
    on(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    snapshot,
    book: (ticker) => feed?.book?.(ticker) ?? null,
  }
}

function keepOnly(
  map: Map<string, unknown>,
  keys: { has(key: string): boolean }
): void {
  for (const key of map.keys()) if (!keys.has(key)) map.delete(key)
}
