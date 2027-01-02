/**
 * Counts what the scanner finds and saves it: the totals of each day, the log of every gap and
 * try, and the purses of the tries. A crash loses what came after the last save, a minute at most.
 */
import type { PaperState } from "@ktrader/core/gap-scan/paper"
import {
  countClosed,
  countOpened,
  countPaid,
  countTry,
  emptyDay,
  type Gap,
  type Ignored,
  type ScanDay,
  type Try,
} from "@ktrader/core/gap-scan/record"
import type { DocumentStore } from "@ktrader/db/blob"
import {
  addScanLog,
  loadScanDay,
  saveScanDay,
  type ScanLog,
  scanPaper,
} from "@ktrader/db/gap-scan"

export const dayOf = (ts: number): string =>
  new Date(ts).toISOString().slice(0, 10)

/** So many entries make a part of the log of their own before its time has come. */
const FULL_LOG = 2_000
const LOG_EVERY_MS = 5 * 60_000

const emptyLog = (): ScanLog => ({ gaps: [], tries: [], paid: [] })

export class BookKeeper {
  private readonly days = new Map<string, ScanDay>()
  private readonly changed = new Set<string>()
  /** Counts that wait until their day was read from the store. */
  private readonly early: { day: string; count: (day: ScanDay) => void }[] = []
  private log = emptyLog()
  private loggedTs = 0
  private lastLogTs = 0

  constructor(private readonly store: DocumentStore) {}

  opened(gap: Gap): void {
    this.count(gap.openedTs, (day) => {
      countOpened(day, gap)
    })
  }

  closed(gap: Gap): void {
    this.log.gaps.push(gap)
    this.count(gap.openedTs, (day) => {
      countClosed(day, gap)
    })
  }

  tried(one: Try): void {
    this.log.tries.push(one)
    this.count(one.seenTs, (day) => {
      countTry(day, one)
    })
  }

  paid(one: Try): void {
    this.log.paid.push(one)
    this.count(one.seenTs, (day) => {
      countPaid(day, one)
    })
  }

  ignored(what: Ignored, now: number): void {
    this.count(now, (day) => {
      day.ignored[what]++
    })
  }

  watched(ms: number, now: number): void {
    this.count(now, (day) => {
      day.watchedMs += ms
    })
  }

  /** Writes down everything that is new. `isLast` also ends the part of the log. */
  async save(paper: PaperState, now: number, isLast = false): Promise<void> {
    for (const day of new Set([
      ...this.early.map(({ day }) => day),
      dayOf(now),
    ]))
      if (!this.days.has(day))
        this.days.set(
          day,
          (await loadScanDay(this.store, day)) ?? emptyDay(day)
        )
    // No pause from here on: what is counted now has to be in the same save.
    for (const { day, count } of this.early.splice(0)) {
      const all = this.days.get(day)
      if (all) count(all)
      this.changed.add(day)
    }
    const { gaps, tries, paid } = this.log
    const entries = gaps.length + tries.length + paid.length
    const log =
      entries > 0 &&
      (isLast || entries >= FULL_LOG || now - this.loggedTs >= LOG_EVERY_MS)
        ? this.log
        : null
    const days = [...this.changed].flatMap((day) => {
      const all = this.days.get(day)
      return all ? [structuredClone(all)] : []
    })
    const state = structuredClone(paper)
    this.changed.clear()
    try {
      if (log) {
        this.log = emptyLog()
        // Two parts never share a name, also when the clock was set back.
        this.lastLogTs = Math.max(now, this.lastLogTs + 1)
        await addScanLog(this.store, dayOf(now), this.lastLogTs, log)
        this.loggedTs = now
      }
    } catch (error) {
      if (log) this.log = joined(log, this.log)
      for (const { day } of days) this.changed.add(day)
      throw error
    }
    try {
      for (const day of days) await saveScanDay(this.store, day)
      await scanPaper.save(this.store, state)
    } catch (error) {
      for (const { day } of days) this.changed.add(day)
      throw error
    }
    for (const day of this.days.keys())
      if (day < dayOf(now - 2 * 86_400_000) && !this.changed.has(day))
        this.days.delete(day)
  }

  private count(ts: number, count: (day: ScanDay) => void): void {
    const day = dayOf(ts)
    const all = this.days.get(day)
    if (!all) {
      this.early.push({ day, count })
      return
    }
    count(all)
    this.changed.add(day)
  }
}

const joined = (first: ScanLog, then: ScanLog): ScanLog => ({
  gaps: [...first.gaps, ...then.gaps],
  tries: [...first.tries, ...then.tries],
  paid: [...first.paid, ...then.paid],
})
