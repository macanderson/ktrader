/**
 * The recorder as a whole: the three feeds, the write-ahead files, the copies,
 * the nightly check, the health report and the lock that keeps a second
 * recorder away from the same files.
 */
import { mkdirSync } from "node:fs"
import { rm } from "node:fs/promises"
import type { Agent } from "node:http"
import { join } from "node:path"

import type { Exchange } from "@ktrader/feeds/exchanges/exchange"
import type {
  SocketConstructor,
  SocketLike,
} from "@ktrader/feeds/exchanges/socket"
import type { Timing } from "@ktrader/kalshi/connection"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Clock } from "@ktrader/live/clock"

import { Archive } from "./archive"
import { ClockWatch } from "./clock/watch"
import type { ClockSource } from "./clock/watch"
import type { Config } from "./config"
import { isDiskFull } from "./disk"
import { inMaintenance, INDEX_STREAM, SPOT_STREAM } from "./families"
import type { Coin } from "./families"
import {
  DAY,
  dayAt,
  dayStart,
  HOUR,
  MINUTE,
  nightlyName,
  REPORT,
  SECOND,
  SERVER_HEALTH,
} from "./format"
import type { GapCause, Line } from "./format"
import { serveHealth, writeHealth } from "./health"
import type {
  FastReport,
  Health,
  HealthServer,
  PublishedHealth,
} from "./health"
import { IndexFeed } from "./index-feed"
import { Journal } from "./journal"
import type { ClosedHour } from "./journal"
import { KalshiFeed } from "./kalshi-feed"
import { BEAT_EVERY, takeLock } from "./lock"
import type { Lock } from "./lock"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"
import { runNightly } from "./nightly"
import { readNightlyLine, sendLine } from "./notify"
import { Room } from "./room"
import { checkVenueName } from "./sources"
import { SpotFeed } from "./spot-feed"
import { storedHours } from "./stored-hours"
import type { StoredHours } from "./stored-hours"

export interface RecorderOptions {
  config: Omit<Config, "credentials" | "secrets"> &
    Pick<Config, "credentials"> & { secrets?: readonly string[] }
  /** Kalshi's socket. */
  socketUrl: string
  rest: Pick<KalshiRest, "list" | "candles" | "trades">
  clock: Clock
  /** Says how far `clock` is off and gives its microseconds. Without it no file says anything of the clock. */
  clockSource?: ClockSource
  log: Log
  /** Free bytes on the disk that holds a folder. Null when unknown. */
  freeBytes: (dir: string) => Promise<number | null>
  /** 0 to 1. Spreads retries out. */
  random: () => number
  /** For the webhook of the nightly line. */
  fetch?: typeof globalThis.fetch
  sleep?: (ms: number) => Promise<void>
  /** For Kraken and Bitstamp. The platform's own unless given. */
  WebSocket?: SocketConstructor
  spotExchanges?: (coin: Coin) => Exchange[]
  /** What the fast feeds say, which run in a process of their own. Never makes `ok` false. */
  fast?: () => FastReport
  /** For networks that need a proxy to reach Kalshi. */
  agent?: Agent
  timing?: Partial<Timing>
  /** More than this many bytes waiting to be written means the disk cannot keep up. 64 MB unless given. */
  backlogLimitBytes?: number
}

const TICK = 250
const BACKLOG_LIMIT = 64 * 1024 * 1024
/** An exchange that sent no price for this long is a problem worth a word. */
const SPOT_LATE = MINUTE
/**
 * The recorder's clock stands still until a clock that was set back has caught up.
 * For some seconds that is fine. After a clock that was hours ahead, nothing would be
 * rolled, copied or checked for as long, so a new start is better.
 */
const LONGEST_STANDSTILL = MINUTE
const MB = 1024 * 1024

/** Whether a line is a message from outside. Our own copy of a book is not. */
const isMessage = (line: Line): boolean =>
  line.t === "snapshot"
    ? line.src === "kalshi"
    : ["delta", "trade", "market", "index", "spot", "halt"].includes(line.t)

