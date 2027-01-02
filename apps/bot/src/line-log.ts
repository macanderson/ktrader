/**
 * Saves lines of JSON in batches, each to a file of its own (`packages/db/src/bot-line-files.ts`): the notes for
 * studies (`study-log.ts`) and the predictions (`prediction-log.ts`). Never in the way of a trade: nobody waits for
 * it, nothing here rejects, and a store that does not answer costs lines and nothing else.
 *
 * A process that is killed loses what it had not saved: up to `LONGEST_WAIT_MS` of lines.
 */
import type { DocumentStore } from "@ktrader/db"

/** How long a line waits for others to go along with. Every save is an operation that costs money. */
export const LONGEST_WAIT_MS = 300_000
/** Between two tries while the store does not answer. */
const RETRY_MS = 60_000
/** Lines that wait while the store does not answer. The oldest go first, and a line says how many. */
export const MOST_LINES = 3_000

/** A file on its way. It goes under the same name until it is there, so that no line is saved twice. */
interface Batch {
  savedTs: number
  body: string
}

export class LineLog<Line> {
  private lines: string[] = []
  private dropped = 0
  /** By the time of the lines: when the next save is due. */
  private dueTs = Infinity
  private batch: Batch | null = null
  private saving: Promise<void> | null = null

  constructor(
    private readonly options: {
      store: DocumentStore
      now: () => number
      /** The file that is saved at this moment. */
      fileOf: (savedTs: number) => string
      /** How long a line waits at most. */
      waitOf: (line: Line, now: number) => number
      /** What is written in place of the lines that were dropped. */
      lost: (ts: number, lines: number) => Line
    }
  ) {}

  add(line: Line): void {
    const now = this.options.now()
    this.dueTs = Math.min(this.dueTs, now + this.options.waitOf(line, now))
    // Now and not at the save, or a thousand of them would take the thread at once.
    this.lines.push(JSON.stringify(line))
    if (this.lines.length <= MOST_LINES) return
    this.lines.shift()
    this.dropped++
  }

  /** Saves when it is time to. */
  flush(now: number): Promise<void> {
    if (this.saving) return this.saving
    // Too far ahead once the clock was set back.
    this.dueTs = Math.min(this.dueTs, now + LONGEST_WAIT_MS)
    const isEmpty = this.batch === null && this.lines.length === 0
    return isEmpty || now < this.dueTs ? Promise.resolve() : this.start(now)
  }

  /** Saves what is left, whatever the time. For the end of the process. */
  async close(): Promise<void> {
    await this.saving
    // A batch that waited for the store first, and then what came after it.
    for (let round = 0; round < 2; round++)
      if (this.batch !== null || this.lines.length > 0)
        await this.start(this.options.now())
  }

  private start(now: number): Promise<void> {
    this.dueTs = now + RETRY_MS
    this.saving = this.save(now)
      .catch(() => undefined)
      .finally(() => {
        this.saving = null
      })
    return this.saving
  }

  private async save(now: number): Promise<void> {
    this.batch ??= this.take(now)
    const { batch } = this
    const { store, fileOf } = this.options
    const name = fileOf(batch.savedTs)
    const etag = await store.compareAndSwap(name, batch.body, null)
    if (etag === null) {
      // The last try got through without an answer, or another process saved in the same millisecond.
      const there = await store.read(name)
      if (new TextDecoder().decode(there?.body) !== batch.body) {
        this.batch = { ...batch, savedTs: batch.savedTs + 1 }
        return
      }
    }
    this.batch = null
    if (this.lines.length === 0) this.dueTs = Infinity
  }

  private take(now: number): Batch {
    const { dropped } = this
    const lines = [
      ...(dropped > 0 ? [JSON.stringify(this.options.lost(now, dropped))] : []),
      ...this.lines,
    ]
    this.lines = []
    this.dropped = 0
    return { savedTs: now, body: `${lines.join("\n")}\n` }
  }
}
