/**
 * Records the fast feeds in a process of their own: own files, own lock, own limits. When a limit
 * is reached it hangs up and marks a gap. The recorder of Kalshi and the bots never wait for it.
 */
import { mkdirSync } from "node:fs"
import { readdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"

import type { DeepExchange } from "@ktrader/feeds/exchanges/coinbase"
import type { SocketConstructor } from "@ktrader/feeds/exchanges/socket"
import type { Clock } from "@ktrader/live/clock"

import { Archive } from "../archive"
import { Arrivals } from "../clock/arrivals"
import { ClockWatch } from "../clock/watch"
import type { ClockSource } from "../clock/watch"
import { isDiskFull } from "../disk"
import { DAY, HOUR, hourOf, hourStart, MINUTE, SECOND } from "../format"
import type { GapCause, Line } from "../format"
import type { FastStatus } from "../health"
import { Journal } from "../journal"
import { takeLock } from "../lock"
import type { Lock } from "../lock"
import { reasonOf, sentence } from "../log"
import type { Log } from "../log"
import type { FileStore } from "../stores"
import { FAST_STREAM, FastFeed } from "./feed"

const MB = 1024 * 1024

export const LIMITS = {
  /** Messages in ten seconds. About 500 are usual. */
  messages: 50_000,
  /** Uncompressed bytes in an hour. */
  hourBytes: 256 * MB,
  /** Everything of the fast feeds on this machine, files that wait for a store too. */
  folderBytes: 2_048 * MB,
  /** Lines that wait in memory for the disk. */
  backlogBytes: 16 * MB,
}

export interface FastRecorderOptions {
  dir: string
  /** Stores of its own: see `fastStore`. */
  primary: FileStore
  second: FileStore | null
  copyFrom: string | null
  /** Below this much free disk it stops. More than the recorder of Kalshi needs, so this one gives way first. */
  minFreeBytes: number
  freeBytes: (dir: string) => Promise<number | null>
  clock: Clock
  /** As in `RecorderOptions`. */
  clockSource?: ClockSource
  random: () => number
  log: Log
  limits?: Partial<typeof LIMITS>
  exchanges?: DeepExchange[]
  WebSocket?: SocketConstructor
}

/** One sync a second and not five: the disk is shared with the recorder of Kalshi. */
const FLUSH_EVERY = SECOND
const LOOK_EVERY = 10 * SECOND

async function bytesIn(dir: string): Promise<number> {
  let bytes = 0
  for (const entry of await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile())
      // A file that is copied and deleted meanwhile counts for nothing.
      bytes += await stat(join(entry.parentPath, entry.name)).then(
        ({ size }) => size,
        () => 0
      )
  return bytes
}

export class FastRecorder {
  private readonly limits: typeof LIMITS
  private readonly cancels: (() => void)[] = []
  private readonly feed: FastFeed
  private readonly arrivals: Arrivals
  private readonly clockWatch: ClockWatch | null
  private journal!: Journal
  private archive!: Archive
  private stopped = false
  private paused: { cause: GapCause; untilTs: number } | null = null
  private hour = ""
  private hourBytes = 0
  private folderBytes = 0
  private looking = false
  private messagesBefore = 0
  private prunedTs = -Infinity
  /** Since the start, and as they were at the last full minute. */
  private readonly total = { messages: 0, lines: 0, bytes: 0 }
  private minute = { ts: 0, messages: 0, lines: 0, bytes: 0 }
  private rates: FastStatus["lastMinute"] = null

  private constructor(
    private readonly options: FastRecorderOptions,
    private readonly lock: Lock
  ) {
    this.limits = { ...LIMITS, ...options.limits }
    const { clockSource } = options
    this.arrivals = new Arrivals(options.clock, clockSource)
    this.clockWatch = clockSource
      ? new ClockWatch(clockSource, (reading) => {
          if (this.paused || this.stopped) return false
          this.write({ t: "clock", ts: null, seenTs: this.now(), ...reading })
          return true
        })
      : null
    this.feed = new FastFeed({
      write: this.write,
      now: this.now,
      exchanges: options.exchanges,
      WebSocket: this.arrivals.socket(
        options.WebSocket ?? globalThis.WebSocket
      ),
    })
  }

  static async start(options: FastRecorderOptions): Promise<FastRecorder> {
    mkdirSync(options.dir, { recursive: true })
    const lock = takeLock(options.dir, options.clock.now())
    try {
      const recorder = new FastRecorder(options, lock)
      await recorder.begin()
      return recorder
    } catch (error) {
      lock.release()
      throw error
    }
  }

  /** The machine's clock, as in the recorder of Kalshi. It never runs backwards. */
  private readonly now = (): number => this.arrivals.now()

  private readonly write = (unstamped: Line): void => {
    const line = this.arrivals.stamped(unstamped)
    const bytes = JSON.stringify(line).length + 1
    this.total.lines += 1
    this.total.bytes += bytes
    this.hourBytes += bytes
    this.journal.write(FAST_STREAM, line)
  }

  private async begin(): Promise<void> {
    const { dir, primary, second, copyFrom, clock, random, log } = this.options
    // Before there is a file, so that each one begins with it.
    await this.clockWatch?.start()
    this.archive = await Archive.open({
      dir: join(dir, "spool"),
      primary,
      second,
      clock,
      random,
      log,
    })
    const { journal, recovered } = await Journal.open(
      {
        dir: join(dir, "wal"),
        onClosed: (closed) => {
          if (copyFrom === null || closed.hour >= copyFrom)
            this.archive.add(closed)
          else void rm(closed.path, { force: true }).catch(() => undefined)
        },
        onError: (error) => {
          log("warn", `The fast feeds: ${sentence(reasonOf(error))}`)
          if (isDiskFull(error)) this.pause("disk full", MINUTE)
        },
      },
      this.now()
    )
    this.journal = journal
    journal.add(FAST_STREAM, () => {
      const reading = this.clockWatch?.repeated()
      if (reading && !this.paused)
        this.write({ t: "clock", ts: null, seenTs: this.now(), ...reading })
      this.feed.startHour()
    })
    journal.roll(this.now())
    this.hour = hourOf(this.now())
    this.minute.ts = this.now()
    await this.look()
    this.feed.start(recovered.get(FAST_STREAM)?.lastSeenTs ?? null)
    // The look came before the feed: what it found holds from the first moment.
    if (this.paused) this.feed.pause(this.paused.cause)
    this.cancels.push(
      clock.every(FLUSH_EVERY, () => {
        this.tick()
        void this.journal.flush()
      }),
      clock.every(LOOK_EVERY, () => {
        void this.look()
      })
    )
  }

  private pause(cause: GapCause, ms: number): void {
    const untilTs = this.now() + ms
    if (this.paused) {
      this.paused.untilTs = Math.max(this.paused.untilTs, untilTs)
      return
    }
    this.paused = { cause, untilTs }
    this.options.log(
      "warn",
      `The fast feeds have stopped for a while: ${cause}. Kalshi is recorded as before.`
    )
    this.feed.pause(cause)
  }

  private tick(): void {
    const now = this.now()
    this.journal.roll(now)
    if (this.hour !== hourOf(now)) {
      this.hour = hourOf(now)
      this.hourBytes = 0
    }
    this.clockWatch?.tick()
    if (this.journal.backlogBytes > this.limits.backlogBytes)
      this.pause("slow consumer", MINUTE)
    if (this.hourBytes > this.limits.hourBytes)
      this.pause("flood", hourStart(this.hour) + HOUR - now)
    if (this.paused && now >= this.paused.untilTs) {
      this.paused = null
      this.options.log("info", "The fast feeds are recorded again.")
      this.feed.unpause()
    }
    this.total.messages = this.feed.messages
    if (now - this.minute.ts >= MINUTE) {
      const { messages, lines, bytes } = this.total
      this.rates = {
        messages: messages - this.minute.messages,
        lines: lines - this.minute.lines,
        bytes: bytes - this.minute.bytes,
      }
      this.minute = { ts: now, messages, lines, bytes }
    }
  }

  /** Every ten seconds: the lock, the flood, and the room on the disk. */
  private async look(): Promise<void> {
    if (this.looking || this.stopped) return
    this.looking = true
    try {
      const { dir, freeBytes, minFreeBytes, log } = this.options
      const now = this.now()
      if (!this.lock.beat(now)) {
        log("error", "Another process records the fast feeds. This one stops.")
        void this.stop()
        return
      }
      const { messages } = this.feed
      if (messages - this.messagesBefore > this.limits.messages)
        this.pause("flood", MINUTE)
      this.messagesBefore = messages
      if (now - this.prunedTs >= DAY) {
        this.prunedTs = now
        await this.archive.prune(now)
      }
      this.folderBytes = await bytesIn(dir)
      const free = await freeBytes(dir)
      if (
        this.folderBytes > this.limits.folderBytes ||
        (free !== null && free < minFreeBytes)
      )
        this.pause("disk full", MINUTE)
    } catch (error) {
      this.options.log(
        "warn",
        `The fast feeds could not look at their folder: ${sentence(reasonOf(error))}`
      )
    } finally {
      this.looking = false
    }
  }

  status(): FastStatus {
    return {
      ts: this.now(),
      feeds: this.feed.status(),
      paused: this.paused?.cause ?? null,
      lastMinute: this.rates,
      folderMb: Math.round(this.folderBytes / MB),
      copies: this.archive.status(),
    }
  }

  get isStopped(): boolean {
    return this.stopped
  }

  /** Everything so far on the disk, and every finished hour copied or waiting for a retry. */
  async settled(): Promise<void> {
    await this.journal.flush()
    await this.archive.settled()
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    for (const cancel of this.cancels.splice(0)) cancel()
    this.feed.stop()
    try {
      const reason = "the recorder stops"
      this.write({ t: "stop", ts: null, seenTs: this.now(), reason })
      await this.journal.close()
      await this.archive.stop()
    } finally {
      this.lock.release()
    }
  }
}