/** The same socket, whose messages come in through `onArrival`. */
function arriving(
  Socket: SocketConstructor,
  onArrival: (handle: () => void) => void
): SocketConstructor {
  return class implements SocketLike {
    private readonly socket: SocketLike
    constructor(url: string) {
      this.socket = new Socket(url)
    }
    addEventListener: SocketLike["addEventListener"] = (type, listener) => {
      this.socket.addEventListener(
        type,
        type !== "message"
          ? listener
          : (event) => {
              onArrival(() => {
                listener(event)
              })
            }
      )
    }
    send(data: string): void {
      this.socket.send(data)
    }
    close(): void {
      this.socket.close()
    }
  }
}

export class Recorder {
  /** Resolves with the reason once the recorder has stopped, whoever stopped it. */
  readonly stopped: Promise<string>
  private resolveStopped: (reason: string) => void = () => undefined
  private readonly stopping = new AbortController()
  private readonly cancels: (() => void)[] = []
  private readonly streams: string[]
  private readonly startedTs: number
  private lastNow = 0
  /** When the message that is being handled arrived. Null between two messages. */
  private arrival: { ts: number; us: number | undefined } | null = null
  private readonly clockWatch: ClockWatch | null
  private journal!: Journal
  private archive!: Archive
  private kalshi!: KalshiFeed
  private index!: IndexFeed
  private spot!: SpotFeed
  private readonly made = { archive: false, journal: false, feeds: false }
  private server: HealthServer | null = null
  /** Why recording has stopped. Null while it runs. */
  private paused: GapCause | null = null
  private writeProblem: string | null = null
  private writeErrors = 0
  private freeMb: number | null = null
  private checkingDisk = false
  private readonly room: Room
  private secondTs = -Infinity
  private beatTs = -Infinity
  private minuteTs = -Infinity
  private prunedTs = -Infinity
  /** The problems of the last look at health, and those the log already has. */
  private seenProblems = new Set<string>()
  private readonly saidProblems = new Set<string>()
  private troubled = false
  private nightly: { day: string; line: string } | null = null
  private nightlyDay: string | null = null
  private nightlyTriedTs = -Infinity
  private nightlyRunning = false
  private publishing: Promise<void> | null = null

  private constructor(
    private readonly options: RecorderOptions,
    private readonly lock: Lock
  ) {
    this.stopped = new Promise((resolve) => {
      this.resolveStopped = resolve
    })
    this.streams = [...options.config.families, INDEX_STREAM, SPOT_STREAM]
    this.clockWatch =
      options.clockSource === undefined
        ? null
        : new ClockWatch(options.clockSource, (reading) => {
            // Nothing is written while recording has stopped, and a file says so by its gap.
            if (this.paused !== null || this.stopping.signal.aborted)
              return false
            const stamp = { ts: null, seenTs: this.now() }
            for (const stream of this.streams)
              this.write(stream, { t: "clock", ...stamp, ...reading })
            return true
          })
    this.startedTs = this.now()
    const status = join(options.config.dataDir, "status")
    this.room = new Room(join(status, "disk.json"))
    this.nightly = readNightlyLine(status)
  }

  /**
   * Takes the lock, picks up what an earlier run left behind and starts
   * recording. Throws a `LockError` when another recorder holds the folder.
   */
  static async start(options: RecorderOptions): Promise<Recorder> {
    const { dataDir } = options.config
    mkdirSync(dataDir, { recursive: true })
    const lock = takeLock(dataDir, options.clock.now())
    const recorder = new Recorder(options, lock)
    try {
      await recorder.begin()
    } catch (error) {
      await recorder.stop(`it could not start: ${reasonOf(error)}`)
      throw error
    }
    return recorder
  }

  /**
   * The recorder's clock never runs backwards, so the lines of a file are always in order.
   * It stands still while a message is handled: whatever comes of it happened when it arrived.
   */
  private readonly now = (): number =>
    this.arrival?.ts ??
    (this.lastNow = Math.max(this.lastNow, this.options.clock.now()))

  /** Every message from outside comes in here, before anybody has read it. */
  private readonly onArrival = (handle: () => void): void => {
    const ts = this.now()
    this.arrival = { ts, us: this.options.clockSource?.after(ts) }
    try {
      handle()
    } finally {
      this.arrival = null
    }
  }

  /** The line with the microseconds of its message. Other lines have none: they came from nobody. */
  private stamped(line: Line): Line {
    const us = this.arrival?.us
    return us !== undefined && isMessage(line) ? { ...line, seenUs: us } : line
  }

