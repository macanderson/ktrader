/**
 * One signed connection to Kalshi's socket that keeps a set of channels open. It
 * subscribes, adds and removes markets, notices skipped messages, silence and
 * refusals, and starts again after a disconnect. What the messages mean is up to
 * the caller. Server only.
 */
import type { Agent } from "node:http"

import type { PingReport } from "@ktrader/core"
import { WebSocket } from "ws"

import { authHeaders, SOCKET_SIGN_PATH } from "./sign"
import type { KalshiCredentials } from "./sign"
import {
  asRow,
  optional,
  readFrame,
  readNumber,
  readText,
  WireError,
} from "./wire"
import type { Frame } from "./wire"

export interface Channel {
  name: string
  /** Sent along when subscribing. */
  params?: Record<string, unknown>
  /** Sent along when adding markets later. */
  addParams?: Record<string, unknown>
  /** Kalshi filters this channel by market: choose them with `want`. Other channels send everything. */
  byMarket?: boolean
  onMessage: (frame: Frame) => void
  /** Kalshi confirmed these markets. Happens again after every reconnect. */
  onOpen?: (tickers: string[]) => void
  /**
   * Messages went missing or the channel closed. What was built from them can no longer be trusted.
   * "unreadable": none is missing, but the last one that `onMessage` was given could not be read.
   */
  onBreak?: (why: "missing" | "unreadable") => void
}

export interface Timing {
  /** Kalshi pings after 10 quiet seconds, so this much silence means the connection is dead. */
  silenceMs: number
  /** The longest wait for the answer to a command. */
  answerMs: number
  /** The first pause after a failure. It doubles each time, up to `longestRetryMs`. */
  retryMs: number
  longestRetryMs: number
  /** The pause once Kalshi has refused the key twice. Asking faster would not change the answer. */
  refusedMs: number
  /** Between two commands on one channel. Kalshi turns down order book changes that come too fast. */
  spacingMs: number
  /** A connection that lasted this long was a good one: the next failure starts from the shortest pause. */
  stableMs: number
  tickMs: number
}

const TIMING: Timing = {
  silenceMs: 25_000,
  answerMs: 5_000,
  retryMs: 500,
  longestRetryMs: 30_000,
  refusedMs: 60_000,
  spacingMs: 250,
  stableMs: 30_000,
  tickMs: 200,
}

/** One open line to Kalshi. */
export interface Line {
  send: (text: string) => void
  /** Asks Kalshi for a sign of life. It sends the text back in a pong. */
  ping: (text: string) => void
  /** Hangs up without a goodbye. `onClose` follows. */
  cut: () => void
}

/** What a line tells the one who opened it. */
export interface LineEvents {
  onOpen: () => void
  /** Kalshi is there and has nothing to say. */
  onPing: () => void
  /** Kalshi's answer to our own ping, with the text we sent. */
  onPong: (text: string) => void
  onMessage: (text: string) => void
  /** The end, once. With the status when Kalshi turned the line down, and the time that its answer gives, to the second. */
  onClose: (refusal: number | null, theirTs?: number | null) => void
}

/**
 * Opens a line. It reports back later, never before it has returned. Tests pass
 * their own, so that nothing leaves this machine.
 */
export type Dial = (events: LineEvents) => Line

/** Timers. Tests pass their own, so that a long run takes no time. */
export interface Timers {
  /** Runs `run` once, `ms` from now. Returns how to call it off. */
  after: (ms: number, run: () => void) => () => void
  /** Runs `run` every `ms`. Returns how to stop it. */
  every: (ms: number, run: () => void) => () => void
}

export const REAL_TIMERS: Timers = {
  after(ms, run) {
    const timer = setTimeout(run, ms)
    return () => {
      clearTimeout(timer)
    }
  },
  every(ms, run) {
    const timer = setInterval(run, ms)
    return () => {
      clearInterval(timer)
    }
  },
}

/** What it takes to open a line to Kalshi's socket. */
export interface DialOptions {
  url: string
  credentials: KalshiCredentials
  /** For networks that need a proxy. */
  agent?: Agent
  /** What Kalshi's clock shows, as well as we know. */
  now: () => number
}

/** Every connection that is given these adds to them. */
export type PingCounts = Omit<PingReport, "sinceTs">

/** For a caller that goes by Kalshi's time: its clock without that correction, and where to say how large it has to be. */
export interface ClockMeasure {
  /** The caller's `now` before it was corrected. It may never go back. */
  base: () => number
  /** By how much the caller corrects it. Null until it was measured. The caller need not believe what this connection says. */
  ahead: () => number | null
  /** Kalshi's clock is `ms` ahead of `base`, below zero when it is behind. The true difference may be larger by `doubtMs`, so further from zero. */
  set: (ms: number, doubtMs?: number) => void
  /**
   * What an answer over REST says of the same difference, to the second: at least `least`,
   * and `most` at most. It comes from another server than the socket's messages. An answer
   * out of a cache makes both too small, never too large.
   */
  witness?: (least: number, most: number) => void
  pings?: PingCounts
}

