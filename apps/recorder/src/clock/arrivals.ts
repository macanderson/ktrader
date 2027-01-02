/**
 * When each message from outside arrived: taken before anybody has read it, to the microsecond.
 * The recorder of Kalshi and the one of the fast feeds each have one of these.
 */
import type {
  SocketConstructor,
  SocketLike,
} from "@ktrader/feeds/exchanges/socket"
import type { Clock } from "@ktrader/live/clock"

import type { Line } from "../format"
import type { ClockSource } from "./watch"

const MESSAGES: readonly Line["t"][] = [
  "delta",
  "trade",
  "market",
  "index",
  "spot",
  "quote",
  "print",
  "halt",
]

/** Whether a line is a message from outside. Our own copy of a book is not. */
const isMessage = (line: Line): boolean =>
  line.t === "snapshot" ? line.src === "kalshi" : MESSAGES.includes(line.t)

export class Arrivals {
  private lastNow = 0
  /** When the message that is being handled arrived. Null between two messages. */
  private arrival: { ts: number; us: number | undefined } | null = null

  constructor(
    private readonly clock: Pick<Clock, "now">,
    /** Gives the microseconds. Without it no line has any. */
    private readonly source: Pick<ClockSource, "after"> | undefined
  ) {}

  /**
   * This clock never runs backwards, so the lines of a file are always in order. It stands
   * still while a message is handled: whatever comes of it happened when it arrived.
   */
  readonly now = (): number =>
    this.arrival?.ts ??
    (this.lastNow = Math.max(this.lastNow, this.clock.now()))

  /** Every message from outside comes in here, before anybody has read it. */
  readonly onArrival = (handle: () => void): void => {
    const ts = this.now()
    this.arrival = { ts, us: this.source?.after(ts) }
    try {
      handle()
    } finally {
      this.arrival = null
    }
  }

  /** The line with the microseconds of its message. Other lines have none: they came from nobody. */
  stamped(line: Line): Line {
    const us = this.arrival?.us
    return us !== undefined && isMessage(line) ? { ...line, seenUs: us } : line
  }

  /** The same socket, whose messages come in through `onArrival`. */
  socket(Socket: SocketConstructor): SocketConstructor {
    const { onArrival } = this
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
}
