import type { Why } from "@ktrader/capabilities/why"

/**
 * When each version of the catalog was published: the moment its code came into `main`. The
 * catalog itself (`packages/core/src/strategy/catalog.ts`) is built into the bots and says
 * what a version does. This is for the log of changes alone (`changes_list`).
 *
 * A new version gets its line in `WITH_REASON`, in the same pull request, or `published.test.ts` fails.
 */
export interface Published extends Partial<Why> {
  /** UTC, to the second. */
  at: string
}

/** From before a reason was asked for (1 January 2027). Add none here. */
const WITHOUT_REASON = {
  "learned-odds@1": "2026-12-29T22:41:54Z",
  "learned-odds@2": "2026-12-29T22:41:54Z",
  "learned-odds@3": "2026-12-29T22:41:54Z",
  "learned-odds@4": "2026-12-29T22:41:54Z",
  "patient-favorite@1": "2026-12-29T22:41:54Z",
  "learned-odds@5": "2026-12-30T06:51:17Z",
  "learned-odds@6": "2026-12-30T06:51:17Z",
  "learned-odds@7": "2026-12-30T06:51:17Z",
  "learned-odds@8": "2026-12-30T06:51:17Z",
  "learned-odds@9": "2026-12-30T06:51:17Z",
  "learned-odds@10": "2026-12-30T07:51:20Z",
  "learned-odds@11": "2026-12-30T07:51:20Z",
  "late-favorite@1": "2026-12-30T08:17:19Z",
  "first-to-30@1": "2026-12-30T08:17:19Z",
  "snap-back@1": "2026-12-30T08:17:19Z",
  "follow-bitcoin@1": "2026-12-30T08:17:19Z",
  "after-a-big-window@1": "2026-12-30T08:17:19Z",
  "big-orders@1": "2026-12-30T08:17:19Z",
  "both-sides@1": "2026-12-30T08:17:19Z",
  "early-dip@1": "2026-12-30T08:17:19Z",
  "early-drop@1": "2026-12-30T08:17:19Z",
  "long-shot@1": "2026-12-30T08:17:19Z",
  "hourly-learned-odds@1": "2026-12-30T08:17:19Z",
  "above-98@1": "2026-12-30T08:38:51Z",
  "learned-odds@12": "2026-12-30T17:00:00Z",
  "learned-odds@13": "2026-12-30T17:00:00Z",
  "above-98@2": "2026-12-30T17:00:00Z",
  "ladder-above-98@1": "2026-12-30T17:00:00Z",
  "above-98@3": "2026-12-31T23:29:53Z",
} as const

/**
 * Every version since, with why it was made and what it should bring. This file is public:
 * no result of a test on Kalshi's data belongs here, the experiment has it.
 */
const WITH_REASON: Readonly<Record<string, Published & Why>> = {}

export const PUBLISHED: Readonly<Record<string, Published>> = {
  ...Object.fromEntries(
    Object.entries(WITHOUT_REASON).map(([id, at]) => [id, { at }])
  ),
  ...WITH_REASON,
}
