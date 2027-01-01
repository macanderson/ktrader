/**
 * Records the contracts: every whole order book, every change to one, every
 * trade and the news about each market, as Kalshi sent them.
 *
 * It also keeps each order book itself, for three reasons. A change that does
 * not fit shows that something was missed. Every new hour starts with the books
 * as they stand, so one file is enough to rebuild them. And from time to time a
 * fresh book from Kalshi is compared with ours, which catches a loss that the
 * numbering did not show.
 *
 * After every gap the whole order book is read again. A gap ends only when
 * every market of its family has a fresh book and its trades are flowing.
 */
import { formatPriceWire, formatQtyWire } from "@ktrader/core"
import { LiveBook } from "@ktrader/core/flow/orderbook"
import {
  asRow,
  readLevels,
  readPrice,
  readQty,
  readSide,
  WireError,
} from "@ktrader/kalshi/wire"
import type { Frame } from "@ktrader/kalshi/wire"

import { familyOf } from "./families"
import { HOUR, SECOND, tickerOf } from "./format"
import type { GapCause, Line, Raw } from "./format"
import { Gaps, WHOLE } from "./gaps"
import { restartGapId } from "./journal"
import type { Log } from "./log"

/** What the recorder needs from the connection to Kalshi. */
export interface ContractLink {
  isOpen(): boolean
  /** Whether Kalshi has confirmed the order book, or the trades, of a market. */
  hasBook(ticker: string): boolean
  hasTrades(ticker: string): boolean
  /** Asks Kalshi for whole order books again. */
  refresh(tickers: string[]): void
  /** Drops the connection and opens a new one. */
  restart(): void
}

export interface Followed {
  ticker: string
  /** Null while Kalshi has not said. */
  openTs: number | null
  closeTs: number | null
}

export interface ContractOptions {
  families: readonly string[]
  write: (stream: string, line: Line) => void
  now: () => number
  link: ContractLink
  log: Log
  /** How often every book is compared with a fresh one from Kalshi. 0 for never. */
  verifyMs: number
}

interface Market extends Followed {
  family: string
  /** Null while the book is not known exactly. */
  book: LiveBook | null
  /** When Kalshi last sent the whole book. */
  checkedTs: number | null
  /** Kalshi announced the result. No new book will come. */
  ended: boolean
  /** How many changes have arrived since we follow it. */
  changes: number
  /** What `changes` was when Kalshi last sent the whole book. */
  changesAtCheck: number
  /** What it was when we asked for a book to compare. Null when none is on the way. */
  changesAtAsk: number | null
  /** Kalshi's number on the last change. */
  changeSeq: number | null
}

/** A book that differed from Kalshi's. Its counts are logged once the changes right after it are in. */
interface Mismatch {
  market: Market
  /** What `market.changes` was when the fresh book came. */
  changes: number
  untilTs: number
  /** The first part of the log line. */
  found: string
}

/** A missing book is asked for again this often. */
const ASK_EVERY = 5 * SECOND
/** Books that stay missing this long mean the connection is of no use. */
const GIVE_UP = 30 * SECOND
const RESTART_AT_MOST_EVERY = 60 * SECOND
/**
 * A family whose books stay missing while others arrive gets a new connection
 * this often at most. Each one costs every other family a gap.
 */
const RESTART_FOR_ONE_EVERY = HOUR
/** After a book that differs, changes are counted this long. */
const COUNT_AFTER = SECOND

const BOOK_TYPES = ["orderbook_snapshot", "orderbook_delta"]

/** The scope of a gap in the news about a family's markets. */
export const NEWS = "news"

export class ContractRecorder {
  private readonly markets = new Map<string, Market>()
  private readonly gaps = new Map<string, Gaps>()
  /** Families whose list of markets was read since the news about them last broke off. */
  private readonly listedFamilies = new Set<string>()
  private mismatches: Mismatch[] = []
  private paused = false
  private askedTs = -Infinity
  private missingSince: number | null = null
  private restartedTs = -Infinity
  /** When a new connection was last made because of a family's missing books. */
  private readonly restartedFor = new Map<string, number>()
  private verifiedTs: number

