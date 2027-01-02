/**
 * Turns a finished hour into the file that is stored: compressed, counted and
 * with a checksum. The file is written under a temporary name and then renamed,
 * so a stored name never holds half an hour. Nothing is held in memory but one
 * piece of the file at a time.
 */
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, open, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"
import { Transform, Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createGunzip, createGzip } from "node:zlib"

import { parseQty } from "@ktrader/core"

import { dayAt, HOUR, hourStart, readLine, SECOND, tickerOf } from "./format"
import type { GapCause, Line } from "./format"
import { restartGapId } from "./journal"

export interface GapStat {
  id: string
  /** When the gap was noticed. */
  seenTs: number
  cause: GapCause
  /** Null when nothing before the gap is known. */
  fromTs: number | null
  /** Null when the gap was still open at the end of the file. */
  toTs: number | null
  scope?: string
}

/** What an hour holds, counted when it was closed. No prices. */
export interface HourStats {
  lines: number
  /** Lines by kind. */
  counts: Record<string, number>
  /** When the first and the last line arrived. */
  firstTs: number | null
  lastTs: number | null
  /** False when the file has no `end` line: the hour stops short. */
  ended: boolean
  gaps: GapStat[]
  /** Markets with an order book in this file. */
  markets: string[]
  /** Trades by market and by the UTC day Kalshi stamped: how many, and contracts in hundredths. */
  trades: Record<string, Record<string, [count: number, qty: number]>>
  /** Results that were announced, by market. */
  results: Record<string, string>
  /** Seconds that have a reading of the official index, by coin. */
  indexSeconds: Record<string, number>
  /** By "exchange:coin": lines, and the longest time without one. */
  spot: Record<string, { lines: number; longestQuietMs: number }>
  /** How far the recorder's clock was off at worst. Left out of a file without `clock` lines: then nobody knows. */
  clock?: ClockStat
}

/** Over the `clock` lines of an hour. */
export interface ClockStat {
  /** The offset that was furthest from zero, with its sign, and the largest error. Null when it was never known. */
  worstOffsetUs: number | null
  worstErrorUs: number | null
  /** Lines that gave no offset. */
  unknown: number
  /** How often somebody set the clock. */
  steps: number
}

