/**
 * The chain of the ledger of the factory (`ledger.ts`): each row holds a hash of itself and of the row before it, so a
 * row that was changed, taken out or moved shows. Pattern: `watch/candidate-list.ts`.
 */
import { sortedJson } from "../strategy/canonical"
import { sha256 } from "../strategy/sha256"
import { draftProblem } from "./ledger-check"
import type { Draft, LedgerRow } from "./ledger"

/** Stands in every hash. Another form gets another mark, and the rows from before keep theirs. */
const FORM = "factory-ledger-1"
/** What the first row has in the place of the hash before it. */
export const NO_ROW_BEFORE = "0".repeat(64)

const hashOf = (row: Omit<LedgerRow, "hash">): string =>
  sha256(
    sortedJson([
      FORM,
      ...[row.prevHash, row.place, row.ts, row.id, row.rev, row.kind],
      ...[row.state, row.body, row.by, row.cost, row.usage],
    ])
  )

export type LastRow = Pick<LedgerRow, "place" | "ts" | "hash">

/** The rows that follow on `last`. Throws for a draft that does not fit its kind: it must never be written. */
export function nextRows(
  last: LastRow | null,
  drafts: readonly Draft[],
  now: number
): LedgerRow[] {
  let before = last ?? { place: 0, ts: 0, hash: NO_ROW_BEFORE }
  return drafts.map((draft) => {
    const problem = draftProblem(draft)
    if (problem !== null)
      throw new Error(`The row ${draft.id} cannot be written. ${problem}`)
    const fields = {
      ...draft,
      place: before.place + 1,
      // The clocks of two writers differ a little, and time never runs backwards in the ledger.
      ts: Math.max(now, before.ts),
      prevHash: before.hash,
    }
    const row: LedgerRow = { ...fields, hash: hashOf(fields) }
    before = row
    return row
  })
}

/**
 * What is wrong with rows that follow each other, or null. `before` is the last row that is known to be good. It cannot
 * see that the newest rows were cut off: the daily copies are the witness for that (`@ktrader/live/factory-loop/copies`).
 */
export function chainProblem(
  before: LastRow | null,
  rows: readonly LedgerRow[]
): string | null {
  let last = before ?? { place: 0, ts: 0, hash: NO_ROW_BEFORE }
  for (const row of rows) {
    const at = `The row at place ${row.place.toString()}`
    if (row.place !== last.place + 1)
      return `${at} does not follow on place ${last.place.toString()}. A row was taken out or moved.`
    if (row.ts < last.ts) return `${at} is older than the one before it.`
    if (row.prevHash !== last.hash || row.hash !== hashOf(row))
      return `${at} does not have the hash that its fields and the row before it give. One of the two was changed.`
    last = row
  }
  return null
}