  /** Every line goes through here on its way to the write-ahead file. */
  private readonly write = (stream: string, line: Line): void => {
    try {
      // The last guard: a price from an exchange this project may not use is never written.
      if (line.t === "spot" || line.t === "halt") checkVenueName(line.venue)
    } catch (error) {
      this.options.log(
        "error",
        `A line was thrown away: ${sentence(reasonOf(error))}`
      )
      return
    }
    try {
      this.journal.write(stream, this.stamped(line))
    } catch (error) {
      this.onWriteError(error)
    }
  }

  private async begin(): Promise<void> {
    const { options, now, write } = this
    const { config, clock, log, agent, timing } = options
    const { dataDir, credentials, families } = config
    mkdirSync(join(dataDir, "status"), { recursive: true })
    // Before there is a file, so that each one begins with it. It takes about 2 ms, and a second at most.
    await this.clockWatch?.start()

    this.archive = await Archive.open({
      dir: join(dataDir, "spool"),
      primary: config.primary,
      second: config.second,
      clock,
      random: options.random,
      log,
    })
    this.made.archive = true
    const { journal, recovered } = await Journal.open(
      {
        dir: join(dataDir, "wal"),
        onClosed: (closed) => {
          this.onClosed(closed)
        },
        onError: (error) => {
          this.onWriteError(error)
        },
      },
      now()
    )
    this.journal = journal
    this.made.journal = true
    const cut = [...recovered.values()].reduce(
      (sum, { cutBytes }) => sum + cutBytes,
      0
    )
    if (recovered.size > 0)
      log(
        "info",
        `Found the files of an earlier run. The time since then is marked as a gap${cut > 0 ? `, and ${cut} bytes of a half-written line were cut off` : ""}.`
      )

    const { onArrival } = this
    const link = {
      credentials,
      url: options.socketUrl,
      agent,
      timing,
      onArrival,
    }
    this.kalshi = new KalshiFeed({
      ...link,
      rest: options.rest,
      families,
      write,
      now,
      log,
      verifyMs: config.verifyMs,
      listMs: config.listMs,
    })
    this.index = new IndexFeed({
      ...link,
      ids: config.indexIds,
      write,
      now,
      log,
    })
    this.spot = new SpotFeed({
      coins: config.coins,
      write,
      now,
      WebSocket: arriving(options.WebSocket ?? WebSocket, onArrival),
      exchanges: options.spotExchanges,
    })
    this.made.feeds = true
    for (const family of families)
      journal.add(family, () => {
        this.startHour(family)
        this.kalshi.contracts.startHour(family)
      })
    journal.add(INDEX_STREAM, () => {
      this.startHour(INDEX_STREAM)
      this.index.startHour()
    })
    journal.add(SPOT_STREAM, () => {
      this.startHour(SPOT_STREAM)
      this.spot.startHour()
    })
    // Every file gets its header before the feeds say anything.
    journal.roll(now())

    const lastSeen = (stream: string): number | null =>
      recovered.get(stream)?.lastSeenTs ?? null
    this.kalshi.start(lastSeen)
    this.index.start(lastSeen(INDEX_STREAM))
    this.spot.start(lastSeen(SPOT_STREAM))

    if (config.healthPort > 0) {
      this.server = await serveHealth(config.healthPort, () => this.health())
      log(
        "info",
        `Health is at http://127.0.0.1:${this.server.port}/health and in ${this.healthPath}.`
      )
    }
    this.cancels.push(
      clock.every(config.flushMs, () => {
        void this.flush()
      }),
      clock.every(TICK, () => {
        this.tick()
      })
    )
    log(
      "info",
      `Recording ${families.join(", ")}, the official index and prices from Kraken and Bitstamp. Copies go to the ${config.primary.label}${config.second ? ` and the ${config.second.label}` : ". There is no second copy"}.`
    )
    this.tick()
  }

  /** The top of a new file, right after its header. */
  private startHour(stream: string): void {
    const reading = this.clockWatch?.repeated()
    if (reading && this.paused === null)
      this.write(stream, {
        t: "clock",
        ts: null,
        seenTs: this.now(),
        ...reading,
      })
  }