/** Opens a signed line to Kalshi's socket. */
export function dialKalshi(
  { url, credentials, agent, now }: DialOptions,
  events: LineEvents
): Line {
  let refusal: number | null = null
  let theirTs: number | null = null
  const socket = new WebSocket(url, {
    // Signed right before dialing: Kalshi turns down a signature older than 30 seconds.
    headers: authHeaders(credentials, "GET", SOCKET_SIGN_PATH, now()),
    agent,
    handshakeTimeout: 10_000,
    // Many small messages: unpacking each one costs more than it saves.
    perMessageDeflate: false,
  })
  socket.on("open", events.onOpen)
  socket.on("ping", events.onPing)
  socket.on("pong", (data) => {
    events.onPong(data.toString("utf8"))
  })
  socket.on("message", (data) => {
    events.onMessage((data as Buffer).toString("utf8"))
  })
  socket.on("unexpected-response", (_request, response) => {
    refusal = response.statusCode ?? 0
    theirTs = Date.parse(response.headers.date ?? "") || null
    socket.terminate()
  })
  // Always followed by "close", which does the work.
  socket.on("error", () => undefined)
  socket.on("close", () => {
    events.onClose(refusal, theirTs)
  })
  return {
    send: (text) => {
      socket.send(text)
    },
    ping: (text) => {
      socket.ping(text)
    },
    cut: () => {
      socket.terminate()
    },
  }
}

export interface ConnectionOptions {
  url: string
  credentials: KalshiCredentials
  channels: readonly Channel[]
  /** For networks that need a proxy. */
  agent?: Agent
  now?: () => number
  /** Moves the caller's clock to Kalshi's time. Left out, `now` is only compared with it. */
  measure?: ClockMeasure
  /** From 0 up to 1, for the pauses. The real thing unless told otherwise. */
  random?: () => number
  /** Kalshi's socket at `url` unless told otherwise. */
  dial?: Dial
  timers?: Timers
  timing?: Partial<Timing>
  /** Kalshi answered a `ping`, so `asOfTs` has moved on. */
  onPong?: () => void
  /** Runs the handling of each message, which has just arrived and was not read yet. It has to call `handle` at once. */
  onArrival?: (handle: () => void) => void
}

type Action =
  | "subscribe"
  | "unsubscribe"
  | "add_markets"
  | "delete_markets"
  | "get_snapshot"

interface Command {
  id: number
  action: Action
  tickers: string[]
  /** The subscription it is about. Null for a subscribe, which has none yet. */
  sid: number | null
  /** When it left, by our clock. Null when that was set back since: then the answer proves nothing. */
  sentTs: number | null
  deadline: number
}

/** What is wanted from one channel and what Kalshi has confirmed. All but `wanted` ends with the connection. */
interface Subscription {
  readonly channel: Channel
  wanted: ReadonlySet<string>
  /** Kalshi's number for it, valid for one connection. */
  sid: number | null
  /** The last sequence number. Null until the first message, which sets the baseline. */
  seq: number | null
  /** Markets Kalshi has confirmed for `sid`. */
  have: Set<string>
  /**
   * Those of them that were unwanted for a while. They have to go even if they
   * are wanted again. Until they are back, nothing Kalshi says about them counts.
   */
  dropped: Set<string>
  /** Markets whose full order book has to be sent again. */
  refresh: Set<string>
  /** Kalshi answers one command at a time per channel, so only one is ever open. */
  command: Command | null
  notBefore: number
  failures: number
  /** The most markets to put in one command. One that Kalshi does not accept spoils all of them, so a refusal halves it. */
  batch: number
  /** Markets that were turned down, and when to try them again. */
  waiting: Map<string, number>
  /** Kalshi's words when the key may not read this channel. */
  refused: string | null
  /** Subscribe commands that got no answer in time. Kalshi may still carry them out. */
  unanswered: Command[]
  /** Subscriptions Kalshi opened next to `sid`. One is enough, so these are closed again. */
  strays: number[]
}

const closedChannel = (): Omit<Subscription, "channel" | "wanted"> => ({
  sid: null,
  seq: null,
  have: new Set(),
  dropped: new Set(),
  refresh: new Set(),
  command: null,
  notBefore: 0,
  failures: 0,
  batch: Infinity,
  waiting: new Map(),
  refused: null,
  unanswered: [],
  strays: [],
})

/** Error codes from Kalshi's socket documentation. */
const ALREADY_SUBSCRIBED = 6
const UNKNOWN_SUBSCRIPTION = 7
const UNKNOWN_CHANNEL = 8
const NOT_ALLOWED = 9
const TIMED_OUT = 18
const TOO_FAST = 27

/** Enough to see past one late message, few enough to notice quickly when all of them are. */
const DELAYS_KEPT = 20
/** How much two clocks may drift apart, as a share of the time that passes. Real ones do half of that at most. */
const DRIFT = 0.001
/** The clock is looked at with every tick, so when it moves on by more than this it was set. */
const LEAP_MS = 1_000
/** With more doubt than this about the difference between the clocks, nobody can say that they agree. */
const DOUBT_MS = 500
/** The time in the answer to a refused line has no milliseconds, and it took a while to get here. A clock that is off by more than this is wrong. */
const TOLD_MS = 5_000
/** A message whose date is further than this from what is known of the clocks has a wrong date, or what is known is wrong. */
const ODD_MS = 250
/** Longer than a message can wait at Kalshi on a line that has just begun, while an answer goes past it. */
const OVERTAKEN_MS = 10_000
/** How many messages have to agree on how far the clocks are apart. One alone can have a wrong date. */
const AGREED = 3
/** A line is given up when everything on it seemed to come this much too late for so long. */
const STALE_MS = 30_000
/** The line is given up after three commands without an answer, so there are never more to remember. */
const UNANSWERED_KEPT = 3

/** A limit on how far Kalshi's clock is ahead of ours, and when it was found. */
interface Limit {
  ms: number
  ts: number
}

/** How far a limit may have moved since it was found. */
const driftOf = ({ ts }: Limit, now: number): number => DRIFT * (now - ts)

