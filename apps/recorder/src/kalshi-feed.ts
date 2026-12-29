/**
 * The contracts' side of the recorder: one connection to Kalshi's socket for
 * order books, trades and the news about markets, and the list of markets read
 * over REST. It only reads. Nothing here can place an order.
 */
import type { Agent } from "node:http"

import { Connection } from "@ktrader/kalshi/connection"
import type { Channel, Dial, Timers, Timing } from "@ktrader/kalshi/connection"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import { WireError } from "@ktrader/kalshi/wire"
import type { Frame } from "@ktrader/kalshi/wire"

import { ContractRecorder } from "./contracts"
import { inMaintenance } from "./families"
import { Following, listedFrom, TAIL } from "./following"
import { DAY, MINUTE, SECOND } from "./format"
import type { GapCause, Line } from "./format"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"

const BOOKS = "orderbook_delta"
const TRADES = "trade"
const NEWS = "market_lifecycle_v2"

/** The longest any of these contracts trades is a week and an hour. */
const HORIZON = 8 * DAY
const FIRST_RETRY = 5 * SECOND
const LONGEST_RETRY = MINUTE
/** After news about a market nobody knew, its family's list is read this much later. */
const SOON = SECOND
/** Kalshi's lists can be 15 seconds old, so each one is read once more this long after the news came back. */
const RECHECK = 20 * SECOND

export interface KalshiFeedOptions {
  credentials: KalshiCredentials
  /** The socket's address. */
  url: string
  rest: Pick<KalshiRest, "list">
  families: readonly string[]
  write: (stream: string, line: Line) => void
  now: () => number
  log: Log
  verifyMs: number
  /** How often each family's list of markets is read when nothing else asks for it. */
  listMs: number
  agent?: Agent
  timing?: Partial<Timing>
  /**
   * Called when order book messages were lost, or may have been, just before
   * the loss is written down. A shift uses it: see `shift/shift.ts`.
   */
  onLoss?: () => void
  /** The three below are for tests: a made-up line, timers and randomness of their own. */
  dial?: Dial
  timers?: Timers
  random?: () => number
}

export interface KalshiFeedStatus {
  isOpen: boolean
  /** Markets being recorded. */
  markets: number
  /** When anything last arrived, and how long messages take to get here. */
  lastTs: number | null
  delayMs: number | null
  hasGap: boolean
  problems: string[]
}

interface Listing {
  nextTs: number
  lastTs: number
  running: boolean
  failures: number
  problem: string | null
}

/** Why a channel broke, as far as the connection lets us see. */
export function breakCause(
  connection: Pick<Connection, "isOpen" | "has">,
  channel: string,
  now: number
): GapCause {
  if (!connection.isOpen)
    return inMaintenance(now) ? "maintenance" : "lost connection"
  // Kalshi closes a channel whose reader does not keep up. A hole in the numbering leaves it open.
  return connection.has(channel) ? "sequence gap" : "slow consumer"
}

export class KalshiFeed {
  readonly contracts: ContractRecorder
  private readonly connection: Connection
  private readonly following: Following
  private readonly listings = new Map<string, Listing>()
  private readonly heard = new Map<string, number>()
  /** When the last message of any channel was handled, by the clock as it was then. */
  private handledTs = -Infinity
  private readonly stopping = new AbortController()
  /** Lists asked for before this moment may lack a market that opened while the news was off. */
  private recheckAt = -Infinity
  private wantedKey = ""
  private followedTs = -Infinity
  private running = false

  constructor(private readonly options: KalshiFeedOptions) {
    const { credentials, url, agent, timing, families, now } = options
    const { dial, timers, random } = options
    this.following = new Following(families)
    this.connection = new Connection({
      url,
      credentials,
      agent,
      timing,
      now,
      dial,
      timers,
      random,
      channels: this.channels(),
    })
    const { connection } = this
    this.contracts = new ContractRecorder({
      families,
      write: options.write,
      now,
      log: options.log,
      verifyMs: options.verifyMs,
      link: {
        isOpen: () => connection.isOpen,
        hasBook: (ticker) => connection.has(BOOKS, ticker),
        hasTrades: (ticker) => connection.has(TRADES, ticker),
        refresh: (tickers) => {
          connection.refresh(BOOKS, tickers)
        },
        restart: () => {
          connection.stop()
          connection.start()
        },
      },
    })
    for (const family of families)
      this.listings.set(family, {
        nextTs: now(),
        lastTs: now(),
        running: false,
        failures: 0,
        problem: null,
      })
  }

  start(lastSeenTs: (family: string) => number | null): void {
    this.running = true
    this.contracts.start(lastSeenTs)
    this.connection.start()
    this.tick()
  }

  stop(): void {
    this.running = false
    this.stopping.abort()
    this.connection.stop()
  }

  pause(cause: GapCause): void {
    this.contracts.pause(cause)
  }

  unpause(): void {
    this.contracts.unpause()
  }

  /**
   * Asks Kalshi for every order book once more. Each one is compared with ours
   * when it arrives, and its number on the channel shows whether anything was
   * skipped before it.
   */
  checkBooks(): void {
    if (this.running) this.connection.refresh(BOOKS, this.contracts.followed)
  }

  /** Call it a few times a second. */
  tick(): void {
    if (!this.running) return
    const now = this.options.now()
    for (const [family, listing] of this.listings)
      if (!listing.running && now >= listing.nextTs)
        void this.list(family, listing)
    if (now - this.followedTs >= SECOND) this.refollow()
    this.contracts.tick()
  }

