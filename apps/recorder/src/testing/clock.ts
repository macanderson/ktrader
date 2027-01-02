/** A clock that is off by a known amount, and its line, for tests. */
import type { Tracking } from "../clock/chrony"
import type { ClockSource } from "../clock/watch"
import type { LineOf } from "../format"

/** As chronyd on the recorder's server says it on a usual day. */
export const TRACKING: Tracking = {
  offsetUs: -1.311,
  errorUs: 91.788,
  rootDelayUs: 129.766,
  rootDispersionUs: 26.905,
  source: "169.254.169.123",
  stratum: 2,
  synchronised: true,
  refTs: null,
}

export const clockLine = (
  seenTs: number,
  change: Partial<LineOf<"clock">> = {}
): LineOf<"clock"> => ({
  t: "clock",
  ts: null,
  seenTs,
  wallUs: seenTs * 1_000,
  monoUs: 5_000_000,
  ...TRACKING,
  stepUs: 0,
  ...change,
})

/** A source whose answers a test chooses. Every message arrives 321 microseconds after its millisecond. */
export function testClockSource(now: () => number) {
  const source = {
    /** Null: nobody answers. */
    says: TRACKING as Tracking | null,
    /** Somebody sets the clock by this. The next look tells it. */
    stepUs: 0,
  }
  const start = now()
  const made: ClockSource = {
    ask: () =>
      source.says
        ? Promise.resolve(source.says)
        : Promise.reject(new Error("chronyd did not answer within 1000 ms")),
    look: () => {
      const { stepUs } = source
      source.stepUs = 0
      return { wallUs: now() * 1_000, monoUs: (now() - start) * 1_000, stepUs }
    },
    after: () => 321,
  }
  return Object.assign(source, { clockSource: made })
}