export class Connection {
  isOpen = false
  /** When Kalshi sent the last message on this connection, by its own clock. Null when it did not say. */
  sentTs: number | null = null
  /** Why the last attempt failed, as one sentence. */
  problem: string | null = null
  /**
   * Our own clock, by which everything in here is dated. With `measure` it is the one
   * without the correction: on a corrected clock each measurement would find only what
   * the last one left over, and undo it. What the caller gets to see is dated by the
   * caller's clock: see `shift`.
   */
  private readonly now: () => number
  private readonly random: () => number
  private readonly dial: Dial
  private readonly timers: Timers
  private readonly timing: Timing
  private readonly subscriptions: Map<string, Subscription>
  private line: Line | null = null
  private running = false
  private attempts = 0
  private openedTs = 0
  private lastId = 0
  private lastPing = 0
  /** How often in a row Kalshi turned the key down. */
  private refusals = 0
  /** Our ping that has no answer yet, and when it left. */
  private asked: { text: string; ts: number } | null = null
  /** The latest moment that an answered ping vouches for, by Kalshi's clock where it says the time. */
  private pongTs: number | null = null
  /** When the last message or ping arrived, by our own clock. */
  private heard: number | null = null
  /** How far Kalshi's clock is ahead of ours by the answer to a refused line. Null when that is no news. */
  private toldAhead: number | null = null
  /** The latest time that our own clock has shown, and the caller's. */
  private lastNow = -Infinity
  private lastShown = -Infinity
  /** When the last question left that Kalshi has answered: a ping, a command, or the call that opened this line. By our clock. */
  private answeredTs: number | null = null
  /** The least that Kalshi's clock is ahead of ours: no message arrives before it was sent. */
  private leastAhead: Limit | null = null
  /** The most that it can be ahead: no answer leaves before the question was asked. */
  private mostAhead: Limit | null = null
  /** How many messages have agreed with these two limits. */
  private agreed = 0
  /** How many in a row have said that Kalshi's clock is further ahead than that. */
  private odd = 0
  /** Since when every message has seemed to be older than an answer that came before it. Null when the last one was not. */
  private lateSince: number | null = null
  /** How long the last message waited at Kalshi while an answer went past it. 0 when none did. */
  private waitedMs = 0
  /**
   * `provenTs` by our own clock.
   *
   * One message cannot tell a wrong clock from a long way here. A question can:
   * whatever arrives after its answer left Kalshi after the question left us.
   * So the difference between the clocks is at most the time on that message
   * minus the time of the question, and with that every later message gets a
   * date by our clock that is never too late. Null while nothing is proven.
   */
  private proven: number | null = null
  /** How often our clock was set back. Whatever was dated by it before then has no date any more. */
  setBacks = 0
  /** Between Kalshi's clock when it sent a message and ours when it came, for the latest ones. Below zero when our clock is behind. */
  private delays: number[] = []
  /** When the last of them came, by our own clock. */
  private delayedTs: number | null = null
  private stopTicking: (() => void) | undefined
  private stopRetrying: (() => void) | undefined

  constructor(private readonly options: ConnectionOptions) {
    const { measure } = options
    const read = measure?.base ?? options.now ?? Date.now
    this.now = () => {
      const now = read()
      if (measure) this.noteShown()
      if (now < this.lastNow) this.clockSetBack(this.lastNow - now)
      // It was set forward, or this computer slept. Proven times from before then seem older than they are, never younger.
      else if (this.isOpen && now - this.lastNow > LEAP_MS) this.forgetGap()
      this.lastNow = now
      return now
    }
    this.random = options.random ?? (() => Math.random())
    this.dial =
      options.dial ??
      ((events) =>
        dialKalshi({ ...options, now: () => this.theirNow() }, events))
    this.timers = options.timers ?? REAL_TIMERS
    this.timing = { ...TIMING, ...options.timing }
    this.subscriptions = new Map(
      options.channels.map((channel) => [
        channel.name,
        { channel, wanted: new Set(), ...closedChannel() },
      ])
    )
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.attempts = this.refusals = 0
    this.problem = null
    this.connect()
  }

  stop(): void {
    this.running = false
    this.stopRetrying?.()
    const { line } = this
    this.closed(null)
    line?.cut()
  }

  /**
   * Kalshi turned the key down, so trying again will hardly help. The first time
   * does not count: a computer that slept between signing and sending comes too
   * late with a perfectly good key.
   */
  get isRefused(): boolean {
    return this.refusals > 1
  }

  /** How long the latest messages were on their way. What is surely the clocks' doing does not count. */
  get delayMs(): number | null {
    const sorted = [...this.delays].sort((a, b) => a - b)
    const middle = sorted[Math.floor(sorted.length / 2)]
    return middle === undefined ? null : Math.max(0, middle + this.ahead)
  }

  /**
   * When the last message came that says how late it is. `delayMs` stays as it was after
   * that, also while the line is quiet and only pings and answers come, or is gone.
   */
  get delayTs(): number | null {
    return this.delayedTs === null ? null : this.delayedTs + this.shift
  }

  /**
   * How far Kalshi's clock is ahead of ours, at least. Below zero when it is
   * behind, 0 when the two may agree. Null while nobody can tell.
   */
  get clockGapMs(): number | null {
    const gap = this.clearGap()
    return gap && this.atLeastKnown(gap.ms) - this.shift
  }

  /** When the last message or ping arrived. */
  get heardTs(): number | null {
    return this.heard === null ? null : this.heard + this.shift
  }

  /**
   * Up to when everything Kalshi sent has arrived, by the clock of the caller, and
   * never later than what is proven. This is what the age of a price is counted from.
   * Null while nothing is proven.
   */
  get provenTs(): number | null {
    return this.proven === null ? null : this.proven + this.shift
  }