  constructor(private readonly options: ContractOptions) {
    for (const family of options.families)
      this.gaps.set(
        family,
        new Gaps(family, (line) => {
          options.write(family, line)
        })
      )
    this.verifiedTs = options.now()
  }

  /**
   * The recorder has just started. Nothing between the last line of the last
   * run and the first whole books of this one was recorded.
   */
  start(lastSeenTs: (family: string) => number | null): void {
    const now = this.options.now()
    for (const [family, gaps] of this.gaps) {
      const fromTs = lastSeenTs(family)
      gaps.begin(WHOLE, "restart", fromTs, now, restartGapId(fromTs))
    }
  }

  /** The markets to record from now on. New ones are announced in their file, dropped ones too. */
  follow(wanted: readonly Followed[]): void {
    const now = this.options.now()
    const tickers = new Set<string>()
    for (const { ticker, openTs, closeTs } of wanted) {
      const family = familyOf(ticker)
      if (!this.gaps.has(family)) continue
      tickers.add(ticker)
      const known = this.markets.get(ticker)
      if (known) {
        Object.assign(known, { openTs, closeTs })
        continue
      }
      this.markets.set(ticker, {
        ticker,
        family,
        openTs,
        closeTs,
        book: null,
        checkedTs: null,
        ended: false,
        changes: 0,
        changesAtCheck: 0,
        changesAtAsk: null,
        changeSeq: null,
      })
      const stamp = { ts: null, seenTs: now }
      this.options.write(family, {
        t: "follow",
        ...stamp,
        ticker,
        openTs,
        closeTs,
      })
    }
    for (const [ticker, { family }] of this.markets) {
      if (tickers.has(ticker)) continue
      this.markets.delete(ticker)
      this.gaps.get(family)?.drop(ticker)
      this.options.write(family, {
        t: "unfollow",
        ts: null,
        seenTs: now,
        ticker,
      })
    }
  }

  /** The markets being recorded. */
  get followed(): string[] {
    return [...this.markets.keys()]
  }

  /** How many things are held in memory, for the memory check. */
  get held(): number {
    let gaps = 0
    for (const family of this.gaps.values()) gaps += family.size
    return (
      this.markets.size +
      gaps +
      this.listedFamilies.size +
      this.mismatches.length
    )
  }

  /** Whether any family is missing data right now. */
  get hasGap(): boolean {
    return [...this.gaps.values()].some((gaps) => gaps.size > 0)
  }

  /** A message of the order book channel. Throws a `WireError` when it cannot be read at all. */
  onBook(frame: Frame): void {
    if (!BOOK_TYPES.includes(frame.type)) return
    const msg = asRow(frame.msg, frame.type)
    const market = this.markets.get(tickerOf(msg) ?? "")
    if (!market || this.paused) return
    const seenTs = this.options.now()
    if (frame.type === "orderbook_snapshot")
      this.onSnapshot(market, frame, msg, seenTs)
    else this.onDelta(market, frame, msg, seenTs)
  }

  private onSnapshot(
    market: Market,
    frame: Frame,
    msg: Raw,
    seenTs: number
  ): void {
    const { family, ticker } = market
    const gaps = this.gaps.get(family)
    let fresh: LiveBook | null = null
    try {
      fresh = new LiveBook(
        ticker,
        readLevels(msg, "yes_dollars_fp"),
        readLevels(msg, "no_dollars_fp"),
        frame.sentTs ?? seenTs
      )
    } catch (error) {
      if (!(error instanceof WireError)) throw error
    }
    // Ours was thought to be exact. If Kalshi's differs, something was lost without a trace.
    // Not so once trading is over: Kalshi then sends an empty book as its goodbye.
    const isWrong =
      market.book !== null &&
      this.matters(market, seenTs) &&
      !sameBook(market.book, fresh)
    if (isWrong || fresh === null)
      gaps?.begin(ticker, "book mismatch", market.checkedTs, seenTs)
    if (isWrong) {
      this.options.log(
        "warn",
        `The order book of ${ticker} had drifted from Kalshi's. It was read again and the time in doubt is marked as a gap.`
      )
      if (market.book && fresh)
        this.mismatches.push({
          market,
          changes: market.changes,
          untilTs: seenTs + COUNT_AFTER,
          found: describeMismatch(market, market.book, fresh, frame.seq),
        })
    }
    this.options.write(family, {
      t: "snapshot",
      ts: frame.sentTs,
      seenTs,
      sentTs: frame.sentTs,
      seq: frame.seq,
      msg,
      src: "kalshi",
    })
    market.book = fresh
    market.changesAtCheck = market.changes
    market.changesAtAsk = null
    if (fresh === null) return
    market.checkedTs = seenTs
    gaps?.end(ticker, seenTs)
    this.settle(family, seenTs)
  }

