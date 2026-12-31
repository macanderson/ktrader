/** What is proposed for a bot, and that its command changes one strategy and nothing else. */
import { type BotPlan, planFor, type Rule } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { findVersion } from "@ktrader/core/strategy/catalog"
import type { ProposalEvidence } from "@ktrader/core/strategy/propose"
import { recentEdges } from "@ktrader/core/strategy/recent"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { describe, expect, it } from "vitest"

import { planKey } from "../bot/plan-set"

import { type ProposalReading, proposalsFor } from "./proposals"

const NOW = Date.UTC(2026, 11, 29, 19)
const versionOf = (id: string) => {
  const found = findVersion(id)
  if (!found) throw new Error(`No version ${id} in the catalog.`)
  return found
}
const [ON_DUTY, BETTER, BESIDE] = [
  versionOf("learned-odds@4"),
  versionOf("learned-odds@12"),
  versionOf("learned-odds@2"),
]

/** Thirty days of 20 trades at 70 cents, of which `wins` won each day. */
const test = (wins: number) =>
  recentEdges(
    sampleDays(NOW, 30, 20, 7_000, () => wins),
    NOW
  )
const TESTS = new Map([
  [ON_DUTY.hash, test(15)],
  [BETTER.hash, test(16)],
])
/** Bitcoin alone has tests, and there `BETTER` made more than `ON_DUTY`. */
const evidence: ProposalEvidence = (from, to, series) => {
  const [one, other] = [TESTS.get(from), TESTS.get(to)]
  return series === "KXBTC15M" && one && other
    ? { from: one, to: other, held: 30 }
    : null
}

const reading = (
  plan: BotPlan | null,
  more: Partial<ProposalReading> = {}
): ProposalReading => ({
  control: { plan },
  controlProblem: null,
  status: { engine: ENGINE_VERSION },
  ...more,
})
const leg = (id: string, rule: Rule, series: string): PlanLeg => ({
  id,
  rule,
  markets: [{ series, share: 0.5, grows: true }],
})

describe("the proposals for a bot", () => {
  it("names the better version and assigns it alone where the plan is one rule", () => {
    const [proposal, ...more] = proposalsFor(
      "real",
      reading(planFor(ON_DUTY.rule)),
      evidence
    )
    expect(more).toEqual([])
    expect(proposal).toMatchObject({
      side: "real",
      coins: [{ name: "Bitcoin" }],
      command: {
        kind: "assign",
        strategy: "version:learned-odds@12",
        onPlan: planKey(planFor(ON_DUTY.rule)),
      },
    })
    expect(proposal?.from).toContain("Learned odds 4")
    expect(proposal?.to).toContain("Learned odds 12")
  })

  it("never proposes one that the owner deleted", () => {
    const on = reading(planFor(ON_DUTY.rule))
    const names = (...gone: string[]) =>
      proposalsFor("real", on, evidence, new Set(gone))
    expect(names(ON_DUTY.hash)).toHaveLength(1)
    expect(names(BETTER.hash)).toEqual([])
  })

  it("says whether the better version is one of our best, for the engine of that bot", () => {
    const bestOn = (series: string, engine: number, rule = ON_DUTY.rule) =>
      proposalsFor(
        "real",
        reading(
          { kind: "set", legs: [leg("one", rule, series)] },
          { status: { engine } }
        ),
        (from, to) => evidence(from, to, "KXBTC15M")
      ).map((one) => [one.to.replace(/:.*/, ""), one.isOurBest])
    expect(bestOn("KXBTC15M", ENGINE_VERSION)).toEqual([
      ["Learned odds 12", true],
    ])
    // Our best setups trade Bitcoin and three other coins, and none of them this one.
    expect(bestOn("KXDOGE15M", ENGINE_VERSION)).toEqual([
      ["Learned odds 12", false],
    ])
  })

  it("changes one strategy of a set, and keeps every other one with its coins and shares", () => {
    const own: Rule = { ...BESIDE.rule, cooldown: 123 }
    const legs = [
      leg("btc", ON_DUTY.rule, "KXBTC15M"),
      leg("eth", BESIDE.rule, "KXETH15M"),
      leg("own", own, "KXSOL15M"),
    ]
    const [proposal] = proposalsFor(
      "paper",
      reading({ kind: "set", legs }),
      evidence
    )
    expect(proposal?.command).toEqual({
      kind: "assign_set",
      onPlan: planKey({ kind: "set", legs }),
      legs: [
        {
          id: "btc",
          strategy: "version:learned-odds@12",
          markets: legs[0]?.markets,
        },
        {
          id: "eth",
          strategy: "version:learned-odds@2",
          markets: legs[1]?.markets,
        },
        {
          id: "own",
          // A rule without a name keeps the very rule that the plan holds.
          strategy: expect.stringMatching(/^plan:/) as string,
          markets: legs[2]?.markets,
        },
      ],
    })
  })

  it("never lets the small edges of our best setup buy what its main rule buys", () => {
    const [main, small] = [
      versionOf("learned-odds@12"),
      versionOf("learned-odds@13"),
    ]
    const found = proposalsFor(
      "real",
      reading({
        kind: "set",
        legs: [
          leg("btc", main.rule, "KXBTC15M"),
          leg("small", small.rule, "KXBTC15M"),
        ],
      }),
      // Every other version looks better than both.
      () => ({ from: test(15), to: test(16), held: 30 })
    )
    expect(found.map(({ from }) => from)).toEqual([
      expect.stringContaining("Learned odds 12"),
    ])
    const [to] = found
    const [, id] = /Learned odds (\d+)/.exec(to?.to ?? "") ?? []
    const { entry } = versionOf(`learned-odds@${id}`).rule
    expect(entry).toMatchObject({ kind: "edge" })
    // From where the small edges end.
    expect(entry.kind === "edge" && entry.minEdge).toBeGreaterThanOrEqual(1)
  })

  it.each<[string, ProposalReading | null]>([
    ["a bot that could not be read", null],
    [
      "commands that are damaged",
      reading(planFor(ON_DUTY.rule), { controlProblem: "damaged" }),
    ],
    [
      "commands that did not answer",
      reading(planFor(ON_DUTY.rule), { controlProblem: "unreachable" }),
    ],
    ["a plan that was lost", reading(null, { lost: ["plan"] })],
    [
      "a rule that is not in the catalog",
      reading(planFor({ ...ON_DUTY.rule, cooldown: 123 })),
    ],
    [
      "a bot whose engine is too old for the better version",
      reading(planFor(ON_DUTY.rule), { status: { engine: 1 } }),
    ],
  ])("proposes nothing for %s", (_, one) => {
    expect(proposalsFor("real", one, evidence)).toEqual([])
  })
})
