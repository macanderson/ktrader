import { describe, expect, it } from "vitest"

import { defaultPlan, isCounted, planFor, planProblem, ruleOf } from "./bot"
import type { BotPlan } from "./bot"
import { UNKNOWN_SHARD } from "./market"
import { moneySizer } from "./money"
import {
  EVERY_SERIES,
  freeLegId,
  growsFrom,
  isLegId,
  legIdOf,
  legsKey,
  legsOf,
  marketOf,
  orderPrefix,
  ruleKey,
  rulesOf,
  seriesOfPlan,
  setProblem,
  shardToTrade,
  shareSizer,
  sizedWith,
  tickerOfRuleKey,
} from "./plan-legs"
import type { PlanLeg } from "./plan-legs"
import { newClientId } from "./risk/order-machine"
import type { Rule } from "./rule"
import { LADDER_ABOVE_98 } from "./rules/ladder-above-98"
import { EVERY_MINUTE, LEARNED_ODDS } from "./rules/learned-odds"
import { entrySize } from "./rules/signal"
import { market, ruleWith, viewWith } from "./sim/testing"
import { CONTRACT, DOLLAR } from "./units"

const DEFAULTS = { updown: "BTC15", above: "BTCHOUR" } as const
const HOURLY: Rule = ruleWith({ market: "above" })

const leg = (changes: Partial<PlanLeg> = {}): PlanLeg => ({
  id: "s1",
  rule: EVERY_MINUTE,
  markets: [{ series: "BTC15", share: 1 }],
  ...changes,
})
const set = (...legs: PlanLeg[]): BotPlan => ({ kind: "set", legs })

describe("legsOf", () => {
  it("reads a single rule as one leg without a name, on the series for whoever names none, with the whole stake", () => {
    expect(legsOf(planFor(EVERY_MINUTE), DEFAULTS)).toEqual([
      {
        id: null,
        rule: EVERY_MINUTE,
        markets: [{ series: "BTC15", share: 1 }],
      },
    ])
    expect(legsOf(planFor(HOURLY), DEFAULTS)).toEqual([
      { id: null, rule: HOURLY, markets: [{ series: "BTCHOUR", share: 1 }] },
    ])
  })

  it("lets a single rule trade every series where nobody named one for its kind of market", () => {
    const [only] = legsOf(planFor(ruleWith({ market: "range" })), DEFAULTS)
    expect(only?.markets).toEqual([{ series: EVERY_SERIES, share: 1 }])
    expect(legsOf(defaultPlan(), {})[0]?.markets).toEqual([
      { series: EVERY_SERIES, share: 1 },
    ])
  })

  it("reads a set as its legs, in their order", () => {
    const legs = [
      leg(),
      leg({
        id: "s2",
        rule: LEARNED_ODDS,
        markets: [
          { series: "ETH15", share: 0.25 },
          { series: "SOL15", share: 0.5 },
        ],
      }),
    ]
    expect(legsOf(set(...legs), DEFAULTS)).toEqual(legs)
    expect(rulesOf(set(...legs))).toEqual([EVERY_MINUTE, LEARNED_ODDS])
    expect(rulesOf(planFor(HOURLY))).toEqual([HOURLY])
  })

  it("lists every series that a plan names once, and none for a rule that trades them all", () => {
    const plan = set(
      leg({
        markets: [
          { series: "BTC15", share: 1 },
          { series: "ETH15", share: 0.25 },
        ],
      }),
      leg({ id: "s2", markets: [{ series: "BTC15", share: 2 }] })
    )
    expect(seriesOfPlan(plan, DEFAULTS)).toEqual(["BTC15", "ETH15"])
    expect(seriesOfPlan(defaultPlan(), DEFAULTS)).toEqual(["BTC15"])
    expect(seriesOfPlan(defaultPlan(), {})).toEqual([])
  })
})

