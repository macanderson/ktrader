/**
 * One shift: a recorder that lives for a few minutes and has no disk.
 *
 * It is a whole recording of its own. It opens its own connections, gets its
 * own full order books from Kalshi and writes every line exactly as the
 * recorder on a server does, with the same feeds. What differs is where the
 * lines go: they are kept in memory and put into the store as one small part
 * per stream every 15 seconds, and once more when the shift ends. A shift that
 * dies loses what it heard since its last part, which the other shifts have.
 *
 * Three things are done for the packer, which joins the shifts later:
 *
 * - Every hour of a shift starts by saying which markets it records, which
 *   gaps are open and how every order book stands, so its lines of one hour can
 *   be read without those of the hour before.
 * - Every part says when the shift last heard an order book message. Kalshi
 *   numbers those, so up to that moment the shift knows it missed nothing.
 * - A gap of a whole family never claims more than that: it reaches back to
 *   the last order book message at least.
 *
 * A shift only reads. Nothing here can place an order.
 */
import type { Agent } from "node:http"

import type { DocumentStore } from "@ktrader/db/blob"
import type { Exchange } from "@ktrader/feeds/exchanges/exchange"
import type { SocketConstructor } from "@ktrader/feeds/exchanges/socket"
import type { Dial, Timers, Timing } from "@ktrader/kalshi/connection"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import type { Clock } from "@ktrader/live/clock"

import { INDEX_STREAM, SPOT_STREAM } from "../families"
import type { Coin } from "../families"
import { hourOf, hourStart, SECOND } from "../format"
import type { Line, LineOf } from "../format"
import { IndexFeed } from "../index-feed"
import { KalshiFeed } from "../kalshi-feed"
import { reasonOf, sentence } from "../log"
import type { Log } from "../log"
import { checkVenueName } from "../sources"
import { SpotFeed } from "../spot-feed"
import { packPart, partName, shiftId, statusName } from "./parts"
import type { ShiftStatus } from "./parts"

export interface ShiftOptions {
  credentials: KalshiCredentials
  /** Kalshi's socket. */
  socketUrl: string
  rest: Pick<KalshiRest, "list">
  /** Where the parts go. */
  store: DocumentStore
  clock: Clock
  /** 0 to 1. Names the shift and spreads retries out. */
  random: () => number
  log: Log
  families: readonly string[]
  coins: readonly Coin[]
  /** Kalshi's name for each coin's official index. */
  indexIds: Record<string, string>
  /** How often every book is compared with a fresh one from Kalshi. 0 for never. */
  verifyMs: number
  listMs: number
  /** When the shift stops recording. */
  endTs: number
  /** Nothing is written after this moment: the function is about to be cut off. */
  lastWriteTs: number
  /** How often a part is written. 15 seconds unless given. */
  partMs?: number
  /** For networks that need a proxy to reach Kalshi. */
  agent?: Agent
  timing?: Partial<Timing>
  /** The four below are for tests. */
  dial?: Dial
  timers?: Timers
  WebSocket?: SocketConstructor
  spotExchanges?: (coin: Coin) => Exchange[]
}

/** What a shift did, for the job's report. Counts and sentences, never a price or a market. */
export interface ShiftReport {
  shift: string
  startedTs: number
  endedTs: number
  /** By stream: parts written and the lines in them. */
  streams: Record<string, { parts: number; lines: number }>
  /** Lines that were heard and never reached the store. */
  unwritten: number
  /** True when every stream's last part is in the store. */
  complete: boolean
  /** What went wrong on the way, one sentence each. */
  problems: string[]
}

export const PART_EVERY = 15 * SECOND
const TICK = 250
/** This long before the end every order book is asked for once more, so the last seconds are checked too. */
const LAST_CHECK = 5 * SECOND
/** More problems than this are not worth listing. */
const MOST_PROBLEMS = 12
/** A problem is only worth a word when it lasts this long: every shift starts unconnected. */
const LASTING = 5 * SECOND
/** A write that the store has not answered after this long counts as failed, and is made again. */
const WRITE_MS = 20 * SECOND
/** How long a shift waits before it tries its last parts again. */
const RETRY_MS = SECOND

/** Lines that wait to become a part. */
interface Waiting {
  hour: string
  fromTs: number
  toTs: number
  lines: string[]
  provenTs: number | null
  last: boolean
}

interface StreamState {
  stream: string
  hour: string
  /** Lines of the running hour that are in no part yet, and when each arrived. */
  texts: string[]
  seen: number[]
  /** Everything up to here is in a part, or waits in `queue`. */
  cutTs: number
  queue: Waiting[]
  writing: Promise<void> | null
  /** Parts written so far, by hour. */
  written: Map<string, number>
  parts: number
  lines: number
  partTs: number | null
  /** The gap of the whole stream that is open, if one is. */
  gap: LineOf<"gap"> | null
  /** The markets being recorded, as their `follow` lines said. */
  followed: Map<string, LineOf<"follow">>
  onStart: () => void
}