  private onDelta(
    market: Market,
    frame: Frame,
    msg: Raw,
    seenTs: number
  ): void {
    const ts = typeof msg.ts_ms === "number" ? msg.ts_ms : frame.sentTs
    this.options.write(market.family, {
      t: "delta",
      ts,
      seenTs,
      sentTs: frame.sentTs,
      seq: frame.seq,
      msg,
    })
    market.changes += 1
    market.changeSeq = frame.seq
    // Without a book, its snapshot is on the way and includes this change.
    if (!market.book) return
    let fits = false
    try {
      fits = market.book.change(
        readSide(msg, "side") === "yes" ? "bid" : "ask",
        readPrice(msg, "price_dollars"),
        readQty(msg, "delta_fp"),
        ts ?? seenTs
      )
    } catch (error) {
      if (!(error instanceof WireError)) throw error
    }
    if (fits) return
    market.book = null
    this.gaps
      .get(market.family)
      ?.begin(market.ticker, "book mismatch", market.checkedTs, seenTs)
    if (this.options.link.isOpen()) this.options.link.refresh([market.ticker])
  }

  /** A message of the trade channel. */
  onTrade(frame: Frame): void {
    if (frame.type !== "trade") return
    const msg = asRow(frame.msg, frame.type)
    const family = familyOf(tickerOf(msg) ?? "")
    if (!this.gaps.has(family) || this.paused) return
    this.options.write(family, {
      t: "trade",
      ts: typeof msg.ts_ms === "number" ? msg.ts_ms : frame.sentTs,
      seenTs: this.options.now(),
      sentTs: frame.sentTs,
      seq: frame.seq,
      msg,
    })
  }

  /**
   * News about a market or an event. Returns the message when it is about one
   * of our families, so that the caller can learn about new markets from it.
   */
  onNews(frame: Frame): Raw | null {
    const msg = asRow(frame.msg, frame.type)
    const ticker = msg.market_ticker ?? msg.event_ticker
    const family = typeof ticker === "string" ? familyOf(ticker) : ""
    if (!this.gaps.has(family)) return null
    const market = this.markets.get(typeof ticker === "string" ? ticker : "")
    if (
      market &&
      (msg.event_type === "determined" || msg.event_type === "settled")
    )
      market.ended = true
    if (!this.paused)
      this.options.write(family, {
        t: "market",
        ts: typeof msg.ts_ms === "number" ? msg.ts_ms : frame.sentTs,
        seenTs: this.options.now(),
        sentTs: frame.sentTs,
        seq: frame.seq,
        msg,
        type: frame.type,
      })
    return msg
  }

  /**
   * Messages were lost, or may have been: every book is in doubt from `fromTs`
   * on and has to be read again. This is written down also while a gap is open:
   * with a gap of its own for another cause, and by repeating the open one when
   * books had already been read again since.
   */
  lose(cause: GapCause, fromTs: number | null): void {
    const now = this.options.now()
    const trusted = new Set<string>()
    for (const market of this.markets.values()) {
      if (market.book) trusted.add(market.family)
      market.book = null
    }
    for (const [family, gaps] of this.gaps)
      if (!gaps.begin(WHOLE, cause, fromTs, now) && trusted.has(family))
        gaps.repeat(WHOLE, cause, fromTs, now)
    this.askAgain(now)
  }

