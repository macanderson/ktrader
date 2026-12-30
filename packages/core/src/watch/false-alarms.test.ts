import { describe, expect, it } from "vitest"

import { daySignRunLength } from "./day-sign"
import {
  FALSE_ALARM_CHOICES,
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
  watchChoiceOf,
  yearsForEach,
} from "./false-alarms"

describe("the owner's number of false alarms", () => {
  it("is one a year without a message for a doubt, until the owner chooses", () => {
    const usual = { falseAlarmsAYear: 1, tellsDoubt: false }
    expect(watchChoiceOf({})).toEqual(usual)
    // What no page would save, and what an older version may have left behind.
    expect(
      watchChoiceOf({ [FALSE_ALARMS_KEY]: "none", [TELLS_DOUBT_KEY]: "yes" })
    ).toEqual(usual)
  })

  it("is read as it was chosen", () => {
    expect(
      FALSE_ALARM_CHOICES.map((choice) =>
        watchChoiceOf({ [FALSE_ALARMS_KEY]: choice, [TELLS_DOUBT_KEY]: true })
      )
    ).toEqual(
      [0.5, 1, 2, 4, 12].map((falseAlarmsAYear) => ({
        falseAlarmsAYear,
        tellsDoubt: true,
      }))
    )
  })

  it("is divided among the detectors, so that all of them together keep to it", () => {
    for (const falseAlarmsAYear of [0.5, 1, 4])
      for (const detectors of [1, 6, 40]) {
        const days = daySignRunLength(
          yearsForEach({ falseAlarmsAYear }, detectors),
          1
        )
        expect((detectors * 365.25) / days).toBeCloseTo(falseAlarmsAYear, 10)
      }
    expect(yearsForEach({ falseAlarmsAYear: 1 }, 0)).toBe(1)
  })
})
