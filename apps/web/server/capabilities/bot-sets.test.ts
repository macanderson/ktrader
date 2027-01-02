/** Which series a program may give a strategy, for every version of the catalog, with real money and on paper. */
import type { RuleMarket } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { expect, it } from "vitest"

import { testTools } from "../testing/tools"

import { planOfWanted } from "./bot-sets"

/** Written out, so that a series which is opened to every strategy is seen here. */
const OFFERED: Record<RuleMarket, readonly string[]> = {
  updown: ["KXBTC15M", "KXETH15M", "KXSOL15M", "KXXRP15M"],
  above: ["KXBTCD"],
  ladder: ["KXBTCD"],
  range: ["KXBTC"],
}
const ON_PAPER = ["above-98@2 KXDOGE15M", "above-98@3 KXDOGE15M"]
const ALL = [
  ...UPDOWN_SERIES.map(({ series }) => series),
  ...["KXBTCD", "KXBTC", "KXNONE"],
]

it.each(["paper", "real"] as const)(
  "lets a bot (%s) trade the offered series, and the favorites above 98¢ on Dogecoin on paper alone",
  async (side) => {
    const tools = await testTools().bot("paper")
    const allowed: string[] = []
    for (const { id } of STRATEGY_VERSIONS)
      for (const series of ALL) {
        const markets = [{ series, sharePercent: 100, grows: false }]
        const wanted = [{ id: null, strategy: `version:${id}`, markets }]
        const made = await planOfWanted(wanted, null, side, null, tools)
        if (made.ok) allowed.push(`${id} ${series}`)
        else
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
