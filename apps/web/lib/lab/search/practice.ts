/** Stand-in data of the search, for `?practice`. Every rule and every number here is made up. */
import type { SearchSummary } from "@ktrader/live/search/summary"

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 30, 12)

const round = (
  number: number,
  lane: string,
  part: Partial<SearchSummary["rounds"][number]> = {}
): SearchSummary["rounds"][number] => ({
  ...{ number, lane, plan: "sample@1" },
  ...{ startedTs: NOW - (4 - number) * DAY, endedTs: NOW - (4 - number) * DAY },
  ...{ scored: 15_660, copies: 2_310, bar: 4.4, effective: 9_200 },
  ...{ passed: 0, replayed: 0, needBooks: 0, checked: 0, survived: 0 },
  experiment: `sample-search-${number}`,
  ...part,
})

export const practiceSearch: SearchSummary = {
  ...{ isOn: true, problem: null, why: "A sample.", changedTs: NOW - 9 * DAY },
  ...{ minutesADay: 20, hoursBetween: 24, plan: "sample@1" },
  proof: {
    ...{ tiers: 1, plan: "sample@1", parityRules: 24, parityOff: 0 },
    ...{ emptyRounds: 120, emptyPassed: 2, plantedRounds: 30 },
    plantedFound: 21,
  },
  waitsFor: "It waits for the time of the next round.",
  nextTs: NOW + DAY / 2,
  round: null,
  reached: {
    ...{ scored: 46_980, copies: 6_930, effective: 27_600, passed: 61 },
    ...{ replayed: 3, checked: 2, survived: 1, candidates: 1 },
  },
  ...{ bar: 4.62, mostChecks: 200, mostCandidates: 5, lastWeek: 46_980 },
  lanes: [
    {
      id: "known-edge",
      words: "Around an edge that is known.",
      ...{ tried: 30_000, size: 90_000 },
    },
    {
      id: "open",
      words: "Everything else that minute bars hold.",
      ...{ tried: 15_000, size: 120_000 },
    },
  ],
  regions: 412,
  coverage: [],
  edges: { value: 1, low: 1, high: 1 },
  survivors: [
    {
      hash: "sample00000001",
      words:
        "What the side costs now: at least 88 cents; Minutes to the close: at most 5 minutes | buys at the offer | once | holds to the result",
      ...{ round: 2, ts: NOW - 2 * DAY, cents: 0.9, error: 0.4, trades: 312 },
      ...{ candidate: 2, waitsFor: null, rule: null },
      pairs: [
        {
          ...{ name: "Sample rule A", overlap: 0.12 },
          daily: { value: 0.18, low: 0.02, high: 0.33 },
          worstDays: null,
          ...{ worstWindowCents: 176, sharedDays: 74 },
        },
      ],
    },
  ],
  rounds: [
    round(3, "known-edge", { passed: 24, replayed: 1 }),
    round(2, "open", { passed: 37, replayed: 2, checked: 2, survived: 1 }),
    round(1, "known-edge"),
  ],
}
