import { describe, expect, it } from "vitest"
import { MINUTE_WAIT_MS, waitForMinute } from "./minute-wait"

const MINUTE = 60_000
const TURN = Date.UTC(2026, 11, 28, 19, 34)

describe("waitForMinute", () => {
  it("waits for the reading that ends the minute, and not longer than a second", () => {
    const minuteTs = TURN - MINUTE
    const until = TURN + MINUTE_WAIT_MS
    expect(waitForMinute({ ts: TURN, minuteTs }, TURN)).toBe(until)
    expect(waitForMinute({ ts: until - 1, minuteTs }, TURN)).toBe(until)
    expect(waitForMinute({ ts: until, minuteTs }, TURN)).toBeNull()
  })

  it("does not wait once the minute is in the odds", () => {
    expect(waitForMinute({ ts: TURN + 40, minuteTs: TURN }, TURN)).toBeNull()
    // Our clock can be a little behind the exchange's.
    expect(
      waitForMinute({ ts: TURN + 40, minuteTs: TURN + MINUTE }, TURN)
    ).toBeNull()
  })

  it("does not wait without odds, where there is nothing to add the minute to", () => {
    expect(waitForMinute({ ts: TURN, minuteTs: null }, TURN)).toBeNull()
    expect(waitForMinute({ ts: TURN }, TURN)).toBeNull()
  })

  it("does not hold up a turn that begins inside a minute", () => {
    const turn = TURN + MINUTE / 2
    expect(waitForMinute({ ts: turn, minuteTs: TURN }, turn)).toBeNull()
    expect(
      waitForMinute({ ts: turn, minuteTs: TURN - MINUTE }, turn)
    ).toBeNull()
  })
})