export class Shift {
  readonly id: string
  readonly startedTs: number
  /** Resolves with the report once the shift has ended and its last parts are written, or could not be. */
  readonly done: Promise<ShiftReport>
  private resolveDone: (report: ShiftReport) => void = () => undefined
  private readonly streams = new Map<string, StreamState>()
  private readonly families: Set<string>
  private readonly kalshi: KalshiFeed
  private readonly index: IndexFeed
  private readonly spot: SpotFeed
  private readonly cancels: (() => void)[] = []
  private readonly problems = new Set<string>()
  /** Problems the feeds report right now, and since when. */
  private readonly troubled = new Map<string, number>()
  private lastNow = 0
  /** Set while the top of a new hour is written: those lines say how things stood when the hour began. */
  private frozenTs: number | null = null
  private provenTs: number | null = null
  private secondTs = -Infinity
  private checkedLast = false
  private ending = false
  private failedWrites = 0
  private statusWriting = false

  constructor(private readonly options: ShiftOptions) {
    const { clock, log, families } = options
    this.startedTs = this.now()
    this.id = shiftId(this.startedTs, options.random)
    this.families = new Set(families)
    this.done = new Promise((resolve) => {
      this.resolveDone = resolve
    })
    const link = {
      credentials: options.credentials,
      url: options.socketUrl,
      agent: options.agent,
      timing: options.timing,
      dial: options.dial,
      timers: options.timers,
      random: options.random,
    }
    const { write, now } = this
    this.kalshi = new KalshiFeed({
      ...link,
      rest: options.rest,
      families,
      write,
      now,
      log,
      verifyMs: options.verifyMs,
      listMs: options.listMs,
      onLoss: this.forget,
    })
    this.index = new IndexFeed({
      ...link,
      ids: options.indexIds,
      write,
      now,
      log,
    })
    this.spot = new SpotFeed({
      coins: options.coins,
      write,
      now,
      WebSocket: options.WebSocket,
      exchanges: options.spotExchanges,
    })
    for (const family of families)
      this.add(family, () => {
        this.kalshi.contracts.startHour(family)
      })
    this.add(INDEX_STREAM, () => {
      this.index.startHour()
    })
    this.add(SPOT_STREAM, () => {
      this.spot.startHour()
    })

    // Nothing before this shift is known to it, as after a restart on a server.
    this.kalshi.start(() => null)
    this.index.start(null)
    this.spot.start(null)
    this.cancels.push(
      clock.every(TICK, () => {
        this.tick()
      }),
      clock.every(options.partMs ?? PART_EVERY, () => {
        this.flush()
      })
    )
    log(
      "info",
      `Shift ${this.id} records ${families.join(", ")}, the official index and prices from Kraken and Bitstamp until ${new Date(options.endTs).toISOString()}.`
    )
    this.tick()
  }

  /** The shift's clock never runs backwards, so its lines are always in order. */
  private readonly now = (): number =>
    this.frozenTs ??
    (this.lastNow = Math.max(this.lastNow, this.options.clock.now()))

  /**
   * Order book messages were lost. The recorder marks that with a gap, unless
   * a gap of the whole family is open already: then it writes nothing, and a
   * book that was read again since that gap began would go on as if nothing
   * had happened. Alone that is put right within moments, by the next whole
   * book. Joined with other shifts it must not be vouched for, so the open gap
   * is said again, from the last order book message that is known to be good.
   */
  private readonly forget = (): void => {
    if (this.provenTs === null) return
    for (const stream of this.streams.values())
      if (stream.gap)
        this.write(stream.stream, {
          ...stream.gap,
          seenTs: this.now(),
          fromTs: this.provenTs,
        })
  }

  /** Every line of every feed goes through here. */
  private readonly write = (name: string, written: Line): void => {
    let line = written
    try {
      // The last guard: a price from an exchange this project may not use is never kept.
      if (line.t === "spot" || line.t === "halt") checkVenueName(line.venue)
    } catch (error) {
      this.options.log(
        "error",
        `A line was thrown away: ${sentence(reasonOf(error))}`
      )
      return
    }
    const stream = this.streams.get(name)
    if (!stream || this.ending) return
    if (hourOf(line.seenTs) > stream.hour) this.roll(stream, line.seenTs)
    if (this.families.has(name)) {
      if (
        (line.t === "snapshot" && line.src === "kalshi") ||
        line.t === "delta"
      )
        this.provenTs = line.seenTs
      else if (line.t === "gap" && line.scope === undefined) {
        // Said again by `forget`: it stands as it is.
        if (stream.gap?.id !== line.id) {
          if (
            line.carried === undefined &&
            line.fromTs !== null &&
            this.provenTs !== null &&
            line.fromTs > this.provenTs
          )
            // Since the last order book message a change may have been missed without a trace.
            line = { ...line, fromTs: this.provenTs }
          const { carried: _, ...gap } = line
          stream.gap = gap
        }
      } else if (line.t === "resume") {
        if (stream.gap?.id === line.id) stream.gap = null
      } else if (line.t === "follow") stream.followed.set(line.ticker, line)
      else if (line.t === "unfollow") stream.followed.delete(line.ticker)
    }
    stream.texts.push(JSON.stringify(line))
    stream.seen.push(line.seenTs)
  }