  /** How far the caller's clock is ahead of ours. */
  private get shift(): number {
    const { measure, now } = this.options
    return measure && now ? now() - measure.base() : 0
  }

  private get pings(): PingCounts | undefined {
    return this.options.measure?.pings
  }

  /** What Kalshi's clock shows, as well as we know. */
  private theirNow(): number {
    const now = this.now()
    return now + (this.toldAhead ?? this.ahead)
  }

  /** How far Kalshi's clock is ahead of ours, as well as we know. */
  private get ahead(): number {
    const ms = this.gap()?.ms
    return ms === undefined
      ? (this.options.measure?.ahead() ?? 0)
      : this.atLeastKnown(ms)
  }

  /**
   * `ms`, a word of this line on how far Kalshi's clock is ahead of ours, or what the
   * caller goes by when that is more. Messages that wait at Kalshi make its clock look
   * slower than it is, and nothing makes it look faster. So a line that says less than
   * is known has late messages, as long as the caller does not believe it.
   */
  private atLeastKnown(ms: number): number {
    return Math.max(ms, this.options.measure?.ahead() ?? -Infinity)
  }

  /**
   * When something happened by our own clock, and never later than what is
   * proven, from the time that Kalshi gives for it. Null while nobody can tell.
   */
  dated(theirTs: number): number | null {
    // Notices first when our clock was changed, because then nothing is known.
    this.now()
    const { mostAhead } = this
    if (!mostAhead) return null
    const ahead = this.atLeastKnown(mostAhead.ms)
    return theirTs - ahead - this.slackMs + this.shift
  }

  /** How far the clocks may have drifted since they were last compared. A `ping` makes a new comparison possible. */
  get slackMs(): number {
    const { mostAhead } = this
    return mostAhead ? DRIFT * Math.max(0, this.now() - mostAhead.ts) : 0
  }

  /** The smallest difference between the clocks that explains what was heard, and how much larger it may be. */
  private gap(): { ms: number; doubt: number } | null {
    if (!this.leastAhead || !this.mostAhead) return null
    const least = this.leastAhead.ms
    const most = Math.max(this.mostAhead.ms, least)
    return { ms: Math.max(least, Math.min(most, 0)), doubt: most - least }
  }

  /** The same when it says something. Null when the clocks may agree and may also be far apart, and as long as it rests on dates that one wrong message could have given. */
  private clearGap(): { ms: number; doubt: number } | null {
    const gap = this.agreed >= AGREED ? this.gap() : null
    const isDoubtful =
      !gap || (gap.doubt > DOUBT_MS && Math.abs(gap.ms) < 2 * DOUBT_MS)
    return isDoubtful ? null : gap
  }

  /**
   * Up to when everything Kalshi sent has arrived, by its own clock where it
   * says the time. A message moves this on, and so does the answer to a `ping`.
   * Null before the first connection.
   */
  get asOfTs(): number | null {
    const { sentTs, heard, pongTs } = this
    const saidTs = sentTs ?? heard
    if (saidTs === null) return null
    // As long as Kalshi says no time, both are by our own clock.
    const moved = sentTs === null ? this.shift : 0
    return Math.max(saidTs, pongTs ?? -Infinity) + moved
  }

  /**
   * Asks whether Kalshi has sent anything that is not here yet. On a quiet line
   * nothing else tells "no news" from "no connection". Messages and answers come
   * in the order in which they were sent, so an answer means that all from before
   * the question has arrived. One question at a time.
   */
  ping(): void {
    const now = this.now()
    const { asked, line } = this
    if (!this.isOpen || !line) return
    if (asked && now - asked.ts < this.timing.answerMs) return
    this.asked = { text: String(++this.lastPing), ts: now }
    if (this.pings) this.pings.sent++
    line.ping(this.asked.text)
  }

  /**
   * The markets to receive on a channel. Missing ones are added before the others
   * are removed. One that comes back after it was dropped starts from the beginning:
   * the caller has forgotten it, and Kalshi introduces only markets that are new.
   */
  want(name: string, tickers: Iterable<string>): void {
    const subscription = this.find(name)
    const { have, dropped, wanted: before } = subscription
    const wanted = new Set(tickers)
    subscription.wanted = wanted
    for (const ticker of have)
      if (!before.has(ticker) || !wanted.has(ticker)) dropped.add(ticker)
    this.step(subscription)
  }

  /** Asks for full order books again. Only of markets Kalshi has confirmed: of others it sends no changes. */
  refresh(name: string, tickers: Iterable<string>): void {
    const subscription = this.find(name)
    for (const ticker of tickers)
      if (isSettled(subscription, ticker)) subscription.refresh.add(ticker)
    this.step(subscription)
  }

  /** Whether Kalshi has confirmed a channel, or one market on it. */
  has(name: string, ticker?: string): boolean {
    const { sid, have } = this.find(name)
    return sid !== null && (ticker === undefined || have.has(ticker))
  }

  refusal(name: string): string | null {
    return this.find(name).refused
  }

  private find(name: string): Subscription {
    const subscription = this.subscriptions.get(name)
    if (!subscription) throw new Error(`No channel named ${name}`)
    return subscription
  }

