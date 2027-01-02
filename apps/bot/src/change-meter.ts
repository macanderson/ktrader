/**
 * Measures one bot: how many events came, how many looks they made, and how long it took from
 * an event to the decision and from there to the order. `EngineSpeed` says what each number is.
 *
 * It only counts and is never waited for. All times are those of a clock that nobody sets, and
 * in parts of a millisecond: most of what it measures is shorter than one.
 */
import { performance } from "node:perf_hooks"

import { middleAndSlow } from "@ktrader/core/records/order-delay"
import type { EngineSpeed } from "@ktrader/core/records/engine-speed"

const MINUTE = 60_000
/** Times that are kept of one minute. More of them would say the same. */
const MOST_TIMES = 5_000
/** Decisions whose orders have not left yet. One that is given up never does. */
const MOST_ORDERS = 100

/** What the thread and the process have used since they began. */
export interface Load {
  /** Milliseconds that the thread was at work. */
  busyMs: number
  /** Milliseconds of a processor that the process used. */
  cpuMs: number
  /** Bytes, right now. */
  memory: number
}

export interface ChangeMeterOptions {
  /** A steady clock in ms, with its parts: `performance.now`. */
  steady(): number
  load(): Load
}

/** What the trader tells it. */
export interface LookMeter {
  /** The rules decide now, on everything that has come so far. */
  begins(): void
  /** They have decided, and these orders go out. */
  decided(orders: readonly string[]): void
  /** A look that decided nothing, as while no run is on. What came before it is answered. */
  skipped(): void
  /** A rule wanted to buy, and the cap of its pace held it back. */
  capped(): void
  /** An order was handed to the place to trade. */
  left(clientId: string): void
}

interface Counts {
  events: number
  looks: number
  answered: number
  capped: number
  toDecision: number[]
  toOrder: number[]
}

const noCounts = (): Counts => ({
  ...{ events: 0, looks: 0, answered: 0, capped: 0 },
  ...{ toDecision: [], toOrder: [] },
})

const note = (times: number[], ms: number): void => {
  if (times.length < MOST_TIMES) times.push(ms)
}

export class ChangeMeter implements LookMeter {
  private counts = noCounts()
  /** When the oldest event came that no look has answered. */
  private waitingSince: number | null = null
  /** The same for the look that is under way. */
  private answering: number | null = null
  private readonly decidedAt = new Map<string, number>()
  private began: { ts: number; at: number; load: Load } | null = null
  private last: EngineSpeed | null = null

  constructor(private readonly options: ChangeMeterOptions) {}

  /** An event came that is about the bot's markets. */
  hear(): void {
    this.counts.events++
    this.waitingSince ??= this.options.steady()
  }

  begins(): void {
    this.counts.looks++
    this.answering = this.waitingSince
    this.waitingSince = null
  }

  decided(orders: readonly string[]): void {
    const at = this.options.steady()
    if (this.answering !== null) {
      this.counts.answered++
      note(this.counts.toDecision, at - this.answering)
      this.answering = null
    }
    for (const clientId of orders) this.decidedAt.set(clientId, at)
    for (const clientId of this.decidedAt.keys()) {
      if (this.decidedAt.size <= MOST_ORDERS) return
      this.decidedAt.delete(clientId)
    }
  }

  skipped(): void {
    this.waitingSince = null
  }

  capped(): void {
    this.counts.capped++
  }

  left(clientId: string): void {
    const at = this.decidedAt.get(clientId)
    if (at === undefined) return
    this.decidedAt.delete(clientId)
    note(this.counts.toOrder, this.options.steady() - at)
  }

  /** The last whole minute. Null before the first one is over. Asked at every look, which also ends a minute. */
  report(now: number): EngineSpeed | null {
    const at = this.options.steady()
    const { began } = this
    if (began !== null && at - began.at < MINUTE) return this.last
    const load = this.options.load()
    if (began !== null) {
      const forMs = at - began.at
      const { events, looks, answered, capped, toDecision, toOrder } =
        this.counts
      this.last = {
        ...{ sinceTs: began.ts, forMs: Math.round(forMs) },
        ...{ events, looks, capped },
        joined: Math.max(0, events - answered),
        eventToDecision: middleAndSlow(toDecision),
        decisionToOrder: middleAndSlow(toOrder),
        threadBusy: (load.busyMs - began.load.busyMs) / forMs,
        cpu: (load.cpuMs - began.load.cpuMs) / forMs,
        memory: load.memory,
      }
    }
    this.began = { ts: now, at, load }
    this.counts = noCounts()
    return this.last
  }
}

/** What this thread and its process have used. */
export function threadLoad(): Load {
  const { user, system } = process.cpuUsage()
  return {
    busyMs: performance.eventLoopUtilization().active,
    cpuMs: (user + system) / 1_000,
    memory: process.memoryUsage.rss(),
  }
}
