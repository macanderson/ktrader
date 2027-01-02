import { defaultPlan } from "@ktrader/core"
import type { DayTally } from "@ktrader/core/sim/stats"
import { recentEdges } from "@ktrader/core/strategy/recent"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { describe, expect, it } from "vitest"

import type { StrategyRow } from "@/app/strategies/load"
import type { Proposal } from "@/app/strategies/proposals"

import {
  edgeCell,
  moveWords,
  proposalSums,
  proposalTitle,
  proposalWords,
  recentGroups,
} from "./recent-words"

const NOW = Date.UTC(2026, 11, 29, 19)
const test = (days: number, trades: number, wins: (day: number) => number) =>
  recentEdges(sampleDays(NOW, days, trades, 7_000, wins), NOW)
const NONE = recentEdges([] as DayTally[], NOW)

type Coin = StrategyRow["coins"][number]
/** A strategy on one contract type. Only what the words read. */
const on = (
  name: string,
  recent: ReturnType<typeof test>,
  bots: Partial<Record<"real" | "paper", ReturnType<typeof test>>> = {}
): Coin =>
  ({
    series: name,
    name,
    followed: { recent },
    traded: {
      real: bots.real ? { recent: bots.real } : null,
      paper: bots.paper ? { recent: bots.paper } : null,
    },
  }) as unknown as Coin

describe("the table of the last days", () => {
  it("puts the surest edge first and what the bots bought under its test", () => {
    // The same average on one day in ten of the trades is less sure.
    const few = test(28, 2, (day) => (day % 2 === 0 ? 2 : 1))
    const many = test(28, 40, (day) => (day % 2 === 0 ? 31 : 29))
    const groups = recentGroups({
      ref: "version:learned-odds@12",
      coins: [
        on("few", few),
        on("nothing", NONE),
        on("many", many, { paper: NONE, real: test(3, 4, () => 3) }),
      ],
    })
    expect(
      groups.map((group) => group.map(({ coin, bot }) => [coin, bot]))
    ).toEqual([
      [
        ["many", null],
        ["many", "real"],
      ],
      [["few", null]],
    ])
  })

  it("says what a contract made and how sure that is", () => {
    const week = test(28, 20, (day) => (day % 2 === 0 ? 16 : 14))[0]?.stats
    const cell = edgeCell(week ?? null)
    expect(cell?.made).toMatch(/¢|\$/)
    expect(cell?.sure).toMatch(/, 120 trades$/)
    const one = test(1, 4, () => 3)[0]?.stats
    expect(edgeCell(one ?? null)?.sure).toBe("4 trades on one day")
    // Two days that went so differently that nobody can say how far off their average is.
    const uneven = recentEdges(
      sampleDays(NOW, 2, 12, 5_000, (day) => (day % 2 === 0 ? 7 : 4)),
      NOW
    )[0]?.stats
    expect(uneven?.margin).toBe(10_000)
    expect(edgeCell(uneven ?? null)?.sure).toBe("24 trades on 2 days")
    expect(edgeCell(NONE[0]?.stats ?? null)).toBeNull()
    expect(edgeCell(null)).toBeNull()
  })
})

describe("a proposal in words", () => {
  const proposal: Proposal = {
    key: "real  learned-odds@12",
    side: "real",
    from: "Learned odds 4",
    to: "Learned odds 12",
    coins: [
      {
        name: "Bitcoin",
        // One day in two lost a little, so there is a margin to speak of.
        from: test(28, 20, () => 13),
        to: test(28, 20, (day) => (day % 2 === 0 ? 16 : 14)),
        held: 200,
      },
    ],
    command: {
      kind: "assign",
      strategy: "version:learned-odds@12",
      onPlan: "none",
    },
    plan: defaultPlan(),
  }

  it("says what changes, what both made, and which bot the press moves", () => {
    expect(proposalTitle(proposal)).toBe(
      "Trade Learned odds 12 in place of Learned odds 4"
    )
    expect(moveWords({ side: "real" })).toBe("Move the real-money bot")
    expect(
      moveWords({
        side: "real",
        bot: { id: "b00001", name: "Ether", side: "real" },
      })
    ).toBe("Move Ether")
    const [words] = proposalWords(proposal)
    expect(words).toContain(
      "In the last 28 days its test on Bitcoin made $20.60 with one contract an order, in 540 trades."
    )
    expect(words).toContain("Learned odds 4 lost $32.40 there.")
    expect(words).toContain("In the last 90 days: $22.40 against −$33.60.")
    // The row itself only sets both sums against each other.
    expect(proposalSums(proposal)).toEqual([
      "Bitcoin, last 28 days: +$20.60 against −$32.40",
    ])
    // A shorter test is not called one of 90 days.
    const short = proposal.coins.map((coin) => ({ ...coin, held: 41 }))
    expect(proposalWords({ ...proposal, coins: short })[0]).toContain(
      "In the last 41 days: $22.40 against −$33.60."
    )
  })
})
