/** A WebSocket that tests can talk through: it records what was sent and delivers what they say. */
import type { SocketConstructor, SocketLike } from "./socket"

type Listener = (event: unknown) => void

export class FakeSocket implements SocketLike {
  readonly sent: unknown[] = []
  closed = false
  private readonly listeners = new Map<string, Listener[]>()

  constructor(readonly url: string) {}

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }

  close(): void {
    this.closed = true
  }

  emit(type: "open" | "message" | "close" | "error", event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  say(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) })
  }
}

/** A constructor to inject, and every socket it has made so far, oldest first. */
export function fakeSockets(): {
  WebSocket: SocketConstructor
  made: FakeSocket[]
} {
  const made: FakeSocket[] = []
  return {
    made,
    WebSocket: class extends FakeSocket {
      constructor(url: string) {
        super(url)
        made.push(this)
      }
    },
  }
}