  /** How many things are held in memory, for the memory check. */
  get held(): number {
    return (
      this.kalshi.held +
      this.index.held +
      this.spot.held +
      this.archive.held +
      this.journal.openFiles
    )
  }

  /** Resolves when everything recorded so far is on disk and every finished hour is copied or waits for a retry. */
  async settled(): Promise<void> {
    await this.journal.flush()
    await this.archive.settled()
  }

  /** The port of the health endpoint. Null when it is off. */
  get healthPort(): number | null {
    return this.server?.port ?? null
  }

  get healthPath(): string {
    return join(this.options.config.dataDir, "status", "health.json")
  }

  /** How the recorder is doing right now. */
  health(): Health {
    const now = this.now()
    const { config } = this.options
    const kalshi = this.kalshi.status()
    const index = this.index.status()
    const spot = this.spot.status()
    const extra = this.options.fast?.()
    const copies = this.archive.status()
    const clock = this.clockWatch?.status()
    const problems: string[] = []
    if (this.stopping.signal.aborted) problems.push("The recorder is stopping.")
    if (this.paused === "disk full")
      problems.push(
        `Recording has stopped, because the disk is nearly full: ${this.freeMb ?? 0} MB are free and ${Math.round(config.minFreeBytes / MB)} MB are needed. Free some space. Recording starts again by itself.`
      )
    if (this.paused === "slow consumer")
      problems.push(
        "Recording has stopped, because the disk cannot keep up with writing. It starts again by itself once the backlog is written."
      )
    if (this.writeProblem !== null)
      problems.push(
        `Writing to ${config.dataDir} fails: ${sentence(this.writeProblem)} Check the disk.`
      )
    problems.push(...kalshi.problems, ...index.problems)
    const late = Object.entries(spot)
      .filter(([, lastTs]) => now - (lastTs ?? this.startedTs) > SPOT_LATE)
      .map(([key]) => key.replace(":", " "))
    if (late.length > 0)
      problems.push(`No prices are arriving from ${late.join(", ")}.`)
    problems.push(...copies.problems)
    const full = this.room.warning(now, {
      lowBytes: config.lowFreeBytes,
      needBytes: config.minFreeBytes,
    })
    return {
      ok: problems.length === 0,
      ts: now,
      startedTs: this.startedTs,
      recording: this.paused === null && !this.stopping.signal.aborted,
      problems,
      warnings: [...(clock?.warnings ?? []), ...(full === null ? [] : [full])],
      notes: [
        ...(inMaintenance(now)
          ? ["Kalshi is down for its weekly maintenance. That is expected."]
          : []),
        ...index.notes,
        ...(extra?.notes ?? []),
      ],
      ...(clock && { clock: clock.health }),
      kalshi: {
        connected: kalshi.isOpen,
        markets: kalshi.markets,
        lastTs: kalshi.lastTs,
        delayMs: kalshi.delayMs,
      },
      index: index.lastTs,
      spot: { ...spot, ...extra?.spot },
      ...(extra && { fast: extra.fast }),
      disk: { freeMb: this.freeMb },
      copies,
      nightly: this.nightly,
    }
  }

  /**
   * Stops cleanly: a last line in every file, everything on disk, the lock
   * given back. The files of the running hour stay and are continued by the
   * next start.
   */
  async stop(reason: string): Promise<void> {
    if (this.stopping.signal.aborted) {
      await this.stopped
      return
    }
    const { log } = this.options
    this.stopping.abort()
    log("info", `Stopping, because ${sentence(reason)}`)
    for (const cancel of this.cancels.splice(0)) cancel()
    // What `begin` did not get to has nothing to close.
    const { made } = this
    try {
      if (made.feeds) {
        // First the feeds: what they still settle about a book belongs before the line that says it is over.
        this.kalshi.stop()
        this.index.stop()
        this.spot.stop()
        const stamp = { ts: null, seenTs: this.now() }
        for (const stream of this.streams)
          this.write(stream, { t: "stop", ...stamp, reason })
      }
      if (made.journal) await this.journal.close()
      if (made.archive) await this.archive.stop()
      if (made.feeds) {
        writeHealth(this.healthPath, this.health())
        await this.publishing
        await this.publish()
      }
      await this.server?.close()
    } catch (error) {
      log("error", `Stopping did not go cleanly: ${sentence(reasonOf(error))}`)
    } finally {
      this.lock.release()
      log("info", "Stopped.")
      this.resolveStopped(reason)
    }
  }

