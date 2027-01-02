/**
 * The count of `event-ages.ts` for one thread of the bot, and its records saved, one line an hour:
 * `packages/db/src/bot-event-ages.ts`. `line-log.ts` says what it costs when a save fails.
 *
 * Nothing is decided by it, and it never costs a look or an order: a fault in the counting is said once
 * and ends the counting of the thread, and nothing else.
 *
 * None for a thread with a bot with real money (`predictionLogOf` in `prediction-log.ts` has the reason).
 */
import type { AgeRecord } from "@ktrader/core/records/event-ages"
import type { MarketEvent } from "@ktrader/core/variables/events"
import type { ListedBot } from "@ktrader/core/bots/list"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { eventAgesFileOf } from "@ktrader/db"

import { EventAges } from "./event-ages"
import { LineLog } from "./line-log"
import { reasonOf, sentence } from "./log"

/** An index sends a reading about every second, by the reading's own time. Five in a row that are missing are no delay any more. */
export const INDEX_SILENCE_MS = 5_000

/** A record, or how many the store did not take. A reader passes over the second. */
type AgeLine = AgeRecord | { kind: "ages_lost"; ts: number; lines: number }

export class ThreadAges {
  private ages: EventAges | null = null
  private log: LineLog<AgeLine> | null = null
  /** Nothing is counted any more, or ever: a bot with real money, a fault, or the end. */
  private isShut = false

  constructor(
    private readonly options: {
      store: DocumentStore
      /** The tenant of the bots, not one bot. */
      viewer: Viewer
      now: () => number
      /** Says that the counting ended by a fault. Called once at most. */
      tell: (problem: string) => void
    }
  ) {}

  /**
   * A bot begins in this thread.
   * @param watcher The thread's name: `Crew.threadOf` of a bot on paper. The same after a restart. While one process
   *   takes over from another, both have it for a moment, and `mergeAges` then finds that day not whole.
   */
  begin({ side }: Pick<ListedBot, "side">, watcher: string): void {
    if (side === "real") {
      this.ages = null
      this.log = null
      this.isShut = true
    }
    if (this.isShut || this.ages) return
    const { store, viewer, now } = this.options
    const log = new LineLog<AgeLine>({
      ...{ store, now },
      fileOf: (savedTs) => eventAgesFileOf(viewer, savedTs),
      waitOf: () => 0,
      lost: (ts, lines) => ({ kind: "ages_lost", ts, lines }),
    })
    this.log = log
    this.ages = new EventAges(watcher, INDEX_SILENCE_MS, (record) => {
      log.add(record)
    })
  }

  hear(event: MarketEvent): void {
    try {
      this.ages?.hear(event)
    } catch (error) {
      this.fail(error)
    }
  }

  /** For a timer: closes the hours that are over and saves them. Never rejects. */
  flush(now: number): Promise<void> {
    try {
      this.ages?.advance(now)
    } catch (error) {
      this.fail(error)
    }
    return this.log?.flush(now) ?? Promise.resolve()
  }

  /** At the end of the thread: gives out the open hour and saves what is left. Never rejects. */
  close(): Promise<void> {
    try {
      this.ages?.stop(this.options.now())
    } catch (error) {
      this.fail(error)
    }
    this.ages = null
    this.isShut = true
    return this.log?.close() ?? Promise.resolve()
  }

  /** The records that were given out stay, and are saved. */
  private fail(error: unknown): void {
    this.ages = null
    this.isShut = true
    this.options.tell(
      `The ages of prices and trades are not counted any more: ${sentence(reasonOf(error))}`
    )
  }
}
