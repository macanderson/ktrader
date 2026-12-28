import { describe, expect, it } from "vitest"

import {
  isQuietNow,
  longWait,
  nextRelease,
  touched,
  touchedWords,
} from "./schedule"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Wednesday in winter. New York is five hours behind. */
const newYork = (day: number, hour: number, minute = 0): number =>
  Date.UTC(2026, 11, day, hour + 5, minute)

/** An event with this much quiet time before and after it, in minutes. */
const event = (ts: number, before: number, after: number) => ({
  ts,
  quietFrom: ts - before * MINUTE,
  quietTo: ts + after * MINUTE,
})
const times = ({ windows, hours }: ReturnType<typeof touched>) => ({
  windows: windows.map(({ openTs, closeTs }) => [openTs, closeTs]),
  hours,
})

describe("the windows and hours a release falls into", () => {
  it("names the window it is in and the hour that ends next", () => {
    // Consumer prices at 8:30 AM, quiet from 8:28 to 8:40.
    const cpi = touched(event(newYork(9, 8, 30), 2, 10))
    expect(times(cpi)).toEqual({
      windows: [
        [newYork(9, 8, 15), newYork(9, 8, 30)],
        [newYork(9, 8, 30), newYork(9, 8, 45)],
      ],
      hours: [newYork(9, 9)],
    })
    expect(touchedWords(cpi)).toBe(
      "Falls into 2 windows, 8:15 – 8:45 AM, and the 9 AM levels and ranges."
    )
  })

  it("counts the window that opens at the very moment of the release", () => {
    const sharp = touched(event(newYork(9, 14), 0, 5))
    expect(times(sharp)).toEqual({
      windows: [[newYork(9, 14), newYork(9, 14, 15)]],
      hours: [newYork(9, 15)],
    })
    expect(touchedWords(sharp)).toBe(
      "Falls into the 2:00 – 2:15 PM window, and the 3 PM levels and ranges."
    )
  })

  it("does not count the window that opens when the quiet time ends", () => {
    const { windows } = touched(event(newYork(9, 14, 10), 0, 5))
    expect(windows).toHaveLength(1)
    expect(windows[0]?.closeTs).toBe(newYork(9, 14, 15))
  })

  it("still names the release's own moment when there is no quiet time", () => {
    const moment = touched(event(newYork(9, 14, 20), 0, 0))
    expect(times(moment)).toEqual({
      windows: [[newYork(9, 14, 15), newYork(9, 14, 30)]],
      hours: [newYork(9, 15)],
    })
  })

  it("follows a long quiet time across the hour", () => {
    // The Fed at 2:00 PM with a press conference: quiet from 1:45 to 3:30.
    const fed = touched(event(newYork(9, 14), 15, 90))
    expect(fed.windows).toHaveLength(7)
    expect(fed.windows[0]?.openTs).toBe(newYork(9, 13, 45))
    expect(fed.windows.at(-1)?.closeTs).toBe(newYork(9, 15, 30))
    expect(fed.hours).toEqual([newYork(9, 14), newYork(9, 15), newYork(9, 16)])
    expect(touchedWords(fed)).toBe(
      "Falls into 7 windows, 1:45 – 3:30 PM, and the 2 PM, 3 PM and 4 PM levels and ranges."
    )
  })

  it("names two halves of the day when the windows cross noon", () => {
    const noon = touched(event(newYork(9, 12), 5, 5))
    expect(touchedWords(noon)).toBe(
      "Falls into 2 windows, 11:45 AM – 12:15 PM, and the 12 PM and 1 PM levels and ranges."
    )
  })

  it("finds nothing during Kalshi's weekly maintenance, on Thursday before dawn", () => {
    const asleep = touched(event(newYork(10, 3, 30), 5, 15))
    expect(asleep).toEqual({ windows: [], hours: [] })
    expect(touchedWords(asleep)).toBe(
      "No 15-minute window and no hourly contract trades then."
    )
    // The last window before it closes at 3:00. No hourly contract ends at 3.
    const before = touched(event(newYork(10, 2, 50), 0, 5))
    expect(times(before)).toEqual({
      windows: [[newYork(10, 2, 45), newYork(10, 3)]],
      hours: [],
    })
    expect(touchedWords(before)).toBe(
      "Falls into the 2:45 – 3:00 AM window. No hourly contract ends then."
    )
    // At 5:30 the windows are back, and the first hour to end is 6 AM.
    const after = touched(event(newYork(10, 5, 30), 0, 5))
    expect(times(after)).toEqual({
      windows: [[newYork(10, 5, 30), newYork(10, 5, 45)]],
      hours: [newYork(10, 6)],
    })
  })

  it("says so when only an hour is touched", () => {
    expect(touchedWords({ windows: [], hours: [newYork(9, 9)] })).toBe(
      "Falls into the 9 AM levels and ranges. No 15-minute window trades then."
    )
  })
})

describe("the next release", () => {
  const events = [
    { id: "over", ...event(newYork(9, 8, 30), 2, 10) },
    { id: "next", ...event(newYork(9, 14), 15, 30) },
    { id: "later", ...event(newYork(11, 8, 30), 2, 10) },
  ]

  it("is the first one that has not happened yet", () => {
    expect(nextRelease(events, newYork(9, 8))?.id).toBe("over")
    // At the moment of the release it is over: the next one is the one to wait for.
    expect(nextRelease(events, newYork(9, 8, 30))?.id).toBe("next")
    expect(nextRelease(events, newYork(9, 14))?.id).toBe("later")
    expect(nextRelease(events, newYork(11, 9))).toBeNull()
    expect(nextRelease([], newYork(9, 8))).toBeNull()
  })

  it("is quiet from the start of its quiet time until just before its end", () => {
    const [cpi] = events
    if (!cpi) throw new Error("no event")
    expect(isQuietNow(cpi, newYork(9, 8, 28) - 1)).toBe(false)
    expect(isQuietNow(cpi, newYork(9, 8, 28))).toBe(true)
    expect(isQuietNow(cpi, newYork(9, 8, 40) - 1)).toBe(true)
    expect(isQuietNow(cpi, newYork(9, 8, 40))).toBe(false)
  })

  it("is told in days once it is a day or more away", () => {
    expect(longWait(DAY - 1)).toBeNull()
    expect(longWait(0)).toBeNull()
    expect(longWait(DAY)).toBe("1 day")
    expect(longWait(DAY + HOUR - 1)).toBe("1 day")
    expect(longWait(DAY + HOUR)).toBe("1 day 1 h")
    expect(longWait(2 * DAY + 23 * HOUR + 59 * MINUTE)).toBe("2 days 23 h")
    expect(longWait(12 * DAY)).toBe("12 days")
  })
})
