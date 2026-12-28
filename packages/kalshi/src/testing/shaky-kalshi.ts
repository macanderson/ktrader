/**
 * A stand-in for Kalshi's socket on a bad line, for tests. It keeps the true
 * order book of a few markets, remembers every state each book ever had, and
 * talks Kalshi's socket protocol over a line that drops, loses, repeats and
 * holds back messages. It runs on a clock that is passed in, with randomness that
 * is passed in, so a run can be repeated from its seed. Where Kalshi's
 * documentation is silent it can be told which way to behave.
 */
import { formatPriceWire, formatQtyWire } from "@ktrader/core"
import type { BookSide, Price, Qty } from "@ktrader/core"

import type { Dial, LineEvents } from "../connection"
import type { Row } from "../wire"
import type { StepClock } from "./step-clock"

/** How bad the line is. Chances are per message or per command, rates per minute. */
export interface Weather {
  /** A message to us gets lost. */
  lost: number
  /** A message to us arrives twice. */
  repeated: number
  /** A message to us is held back, so that later ones overtake it. */
  late: number
  /** The longest a message is held back. */
  lateMs: number
  /** Kalshi never carries out a command. */
  ignored: number
  /** Kalshi takes its time before a command. Later commands wait behind it. */
  stalled: number
  stallMs: number
  /** An attempt to connect is turned down. */
  refused: number
  /** The line drops. */
  cutsPerMinute: number
  /** Kalshi closes one subscription and keeps the line. */
  endsPerMinute: number
  /** When it does, it says nothing about it. */
  unsaid: number
  /** Nothing gets through for a while, not even a ping. */
  blackoutsPerMinute: number
  blackoutMs: number
}

export const FAIR_WEATHER: Weather = {
  lost: 0,
  repeated: 0,
  late: 0,
  lateMs: 0,
  ignored: 0,
  stalled: 0,
  stallMs: 0,
  refused: 0,
  cutsPerMinute: 0,
  endsPerMinute: 0,
  unsaid: 0,
  blackoutsPerMinute: 0,
  blackoutMs: 0,
}

/** What Kalshi's documentation leaves open. */
export interface Habits {
  /** What a second subscribe to a channel that is already open does. */
  again: "joins" | "opens another" | "is refused"
  /** Whether a market added to an open channel gets its order book without asking. */
  booksOnAdd: boolean
  /** Whether that book comes before the answer to the command or after it. */
  bookFirst: boolean
}

export interface ShakyOptions {
  clock: StepClock
  /** From 0 up to 1. */
  random: () => number
  tickers: readonly string[]
  weather: Weather
  habits: Habits
  /** Runs after every message that got through to us, with the market it was about. */
  onHeard?: (ticker: string | null) => void
  /** Gets one line for everything that happens, for reading a failed run. */
  note?: (line: string) => void
}

export interface TrueTrade {
  id: string
  ticker: string
  ts: number
}

interface Subscription {
  sid: number
  name: string
  seq: number
  markets: Set<string>
}

interface ServerLine {
  events: LineEvents
  isUp: boolean
  isOver: boolean
  subscriptions: Map<number, Subscription>
  lastSid: number
  /** Commands are carried out one after the other. */
  freeAt: number
  /** Messages leave in the order they were sent, unless one is held back. */
  arriveAt: number
  sentTs: number
  darkUntil: number
}

type Levels = Record<BookSide, Map<Price, Qty>>

const BOOKS = "orderbook_delta"
const TRADES = "trade"
const INDEX = "cfbenchmarks_value"
const CHANNELS = [BOOKS, "ticker", TRADES, "market_lifecycle_v2", INDEX]
const UNNUMBERED = new Set(["ticker"])
/** How long a message takes when nothing is wrong. */
const TRANSIT = 2
const PING_AFTER = 10_000
const MINUTE = 60_000

export class ShakyKalshi {
  /** Every trade that happened, oldest first. */
  readonly trades: TrueTrade[] = []
  /** How many lines were opened so far. */
  connections = 0
  weather: Weather

