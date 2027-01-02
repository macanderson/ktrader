/**
 * A made-up hour of Kalshi's live feed for the parity tests, in the two forms in which it exists:
 * messages on a bot's line, and rows of the lake as `apps/lake/sql` makes them from the tape.
 * Both record the same messages, and a hole or a lost line at the same moments.
 */
import { LiveBook } from "@ktrader/core/flow/orderbook"
import type { MarketEvent } from "@ktrader/core/variables/events"

import type { LakeRow } from "./lake-events"

export type Channel =
  "orderbook_delta" | "trade" | "cfbenchmarks_value" | "market_lifecycle_v2"

/**
 * A message about a market or an event itself, as Kalshi's documentation has it. It goes through the line as it is: no
 * event of the variables holds all that is in it.
 */
export interface News {
  type: "news"
  kind: "market_lifecycle_v2" | "event_fee_update"
  msg: Record<string, unknown>
  seenTs: number
  /** When Kalshi sent it. Just before it arrived, unless told otherwise. */
  sentTs?: number
}

export type Step =
  /** A message as Kalshi sends it. `seq` counts within its channel, and a lost message leaves a hole. */
  | {
      at: number
      type: "message"
      channel: Channel
      kind: string
      seq: number
      msg: Record<string, unknown>
      sentTs: number
      /** Only the tape has it: it asks for every book once an hour. */
      isOwn?: boolean
    }
  /** Kalshi confirms every channel. */
  | { at: number; type: "subscribed" }
  | { at: number; type: "connected" }
  | { at: number; type: "disconnected" }

export interface Holes {
  /** The first message of the channel from then on is lost. */
  lost?: { channel: Channel; at: number }[]
  /** The line is down from the first up to the second. */
  down?: [number, number]
  /** The tape asks for all books, and nothing was missed. */
  askedAt?: number
}

/** How long Kalshi takes to confirm the channels and to send the books that were asked for. */
const ANSWER = 300

const dollars = (price: number): string => (price / 10_000).toFixed(4)
const contracts = (qty: number): string => (qty / 100).toFixed(2)