  private connect(): void {
    const dialedTs = this.now()
    const line = this.dial({
      onOpen: () => {
        this.isOpen = true
        if (this.pings) this.pings.opened++
        this.refusals = 0
        this.problem = null
        this.sentTs = this.pongTs = this.asked = this.toldAhead = null
        this.forgetGap()
        this.openedTs = this.heard = this.now()
        // Nothing can come over a line before it was dialed, unless the clock was set back since.
        this.proven = this.answeredTs =
          dialedTs <= this.openedTs ? dialedTs : null
        this.stopTicking = this.timers.every(this.timing.tickMs, () => {
          this.tick()
        })
        this.tick()
      },
      onPing: () => {
        this.heard = this.now()
      },
      onPong: (text) => {
        if (this.line === line) this.answered(text)
      },
      onMessage: (text) => {
        // Several messages arrive in one piece, and handling one of them may have stopped us.
        if (this.line !== line) return
        const { onArrival } = this.options
        if (onArrival)
          onArrival(() => {
            this.receive(text)
          })
        else this.receive(text)
      },
      onClose: (refusal, theirTs = null) => {
        if (this.line !== line) return
        // In an outage a page from a cache can answer, with the time at which it was made.
        const { measure } = this.options
        const isKnown = (measure ? measure.ahead() : this.mostAhead) !== null
        if (theirTs !== null && (isKeyRefusal(refusal) || !isKnown))
          this.told(theirTs)
        this.closed(refusal)
      },
    })
    this.line = line
  }

  /**
   * Kalshi turned the line down and said what time it is. It takes no signature that is
   * more than half a minute off, so on a computer whose clock is, this is the only way to
   * ever get a line.
   */
  private told(theirTs: number): void {
    const known = this.theirNow()
    const now = this.now()
    if (Math.abs(theirTs - known) > TOLD_MS) this.toldAhead = theirTs - now
    this.options.measure?.set(this.toldAhead ?? known - now)
  }

  /** Nothing carries over to the next connection: not the subscriptions, not the numbering. */
  private closed(refusal: number | null): void {
    this.stopTicking?.()
    this.line = null
    const wasOpen = this.isOpen
    this.isOpen = false
    for (const subscription of this.subscriptions.values()) {
      const { sid, channel } = subscription
      Object.assign(subscription, closedChannel())
      if (sid !== null) channel.onBreak?.("missing")
    }
    if (!this.running) return

    if (wasOpen && this.now() - this.openedTs >= this.timing.stableMs)
      this.attempts = 0
    this.attempts += 1
    this.refusals = isKeyRefusal(refusal) ? this.refusals + 1 : 0
    this.problem =
      refusalNote(refusal) ??
      (wasOpen
        ? "The connection to Kalshi was lost."
        : "Kalshi cannot be reached.")
    const { refusedMs } = this.timing
    const least = this.isRefused
      ? refusedMs
      : refusal === 429
        ? Math.min(5_000, refusedMs)
        : 0
    this.stopRetrying = this.timers.after(
      Math.max(least, this.pause(this.attempts)),
      () => {
        this.connect()
      }
    )
  }

  /** A random pause that gets longer with every failure, so that many clients do not all come back at once. */
  private pause(failures: number): number {
    const { retryMs, longestRetryMs } = this.timing
    return (
      this.random() *
      Math.min(longestRetryMs, retryMs * 2 ** Math.min(failures - 1, 16))
    )
  }

  private tick(): void {
    const now = this.now()
    const isSilent = now - (this.heard ?? now) > this.timing.silenceMs
    // Either all of it waited for long at Kalshi, or what is known of the clocks is wrong. A new line begins without both.
    const isStale = now - (this.lateSince ?? now) > STALE_MS
    if (isSilent || isStale) {
      this.line?.cut()
      return
    }
    for (const subscription of this.subscriptions.values()) {
      const { command } = subscription
      if (command && now > command.deadline)
        this.failed(subscription, command, null, "Kalshi did not answer.")
      this.step(subscription)
    }
  }

  /** Sends the next command that brings a channel closer to what is wanted. */
  private step(subscription: Subscription): void {
    const { channel, wanted, have, dropped, refresh, waiting, command } =
      subscription
    const now = this.now()
    if (!this.isOpen || command || subscription.refused !== null) return
    if (now < subscription.notBefore) return

    const send = (action: Action, tickers: string[]): void => {
      this.send(subscription, action, tickers, subscription.sid)
    }
    const [stray] = subscription.strays
    if (stray !== undefined) {
      this.send(subscription, "unsubscribe", [], stray)
      return
    }
    if (!channel.byMarket) {
      if (subscription.sid === null) send("subscribe", [])
      return
    }
    const due = [...wanted].filter(
      (ticker) => !have.has(ticker) && now >= (waiting.get(ticker) ?? 0)
    )
    const next = due.slice(0, subscription.batch)
    if (subscription.sid === null) {
      if (next.length > 0) send("subscribe", next)
      return
    }
    if (wanted.size === 0) {
      send("unsubscribe", [...have])
      return
    }
    const again = [...refresh].filter((ticker) =>
      isSettled(subscription, ticker)
    )
    refresh.clear()
    const extra = [...have].filter(
      (ticker) => !wanted.has(ticker) || dropped.has(ticker)
    )
    if (again.length > 0) send("get_snapshot", again)
    else if (next.length > 0) send("add_markets", next)
    // Removing the last market would lift the filter and let in all of Kalshi.
    else if (extra.length > 0 && extra.length < have.size)
      send("delete_markets", extra)
    else if (extra.some((ticker) => wanted.has(ticker)))
      send("unsubscribe", extra)
  }

  private send(
    subscription: Subscription,
    action: Action,
    tickers: string[],
    sid: number | null
  ): void {
    const { channel } = subscription
    const markets = channel.byMarket ? { market_tickers: tickers } : {}
    const id = ++this.lastId
    const message =
      action === "subscribe"
        ? {
            id,
            cmd: action,
            params: { channels: [channel.name], ...channel.params, ...markets },
          }
        : action === "unsubscribe"
          ? { id, cmd: action, params: { sids: [sid] } }
          : {
              id,
              cmd: "update_subscription",
              params: {
                sids: [sid],
                action,
                ...(action === "add_markets" && channel.addParams),
                ...markets,
              },
            }
    const sentTs = this.now()
    const deadline = sentTs + this.timing.answerMs
    subscription.command = { id, action, tickers, sid, sentTs, deadline }
    this.line?.send(JSON.stringify(message))
  }