  private readonly clock: StepClock
  private readonly random: () => number
  private readonly tickers: readonly string[]
  private readonly habits: Habits
  private readonly onHeard: (ticker: string | null) => void
  private readonly note: ((line: string) => void) | undefined
  private readonly books = new Map<string, Levels>()
  /** Every state each book ever had, as `bookMark` has it. */
  private readonly states = new Map<string, Set<number>>()
  /** The state each book has now. */
  private readonly marks = new Map<string, number>()
  private readonly lines = new Set<ServerLine>()
  private isBusy = true
  private lastIndexTs = 0

  constructor(options: ShakyOptions) {
    this.clock = options.clock
    this.random = options.random
    this.tickers = options.tickers
    this.weather = options.weather
    this.habits = options.habits
    this.onHeard = options.onHeard ?? (() => undefined)
    this.note = options.note
    for (const ticker of this.tickers) {
      this.books.set(ticker, { bid: new Map(), ask: new Map() })
      this.states.set(ticker, new Set())
      for (let i = 0; i < 6; i++) this.changeBook(ticker)
    }
    this.live()
  }

  /** Opens a line to this exchange. */
  readonly dial: Dial = (events) => {
    const line: ServerLine = {
      events,
      isUp: false,
      isOver: false,
      subscriptions: new Map(),
      lastSid: 0,
      freeAt: 0,
      arriveAt: 0,
      sentTs: 0,
      darkUntil: 0,
    }
    this.clock.at(this.clock.now() + 1 + this.below(40), () => {
      if (line.isOver) return
      if (this.chance(this.weather.refused)) {
        const status = [401, 401, 429, 503, null][this.below(5)] ?? null
        this.note?.(`refuse the line ${status ?? "without a word"}`)
        this.end(line, status)
        return
      }
      this.connections += 1
      this.note?.(`line ${this.connections} opens`)
      line.isUp = true
      line.sentTs = this.clock.now()
      this.lines.add(line)
      events.onOpen()
    })
    return {
      send: (text) => {
        this.hear(line, text)
      },
      ping: (text) => {
        this.answerPing(line, text)
      },
      cut: () => {
        this.note?.("we hang up")
        this.end(line, null)
      },
    }
  }

  /** The book as it is now, best prices first. */
  truth(ticker: string): Record<BookSide, [Price, Qty][]> {
    const book = this.books.get(ticker)
    return {
      bid: [...(book?.bid ?? [])].sort(([a], [b]) => b - a),
      ask: [...(book?.ask ?? [])].sort(([a], [b]) => a - b),
    }
  }

  /** Whether the book looks like this now. Takes what `bookMark` makes of it. */
  has(ticker: string, mark: number): boolean {
    return this.marks.get(ticker) === mark
  }

  /** Whether the book ever looked like this. */
  had(ticker: string, mark: number): boolean {
    return this.states.get(ticker)?.has(mark) ?? false
  }

  /** The line stops making trouble. What is already held back still arrives. */
  calm(): void {
    this.note?.("the weather clears")
    this.weather = FAIR_WEATHER
  }

  /** Nothing changes any more: no order, no trade. */
  rest(): void {
    this.note?.("the exchange rests")
    this.isBusy = false
  }

  // What happens by itself

