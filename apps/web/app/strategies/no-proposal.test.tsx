/** The words of each reason. `components/views/strategies.test.tsx` finds them on the page and in `strategies_list`. */
import { planFor, type Rule } from "@ktrader/core"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { ProposalEvidence } from "@ktrader/core/strategy/propose"
import { recentEdges } from "@ktrader/core/strategy/recent"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { NoProposals } from "@/components/strategies/no-proposals"

import { hashOf } from "./hash"
import { noProposalsFor } from "./no-proposal"
import type { ProposalReading } from "./proposals"

const NOW = Date.UTC(2026, 11, 29, 19)
const ON_DUTY = findVersion("learned-odds@4")!
const reading = (rule: Rule, ...series: string[]): ProposalReading => ({
  control: {
    plan:
      series.length === 0
        ? planFor(rule)
        : {
            kind: "set",
            legs: [
              {
                id: "one",
                rule,
                markets: series.map((one) => ({ series: one, share: 0.5 })),
              },
            ],
          },
  },
  controlProblem: null,
  status: { engine: ENGINE_VERSION },
})
const test = recentEdges(
  sampleDays(NOW, 30, 20, 7_000, () => 15),
  NOW
)
/** Every version made the same, so none is better. */
const SAME = { from: test, to: test, held: 30 }

/** Those that may take the place of version 4 when it trades alone. */
const others = noProposalsFor("real", reading(ON_DUTY.rule), () => SAME)
const count = Number(/\d+/.exec(others[0]?.words ?? "")?.[0])
const [last, ...rest] = STRATEGY_VERSIONS.filter(
  ({ strategyId, hash }) =>
    strategyId === ON_DUTY.strategyId && hash !== ON_DUTY.hash
)
const wordsFor = (
  evidence: ProposalEvidence,
  series: string[] = [],
  gone: string[] = []
) =>
  noProposalsFor(
    "real",
    reading(ON_DUTY.rule, ...series),
    evidence,
    new Set(gone)
  ).map(({ words }) => words)

describe("the words of a reason", () => {
  it("count the versions that were compared, and those that could not be yet", () => {
    expect(count).toBeGreaterThan(2)
    expect(wordsFor(() => SAME)).toEqual([
      `None of the ${count} other versions did clearly better.`,
    ])
    expect(wordsFor((_, to) => (to === last?.hash ? null : SAME))).toEqual([
      `None of the ${count - 1} versions that could be compared did clearly better. 1 more cannot be compared yet.`,
    ])
    const begin = `None of the ${count - 2} versions that could be compared did clearly better.`
    const without =
      (ofLast: null | "never"): ProposalEvidence =>
      (_, to) =>
        to === last?.hash ? ofLast : to === rest[0]?.hash ? "never" : SAME
    expect(wordsFor(without("never"))).toEqual([
      `${begin} The daily tests cannot compare 2 others.`,
    ])
    expect(wordsFor(without(null))).toEqual([
      `${begin} 1 more cannot be compared yet. The daily tests cannot compare 1 other.`,
    ])
    // The owner deleted all but one, and no word is said of those.
    expect(
      wordsFor(
        () => SAME,
        [],
        rest.map(({ hash }) => hash)
      )
    ).toEqual(["The one other version did not do clearly better."])
  })

  it("name the contracts that a strategy on several waits for", () => {
    const both = ["KXBTC15M", "KXSOL15M"]
    expect(
      wordsFor(
        (_from, _to, series) =>
          series === "KXSOL15M" ? { ...SAME, held: 14 } : SAME,
        both
      )
    ).toEqual([
      `None of the ${count} other versions did clearly better on all its contracts.`,
    ])
    expect(wordsFor(() => ({ ...SAME, held: 14 }), both)).toEqual([
      "Too few shared days to compare on Bitcoin: 14 of 28.",
    ])
    expect(wordsFor(() => "too_old", both)).toEqual([
      "The last full day of the tests on Bitcoin is more than 3 days back, so nothing can be compared.",
    ])
    expect(
      wordsFor(
        (_from, _to, series) => (series === "KXSOL15M" ? "never" : null),
        both
      )
    ).toEqual([
      "The daily tests cannot compare its versions on Solana. What they make on paper can show which is better.",
    ])
  })

  it("do not say 0 of 28 days for tests that stopped days ago, also when a version has none", () => {
    for (const none of [last, rest[0]])
      expect(
        wordsFor((_, to) => (to === none?.hash ? null : "too_old"))
      ).toEqual([
        "The last full day of the tests is more than 3 days back, so nothing can be compared.",
      ])
  })

  it("hand out the counts that tell the best there is from the best so far", () => {
    const versionsFor = (evidence: ProposalEvidence) =>
      noProposalsFor("real", reading(ON_DUTY.rule), evidence).map(
        ({ versions }) => versions
      )
    expect(versionsFor(() => SAME)).toEqual([
      { compared: count, notCompared: 0, neverCompared: 0 },
    ])
    expect(versionsFor((_, to) => (to === last?.hash ? null : SAME))).toEqual([
      { compared: count - 1, notCompared: 1, neverCompared: 0 },
    ])
    expect(
      versionsFor((_, to) => (to === last?.hash ? "never" : SAME))
    ).toEqual([{ compared: count - 1, notCompared: 0, neverCompared: 1 }])
    expect(versionsFor(() => null)).toEqual([null])
  })

  it("tell a lost plan, which wants a strategy again, from storage that does not answer", () => {
    const told = (more: Partial<ProposalReading>) =>
      noProposalsFor(
        "real",
        { ...reading(ON_DUTY.rule), ...more },
        () => SAME
      ).map(({ reason }) => reason)
    expect(told({ controlProblem: "damaged", lost: ["plan"] })).toEqual([
      "plan_lost",
    ])
    expect(told({ lost: ["plan"] })).toEqual(["plan_lost"])
    expect(told({ controlProblem: "unreachable" })).toEqual(["unreadable"])
    expect(noProposalsFor("real", null, () => SAME)).toMatchObject([
      { reason: "unreadable" },
    ])
  })

  it("call a rule of the owner by its name", () => {
    const own = { ...ON_DUTY.rule, cooldown: 123 }
    expect(
      noProposalsFor(
        "real",
        reading(own),
        () => SAME,
        new Set(),
        (hash) => (hash === hashOf(own) ? "My patient one" : undefined)
      )
    ).toMatchObject([{ strategy: "My patient one", contracts: ["Bitcoin"] }])
  })

  // No stored plan can hold such a rule, so only this test and not the one of the page has it.
  it("say that a rule cannot be read", () => {
    const broken = { ...ON_DUTY.rule, cooldown: Number.NaN }
    expect(hashOf(broken)).toBeNull()
    const found = noProposalsFor("real", reading(broken), () => SAME)
    expect(found).toMatchObject([{ reason: "unknown_rule", strategy: null }])
    expect(
      renderToStaticMarkup(<NoProposals noProposals={found} proposals={[]} />)
    ).toContain(
      "No suggestion for the real-money bot. One of its rules is too old to be read. Assign its strategies again."
    )
  })
})
