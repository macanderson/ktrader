/** An EventSource that tests can talk through. */
import type { LiveEvent } from "@ktrader/core"

import type { EventSourceConstructor, EventSourceLike } from "./stream"

type Listener = (event: { data?: unknown }) => void

export class FakeEventSource implements EventSourceLike {
  closed = false
  private readonly listeners = new Map<string, Listener[]>()

  constructor(readonly url: string) {}

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  close(): void {
    this.closed = true
  }

  emit(type: string, data?: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data })
  }

  say(event: LiveEvent): void {
    this.emit(event.type, JSON.stringify(event))
  }
}

/** A constructor to inject, and every connection it has made so far, oldest first. */
export function fakeEventSources(): {
  EventSource: EventSourceConstructor
  made: FakeEventSource[]
} {
  const made: FakeEventSource[] = []
  return {
    made,
    EventSource: class extends FakeEventSource {
      constructor(url: string) {
        super(url)
        made.push(this)
      }
    },
  }
}