  /**
   * News about markets was lost, or may have been: a market may have opened
   * without us knowing. No gap ends before the list of markets was read again.
   */
  unlist(cause: GapCause, fromTs: number | null): void {
    const now = this.options.now()
    this.listedFamilies.clear()
    for (const gaps of this.gaps.values())
      if (!gaps.has(WHOLE, cause)) gaps.begin(NEWS, cause, fromTs, now)
  }

  /** The list of a family's markets was read from Kalshi just now. */
  listed(family: string): void {
    this.listedFamilies.add(family)
    this.gaps.get(family)?.end(NEWS, this.options.now())
  }

  /** Stops recording, because the disk is nearly full or writing cannot keep up. */
  pause(cause: GapCause): void {
    if (this.paused) return
    this.paused = true
    this.lose(cause, this.options.now())
  }

  /** Records again. Every book is read anew first. */
  unpause(): void {
    if (!this.paused) return
    this.paused = false
    this.askAgain(this.options.now())
  }

  /** Call it a few times a second: ends gaps, asks again for books that did not come, compares books. */
  tick(): void {
    const { link, verifyMs, log } = this.options
    const now = this.options.now()
    this.reportMismatches(now)
    for (const family of this.gaps.keys()) this.settle(family, now)
    if (!link.isOpen() || this.paused) {
      this.missingSince = null
      return
    }
    const missing = this.missing(now)
    if (missing.length === 0) {
      this.missingSince = null
      if (verifyMs > 0 && now - this.verifiedTs >= verifyMs && !this.hasGap) {
        this.verifiedTs = now
        const exact = [...this.markets.values()].filter(
          (market) => market.book && this.matters(market, now)
        )
        for (const market of exact) market.changesAtAsk = market.changes
        if (exact.length > 0) link.refresh(exact.map(({ ticker }) => ticker))
      }
      return
    }
    this.missingSince ??= now
    if (
      now - this.missingSince >= GIVE_UP &&
      now - this.restartedTs >= RESTART_AT_MOST_EVERY &&
      this.mayRestartFor(missing, now)
    ) {
      this.restartedTs = now
      for (const ticker of missing) this.restartedFor.set(familyOf(ticker), now)
      this.missingSince = null
      log(
        "warn",
        `Kalshi has not sent ${missing.length} order books for ${GIVE_UP / SECOND} seconds. Connecting again.`
      )
      link.restart()
    } else if (now - this.askedTs >= ASK_EVERY) this.askAgain(now)
  }

  /** The top of a new file: the gaps that are still open, then every book as it stands. */
  startHour(family: string): void {
    const seenTs = this.options.now()
    this.gaps.get(family)?.carry(seenTs)
    for (const market of this.markets.values()) {
      if (market.family !== family || !market.book) continue
      const { ticker, book } = market
      const levels = book.read()
      const side = (name: "bids" | "asks"): string[][] =>
        levels[name].map(({ price, qty }) => [
          formatPriceWire(price),
          formatQtyWire(qty),
        ])
      this.options.write(family, {
        t: "snapshot",
        ts: book.ts,
        seenTs,
        sentTs: null,
        seq: null,
        msg: {
          market_ticker: ticker,
          yes_dollars_fp: side("bids"),
          no_dollars_fp: side("asks"),
        },
        src: "checkpoint",
      })
    }
  }

  /** Logs the counts of each book that differed, once the changes right after it are in. */
  private reportMismatches(now: number): void {
    if (this.mismatches.length === 0) return
    const waiting: Mismatch[] = []
    for (const mismatch of this.mismatches) {
      const { market, changes, untilTs, found } = mismatch
      if (now < untilTs) waiting.push(mismatch)
      else
        this.options.log(
          "info",
          `${found} Changes in the ${COUNT_AFTER / SECOND} s after it: ${market.changes - changes}.`
        )
    }
    this.mismatches = waiting
  }