/** Counts an hour line by line. */
export function hourCounter(hour: string) {
  const start = hourStart(hour)
  const stats: HourStats = {
    lines: 0,
    counts: {},
    firstTs: null,
    lastTs: null,
    ended: false,
    gaps: [],
    markets: [],
    trades: {},
    results: {},
    indexSeconds: {},
    spot: {},
  }
  const markets = new Set<string>()
  const tradeIds = new Set<string>()
  const seconds = new Map<string, Set<number>>()
  const gaps = new Map<string, GapStat>()
  const spotSeen = new Map<string, number>()

  const count = (kind: string): void => {
    stats.lines += 1
    stats.counts[kind] = (stats.counts[kind] ?? 0) + 1
  }

  function addTrade(line: Extract<Line, { t: "trade" }>): void {
    const ticker = tickerOf(line.msg)
    const id = line.msg.trade_id
    if (ticker === null) return
    // The same trade twice is still one trade.
    if (typeof id === "string") {
      if (tradeIds.has(id)) return
      tradeIds.add(id)
    }
    let qty = 0
    try {
      qty = parseQty(String(line.msg.count_fp))
    } catch {
      // Counted as a trade of unknown size. The nightly check will show the difference.
    }
    const byDay = (stats.trades[ticker] ??= {})
    const total = (byDay[dayAt(line.ts ?? line.seenTs)] ??= [0, 0])
    total[0] += 1
    total[1] += qty
  }

  function addSpot(key: string, seenTs: number): void {
    const entry = (stats.spot[key] ??= { lines: 0, longestQuietMs: 0 })
    const quiet = seenTs - (spotSeen.get(key) ?? start)
    entry.lines += 1
    entry.longestQuietMs = Math.max(entry.longestQuietMs, quiet)
    spotSeen.set(key, seenTs)
  }

  function addClock({
    offsetUs,
    errorUs,
    stepUs,
  }: Extract<Line, { t: "clock" }>): void {
    const clock = (stats.clock ??= {
      worstOffsetUs: null,
      worstErrorUs: null,
      unknown: 0,
      steps: 0,
    })
    if (stepUs !== null && stepUs !== 0) clock.steps += 1
    if (offsetUs === null || errorUs === null) {
      clock.unknown += 1
      return
    }
    if (Math.abs(offsetUs) >= Math.abs(clock.worstOffsetUs ?? 0))
      clock.worstOffsetUs = offsetUs
    clock.worstErrorUs = Math.max(clock.worstErrorUs ?? 0, errorUs)
  }

  return {
    add(text: string): void {
      // Nearly every line is a change to an order book, and those only need counting.
      if (text.startsWith('{"t":"delta"')) {
        count("delta")
        return
      }
      let line: Line
      try {
        line = readLine(text)
      } catch {
        // One damaged line must not cost the hour. It is kept as it is and counted.
        count("unreadable")
        return
      }
      count(line.t)
      stats.firstTs ??= line.seenTs
      stats.lastTs = line.seenTs
      switch (line.t) {
        case "snapshot": {
          const ticker = tickerOf(line.msg)
          if (ticker !== null) markets.add(ticker)
          return
        }
        case "follow":
          markets.add(line.ticker)
          return
        case "trade":
          addTrade(line)
          return
        case "market": {
          const { event_type, market_ticker, result } = line.msg
          if (
            event_type === "determined" &&
            typeof market_ticker === "string" &&
            typeof result === "string"
          )
            stats.results[market_ticker] = result
          return
        }
        case "index": {
          const second = Math.floor((line.ts ?? line.seenTs) / SECOND)
          const seen = seconds.get(line.coin) ?? new Set<number>()
          seconds.set(line.coin, seen.add(second))
          return
        }
        case "spot":
        case "quote":
          addSpot(`${line.venue}:${line.coin}`, line.seenTs)
          return
        case "gap": {
          const { id, seenTs, cause, fromTs, scope } = line
          if (gaps.has(id)) return
          // A new run knows nothing of the gaps the run before had open and never
          // ends them. From here on its own gap covers them. A joined hour has
          // `restart` gaps with other ids, and there the other gaps go on.
          if (fromTs !== null && id === restartGapId(fromTs, scope))
            for (const gap of gaps.values())
              if (scope === undefined || gap.scope === scope)
                gap.toTs ??= seenTs
          gaps.set(id, {
            id,
            seenTs,
            cause,
            fromTs,
            toTs: null,
            ...(scope !== undefined && { scope }),
          })
          return
        }
        case "resume": {
          const gap = gaps.get(line.id)
          if (gap) gap.toTs = line.toTs
          return
        }
        case "end":
          stats.ended = true
          return
        case "unfollow":
          // The market's gaps end with it, and no `resume` line says so.
          for (const gap of gaps.values())
            if (gap.scope === line.ticker) gap.toTs ??= line.seenTs
          return
        case "clock":
          addClock(line)
          return
        case "header":
        case "delta":
        case "halt":
        case "print":
        case "stop":
      }
    },
    done(): HourStats {
      stats.gaps = [...gaps.values()]
      stats.markets = [...markets].sort()
      for (const [coin, seen] of seconds) stats.indexSeconds[coin] = seen.size
      // The time from the last line to the end of the hour is quiet too.
      const end = Math.min(start + HOUR, stats.lastTs ?? start + HOUR)
      for (const [key, seenTs] of spotSeen) {
        const entry = stats.spot[key]
        if (entry)
          entry.longestQuietMs = Math.max(entry.longestQuietMs, end - seenTs)
      }
      return stats
    },
  }
}

/** Hands every whole line of a text stream to `onLine` and passes the bytes on unchanged. */
export function lineTap(onLine: (line: string) => void): Transform {
  let rest = ""
  const decoder = new TextDecoder()
  const feed = (text: string): void => {
    const lines = (rest + text).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) if (line !== "") onLine(line)
  }
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        feed(decoder.decode(chunk, { stream: true }))
        done(null, chunk)
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)))
      }
    },
    flush(done) {
      // A last line without a line break is half a line. A closed hour has none.
      done()
    },
  })
}

export interface Packed {
  /** Size and SHA-256 of the compressed file. */
  bytes: number
  sha256: string
  stats: HourStats
}

/** Compresses the plain file `source` into `target` and counts what is in it. */
export async function packHour(
  source: string,
  target: string,
  hour: string
): Promise<Packed> {
  const counter = hourCounter(hour)
  const hash = createHash("sha256")
  let bytes = 0
  const measure = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk)
      bytes += chunk.length
      done(null, chunk)
    },
  })
  const temporary = `${target}.tmp`
  await mkdir(dirname(target), { recursive: true })
  try {
    await pipeline(
      createReadStream(source),
      lineTap((line) => {
        counter.add(line)
      }),
      createGzip(),
      measure,
      createWriteStream(temporary)
    )
    const handle = await open(temporary, "r")
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  return { bytes, sha256: hash.digest("hex"), stats: counter.done() }
}

/** Counts what is in a file that `packHour` made. Throws when the file is damaged. */
export async function countHour(
  path: string,
  hour: string
): Promise<HourStats> {
  const counter = hourCounter(hour)
  await pipeline(
    createReadStream(path),
    createGunzip(),
    lineTap((line) => {
      counter.add(line)
    }),
    new Writable({
      write(_chunk, _encoding, done) {
        done()
      },
    })
  )
  return counter.done()
}
