/**
 * Coinbase's public sockets for the recorder: best prices with their sizes, and every trade.
 *
 * Two sources. Spot comes from Coinbase Exchange, whose `level2_batch` (every 50 ms) and `matches`
 * need no key: https://docs.cdp.coinbase.com/exchange/websocket-feed/channels
 * The perpetual-style future of Coinbase Derivatives comes from Advanced Trade (`level2`,
 * `market_trades`, no key): https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/websocket/websocket-channels
 *
 * A source keeps an order book, so each connection needs a reader of its own.
 */
import { get, list, num, text, time } from "../json"

export type DeepEvent =
  | {
      kind: "quote"
      /** When the exchange says it happened, and when it sent the message. Null when it did not say. */
      ts: number | null
      sentTs: number | null
      bid: number
      bidQty: number
      ask: number
      askQty: number
    }
  | {
      kind: "trade"
      ts: number | null
      sentTs: number | null
      id: string
      price: number
      qty: number
      /** Who crossed the spread. Coinbase itself names the maker's side. */
      taker: "buy" | "sell" | null
    }
  /** Trades are missing before this message. The book is whole. */
  | { kind: "missed" }
  | { kind: "restart"; reason: string }

export interface DeepExchange {
  id: string
  url: string
  subscribe: readonly string[]
  silenceMs: number
  /** A reader for one connection. */
  reader(): (message: unknown) => DeepEvent[]
}

/** More price levels than this on one side is no order book of Bitcoin. About 30,000 are usual. */
export const MOST_LEVELS = 250_000

class Side {
  private readonly levels = new Map<number, number>()
  private found: number | null = null
  /** The best price was taken away, so `found` has to be looked for among all levels. */
  private lost = false

  constructor(private readonly better: (a: number, b: number) => boolean) {}

  get size(): number {
    return this.levels.size
  }

  /** The best price. Null when the side is empty. */
  get best(): number | null {
    if (this.lost) {
      this.lost = false
      this.found = null
      for (const level of this.levels.keys())
        if (this.found === null || this.better(level, this.found))
          this.found = level
    }
    return this.found
  }

  get bestQty(): number {
    return this.best === null ? 0 : (this.levels.get(this.best) ?? 0)
  }

  /**
   * Looks for no new best price: a jump takes hundreds of levels away in one message, and a look
   * through the book for each would hold up the messages behind it just when their time matters.
   */
  set(price: number, qty: number): void {
    if (qty <= 0) {
      this.levels.delete(price)
      if (price === this.found) this.lost = true
      return
    }
    this.levels.set(price, qty)
    // While the best price is lost, whoever asks for it next looks at this level too.
    if (!this.lost && (this.found === null || this.better(price, this.found)))
      this.found = price
  }
}

class Book {
  readonly bids = new Side((a, b) => a > b)
  readonly asks = new Side((a, b) => a < b)

  /** False when the change cannot be read. */
  set(side: "bids" | "asks" | null, price: unknown, qty: unknown): boolean {
    const at = num(price)
    const size = num(qty)
    if (side === null || at === null || size === null) return false
    this[side].set(at, size)
    return true
  }

  /** The best prices. Nothing while a side is empty or the book is crossed, as in an auction. */
  top(ts: number | null, sentTs: number | null): DeepEvent[] {
    const { bids, asks } = this
    if (bids.size > MOST_LEVELS || asks.size > MOST_LEVELS)
      return [{ kind: "restart", reason: "The order book grew too large." }]
    if (bids.best === null || asks.best === null || bids.best >= asks.best)
      return []
    return [
      {
        kind: "quote",
        ts,
        sentTs,
        bid: bids.best,
        bidQty: bids.bestQty,
        ask: asks.best,
        askQty: asks.bestQty,
      },
    ]
  }
}

const UNREADABLE: DeepEvent = {
  kind: "restart",
  reason: "A change of the order book could not be read.",
}

/** The maker's side, turned into the taker's. */
function takerOf(maker: unknown): "buy" | "sell" | null {
  const side = text(maker)?.toLowerCase()
  return side === "buy" ? "sell" : side === "sell" ? "buy" : null
}

function tradeOf(trade: unknown, sentTs: number | null): DeepEvent[] {
  const price = num(get(trade, "price"))
  const qty = num(get(trade, "size"))
  const id = get(trade, "trade_id")
  if (price === null || qty === null) return []
  if (typeof id !== "string" && typeof id !== "number") return []
  return [
    {
      kind: "trade",
      ts: time(get(trade, "time")),
      sentTs,
      id: String(id),
      price,
      qty,
      taker: takerOf(get(trade, "side")),
    },
  ]
}

