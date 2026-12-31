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
      "The tests on Bitcoin are more than 3 days behind, so nothing can be compared.",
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
