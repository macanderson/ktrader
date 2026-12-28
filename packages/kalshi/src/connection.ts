/**
 * One signed connection to Kalshi's socket that keeps a set of channels open. It
 * subscribes, adds and removes markets, notices skipped messages, silence and
 * refusals, and starts again after a disconnect. What the messages mean is up to
 * the caller. Server only.
 */
import type { Agent } from "node:http"

import { WebSocket } from "ws"
import type { RawData } from "ws"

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

export interface ConnectionOptions {
  url: string
  credentials: KalshiCredentials
  channels: readonly Channel[]
  /** For networks that need a proxy. */
  agent?: Agent
  now?: () => number
  timing?: Partial<Timing>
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
  /** Markets Kalshi has confirmed. */
  have: Set<string>
  /** Those of them that were unwanted for a while. They have to go even if they are wanted again. */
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
})

/** Error codes from Kalshi's socket documentation. */
const UNKNOWN_SUBSCRIPTION = 7
const UNKNOWN_CHANNEL = 8
const NOT_ALLOWED = 9
const TIMED_OUT = 18
const TOO_FAST = 27

/** Enough to see past one late message, few enough to notice quickly when all of them are. */
const DELAYS_KEPT = 20

export class Connection {
  isOpen = false
  /** When the last message or ping arrived. */
  heardTs: number | null = null
  /** When Kalshi sent the last message on this connection, by its own clock. Null when it did not say. */
  sentTs: number | null = null
  /** Why the last attempt failed, as one sentence. */
  problem: string | null = null
  private readonly now: () => number
  private readonly timing: Timing
  private readonly subscriptions: Map<string, Subscription>
  private socket: WebSocket | null = null
  private running = false
  private attempts = 0
  private openedTs = 0
  private lastId = 0
  /** How often in a row Kalshi turned the key down. */
  private refusals = 0
  private delays: number[] = []
  private ticking: NodeJS.Timeout | undefined
  private retrying: NodeJS.Timeout | undefined

  constructor(private readonly options: ConnectionOptions) {
    this.now = options.now ?? Date.now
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
    clearTimeout(this.retrying)
    const { socket } = this
    this.closed(null)
    socket?.terminate()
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
    return sorted[Math.floor(sorted.length / 2)] ?? null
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

  /** Asks for full order books again. */
  refresh(name: string, tickers: Iterable<string>): void {
    const subscription = this.find(name)
    for (const ticker of tickers)
      if (subscription.have.has(ticker)) subscription.refresh.add(ticker)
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
    this.socket = socket
    socket.on("open", () => {
      this.isOpen = true
      this.refusals = 0
      this.problem = null
      this.sentTs = null
      this.delays = []
      this.openedTs = this.heardTs = this.now()
      this.ticking = setInterval(() => {
        this.tick()
      }, this.timing.tickMs)
      this.tick()
    })
    socket.on("ping", () => {
      this.heardTs = this.now()
    })
    socket.on("message", (data) => {
      // Several messages arrive in one piece, and handling one of them may have stopped us.
      if (this.socket === socket) this.receive(data)
    })
    socket.on("unexpected-response", (_request, response) => {
      refusal = response.statusCode ?? 0
      socket.terminate()
    })
    // Always followed by "close", which does the work.
    socket.on("error", () => undefined)
    socket.on("close", () => {
      if (this.socket === socket) this.closed(refusal)
    })
  }

  /** Nothing carries over to the next connection: not the subscriptions, not the numbering. */
  private closed(refusal: number | null): void {
    clearInterval(this.ticking)
    this.socket = null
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
    this.retrying = setTimeout(
      () => {
        this.connect()
      },
      Math.max(least, this.pause(this.attempts))
    )
  }

  /** A random pause that gets longer with every failure, so that many clients do not all come back at once. */
  private pause(failures: number): number {
    const { retryMs, longestRetryMs } = this.timing
    return (
      Math.random() *
      Math.min(longestRetryMs, retryMs * 2 ** Math.min(failures - 1, 16))
    )
  }

  private tick(): void {
    const now = this.now()
    if (now - (this.heardTs ?? now) > this.timing.silenceMs) {
      this.socket?.terminate()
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
      this.send(subscription, action, tickers)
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
    const again = [...refresh].filter((ticker) => wanted.has(ticker))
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
    tickers: string[]
  ): void {
    const { channel, sid } = subscription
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
      deadline: this.now() + this.timing.answerMs,
    }
    this.socket?.send(JSON.stringify(message))
  }

  private receive(data: RawData): void {
    this.heardTs = this.now()
    let frame: Frame
    try {
      frame = readFrame((data as Buffer).toString("utf8"))
    } catch {
      // Not counted, so the next message of its channel shows the hole.
      return
    }
    if (frame.sentTs !== null) {
      this.sentTs = frame.sentTs
      this.delays.push(Math.max(0, this.heardTs - frame.sentTs))
      if (this.delays.length > DELAYS_KEPT) this.delays.shift()
    }
    const owner = [...this.subscriptions.values()].find(
      ({ sid, command }) =>
        (sid !== null && sid === frame.sid) ||
        (command !== null && command.id === frame.id)
    )
    if (owner && frame.seq !== null && frame.sid === owner.sid) {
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
        if (owner && frame.sid === owner.sid)
          this.ended(owner, owner.command?.action === "unsubscribe")
        return
      case "error":
        if (owner?.command?.id === frame.id) {
          const { code, words } = readError(frame.msg)
          this.failed(owner, owner.command, code, words)
        } else if (owner && frame.id === null) {
          // Not an answer but the end of the channel. An "unsubscribed" should follow, for a number we no longer know.
          this.ended(owner, false)
        }
        return
    }
    if (!owner) return
    // Kalshi answers a request for order books with the books themselves.
    if (
      frame.type === "orderbook_snapshot" &&
      owner.command?.action === "get_snapshot"
    )
      this.done(owner, owner.command, null)
    owner.channel.onMessage(frame)
  }

  private subscribed(frame: Frame): void {
    const row = asRow(frame.msg, "subscribed")
    const subscription = this.subscriptions.get(readText(row, "channel"))
    if (!subscription) return
    const sid = readNumber(row, "sid")
    const { command } = subscription
    if (command?.action === "subscribe") {
      this.done(subscription, command, sid)
      return
    }
    // The answer came after we stopped waiting for it. The next step adds the markets.
    subscription.sid = sid
    if (!subscription.channel.byMarket) subscription.channel.onOpen?.([])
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
    { action, tickers }: Command,
    code: number | null,
    words: string
  ): void {
    const now = this.now()
    const { have, waiting } = subscription
    subscription.command = null
    if (code === NOT_ALLOWED || code === UNKNOWN_CHANNEL) {
      subscription.refused = words
      return
    }
    if (code === UNKNOWN_SUBSCRIPTION) {
      this.ended(subscription, false)
      return
    }
    if (code === null || code === TIMED_OUT || code === TOO_FAST) {
      subscription.failures += 1
      const least = this.timing.spacingMs * (code === TOO_FAST ? 4 : 1)
      const pause = this.pause(subscription.failures)
      subscription.notBefore = now + Math.max(least, pause)
      // A connection that keeps quiet may look alive and still be of no use.
      if (code === null && subscription.failures >= 3) this.socket?.terminate()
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
    Object.assign(subscription, closedChannel(), {
      failures,
      notBefore: this.now() + pause,
    })
    subscription.channel.onBreak?.()
  }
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
