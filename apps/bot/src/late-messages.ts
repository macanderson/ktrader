/**
 * How late Kalshi's messages reached this thread, and whether the thread kept up, for the status
 * and the log alone. Nothing is decided by it.
 *
 * Every connection is late at once when the thread itself is: its event loop is the only one
 * that reads the messages, and it runs all bots on paper (`threads.ts`). Two numbers tell why.
 * `busy` is how much of the time the loop had work, and `processor` how much of it the thread
 * had a processor. Both near 100: our code has too much to do. Only `busy`: something else on
 * the server took the processor. Neither: the messages were late before they came here.
 */
import { performance } from "node:perf_hooks"

import type { LateSpell, LateMessagesReport } from "@ktrader/core/bot"
import type { LiveEvent } from "@ktrader/core"
import { LATE_MESSAGE_MS } from "@ktrader/kalshi/socket"

import type { Log } from "./log"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** How often the thread says that it still runs. */
export const BEAT_MS = 1_000
/** Messages that are on time for this long end a spell. */
const ON_TIME_MS = MINUTE
/** A shorter pause or spell gets no line in the log. */
const WORTH_A_LINE_MS = 5_000

/** What the thread has used since it began, in milliseconds. */
export interface ThreadUse {
  /** The time in which the event loop did not wait for anything. */
  busyMs: number
  processorMs: number
}

const useOfThread = (): ThreadUse => {
  const { user, system } = process.threadCpuUsage()
  return {
    busyMs: performance.eventLoopUtilization().active,
    processorMs: (user + system) / 1_000,
  }
}

interface Beat extends ThreadUse {
  steadyTs: number
}

const shareOf = (part: number, whole: number): number =>
  whole <= 0 ? 0 : Math.min(100, Math.round((100 * part) / whole))

const seconds = (ms: number): string => (ms / 1_000).toFixed(1)

const usedWords = ({ busy, processor }: LateSpell): string =>
  `The bot's thread had work for ${busy}% of that time and a processor for ${processor}%.`

export interface LateMessagesOptions {
  /** Kalshi's time, for what is shown. */
  now: () => number
  /** A clock that nobody can set, so that a pause is one: `ClockMeasure.base`. */
  steady: () => number
  log: Log
  use?: () => ThreadUse
}

export class LateMessages {
  private readonly options: LateMessagesOptions
  private readonly use: () => ThreadUse
  private last: Beat
  /** Before the first late message of the newest spell. */
  private before: Beat
  private spell: LateSpell | null = null
  private isOver = true
  /** The pauses of the last hour, without any that a later one was as long as. So the first is the longest. */
  private pauses: { ts: number; ms: number }[] = []

  constructor(options: LateMessagesOptions) {
    this.options = options
    this.use = options.use ?? useOfThread
    this.last = this.before = this.beatNow()
  }

  private beatNow(): Beat {
    return { steadyTs: this.options.steady(), ...this.use() }
  }

  /** Once in `BEAT_MS`. One that comes later than that says how long the thread stood still. */
  beat(): void {
    const next = this.beatNow()
    const ms = Math.max(0, next.steadyTs - this.last.steadyTs - BEAT_MS)
    this.last = next
    const ts = next.steadyTs
    this.pauses = this.pauses.filter((one) => one.ms > ms && ts - one.ts < HOUR)
    if (ms > 0) this.pauses.push({ ts, ms })
    if (ms >= WORTH_A_LINE_MS)
      this.options.log(
        "warn",
        `The bot's thread stood still for ${seconds(ms)} seconds. No message of Kalshi was read in that time.`,
        { event: "thread_paused" }
      )
    this.endSpell()
  }

  /** The word of the feed on itself, about once a second. */
  hear(event: LiveEvent): void {
    if (event.type !== "health") return
    const kalshi = event.feeds.find(({ id }) => id === "kalshi")
    if (!kalshi || kalshi.state === "live") return
    this.endSpell()
    const delayMs = Math.round(kalshi.delayMs ?? 0)
    // A line that is lost over it, and the polling until there is another one, belong to the spell. Alone they are none.
    if (this.isOver && delayMs <= LATE_MESSAGE_MS) return
    const now = this.options.now()
    if (this.isOver) this.before = this.last
    const { sinceTs, worstMs } =
      this.isOver || !this.spell ? { sinceTs: now, worstMs: 0 } : this.spell
    this.isOver = false
    const { steadyTs, busyMs, processorMs } = this.beatNow()
    const took = steadyTs - this.before.steadyTs
    this.spell = {
      sinceTs,
      lastTs: now,
      worstMs: Math.max(worstMs, delayMs),
      busy: shareOf(busyMs - this.before.busyMs, took),
      processor: shareOf(processorMs - this.before.processorMs, took),
    }
  }

  private endSpell(): void {
    const { spell } = this
    if (this.isOver || !spell) return
    if (this.options.now() - spell.lastTs < ON_TIME_MS) return
    this.isOver = true
    const ms = spell.lastTs - spell.sinceTs
    if (ms < WORTH_A_LINE_MS) return
    this.options.log(
      "warn",
      `For ${Math.round(ms / 1_000)} seconds Kalshi's messages came up to ${seconds(spell.worstMs)} seconds late. ${usedWords(spell)}`,
      { event: "messages_late" }
    )
  }

  report(): LateMessagesReport {
    return {
      longestPauseMs: Math.round(this.pauses[0]?.ms ?? 0),
      spell: this.spell,
    }
  }
}
