/** What one exchange's public feed can tell us, in the same words for each of them. */
export type ExchangeEvent =
  /** The best prices right now. `last` is present when the same message carries it. */
  | {
      kind: "book"
      ts: number
      /** The exchange's microseconds after `ts`, 0 to 999, as far as it says them. */
      tsUs: number
      bid: number
      ask: number
      last: number | null
    }
  | { kind: "trade"; ts: number; tsUs: number; price: number }
  /** While an exchange is not matching orders its prices are frozen. Null means trading normally. */
  | { kind: "status"; halted: string | null }
  /** It refused what we asked for, or wants us to connect again. */
  | { kind: "restart"; reason: string }

/** Everything that differs between two exchanges. Adding one means writing one of these. */
export interface Exchange {
  id: string
  label: string
  url: string
  /** Sent after every connection. */
  subscribe: readonly string[]
  /** A connection that says nothing for this long is dead, whatever the browser thinks. */
  silenceMs: number
  /** Null for messages that carry nothing we use. */
  read(message: unknown): ExchangeEvent | null
}

/** One exchange's price of a coin in dollars. */
export interface VenueQuote {
  venue: string
  /** When the exchange says these prices were current, and when they reached us. */
  ts: number
  seenTs: number
  bid: number
  ask: number
  /** Price of the latest trade. Null until this connection has seen one. */
  last: number | null
}
