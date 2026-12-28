/**
 * The gaps of one stream that are open right now. A gap is data: it is written
 * as a line when it begins and as another when it ends, and it is repeated at
 * the top of every new file for as long as it lasts.
 */
import type { GapCause, Line } from "./format"

/** The scope of a gap that covers the whole stream. */
export const WHOLE = ""

interface OpenGap {
  id: string
  cause: GapCause
  fromTs: number | null
}

export class Gaps {
  private readonly open = new Map<string, OpenGap>()
  private made = 0

  constructor(
    private readonly stream: string,
    private readonly write: (line: Line) => void
  ) {}

  /**
   * Data is missing from `fromTs` on, for one scope or with `WHOLE` for the
   * stream. Does nothing when that scope already has a gap: the first cause stays.
   */
  begin(
    scope: string,
    cause: GapCause,
    fromTs: number | null,
    seenTs: number,
    id = `${this.stream}-${seenTs}-${++this.made}`
  ): void {
    if (this.open.has(scope)) return
    this.open.set(scope, { id, cause, fromTs })
    this.write({
      t: "gap",
      ts: null,
      seenTs,
      id,
      cause,
      fromTs,
      ...(scope !== WHOLE && { scope }),
    })
  }

  /** The data is whole again. Does nothing when that scope has no gap. */
  end(scope: string, seenTs: number): void {
    const gap = this.open.get(scope)
    if (!gap) return
    this.open.delete(scope)
    this.write({ t: "resume", ts: null, seenTs, id: gap.id, toTs: seenTs })
  }

  /** Forgets a gap without a word: what it was about is no longer recorded. */
  drop(scope: string): void {
    this.open.delete(scope)
  }

  has(scope: string): boolean {
    return this.open.has(scope)
  }

  get size(): number {
    return this.open.size
  }

  /** Repeats every open gap, for the top of a new file. */
  carry(seenTs: number): void {
    for (const [scope, { id, cause, fromTs }] of this.open)
      this.write({
        t: "gap",
        ts: null,
        seenTs,
        id,
        cause,
        fromTs,
        ...(scope !== WHOLE && { scope }),
        carried: true,
      })
  }
}
