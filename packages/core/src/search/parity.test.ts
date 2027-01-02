import { describe, expect, it } from "vitest"

import { bitcoinDays } from "../testing/bitcoin-days"
import { looksOf } from "./looks"
import { comparedWith } from "./parity"
import { PARITY_RULES } from "./parity-rules"
import { HOLD } from "./rule"
import { scorerOf, strengthOf } from "./score"
import { summarize } from "../sim/stats"
import { backtestTrades } from "./parity"
import { fromRule, toRule } from "./translate"

const markets = bitcoinDays({ seed: 7, days: 12 }).flatMap(
  ({ windows }) => windows
)
const looks = looksOf(markets, { learnFrom: markets })
const scorer = scorerOf(looks)

const fastOf = (name: string) => {
  const one = PARITY_RULES.find((rule) => rule.name === name)
  if (!one) throw new Error(`There is no rule ${name}.`)
  const fast = fromRule(one.rule)
  if (typeof fast === "string") throw new Error(fast)
  return { rule: one.rule, fast }
}

describe("the search and the backtest", () => {
  it("knows at least twenty varied rules to compare", () => {
    expect(PARITY_RULES.length).toBeGreaterThanOrEqual(20)
    expect(new Set(PARITY_RULES.map(({ name }) => name)).size).toBe(
      PARITY_RULES.length
    )
  })

  it.each(PARITY_RULES.map(({ name }) => name))(
    "make the same trades, fills, fees and profit: %s",
    (name) => {
      const { rule, fast } = fastOf(name)
      const parity = comparedWith(looks, scorer, rule, fast)
      expect(parity).toMatchObject({
        onlyOld: 0,
        onlyFast: 0,
        differ: 0,
        problem: null,
      })
    }
  )

  it("are compared on trades, not on silence", () => {
    const busy = PARITY_RULES.filter(({ name }) => {
      const { fast } = fastOf(name)
      return scorer.trades(fast).length > 0
    })
    expect(busy.length).toBeGreaterThanOrEqual(20)
  })

  it("measure a rule by the same t-value", () => {
    for (const { name } of PARITY_RULES) {
      const { rule, fast } = fastOf(name)
      // The scorer at hand buys one contract, and the fee of ten is rounded once.
      if (rule.size.kind === "contracts" && rule.size.contracts !== 1) continue
      const { t, net } = strengthOf(scorer.score(fast))
      const old = summarize(backtestTrades(looks, rule))
      expect(t, name).toBeCloseTo(old.t, 9)
      expect(net, name).toBeCloseTo(old.net, 9)
    }
  })

  it("can read a rule of the search back as one that a bot trades", () => {
    for (const { name } of PARITY_RULES) {
      const { fast } = fastOf(name)
      const rule = toRule(fast)
      if (typeof rule === "string") continue
      expect(comparedWith(looks, scorer, rule, fast).problem, name).toBeNull()
    }
  })

  it("says in words why a rule has no form for a bot", () => {
    const odd = toRule({
      form: 1,
      when: [
        {
          variable: "price-lag@1",
          lookback: 2,
          transform: { kind: "now" },
          comparison: "at_least",
          threshold: 1,
        },
      ],
      order: { kind: "take" },
      exit: HOLD,
      most: 1,
    })
    expect(typeof odd).toBe("string")
  })
})