  private live(): void {
    const now = this.clock.now()
    if (this.isBusy) {
      const ticker = this.pick(this.tickers) ?? ""
      if (this.chance(0.15)) this.trade(ticker)
      else this.changeBook(ticker)
    }
    if (now - this.lastIndexTs >= 1_000) {
      this.lastIndexTs = now
      this.sendIndex()
    }
    const { cutsPerMinute, endsPerMinute, blackoutsPerMinute, blackoutMs } =
      this.weather
    const step = this.isBusy ? 5 + this.below(120) : 1_000
    for (const line of this.lines) {
      if (now - line.sentTs >= PING_AFTER) {
        line.sentTs = now
        if (now >= line.darkUntil) line.events.onPing()
      }
      if (this.chance((blackoutsPerMinute * step) / MINUTE)) {
        line.darkUntil = now + this.below(blackoutMs)
        this.note?.(`nothing gets through until ${line.darkUntil}`)
      }
      if (this.chance((endsPerMinute * step) / MINUTE)) this.endChannel(line)
      if (this.chance((cutsPerMinute * step) / MINUTE)) {
        this.note?.("the line drops")
        this.end(line, null)
      }
    }
    this.clock.at(now + step, () => {
      this.live()
    })
  }

  private changeBook(ticker: string): void {
    const book = this.books.get(ticker)
    if (!book) return
    const side: BookSide = this.chance(0.5) ? "bid" : "ask"
    // Bids stay below the offers, so the true book is never crossed.
    const price = (side === "bid" ? 44 : 51) * 100 + this.below(6) * 100
    const before = book[side].get(price) ?? 0
    const takes = before > 0 && this.chance(0.5)
    const part = this.chance(0.5)
      ? before
      : (1 + this.below(before / 100)) * 100
    const delta = takes ? -Math.min(before, part) : (1 + this.below(40)) * 100
    if (before + delta > 0) book[side].set(price, before + delta)
    else book[side].delete(price)
    const mark =
      (this.marks.get(ticker) ?? 0) -
      levelMark(side, price, before) +
      levelMark(side, price, before + delta)
    this.marks.set(ticker, mark)
    this.states.get(ticker)?.add(mark)
    this.publish(BOOKS, ticker, "orderbook_delta", {
      market_ticker: ticker,
      price_dollars: formatPriceWire(price),
      delta_fp: formatQtyWire(delta),
      side: side === "bid" ? "yes" : "no",
      ts_ms: this.clock.now(),
    })
  }

  private trade(ticker: string): void {
    const ts = this.clock.now()
    const id = `trade-${this.trades.length + 1}`
    this.trades.push({ id, ticker, ts })
    this.publish(TRADES, ticker, "trade", {
      trade_id: id,
      market_ticker: ticker,
      ts_ms: ts,
      yes_price_dollars: formatPriceWire(5_000),
      count_fp: formatQtyWire(100),
      taker_outcome_side: "yes",
    })
  }

  private sendIndex(): void {
    const ts = this.clock.now()
    this.publish(INDEX, null, INDEX, {
      index_id: "BRTI",
      received_at: new Date(ts).toISOString(),
      data: JSON.stringify({
        type: "value",
        id: "BRTI",
        time: ts,
        value: "60000.00",
      }),
    })
  }

  private endChannel(line: ServerLine): void {
    const subscription = this.pick([...line.subscriptions.values()])
    if (!subscription) return
    const { sid } = subscription
    line.subscriptions.delete(sid)
    if (this.chance(this.weather.unsaid)) {
      this.note?.(`Kalshi closes subscription ${sid} without a word`)
      return
    }
    this.note?.(`Kalshi closes subscription ${sid}`)
    const msg = { code: 25, msg: "Subscription buffer overflow" }
    this.send(line, { type: "error", sid, msg })
    if (this.chance(0.5))
      this.confirm(line, subscription, undefined, "unsubscribed")
  }

  // The line

  private end(line: ServerLine, refusal: number | null): void {
    if (line.isOver) return
    line.isOver = true
    line.isUp = false
    this.lines.delete(line)
    // Like a real socket, it says so a moment later.
    this.clock.at(this.clock.now(), () => {
      line.events.onClose(refusal)
    })
  }

