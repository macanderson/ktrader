/**
 * What the days so far add to the past of each asset: one tally for each series or index and UTC day (`DayTally`), and
 * which seconds and orders of a market count in it. `COUNTING` in `past.ts` says which and why.
 *
 * The job that fills the table makes them. A bot reads the ones that the job saved and needs none of this.
 */
import type { OrderChange } from "../flow/parents"
import { addValues, countSize, dayOf, newTally } from "./past"
import type { DayTally } from "./past"

export class DayTallies {
  private readonly assets = new Map<string, Map<number, DayTally>>()

  constructor(
    /** `Registry.id` of the numbers that are counted. */
    readonly registry: string,
    private readonly pastDays: number
  ) {}

  /** The tally of this day, made when it is first asked for. */
  of(asset: string, day: number): DayTally {
    let days = this.assets.get(asset)
    if (!days) this.assets.set(asset, (days = new Map<number, DayTally>()))
    let tally = days.get(day)
    if (!tally) {
      days.set(day, (tally = newTally(asset, day, this.registry)))
      // Those that nobody looks at any more. One day more, because the past is late.
      for (const old of days.keys())
        if (old < day - this.pastDays - 1) days.delete(old)
    }
    return tally
  }

  list(asset?: string): DayTally[] {
    const some =
      asset === undefined
        ? [...this.assets.values()]
        : [this.assets.get(asset) ?? new Map<number, DayTally>()]
    return some.flatMap((days) => [...days.values()])
  }
}

/** Counts one market or one index into the days of its asset. */
export class SubjectCounter {
  /** A market's seconds since its last change or trade. They count with the next one. Null before the first. */
  private waiting: DayTally | null = null

  constructor(
    private readonly days: DayTallies,
    private readonly asset: string,
    private readonly kind: "market" | "index"
  ) {}

  /** Where the seconds of this day are counted for now. Null: they do not count. */
  at(day: number): DayTally | null {
    const { days, asset, waiting } = this
    if (this.kind === "index") return days.of(asset, day)
    // What waited at midnight is dropped: the day before is finished and may be saved already.
    if (waiting && waiting.day !== day)
      this.waiting = newTally(asset, day, days.registry)
    return this.waiting
  }

  /** The market had a change or a trade: what waited for it counts. */
  moved(seenTs: number): void {
    const { days, asset, waiting } = this
    const day = dayOf(seenTs - 1)
    if (waiting?.day === day) addValues(days.of(asset, day), waiting)
    this.waiting = newTally(asset, day, days.registry)
  }

  /** An order came or grew. By arrival: a trade that comes after midnight must not change a day that is saved. */
  order({ now, before }: OrderChange, seenTs: number): void {
    const tally = this.days.of(this.asset, dayOf(seenTs - 1))
    if (before) countSize(tally, before.effective, -1)
    countSize(tally, now.effective, 1)
  }
}
