/**
 * Which markets to record. New ones are followed as they open and closed ones
 * are dropped, for every family alike and without guessing at tickers: what
 * Kalshi lists and what it announces is all that counts.
 *
 * Two sources. The news channel names a new market the moment it exists. The
 * list of a family's markets, read over REST, says when each one opens and
 * closes, and finds what the news did not announce.
 */
import { optional, readText, readTime } from "@ktrader/kalshi/wire"
import type { Row } from "@ktrader/kalshi/wire"

import type { Followed } from "./contracts"
import { familyOf, hasLonger, recordedFrom } from "./families"
import { DAY, MINUTE, SECOND } from "./format"
import type { Raw } from "./format"

/** A market is recorded from this long before it opens (`recordedFrom`) until this long after it closed. */
export const LEAD = 2 * MINUTE
export const TAIL = 2 * MINUTE
/** Kalshi's list can be this old, so a market that was just announced may not be in it yet. */
const LIST_AGE = MINUTE
/**
 * A market that was announced, but never listed and never given a closing time,
 * is forgotten after this long. Long enough to outlast a day without the list,
 * short enough that nothing piles up.
 */
export const UNLISTED_FOR = DAY

/** One market as Kalshi lists it. */
export interface Listed extends Followed {
  /** The result is known. */
  ended: boolean
}

interface Known extends Listed {
  family: string
  endedTs: number | null
  /** When the news channel named it, and when a list last had it. */
  announcedTs: number | null
  listedTs: number | null
}

const ENDED = ["determined", "disputed", "amended", "finalized", "settled"]

/** Reads one row of `GET /markets`. Null when it has no ticker. Fields it does not know are ignored. */
export function listedFrom(row: Row): Listed | null {
  const time = (field: string): number | null => {
    try {
      return optional(readTime, row, field)
    } catch {
      return null
    }
  }
  const ticker = row.ticker
  if (typeof ticker !== "string" || ticker === "") return null
  const status = optional(readText, row, "status") ?? ""
  return {
    ticker,
    openTs: time("open_time"),
    closeTs: time("close_time"),
    ended: ENDED.includes(status),
  }
}

const secondsField = (msg: Raw, field: string): number | null => {
  const value = msg[field]
  return typeof value === "number" && Number.isFinite(value)
    ? value * SECOND
    : null
}

export class Following {
  private readonly known = new Map<string, Known>()

  constructor(private readonly families: readonly string[]) {}

  /** Everything Kalshi lists for one family right now. */
  list(family: string, rows: readonly Listed[], now: number): void {
    const listed = new Set<string>()
    for (const row of rows) {
      if (familyOf(row.ticker) !== family) continue
      listed.add(row.ticker)
      const before = this.known.get(row.ticker)
      this.known.set(row.ticker, {
        ...row,
        family,
        ended: row.ended || (before?.ended ?? false),
        endedTs: before?.endedTs ?? (row.ended ? now : null),
        announcedTs: before?.announcedTs ?? null,
        listedTs: now,
      })
    }
    for (const [ticker, market] of this.known) {
      if (market.family !== family || listed.has(ticker)) continue
      const fresh =
        market.announcedTs !== null && now - market.announcedTs < LIST_AGE
      if (!fresh) this.known.delete(ticker)
    }
  }

  /**
   * News about a market, in Kalshi's words. Returns the family when the market
   * was not known yet: its list should be read soon.
   */
  announce(msg: Raw, now: number): string | null {
    const ticker = msg.market_ticker
    if (typeof ticker !== "string") return null
    const family = familyOf(ticker)
    if (!this.families.includes(family)) return null
    const isEnd =
      msg.event_type === "determined" || msg.event_type === "settled"
    const before = this.known.get(ticker)
    const market: Known = before ?? {
      ticker,
      family,
      openTs: null,
      closeTs: null,
      ended: false,
      endedTs: null,
      announcedTs: now,
      listedTs: null,
    }
    market.openTs = secondsField(msg, "open_ts") ?? market.openTs
    market.closeTs = secondsField(msg, "close_ts") ?? market.closeTs
    if (isEnd && !market.ended) {
      market.ended = true
      market.endedTs = now
    }
    // News about the end of a market we never followed is no reason to start.
    if (before || isEnd) return null
    this.known.set(ticker, market)
    return family
  }

  /** The markets to record at this moment. Forgets those that are over. */
  wanted(now: number): Followed[] {
    const wanted: Followed[] = []
    for (const [ticker, market] of this.known) {
      const { family, openTs, closeTs, ended, endedTs } = market
      const { listedTs, announcedTs } = market
      const isOver =
        (closeTs !== null && now >= closeTs + TAIL) ||
        (ended && now >= (endedTs ?? now) + TAIL) ||
        (listedTs === null && now - (announcedTs ?? now) >= UNLISTED_FOR)
      // Only the news that a market was created has both times. Any other news can be
      // about a contract of a day before its last hour, and the list, read next, tells.
      const isUnsure =
        listedTs === null &&
        (openTs === null || closeTs === null) &&
        hasLonger(family)
      const fromTs = recordedFrom(family, openTs, closeTs)
      if (isOver) this.known.delete(ticker)
      else if (!isUnsure && (fromTs === null || now >= fromTs - LEAD))
        wanted.push({ ticker, openTs, closeTs })
    }
    return wanted
  }

  get size(): number {
    return this.known.size
  }

  /**
   * When to read a family's list again. Always after `every`. Sooner around
   * the close of a market, because that is when the next one opens: a minute
   * before, and three times after until the next one is known.
   */
  nextList(family: string, lastTs: number, every: number): number {
    const mine = [...this.known.values()].filter(
      (market) => market.family === family
    )
    const closes = new Set(mine.flatMap(({ closeTs }) => closeTs ?? []))
    let next = lastTs + every
    for (const closeTs of closes) {
      const hasNext = mine.some(
        ({ openTs }) => openTs !== null && openTs >= closeTs - SECOND
      )
      for (const offset of AROUND_CLOSE) {
        const at = closeTs + offset
        if (at > lastTs && at < next && (offset < 0 || !hasNext)) next = at
      }
    }
    return next
  }
}

const AROUND_CLOSE = [-MINUTE, 2 * SECOND, 10 * SECOND, 30 * SECOND]
