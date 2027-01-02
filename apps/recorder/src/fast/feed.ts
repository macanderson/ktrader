/**
 * Bitcoin's best prices with sizes, and every trade, from the sources that may move before Kalshi.
 * One connection for each. Built like `spot-feed.ts`, for sources that send a whole order book.
 * Runs only in the process of `fast/main.ts`, never in the one that records Kalshi.
 */
import { coinbaseFuture, coinbaseSpot } from "@ktrader/feeds/exchanges/coinbase"
import type { DeepEvent, DeepExchange } from "@ktrader/feeds/exchanges/coinbase"
import { openSocket } from "@ktrader/feeds/exchanges/socket"
import type {
  LiveSocket,
  SocketConstructor,
} from "@ktrader/feeds/exchanges/socket"

import { SECOND } from "../format"
import type { GapCause, Line } from "../format"
import { Gaps } from "../gaps"
import { restartGapId } from "../journal"
import { checkVenue } from "../sources"

export const FAST_STREAM = "FAST"
const COIN = "BTC"
/**
 * A message this old when it is read waited here, so its time of arrival is wrong. The connection
 * is ended, and what waited is lost in a gap. Shorter waits show in `seenTs` minus `ts`.
 */
export const TOO_LATE = 5 * SECOND
/** A price that did not change is written again this often, so a reader knows it was still the best one. */
const REPEAT_EVERY = SECOND

/** The perpetual-style Bitcoin future of Coinbase Derivatives, 0.01 BTC each. It is listed until December 2030. */
const FUTURE = "BIP-20DEC30-CDE"

export const fastExchanges = (): DeepExchange[] => [
  coinbaseSpot("BTC-USD"),
  coinbaseFuture(FUTURE),
]

export interface FastFeedOptions {
  write: (line: Line) => void
  now: () => number
  exchanges?: DeepExchange[]
  WebSocket?: SocketConstructor
}

type Quote = Extract<DeepEvent, { kind: "quote" }>

interface Watched {
  key: string
  venue: string
  exchange: DeepExchange
  read: (message: unknown) => DeepEvent[]
  socket: LiveSocket | null
  quote: Quote | null
  writtenTs: number
  /** When a price or a trade was last written. */
  seenTs: number | null
}

export class FastFeed {
  /** Messages since the start, those without news too. */
  messages = 0
  private readonly gaps: Gaps
  private readonly watched: Watched[]

  constructor(private readonly options: FastFeedOptions) {
    this.gaps = new Gaps(FAST_STREAM, options.write)
    this.watched = (options.exchanges ?? fastExchanges()).map((exchange) => {
      const venue = checkVenue(exchange.id, exchange.url)
      return {
        key: `${venue}:${COIN}`,
        venue,
        exchange,
        read: exchange.reader(),
        socket: null,
        quote: null,
        writtenTs: -Infinity,
        seenTs: null,
      }
    })
  }

  start(lastSeenTs: number | null): void {
    const now = this.options.now()
    for (const one of this.watched) {
      const id = restartGapId(lastSeenTs, one.key)
      this.gaps.begin(one.key, "restart", lastSeenTs, now, id)
      this.open(one)
    }
  }

  stop(): void {
    for (const one of this.watched) {
      one.socket?.stop()
      one.socket = null
      one.quote = null
    }
  }

  /** Hangs up, so that a flood ends at the exchange and not in our memory. */
  pause(cause: GapCause): void {
    const now = this.options.now()
    this.stop()
    for (const { key } of this.watched) this.gaps.begin(key, cause, now, now)
  }

  unpause(): void {
    for (const one of this.watched) if (!one.socket) this.open(one)
  }

  /** The top of a new file: the gaps that are still open. */
  startHour(): void {
    this.gaps.carry(this.options.now())
  }

  /** When each source last gave something to write, by "exchange:coin". */
  status(): Record<string, number | null> {
    return Object.fromEntries(
      this.watched.map(({ key, seenTs }) => [key, seenTs])
    )
  }

  private open(one: Watched): void {
    const { exchange } = one
    one.read = exchange.reader()
    const socket = openSocket({
      url: exchange.url,
      subscribe: exchange.subscribe,
      silenceMs: exchange.silenceMs,
      WebSocket: this.options.WebSocket ?? globalThis.WebSocket,
      onMessage: (message) => {
        this.messages += 1
        this.onMessage(one, message, socket)
      },
      onDown: () => {
        const now = this.options.now()
        this.gaps.begin(one.key, "lost connection", one.seenTs, now)
        one.quote = null
        one.read = exchange.reader()
      },
    })
    one.socket = socket
  }

  private onMessage(one: Watched, message: unknown, socket: LiveSocket): void {
    const now = this.options.now()
    for (const event of one.read(message)) {
      const sent =
        event.kind === "quote" || event.kind === "trade"
          ? (event.sentTs ?? event.ts)
          : null
      if (sent !== null && now - sent > TOO_LATE) {
        socket.restart("Its messages are read too late.")
        return
      }
      switch (event.kind) {
        case "quote": {
          const before = one.quote
          one.quote = event
          if (
            before?.bid !== event.bid ||
            before.ask !== event.ask ||
            before.bidQty !== event.bidQty ||
            before.askQty !== event.askQty
          )
            this.writeQuote(one, event, now)
          break
        }
        case "trade": {
          const { ts, tsUs, sentTs, sentUs, id, price, qty, taker } = event
          const { venue } = one
          one.seenTs = now
          this.options.write({
            t: "print",
            ts,
            tsUs,
            seenTs: now,
            sentTs,
            sentUs,
            venue,
            coin: COIN,
            id,
            price,
            qty,
            taker,
          })
          break
        }
        case "missed":
          // The book goes on, so the gap ends where it is noticed.
          if (this.gaps.begin(one.key, "sequence gap", one.seenTs, now))
            if (one.quote) this.gaps.end(one.key, now)
          break
        case "restart":
          socket.restart(event.reason)
          return
      }
    }
    // Anything at all, a heartbeat too, shows that the last prices still stand.
    if (one.quote && now - one.writtenTs >= REPEAT_EVERY)
      this.writeQuote(one, one.quote, now)
  }

  private writeQuote(one: Watched, quote: Quote, now: number): void {
    const { ts, tsUs, sentTs, sentUs, bid, bidQty, ask, askQty } = quote
    one.writtenTs = one.seenTs = now
    this.gaps.end(one.key, now)
    this.options.write({
      t: "quote",
      ts,
      tsUs,
      seenTs: now,
      sentTs,
      sentUs,
      venue: one.venue,
      coin: COIN,
      bid,
      bidQty,
      ask,
      askQty,
    })
  }
}
