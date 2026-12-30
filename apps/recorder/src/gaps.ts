/**
 * The gaps of one stream that are open right now. A gap is data: it is written
 * as a line when it begins and as another when it ends, and it is repeated at
 * the top of every new file for as long as it lasts.
 *
 * One scope can have several gaps at a time, one for each cause. They end
 * together, once the data is whole again.
 */
import type { GapCause, Line } from "./format"

/** The scope of a gap that covers the whole stream. */
export const WHOLE = ""

interface OpenGap {
  id: string
  cause: GapCause
  fromTs: number | null
  seenTs: number
}

export class Gaps {
  private readonly open = new Map<string, OpenGap[]>()
  private made = 0

  constructor(
    private readonly stream: string,
    private readonly write: (line: Line) => void
  ) {}

  /**
   * Data is missing from `fromTs` on, for one scope or with `WHOLE` for the
   * stream. Does nothing and returns false when that scope already has a gap
   * with this cause. A gap with another cause gets a line of its own.
   */
  begin(
    scope: string,
    cause: GapCause,
    fromTs: number | null,
    seenTs: number,
    id = `${this.stream}-${seenTs}-${++this.made}`
  ): boolean {
    if (this.has(scope, cause)) return false
    const open = this.open.get(scope) ?? []
    // What an open gap covers up to the moment it was noticed is not this cause's doing.
    const covered = open
      .filter(
        (gap) =>
          gap.fromTs === null || (fromTs !== null && gap.fromTs <= fromTs)
      )
      .map((gap) => gap.seenTs)
    const from = covered.length > 0 ? Math.max(fromTs ?? 0, ...covered) : fromTs
    const gap: OpenGap = { id, cause, fromTs: from, seenTs }
    this.open.set(scope, [...open, gap])
    this.say(scope, gap, seenTs)
    return true
  }

  /**
   * More was lost for the same cause while its gap is open. Says the gap again
   * from `fromTs` on, so that a reader trusts nothing it was given meanwhile.
   */
  repeat(
    scope: string,
    cause: GapCause,
    fromTs: number | null,
    seenTs: number
  ): void {
    const gap = this.open.get(scope)?.find((one) => one.cause === cause)
    if (gap) this.say(scope, { ...gap, fromTs }, seenTs)
  }

  /** The data is whole again. Does nothing when that scope has no gap. */
  end(scope: string, seenTs: number): void {
    const gaps = this.open.get(scope)
    if (!gaps) return
    this.open.delete(scope)
    for (const { id } of gaps)
      this.write({ t: "resume", ts: null, seenTs, id, toTs: seenTs })
  }

  /** Forgets the gaps of a scope without a word: what they were about is no longer recorded. */
  drop(scope: string): void {
    this.open.delete(scope)
  }

  /** Whether the scope has a gap, with this cause when one is given. */
  has(scope: string, cause?: GapCause): boolean {
    const gaps = this.open.get(scope) ?? []
    return cause === undefined
      ? gaps.length > 0
      : gaps.some((gap) => gap.cause === cause)
  }

  get size(): number {
    let size = 0
    for (const gaps of this.open.values()) size += gaps.length
    return size
  }

  /** Repeats every open gap, for the top of a new file. */
  carry(seenTs: number): void {
    for (const [scope, gaps] of this.open)
      for (const gap of gaps) this.say(scope, gap, seenTs, true)
  }

  private say(
    scope: string,
    { id, cause, fromTs }: OpenGap,
    seenTs: number,
    carried = false
  ): void {
    this.write({
      t: "gap",
      ts: null,
      seenTs,
      id,
      cause,
      fromTs,
      ...(scope !== WHOLE && { scope }),
      ...(carried && { carried: true as const }),
    })
  }
}