/** What the made-up events look like on the line. The events have to be sorted by arrival. */
export function linesOf(
  events: readonly (MarketEvent | News)[],
  from: number,
  { lost = [], down, askedAt }: Holes = {}
): Step[] {
  const steps: Step[] = []
  /** The books as the exchange has them, whatever was lost on the way. */
  const books = new Map<string, LiveBook>()
  const seqs = new Map<Channel, number>()
  const waiting = [...lost]
  /** Books that are owed, and from when. */
  let owed: { at: number; isOwn?: boolean }[] = [{ at: from + ANSWER }]
  let isDown = false
  let answersAt = from + ANSWER
  let isSubscribed = false
  let isAsked = false

  const seqOf = (channel: Channel): number => {
    const seq = (seqs.get(channel) ?? 0) + 1
    seqs.set(channel, seq)
    return seq
  }
  const wholeBooks = (at: number, isOwn?: boolean): void => {
    for (const [ticker, book] of books) {
      const { bids, asks } = book.read(at)
      const levels = (some: typeof bids): [string, string][] =>
        some.map(({ price, qty }) => [dollars(price), contracts(qty)])
      steps.push({
        at,
        type: "message",
        channel: "orderbook_delta",
        kind: "orderbook_snapshot",
        // A number of its own would leave a hole on the bot's line.
        seq: isOwn ? 0 : seqOf("orderbook_delta"),
        msg: {
          market_ticker: ticker,
          yes_dollars_fp: levels(bids),
          no_dollars_fp: levels(asks),
        },
        sentTs: at,
        isOwn,
      })
    }
  }
  /** What is due before the next event arrives. */
  const catchUp = (now: number): void => {
    if (down && !isDown && now >= down[0] && now < down[1]) {
      isDown = true
      isSubscribed = false
      owed = []
      steps.push({ at: down[0], type: "disconnected" })
    }
    if (down && isDown && now >= down[1]) {
      isDown = false
      seqs.clear()
      steps.push({ at: down[1], type: "connected" })
      answersAt = down[1] + ANSWER
      owed = [{ at: answersAt }]
    }
    if (!isDown && !isSubscribed && now >= answersAt) {
      isSubscribed = true
      steps.push({ at: answersAt, type: "subscribed" })
    }
    if (askedAt !== undefined && !isAsked && now >= askedAt) {
      isAsked = true
      owed.push({ at: askedAt, isOwn: true })
    }
    for (const { at, isOwn } of owed.filter(({ at }) => now >= at))
      wholeBooks(at, isOwn)
    owed = owed.filter(({ at }) => now < at)
  }

  steps.push({ at: from, type: "connected" })
  for (const event of events) {
    const at = event.seenTs
    catchUp(at)
    const send = (
      channel: Channel,
      kind: string,
      msg: Record<string, unknown>,
      sentTs = at - 5
    ): void => {
      if (isDown || !isSubscribed) return
      const seq = seqOf(channel)
      const hole = waiting.findIndex(
        (one) => one.channel === channel && at >= one.at
      )
      if (hole >= 0) {
        waiting.splice(hole, 1)
        // Whoever finds the hole asks for the books again.
        if (channel === "orderbook_delta") owed.push({ at: at + 2_000 })
        return
      }
      steps.push({
        at,
        type: "message",
        channel,
        kind,
        seq,
        msg,
        sentTs,
      })
    }
    switch (event.type) {
      case "book":
        books.set(
          event.ticker,
          new LiveBook(event.ticker, event.bids, event.asks, at)
        )
        break
      case "change":
        books
          .get(event.ticker)
          ?.change(event.side, event.price, event.delta, event.ts)
        send("orderbook_delta", "orderbook_delta", {
          market_ticker: event.ticker,
          price_dollars: dollars(event.price),
          delta_fp: contracts(event.delta),
          side: event.side === "bid" ? "yes" : "no",
          ts_ms: event.ts,
        })
        break
      case "print":
        send("trade", "trade", {
          trade_id: event.print.id,
          market_ticker: event.print.ticker,
          yes_price_dollars: dollars(event.print.price),
          count_fp: contracts(event.print.qty),
          taker_outcome_side: event.print.taker,
          is_block_trade: event.print.block,
          ts_ms: event.print.ts,
        })
        break
      case "index":
        send("cfbenchmarks_value", "cfbenchmarks_value", {
          index_id: event.index,
          received_at: event.ts + 3,
          data: JSON.stringify({ time: event.ts, value: String(event.value) }),
        })
        break
      case "news":
        send("market_lifecycle_v2", event.kind, event.msg, event.sentTs)
        break
      // No line carries a market's own facts or a minute in this form.
      case "facts":
      case "minute":
      case "gap":
      case "complete":
      case "end":
        break
    }
  }
  return steps
}

/** ClickHouse writes a decimal without the zeros at its end. */
const decimal = (text: unknown): string => String(Number(text))

const STREAM_OF: Record<Channel, string> = {
  orderbook_delta: "books-07",
  trade: "trades",
  cfbenchmarks_value: "index",
  market_lifecycle_v2: "life",
}

/** The streams that these messages make: news is not in every made-up hour. */
const streamsOf = (steps: readonly Step[]): string[] => {
  const hasNews = steps.some(
    (step) => step.type === "message" && step.channel === "market_lifecycle_v2"
  )
  return Object.values(STREAM_OF).filter((one) => one !== "life" || hasNews)
}

/** As `rowsOf` counts them: within the millisecond, in the order of arrival. */
const recvNs = (at: number, line: number): string =>
  `${at}${String(line % 1_000_000).padStart(6, "0")}`

/**
 * The raw files that the tape has of it, by name: what the lake's own SQL turns into rows (`lake/made-up`). Every
 * second line of a real one is empty, too. The recorder keeps a message first and then notes that one before it is missing.
 */
