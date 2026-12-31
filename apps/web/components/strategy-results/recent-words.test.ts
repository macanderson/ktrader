import type { DayTally } from "@ktrader/core/sim/stats"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { recentEdges } from "@ktrader/core/strategy/recent"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { describe, expect, it } from "vitest"

import type { StrategyRow } from "@/app/strategies/load"
import type { Proposal } from "@/app/strategies/proposals"

import {
  edgeCell,
  firstGroups,
  moveWords,
  proposalTitle,
  proposalWords,
  recentGroups,
} from "./recent-words"

const NOW = Date.UTC(2026, 11, 29, 19)
const test = (days: number, trades: number, wins: (day: number) => number) =>
  recentEdges(sampleDays(NOW, days, trades, 7_000, wins), NOW)
const NONE = recentEdges([] as DayTally[], NOW)

type Coin = StrategyRow["coins"][number]
/** Only what the words read. */
const row = (
  ref: string,
  recent: ReturnType<typeof test>,
  bots: Partial<Record<"real" | "paper", ReturnType<typeof test>>> = {}
): StrategyRow =>
  ({
    ref,
    name: ref,
    note: "",
    rule: EVERY_MINUTE,
    coins: [
      {
        series: "KXBTC15M",
        name: "Bitcoin",
        followed: { recent },
        traded: {
          real: bots.real ? { recent: bots.real } : null,
          paper: bots.paper ? { recent: bots.paper } : null,
        },
      } as unknown as Coin,
    ],
  }) as unknown as StrategyRow

describe("the table of the last days", () => {
  it("puts the surest edge first and what the bots bought under its test", () => {
    // The same average on one day in ten of the trades is less sure.
    const few = test(28, 2, (day) => (day % 2 === 0 ? 2 : 1))
    const many = test(28, 40, (day) => (day % 2 === 0 ? 31 : 29))
    const groups = recentGroups({
      strategies: [],
      own: [
        row("few", few),
        row("nothing", NONE),
        row("many", many, { paper: NONE, real: test(3, 4, () => 3) }),
      ],
    })
    expect(
      groups.map((group) => group.map(({ name, bot }) => [name, bot]))
    ).toEqual([
      [
        ["many", null],
        ["many", "real"],
      ],
      [["few", null]],
    ])
  })

  it("shows the ten surest at first, and every one that a bot bought with", () => {
    const own = Array.from({ length: 14 }, (_, n) =>
      // The later in the list, the less it made. A bot bought with the last one.
      row(
        `r${n}`,
        test(28, 40, () => 36 - n),
        n === 13 ? { paper: test(2, 3, () => 1) } : {}
      )
    )
    const names = firstGroups(recentGroups({ strategies: [], own })).map(
      ([line]) => line?.name
    )
    expect(names).toEqual([
      ...Array.from({ length: 10 }, (_, n) => `r${n}`),
      "r13",
    ])
  })

  it("says what a contract made and how sure that is", () => {
    const week = test(28, 20, (day) => (day % 2 === 0 ? 16 : 14))[0]?.stats
    const cell = edgeCell(week ?? null)
    expect(cell?.made).toMatch(/¢|\$/)
    expect(cell?.sure).toMatch(/, 120 trades$/)
    const one = test(1, 4, () => 3)[0]?.stats
    expect(edgeCell(one ?? null)?.sure).toBe("4 trades on one day")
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
    isOurBest: true,
    command: {
      kind: "assign",
      strategy: "version:learned-odds@12",
      onPlan: "none",
    },
  }

  it("says what changes, what both made, and which bot the press moves", () => {
    expect(proposalTitle(proposal)).toBe(
      "Trade Learned odds 12 in place of Learned odds 4"
    )
    expect(moveWords("real")).toBe("Move the real-money bot")
    const [words] = proposalWords(proposal)
    expect(words).toContain(
      "In the last 28 days its test on Bitcoin made $20.60 with one contract an order, in 540 trades."
    )
    expect(words).toContain("Learned odds 4 lost $32.40 there.")
    expect(words).toContain("In the last 90 days: $22.40 against −$33.60.")
    // A shorter test is not called one of 90 days.
    const short = proposal.coins.map((coin) => ({ ...coin, held: 41 }))
    expect(proposalWords({ ...proposal, coins: short })[0]).toContain(
      "In the last 41 days: $22.40 against −$33.60."
    )
  })
})
