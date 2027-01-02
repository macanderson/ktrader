/**
 * What the judge's words do to the idea that a frozen program came from. The two find each other by their key, which is the
 * same for every form of one idea, and the newest program speaks for it. Code says this and no worker: an author hears a
 * verdict and never gives one.
 */
import { bookOf } from "./book"
import type { BookSettings, Standing } from "./book"
import { isKind, linesIn, tidyKey } from "./ledger"
import type { LedgerRow, Link, RowOf, Sleep, StateOf } from "./ledger"
import { LOOP_NAME } from "./loop"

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

/** What the idea is by the word on its program. Null while nobody has read it. */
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
  // The word counts no more, good or bad, so the idea waits for the next one.
  if (state === "in doubt") return plain("frozen")
  return null
}

/**
 * Whether the judge's words decide on this idea: it waits for one, or got its state from one. The loop says that an idea is
 * dead only for the judge, so one that a test has ended stays as it is.
 */
const isJudged = ({ state, by, body: { sleep } }: RowOf<"idea">): boolean =>
  ["frozen", "probation", "proven"].includes(state) ||
  (state === "dead" && by === LOOP_NAME) ||
  sleep?.why === NOT_ADMITTED.why

/** The ideas whose state is not what the judge's words make it. */
export function verdictsIn(
  rows: readonly LedgerRow[],
  judge: BookSettings
): Verdict[] {
  const waiting = rows.filter(
    (row): row is RowOf<"idea"> => isKind(row, "idea") && isJudged(row)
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