  private add(name: string, onStart: () => void): void {
    this.streams.set(name, {
      stream: name,
      hour: hourOf(this.startedTs),
      texts: [],
      seen: [],
      cutTs: this.startedTs - 1,
      queue: [],
      writing: null,
      written: new Map(),
      parts: 0,
      lines: 0,
      partTs: null,
      gap: null,
      followed: new Map(),
      onStart,
    })
  }

  /** An hour is over: its last lines become a part, and the new hour starts by saying how things stand. */
  private roll(stream: StreamState, now: number): void {
    const start = hourStart(hourOf(now))
    this.cut(stream, start - 1, false)
    stream.hour = hourOf(now)
    this.frozenTs = start
    try {
      for (const follow of stream.followed.values())
        this.write(stream.stream, { ...follow, seenTs: start })
      stream.onStart()
    } finally {
      this.frozenTs = null
    }
    this.pump(stream)
  }

  /** Everything a stream heard up to `toTs` becomes a part that waits to be written. */
  private cut(stream: StreamState, toTs: number, last: boolean): void {
    if (toTs <= stream.cutTs && !last) return
    let count = stream.seen.length
    while (count > 0 && (stream.seen[count - 1] ?? 0) > toTs) count -= 1
    stream.queue.push({
      hour: stream.hour,
      fromTs: stream.cutTs,
      toTs: Math.max(toTs, stream.cutTs),
      lines: stream.texts.splice(0, count),
      provenTs: this.provenTs,
      last,
    })
    stream.seen.splice(0, count)
    stream.cutTs = Math.max(toTs, stream.cutTs)
  }

  /** Writes what waits, one part at a time, so that a stream's parts are numbered without a hole. */
  private pump(stream: StreamState): void {
    if (stream.writing || stream.queue.length === 0) return
    if (this.now() > this.options.lastWriteTs) return
    // What could not be written before goes into one part with what came after it.
    const [head] = stream.queue
    if (!head) return
    let take = 1
    while (stream.queue[take]?.hour === head.hour) take += 1
    const waiting = stream.queue.slice(0, take)
    const tail = waiting.at(-1) ?? head
    const lines = waiting.flatMap((one) => one.lines)
    const n = (stream.written.get(head.hour) ?? 0) + 1
    const body = packPart(
      {
        shift: this.id,
        stream: stream.stream,
        hour: head.hour,
        n,
        fromTs: head.fromTs,
        toTs: tail.toTs,
        startedTs: this.startedTs,
        provenTs: tail.provenTs,
        last: tail.last,
      },
      lines
    )
    const name = partName(stream.stream, head.hour, this.id, n)
    stream.writing = this.put(name, body)
      .then(
        () => {
          stream.queue.splice(0, take)
          stream.written.set(head.hour, n)
          stream.parts += 1
          stream.lines += lines.length
          stream.partTs = tail.toTs
        },
        (error: unknown) => {
          this.failedWrites += 1
          this.note(
            `A part could not be written to the store: ${sentence(reasonOf(error))} It is kept and written again with the next one.`
          )
        }
      )
      .finally(() => {
        stream.writing = null
        // The next hour's part, if one waits behind this one.
        if (stream.queue.length > 0 && stream.queue[0]?.hour !== head.hour)
          this.pump(stream)
      })
  }

