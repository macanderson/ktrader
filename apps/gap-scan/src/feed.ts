/**
 * The books from Kalshi, message by message and in order, over one connection of its own. Nothing
 * is thrown together or repeated as `KalshiSocket` does for a page: a gap can be over within a
 * tenth of a second. All books share the connection, so "Kalshi was heard" holds for every leg.
 */
import {
  asRow,
  optional,
  readLevels,
  readNumber,
  readPrice,
  readQty,
  readSide,
  readText,
  type Frame,
} from "@ktrader/kalshi/wire"
import type { Levels } from "@ktrader/core/flow/orderbook"
import type { Price, Qty } from "@ktrader/core"
import { Connection, type ConnectionOptions } from "@ktrader/kalshi/connection"
import { marketChangeFrom } from "@ktrader/kalshi/normalize"

const BOOKS = "orderbook_delta"
const NEWS = "market_lifecycle_v2"
/** Kalshi is asked for a sign of life when nothing was proven for this long. */
const PING_AFTER_MS = 300
const DOLLAR_PRICE: Price = 10_000

export interface FeedEvents {
  onBook: (ticker: string, bids: Levels, asks: Levels) => void
  onChange: (
    ticker: string,
    side: "bid" | "ask",
    price: Price,
    delta: Qty,
    ts: number | null
  ) => void
  /** Messages went missing: no book can be trusted until it has come again. */
  onBreak: () => void
  onPause: (ticker: string, isPaused: boolean) => void
  /** The contract stops trading at this moment, which can be earlier than its list says. */
  onEnd: (ticker: string, closeTs: number) => void
  /** A contract ended, and this is what YES pays. */
  onPaid: (ticker: string, yes: Price) => void
}

/** Hands on one message of the books. */
export function readBook(
  { type, msg }: Pick<Frame, "type" | "msg">,
  events: Pick<FeedEvents, "onBook" | "onChange">
): void {
  const row = asRow(msg, type)
  const ticker = readText(row, "market_ticker")
  if (type === "orderbook_snapshot") {
    events.onBook(
      ticker,
      readLevels(row, "yes_dollars_fp"),
      readLevels(row, "no_dollars_fp")
    )
    return
  }
  events.onChange(
    ticker,
    readSide(row, "side") === "yes" ? "bid" : "ask",
    readPrice(row, "price_dollars"),
    readQty(row, "delta_fp"),
    optional(readNumber, row, "ts_ms")
  )
}

export class Feed {
  private readonly connection: Connection
  messages = 0

  constructor(
    options: Omit<ConnectionOptions, "channels">,
    private readonly events: FeedEvents
  ) {
    this.connection = new Connection({
      ...options,
      channels: [
        {
          name: BOOKS,
          byMarket: true,
          // Both sides on the YES scale.
          params: { use_yes_price: true },
          onMessage: (frame) => {
            this.messages++
            readBook(frame, events)
          },
          onBreak: () => {
            events.onBreak()
            // The channel itself can be fine: then only the books are asked for again.
            this.connection.refresh(BOOKS, this.wanted)
          },
        },
        {
          name: NEWS,
          onMessage: (frame) => {
            this.onNews(frame)
          },
        },
      ],
    })
  }

  private wanted: readonly string[] = []

  start(): void {
    this.connection.start()
  }

  stop(): void {
    this.connection.stop()
  }

  want(tickers: readonly string[]): void {
    this.wanted = tickers
    this.connection.want(BOOKS, tickers)
  }

  /** Asks for whole copies of these books. */
  refresh(tickers: readonly string[]): void {
    this.connection.refresh(BOOKS, tickers)
  }

  /** Up to this moment nothing can have happened that we do not know. Null before anything was heard. */
  get provenTs(): number | null {
    return this.connection.isOpen ? this.connection.asOfTs : null
  }

  get delayMs(): number | null {
    return this.connection.delayMs
  }

  get problem(): string | null {
    return this.connection.problem ?? this.connection.refusal(BOOKS)
  }

  /** Call it several times a second. */
  tick(now: number): void {
    if (!this.connection.isOpen) return
    const { asOfTs } = this.connection
    if (asOfTs === null || now - asOfTs > PING_AFTER_MS) this.connection.ping()
  }

  private onNews({ type, msg }: Frame): void {
    if (type !== NEWS) return
    const row = asRow(msg, type)
    // The news of every market passes here. Only these kinds matter.
    const what = row.event_type
    if (
      what !== "activated" &&
      what !== "deactivated" &&
      what !== "close_date_updated" &&
      what !== "determined"
    )
      return
    const news = marketChangeFrom(row)
    if (news === null) return
    const { ticker, change } = news
    if (what === "close_date_updated") {
      if (change.closeTs !== undefined)
        this.events.onEnd(ticker, change.closeTs)
      return
    }
    if (what !== "determined") {
      this.events.onPause(ticker, what === "deactivated")
      return
    }
    const { result = null, payout } = change
    if (payout !== undefined) this.events.onPaid(ticker, payout)
    else if (result !== null)
      this.events.onPaid(ticker, result === "yes" ? DOLLAR_PRICE : 0)
  }
}