  /**
   * Kalshi had our ping after it left here, so its answer vouches for that
   * moment and not for a later one. The shortest delay we know turns it into
   * Kalshi's time. No message is faster than that, so the result is never too late.
   * When the last message had waited while an answer went past it, others may still wait.
   *
   * This does not count as having heard something: Kalshi goes on pinging a quiet
   * line by itself, and when it stops doing so something is wrong.
   */
  private answered(text: string): void {
    // The clock may have been set back since the question left.
    const now = this.now()
    const { asked, delays, pongTs, pings } = this
    if (asked?.text !== text) return
    this.asked = null
    if (pings) {
      pings.answered++
      pings.slowestMs = Math.max(pings.slowestMs, now - asked.ts)
    }
    const ts = asked.ts - (delays.length > 0 ? Math.min(...delays) : 0)
    // Without a delay this would be our time, which does not compare with Kalshi's.
    if (delays.length > 0 || this.sentTs === null)
      this.pongTs = Math.max(ts, pongTs ?? -Infinity)
    this.vouch(asked.ts, this.waitedMs)
    this.options.onPong?.()
  }

  /** Everything that Kalshi sent before `ts` has arrived, less what may still wait there, and whatever comes from now on left it later. By our clock. */
  private vouch(ts: number, waitedMs = 0): void {
    this.answeredTs = Math.max(ts, this.answeredTs ?? -Infinity)
    this.proven = Math.max(ts - waitedMs, this.proven ?? -Infinity)
  }

  /**
   * Dates a message by our clock, and corrects the caller's. `sentTs` is Kalshi's word on
   * when it left, `heardTs` when it came. False when that word is not to be believed.
   *
   * One message can have a wrong date. Taken at its word, one from the future would make
   * everything after it look old, and the caller's clock run ahead, until the line ends.
   * So the limits stand against it, until the third in a row says the same. As long as
   * fewer than three messages have agreed on the limits, the newest one counts.
   */
  private compareClocks(sentTs: number, heardTs: number): boolean {
    const { answeredTs, leastAhead, mostAhead } = this
    const drift = (limit: Limit): number => driftOf(limit, heardTs)
    const least = sentTs - heardTs
    /** By how much it would have arrived before it left. */
    const early = mostAhead ? least - mostAhead.ms - drift(mostAhead) : 0
    /** By how much it would have left before a question that was answered before it came. */
    const late =
      leastAhead && answeredTs !== null
        ? leastAhead.ms - drift(leastAhead) - (sentTs - answeredTs)
        : 0
    const isSure = this.agreed >= AGREED
    if (late > ODD_MS && (isSure || late <= OVERTAKEN_MS)) {
      // It waited at Kalshi while the answer went past it, and it is as late as the limits say.
      this.odd = 0
      this.noteDelay(-least, heardTs)
      this.prove(sentTs, heardTs)
      return true
    }
    if (early > ODD_MS && isSure && ++this.odd < AGREED) return false
    if (early > 0 || late > ODD_MS) {
      // A few milliseconds are no other clock.
      const agreed = early > ODD_MS || late > ODD_MS ? 0 : this.agreed
      this.forgetGap()
      this.agreed = agreed
      // Both were in the future.
      if (late > ODD_MS) this.pongTs = this.sentTs = null
    }
    this.agreed += 1
    this.odd = 0
    if (
      !this.leastAhead ||
      least >= this.leastAhead.ms - drift(this.leastAhead)
    )
      this.leastAhead = { ms: least, ts: heardTs }
    this.noteDelay(-least, heardTs)

    if (answeredTs !== null) {
      const most = sentTs - answeredTs
      // Below the least there can be: this message was overtaken on its way, and its time proves nothing.
      const isPossible = most >= this.leastAhead.ms - drift(this.leastAhead)
      const isCloser =
        !this.mostAhead || most <= this.mostAhead.ms + drift(this.mostAhead)
      if (isPossible && isCloser) this.mostAhead = { ms: most, ts: heardTs }
    }
    const gap = this.clearGap()
    if (gap) this.options.measure?.set(gap.ms, gap.doubt)
    this.prove(sentTs, heardTs)
    return true
  }

  /**
   * Moves `proven` on to when this message left. Back to it, when it left before a question
   * that was answered before it came: then answers go past what waits at Kalshi, and the
   * last ones have proven too much.
   */
  private prove(sentTs: number, heardTs: number): void {
    const { answeredTs, leastAhead, mostAhead } = this
    if (!leastAhead) return
    /** When it left, by our clock and at the latest. */
    const leftTs =
      sentTs - this.atLeastKnown(leastAhead.ms - driftOf(leastAhead, heardTs))
    const isOvertaken = answeredTs !== null && answeredTs - leftTs > ODD_MS
    this.waitedMs = isOvertaken ? heardTs - leftTs : 0
    this.lateSince = isOvertaken ? (this.lateSince ?? heardTs) : null
    if (!mostAhead) return
    const ts =
      sentTs - this.atLeastKnown(mostAhead.ms) - driftOf(mostAhead, heardTs)
    this.proven = isOvertaken ? ts : Math.max(ts, this.proven ?? -Infinity)
  }

  private noteDelay(ms: number, heardTs: number): void {
    this.delayedTs = heardTs
    this.delays.push(ms)
    if (this.delays.length > DELAYS_KEPT) this.delays.shift()
  }

