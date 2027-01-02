/**
 * Which of the last 24 full hours are stored, by stream, from the manifests. The
 * web app's health shows it, so that an hour that is not there is a problem that
 * somebody sees.
 */
import type { Manifest } from "./archive"
import { HOUR, hourOf, hourStart, MINUTE } from "./format"

export interface StoredHours {
  stream: string
  /** How many of the last 24 full hours are stored. */
  stored: number
  /** Hours that should be stored by now and are not. */
  missing: string[]
  /** Stored hours with a gap of any kind. */
  withGaps: number
  /** Stored hours whose copy in the second store is not confirmed. All of them while there is no second store. */
  withOneCopy: number
}

/** An hour that ended this long ago is compressed and copied. It takes about 12 minutes. */
const DUE = 45 * MINUTE

/** `manifests` are those of the days that the 24 hours lie in. */
export function storedHours(
  manifests: readonly (Manifest | null)[],
  streams: readonly string[],
  now: number
): StoredHours[] {
  const files = manifests.flatMap((manifest) => manifest?.files ?? [])
  const hours = Array.from({ length: 24 }, (_, i) =>
    hourOf(now - (24 - i) * HOUR)
  )
  const known = new Set(files.flatMap(({ hour }) => hour ?? []))
  return streams.map((stream) => {
    const mine = files.filter(
      (file) => file.kind === "hour" && file.stream === stream
    )
    const first = mine.map(({ hour }) => hour ?? "").sort()[0]
    const inWindow = mine.filter(({ hour }) => hours.includes(hour ?? ""))
    return {
      stream,
      stored: inWindow.length,
      missing: hours.filter(
        (hour) =>
          now >= hourStart(hour) + HOUR + DUE &&
          !mine.some((file) => file.hour === hour) &&
          // A stream that was added later misses nothing from before it, when the others have that hour.
          !(first !== undefined && hour < first && known.has(hour))
      ),
      withGaps: inWindow.filter(({ stats }) => (stats?.gaps.length ?? 0) > 0)
        .length,
      withOneCopy: inWindow.filter(({ copies }) => !copies.second).length,
    }
  })
}