export function tapeOf(steps: readonly Step[]): Map<string, string> {
  const files = new Map<string, string>()
  const names = new Map<string, string>()
  const last = new Map<Channel, number>()
  const streams = streamsOf(steps)
  let line = 0
  const write = (stream: string, at: number, frame: unknown): void => {
    line += 1
    const [date, hour] = new Date(steps[0]?.at ?? 0).toISOString().split(/[T:]/)
    // A file's name is the time of its first line.
    const name =
      names.get(stream) ??
      `tape/v1/node=a/date=${date}/hour=${hour}/stream=${stream}/${recvNs(at, line)}.tsv`
    names.set(stream, name)
    files.set(
      name,
      `${files.get(name) ?? ""}${recvNs(at, line)}\t${JSON.stringify(frame)}\n\n`
    )
  }
  for (const step of steps) {
    const { at } = step
    if (step.type !== "message") {
      last.clear()
      for (const stream of streams)
        write(
          stream,
          at,
          step.type === "subscribed"
            ? { type: "subscribed", id: 1, msg: { channel: stream, sid: 1 } }
            : { type: "tape", event: step.type }
        )
      continue
    }
    const { channel, kind, seq, msg, sentTs, isOwn } = step
    const stream = STREAM_OF[channel]
    write(stream, at, { type: kind, sid: 1, seq, sending_ts_ms: sentTs, msg })
    if (isOwn) continue
    if (seq > (last.get(channel) ?? 0) + 1)
      write(stream, at, { type: "tape", event: "gap", sid: 1, seq })
    last.set(channel, seq)
  }
  return files
}

/** The rows that the lake has of it. */
export function rowsOf(steps: readonly Step[]): LakeRow[] {
  const rows: LakeRow[] = []
  let line = 0
  const row = (
    table: string,
    stream: string,
    at: number,
    own: Record<string, unknown>
  ): void => {
    line += 1
    rows.push({
      table,
      recv_ns: recvNs(at, line),
      node: "a",
      src_key: `tape/v1/node=a/stream=${stream}/1.tsv.zst`,
      src_line: line,
      ts_ms: "0",
      sent_ms: "0",
      extra: "{}",
      ...own,
    })
  }
  const note = (stream: string, at: number, event: string, seq?: number) =>
    row("notes", stream, at, {
      ...{ event, stream },
      body: JSON.stringify({ type: "tape", event, sid: 1, seq }),
    })
  const streams = streamsOf(steps)
  const last = new Map<Channel, number>()
  for (const step of steps) {
    const { at } = step
    if (step.type !== "message") {
      last.clear()
      for (const stream of streams) note(stream, at, step.type)
      continue
    }
    const { channel, kind, seq, msg, sentTs, isOwn } = step
    const stream = STREAM_OF[channel]
    const common = {
      sent_ms: String(sentTs),
      ts_ms: String(Number(msg.ts_ms ?? 0)),
    }
    const ticker = msg.market_ticker
    if (kind === "orderbook_snapshot") {
      const levels = (field: string) =>
        (msg[field] as [string, string][]).map(([price, qty]) => ({
          price: decimal(price),
          qty: decimal(qty),
        }))
      row("book_full", stream, at, {
        ...common,
        ticker,
        yes: levels("yes_dollars_fp"),
        no: levels("no_dollars_fp"),
      })
    } else if (kind === "orderbook_delta")
      row("book_changes", stream, at, {
        ...common,
        ticker,
        side: msg.side,
        price: decimal(msg.price_dollars),
        delta: decimal(msg.delta_fp),
      })
    else if (kind === "trade")
      row("trades", stream, at, {
        ...common,
        ticker,
        trade_id: msg.trade_id,
        yes_price: decimal(msg.yes_price_dollars),
        qty: decimal(msg.count_fp),
        taker_outcome_side: msg.taker_outcome_side,
        is_block: msg.is_block_trade,
      })
    else if (channel === "market_lifecycle_v2")
      row("life", stream, at, {
        ...common,
        ticker: ticker ?? "",
        event_ticker: msg.event_ticker ?? "",
        body: JSON.stringify({
          ...{ type: kind, sid: 1, seq, sending_ts_ms: sentTs, msg },
        }),
      })
    else
      row("index_1s", stream, at, {
        ...common,
        ts_ms: String(msg.received_at),
        index_id: msg.index_id,
        body: JSON.stringify({ type: kind, msg, sending_ts_ms: sentTs }),
      })
    if (isOwn) continue
    // The recorder keeps the message first and then notes that one before it is missing.
    if (seq > (last.get(channel) ?? 0) + 1) note(stream, at, "gap", seq)
    last.set(channel, seq)
  }
  return rows
}