  /** A market that no longer trades cannot hold a gap open: its book will not come again. */
  private matters({ ended, closeTs }: Market, now: number): boolean {
    return !ended && (closeTs === null || now < closeTs)
  }

  /** Markets whose book Kalshi owes us. */
  private missing(now: number): string[] {
    const { link } = this.options
    return [...this.markets.values()]
      .filter(
        (market) =>
          !market.book &&
          this.matters(market, now) &&
          link.hasBook(market.ticker)
      )
      .map(({ ticker }) => ticker)
  }

  /** Whether a new connection may bring these books. No when it just failed to, while other books arrive. */
  private mayRestartFor(missing: readonly string[], now: number): boolean {
    const othersArrive = [...this.markets.values()].some(
      (market) => market.book && this.matters(market, now)
    )
    return (
      !othersArrive ||
      missing.some(
        (ticker) =>
          now - (this.restartedFor.get(familyOf(ticker)) ?? -Infinity) >=
          RESTART_FOR_ONE_EVERY
      )
    )
  }

  private askAgain(now: number): void {
    const { link } = this.options
    if (!link.isOpen() || this.paused) return
    this.askedTs = now
    const missing = this.missing(now)
    if (missing.length > 0) link.refresh(missing)
  }

  /** Ends the gap of a family once nothing is missing any more. */
  private settle(family: string, now: number): void {
    const gaps = this.gaps.get(family)
    const { link } = this.options
    if (!gaps?.has(WHOLE) || this.paused || !link.isOpen()) return
    if (!this.listedFamilies.has(family)) return
    for (const market of this.markets.values()) {
      if (market.family !== family || !this.matters(market, now)) continue
      if (!market.book || !link.hasTrades(market.ticker)) return
    }
    gaps.end(WHOLE, now)
  }
}

/** Whether two books hold the same contracts at the same prices. */
function sameBook(ours: LiveBook, theirs: LiveBook | null): boolean {
  if (!theirs) return false
  const [a, b] = [ours.read(), theirs.read()]
  const same = (side: "bids" | "asks"): boolean =>
    a[side].length === b[side].length &&
    a[side].every((level, i) => {
      const other = b[side].at(i)
      return level.price === other?.price && level.qty === other.qty
    })
  return same("bids") && same("asks")
}

/**
 * What a book that differed looked like, in counts only. They tell a lost
 * change from two books that were taken at different moments.
 */
function describeMismatch(
  market: Market,
  ours: LiveBook,
  theirs: LiveBook,
  bookSeq: number | null
): string {
  const { ticker, changes, changesAtAsk, changesAtCheck, changeSeq } = market
  const { onlyOurs, onlyTheirs, otherSize } = compareLevels(ours, theirs)
  const waited = changesAtAsk === null ? "not asked" : changes - changesAtAsk
  return [
    `Counts for the order book of ${ticker}.`,
    `Levels only in ours: ${onlyOurs}, only in Kalshi's: ${onlyTheirs}, with another size: ${otherSize}.`,
    `Changes since the last whole book: ${changes - changesAtCheck}, while waiting for this one: ${waited}.`,
    `Kalshi's number on the last change: ${changeSeq ?? "none"}, on this book: ${bookSeq ?? "none"}.`,
  ].join(" ")
}

/** How many price levels differ between two books, and in which way. */
function compareLevels(
  ours: LiveBook,
  theirs: LiveBook
): { onlyOurs: number; onlyTheirs: number; otherSize: number } {
  const [a, b] = [ours.read(), theirs.read()]
  const count = { onlyOurs: 0, onlyTheirs: 0, otherSize: 0 }
  for (const side of ["bids", "asks"] as const) {
    const left = new Map(b[side].map(({ price, qty }) => [price, qty]))
    for (const { price, qty } of a[side]) {
      const other = left.get(price)
      if (other === undefined) count.onlyOurs += 1
      else if (other !== qty) count.otherSize += 1
      left.delete(price)
    }
    count.onlyTheirs += left.size
  }
  return count
}
