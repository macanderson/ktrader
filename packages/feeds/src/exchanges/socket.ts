/** A WebSocket that comes back by itself. Runs in a browser worker and in Node. */
import { parseJson } from "../json"

/** The part of a WebSocket used here. The browser's, Node's and the `ws` package's all fit. */
export interface SocketLike {
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: unknown) => void
  ): void
  send(data: string): void
  close(): void
}

export type SocketConstructor = new (url: string) => SocketLike

export interface SocketOptions {
  url: string
  /** Sent every time a connection opens. */
  subscribe: readonly string[]
  /** Reconnect when nothing arrives for this long. */
  silenceMs: number
  WebSocket: SocketConstructor
  /** Measures the silence. The device's clock unless given. */
  now?: () => number
  /** Called with parsed JSON. Anything else is ignored. */
  onMessage(message: unknown): void
  /** The connection is gone and another one is on its way. */
  onDown(reason: string): void
}

export interface LiveSocket {
  /** Give up on this connection and open a new one. */
  restart(reason: string): void
  stop(): void
}

const FIRST_WAIT_MS = 1_000
/** Kraken bans an address that connects more than 150 times in ten minutes. */
const LONGEST_WAIT_MS = 30_000
/** A slow network needs longer to connect than a live connection may stay silent. */
const CONNECT_MS = 10_000
const CHECK_EVERY_MS = 1_000

export function openSocket(options: SocketOptions): LiveSocket {
  const { now = Date.now } = options
  let socket: SocketLike | null = null
  let startedAt = 0
  let heardAt: number | null = null
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | undefined

  function connect(): void {
    let current: SocketLike
    startedAt = now()
    heardAt = null
    try {
      current = new options.WebSocket(options.url)
    } catch {
      return lost("The connection could not be opened.")
    }
    socket = current
    // An abandoned socket can still speak while it closes, so each listener checks first.
    const isCurrent = () => socket === current
    current.addEventListener("open", () => {
      if (!isCurrent()) return
      for (const message of options.subscribe) current.send(message)
    })
    current.addEventListener("message", (event) => {
      if (!isCurrent()) return
      heardAt = now()
      const { data } = event as { data?: unknown }
      const message = typeof data === "string" ? parseJson(data) : undefined
      if (message !== undefined) options.onMessage(message)
    })
    current.addEventListener("error", () => {
      if (isCurrent()) lost("The connection failed.")
    })
    current.addEventListener("close", () => {
      if (isCurrent()) lost("The connection was closed.")
    })
  }

  function lost(reason: string): void {
    const old = socket
    socket = null
    // A connection that lasted earns a quick retry. One that keeps dying waits longer each time.
    if (now() - startedAt > LONGEST_WAIT_MS) failures = 0
    const wait = Math.min(FIRST_WAIT_MS * 2 ** failures, LONGEST_WAIT_MS)
    failures++
    clearTimeout(retry)
    // Up to half a wait earlier, so that many open pages do not all return at once.
    retry = setTimeout(connect, wait * (1 - Math.random() / 2))
    old?.close()
    options.onDown(reason)
  }

  const watchdog = setInterval(() => {
    if (!socket) return
    const deadline =
      heardAt === null ? startedAt + CONNECT_MS : heardAt + options.silenceMs
    if (now() > deadline)
      lost(heardAt === null ? "No answer." : "The connection went silent.")
  }, CHECK_EVERY_MS)

  connect()

  return {
    restart(reason) {
      if (socket) lost(reason)
    },
    stop() {
      const old = socket
      socket = null
      clearInterval(watchdog)
      clearTimeout(retry)
      old?.close()
    },
  }
}
