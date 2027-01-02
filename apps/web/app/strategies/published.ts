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

/** The two questions of the side-by-side test of the pace (`packages/core/src/rules/pace-test.ts`). */
const [ENTRIES, EXITS] = [
  "pace-entries-by-change",
  "pace-exits-by-change",
] as const

/** Whether a turn should wait for the minute that its odds rest on (`packages/core/src/live/minute-wait.ts`). */
const WAITING = "waits-for-the-minute"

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
const WITH_REASON: Readonly<Record<string, Published & Why>> = {
  "pace-test@1": {
    at: "2027-01-02T04:00:00Z",
    reason:
      "The slow half of the test of when to buy: the same rule as pace-test@2, which decides once a minute as every version before it.",
    expected:
      "Nothing to earn by itself. It is what pace-test@2 is held against on the same windows.",
    expectedPercentADay: null,
    experiment: ENTRIES,
  },
  "pace-test@2": {
    at: "2027-01-02T04:00:00Z",
    reason:
      "Every bot can react to each change of the market now. Whether it should buy that way is not known, so this one does and nothing else about it differs from pace-test@1.",
    expected:
      "More trades than pace-test@1, and an answer whether they pay. Faster is not taken for better: it can as well buy more of what goes wrong.",
    expectedPercentADay: null,
    experiment: ENTRIES,
  },
  "pace-test@3": {
    at: "2027-01-02T04:00:00Z",
    reason:
      "The slow half of the test of when to get out: the same rule as pace-test@4, which buys, sells and takes back once a minute.",
    expected:
      "Nothing to earn by itself. It is what pace-test@4 is held against on the same windows.",
    expectedPercentADay: null,
    experiment: EXITS,
  },
  "pace-test@4": {
    at: "2027-01-02T04:00:00Z",
    reason:
      "It buys in the same turns as pace-test@3, and sells and takes back a bid at every change, so that the test is about getting out alone.",
    expected:
      "Smaller losses at its line than pace-test@3, and some windows sold that would have won. The test says which weighs more.",
    expectedPercentADay: null,
    experiment: EXITS,
  },
  "learned-odds@14": {
    at: "2027-01-02T22:00:00Z",
    reason:
      "A bot can decide a minute before the index price that ends it has arrived. This is learned-odds@12 and waits for that price, one second at most.",
    expected:
      "Odds as fresh as in the tests, for an order that goes out a moment later. Nobody knows which weighs more, and only trades on the same windows as learned-odds@12 can tell.",
    expectedPercentADay: null,
    experiment: WAITING,
  },
}

export const PUBLISHED: Readonly<Record<string, Published>> = {
  ...Object.fromEntries(
    Object.entries(WITHOUT_REASON).map(([id, at]) => [id, { at }])
  ),
  ...WITH_REASON,
}
