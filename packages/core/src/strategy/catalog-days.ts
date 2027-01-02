/**
 * The UTC day on which each version of the catalog came to `main`, from the history of
 * `catalog.ts`. The store of strategies publishes a version on this day when it takes the
 * catalog in (`packages/db/src/strategy-catalog.ts`). A version that is not here gets the
 * day on which the store takes it in, an hour after it is live. So a new one needs no line.
 */
const DAYS: Readonly<Record<string, readonly string[]>> = {
  "2026-12-29": [
    "learned-odds@1",
    "learned-odds@2",
    "learned-odds@3",
    "learned-odds@4",
    "patient-favorite@1",
  ],
  "2026-12-30": [
    "learned-odds@5",
    "learned-odds@6",
    "learned-odds@7",
    "learned-odds@8",
    "learned-odds@9",
    "learned-odds@10",
    "learned-odds@11",
    "learned-odds@12",
    "learned-odds@13",
    "late-favorite@1",
    "first-to-30@1",
    "snap-back@1",
    "follow-bitcoin@1",
    "after-a-big-window@1",
    "big-orders@1",
    "both-sides@1",
    "early-dip@1",
    "early-drop@1",
    "long-shot@1",
    "hourly-learned-odds@1",
    "above-98@1",
    "above-98@2",
    "ladder-above-98@1",
  ],
  "2026-12-31": ["above-98@3"],
  "2027-01-02": [
    "pace-test@1",
    "pace-test@2",
    "pace-test@3",
    "pace-test@4",
    "learned-odds@14",
  ],
}

const DAY_OF: ReadonlyMap<string, string> = new Map(
  Object.entries(DAYS).flatMap(([day, ids]) => ids.map((id) => [id, day]))
)

/** The start of that day in epoch milliseconds, or null for a version that came later than this list. */
export function catalogDay(versionId: string): number | null {
  const day = DAY_OF.get(versionId)
  return day === undefined ? null : Date.parse(day)
}