  /** The caller's clock goes back when the last correction of it was too large. */
  private noteShown(): void {
    const shown = this.options.now?.() ?? 0
    if (shown < this.lastShown) this.setBacks += 1
    this.lastShown = shown
  }

  /** What was known about the difference between the clocks no longer holds. */
  private forgetGap(): void {
    this.leastAhead = this.mostAhead = null
    this.delays = []
    this.delayedTs = null
    this.agreed = this.odd = this.waitedMs = 0
    this.lateSince = null
  }

  /**
   * Our clock was set back by about `ms`, so no earlier time of ours proves anything
   * any more. The next question that is answered starts afresh. What only waits for a
   * time moves back with the clock, or it would wait until the old time comes round again.
   */
  private clockSetBack(ms: number): void {
    this.setBacks += 1
    this.proven = this.answeredTs = this.asked = null
    this.forgetGap()
    // As long as Kalshi says no time, this one is ours too.
    if (this.sentTs === null) this.pongTs = null
    if (this.heard !== null) this.heard -= ms
    this.openedTs -= ms
    for (const subscription of this.subscriptions.values()) {
      const { command, waiting } = subscription
      subscription.notBefore -= ms
      for (const [ticker, ts] of waiting) waiting.set(ticker, ts - ms)
      if (!command) continue
      command.sentTs = null
      command.deadline -= ms
    }
  }

  private receive(text: string): void {
    this.heard = this.now()
    let frame: Frame
    try {
      frame = readFrame(text)
    } catch {
      // Not counted, so the next message of its channel shows the hole.
      return
    }
    const { id } = frame
    const answered = [...this.subscriptions.values()].find(
      ({ command }) => command !== null && command.id === id
    )?.command
    if (answered && answered.sentTs !== null) this.vouch(answered.sentTs)
    const { sentTs } = frame
    if (sentTs !== null && this.compareClocks(sentTs, this.heard)) {
      // Until now the only clock was ours, and what it said does not compare.
      if (this.sentTs === null) this.pongTs = null
      // One that waited at Kalshi is news all the same. With its own date it would count as older than what is here.
      this.sentTs = Math.max(sentTs, this.sentTs ?? -Infinity)
    }
    const owner = [...this.subscriptions.values()].find(
      ({ sid, command, strays }) =>
        (frame.sid !== null &&
          (sid === frame.sid || strays.includes(frame.sid))) ||
        (command !== null && command.id === frame.id)
    )
    if (owner && frame.seq !== null && frame.sid === owner.sid) {
      // A repeat, or one that later ones overtook. What it says is known already or no longer true.
      if (owner.seq !== null && frame.seq <= owner.seq) return
      const skipped = owner.seq !== null && frame.seq !== owner.seq + 1
      owner.seq = frame.seq
      if (skipped) owner.channel.onBreak?.("missing")
    }
    try {
      this.handle(frame, owner)
    } catch (error) {
      if (!(error instanceof WireError)) throw error
      owner?.channel.onBreak?.("unreadable")
    }
  }

  /** Throws a `WireError` when the message cannot be read. */
  private handle(frame: Frame, owner: Subscription | undefined): void {
    switch (frame.type) {
      case "subscribed":
        this.subscribed(frame)
        return
      case "ok":
        if (owner?.command?.id === frame.id)
          this.done(owner, owner.command, frame.sid)
        return
      case "unsubscribed":
        if (owner && frame.sid === owner.sid) {
          const { command } = owner
          const asked =
            command?.action === "unsubscribe" && command.sid === owner.sid
          this.ended(owner, asked)
        } else if (owner && frame.sid !== null) this.strayGone(owner, frame.sid)
        return
      case "error":
        if (owner?.command?.id === frame.id) {
          const { code, words } = readError(frame.msg)
          this.failed(owner, owner.command, code, words)
        } else if (owner && frame.id === null && frame.sid === owner.sid) {
          // Not an answer but the end of the channel. An "unsubscribed" should follow, for a number we no longer know.
          this.ended(owner, false)
        } else if (owner && frame.id === null && frame.sid !== null) {
          this.strayGone(owner, frame.sid)
        }
        return
    }
    // Only one subscription of a channel counts. What another one sends is not ours to pass on.
    if (!owner || frame.sid !== owner.sid) return
    // Kalshi answers a request for order books with the books themselves.
    if (
      frame.type === "orderbook_snapshot" &&
      owner.command?.action === "get_snapshot"
    )
      this.done(owner, owner.command, null)
    // What Kalshi says about a market counts only while every change to it reaches us.
    const ticker = owner.channel.byMarket ? marketOf(frame) : null
    if (ticker !== null && !isSettled(owner, ticker)) return
    owner.channel.onMessage(frame)
  }

  private subscribed(frame: Frame): void {
    const row = asRow(frame.msg, "subscribed")
    const subscription = this.subscriptions.get(readText(row, "channel"))
    if (!subscription) return
    const sid = readNumber(row, "sid")
    const { command, unanswered, strays, channel } = subscription
    // The same answer once more.
    if (sid === subscription.sid || strays.includes(sid)) return
    const isAnswer =
      command?.action === "subscribe" &&
      (frame.id === null || frame.id === command.id)
    const late = unanswered.findIndex(({ id }) => id === frame.id)
    const [given] = late < 0 ? [] : unanswered.splice(late, 1)
    if (subscription.sid !== null) {
      // Kalshi opened a second subscription for a command it had carried out already.
      strays.push(sid)
      if (isAnswer) {
        subscription.command = null
        subscription.notBefore = this.now() + this.timing.spacingMs
      }
      return
    }
    if (isAnswer) {
      this.done(subscription, command, sid)
      return
    }
    // The answer came after we stopped waiting for it. It still says which markets Kalshi took.
    subscription.sid = sid
    if (given) {
      for (const ticker of given.tickers) subscription.have.add(ticker)
      channel.onOpen?.(given.tickers)
    } else if (!channel.byMarket) channel.onOpen?.([])
    // Whatever is still missing, the next step adds.
  }

