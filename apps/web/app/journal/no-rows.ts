/**
 * What the journal says in place of a list without rows. A page of chosen contracts reads ten
 * packed days at most (`MOST_OPENED` in `packages/db/src/journal-queries.ts`), so it can be
 * empty while older days still have some.
 */
import type { JournalRequest } from "./address"
import type { JournalRead } from "./load"

export function noRowsWords(
  { show, before }: Pick<JournalRequest, "show" | "before">,
  { older }: Pick<JournalRead, "older">
): string {
  if (older !== null)
    return "There is no prediction of this kind on these days. There may be older ones: choose Older."
  if (before !== null) return "There are no older predictions of this kind."
  return show === "calls"
    ? "ktrader has not said buy yet. Wait is the normal answer."
    : "No prediction of this kind has been written yet."
}