describe("marketOf", () => {
  const eth = market({ seriesTicker: "ETH15" })

  it("finds the series of a market among those of the leg", () => {
    const both = leg({
      markets: [
        { series: "BTC15", share: 1 },
        { series: "ETH15", share: 0.25 },
      ],
    })
    expect(marketOf(both, eth)).toEqual({ series: "ETH15", share: 0.25 })
    expect(marketOf(leg(), eth)).toBe(null)
  })

  it("leaves out a market of another kind than the rule is for", () => {
    const hourly = market({ seriesTicker: "BTC15", kind: "above" })
    expect(marketOf(leg(), hourly)).toBe(null)
    expect(marketOf(leg({ rule: HOURLY }), hourly)).toEqual({
      series: "BTC15",
      share: 1,
    })
  })

  it("gives a rule for the ladder of an hour the contracts of the hour, and nothing else", () => {
    const [ladder] = legsOf(planFor(LADDER_ABOVE_98), {
      ...DEFAULTS,
      ladder: "BTCHOUR",
    })
    if (!ladder) throw new Error("The plan has a strategy.")
    const hour = { series: "BTCHOUR", share: 1 }
    expect(ladder.markets).toEqual([hour])
    const of = (changes: Parameters<typeof market>[0]) =>
      marketOf(ladder, market({ seriesTicker: "BTCHOUR", ...changes }))
    expect(of({ kind: "above" })).toEqual(hour)
    expect(of({ kind: "range" })).toBe(null)
    expect(of({ kind: "updown" })).toBe(null)
    expect(of({ kind: "above", seriesTicker: "BTC15" })).toBe(null)
  })

  it("takes every series for a single rule that names none", () => {
    const [only] = legsOf(defaultPlan(), {})
    expect(only && marketOf(only, eth)).toEqual({
      series: EVERY_SERIES,
      share: 1,
    })
    expect(only && marketOf(only, market({ kind: "above" }))).toBe(null)
  })

  it("takes no market of an unknown kind, not even for a rule that trades every series", () => {
    for (const name of ["updown", "above", "range", "ladder"] as const) {
      const [any] = legsOf(
        planFor({ ...EVERY_MINUTE, market: name }),
        {}
      )
      expect(any?.markets).toEqual([{ series: EVERY_SERIES, share: 1 }])
      expect(any && marketOf(any, market({ kind: "other" }))).toBe(null)
    }
  })
})

