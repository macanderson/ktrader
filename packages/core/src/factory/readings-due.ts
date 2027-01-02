/**
 * Who has to be read next: candidates that no reading has seen, and those whose reading is in doubt. Nobody is taken
 * out of the ledger for a doubt, so without this list a doubted candidate would wait for ever.
 *
 * It says who and on which days not, never when: whoever starts a reading picks days that have ended and that no
 * seal shuts. `readingProblem` has the last word.
 */
import { bookOf, readersOn, shutWith } from "./book"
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
   * Days that it may not read, as far as the ledger knows, the oldest first: those that it or its key has read, and those
   * of everybody in `shutWith`. After a doubt of its batch alone the days of that batch are free again.
   */
  readDays: readonly number[]
}

/** A reading that has begun and has no answer yet: `at` of its start, and the candidates that wait for one. */
export interface ReadingUnderWay {
  at: number
  ids: readonly string[]
}

/**
 * The readings that have begun. A start without an answer is done again as it is, and never begun a second time. One
 * of an earlier form of the judge is none of them: the judge of today refuses it, so no answer will ever come.
 */
export function readingsUnderWay(
  lines: readonly JudgeLine[],
  { form }: Pick<BookSettings, "form">
): ReadingUnderWay[] {
  const answered = new Set(
    lines.flatMap((line) => (line.kind === "reading" ? [line.of] : []))
  )
  const refused = new Set(
    lines.flatMap((line) =>
      line.kind === "refused" ? [`${line.of.toString()} ${line.id}`] : []
    )
  )
  return lines.flatMap((line): ReadingUnderWay[] => {
    if (line.kind !== "started" || line.isReplay || line.form !== form)
      return []
    const { at } = line
    if (answered.has(at)) return []
    const ids = line.ids.filter((id) => !refused.has(`${at.toString()} ${id}`))
    return ids.length === 0 ? [] : [{ at, ids }]
  })
}

export function readingsDue(
  lines: readonly JudgeLine[],
  settings: BookSettings
): ReadingDue[] {
  const book = bookOf(lines, settings)
  const { candidates, firstReading } = book
  const started = lines.flatMap((line) =>
    line.kind === "started" && !line.isReplay ? [line] : []
  )
  const underWay = new Set(
    readingsUnderWay(lines, settings).flatMap(({ ids }) => ids)
  )
  const allDays = [...new Set(started.flatMap(({ days }) => days))]
  const readers = allDays
    .sort((a, b) => a - b)
    .map((day) => ({ day, by: readersOn(lines, [day], settings) }))
  const keyOf = (id: string): string | undefined =>
    candidates.get(id)?.frozen.key
  return [...candidates.values()].flatMap(
    ({ frozen, state, doubt }): ReadingDue[] => {
      const { id, form } = frozen
      if (state !== "frozen" && state !== "in doubt") return []
      if (underWay.has(id)) return []
      const isNew = state === "frozen" || doubt === null
      const shut = shutWith(lines, book, id)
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
