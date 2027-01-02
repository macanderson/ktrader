/**
 * How late Kalshi's messages reached this thread, and whether the thread kept up, for the status
 * and the log alone. Nothing is decided by it.
 *
 * Every connection of a thread is late at once when the thread itself is: its event loop is the
 * only one that reads their messages, and it runs every bot of the thread, up to ten on paper
 * (`PAPER_BOTS_A_THREAD` in `crew.ts`). Another thread can be in time. Two numbers tell why.
 * `busy` is how much of the time the loop had work, and `processor` how much of it the thread
 * had a processor. Both near 100: our code has too much to do. Only `busy`: something else on
 * the server took the processor. Neither: the messages were late before they came here.
 *
 * It hears every connection of the thread, one for each series that is followed. Only messages
 * that came late count as late. A line that is away is another trouble, and its own words say so.
 */
import { performance } from "node:perf_hooks"

import type { LateSpell, LateMessagesReport } from "@ktrader/core/bot"
import type { FeedHealth } from "@ktrader/core"
import { LATE_MESSAGE_MS } from "@ktrader/kalshi/socket"

import type { Log } from "./log"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** How often the thread says that it still runs. */
export const BEAT_MS = 1_000
/** This long without a late message ends a spell. */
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

/** The last word of one connection, and what the thread had used by then. */
interface Told {
  ts: number
  use: Beat
  isLate: boolean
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
  /** What each connection said last, by the series of its hub. */
  private readonly told = new Map<string, Told>()
  /** Before the first late message of the newest spell. */
  private before: Beat
  private spell: LateSpell | null = null
  private isOver = true
  /** Up to when the newest spell has counted, by the clock that nobody can set. */
  private lateUntil = 0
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
    // Up to the beat before: what waited while the thread stood still has not been read yet.
    this.endSpell(this.last.steadyTs)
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
  }

  /** What the connection of one series says about itself: at every change, and every few seconds. */
  hear(series: string, feeds: readonly FeedHealth[]): void {
    const kalshi = feeds.find(({ id }) => id === "kalshi")
    if (!kalshi) return
    const now = this.options.now()
    const use = this.beatNow()
    const delayMs = Math.round(kalshi.delayMs ?? 0)
    const before = this.told.get(series)
    // The delay is that of the last messages, and it stays when none come any more: on a line that was lost, and in a quiet market.
    const isNew = (kalshi.delayTs ?? -Infinity) > (before?.ts ?? -Infinity)
    const isLate = isNew && delayMs > LATE_MESSAGE_MS
    this.told.set(series, { ts: now, use, isLate })
    if (!isLate) return
    const from = before?.use ?? use
    const passed = use.steadyTs - from.steadyTs
    // A message that is late now was on its way for `delayMs`, and nobody said that one was late before then.
    const ms = before?.isLate ? passed : Math.min(passed, delayMs)
    this.noteLate(now, use, from, ms, delayMs)
  }

  /** One connection was late for the last `ms`. Several at once count once. */
  private noteLate(
    now: number,
    use: Beat,
    from: Beat,
    ms: number,
    delayMs: number
  ): void {
    const { steadyTs } = use
    this.endSpell(steadyTs - ms)
    if (this.isOver || !this.spell) {
      this.isOver = false
      this.before = from
      this.spell = {
        sinceTs: now - ms,
        lastTs: now,
        lateMs: 0,
        worstMs: 0,
        busy: 0,
        processor: 0,
      }
      this.lateUntil = steadyTs - ms
    }
    const { before, spell } = this
    const took = steadyTs - before.steadyTs
    this.spell = {
      sinceTs: spell.sinceTs,
      lastTs: now,
      lateMs: spell.lateMs + Math.min(ms, steadyTs - this.lateUntil),
      worstMs: Math.max(spell.worstMs, delayMs),
      busy: shareOf(use.busyMs - before.busyMs, took),
      processor: shareOf(use.processorMs - before.processorMs, took),
    }
    this.lateUntil = steadyTs
  }

  /** @param inTimeUntil Up to when it is known that no message was late, by the clock that nobody can set. */
  private endSpell(inTimeUntil: number): void {
    const { spell } = this
    if (this.isOver || !spell) return
    if (inTimeUntil - this.lateUntil < ON_TIME_MS) return
    this.isOver = true
    if (spell.lateMs < WORTH_A_LINE_MS) return
    this.options.log(
      "warn",
      `Kalshi's messages came late for ${Math.round(spell.lateMs / 1_000)} seconds in all, by up to ${seconds(spell.worstMs)} seconds. ${usedWords(spell)}`,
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