  /** A finished hour goes to the stores, unless another recorder still had that hour. */
  private onClosed(closed: ClosedHour): void {
    const { config, log } = this.options
    if (config.copyFrom === null || closed.hour >= config.copyFrom) {
      this.archive.add(closed)
      return
    }
    log(
      "info",
      `The hour ${closed.hour} of ${closed.stream} is not kept. This recorder keeps its hours from ${config.copyFrom} on.`
    )
    void rm(closed.path, { force: true }).catch(() => undefined)
  }

  /** Leaves the health report where the web app can read it. A store that is down is no news: health itself says so. */
  private async publish(): Promise<void> {
    const { config } = this.options
    if (config.healthStore === null) return
    const report: PublishedHealth = {
      ...this.health(),
      secondCopy: config.second !== null,
      hours: await this.storedHours(),
    }
    try {
      await config.healthStore.put(
        SERVER_HEALTH,
        new TextEncoder().encode(JSON.stringify(report))
      )
    } catch {
      // Tried again within a minute. The web app says how old the last report is.
    }
  }

  private async storedHours(): Promise<StoredHours[] | null> {
    const now = this.now()
    try {
      const days = [dayAt(now - DAY), dayAt(now)]
      return storedHours(
        await Promise.all(days.map((day) => this.archive.manifest(day))),
        this.streams,
        now,
        this.startedTs
      )
    } catch {
      return null
    }
  }

  private async flush(): Promise<void> {
    const before = this.writeErrors
    await this.journal.flush()
    if (this.writeErrors === before) this.writeProblem = null
  }

  private onWriteError(error: unknown): void {
    this.writeErrors += 1
    if (this.writeProblem === null)
      this.options.log(
        "error",
        `Writing to ${this.options.config.dataDir} failed: ${sentence(reasonOf(error))} The lines are kept and written again.`
      )
    this.writeProblem = reasonOf(error)
    if (isDiskFull(error)) this.pause("disk full")
  }

  private pause(cause: "disk full" | "slow consumer"): void {
    if (this.paused !== null) return
    this.paused = cause
    this.options.log(
      "error",
      cause === "disk full"
        ? "The disk is nearly full. Recording has stopped, so that no file is damaged. Free some space. Recording starts again by itself."
        : "The disk cannot keep up with writing. Recording has stopped until the backlog is written."
    )
    this.kalshi.pause(cause)
    this.index.pause(cause)
    this.spot.pause(cause)
  }

  private unpause(): void {
    if (this.paused === null) return
    this.paused = null
    this.options.log("info", "Recording again. The time in between is a gap.")
    this.kalshi.unpause()
    this.index.unpause()
    this.spot.unpause()
  }

  private tick(): void {
    if (this.stopping.signal.aborted) return
    const now = this.now()
    if (now - this.options.clock.now() > LONGEST_STANDSTILL) {
      void this.stop("the clock was set back")
      return
    }
    try {
      this.journal.roll(now)
      this.clockWatch?.tick()
      this.kalshi.tick()
      if (now - this.secondTs >= SECOND) {
        this.secondTs = now
        this.index.tick()
        this.checkBacklog()
      }
      if (now - this.beatTs >= BEAT_EVERY) {
        this.beatTs = now
        if (!this.lock.beat(now)) {
          this.options.log(
            "error",
            "Another recorder has taken over this folder. This one stops, so that the two never write the same files."
          )
          void this.stop("another recorder took over")
          return
        }
        void this.checkDisk()
        const health = this.health()
        writeHealth(this.healthPath, health)
        this.report(health)
      }
      if (now - this.minuteTs >= MINUTE) {
        this.minuteTs = now
        void this.checkNightly(now)
        this.publishing ??= this.publish().finally(() => {
          this.publishing = null
        })
        if (now - this.prunedTs >= DAY) {
          this.prunedTs = now
          void this.archive.prune(now).catch(() => undefined)
        }
      }
    } catch (error) {
      this.options.log(
        "error",
        `A round of housekeeping failed: ${sentence(reasonOf(error))} Trying again.`
      )
    }
  }

