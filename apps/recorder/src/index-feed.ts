/**
 * The official index of every coin, as Kalshi relays it: one reading a second.
 * It has a connection of its own, so that a doubt about its channel never
 * touches the order books.
 *
 * Only Bitcoin's name on this channel, BRTI, was ever seen. If Kalshi does not
 * accept the names of the other coins, the feed goes on with BRTI alone and
 * says so. Once it has accepted them all, they are asked for from then on: a
 * later refusal says nothing about the names.
 */
import type { Agent } from "node:http"

import { Connection } from "@ktrader/kalshi/connection"
import type { Dial, Timers, Timing } from "@ktrader/kalshi/connection"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import { asRow } from "@ktrader/kalshi/wire"
import type { Frame } from "@ktrader/kalshi/wire"

import { INDEX_STREAM } from "./families"
import { SECOND } from "./format"
import type { GapCause, Line } from "./format"
import { Gaps } from "./gaps"
import { breakCause } from "./kalshi-feed"
import { restartGapId } from "./journal"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"

const CHANNEL = "cfbenchmarks_value"
/** The index comes once a second. This long without it is a gap. */
const QUIET = 5 * SECOND
/** How long Kalshi gets to accept all the names before the feed goes on with the first one. */
const ACCEPT_WITHIN = 20 * SECOND

export interface IndexFeedOptions {
  credentials: KalshiCredentials
  url: string
  /** Kalshi's name for each coin's index. The first one is the one known to work. */
  ids: Readonly<Record<string, string>>
  write: (stream: string, line: Line) => void
  now: () => number
  log: Log
  agent?: Agent
  timing?: Partial<Timing>
  /** The three below are for tests: a made-up line, timers and randomness of their own. */
  dial?: Dial
  timers?: Timers
  random?: () => number
}

export interface IndexFeedStatus {
  /** When each coin's index last arrived. */
  lastTs: Record<string, number | null>
  problems: string[]
}

export class IndexFeed {
  private readonly gaps: Gaps
  private readonly seen = new Map<string, number>()
  private readonly coins: string[]
  private connection: Connection
  /** The coins whose names are asked for. Fewer than all after Kalshi turned the others down. */
  private asked: string[]
  /** Kalshi took all the names once, so they are right. */
  private acceptedAll = false
  private unacceptedSince: number | null = null
  private startedTs = 0
  private paused = false
  private running = false

  constructor(private readonly options: IndexFeedOptions) {
    this.coins = Object.keys(options.ids)
    this.asked = this.coins
    this.gaps = new Gaps(INDEX_STREAM, (line) => {
      options.write(INDEX_STREAM, line)
    })
    this.connection = this.connect()
  }

  start(lastSeenTs: number | null): void {
    const now = this.options.now()
    this.running = true
    this.startedTs = now
    for (const coin of this.coins)
      this.gaps.begin(
        coin,
        "restart",
        lastSeenTs,
        now,
        restartGapId(lastSeenTs, coin)
      )
    this.connection.start()
  }

  stop(): void {
    this.running = false
    this.connection.stop()
  }

  pause(cause: GapCause): void {
    if (this.paused) return
    this.paused = true
    const now = this.options.now()
    for (const coin of this.coins) this.gaps.begin(coin, cause, now, now)
  }

  unpause(): void {
    this.paused = false
  }

  /** The top of a new file: the gaps that are still open. */
  startHour(): void {
    this.gaps.carry(this.options.now())
  }

  /** Call it about once a second. */
  tick(): void {
    if (!this.running) return
    const now = this.options.now()
    const { connection } = this
    if (!this.paused)
      for (const coin of this.coins) {
        const lastTs = this.seen.get(coin) ?? this.startedTs
        // Quiet is not a new loss while a gap is open.
        if (now - lastTs > QUIET && !this.gaps.has(coin))
          this.gaps.begin(
            coin,
            this.quietCause(now),
            this.seen.get(coin) ?? null,
            now
          )
      }
    if (connection.has(CHANNEL) && this.asked.length === this.coins.length)
      this.acceptedAll = true
    const waiting =
      connection.isOpen &&
      !connection.has(CHANNEL) &&
      connection.refusal(CHANNEL) === null
    if (!waiting) this.unacceptedSince = null
    else this.unacceptedSince ??= now
    if (
      this.unacceptedSince !== null &&
      now - this.unacceptedSince >= ACCEPT_WITHIN &&
      this.asked.length > 1 &&
      !this.acceptedAll
    )
      this.fallBack()
  }

