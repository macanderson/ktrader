/** A clock that only moves when a test says so, with timers that fire in order. */
import type { Clock } from "@ktrader/live/clock"

interface Timer {
  at: number
  every: number | null
  run: () => void
}

export class ManualClock implements Clock {
  private readonly timers = new Set<Timer>()

  constructor(private ts: number) {}

  now(): number {
    return this.ts
  }

  every(ms: number, run: () => void): () => void {
    return this.add({ at: this.ts + ms, every: ms, run })
  }

  after(ms: number, run: () => void): () => void {
    return this.add({ at: this.ts + ms, every: null, run })
  }

  /** How many timers are waiting. */
  get waiting(): number {
    return this.timers.size
  }

  /** Moves ahead and runs every timer that falls due on the way, each at its own time. */
  advance(ms: number): void {
    const end = this.ts + ms
    for (;;) {
      let next: Timer | null = null
      for (const timer of this.timers)
        if (timer.at <= end && (!next || timer.at < next.at)) next = timer
      if (!next) break
      this.ts = Math.max(this.ts, next.at)
      if (next.every === null) this.timers.delete(next)
      else next.at += next.every
      next.run()
    }
    this.ts = end
  }

  private add(timer: Timer): () => void {
    this.timers.add(timer)
    return () => this.timers.delete(timer)
  }
}
