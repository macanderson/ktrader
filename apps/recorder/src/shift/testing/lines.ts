/** Recorded lines written by hand, for tests of the parts, the join and the packer. */
import type { GapCause, Line } from "../../format"
import { readLine } from "../../format"
import { bookAt } from "../../replay"

type Levels = [price: string, qty: string][]

const text = (line: Line): string => JSON.stringify(line)

const fromKalshi = (seenTs: number, seq: number | null) => ({
  ts: seenTs - 5,
  seenTs,
  sentTs: seenTs - 3,
  seq,
})

/** A whole book as Kalshi sends it: YES prices on both sides. */
export const snapshot = (
  seenTs: number,
  ticker: string,
  yes: Levels,
  no: Levels,
  seq: number | null = 1,
  src: "kalshi" | "checkpoint" = "kalshi"
): string =>
  text({
    t: "snapshot",
    ...fromKalshi(seenTs, seq),
    msg: { market_ticker: ticker, yes_dollars_fp: yes, no_dollars_fp: no },
    src,
  })

export const delta = (
  seenTs: number,
  ticker: string,
  side: "yes" | "no",
  price: string,
  change: string,
  seq = 2
): string =>
  text({
    t: "delta",
    ...fromKalshi(seenTs, seq),
    msg: {
      market_ticker: ticker,
      price_dollars: price,
      delta_fp: change,
      side,
    },
  })

export const trade = (seenTs: number, ticker: string, id: string): string =>
  text({
    t: "trade",
    ...fromKalshi(seenTs, null),
    msg: {
      trade_id: id,
      market_ticker: ticker,
      yes_price_dollars: "0.5000",
      count_fp: "1.00",
    },
  })

export const news = (seenTs: number, ticker: string, event: string): string =>
  text({
    t: "market",
    ...fromKalshi(seenTs, null),
    msg: { market_ticker: ticker, event_type: event },
    type: "market_lifecycle_v2",
  })

/** A reading of the official index that Kalshi stamped at `ts`. */
export const reading = (
  seenTs: number,
  coin: string,
  ts: number,
  value: number
): string =>
  text({
    t: "index",
    ts,
    seenTs,
    sentTs: seenTs - 1,
    seq: null,
    msg: { value },
    coin,
  })

export const quote = (
  seenTs: number,
  venue: string,
  coin: string,
  bid: number
): string =>
  text({
    t: "spot",
    ts: seenTs - 4,
    seenTs,
    venue,
    coin,
    bid,
    ask: bid + 1,
    last: null,
  })

export const halt = (
  seenTs: number,
  venue: string,
  coin: string,
  halted: string | null
): string => text({ t: "halt", ts: null, seenTs, venue, coin, halted })

export const follow = (seenTs: number, ticker: string): string =>
  text({ t: "follow", ts: null, seenTs, ticker, openTs: null, closeTs: null })

export const unfollow = (seenTs: number, ticker: string): string =>
  text({ t: "unfollow", ts: null, seenTs, ticker })

export const gap = (
  seenTs: number,
  id: string,
  cause: GapCause,
  fromTs: number | null,
  scope?: string,
  carried?: true
): string =>
  text({
    t: "gap",
    ts: null,
    seenTs,
    id,
    cause,
    fromTs,
    ...(scope !== undefined && { scope }),
    ...(carried && { carried }),
  })

export const resume = (seenTs: number, id: string): string =>
  text({ t: "resume", ts: null, seenTs, id, toTs: seenTs })

export const read = (lines: readonly string[]): Line[] => lines.map(readLine)

/** The best bid of a market in a file at a moment, as "0.4800 x 63.00". Null when the book is not known. */
export async function bidAt(
  lines: readonly string[],
  ticker: string,
  seenTs: number
): Promise<string | null> {
  const book = await bookAt(read(lines), ticker, seenTs)
  if (!book) return null
  const [best] = book.bids
  return best ? `${best.price} x ${best.qty}` : "empty"
}

/** A file's lines in a few words each, without the header and the `end` line: easy to compare. */
export function brief(lines: readonly string[], from: number): string[] {
  return read(lines).flatMap((line) => {
    const at = line.seenTs - from
    switch (line.t) {
      case "header":
      case "end":
      case "quote":
      case "print":
        return []
      case "snapshot":
        return `${at} book ${String(line.msg.market_ticker)} ${line.src}${line.shift === undefined ? "" : ` ${line.shift}`}`
      case "delta":
        return `${at} change ${String(line.msg.market_ticker)} ${String(line.msg.delta_fp)}`
      case "trade":
        return `${at} trade ${String(line.msg.trade_id)}`
      case "market":
        return `${at} news ${String(line.msg.event_type)}`
      case "index":
        return `${at} index ${line.coin} ${String(line.msg.value)}`
      case "spot":
        return `${at} quote ${line.venue}:${line.coin} ${line.bid}`
      case "halt":
        return `${at} halt ${line.venue}:${line.coin} ${line.halted ?? "over"}`
      case "follow":
      case "unfollow":
        return `${at} ${line.t} ${line.ticker}`
      case "gap":
        return `${at} gap ${line.scope ?? "all"} ${line.cause} from ${line.fromTs === null ? "unknown" : line.fromTs - from}${line.carried ? " carried" : ""}`
      case "resume":
        return `${at} resume`
      case "stop":
        return `${at} stop`
      case "clock":
        return `${at} clock ${line.offsetUs ?? "unknown"}`
    }
  })
}
