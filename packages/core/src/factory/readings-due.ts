/**
 * Who has to be read next: candidates that no reading has seen, and those whose reading is in doubt. Nobody is taken
 * out of the ledger for a doubt, so without this list a doubted candidate would wait for ever.
 *
 * It says who and on which days not, never when: whoever starts a reading picks days that have ended and that no
 * seal shuts. `readingProblem` has the last word.
 */
import { bookOf, readersOn } from "./book"
import type { BookSettings, Doubt, JudgeLine } from "./book"

export interface ReadingDue {
  id: string
  why: "never read" | Doubt["why"]
  /** `at` of the reading that is in doubt. Null for one that was never read. */
  reading: number | null
  /**
   * What has to come first. The first reading of a judge that was switched off stays off, so a candidate waits for
   * another judge. One that was frozen for an earlier judge is frozen again.
   */
  waitsFor: "another judge" | "a new freeze" | null
  /**
   * Days that it may not read, as far as the ledger knows, the oldest first: those that it or its key has read. After a
   * doubt of its batch the days of that batch are free again, because the checks were at fault. After any other doubt the
   * days may be at fault or kind by luck, so they stay shut, and so does every day that somebody of its batch has read.
   */
  readDays: readonly number[]
}

export function readingsDue(
  lines: readonly JudgeLine[],
  settings: BookSettings
): ReadingDue[] {
  const { candidates, firstReading } = bookOf(lines, settings)
  const started = lines.flatMap((line) =>
    line.kind === "started" && !line.isReplay ? [line] : []
  )
  const answered = new Set(
    lines.flatMap((line) => (line.kind === "reading" ? [line.of] : []))
  )
  const refused = new Set(
    lines.flatMap((line) =>
      line.kind === "refused" ? [`${line.of.toString()} ${line.id}`] : []
    )
  )
  /** A start without an answer is done again as it is, and never begun a second time. */
  const isUnderWay = (id: string): boolean =>
    started.some(
      ({ at, ids }) =>
        ids.includes(id) &&
        !answered.has(at) &&
        !refused.has(`${at.toString()} ${id}`)
    )
  const allDays = [...new Set(started.flatMap(({ days }) => days))]
  const readers = allDays
    .sort((a, b) => a - b)
    .map((day) => ({ day, by: readersOn(lines, [day], settings) }))
  const keyOf = (id: string): string | undefined =>
    candidates.get(id)?.frozen.key
  const batchOf = (reading: number): readonly string[] => {
    const line = lines.find(
      (one) => one.kind === "reading" && one.at === reading
    )
    return line?.kind === "reading" ? line.results.map(({ id }) => id) : []
  }
  return [...candidates.values()].flatMap(
    ({ frozen, state, doubt }): ReadingDue[] => {
      const { id, form } = frozen
      if (state !== "frozen" && state !== "in doubt") return []
      if (isUnderWay(id)) return []
      const isNew = state === "frozen" || doubt === null
      const shut = new Set(
        isNew || doubt.why === "its batch" ? [] : batchOf(doubt.reading)
      )
      return [
        {
          id,
          why: isNew ? "never read" : doubt.why,
          reading: isNew ? null : doubt.reading,
          waitsFor:
            firstReading === "off"
              ? "another judge"
              : form === settings.form
                ? null
                : "a new freeze",
          readDays: readers.flatMap(({ day, by }) =>
            by.some((one) =>
              one.id === id
                ? !one.isDoubted || shut.has(id)
                : shut.has(one.id) || keyOf(one.id) === frozen.key
            )
              ? [day]
              : []
          ),
        },
      ]
    }
  )
}
