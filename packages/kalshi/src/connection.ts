/**
 * One signed connection to Kalshi's socket that keeps a set of channels open. It
 * subscribes, adds and removes markets, notices skipped messages, silence and
 * refusals, and starts again after a disconnect. What the messages mean is up to
 * the caller. Server only.
 */
import type { Agent } from "node:http"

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
  /** Messages went missing or the channel closed. What was built from them can no longer be trusted. */
  onBreak?: () => void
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
  /** The end, once. With the status when Kalshi turned the line down. */
  onClose: (refusal: number | null) => void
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

export interface ConnectionOptions {
  url: string
  credentials: KalshiCredentials
  channels: readonly Channel[]
  /** For networks that need a proxy. */
  agent?: Agent
  now?: () => number
  /** From 0 up to 1, for the pauses. The real thing unless told otherwise. */
  random?: () => number
  /** Kalshi's socket at `url` unless told otherwise. */
  dial?: Dial
  timers?: Timers
  timing?: Partial<Timing>
  /** Kalshi answered a `ping`, so `asOfTs` has moved on. */
  onPong?: () => void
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
/** The line is given up after three commands without an answer, so there are never more to remember. */
const UNANSWERED_KEPT = 3

export class Connection {
  isOpen = false
  /** When the last message or ping arrived. */
  heardTs: number | null = null
  /** When Kalshi sent the last message on this connection, by its own clock. Null when it did not say. */
  sentTs: number | null = null
  /** Why the last attempt failed, as one sentence. */
  problem: string | null = null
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
  /** The latest moment that an answered ping vouches for. */
  private provenTs: number | null = null
  /** Between Kalshi's clock when it sent a message and ours when it came, for the latest ones. Below zero when our clock is behind. */
  private delays: number[] = []
  private stopTicking: (() => void) | undefined
  private stopRetrying: (() => void) | undefined

  constructor(private readonly options: ConnectionOptions) {
    this.now = options.now ?? Date.now
    this.random = options.random ?? (() => Math.random())
    this.dial = options.dial ?? ((events) => this.dialKalshi(events))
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

  /** How long the latest messages were on their way. */
  get delayMs(): number | null {
    const sorted = [...this.delays].sort((a, b) => a - b)
    const middle = sorted[Math.floor(sorted.length / 2)]
    return middle === undefined ? null : Math.max(0, middle)
  }

  /**
   * Up to when everything Kalshi sent has arrived, by its own clock where it
   * says the time. A message moves this on, and so does the answer to a `ping`.
   * Null before the first connection.
   */
  get asOfTs(): number | null {
    const { sentTs, heardTs, provenTs } = this
    const saidTs = sentTs ?? heardTs
    return saidTs === null ? null : Math.max(saidTs, provenTs ?? -Infinity)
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
    const line = this.dial({
      onOpen: () => {
        this.isOpen = true
        this.refusals = 0
        this.problem = null
        this.sentTs = this.provenTs = this.asked = null
        this.delays = []
        this.openedTs = this.heardTs = this.now()
        this.stopTicking = this.timers.every(this.timing.tickMs, () => {
          this.tick()
        })
        this.tick()
      },
      onPing: () => {
        this.heardTs = this.now()
      },
      onPong: (text) => {
        if (this.line === line) this.answered(text)
      },
      onMessage: (text) => {
        // Several messages arrive in one piece, and handling one of them may have stopped us.
        if (this.line === line) this.receive(text)
      },
      onClose: (refusal) => {
        if (this.line === line) this.closed(refusal)
      },
    })
    this.line = line
  }

  private dialKalshi(events: LineEvents): Line {
    const { url, credentials, agent } = this.options
    let refusal: number | null = null
    const socket = new WebSocket(url, {
      // Signed right before dialing: Kalshi turns down a signature older than 30 seconds.
      headers: authHeaders(credentials, "GET", SOCKET_SIGN_PATH, this.now()),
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
      socket.terminate()
    })
    // Always followed by "close", which does the work.
    socket.on("error", () => undefined)
    socket.on("close", () => {
      events.onClose(refusal)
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

  /** Nothing carries over to the next connection: not the subscriptions, not the numbering. */
  private closed(refusal: number | null): void {
    this.stopTicking?.()
    this.line = null
    const wasOpen = this.isOpen
    this.isOpen = false
    for (const subscription of this.subscriptions.values()) {
      const { sid, channel } = subscription
      Object.assign(subscription, closedChannel())
      if (sid !== null) channel.onBreak?.()
    }
    if (!this.running) return

    if (wasOpen && this.now() - this.openedTs >= this.timing.stableMs)
      this.attempts = 0
    this.attempts += 1
    this.refusals = refusal === 401 || refusal === 403 ? this.refusals + 1 : 0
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
    if (now - (this.heardTs ?? now) > this.timing.silenceMs) {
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
    subscription.command = {
      id,
      action,
      tickers,
      sid,
      deadline: this.now() + this.timing.answerMs,
    }
    this.line?.send(JSON.stringify(message))
  }

  /**
   * Kalshi had our ping after it left here, so its answer vouches for that
   * moment and not for a later one. The shortest delay we know turns it into
   * Kalshi's time. No message is faster than that, so the result is never too late.
   *
   * This does not count as having heard something: Kalshi goes on pinging a quiet
   * line by itself, and when it stops doing so something is wrong.
   */
  private answered(text: string): void {
    const { asked, delays, provenTs } = this
    if (asked?.text !== text) return
    this.asked = null
    const ts = asked.ts - (delays.length > 0 ? Math.min(...delays) : 0)
    this.provenTs = Math.max(ts, provenTs ?? -Infinity)
    this.options.onPong?.()
  }

  private receive(text: string): void {
    this.heardTs = this.now()
    let frame: Frame
    try {
      frame = readFrame(text)
    } catch {
      // Not counted, so the next message of its channel shows the hole.
      return
    }
    if (frame.sentTs !== null) {
      // Until now the only clock was ours, and what it said does not compare.
      if (this.sentTs === null) this.provenTs = null
      this.sentTs = frame.sentTs
      this.delays.push(this.heardTs - frame.sentTs)
      if (this.delays.length > DELAYS_KEPT) this.delays.shift()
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
      if (skipped) owner.channel.onBreak?.()
    }
    try {
      this.handle(frame, owner)
    } catch (error) {
      if (!(error instanceof WireError)) throw error
      owner?.channel.onBreak?.()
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
    subscription.channel.onBreak?.()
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
