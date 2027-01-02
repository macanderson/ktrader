/**
 * The official index of every coin, as Kalshi relays it: one reading a second.
 * It has a connection of its own, so that a doubt about its channel never
 * touches the order books.
 *
 * Kalshi takes a name that it sends nothing for without a word, so each coin is
 * watched by itself. If it ever turns the names down, the feed goes on with the
 * first half of them, down to Bitcoin's alone, and says so. Once it has accepted
 * a list, all of them or what was left, that list is asked for from then on: a
 * later refusal says nothing about the names.
 *
 * A coin outside `COINS` without an index is a note in health and not a problem: its
 * order books are recorded all the same. An update at the server is taken back when
 * health has a problem that it did not have before (`comes_up` in
 * deploy/aws/ktrader-recorder.sh), so one index that Kalshi does not send would hold
 * up every later version.
 */
import type { Agent } from "node:http"

import { Connection } from "@ktrader/kalshi/connection"
import type { Dial, Timers, Timing } from "@ktrader/kalshi/connection"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import { asRow } from "@ktrader/kalshi/wire"
import type { Frame } from "@ktrader/kalshi/wire"

import { INDEX_STREAM, needsIndex } from "./families"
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
/** How long Kalshi gets to accept all the names before the feed goes on with half of them. */
const ACCEPT_WITHIN = 20 * SECOND

export interface IndexFeedOptions {
  credentials: KalshiCredentials
  url: string
  /** Kalshi's name for each coin's index. Those known to work come first. */
  ids: Readonly<Record<string, string>>
  write: (stream: string, line: Line) => void
  now: () => number
  log: Log
  agent?: Agent
  timing?: Partial<Timing>
  /** As in `Connection`. */
  onArrival?: (handle: () => void) => void
  /** The three below are for tests: a made-up line, timers and randomness of their own. */
  dial?: Dial
  timers?: Timers
  random?: () => number
}

export interface IndexFeedStatus {
  /** When each coin's index last arrived. */
  lastTs: Record<string, number | null>
  problems: string[]
  /** What is missing of the coins that are recorded without an index when Kalshi has none. */
  notes: string[]
}

export class IndexFeed {
  private readonly gaps: Gaps
  private readonly seen = new Map<string, number>()
  private readonly coins: string[]
  private connection: Connection
  /** The coins whose names are asked for. Fewer than all after Kalshi turned the others down. */
  private asked: string[]
  /** Kalshi took the names in `asked` once, so they are right. It ends the falling back for good. */
  private accepted = false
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
    if (connection.has(CHANNEL)) this.accepted = true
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
      !this.accepted
    )
      this.fallBack()
  }

  status(): IndexFeedStatus {
    const now = this.options.now()
    const { ids } = this.options
    const problems: string[] = []
    const notes: string[] = []
    const late = this.coins.filter(
      (coin) => now - (this.seen.get(coin) ?? this.startedTs) > QUIET
    )
    if (this.connection.refusal(CHANNEL) !== null)
      problems.push(
        "This API key may not read the official index. Ask Kalshi for access to it."
      )
    else
      for (const needed of [true, false]) {
        const mine = this.coins.filter((coin) => needsIndex(coin) === needed)
        const refused = mine.filter((coin) => !this.asked.includes(coin))
        const quiet = mine.filter(
          (coin) => late.includes(coin) && !refused.includes(coin)
        )
        const words: string[] = []
        if (refused.length > 0)
          words.push(
            `Kalshi did not accept the index names ${refused.map((coin) => ids[coin]).join(", ")}. Set RECORDER_INDEX_IDS to the right names and start again.`
          )
        if (quiet.length > 0)
          words.push(
            `The official index of ${quiet.join(", ")} is not arriving.`
          )
        if (needed) problems.push(...words)
        else
          notes.push(
            ...words.map(
              (one) => `${one} The order books are recorded all the same.`
            )
          )
      }
    return {
      lastTs: Object.fromEntries(
        this.coins.map((coin) => [coin, this.seen.get(coin) ?? null])
      ),
      problems,
      notes,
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
      onArrival: this.options.onArrival,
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

  /** Kalshi keeps turning the subscription down. Go on with the first half, down to the one name in front. */
  private fallBack(): void {
    const half = this.asked.slice(0, Math.floor(this.asked.length / 2))
    const names = (coins: readonly string[]): string =>
      coins.map((coin) => this.options.ids[coin]).join(", ")
    this.options.log(
      "warn",
      `Kalshi did not accept the index names ${names(this.asked)}. Going on with ${names(half)} alone.`
    )
    this.unacceptedSince = null
    this.asked = half
    this.connection.stop()
    this.connection = this.connect()
    this.connection.start()
  }
}