/** One pair on Coinbase Exchange, such as "BTC-USD". */
export const coinbaseSpot = (product: string): DeepExchange => ({
  id: "coinbase",
  url: "wss://ws-feed.exchange.coinbase.com",
  subscribe: [
    JSON.stringify({
      type: "subscribe",
      product_ids: [product],
      channels: ["level2_batch", "matches", "heartbeat"],
    }),
  ],
  // The heartbeat comes every second.
  silenceMs: 10_000,
  reader() {
    let book: Book | null = null
    let lastTrade: number | null = null
    return (message) => {
      const type = get(message, "type")
      if (type === "error")
        return [
          {
            kind: "restart",
            reason: `Coinbase refused: ${text(get(message, "message")) ?? "no reason given"}`,
          },
        ]
      if (get(message, "product_id") !== product) return []
      const ts = time(get(message, "time"))
      switch (type) {
        case "snapshot": {
          book = new Book()
          for (const side of ["bids", "asks"] as const)
            for (const level of list(get(message, side))) {
              const [price, qty] = list(level)
              if (!book.set(side, price, qty)) return [UNREADABLE]
            }
          return book.top(ts, null)
        }
        case "l2update": {
          if (!book) return []
          for (const change of list(get(message, "changes"))) {
            const [word, price, qty] = list(change)
            const side =
              word === "buy" ? "bids" : word === "sell" ? "asks" : null
            if (!book.set(side, price, qty)) return [UNREADABLE]
          }
          return book.top(ts, null)
        }
        // The newest trade from before the subscription. Only its number is of use.
        case "last_match":
          lastTrade = num(get(message, "trade_id"))
          return []
        case "match": {
          // Trades of a pair are numbered without holes.
          const id = num(get(message, "trade_id"))
          const missed = id !== null && lastTrade !== null && id > lastTrade + 1
          if (id !== null) lastTrade = Math.max(lastTrade ?? id, id)
          return [
            ...(missed ? [{ kind: "missed" } as const] : []),
            ...tradeOf(message, null),
          ]
        }
        default:
          return []
      }
    }
  },
})

/** One future of Coinbase Derivatives, such as "BIP-20DEC30-CDE", over Advanced Trade. */
export const coinbaseFuture = (product: string): DeepExchange => ({
  id: "coinbase-derivatives",
  url: "wss://advanced-trade-ws.coinbase.com",
  subscribe: [
    ...["level2", "market_trades"].map((channel) =>
      JSON.stringify({ type: "subscribe", product_ids: [product], channel })
    ),
    JSON.stringify({ type: "subscribe", channel: "heartbeats" }),
  ],
  silenceMs: 10_000,
  reader() {
    let book: Book | null = null
    let lastSeq: number | null = null
    return (message) => {
      if (get(message, "type") === "error")
        return [
          {
            kind: "restart",
            reason: `Coinbase refused: ${text(get(message, "message")) ?? "no reason given"}`,
          },
        ]
      // Every message of a connection has the next number, whatever its channel.
      const seq = num(get(message, "sequence_num"))
      if (seq !== null) {
        if (lastSeq !== null && seq > lastSeq + 1)
          return [{ kind: "restart", reason: "Messages are missing." }]
        lastSeq = seq
      }
      const sentTs = time(get(message, "timestamp"))
      const events = list(get(message, "events"))
      const found: DeepEvent[] = []
      if (get(message, "channel") === "market_trades") {
        // The snapshot holds trades from before the subscription.
        for (const event of events)
          if (get(event, "type") === "update")
            for (const trade of list(get(event, "trades")))
              if (get(trade, "product_id") === product)
                found.push(...tradeOf(trade, sentTs))
        return found
      }
      if (get(message, "channel") !== "l2_data") return []
      for (const event of events) {
        if (get(event, "product_id") !== product) continue
        const isWhole = get(event, "type") === "snapshot"
        if (isWhole) book = new Book()
        if (!book) continue
        let ts: number | null = null
        for (const update of list(get(event, "updates"))) {
          const word = get(update, "side")
          const side =
            word === "bid" ? "bids" : word === "offer" ? "asks" : null
          if (
            !book.set(
              side,
              get(update, "price_level"),
              get(update, "new_quantity")
            )
          )
            return [UNREADABLE]
          const at = time(get(update, "event_time"))
          if (at !== null && !isWhole) ts = Math.max(ts ?? at, at)
        }
        found.push(...book.top(ts, sentTs))
      }
      return found
    }
  },
})
