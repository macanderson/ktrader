/**
 * What the judge's words do to the idea that a frozen program came from. The two find each other by their key, which is the
 * same for every form of one idea, and the newest program speaks for it. Code says this and no worker: an author hears a
 * verdict and never gives one.
 */
import { bookOf } from "./book"
import type { BookSettings, Standing } from "./book"
import { isKind, linesIn, tidyKey } from "./ledger"
import type { LedgerRow, Link, RowOf, Sleep, StateOf } from "./ledger"

export interface Verdict {
  idea: RowOf<"idea">
  state: StateOf<"idea">
  sleep: Sleep | null
  links: readonly Link[]
}

const NOT_ADMITTED: Sleep = {
  why: "Its program passed a first reading that admits nobody: see the judge's line. It needs days that it has not read, or a program that came out of the lab.",
  wake: null,
}

/** What the idea is by the word on its program. Null while there is none that counts. */
function stateAfter({
  state,
  admittedTo,
}: Standing): Pick<Verdict, "state" | "sleep"> | null {
  const plain = (to: StateOf<"idea">) => ({ state: to, sleep: null })
  if (state === "passed")
    return admittedTo === null
      ? { state: "asleep", sleep: NOT_ADMITTED }
      : plain("probation")
  if (state === "proven") return plain("proven")
  if (state === "not passed" || state === "stopped") return plain("dead")
  // The program broke and not the idea, so it is tested again.
  if (state === "broken") return plain("testing")
  return null
}

/** The ideas whose state is not what the judge's words make it. Only of those that wait for its word, or had a good one. */
export function verdictsIn(
  rows: readonly LedgerRow[],
  judge: BookSettings
): Verdict[] {
  const waiting = rows.filter(
    (row): row is RowOf<"idea"> =>
      isKind(row, "idea") &&
      (["frozen", "probation", "proven"].includes(row.state) ||
        row.body.sleep?.why === NOT_ADMITTED.why)
  )
  if (waiting.length === 0) return []
  const newest = new Map<string, Standing>()
  for (const one of bookOf(linesIn(rows), judge).candidates.values()) {
    const key = tidyKey(one.frozen.key)
    const before = newest.get(key)
    if (!before || before.frozen.at <= one.frozen.at) newest.set(key, one)
  }
  return waiting.flatMap((idea): Verdict[] => {
    const standing = newest.get(tidyKey(idea.body.key))
    const after = standing && stateAfter(standing)
    if (!after || after.state === idea.state) return []
    const killer =
      after.state === "dead" ? lastWordOn(standing.frozen.id, rows) : null
    return [
      {
        ...{ idea, ...after },
        links: killer
          ? [{ from: idea.id, to: killer.id, how: "killed_by" }]
          : [],
      },
    ]
  })
}

/** The newest line of the judge that says something of this program. */
const lastWordOn = (
  candidate: string,
  rows: readonly LedgerRow[]
): LedgerRow | undefined =>
  rows
    .filter(
      (row) =>
        (isKind(row, "reading") &&
          row.body.kind === "reading" &&
          row.body.results.some(({ id }) => id === candidate)) ||
        (isKind(row, "verdict") &&
          row.body.kind === "forward" &&
          row.body.stopped.includes(candidate))
    )
    .reduce<LedgerRow | undefined>(
      (last, row) => (last && atOf(last) >= atOf(row) ? last : row),
      undefined
    )
const atOf = (row: LedgerRow): number => ("at" in row.body ? row.body.at : 0)
