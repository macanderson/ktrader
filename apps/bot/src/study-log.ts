/**
 * Saves the lines for studies, `packages/core/src/records/study-log.ts`, each batch to a file of
 * its own: `packages/db/src/bot-study-log.ts`. Never in the way of a trade: nobody waits for it,
 * nothing here rejects, and a store that does not answer costs lines and nothing else.
 *
 * A process that is killed loses what it had not saved: up to `TURNS_WAIT_MS` of turns.
 */
import type { StudyLine } from "@ktrader/core/records/study-log"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { studyFileOf } from "@ktrader/db"

/** How long a line waits for others to go along with. Every save is an operation that costs money. */
export const TURNS_WAIT_MS = 300_000
/** The same for a line about an order, which is rarer and worth more. */
export const ORDERS_WAIT_MS = 60_000
/** Between two tries while the store does not answer. */
const RETRY_MS = 60_000
/** Lines that wait while the store does not answer. The oldest go first, and a line says how many. */
export const MOST_LINES = 3_000

/** A file on its way. It goes under the same name until it is there, so that no line is saved twice. */
interface Batch {
  savedTs: number
  body: string
}

export class StudyLog {
  private lines: string[] = []
  private dropped = 0
  /** By the time of the lines: when the next save is due. */
  private dueTs = Infinity
  private batch: Batch | null = null
  private saving: Promise<void> | null = null

  constructor(
    private readonly options: {
      store: DocumentStore
      viewer: BotOwner
      now: () => number
    }
  ) {}

  add(line: StudyLine): void {
    const waitMs = line.kind === "turn" ? TURNS_WAIT_MS : ORDERS_WAIT_MS
    this.dueTs = Math.min(this.dueTs, this.options.now() + waitMs)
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
    this.dueTs = Math.min(this.dueTs, now + TURNS_WAIT_MS)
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
    const { store, viewer } = this.options
    const name = studyFileOf(viewer, batch.savedTs)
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
    const lost: StudyLine = { kind: "lost", ts: now, lines: this.dropped }
    const lines = [
      ...(this.dropped > 0 ? [JSON.stringify(lost)] : []),
      ...this.lines,
    ]
    this.lines = []
    this.dropped = 0
    return { savedTs: now, body: `${lines.join("\n")}\n` }
  }
}

/** Writes a note. One that fails costs the note and nothing else: it is never worth an order. */
export function quietly(note: () => void): void {
  try {
    note()
  } catch {
    // What was noted until then stays.
  }
}
