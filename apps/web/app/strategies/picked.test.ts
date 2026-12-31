import { type BotPlan, planFor } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import { pickedOf, scoreBook } from "./picked"

const RULE = findVersion("learned-odds@12")!.rule
const OTHER = findVersion("learned-odds@2")!.rule
type Row = Parameters<typeof scoreBook>[0] extends Iterable<infer T> ? T : never

/** A test with these scores. The book reads nothing else of it. */
const scored = (series: string, profit: number, safety: number) => ({
  series,
  line: { ts: 1, account: { kScores: { profit, safety, days: 90 } } },
  account: { kScores: { profit, safety, days: 90 } },
})
const row = (of: object): Row =>
  ({ rule: RULE, nightly: [], backtested: null, ...of }) as unknown as Row

const leg = (id: string, rule: PlanLeg["rule"], series: string): PlanLeg => ({
  ...{ id, rule },
  markets: [{ series, share: 0.5 }],
})
const set = (...legs: PlanLeg[]): BotPlan => ({ kind: "set", legs })

it("lists every asset class with every strategy and its scores on those very contracts", () => {
  const book = scoreBook([
    row({ nightly: [scored("KXBTC15M", 84, 54), scored("KXETH15M", 12, 70)] }),
  ])
  const plan = set(
    leg("inx", RULE, "KXINXU"),
    leg("eth", RULE, "KXETH15M"),
    leg("btc", RULE, "KXBTC15M"),
    leg("old", OTHER, "KXBTC15M")
  )
  const [crypto, indexes, ...more] = pickedOf(plan, book)
  expect(more).toEqual([])
  expect([crypto?.of.name, indexes?.of.name]).toEqual([
    "Crypto",
    "Stock indexes",
  ])
  expect(
    crypto?.lines.map(({ contracts, scores }) => [contracts, scores])
  ).toEqual([
    ["Bitcoin, 15-minute up or down", { profit: 84, safety: 54 }],
    ["Bitcoin, 15-minute up or down", null],
    ["Ethereum, 15-minute up or down", { profit: 12, safety: 70 }],
  ])
  expect(crypto?.lines[0]).toMatchObject({
    strategy: expect.stringContaining("Learned odds 12") as string,
    share: 0.5,
  })
  expect(indexes?.lines).toMatchObject([{ scores: null }])
})

it("lists one strategy alone on its own contracts, whatever its trade size", () => {
  const book = scoreBook([row({ nightly: [scored("KXBTC15M", 84, 54)] })])
  const sized = { ...RULE, size: { kind: "contracts", contracts: 7 } as const }
  expect(pickedOf(planFor(sized), book)).toMatchObject([
    { lines: [{ share: 1, scores: { profit: 84, safety: 54 } }] },
  ])
})

it("takes the scores of the newest night, and of a backtest where no night has any", () => {
  const backtested = scored("KXBTC15M", 20, 30)
  const scores = (one: object) =>
    pickedOf(planFor(RULE), scoreBook([row(one)]))[0]?.lines[0]?.scores
  expect(scores({ backtested })).toEqual({ profit: 20, safety: 30 })
  expect(scores({ backtested, nightly: [scored("KXBTC15M", 84, 54)] })).toEqual(
    { profit: 84, safety: 54 }
  )
  const problem = { series: "KXBTC15M", line: { ts: 1, problem: "No days." } }
  expect(scores({ nightly: [problem] })).toBeNull()
})
