/** Which series a program may give a strategy, for every version of the catalog, with real money and on paper. */
import type { BotPlan, Rule, RuleMarket } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { expect, it } from "vitest"

import { keptRef } from "../../app/bot/plan-set"
import { marketName } from "../../app/strategies/markets"

import { testTools } from "../testing/tools"

import { planOfWanted } from "./bot-sets"

/** Written out, so that a series which is opened to every strategy is seen here. */
const OFFERED: Record<RuleMarket, readonly string[]> = {
  updown: ["KXBTC15M", "KXETH15M", "KXSOL15M", "KXXRP15M"],
  above: ["KXBTCD"],
  ladder: ["KXBTCD"],
  range: ["KXBTC"],
}
const ON_PAPER = [
  "above-98@2 KXDOGE15M",
  "above-98@3 KXDOGE15M",
  "pace-test@1 KXDOGE15M",
  "pace-test@2 KXDOGE15M",
  "pace-test@3 KXDOGE15M",
  "pace-test@4 KXDOGE15M",
]
const ALL = [
  ...UPDOWN_SERIES.map(({ series }) => series),
  ...["KXBTCD", "KXBTC", "KXNONE"],
]

it.each(["paper", "real"] as const)(
  "lets a bot (%s) trade the offered series, and the favorites above 98¢ and the tests of the pace on Dogecoin on paper alone",
  async (side) => {
    const tools = await testTools().bot("paper")
    const allowed: string[] = []
    for (const { id } of STRATEGY_VERSIONS)
      for (const series of ALL) {
        const markets = [{ series, sharePercent: 100, grows: false }]
        const wanted = [{ id: null, strategy: `version:${id}`, markets }]
        const made = await planOfWanted(wanted, null, side, null, tools)
        if (made.ok) {
          allowed.push(`${id} ${series}`)
          // The pages and the agent call it by a name.
          expect(marketName(series)).not.toContain(series)
        } else
          expect(made.refusal.error).toContain(
            `cannot trade the series ${series}.`
          )
      }
    const before = STRATEGY_VERSIONS.flatMap(({ id, rule }) =>
      OFFERED[rule.market].map((series) => `${id} ${series}`)
    )
    expect(allowed.toSorted()).toEqual(
      [...before, ...(side === "paper" ? ON_PAPER : [])].toSorted()
    )
  }
)

it.each([
  ["paper", "package", true],
  ["real", "package", false],
  ["paper", undefined, false],
] as const)(
  "lets a bot (%s) trade a currency pair by odds from %s: %s",
  async (side, numbers, isAllowed) => {
    const tools = await testTools().bot("paper")
    const rule: Rule = {
      ...STRATEGY_VERSIONS.find(({ rule }) => rule.market === "updown")!.rule,
      entry: {
        ...{ kind: "edge", minEdge: 5, odds: "blended" },
        ...(numbers && { numbers, modelVersion: "sample-1" }),
      },
    }
    const markets = [{ series: "KXUSDJPY15M", sharePercent: 100, grows: false }]
    const before = [{ series: "KXBTC15M", share: 1 }]
    const held: BotPlan = {
      kind: "set",
      legs: [{ id: "own", rule, markets: before }],
    }
    const wanted = [{ id: "own", strategy: keptRef(rule), markets }]
    const made = await planOfWanted(wanted, held, side, null, tools)
    expect(made.ok).toBe(isAllowed)
  }
)
