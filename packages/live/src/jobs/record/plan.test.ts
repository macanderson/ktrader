import { describe, expect, it } from "vitest"

import {
  planShift,
  readShiftMinutes,
  SHIFT_MINUTES,
  shiftsAtOnce,
  STARTS_EVERY,
} from "./plan"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOON = Date.UTC(2027, 0, 5, 12)
/** How long after the hour the packer lets a shift record. */
const LATEST = 8 * MINUTE
/** The longest a function may run on this project. */
const LIMIT = 800 * SECOND

describe("how long a shift lasts", () => {
  it("is eleven minutes unless RECORDER_SHIFT_MINUTES says otherwise", () => {
    expect(readShiftMinutes({})).toEqual({ minutes: 11, problem: null })
    expect(readShiftMinutes({ RECORDER_SHIFT_MINUTES: " " })).toEqual({
      minutes: 11,
      problem: null,
    })
    expect(readShiftMinutes({ RECORDER_SHIFT_MINUTES: "6" })).toEqual({
      minutes: 6,
      problem: null,
    })
    expect(readShiftMinutes({ RECORDER_SHIFT_MINUTES: "7.5" }).minutes).toBe(
      7.5
    )
  })

  it.each(["4", "13", "0", "-6", "long", "1e9"])(
    "keeps eleven minutes and says what to set when the setting is %s",
    (value) => {
      expect(readShiftMinutes({ RECORDER_SHIFT_MINUTES: value })).toEqual({
        minutes: SHIFT_MINUTES,
        problem: `RECORDER_SHIFT_MINUTES is ${JSON.stringify(value)}. Set it to a number from 5 to 12, or leave it out for 11. Shifts last 11 minutes until it is fixed.`,
      })
    }
  )

  it("says how many shifts record at once", () => {
    expect(STARTS_EVERY).toBe(5 * MINUTE)
    expect(shiftsAtOnce(11)).toBe(3)
    expect(shiftsAtOnce(10)).toBe(2)
    expect(shiftsAtOnce(6)).toBe(2)
    expect(shiftsAtOnce(5)).toBe(1)
  })
})

describe("when a shift ends", () => {
  const plan = (now: number, minutes = 11, limit = LIMIT) =>
    planShift({ now, deadline: now + limit, minutes, latestEndMs: LATEST })

  it("is after its minutes, with time left to write the last parts", () => {
    const now = NOON + 5 * MINUTE + 1_200
    expect(plan(now)).toEqual({
      endTs: now + 11 * MINUTE,
      lastWriteTs: now + LIMIT - 5 * SECOND,
    })
    // The last write is over before the job's answer goes out, two seconds before the limit.
    expect(now + LIMIT - (plan(now)?.lastWriteTs ?? 0)).toBeGreaterThan(
      2 * SECOND
    )
  })

  it("is never later than half a minute before the function is cut off", () => {
    const now = NOON + 5 * MINUTE
    expect(plan(now, 12, 600 * SECOND)?.endTs).toBe(now + 570 * SECOND)
    // The longest shift there is still fits into the longest function.
    expect(plan(now, 12)?.endTs).toBe(now + 12 * MINUTE)
  })

  it("is never later than eight minutes into the next hour, so the packer never joins an hour a shift still writes", () => {
    // Started late, in the last second of the hour.
    const now = NOON + HOUR - SECOND
    expect(plan(now)?.endTs).toBe(NOON + HOUR + LATEST)
    // The usual start at five to the hour ends well before that.
    expect(plan(NOON + 55 * MINUTE)?.endTs).toBe(NOON + HOUR + 6 * MINUTE)
    // A shift that starts just after the hour has the whole of its eleven minutes.
    expect(plan(NOON + HOUR)?.endTs).toBe(NOON + HOUR + 11 * MINUTE)
  })

  it("does not start a shift that could record for less than a minute", () => {
    expect(plan(NOON, 11, 89 * SECOND)).toBeNull()
    expect(plan(NOON, 11, 90 * SECOND)).toEqual({
      endTs: NOON + MINUTE,
      lastWriteTs: NOON + 85 * SECOND,
    })
  })
})
