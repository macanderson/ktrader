/** For the tests of the list of candidate rules (candidate-list.ts) and of whatever reads it. */
import { sha256 } from "../strategy/sha256"
import type { CandidateEntry } from "./candidate-list"

/**
 * The hash of an entry, worked out here a second time in the form "c1". With it a test
 * changes a field and keeps every hash sound, as somebody would who changes the list
 * with care: then only the check of that field can find the change.
 */
const hashAgain = (
  before: string,
  { place, ts, bodyHash: name, series, line, claim, by }: CandidateEntry
): string =>
  sha256(
    JSON.stringify([
      "c1",
      before,
      place,
      ts,
      name,
      series,
      line,
      claim,
      by.kind,
      by.id,
    ])
  )

/** The list with every hash worked out anew. */
export function rehashed(entries: readonly CandidateEntry[]): CandidateEntry[] {
  let before = ""
  return entries.map((entry) => {
    before = hashAgain(before, entry)
    return { ...entry, hash: before }
  })
}