  /**
   * Says in the log what health says, once: a problem when it has lasted from
   * one look to the next, and the moment everything is fine again.
   */
  private report({ problems, warnings }: Health): void {
    const { log } = this.options
    const wrong = [...problems, ...warnings]
    for (const problem of wrong)
      if (this.seenProblems.has(problem) && !this.saidProblems.has(problem)) {
        this.saidProblems.add(problem)
        log("warn", problem)
      }
    for (const said of this.saidProblems)
      if (!wrong.includes(said)) this.saidProblems.delete(said)
    if (this.troubled && problems.length === 0)
      log("info", "Everything is being recorded again.")
    this.troubled = problems.some((problem) => this.saidProblems.has(problem))
    this.seenProblems = new Set(wrong)
  }

  private checkBacklog(): void {
    const backlog = this.journal.backlogBytes
    const limit = this.options.backlogLimitBytes ?? BACKLOG_LIMIT
    if (backlog > limit) this.pause("slow consumer")
    else if (this.paused === "slow consumer" && backlog < limit / 4)
      this.unpause()
  }

  private async checkDisk(): Promise<void> {
    if (this.checkingDisk) return
    this.checkingDisk = true
    try {
      const { config, freeBytes } = this.options
      const free = await freeBytes(config.dataDir)
      if (free === null || this.stopping.signal.aborted) return
      this.freeMb = Math.floor(free / MB)
      this.room.see(free, this.now())
      if (free < config.minFreeBytes) this.pause("disk full")
      // Some way above the line, so that it does not flip back and forth.
      else if (
        this.paused === "disk full" &&
        free >= config.minFreeBytes * 1.25
      )
        this.unpause()
    } finally {
      this.checkingDisk = false
    }
  }

  /** The day (UTC) whose check is due: the one before the last time the nightly hour struck. */
  private dueDay(now: number): string {
    const today = dayStart(dayAt(now))
    const struck = now >= today + this.options.config.nightlyUtcHour * HOUR
    return dayAt((struck ? today : today - DAY) - DAY)
  }

  private async checkNightly(now: number): Promise<void> {
    const day = this.dueDay(now)
    if (this.nightlyRunning || this.nightlyDay === day) return
    if (now - this.nightlyTriedTs < HOUR) return
    const { options, archive } = this
    const { config, log } = options
    this.nightlyRunning = true
    try {
      const manifest = await archive.manifest(day)
      const report = nightlyName(day, REPORT)
      if (manifest?.files.some(({ name }) => name === report)) {
        this.nightlyDay = day
        return
      }
      // Before the first day of recording there is nothing to check.
      const firstDay = await archive.firstDay()
      if (firstDay === null || firstDay > day) return
      // An earlier run's hours may still be on their way into the manifest.
      if (archive.status().unpacked > 0) return
      this.nightlyTriedTs = now
      const found = await runNightly({
        day,
        families: config.families,
        extraFamilies: config.extraFamilies,
        coins: Object.keys(config.indexIds),
        spot: Object.keys(this.spot.status()),
        rest: options.rest,
        manifest: (one) => archive.manifest(one),
        dir: join(config.dataDir, "spool"),
        save: (name) => archive.addFile(name),
        hasSecondCopy: config.second !== null,
        now: this.now,
        log,
        signal: this.stopping.signal,
      })
      const sent = await sendLine(found.line, {
        statusDir: join(config.dataDir, "status"),
        url: config.notifyUrl,
        topic: config.notifyTopic,
        secrets: config.secrets ?? [],
        fetch: options.fetch ?? fetch,
        sleep:
          options.sleep ??
          ((ms) =>
            new Promise((resolve) => {
              options.clock.after(ms, resolve)
            })),
        now: this.now,
        log,
      })
      this.nightly = { day, line: sent.line }
      this.nightlyDay = day
      log("info", sent.line)
    } catch (error) {
      if (!this.stopping.signal.aborted)
        log(
          "warn",
          `The nightly check for ${day} failed: ${sentence(reasonOf(error))} It is tried again in an hour.`
        )
    } finally {
      this.nightlyRunning = false
    }
  }
}