  status(): IndexFeedStatus {
    const now = this.options.now()
    const { ids } = this.options
    const problems: string[] = []
    const late = this.coins.filter(
      (coin) => now - (this.seen.get(coin) ?? this.startedTs) > QUIET
    )
    if (this.connection.refusal(CHANNEL) !== null)
      problems.push(
        "This API key may not read the official index. Ask Kalshi for access to it."
      )
    else if (this.asked.length < this.coins.length)
      problems.push(
        `Kalshi did not accept the index names ${this.coins
          .filter((coin) => !this.asked.includes(coin))
          .map((coin) => ids[coin])
          .join(", ")}. Only ${this.asked
          .map((coin) => ids[coin])
          .join(
            ", "
          )} is recorded. Set RECORDER_INDEX_IDS to the right names and start again.`
      )
    else if (late.length > 0)
      problems.push(`The official index of ${late.join(", ")} is not arriving.`)
    return {
      lastTs: Object.fromEntries(
        this.coins.map((coin) => [coin, this.seen.get(coin) ?? null])
      ),
      problems,
    }
  }

  /** How many things are held in memory, for the memory check. */
  get held(): number {
    return this.seen.size + this.gaps.size
  }

  private connect(): Connection {
    const { credentials, url, agent, timing, now, ids } = this.options
    const { dial, timers, random } = this.options
    return new Connection({
      url,
      credentials,
      agent,
      timing,
      now,
      dial,
      timers,
      random,
      channels: [
        {
          name: CHANNEL,
          params: { index_ids: this.asked.map((coin) => ids[coin]) },
          onMessage: (frame) => {
            try {
              this.onReading(frame)
            } catch (error) {
              this.options.log(
                "error",
                `A reading of the official index could not be handled: ${sentence(reasonOf(error))}`
              )
            }
          },
          onBreak: () => {
            if (!this.running) return
            const at = this.options.now()
            const cause = breakCause(this.connection, CHANNEL, at)
            for (const coin of this.coins)
              this.gaps.begin(coin, cause, this.seen.get(coin) ?? null, at)
          },
        },
      ],
    })
  }

  private onReading(frame: Frame): void {
    if (this.paused) return
    const msg = asRow(frame.msg, frame.type)
    // The reading itself is JSON inside a string.
    let data: Record<string, unknown> = {}
    try {
      data = asRow(JSON.parse(String(msg.data)), "data")
    } catch {
      // Recorded as it came. Its own time is then unknown.
    }
    const id = [msg.index_id, data.id].find(
      (value): value is string => typeof value === "string"
    )
    const coin =
      this.coins.find((name) => this.options.ids[name] === id) ??
      id ??
      "unknown"
    const seenTs = this.options.now()
    this.gaps.end(coin, seenTs)
    this.seen.set(coin, seenTs)
    this.options.write(INDEX_STREAM, {
      t: "index",
      ts: typeof data.time === "number" ? data.time : frame.sentTs,
      seenTs,
      sentTs: frame.sentTs,
      seq: frame.seq,
      msg,
      coin,
    })
  }

  private quietCause(now: number): GapCause {
    if (this.connection.refusal(CHANNEL) !== null) return "refused"
    return this.connection.isOpen
      ? "quiet"
      : breakCause(this.connection, CHANNEL, now)
  }

  /** Kalshi keeps turning the subscription down. Go on with the one name that is known to work. */
  private fallBack(): void {
    const [first] = this.asked
    if (first === undefined) return
    this.options.log(
      "warn",
      `Kalshi did not accept the index names ${this.asked.map((coin) => this.options.ids[coin]).join(", ")}. Going on with ${this.options.ids[first]} alone.`
    )
    this.unacceptedSince = null
    this.asked = [first]
    this.connection.stop()
    this.connection = this.connect()
    this.connection.start()
  }
}
