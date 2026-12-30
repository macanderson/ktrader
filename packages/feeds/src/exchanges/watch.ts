/** Watches the best prices of one coin on every exchange we may use, and says how each connection is doing. */
import type { FeedHealth } from "@ktrader/core"

import { median } from "../median"
import { bitstamp, bitstampSpot } from "./bitstamp"
import type { Exchange, VenueQuote } from "./exchange"
import { kraken, krakenSpot } from "./kraken"
import { openSocket, type SocketConstructor } from "./socket"

/**
 * The only exchanges this project may take prices from. Coinbase, Gemini,
 * Crypto.com and Bullish are missing on purpose: see "Price sources" in AGENTS.md.
 */
export const EXCHANGES: readonly Exchange[] = [kraken, bitstamp]

/**
 * The same exchanges for the dollar pair of a coin, named by its symbol: "ETH".
 * Both list the pair of every coin that is followed today. `only` names the
 * exchanges to use when one of them does not list a coin. None for null: what
 * has no such pair (`Coin.pair`) has no price here but its index.
 */
export function exchangesFor(
  symbol: string | null,
  only?: readonly string[]
): readonly Exchange[] {
  if (symbol === null) return []
  const all =
    symbol === "BTC"
      ? EXCHANGES
      : [
          krakenSpot(`${symbol}/USD`),
          bitstampSpot(`${symbol.toLowerCase()}usd`),
        ]
  return only ? all.filter(({ id }) => only.includes(id)) : all
}

export interface WatchOptions {
  /** Called for every change of a best price and for every trade. */
  onQuote(quote: VenueQuote): void
  /** The exchanges to watch: `exchangesFor` a coin. Bitcoin's pair on each unless given. */
  exchanges?: readonly Exchange[]
  /** The platform's own WebSocket unless given. */
  WebSocket?: SocketConstructor
  /** Dates every price: `VenueQuote.seenTs`. The device's clock unless given. */
  now?: () => number
}

export interface ExchangeWatch {
  health(): FeedHealth[]
  stop(): void
}

export function watchExchanges(options: WatchOptions): ExchangeWatch {
  const watched = (options.exchanges ?? EXCHANGES).map((exchange) =>
    watchOne(exchange, options)
  )
  return {
    health: () => watched.map((one) => one.health()),
    stop() {
      for (const one of watched) one.stop()
    },
  }
}

/** Prices older than this, or arriving this late, are called delayed. */
const OLD_MS = 10_000
const LATE_MS = 2_000
/** A delay below zero means our own clock runs behind the exchange's. */
const SLOW_CLOCK_MS = -1_000
const DELAYS_KEPT = 50

function watchOne(exchange: Exchange, options: WatchOptions) {
  const { now = Date.now } = options
  let quote: VenueQuote | null = null
  let last: number | null = null
  let halted: string | null = null
  let problem: string | null = null
  let lastTs: number | null = null
  let delays: number[] = []

  const socket = openSocket({
    url: exchange.url,
    subscribe: exchange.subscribe,
    silenceMs: exchange.silenceMs,
    WebSocket: options.WebSocket ?? globalThis.WebSocket,
    now,
    onMessage(message) {
      lastTs = now()
      const event = exchange.read(message)
      if (!event) return
      switch (event.kind) {
        case "book":
          if (halted !== null) return
          last = event.last ?? last
          quote = {
            venue: exchange.id,
            ts: event.ts,
            seenTs: lastTs,
            bid: event.bid,
            ask: event.ask,
            last,
          }
          problem = null
          delays = [...delays.slice(1 - DELAYS_KEPT), lastTs - event.ts]
          options.onQuote(quote)
          return
        case "trade":
          last = event.price
          // A trade says nothing about how fresh the best prices are, so their times stay.
          if (quote) {
            quote = { ...quote, last }
            options.onQuote(quote)
          }
          return
        case "status":
          halted = event.halted
          if (halted !== null) quote = null
          return
        case "restart":
          socket.restart(event.reason)
      }
    },
    onDown(reason) {
      quote = null
      last = null
      halted = null
      delays = []
      problem = reason
    },
  })

  function health(): FeedHealth {
    const delayMs = quote ? median(delays) : null
    const feed = { id: exchange.id, label: exchange.label, lastTs, delayMs }
    if (halted !== null)
      return {
        ...feed,
        state: "down",
        note: `${exchange.label} is not matching orders right now (${halted.replaceAll("_", " ")}).`,
      }
    if (problem !== null)
      return { ...feed, state: "down", note: `${problem} Trying again.` }
    if (!quote || delayMs === null)
      return { ...feed, state: "connecting", note: null }
    const age = now() - quote.seenTs
    if (age > OLD_MS)
      return {
        ...feed,
        state: "delayed",
        note: `No new price for ${Math.round(age / 1_000)} seconds.`,
      }
    if (delayMs > LATE_MS)
      return {
        ...feed,
        state: "delayed",
        note: `Prices arrive ${(delayMs / 1_000).toFixed(1)} seconds late, or this device's clock is fast.`,
      }
    return {
      ...feed,
      state: "live",
      note:
        delayMs < SLOW_CLOCK_MS
          ? `This device's clock is about ${(-delayMs / 1_000).toFixed(1)} seconds slow.`
          : null,
    }
  }

  return { health, stop: () => socket.stop() }
}
