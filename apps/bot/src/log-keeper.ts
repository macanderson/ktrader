/**
 * Looks after the signal log while the bot trades: it checks the lines that are
 * new, which leaves a checkpoint behind, and joins the files of past months.
 * `packages/db/src/bot-signals-keep.ts` does the work and says why no line can
 * get lost.
 *
 * The trader hands in the end of the log at every look and never waits for it.
 */
import type { SignalHead } from "@ktrader/core"
import type { BotOwner, DocumentStore, LogKept } from "@ktrader/db"
import { CHECKPOINT_LINES, keepSignalLog, SignalWorkStopped } from "@ktrader/db"

import type { Level } from "./log"
import { reasonOf, sentence } from "./log"

const DAY_MS = 86_400_000

export interface LogKeeperOptions {
  store: DocumentStore
  owner: BotOwner
  /** False once this process may not touch the log any more: then the work stops. */
  mayWork: () => boolean
  say: (level: Level, message: string) => void
  /** For tests. */
  keep?: typeof keepSignalLog
}

export class LogKeeper {
  /** The end of the log and the time when the work was last begun. */
  private last = { seq: 0, ts: -Infinity }
  private working: Promise<void> | null = null

  constructor(private readonly options: LogKeeperOptions) {}

  /** While this is true the files of the log may not be put aside. */
  get isWorking(): boolean {
    return this.working !== null
  }

  /** Resolves when nothing is under way. */
  async done(): Promise<void> {
    await this.working
  }

  /**
   * Begins the work when it is due: every ten files of new lines, and once a day
   * for a month that has ended. A log shorter than that has nothing to gain.
   * `head` is the end of the log in the store.
   */
  look(head: SignalHead, now: number): void {
    const { seq, ts } = this.last
    if (this.working !== null || head.seq < CHECKPOINT_LINES) return
    // A smaller number is a new log.
    const isNew = head.seq < seq || head.seq - seq >= CHECKPOINT_LINES
    if (!isNew && now - ts < DAY_MS) return
    this.last = { seq: head.seq, ts: now }
    this.working = this.work(head, now).finally(() => {
      this.working = null
    })
  }

  private async work(head: SignalHead, now: number): Promise<void> {
    const { store, owner, mayWork, say, keep = keepSignalLog } = this.options
    try {
      this.tell(await keep(store, owner, head, now, mayWork))
    } catch (error) {
      if (error instanceof SignalWorkStopped) return
      say(
        "warn",
        `The signal log could not be checked. Trading goes on, and it is tried again within a day. ${sentence(reasonOf(error))}`
      )
    }
  }

  private tell({ check, joined, problems }: LogKept): void {
    const { say } = this.options
    if (!check.ok)
      say("warn", `The signal log does not add up. ${check.problem ?? ""}`)
    for (const words of [...check.notes, ...problems]) say("warn", words)
    for (const { month, from, to } of joined)
      say(
        "info",
        `The lines ${from} to ${to} of the signal log, from ${month}, are now in one file. No line was changed.`
      )
  }
}