describe("setProblem", () => {
  it("has nothing to say about a set that can trade", () => {
    expect(
      setProblem([
        leg(),
        leg({
          id: "eth2",
          rule: LEARNED_ODDS,
          markets: [
            { series: "KXETH15M", share: 0.25 },
            { series: "KXSOL15M", share: 3 },
          ],
        }),
      ])
    ).toBe(null)
  })

  it("names what is wrong, one thing at a time", () => {
    expect(setProblem([])).toBe("The set has no strategy. Add one.")
    expect(setProblem([leg(), leg()])).toBe(
      'Two strategies of the set are both named "s1". Give each its own name.'
    )
    for (const id of ["", "Leg", "a-b", "nine-long", "abcdefghi"])
      expect(setProblem([leg({ id })])).toBe(
        "Strategy 1 has a name that does not fit into an order. Use 1 to 8 lower-case letters and digits."
      )
    expect(setProblem([leg(), leg({ id: "s2", markets: [] })])).toBe(
      "Strategy 2 names no series to trade. Add one."
    )
    for (const series of ["", " ", "KX ETH", EVERY_SERIES])
      expect(setProblem([leg({ markets: [{ series, share: 1 }] })])).toBe(
        "Strategy 1 names a series without a ticker. Choose the series it trades."
      )
    expect(
      setProblem([
        leg({
          markets: [
            { series: "BTC15", share: 1 },
            { series: "BTC15", share: 0.5 },
          ],
        }),
      ])
    ).toBe("Strategy 1 names the series BTC15 twice. Keep one of the two.")
    for (const share of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(setProblem([leg({ markets: [{ series: "BTC15", share }] })])).toBe(
        "Strategy 1 has no share above zero for BTC15. Set one: 1 is the whole stake."
      )
  })

  it("refuses a rule that is not valid, and says what the rule lacks", () => {
    const broken = { ...EVERY_MINUTE, maxEntries: -1 }
    const problem = setProblem([leg(), leg({ id: "s2", rule: broken })])
    expect(problem).toMatch(/^The rule of strategy 2 is not valid: /)
  })

  it("is what `planProblem` says about a set", () => {
    expect(planProblem(set(leg()))).toBe(null)
    expect(planProblem(set())).toBe("The set has no strategy. Add one.")
    expect(planProblem(set(leg({ markets: [] })))).toBe(
      "Strategy 1 names no series to trade. Add one."
    )
  })
})

describe("a set in the bot's commands", () => {
  it("never counts as proof, and shows its first rule to whoever can show one", () => {
    const plan = set(leg({ rule: LEARNED_ODDS }), leg({ id: "s2" }))
    expect(isCounted(plan)).toBe(false)
    expect(isCounted(null)).toBe(false)
    expect(isCounted({ ...planFor(EVERY_MINUTE), counted: true })).toBe(true)
    expect(ruleOf({ plan })).toBe(LEARNED_ODDS)
    // With no plan at all it is the rule of the plan that a bot starts with.
    expect(ruleOf({ plan: null })).toBe(defaultPlan().rule)
  })
})

describe("names of legs", () => {
  it("accepts what fits into an order id", () => {
    for (const id of ["a", "s1", "eth15m", "12345678"])
      expect(isLegId(id)).toBe(true)
    for (const id of ["", "S1", "s-1", "s_1", "123456789", null, 1])
      expect(isLegId(id)).toBe(false)
  })

  it("finds the first free name", () => {
    expect(freeLegId([])).toBe("s1")
    expect(freeLegId([{ id: "s1" }, { id: "s3" }])).toBe("s2")
    expect(freeLegId([{ id: "s2" }, { id: "s1" }])).toBe("s3")
  })

  it("names a new leg after what it trades, where it is told", () => {
    expect(freeLegId([], "ETH")).toBe("eth")
    expect(freeLegId([{ id: "eth" }], "ETH")).toBe("eth2")
    expect(freeLegId([{ id: "eth" }, { id: "eth2" }], "ETH")).toBe("eth3")
    // A hint that is too long or has other signs still makes a name that fits into an order's id.
    expect(freeLegId([], "Dogecoin 2.0")).toBe("dogeco")
    expect(isLegId(freeLegId([{ id: "dogeco" }], "Dogecoin 2.0"))).toBe(true)
    expect(freeLegId([{ id: "s1" }], "--")).toBe("s2")
  })

  it("gives the same name to the same set, and another one to any change", () => {
    const legs = [leg(), leg({ id: "s2", rule: LEARNED_ODDS })]
    const again = JSON.parse(JSON.stringify(legs)) as PlanLeg[]
    expect(legsKey(again)).toBe(legsKey(legs))
    const changes: PlanLeg[][] = [
      [legs[1]!, legs[0]!],
      [leg({ id: "s9" }), legs[1]!],
      [leg({ rule: LEARNED_ODDS }), legs[1]!],
      [leg({ markets: [{ series: "BTC15", share: 0.5 }] }), legs[1]!],
      [leg({ markets: [{ series: "ETH15", share: 1 }] }), legs[1]!],
      [legs[0]!],
    ]
    for (const other of changes) expect(legsKey(other)).not.toBe(legsKey(legs))
  })

  it("keeps the name of a set without a part that grows, and gives one with it another", () => {
    const markets = [{ series: "BTC15", share: 0.25 }]
    const legs = [leg({ id: "btc", rule: LEARNED_ODDS, markets })]
    // Written down before the field was there: a run that is on stays the same set.
    expect(legsKey(legs)).toBe("0e2c390a2acf6a")
    const growing = [
      leg({
        id: "btc",
        rule: LEARNED_ODDS,
        markets: [{ series: "BTC15", share: 0.25, grows: true }],
      }),
    ]
    expect(legsKey(growing)).not.toBe(legsKey(legs))
  })
})

describe("where a stake grows from", () => {
  it("is the share of a market that grows, and else 1", () => {
    expect(growsFrom({ share: 0.25, grows: true })).toBe(0.25)
    expect(growsFrom({ share: 0.25 })).toBe(1)
    // With a whole stake or more there is nothing to grow to.
    expect(growsFrom({ share: 1, grows: true })).toBe(1)
    expect(growsFrom({ share: 2, grows: true })).toBe(1)
  })
})

describe("shareSizer", () => {
  const view = viewWith()
  const rule = ruleWith({ size: { kind: "contracts", contracts: 10 } })

  it("is the sizer itself for the whole stake", () => {
    const sizer = moneySizer(
      {
        bankroll: 0,
        openedTs: 0,
        sizing: { kind: "dollars", dollars: 20 * DOLLAR },
        minTrade: 0,
        maxTrade: null,
      },
      100 * DOLLAR
    )
    expect(shareSizer(sizer, 1)).toBe(sizer)
    expect(shareSizer(undefined, 1)).toBe(undefined)
  })

  it("gives the share of what the rule itself buys, to the hundredth of a contract", () => {
    expect(entrySize(rule, "yes", 5_000, view)).toBe(10 * CONTRACT)
    const of = (share: number, from = rule): number =>
      shareSizer(undefined, share)?.(from, "yes", 5_000, view) ?? -1
    expect(of(0.5)).toBe(5 * CONTRACT)
    expect(of(0.25)).toBe(2.5 * CONTRACT)
    expect(of(0.3)).toBe(3 * CONTRACT)
    expect(of(2)).toBe(20 * CONTRACT)
    // Ten contracts are 1,000 hundredths. 0.0019 of them are 1.9, which buys one. 0.0009 are 0.9, which buys nothing.
    expect(of(0.0019)).toBe(1)
    expect(of(0.0009)).toBe(0)
    // A part of one contract is a trade too. A computer makes 28.999999999999996 of 100 times 0.29.
    const one = ruleWith({ size: { kind: "contracts", contracts: 1 } })
    expect(of(0.5, one)).toBe(50)
    expect(of(0.29, one)).toBe(29)
  })

  it("gives the share of what the money settings buy", () => {
    const sizer = moneySizer(
      {
        bankroll: 0,
        openedTs: 0,
        sizing: { kind: "contracts", contracts: 8 },
        minTrade: 0,
        maxTrade: null,
      },
      100 * DOLLAR
    )
    expect(sizer(rule, "yes", 5_000, view)).toBe(8 * CONTRACT)
    expect(shareSizer(sizer, 0.25)?.(rule, "yes", 5_000, view)).toBe(
      2 * CONTRACT
    )
  })
})

describe("sizedWith", () => {
  const view = viewWith()
  const rule = ruleWith({ size: { kind: "contracts", contracts: 10 } })
  /** One contract of YES, bought at 60 cents by somebody else. */
  const held = {
    ticker: view.spec.ticker,
    qty: CONTRACT,
    cost: 0.6 * DOLLAR,
    realized: 0,
    fees: 0,
  }
  /** Ten contracts, of which this part gets one in two thousand: half of a hundredth of a contract. */
  const sizer = moneySizer(
    {
      bankroll: 0,
      openedTs: 0,
      sizing: { kind: "contracts", contracts: 10 },
      minTrade: 0,
      maxTrade: null,
    },
    100 * DOLLAR,
    { share: 0.0005 }
  )

  it("counts what is held on the market as bought already, whoever bought it", () => {
    // With nothing on that side a part is never too small for a hundredth of a contract.
    expect(view.position.qty).toBe(0)
    expect(sizer(rule, "yes", 5_000, view)).toBe(1)
    expect(sizedWith(sizer, held)(rule, "yes", 5_000, view)).toBe(0)
    // What is held is on the YES side. A stake on NO does not count it.
    expect(sizedWith(sizer, held)(rule, "no", 5_000, view)).toBe(1)
  })

  it("asks the size in the rule where no sizer is given", () => {
    expect(sizedWith(undefined, held)(rule, "yes", 5_000, view)).toBe(
      entrySize(rule, "yes", 5_000, { ...view, position: held })
    )
  })
})

describe("the memory of a leg's rule", () => {
  it("is kept under the ticker for a single rule, as it always was", () => {
    expect(ruleKey(null, "KXBTC15M-26DEC281215-15")).toBe(
      "KXBTC15M-26DEC281215-15"
    )
  })

  it("is kept apart for each leg, and still tells its market", () => {
    const ticker = "KXBTCD-26DEC2817-T87499.99"
    expect(ruleKey("s1", ticker)).not.toBe(ruleKey("s2", ticker))
    for (const id of [null, "s1", "eth15m"])
      expect(tickerOfRuleKey(ruleKey(id, ticker))).toBe(ticker)
  })
})

describe("the leg in an order's id", () => {
  const run = "rmc1a2b3c"
  const tickers = ["KXBTC15M-26DEC281215-15", "KXBTCD-26DEC2817-T87499.99"]

  it("is not there for a single rule: its ids are as they always were", () => {
    expect(orderPrefix(run, null)).toBe(run)
    for (const ticker of tickers) {
      const id = newClientId(orderPrefix(run, null), ticker, 7)
      expect(id).toBe(`${run}-${ticker.replaceAll(".", "_")}-7`)
      expect(legIdOf(id, run, ticker)).toBe(null)
    }
  })

  it("is read back from the id of a leg's order", () => {
    for (const ticker of tickers)
      for (const leg of ["s1", "a", "12345678"]) {
        const id = newClientId(orderPrefix(run, leg), ticker, 12)
        expect(legIdOf(id, run, ticker)).toBe(leg)
      }
  })

  it("fits into an order id with the longest name and a long ticker", () => {
    const id = newClientId(
      orderPrefix(run, "12345678"),
      "KXBTCD-26DEC2817-T187499.99",
      9_999
    )
    expect(id.length).toBeLessThanOrEqual(64)
  })

  it("is not read from an order of another run, or one that sells for a stopped run", () => {
    const [ticker = ""] = tickers
    const id = newClientId(orderPrefix(run, "s1"), ticker, 1)
    expect(legIdOf(id, "rother", ticker)).toBe(null)
    expect(legIdOf(newClientId(`${run}x`, ticker, 1), run, ticker)).toBe(null)
    expect(legIdOf(id, run, "KXETH15M-26DEC281215-15")).toBe(null)
  })

  it("keeps two legs on one market apart", () => {
    const [ticker = ""] = tickers
    const first = newClientId(orderPrefix(run, "s1"), ticker, 1)
    const second = newClientId(orderPrefix(run, "s2"), ticker, 1)
    expect(first).not.toBe(second)
  })
})

describe("shardToTrade", () => {
  const NOW = 1_000_000
  const btc = leg({ id: "btc", markets: [{ series: "BTC15", share: 1 }] })
  const eth = leg({ id: "eth", markets: [{ series: "ETH15", share: 1 }] })
  const listed = (seriesTicker: string, closeTs: number, shard: number) =>
    market({
      ticker: `${seriesTicker}-${closeTs}`,
      seriesTicker,
      closeTs,
      shard,
    })

  it("stays with the exchange of the open window until it closes, and then follows the next one", () => {
    const specs = [
      listed("BTC15", NOW + 900_000, 5),
      listed("BTC15", NOW + 60_000, 2),
    ]
    expect(shardToTrade([btc], specs, NOW)).toBe(2)
    expect(shardToTrade([btc], specs, NOW + 59_999)).toBe(2)
    expect(shardToTrade([btc], specs, NOW + 60_000)).toBe(5)
  })

  it("goes by the first strategy alone, also when its markets close later than those of the others", () => {
    const specs = [
      listed("ETH15", NOW + 60_000, 2),
      listed("BTC15", NOW + 900_000, 5),
    ]
    expect(shardToTrade([btc, eth], specs, NOW)).toBe(5)
    expect(shardToTrade([eth, btc], specs, NOW)).toBe(2)
  })

  it("says nothing while no market of the first strategy is listed, so that the others do not draw the bot away", () => {
    const over = listed("BTC15", NOW, 5)
    const other = listed("ETH15", NOW + 60_000, 2)
    expect(shardToTrade([btc, eth], [over, other], NOW)).toBeNull()
    expect(shardToTrade([btc], [], NOW)).toBeNull()
    expect(shardToTrade([], [over, other], NOW)).toBeNull()
  })

  it("says nothing when Kalshi did not say where the next market is", () => {
    const unsaid = listed("BTC15", NOW + 60_000, UNKNOWN_SHARD)
    const later = listed("BTC15", NOW + 900_000, 5)
    expect(shardToTrade([btc], [unsaid, later], NOW)).toBeNull()
  })

  it("looks only at markets of the kind that the rule is for", () => {
    const hourly = market({
      ticker: "BTC15-HOUR",
      seriesTicker: "BTC15",
      kind: "above",
      closeTs: NOW + 60_000,
      shard: 7,
    })
    const window = listed("BTC15", NOW + 900_000, 5)
    expect(shardToTrade([btc], [hourly, window], NOW)).toBe(5)
  })
})