  status(): KalshiFeedStatus {
    const { connection } = this
    const problems = [...this.listings.values()].flatMap(
      ({ problem }) => problem ?? []
    )
    if (!connection.isOpen && !inMaintenance(this.options.now()))
      problems.unshift(connection.problem ?? "Connecting to Kalshi.")
    return {
      isOpen: connection.isOpen,
      markets: this.contracts.followed.length,
      lastTs: connection.heardTs,
      delayMs: connection.delayMs,
      hasGap: this.contracts.hasGap,
      problems,
    }
  }

  /** How many things are held in memory, for the memory check. */
  get held(): number {
    return this.contracts.held + this.following.size + this.heard.size
  }

  private channels(): Channel[] {
    const guarded =
      (name: string, handle: (frame: Frame) => void) =>
      (frame: Frame): void => {
        try {
          handle(frame)
        } catch (error) {
          // The connection treats an unreadable message as a break. Anything else must not stop the process.
          if (error instanceof WireError) throw error
          this.options.log(
            "error",
            `A message on ${name} could not be handled: ${sentence(reasonOf(error))}`
          )
        } finally {
          this.handledTs = this.options.now()
          this.heard.set(name, this.handledTs)
        }
      }
    const broke = (name: string) => (): void => {
      // Our own goodbye is not a loss. The next start marks the time in between.
      if (!this.running) return
      const now = this.options.now()
      const cause = breakCause(this.connection, name, now)
      // A lost connection was good until the last thing heard on it, a channel until its last message.
      const fromTs = this.connection.isOpen
        ? (this.heard.get(name) ?? null)
        : this.lastHeard()
      if (name === NEWS) {
        this.contracts.unlist(cause, fromTs)
        if (this.connection.isOpen) this.listAllNow()
      } else {
        this.options.onLoss?.()
        this.contracts.lose(cause, fromTs)
      }
    }
    return [
      {
        name: BOOKS,
        byMarket: true,
        // Both sides on the YES scale, as the header of every file says.
        params: { use_yes_price: true },
        onMessage: guarded(BOOKS, (frame) => {
          this.contracts.onBook(frame)
        }),
        onBreak: broke(BOOKS),
      },
      {
        name: TRADES,
        byMarket: true,
        onMessage: guarded(TRADES, (frame) => {
          this.contracts.onTrade(frame)
        }),
        onOpen: () => {
          this.contracts.tick()
        },
        onBreak: broke(TRADES),
      },
      {
        name: NEWS,
        onMessage: guarded(NEWS, (frame) => {
          const msg = this.contracts.onNews(frame)
          const family = msg && this.following.announce(msg, this.options.now())
          if (msg) this.refollow()
          if (!family) return
          const listing = this.listings.get(family)
          if (listing)
            listing.nextTs = Math.min(listing.nextTs, this.options.now() + SOON)
        }),
        // News that was sent while nobody listened is gone: read the lists.
        onOpen: () => {
          this.recheckAt = this.options.now() + RECHECK
          this.listAllNow()
        },
        onBreak: broke(NEWS),
      },
    ]
  }

  /**
   * When the last thing arrived on the connection, or was written down if that
   * was later. A line gets its time a moment after its message arrived. Without
   * that moment a loss would put the last line in doubt, though it is known.
   * Only the last message counts: a clock that was set back leaves later times
   * behind on the channels that have been quiet since.
   */
  private lastHeard(): number | null {
    const { heardTs } = this.connection
    return heardTs === null ? null : Math.max(heardTs, this.handledTs)
  }

  private listAllNow(): void {
    const now = this.options.now()
    for (const listing of this.listings.values()) listing.nextTs = now
  }

  /** Reads everything Kalshi lists for one family that is open now or will be soon. */
  private async list(family: string, listing: Listing): Promise<void> {
    const { rest, now, log, listMs } = this.options
    listing.running = true
    const askedTs = now()
    try {
      const rows = await rest.list("/markets", "markets", {
        query: {
          series_ticker: family,
          limit: 1_000,
          min_close_ts: Math.floor((askedTs - TAIL) / SECOND),
          max_close_ts: Math.ceil((askedTs + HORIZON) / SECOND),
        },
        signal: this.stopping.signal,
      })
      if (!this.running) return
      const listed = rows.flatMap((row) => listedFrom(row) ?? [])
      this.following.list(family, listed, askedTs)
      if (listing.failures > 0)
        log("info", `The list of ${family} markets can be read again.`)
      listing.failures = 0
      listing.problem = null
      listing.lastTs = askedTs
      listing.nextTs = this.following.nextList(family, now(), listMs)
      if (askedTs < this.recheckAt)
        listing.nextTs = Math.min(listing.nextTs, this.recheckAt)
      this.refollow()
      // Only now can a gap end: no market is missing from what we follow.
      if (this.connection.has(NEWS)) this.contracts.listed(family)
    } catch (error) {
      if (!this.running) return
      listing.failures += 1
      listing.problem = `The list of ${family} markets cannot be read: ${sentence(reasonOf(error))}`
      const pause = Math.min(
        LONGEST_RETRY,
        FIRST_RETRY * 2 ** (listing.failures - 1)
      )
      listing.nextTs = now() + pause
      if (listing.failures === 1)
        log(
          "warn",
          `${listing.problem} Markets that open meanwhile are found through the news channel. Trying again.`
        )
    } finally {
      listing.running = false
    }
  }

  /** Tells the recorder and the connection which markets are wanted now. */
  private refollow(): void {
    const now = this.options.now()
    this.followedTs = now
    const wanted = this.following.wanted(now)
    const tickers = wanted.map(({ ticker }) => ticker).sort()
    this.contracts.follow(wanted)
    const key = tickers.join()
    if (key === this.wantedKey) return
    this.wantedKey = key
    this.connection.want(BOOKS, tickers)
    this.connection.want(TRADES, tickers)
  }
}
