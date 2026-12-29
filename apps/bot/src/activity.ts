/**
 * Keeps the bot's newest log lines where the Bot page can read them. It is a
 * convenience and never in the way: a store that does not answer costs lines on
 * the page and nothing else, and `flush` never rejects.
 */
import type { ActivityLine } from "@ktrader/core"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { activityOf, mergeActivity, MOST_ACTIVITY } from "@ktrader/db"

/** Between two saves. Every save is an operation that costs money. */
export const SAVE_EVERY_MS = 15_000
/** Tries at one save while somebody else writes too. */
const TRIES = 3
const LONGEST = 600

/** Says of an error what may be shown: no address with a login in it, no token and no key. */
export function redact(text: string): string {
  return text
    .replaceAll("\0", "")
    .replace(/-----BEGIN[\s\S]*?(?:-----END[^-]*-----|$)/g, "[a key was here]")
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s/@]*@\S+/gi, "[an address was here]")
    .replace(/\b(?:vercel_blob|npg|napi)_\w+/g, "[a token was here]")
    .slice(0, LONGEST)
}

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
    this.fresh.push({ ...line, id, text: redact(line.text) })
    if (this.fresh.length > MOST_ACTIVITY) this.fresh.shift()
  }

  /** Saves new lines when it is time to. */
  flush(now: number): Promise<void> {
    if (this.saving) return this.saving
    if (this.fresh.length === 0 || now - this.triedAt < SAVE_EVERY_MS)
      return Promise.resolve()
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