  private hear(line: ServerLine, text: string): void {
    if (!line.isUp) return
    const now = this.clock.now()
    const { ignored, stalled, stallMs } = this.weather
    if (this.chance(ignored)) {
      this.note?.(`never carried out: ${text}`)
      return
    }
    if (this.chance(stalled))
      line.freeAt = Math.max(line.freeAt, now) + this.below(stallMs)
    line.freeAt = Math.max(line.freeAt, now + TRANSIT)
    this.clock.at(line.freeAt, () => {
      if (!line.isUp) return
      this.note?.(`carry out ${text}`)
      this.obey(line, JSON.parse(text) as Row)
    })
  }

  /** An answer to a ping never overtakes a message that was sent before it. */
  private answerPing(line: ServerLine, text: string): void {
    const now = this.clock.now()
    if (!line.isUp || now < line.darkUntil) return
    line.arriveAt = Math.max(line.arriveAt, now + 2 * TRANSIT)
    this.clock.at(line.arriveAt, () => {
      if (line.isUp) line.events.onPong(text)
    })
  }

  private send(line: ServerLine, message: Row): void {
    if (!line.isUp) return
    const now = this.clock.now()
    const text = JSON.stringify({ ...message, sending_ts_ms: now })
    line.sentTs = now
    const { lost, repeated, late, lateMs } = this.weather
    if (now < line.darkUntil || this.chance(lost)) {
      this.note?.(`lost: ${text}`)
      return
    }
    line.arriveAt = Math.max(line.arriveAt, now + TRANSIT)
    const isLate = this.chance(late)
    const at = line.arriveAt + (isLate ? 1 + this.below(lateMs) : 0)
    const about = (message.msg as Row | undefined)?.market_ticker
    const hear = (how: string): void => {
      if (!line.isUp) return
      this.note?.(`hear ${how} ${text}`)
      line.events.onMessage(text)
      this.onHeard(typeof about === "string" ? about : null)
    }
    this.clock.at(at, () => {
      hear(isLate ? "late" : "")
    })
    if (this.chance(repeated))
      this.clock.at(at + this.below(lateMs + 1), () => {
        hear("again")
      })
  }

  // The protocol

  private obey(line: ServerLine, command: Row): void {
    const code = this.carryOut(line, command)
    if (code === null) return
    const msg = { code, msg: `Error ${code}` }
    this.send(line, { id: command.id, type: "error", msg })
  }

  /** Returns the error code when it cannot. */
  private carryOut(line: ServerLine, command: Row): number | null {
    const { id, cmd } = command
    const params = (command.params ?? {}) as Row
    const tickers = (params.market_tickers ?? []) as string[]
    if (!tickers.every((ticker) => this.books.has(ticker))) return 16
    if (cmd === "subscribe") {
      const [name] = params.channels as string[]
      if (name === undefined || !CHANNELS.includes(name)) return 8
      if (name === BOOKS && tickers.length === 0) return 2
      const running = [...line.subscriptions.values()].find(
        (subscription) => subscription.name === name
      )
      if (running && this.habits.again === "is refused") return 6
      if (running && this.habits.again === "joins") {
        for (const ticker of tickers) running.markets.add(ticker)
        this.confirm(line, running, id, "ok")
        return null
      }
      const sid = ++line.lastSid
      const subscription = { sid, name, seq: 0, markets: new Set(tickers) }
      line.subscriptions.set(sid, subscription)
      this.send(line, { id, type: "subscribed", msg: { channel: name, sid } })
      if (name === BOOKS) this.sendBooks(line, subscription, tickers)
      return null
    }

    const sids = (params.sids ?? []) as number[]
    const subscription = line.subscriptions.get(sids[0] ?? 0)
    if (!subscription) return 7
    if (cmd === "unsubscribe") {
      line.subscriptions.delete(subscription.sid)
      this.confirm(line, subscription, id, "unsubscribed")
      return null
    }
    const { markets, name } = subscription
    switch (params.action) {
      case "get_snapshot":
        if (name !== BOOKS) return 13
        if (tickers.length === 0) return 14
        // Also for markets that are not on the list. Kalshi does not say what it does then.
        this.sendBooks(line, subscription, tickers, id)
        return null
      case "add_markets": {
        for (const ticker of tickers) markets.add(ticker)
        const sendsBooks = name === BOOKS && this.habits.booksOnAdd
        if (sendsBooks && this.habits.bookFirst)
          this.sendBooks(line, subscription, tickers)
        this.confirm(line, subscription, id, "ok")
        if (sendsBooks && !this.habits.bookFirst)
          this.sendBooks(line, subscription, tickers)
        return null
      }
      case "delete_markets":
        if (!tickers.every((ticker) => markets.has(ticker))) return 11
        for (const ticker of tickers) markets.delete(ticker)
        this.confirm(line, subscription, id, "ok")
        return null
      default:
        return 5
    }
  }