  /** A subscription that we did not want is gone, or was never there. */
  private strayGone(subscription: Subscription, sid: number): void {
    const { strays, command } = subscription
    const at = strays.indexOf(sid)
    if (at >= 0) strays.splice(at, 1)
    if (command?.action === "unsubscribe" && command.sid === sid) {
      subscription.command = null
      subscription.notBefore = this.now() + this.timing.spacingMs
    }
  }

  private done(
    subscription: Subscription,
    { action, tickers }: Command,
    sid: number | null
  ): void {
    const { have, dropped, channel } = subscription
    subscription.command = null
    subscription.failures = 0
    subscription.notBefore = this.now() + this.timing.spacingMs
    switch (action) {
      case "subscribe":
      case "add_markets":
        subscription.sid ??= sid
        subscription.batch *= 2
        for (const ticker of tickers) {
          have.add(ticker)
          dropped.delete(ticker)
        }
        channel.onOpen?.(tickers)
        return
      case "delete_markets":
        for (const ticker of tickers) have.delete(ticker)
        return
      case "unsubscribe":
      case "get_snapshot":
    }
  }

  private failed(
    subscription: Subscription,
    command: Command,
    code: number | null,
    words: string
  ): void {
    const now = this.now()
    const { action, tickers } = command
    const { have, waiting, unanswered } = subscription
    subscription.command = null
    if (command.sid !== null && command.sid !== subscription.sid) {
      // Closing a subscription that we did not want. Any answer but silence means it is not worth another try.
      if (code !== null) this.strayGone(subscription, command.sid)
      else subscription.failures += 1
      subscription.notBefore = now + this.timing.spacingMs
      if (subscription.failures >= 3) this.line?.cut()
      return
    }
    if (code === NOT_ALLOWED || code === UNKNOWN_CHANNEL) {
      subscription.refused = words
      return
    }
    if (code === UNKNOWN_SUBSCRIPTION) {
      this.ended(subscription, false)
      return
    }
    if (code === ALREADY_SUBSCRIBED) {
      // Without its number the subscription Kalshi means is of no use, and only a new connection gets rid of it.
      if (subscription.sid === null) this.line?.cut()
      // With it, the next step adds what is missing.
      else subscription.notBefore = now + this.timing.spacingMs
      return
    }
    if (code === null && action === "subscribe") {
      unanswered.push(command)
      if (unanswered.length > UNANSWERED_KEPT) unanswered.shift()
    }
    if (code === null || code === TIMED_OUT || code === TOO_FAST) {
      subscription.failures += 1
      const least = this.timing.spacingMs * (code === TOO_FAST ? 4 : 1)
      const pause = this.pause(subscription.failures)
      subscription.notBefore = now + Math.max(least, pause)
      // A connection that keeps quiet may look alive and still be of no use.
      if (code === null && subscription.failures >= 3) this.line?.cut()
      return
    }

    subscription.notBefore = now + this.timing.spacingMs
    if (action === "delete_markets")
      // Kalshi drops finished markets by itself, and then does not find them.
      for (const ticker of tickers) have.delete(ticker)
    else if (action === "subscribe" || action === "add_markets") {
      if (tickers.length > 1) subscription.batch = Math.ceil(tickers.length / 2)
      else
        for (const ticker of tickers)
          waiting.set(ticker, now + this.timing.answerMs)
    }
  }

  /** A channel closed while the connection stays. If it is still wanted it is opened again after a pause. */
  private ended(subscription: Subscription, asked: boolean): void {
    const failures = asked ? 0 : subscription.failures + 1
    const pause = Math.max(this.timing.spacingMs, this.pause(failures + 1))
    // The line stays, so an answer that is still on its way can arrive, and a second subscription is still open.
    const { unanswered, strays } = subscription
    Object.assign(subscription, closedChannel(), {
      failures,
      notBefore: this.now() + pause,
      unanswered,
      strays,
    })
    subscription.channel.onBreak?.("missing")
  }
}

/**
 * Kalshi has confirmed the market and it is not on its way out, so every change
 * to it reaches us. Before that Kalshi may not have started to send its changes,
 * and after that it stops without a word.
 */
function isSettled(
  { have, dropped, wanted }: Subscription,
  ticker: string
): boolean {
  return have.has(ticker) && !dropped.has(ticker) && wanted.has(ticker)
}

/** The market a message is about. Null when it does not name one. */
function marketOf({ msg }: Frame): string | null {
  const ticker =
    typeof msg === "object" && msg !== null
      ? (msg as { market_ticker?: unknown }).market_ticker
      : null
  return typeof ticker === "string" ? ticker : null
}

/** Kalshi does not take the key, or the signature, and that is also what a wrong time makes of it. */
function isKeyRefusal(status: number | null): boolean {
  return status === 401 || status === 403
}

function refusalNote(status: number | null): string | null {
  if (status === null) return null
  if (status === 401)
    return "Kalshi refused the API key, or this computer's clock is wrong."
  if (status === 429) return "Kalshi says there are too many connections."
  return `Kalshi refused the connection (${status}).`
}

function readError(msg: unknown): { code: number; words: string } {
  const row = asRow(msg, "error")
  return {
    code: readNumber(row, "code"),
    words: optional(readText, row, "msg") ?? "refused",
  }
}
