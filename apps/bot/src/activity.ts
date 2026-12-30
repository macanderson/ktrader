/**
 * Keeps the bot's newest log lines where the Bot page can read them. It is a
 * convenience and never in the way: a store that does not answer costs lines on
 * the page and nothing else, and `flush` never rejects.
 */
import type { ActivityLine } from "@ktrader/core"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { activityOf, mergeActivity, MOST_ACTIVITY } from "@ktrader/db"

import { redact } from "./redact"

/** Between two saves. Every save is an operation that costs money. */
export const SAVE_EVERY_MS = 15_000
/** Tries at one save while somebody else writes too. */
const TRIES = 3
/** Longer lines are cut on the page. */
const LONGEST = 600

export class ActivityLog {
  private kept: ActivityLine[] = []
  private etag: string | null = null
  private isLoaded = false
  private fresh: ActivityLine[] = []
  private count = 0
  private triedAt = -Infinity
  private saving: Promise<void> | null = null

  constructor(
    private readonly options: {
      store: DocumentStore
      viewer: BotOwner
      /** Names this process. It makes the ids of its lines its own. */
      holder: string
    }
  ) {}

  add(line: Omit<ActivityLine, "id">): void {
    const id = `${this.options.holder}-${++this.count}`
    this.fresh.push({ ...line, id, text: redact(line.text).slice(0, LONGEST) })
    if (this.fresh.length > MOST_ACTIVITY) this.fresh.shift()
  }

  /** Saves new lines when it is time to. */
  flush(now: number): Promise<void> {
    if (this.saving) return this.saving
    const sinceMs = now - this.triedAt
    // Below zero once the clock was set back. The old time is nothing to wait for.
    const isEarly = sinceMs >= 0 && sinceMs < SAVE_EVERY_MS
    if (this.fresh.length === 0 || isEarly) return Promise.resolve()
    this.triedAt = now
    return this.start()
  }

  /** Saves what is left, whatever the time. For the end of the process. */
  async close(): Promise<void> {
    await this.saving
    if (this.fresh.length > 0) await this.start()
  }

  private start(): Promise<void> {
    this.saving = this.save()
      .catch(() => {
        // The save may have arrived all the same. Read again before the next one.
        this.isLoaded = false
      })
      .finally(() => {
        this.saving = null
      })
    return this.saving
  }

  private async save(): Promise<void> {
    const { store, viewer } = this.options
    const document = activityOf(viewer)
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      if (!this.isLoaded) {
        const { value, etag } = await document.load(store)
        this.kept = value?.lines ?? []
        this.etag = etag
        this.isLoaded = true
      }
      const batch = [...this.fresh]
      const lines = mergeActivity(this.kept, batch)
      const etag = await document.replace(store, { lines }, this.etag)
      if (etag !== null) {
        const saved = new Set(batch)
        this.kept = lines
        this.etag = etag
        this.fresh = this.fresh.filter((line) => !saved.has(line))
        return
      }
      this.isLoaded = false
    }
  }
}