  /**
   * Puts one document into the store, in one piece. A store that does not
   * answer is given up on, and never waited for past the moment the function
   * is cut off.
   */
  private put(name: string, body: string | Uint8Array): Promise<void> {
    const { clock, store, lastWriteTs } = this.options
    const patience = Math.max(
      SECOND,
      Math.min(WRITE_MS, lastWriteTs - clock.now())
    )
    return new Promise((resolve, reject) => {
      const cancel = clock.after(patience, () => {
        reject(
          new Error(
            `the store did not answer within ${Math.round(patience / SECOND)} seconds`
          )
        )
      })
      store.write(name, body).then(
        () => {
          cancel()
          resolve()
        },
        (error: unknown) => {
          cancel()
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      )
    })
  }

  /** Every 15 seconds: a part of every stream, also of one that heard nothing, so that it shows the shift was there. */
  private flush(): void {
    if (this.ending) return
    const now = this.now()
    // The running millisecond is not over: a line may still arrive in it.
    for (const stream of this.streams.values()) {
      if (hourOf(now) > stream.hour) this.roll(stream, now)
      this.cut(stream, now - 1, false)
      this.pump(stream)
    }
    void this.beat(false)
  }

  private tick(): void {
    if (this.ending) return
    const now = this.now()
    try {
      for (const stream of this.streams.values())
        if (hourOf(now) > stream.hour) this.roll(stream, now)
      this.kalshi.tick()
      if (now - this.secondTs >= SECOND) {
        this.secondTs = now
        this.index.tick()
        const current = new Set([
          ...this.kalshi.status().problems,
          ...this.index.status().problems,
        ])
        for (const problem of this.troubled.keys())
          if (!current.has(problem)) this.troubled.delete(problem)
        for (const problem of current) {
          const since = this.troubled.get(problem)
          if (since === undefined) this.troubled.set(problem, now)
          else if (now - since >= LASTING) this.note(problem)
        }
      }
      if (!this.checkedLast && now >= this.options.endTs - LAST_CHECK) {
        this.checkedLast = true
        this.kalshi.checkBooks()
      }
    } catch (error) {
      this.options.log(
        "error",
        `A round of the shift's housekeeping failed: ${sentence(reasonOf(error))} Trying again.`
      )
    }
    if (now >= this.options.endTs) void this.end()
  }

  private note(problem: string): void {
    if (this.problems.has(problem)) return
    if (this.problems.size < MOST_PROBLEMS) this.problems.add(problem)
    this.options.log("warn", problem)
  }

  /** How the shift is doing, for the health answer. Counts and sentences only. */
  status(ended: boolean): ShiftStatus {
    const kalshi = this.kalshi.status()
    return {
      shift: this.id,
      startedTs: this.startedTs,
      endTs: this.options.endTs,
      beatTs: this.now(),
      ended,
      connected: kalshi.isOpen,
      markets: kalshi.markets,
      streams: Object.fromEntries(
        [...this.streams.values()].map(({ stream, parts, lines, partTs }) => [
          stream,
          { parts, lines, partTs },
        ])
      ),
      failedWrites: this.failedWrites,
      problems: [...this.problems],
    }
  }

  /** Tells the store that the shift is alive. The health answer reads it. */
  private beat(ended: boolean): Promise<void> {
    if (this.statusWriting && !ended) return Promise.resolve()
    if (this.now() > this.options.lastWriteTs) return Promise.resolve()
    this.statusWriting = true
    return this.put(statusName(this.id), JSON.stringify(this.status(ended)))
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        this.statusWriting = false
      })
  }

  /**
   * Stops recording and writes the last parts. Call it early to end a shift
   * before its time. It resolves when `done` does.
   */
  async end(): Promise<ShiftReport> {
    if (this.ending) return this.done
    this.ending = true
    const { clock, lastWriteTs, log } = this.options
    for (const cancel of this.cancels.splice(0)) cancel()
    this.kalshi.stop()
    this.index.stop()
    this.spot.stop()
    // The feeds are silent now, so this millisecond is over too.
    const endedTs = this.now()
    for (const stream of this.streams.values()) this.cut(stream, endedTs, true)
    // A store that fails gets another try, but never past the moment the function is cut off.
    const isLeft = (): boolean =>
      [...this.streams.values()].some(
        ({ queue, writing }) => queue.length > 0 || writing !== null
      )
    for (let attempt = 0; isLeft(); attempt++) {
      if (attempt > 0)
        await new Promise<void>((resolve) => {
          clock.after(RETRY_MS, resolve)
        })
      if (clock.now() > lastWriteTs) break
      for (const stream of this.streams.values()) this.pump(stream)
      await Promise.all(
        [...this.streams.values()].flatMap(({ writing }) => writing ?? [])
      )
    }
    const unwritten = [...this.streams.values()].reduce(
      (sum, { queue }) =>
        sum + queue.reduce((lines, one) => lines + one.lines.length, 0),
      0
    )
    if (unwritten > 0)
      this.note(
        `The last ${unwritten} lines of the shift did not reach the store. The other shifts have that time.`
      )
    await this.beat(true)
    const report: ShiftReport = {
      shift: this.id,
      startedTs: this.startedTs,
      endedTs,
      streams: Object.fromEntries(
        [...this.streams.values()].map(({ stream, parts, lines }) => [
          stream,
          { parts, lines },
        ])
      ),
      unwritten,
      complete: unwritten === 0,
      problems: [...this.problems],
    }
    log(
      "info",
      `Shift ${this.id} ended after ${Math.round((endedTs - this.startedTs) / SECOND)} seconds.`
    )
    this.resolveDone(report)
    return report
  }
}
