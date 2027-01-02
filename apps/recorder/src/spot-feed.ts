/**
 * The best prices of every coin on Kraken and Bitstamp, one connection for each
 * coin on each exchange. Gemini, Crypto.com and Bullish are never
 * connected to: every exchange is checked against `sources.ts` before its
 * socket is opened.
 */
import { bitstampSpot } from "@ktrader/feeds/exchanges/bitstamp"
import type { Exchange } from "@ktrader/feeds/exchanges/exchange"
import { krakenSpot } from "@ktrader/feeds/exchanges/kraken"
import { openSocket } from "@ktrader/feeds/exchanges/socket"
import type {
  LiveSocket,
  SocketConstructor,
} from "@ktrader/feeds/exchanges/socket"

import { BITSTAMP_PAIRS, KRAKEN_SYMBOLS, SPOT_STREAM } from "./families"
import type { Coin } from "./families"
import { SECOND } from "./format"
import type { GapCause, Line } from "./format"
import { Gaps } from "./gaps"
import { restartGapId } from "./journal"
import { checkVenue } from "./sources"

/** A price that did not change is written again this often, so a reader knows it was still the best one. */
const REPEAT_EVERY = SECOND

export interface SpotFeedOptions {
  coins: readonly Coin[]
  write: (stream: string, line: Line) => void
  now: () => number
  /** The platform's own WebSocket unless given. */
  WebSocket?: SocketConstructor
  /** The exchanges to watch for a coin. Kraken and Bitstamp unless given. */
  exchanges?: (coin: Coin) => Exchange[]
}

interface Watched {
  key: string
  venue: string
  coin: string
  exchange: Exchange
  socket: LiveSocket | null
  /** The last prices heard, and when they were last written. */
  quote: {
    ts: number
    tsUs: number
    bid: number
    ask: number
    last: number | null
  } | null
  writtenTs: number
  seenTs: number | null
  halted: string | null
  /** The state in the last `halt` line, which can be behind `halted`. */
  writtenHalt: string | null
}

const defaultExchanges = (coin: Coin): Exchange[] => [
  krakenSpot(KRAKEN_SYMBOLS[coin]),
  bitstampSpot(BITSTAMP_PAIRS[coin]),
]

export class SpotFeed {
  private readonly gaps: Gaps
  private readonly watched: Watched[]
  private paused = false

  constructor(private readonly options: SpotFeedOptions) {
    this.gaps = new Gaps(SPOT_STREAM, (line) => {
      options.write(SPOT_STREAM, line)
    })
    const exchanges = options.exchanges ?? defaultExchanges
    this.watched = options.coins.flatMap((coin) =>
      exchanges(coin).map((exchange) => {
        // Throws for an exchange this project may not use, before anything is connected.
        const venue = checkVenue(exchange.id, exchange.url)
        return {
          key: `${venue}:${coin}`,
          venue,
          coin,
          exchange,
          socket: null,
          quote: null,
          writtenTs: -Infinity,
          seenTs: null,
          halted: null,
          writtenHalt: null,
        }
      })
    )
  }

  start(lastSeenTs: number | null): void {
    const now = this.options.now()
    for (const one of this.watched) {
      const id = restartGapId(lastSeenTs, one.key)
      this.gaps.begin(one.key, "restart", lastSeenTs, now, id)
      one.socket = this.open(one)
    }
  }

  stop(): void {
    for (const one of this.watched) {
      one.socket?.stop()
      one.socket = null
    }
  }

  pause(cause: GapCause): void {
    if (this.paused) return
    this.paused = true
    const now = this.options.now()
    for (const { key } of this.watched) this.gaps.begin(key, cause, now, now)
  }

  unpause(): void {
    if (!this.paused) return
    this.paused = false
    // A halt that began meanwhile was not written. Say it now, so the missing prices are explained.
    const now = this.options.now()
    for (const one of this.watched)
      if (one.halted !== null) this.writeHalt(one, now)
  }

  /** The top of a new file: the gaps that are still open. */
  startHour(): void {
    this.gaps.carry(this.options.now())
  }

  /** When each exchange's prices for each coin last arrived, by "exchange:coin". */
  status(): Record<string, number | null> {
    return Object.fromEntries(
      this.watched.map(({ key, seenTs }) => [key, seenTs])
    )
  }

  /** How many things are held in memory, for the memory check. */
  get held(): number {
    return this.watched.length + this.gaps.size
  }

  private open(one: Watched): LiveSocket {
    const { exchange } = one
    const socket = openSocket({
      url: exchange.url,
      subscribe: exchange.subscribe,
      silenceMs: exchange.silenceMs,
      WebSocket: this.options.WebSocket ?? globalThis.WebSocket,
      onMessage: (message) => {
        this.onMessage(one, message, socket)
      },
      onDown: () => {
        const now = this.options.now()
        this.gaps.begin(one.key, "lost connection", one.seenTs, now)
        one.quote = null
        one.halted = null
      },
    })
    return socket
  }

  private onMessage(one: Watched, message: unknown, socket: LiveSocket): void {
    const now = this.options.now()
    const event = one.exchange.read(message)
    switch (event?.kind) {
      case "book":
        // While an exchange is not matching orders its prices are frozen.
        if (one.halted !== null) break
        {
          const before = one.quote
          const last = event.last ?? before?.last ?? null
          const { ts, tsUs, bid, ask } = event
          one.quote = { ts, tsUs, bid, ask, last }
          // Bitstamp repeats its book several times a second. Only a change is news.
          const changed =
            before?.bid !== bid || before.ask !== ask || before.last !== last
          this.record(one, now, changed)
        }
        return
      case "trade":
        if (!one.quote) break
        // A trade says nothing about how fresh the best prices are, so their time stays.
        one.quote = { ...one.quote, last: event.price }
        this.record(one, now, true, { tradeTs: event.ts, tradeUs: event.tsUs })
        return
      case "status":
        if (event.halted === one.halted && event.halted === one.writtenHalt)
          break
        one.halted = event.halted
        if (event.halted !== null) one.quote = null
        if (!this.paused) this.writeHalt(one, now)
        break
      case "restart":
        socket.restart(event.reason)
        return
      case undefined:
    }
    // Anything at all, a heartbeat too, shows that the last prices still stand.
    this.record(one, now, false)
  }

  private writeHalt(one: Watched, now: number): void {
    one.writtenHalt = one.halted
    this.options.write(SPOT_STREAM, {
      t: "halt",
      ts: null,
      seenTs: now,
      venue: one.venue,
      coin: one.coin,
      halted: one.halted,
    })
  }

  private record(
    one: Watched,
    now: number,
    changed: boolean,
    trade?: { tradeTs: number; tradeUs: number }
  ): void {
    const { quote } = one
    if (!quote || this.paused) return
    if (!changed && now - one.writtenTs < REPEAT_EVERY) return
    one.writtenTs = one.seenTs = now
    // The halt ended while the connection was lost or recording was paused.
    if (one.writtenHalt !== null) this.writeHalt(one, now)
    this.gaps.end(one.key, now)
    this.options.write(SPOT_STREAM, {
      t: "spot",
      ts: quote.ts,
      tsUs: quote.tsUs,
      seenTs: now,
      venue: one.venue,
      coin: one.coin,
      bid: quote.bid,
      ask: quote.ask,
      last: quote.last,
      ...trade,
    })
  }
}
