/**
 * This machine's wall clock to the microsecond, and whether somebody has set it.
 *
 * `Date.now` gives whole milliseconds. The monotonic clock is finer, counts from the start of
 * the machine, and is sped up and slowed down together with the wall clock (Linux), so the
 * difference between the two stays the same until the wall clock is set. Each look at both
 * limits that difference a little more. A look that does not fit the limits shows a step.
 */
const US = 1_000

/** A step within this is not told: it may be the reading's own, such as a number that was rounded. */
const TOLERANCE = 50
/** Limits this close together are good enough to begin with. */
const CLOSE = 20
/** How often both clocks are read to get there. The millisecond turns at least once meanwhile. */
const MOST_READS = 50_000
/** A reading this far outside its millisecond is from before a step that was not noticed yet. */
const OUTSIDE = 100

export interface WallReading {
  /** Our wall clock, epoch microseconds. */
  wallUs: number
  /** The monotonic clock at the same moment: microseconds since the machine started. */
  monoUs: number
  /** By how much the wall clock was set since the last look: above zero when forward. 0 when it was not. */
  stepUs: number
}

/** The two clocks of a machine. Tests pass their own. */
export interface Clocks {
  /** Epoch ms, whole. */
  wallMs: () => number
  /** Microseconds since any fixed moment. */
  monoUs: () => number
}

const middle = ({ low, high }: Limits): number => (low + high) / 2
const round = (us: number): number => Math.round(us)

/** Between which two values "wall minus monotonic" lies, in microseconds. */
interface Limits {
  low: number
  high: number
}

export class WallClock {
  private limits: Limits

  constructor(private readonly clocks: Clocks) {
    this.limits = this.learn()
  }

  /** Call it often: a step is noticed by the next look. */
  look(): WallReading {
    const seen = this.read()
    const low = Math.max(this.limits.low, seen.low)
    const high = Math.min(this.limits.high, seen.high)
    let stepUs = 0
    if (low <= high) this.limits = { low, high }
    else {
      // How far this look is outside says nothing of the size: it can find a large step by a hair.
      const before = middle(this.limits)
      this.limits = this.learn()
      const by = round(middle(this.limits) - before)
      if (Math.abs(by) > TOLERANCE) stepUs = by
    }
    const monoUs = this.clocks.monoUs()
    return {
      wallUs: round(monoUs + middle(this.limits)),
      monoUs: round(monoUs),
      stepUs,
    }
  }

  /**
   * The microseconds after `ts`, which the wall clock gave just now: 0 to 999. Undefined
   * when the two do not belong together, such as right after a step.
   */
  after(ts: number): number | undefined {
    const us = Math.floor(this.clocks.monoUs() + middle(this.limits) - ts * US)
    if (us < -OUTSIDE || us >= US + OUTSIDE) return undefined
    return Math.min(Math.max(us, 0), US - 1)
  }

  /** One look at both clocks. The wall clock was read between the two looks at the other one. */
  private read(): Limits {
    const before = this.clocks.monoUs()
    const wall = this.clocks.wallMs() * US
    const after = this.clocks.monoUs()
    return { low: wall - after, high: wall + US - before }
  }

  /** Reads until the millisecond has turned, which takes one at most, on a clock that is not being set. */
  private learn(): Limits {
    let limits = this.read()
    for (let i = 0; i < MOST_READS && limits.high - limits.low > CLOSE; i++) {
      const seen = this.read()
      const low = Math.max(limits.low, seen.low)
      const high = Math.min(limits.high, seen.high)
      limits = low <= high ? { low, high } : seen
    }
    return limits
  }
}