  private confirm(
    line: ServerLine,
    subscription: Subscription,
    id: unknown,
    type: string
  ): void {
    subscription.seq += 1
    const { sid, seq, markets } = subscription
    this.send(line, {
      id,
      sid,
      seq,
      type,
      msg: { market_tickers: [...markets] },
    })
  }

  private sendBooks(
    line: ServerLine,
    subscription: Subscription,
    tickers: string[],
    id?: unknown
  ): void {
    for (const ticker of tickers) {
      const book = this.books.get(ticker)
      if (!book) continue
      const side = (name: BookSide): string[][] =>
        [...book[name]].map(([price, qty]) => [
          formatPriceWire(price),
          formatQtyWire(qty),
        ])
      const [yes, no] = [side("bid"), side("ask")]
      subscription.seq += 1
      this.send(line, {
        id,
        type: "orderbook_snapshot",
        sid: subscription.sid,
        seq: subscription.seq,
        msg: {
          market_ticker: ticker,
          // Kalshi leaves an empty side out.
          ...(yes.length > 0 && { yes_dollars_fp: yes }),
          ...(no.length > 0 && { no_dollars_fp: no }),
        },
      })
    }
  }

  /** Sends a message to every subscription of a channel that covers this market. */
  private publish(
    name: string,
    ticker: string | null,
    type: string,
    msg: Row
  ): void {
    for (const line of this.lines)
      for (const subscription of line.subscriptions.values()) {
        if (subscription.name !== name) continue
        if (ticker !== null && !subscription.markets.has(ticker)) continue
        const { sid } = subscription
        if (UNNUMBERED.has(name)) this.send(line, { type, sid, msg })
        else this.send(line, { type, sid, seq: ++subscription.seq, msg })
      }
  }

  private chance(p: number): boolean {
    return p > 0 && this.random() < p
  }

  private below(n: number): number {
    return Math.floor(this.random() * n)
  }

  private pick<T>(items: readonly T[]): T | undefined {
    return items[this.below(items.length)]
  }
}

/**
 * A number that stands for a book: two books with the same levels get the same
 * one, in whatever order the levels come, and two different books all but never do.
 */
export function bookMark(
  bids: Iterable<readonly [Price, Qty]>,
  asks: Iterable<readonly [Price, Qty]>
): number {
  let mark = 0
  for (const [price, qty] of bids) mark += levelMark("bid", price, qty)
  for (const [price, qty] of asks) mark += levelMark("ask", price, qty)
  return mark
}

/** One level's share of the mark. An empty level adds nothing. */
function levelMark(side: BookSide, price: Price, qty: Qty): number {
  if (qty === 0) return 0
  const level = side === "bid" ? price : price + 20_011
  let a = Math.imul(level, 0x9e3779b1) ^ Math.imul(qty, 0x85ebca6b)
  a = Math.imul(a ^ (a >>> 15), 0x2c1b3c6d)
  let b = Math.imul(qty, 0xc2b2ae35) ^ Math.imul(level, 0x27d4eb2f)
  b = Math.imul(b ^ (b >>> 13), 0x165667b1)
  // Small enough that the sum over a whole book is still an exact number.
  return ((a ^ (a >>> 12)) >>> 0) * 0x8000 + ((b ^ (b >>> 16)) & 0x7fff)
}
