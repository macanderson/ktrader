import { describe, expect, it } from "vitest"

import type { FileEntry, Manifest } from "./archive"
import { HOUR, hourOf, MINUTE } from "./format"
import type { HourStats } from "./pack"
import { storedHours } from "./stored-hours"

const NOW = Date.UTC(2027, 0, 2, 1, 50)
const STARTED = NOW - 20 * HOUR

/** Two days of `stream`, without the hours in `lost`. */
function manifests(
  streams: Record<
    string,
    { lost?: string[]; from?: string; gaps?: string[]; waits?: string[] }
  >
): Manifest[] {
  return ["2027-01-01", "2027-01-02"].map((day) => ({
    format: 1,
    day,
    recorder: "test",
    seal: { days: 28, rule: "" },
    updatedTs: 0,
    files: Object.entries(streams).flatMap(
      ([stream, { lost = [], from = "", gaps = [], waits = [] }]) =>
        Array.from({ length: 49 }, (_, i) => hourOf(NOW - (i + 1) * HOUR))
          .filter(
            (hour) =>
              hour.startsWith(day) && hour >= from && !lost.includes(hour)
          )
          .map((hour): FileEntry => ({
            name: `${stream}/${hour}`,
            kind: "hour",
            stream,
            hour,
            bytes: 1,
            sha256: "",
            sealedUntil: "",
            stats: { gaps: gaps.includes(hour) ? [{}] : [] } as HourStats,
            copies: { primary: !waits.includes(hour), second: false },
          }))
    ),
  }))
}

describe("the hours that are stored", () => {
  it("names the hours that are not there, and counts those with gaps", () => {
    const found = manifests({
      A: { lost: ["2027-01-01T13"], gaps: ["2027-01-01T04"] },
      B: {},
    })
    expect(storedHours(found, ["A", "B"], NOW, STARTED)).toEqual([
      {
        stream: "A",
        stored: 23,
        missing: ["2027-01-01T13"],
        withGaps: 1,
        withOneCopy: 23,
      },
      { stream: "B", stored: 24, missing: [], withGaps: 0, withOneCopy: 24 },
    ])
  })

  it("waits until the last hour can be stored", () => {
    const found = manifests({ A: { lost: ["2027-01-02T00"] } })
    const missing = (now: number) =>
      storedHours(found, ["A"], now, STARTED)[0]?.missing
    expect(missing(NOW - 10 * MINUTE)).toEqual([])
    expect(missing(NOW)).toEqual(["2027-01-02T00"])
  })

  it("misses nothing of a stream from before it was added, and everything when nobody recorded", () => {
    const found = manifests({ A: {}, NEW: { from: "2027-01-01T20" } })
    expect(storedHours(found, ["NEW"], NOW, STARTED)[0]?.missing).toEqual([])
    expect(
      storedHours([null, null], ["A"], NOW, STARTED)[0]?.missing
    ).toHaveLength(24)
  })

  it("does not count an hour that is packed and has not reached the store", () => {
    const waits = ["2027-01-01T22"]
    const found = manifests({ A: { waits } })
    expect(storedHours(found, ["A"], NOW, STARTED)).toMatchObject([
      { stored: 23, missing: waits },
    ])
  })

  it("misses nothing of a stream that was added just now, and its hours from then on", () => {
    const found = manifests({ A: {} })
    const missing = (startedTs: number) =>
      storedHours(found, ["NEW"], NOW, startedTs)[0]?.missing
    expect(missing(NOW - 20 * MINUTE)).toEqual([])
    expect(missing(NOW - 3 * HOUR)).toEqual([
      "2027-01-01T22",
      "2027-01-01T23",
      "2027-01-02T00",
    ])
  })
})
